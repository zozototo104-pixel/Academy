import { expect, test } from 'bun:test'

test('director reminder never reads records on an unverified DB, and writes once for the eligible owner', () => {
  const result = Bun.spawnSync([process.execPath, '-e', String.raw`
    import assert from 'node:assert/strict'
    import { mock } from 'bun:test'
    const env = {
      VERCEL_ENV: 'preview', AACT_CAMPUS_DIRECTOR_QA: 'true',
      AACT_PREVIEW_DB_ISOLATED: 'true', AACT_CAMPUS_DIRECTOR_REMINDER_QA: 'true',
      AACT_QA_DB_IDENTITY: 'fake-project:br-test-only:academy_campus_247_qa',
    }
    const now = new Date('2026-12-22T07:00:00Z')
    const booked = { id: 'confirm', ownerId: 'owner', activeOwnerId: 'owner', state: 'BOOKED',
      startsAt: new Date(+now + 300_000), endsAt: new Date(+now + 1_500_000),
      caseId: 'private-case', caseType: 'EXAM', caseDecidedAt: new Date(+now - 5_000) }
    let dbIdentity = 'wrong', identityChecks = 0, bookingReads = 0
    const notifications = new Map(), readOwners = []
    mock.module('@/lib/campus-director-read', () => ({
      directorMayOwnCase: () => true,
      readDirectorCases: async ({id}) => {
        readOwners.push(id)
        return id === 'owner' ? [{ caseId: booked.caseId, type: booked.caseType,
          decidedAt: booked.caseDecidedAt.toISOString() }] : []
      },
    }))
    const {runDirectorReminderQa} = await import('./src/lib/campus-director-reminder-qa')
    const tx = {
      $queryRaw: async () => { identityChecks++; return [{identity: dbIdentity}] },
      campusDirectorBooking: { findMany: async ({where}) => {
        bookingReads++
        assert.equal(where.state, 'BOOKED')
        assert.equal(+where.startsAt.gt, +now)
        return [booked, {...booked,id:'case-no-longer-eligible',ownerId:'other',activeOwnerId:'other'},
          {...booked,id:'invalid-owner',activeOwnerId:'another'}]
      }},
      user: { findUnique: async ({where:{id}}) => ({id}) },
      notification: { createMany: async ({data,skipDuplicates}) => {
        assert.equal(skipDuplicates,true)
        if (notifications.has(data.id)) return {count:0}
        notifications.set(data.id,data)
        return {count:1}
      }},
    }
    assert.equal(await runDirectorReminderQa(tx,{...env,VERCEL_ENV:'production'},()=>now),null)
    assert.equal(await runDirectorReminderQa(tx,{...env,AACT_CAMPUS_DIRECTOR_REMINDER_QA:'false'},()=>now),null)
    assert.equal(identityChecks,0)
    assert.equal(await runDirectorReminderQa(tx,env,()=>now),null)
    assert.equal(bookingReads,0)
    dbIdentity=env.AACT_QA_DB_IDENTITY
    assert.deepEqual(await runDirectorReminderQa(tx,env,()=>now),{created:1})
    assert.deepEqual(await runDirectorReminderQa(tx,env,()=>now),{created:0})
    assert.deepEqual(readOwners,['owner','other','owner','other'])
    assert.equal(notifications.size,1)
    const record=[...notifications.values()][0]
    assert.equal(record.userId,'owner')
    assert.equal(record.link,'/campus/director')
    assert.doesNotMatch(JSON.stringify(record),/private-case|invalid-owner|case-no-longer-eligible/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode !== 0) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

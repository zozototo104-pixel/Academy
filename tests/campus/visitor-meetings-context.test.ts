import { expect, test } from 'bun:test'

test('the campus reads only current personal invitations for a verified visitor', () => {
  const run = Bun.spawnSync([process.execPath, '-e', `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let readCampusContext
    async function arrange() {
      mock.module('@/lib/db', () => ({ db }))
      mock.module('@/lib/auth', () => ({ getSessionUserForStatus: async () => user }))
      mock.module('@/lib/campus-access', () => ({ price: async () => null, automaticVoice: () => false }))
      ;({ readCampusContext } = await import('./src/lib/campus-context'))
    }
    const now = Date.now(); const at = n => new Date(now+n*60000)
    let user, unavailable = false
    const reads = []
    const invitation = (id, owner, start, end, status='SCHEDULED', expiresAt=at(500), revokedAt=null) => ({
      id, owner, inviteeName:'Synthetic', expiresAt, revokedAt,
      meeting:{id:'meeting-'+id,title:id,hostName:'Synthetic Host',startsAt:at(start),endsAt:at(end),status},
    })
    const rows = [invitation('a-later','a',60,90), invitation('b-only','b',45,80),
      invitation('a-live','a',-5,25), invitation('a-cancelled','a',55,70,'CANCELLED'),
      invitation('a-expired','a',10,25,'SCHEDULED',at(-5)),
      invitation('a-revoked','a',10,25,'SCHEDULED',at(50),at(-1)), invitation('a-ended','a',-55,-40)]
    const db={program:{findMany:async()=>[]}, adminMeetingInvite:{findMany:async query=>{
      const id=query.where.claimedByUserId
      assert.equal(typeof id,'string')
      assert.equal(query.select.tokenHash,undefined)
      reads.push(id)
      if (unavailable) throw Error('synthetic unavailable')
      return rows.filter(row=>row.owner===id)
    }}}
    await arrange()
    user={id:'a',name:'Synthetic Visitor',role:'VISITOR',status:'ACTIVE',email:'fixture-a@example.test',emailVerifiedAt:at(-100)}
    const a=await readCampusContext('unrelated-program')
    assert.equal(a.role,'VISITOR'); assert.deepEqual(a.programs,[])
    assert.deepEqual(a.personalMeetings?.map(row=>row.href),['/campus/meeting/claimed/a-live','/campus/meeting/claimed/a-later'])
    assert.match(a.personalMeetings[0].label,/^دخول اللقاء/)
    assert.match(a.personalMeetings[1].label,/^تفاصيل اللقاء/)
    user={...user,id:'b'}
    assert.deepEqual((await readCampusContext()).personalMeetings?.map(row=>row.href),['/campus/meeting/claimed/b-only'])
    user={...user,id:'missing'}
    assert.deepEqual((await readCampusContext()).personalMeetings,[])
    unavailable=true
    assert.equal((await readCampusContext()).personalMeetings,null)
    unavailable=false
    for (const [actor,role] of [[null,'GUEST'],[{...user,emailVerifiedAt:null},'UNVERIFIED'],[{...user,status:'DISABLED'},'DISABLED']]) {
      user=actor; const denied=await readCampusContext()
      assert.equal(denied.role,role); assert.equal(denied.personalMeetings,undefined); assert.deepEqual(denied.programs,[])
    }
    assert.deepEqual(reads,['a','b','missing','missing'])
  `], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: '', DIRECT_URL: '' } })
  expect({ code: run.exitCode, stderr: run.stderr.toString() }).toEqual({ code: 0, stderr: '' })
})

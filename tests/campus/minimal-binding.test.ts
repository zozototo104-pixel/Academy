import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

test('minimal binding reads only scope for the proposed authorized service', () => {
  const source = readFileSync('src/lib/campus-minimal-binding.ts', 'utf8')
  expect(source).not.toContain('supervisorRecords')
  expect(source).not.toContain('readCampusContext')
  expect(source).not.toContain('program-exam/appeal')
  expect(source).not.toContain('academic-research/route')
  expect(source).not.toContain('campusThesis')

  const child = Bun.spawnSync([process.execPath, '-e', String.raw`
    import assert from 'node:assert/strict'
    import { mock } from 'bun:test'
    const calls = []
    let directorAllowed = true
    const student = { id:'owner', name:'Owner', role:'STUDENT', status:'ACTIVE',
      email:'owner@example.test', emailVerifiedAt:new Date() }
    const supervisor = { id:'supervisor', name:'Supervisor', role:'SUPERVISOR', status:'ACTIVE',
      email:'supervisor@example.test', emailVerifiedAt:new Date() }
    mock.module('@/lib/db', () => ({ db:{
      program:{ findMany:async args => {
        calls.push('db.program')
        if (args.where?.id?.in) return [{ id:'p-a', titleAr:'برنامج الاختبار' }]
        return [{ id:'p-a', slug:'qa-program', titleAr:'برنامج الاختبار', titleEn:'QA Program',
          category:'DIPLOMA', credentialType:'DIPLOMA', active:true, registrationStatus:'OPEN', admissionRules:null }]
      }},
      certificate:{ findMany:async () => {
        calls.push('db.certificate')
        return [{ id:'cert-a', admission:{ programId:'p-a' }, enrollment:null }]
      }},
    }}))
    mock.module('@/lib/campus-account-status', () => ({
      readCampusAccountContext:async () => {
        calls.push('account')
        return {
          context:{ role:'STUDENT', name:'Owner', cards:[], programs:[
            { id:'p-a', title:'برنامج الاختبار', state:'active', supervisor:null }] },
          binding:{ actorId:'owner', role:'STUDENT', publicProgramIds:[],
            enrolled:[{ programId:'p-a', enrollmentId:'e-a' }],
            admissions:[{ programId:'p-a', admissionId:'a-a' }] },
        }
      },
    }))
    mock.module('@/lib/campus-context', () => ({
      readCampusPublicCards:async () => {
        calls.push('publicCards')
        return { grantStatus:'verified', cards:[
          { desk:'admissions-officer', title:'برنامج الاختبار', programId:'p-a', detail:'',
            href:'/apply?program=p-a', label:'فتح طلب الالتحاق' },
          { desk:'finance-scholarships', title:'منحة', programId:'p-a', detail:'تفاصيل',
            href:'/apply?program=p-a', label:'مراجعة المنحة' },
        ]}
      },
      readCampusContext:async () => { calls.push('readCampusContext'); throw Error('must not read broad context') },
    }))
    mock.module('@/lib/supervisor-appeal-scope', () => ({
      supervisorAppealScope:async () => {
        calls.push('supervisorScope')
        return { OR:[{ userId:'owner', programId:'p-a' }] }
      },
    }))
    mock.module('@/lib/campus-director-read', () => ({ directorMayOwnCase:()=>directorAllowed }))
    const { readCampusMinimalBinding } = await import('./src/lib/campus-minimal-binding')

    calls.length = 0
    let result = await readCampusMinimalBinding(student, ['today.tasks'])
    assert.deepEqual(calls, ['account'])
    assert.equal(result.binding.enrolled[0].enrollmentId, 'e-a')

    calls.length = 0
    result = await readCampusMinimalBinding(student, ['scholarships.offers'])
    assert.deepEqual(calls, ['publicCards'])
    assert.deepEqual(result.binding.publicProgramIds, ['p-a'])
    assert.equal(result.context.grantStatus, 'verified')

    calls.length = 0
    result = await readCampusMinimalBinding(student, ['programs.catalog'])
    assert.deepEqual(calls, ['db.program'])
    assert.deepEqual(result.binding.publicProgramIds, ['p-a'])

    calls.length = 0
    result = await readCampusMinimalBinding(student, ['certificates.status'])
    assert.deepEqual(calls, ['account','db.certificate'])
    assert.deepEqual(result.binding.certificates, [{ programId:'p-a', certificateId:'cert-a' }])

    calls.length = 0
    result = await readCampusMinimalBinding(supervisor, ['supervisor.students'])
    assert.deepEqual(calls, ['supervisorScope','db.program'])
    assert.deepEqual(result.binding.supervisorPrograms, [{ id:'p-a', title:'برنامج الاختبار' }])
    assert.ok(result.binding.supervisorRosterDigest)

    calls.length=0
    result=await readCampusMinimalBinding(supervisor,['director.case'])
    assert.deepEqual(calls,['supervisorScope','db.program'])
    assert.equal(result.context.supervisorDirectorAccess,true)
    assert.ok(result.binding.supervisorRosterDigest)
    assert.deepEqual(result.binding.supervisorPrograms,[{id:'p-a',title:'برنامج الاختبار'}])
    calls.length=0;directorAllowed=false
    result=await readCampusMinimalBinding(supervisor,['director.case'])
    assert.deepEqual(calls,[])
    assert.equal(result.context.supervisorDirectorAccess,false)
    assert.equal(result.binding.supervisorRosterDigest,undefined)
  `])
  if (child.exitCode !== 0) throw new Error(child.stderr.toString() + child.stdout.toString())
})

import { expect, test } from 'bun:test'

test('live timetable, direct session and reminders agree per enrollment without changing recordings or the official roster', () => {
  const run = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    process.env.LECTURES_ENABLED='true'
    delete process.env.LECTURES_PILOT_PROGRAM_IDS
    const rows = [
      ['student','self','AI_SELF_STUDY'], ['student','human','HUMAN_LECTURER'],
      ['legacy','self',null], ['other','self','HUMAN_LECTURER'],
    ].map(([userId,programId,studyMode])=>({userId,programId,studyMode,status:'ACTIVE',program:{}}))
    const matching=({where})=>rows.filter(row=>(!where.userId || where.userId===row.userId) &&
      (!where.programId || where.programId===row.programId))
    const db={enrollment:{findMany:async q=>matching(q),findFirst:async q=>matching(q)[0]}}
    mock.module('@/lib/db',()=>({db}))
    mock.module('@/lib/auth',()=>({requireUser:async()=>null}))
    mock.module('@/lib/notify',()=>({notify:assert.fail,audit:assert.fail}))
    mock.module('@/lib/mailer',()=>({sendEmail:assert.fail}))
    const {getActiveLectureProgramIds:list,canStudentAccessProgram:access}=await import('./src/lib/lectures/access')
    const {getProgramStudentIds:roster,getLectureRecipientIds:notify}=await import('./src/lib/lectures/manage')
    assert.deepEqual(await list('student'),['human'])
    assert.deepEqual(await list('student',false,true),['human'])
    assert.deepEqual(await list('legacy'),['self'])
    assert.equal(await access('student','self'),false)
    assert.equal(await access('student','human'),true)
    assert.equal(await access('student','unrelated'),false)
    assert.deepEqual(await list('student',true),['self','human'])
    assert.equal(await access('student','self',true),true)
    assert.deepEqual(await roster('self'),['student','legacy','other'])
    assert.deepEqual(await notify('self'),['legacy','other'])
    assert.deepEqual(await notify('self',null,db,'student'),[])
    rows[1].studyMode='AI_SELF_STUDY'
    assert.deepEqual(await list('student'),[])
    assert.equal(await access('student','human'),false)
    assert.deepEqual(await notify('human'),[])
  `])
  expect(run.stderr.toString()).toBe('')
  expect(run.exitCode).toBe(0)
})

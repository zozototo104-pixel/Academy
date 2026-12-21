import { expect, test } from 'bun:test'

test('supervisor progress uses current pairs, checks portal access and shows only the requested counts', () => {
  const run = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let reads=0
    const scope=[{userId:'student',programId:'one'},{userId:'changed',programId:'two'}]
    mock.module('@/lib/db',()=>({db:{admissionApplication:{findMany:async args=>{
      reads++
      assert.deepEqual(args.where,{supervisorId:'advisor',OR:scope})
      assert.equal(args.take,3)
      assert.deepEqual(args.distinct,['userId','programId'])
      return [{id:'A',programId:'one'},{id:'B',programId:'two'}]
    }}}}))
    mock.module('@/app/api/supervisor/students/route',()=>({GET:async req=>{
      if(req.nextUrl.searchParams.get('admissionId')!=='A')
        return Response.json({preview:{studentName:'PRIVATE'}},{status:403})
      return Response.json({preview:{studentName:'QA Student',programId:'one',enrollment:{programTitle:'Test course'},
        counts:{unitsTotal:8,unitsCompleted:6,unitExamsTotal:4,unitExamsPassed:3,programExamsTotal:0,programExamsPassed:0,
           assignmentsTotal:2,assignmentsSubmitted:1},cumulative:{score:97},remaining:{gradeMissing:'PRIVATE'}}})
    }}))
    const {supervisorProgress,previewLine}=await import('./src/lib/campus-supervisor-progress')
    assert.equal(previewLine({programId:'two',studentName:'PRIVATE',enrollment:{},counts:{}},'one',['units']),null)
    assert.equal(await supervisorProgress('advisor',scope,'ما فواتير طلابي؟'),'')
    assert.match(await supervisorProgress('advisor',[],'ما تقدم طلابي؟'),/لا يوجد تسجيل/)
    assert.equal(reads,0)
    const units=await supervisorProgress('advisor',scope,'ما تقدّم طلابي؟')
    assert.match(units,/QA Student.*Test course.*6 من 8/)
    assert.doesNotMatch(units,/PRIVATE|97|اختبارات|الواجبات/)
    const exams=await supervisorProgress('advisor',scope,'ما امتحانات طلابي؟')
    assert.match(exams,/3 من 4/)
    assert.match(exams,/لا امتحانات برنامج/)
    assert.doesNotMatch(exams,/PRIVATE|97|6 من 8/)
    const work=await supervisorProgress('advisor',scope,'ما واجبات طلابي؟')
    assert.match(work,/1 من 2/)
    assert.doesNotMatch(work,/PRIVATE|97|6 من 8/)
  `], { cwd:process.cwd() })
  expect({code:run.exitCode,stderr:run.stderr.toString()}).toEqual({code:0,stderr:''})
})

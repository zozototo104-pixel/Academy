import {expect,mock,test} from 'bun:test'

const now=new Date('2026-12-20T18:00:00Z')
const closesAt=new Date(+now+3_600_000)
let permitted=false
const progressionGate=mock(async (_client:unknown,_owner:{id:string;userId:string;programId:string},_semester:number,_category:string)=>({
  open:permitted,reasons:permitted?[]:['نتيجة الفصل السابق غير معتمدة بعد'],
}))
const readiness=mock(async ()=>({readyMarked:true}))
const final=(semester:number)=>({id:'exam-'+semester,semester,title:'امتحان فصلي',attempts:[],_count:{attempts:0}})
const fixtures=[final(1),final(2)]
mock.module('../../src/lib/db',()=>({db:{exam:{findMany:async ()=>[]},programExam:{findMany:async ()=>fixtures}}}))
mock.module('../../src/lib/semester-lifecycle',()=>({
  windowContextFor:async ()=>({enrollment:{id:'own-enrollment',status:'ACTIVE'},program:{category:'BACHELORS'}}),
  submissionWindowCheck:async ()=>({ok:true,closesAt}),
}))
mock.module('../../src/lib/enrollment-status',()=>({canModifyEnrollmentStudy:()=>true}))
mock.module('../../src/lib/exam-attempt-policy',()=>({getExamMaxAttempts:async ()=>3,EXAM_ATTEMPT_POLICY_SINCE:now}))
mock.module('../../src/lib/exam-attempt-count',()=>({countedExamAttempts:()=>({})}))
mock.module('../../src/lib/assessment-attempt-policy',()=>({
  buildAssessmentPolicy:()=>({maxAttempts:3,completedAttempts:0,attemptsLeft:3,canAttempt:true}),
}))
mock.module('../../src/lib/tuition-installments',()=>({enforceSemesterTuitionGate:async ()=>({ok:true})}))
mock.module('../../src/lib/semester-readiness',()=>({calculateSemesterReadiness:readiness}))
mock.module('../../src/lib/progression',()=>({progressionGate}))
const {studentExamSummary}=await import('../../src/lib/student-exam-summary')

test('existing readiness cannot show a later exam whose previous result lost official approval',async()=>{
  const blocked=await studentExamSummary('student','program',[],now)
  expect(blocked.map(exam=>exam.todayExam?.id)).toEqual(['exam-1',undefined])
  expect(blocked[1].detail).toContain('نتيجة الفصل السابق غير معتمدة بعد')
  expect(readiness).toHaveBeenCalledTimes(1)
  expect(progressionGate.mock.lastCall?.slice(1)).toEqual([
    {id:'own-enrollment',userId:'student',programId:'program'},2,'BACHELORS',
  ])
  permitted=true
  const allowed=await studentExamSummary('student','program',[],now)
  expect(allowed.map(exam=>exam.todayExam?.dueAt)).toEqual([closesAt.toISOString(),closesAt.toISOString()])
})

import {beforeEach,expect,mock,test} from 'bun:test'
import {NextRequest} from 'next/server'
let state:any
let changedAtWrite=false
let kind:'PROGRAM'|'UNIT'='PROGRAM'
let writes=0
let notices=0
let audits=0
const db:any={
  programExamAttempt:{
    findUnique:async()=>kind==='PROGRAM'?{...state}:null,
    updateMany:async({where,data}:any)=>apply(where,data),
  },
  examAttempt:{
    findUnique:async()=>kind==='UNIT'?{...state}:null,
    updateMany:async({where,data}:any)=>apply(where,data),
  },
  enrollment:{findUnique:async()=>null},
  user:{findUnique:async()=>({email:'student@example.test'})},
  notification:{create:async()=>{notices++;return {id:'synthetic-notice'}}},
  $transaction:async(fn:any)=>fn(db),
}
function apply(where:any,data:any){
  if(changedAtWrite)state.status='SUBMITTED'
  if(Object.entries(where).some(([k,v])=>state[k]!==v))return {count:0}
  writes++
  Object.assign(state,data)
  return {count:1}
}
mock.module('@/lib/db',()=>({db}))
mock.module('@/lib/auth',()=>({requireAdmin:async()=>({id:'synthetic-admin',role:'ADMIN',name:'QA'}),requireUser:async()=>({id:'synthetic-admin',role:'ADMIN',name:'QA'})}))
mock.module('@/lib/supervisor-scope',()=>({isAssignedStudent:async()=>true}))
mock.module('@/lib/supervisor-appeal-scope',()=>({lockLatestSupervisorAssignment:async()=>true}))
mock.module('@/lib/notify',()=>({audit:async()=>{audits++},notify:async()=>{notices++;return true}}))
mock.module('@/lib/enrollment-completion',()=>({registerGraduationRequest:async()=>null}))
mock.module('@/lib/semester-raise-hooks',()=>({matureSemesterRaisesAfterGrading:async()=>{}}))
mock.module('@/lib/semester-lifecycle',()=>({getSemesterState:async()=>null,windowContextFor:()=>null}))
mock.module('@/lib/prod-safety',()=>({isAactTestEmail:()=>false}))
const {PATCH:admin}=await import('../../src/app/api/admin/appeals/route')
const {PATCH:program}=await import('../../src/app/api/program-exam/appeal/route')
beforeEach(()=>{
 kind='PROGRAM'
 changedAtWrite=false
 writes=notices=audits=0
 state={id:'synthetic-attempt',status:'GRADED',appealStatus:'PENDING',userId:'synthetic-student',score:55,finalScore:null,reviewedById:null,reviewedAt:null,exam:{title:'QA Exam',passScore:60,programId:'synthetic-prog',unit:{programId:'synthetic-prog'}}}
})
function decide(route:'admin'|'program'){
 const path=route==='admin'?'admin/appeals':'program-exam/appeal'
 return (route==='admin'?admin:program)(new NextRequest('http://127.0.0.1/api/'+path,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({attemptId:state.id,action:'APPROVE',finalScore:80,response:'QA review'})}))
}
for (const k of ['PROGRAM','UNIT'] as const){
 test('admin '+k+' refuses preexisting ungraded attempt',async()=>{
  kind=k
  state.status='SUBMITTED'
  const result=await decide('admin')
  expect({status:result.status,writes,notices,audits,appeal:state.appealStatus}).toEqual({status:409,writes:0,notices:0,audits:0,appeal:'PENDING'})
 })
 test('admin '+k+' refuses a status changed before conditional save',async()=>{
  kind=k
  changedAtWrite=true
  const result=await decide('admin')
  expect({status:result.status,writes,notices,audits,appeal:state.appealStatus}).toEqual({status:409,writes:0,notices:0,audits:0,appeal:'PENDING'})
 })
}
test('program appeal refuses status changed before conditional save',async()=>{
 changedAtWrite=true
 const result=await decide('program')
 expect({status:result.status,writes,notices,appeal:state.appealStatus}).toEqual({status:409,writes:0,notices:0,appeal:'PENDING'})
})
test('admin program control persists correct grade and reviewer metadata',async()=>{
 const result=await decide('admin')
 expect(result.status).toBe(200)
 expect([writes,state.appealStatus,state.finalScore,state.reviewedById,state.reviewedAt instanceof Date]).toEqual([1,'REVIEWED',80,'synthetic-admin',true])
})
test('program appeal control persists correct grade and reviewer metadata',async()=>{
 const result=await decide('program')
 expect(result.status).toBe(200)
 expect([writes,state.appealStatus,state.finalScore,state.reviewedById,state.reviewedAt instanceof Date]).toEqual([1,'REVIEWED',80,'synthetic-admin',true])
})

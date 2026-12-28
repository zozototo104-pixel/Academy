import {afterAll,expect,mock,test} from 'bun:test'
import {campusSupervisorRosterDigest} from '@/lib/campus-read-binding'
import {campusReplyActionScopeUnchanged} from '@/components/campus/campus-reply-action-scope'
import type {CampusContext} from '@/lib/campus-context'

const actor={id:'supervisor',role:'SUPERVISOR',status:'ACTIVE',email:'scope@example.invalid'}
const initial=[{userId:'learner',programId:'a'},{userId:'other',programId:'b'}]
let roster=initial
const reads:unknown[]=[]
mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
mock.module('@/lib/supervisor-appeal-scope',()=>({supervisorAppealScope:async()=>({OR:roster})}))
mock.module('@/lib/db',()=>({db:{programExamAttempt:{count:async({where})=>{
 reads.push(where)
 roster=[{userId:'replacement',programId:'a'},initial[1]]
 return 1
}}}}))
afterAll(()=>mock.restore())
test('final grade review: same-size supervisor reassignment invalidates the bound count',async()=>{
 const {readCampusSupervisorFields}=await import('@/lib/campus-supervisor-facts')
 const scope={kind:'programme' as const,role:actor.role,actorId:actor.id,programId:'a',enrollmentIds:[],admissionIds:[],supervisorRosterDigest:campusSupervisorRosterDigest(initial)}
 expect(await readCampusSupervisorFields(['pendingFinalGradeReviews'],scope)).toEqual({status:'unavailable'})
 expect(reads).toEqual([{appealStatus:'PENDING',OR:[{userId:'learner',exam:{programId:'a'}}]}])
})
for(const section of ['assignments','appeals','exams'])test(section+' checks the original programme on click',()=>{
 const href='/dashboard/program/a?section='+section
 const a={id:'a',title:'مسار',state:'active' as const,supervisor:null,study:true}
 const b={...a,id:'b'}
 const before:CampusContext={role:'STUDENT',name:null,programs:[b,a],cards:[]}
 const allows=(fresh:Partial<CampusContext>)=>campusReplyActionScopeUnchanged(href,before,{...before,...fresh})
 expect(allows({programs:[a]})).toBe(true)
 expect(allows({programs:[b]})).toBe(false)
 expect(allows({programs:[b,{...a,state:'EXPIRED'}]})).toBe(false)
 expect(allows({role:'SUPERVISOR'})).toBe(false)
})

import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url=process.env.CAMPUS_TODAY_ACCEPTANCE_DB
const parsed=url?new URL(url):null
if(url&&(parsed?.protocol!=='postgresql:'||parsed.hostname!=='127.0.0.1'||parsed.port!=='55494'||parsed.pathname!=='/academy_campus_today'||parsed.search||parsed.hash||process.env.DATABASE_URL!==url||process.env.DIRECT_URL!==url))throw Error('Disposable campus today PostgreSQL only')
if(process.env.CAMPUS_TODAY_ACCEPTANCE_REQUIRED==='1'&&!url)throw Error('Dedicated today acceptance database required')
const database=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/academy_campus_today'}}})
const pgTest=url?test:test.skip
const tag='today-qa-'+crypto.randomUUID()
type Actor=Awaited<ReturnType<typeof database.user.create>>
let actorId=''
let afterAssignmentRead:(()=>Promise<void>)|undefined
let afterAppealRead:(()=>Promise<void>)|undefined
const db=new Proxy(database,{
 get(target,key){
  if(key==='programAssignment')return new Proxy(target.programAssignment,{
   get(model,operation){
    if(operation==='findMany')return async(args:Parameters<typeof model.findMany>[0])=>{
     const rows=await model.findMany(args)
     const hook=afterAssignmentRead
     if(hook){afterAssignmentRead=undefined;await hook()}
     return rows
    }
    const member=Reflect.get(model,operation,model);return typeof member==='function'?member.bind(model):member
   },
  })
  if(key==='reopenAppeal')return new Proxy(target.reopenAppeal,{
   get(model,operation){
    if(operation==='findMany')return async(args:Parameters<typeof model.findMany>[0])=>{
     const rows=await model.findMany(args)
     const hook=afterAppealRead
     if(hook){afterAppealRead=undefined;await hook()}
     return rows
    }
    const member=Reflect.get(model,operation,model);return typeof member==='function'?member.bind(model):member
   },
  })
  const member=Reflect.get(target,key,target);return typeof member==='function'?member.bind(target):member
 },
})
mock.module('@/lib/db',()=>({db}))
const originalAuth=await import('@/lib/auth')
const currentActor=async()=>{
 const user=await database.user.findUnique({where:{id:actorId}})
 return user?.status==='ACTIVE'?user:null
}
mock.module('@/lib/auth',()=>({...originalAuth,getCurrentUser:currentActor,getSessionUserForStatus:async()=>database.user.findUnique({where:{id:actorId}}),requireUser:async()=>{const user=await currentActor();if(!user)throw Error('UNAUTHORIZED');return user}}))
const {GET:today}=await import('@/app/api/campus/today/route')
type Scope={programId:string;admissionId:string;enrollmentId:string}
let student:Actor,other:Actor,staff:Actor,replacement:Actor,admin:Actor,visitor:Actor,disabled:Actor
let reading:Scope,fee:Scope,otherScope:Scope,staffScope:Scope,closure:Scope
let readingFirst='',readingSecond='',tuitionNumber='',installmentNumber='',appealId=''
const day=86400000
async function actor(suffix:string,role:string,status='ACTIVE'){
 const id=tag+'-'+suffix
 return database.user.create({data:{id,email:id+'@example.invalid',name:'QA '+suffix,role,status,password:'fixture-only',emailVerifiedAt:new Date()}})
}
async function setup(suffix:string,owner:Actor,supervisor:Actor,price=0,createdAt=new Date(),status='ACTIVE'):Promise<Scope>{
 const programId=tag+'-'+suffix+'-program',admissionId=tag+'-'+suffix+'-admission'
 await database.program.create({data:{id:programId,slug:programId,titleAr:'برنامج تجريبي '+suffix,description:'QA',category:'DIPLOMA',active:true,price,maxStudyDays:90,semestersCount:1,academicApproved:true,academicReadinessStatus:'APPROVED'}})
 await database.admissionApplication.create({data:{id:admissionId,reference:admissionId,userId:owner.id,email:owner.email,fullName:owner.name,country:'TEST',phone:'000',education:'BACHELOR',programId,program:'برنامج تجريبي '+suffix,status:price?'AWAITING_TUITION':'THESIS',supervisionMode:'HUMAN',supervisorId:supervisor.id,supervisorAt:new Date()}})
 const e=await database.enrollment.create({data:{programId,userId:owner.id,admissionId,status,createdAt,studyMode:'AI_SELF_STUDY'}})
 return {programId,admissionId,enrollmentId:e.id}
}
beforeAll(async()=>{
 if(!url)return
 const [row]=await database.$queryRaw<{name:string}[]>`SELECT current_database() AS name`
 expect(row?.name).toBe('academy_campus_today')
 if(await database.user.count({where:{NOT:{email:{endsWith:'@example.invalid'}}}}))throw Error('Synthetic records only')
 student=await actor('student','STUDENT');other=await actor('other','STUDENT');staff=await actor('supervisor','SUPERVISOR');replacement=await actor('replacement','SUPERVISOR');admin=await actor('admin','ADMIN');visitor=await actor('visitor','VISITOR');disabled=await actor('disabled','STUDENT','SUSPENDED')
 reading=await setup('reading',student,staff,0,new Date(Date.now()-50*day))
 fee=await setup('fee',student,staff,400,new Date(),'PENDING_PAYMENT')
 otherScope=await setup('other',other,replacement)
 staffScope=await setup('staff',student,staff)
 closure=await setup('closure',student,staff)
 readingFirst=reading.programId+'-u1';readingSecond=reading.programId+'-u2'
 for(const [id,order] of [[readingFirst,1],[readingSecond,2]] as const)await database.unit.create({data:{id,programId:reading.programId,order,semester:1,title:'وحدة تجريبية '+order,status:'APPROVED',summary:'QA',content:'[]'}})
 tuitionNumber=fee.admissionId+'-tuition';installmentNumber=fee.admissionId+'-installment'
 for(const [invoiceNo,purpose,amount,status] of [[fee.admissionId+'-fee','APPLICATION_FEE',30,'PAID'],[tuitionNumber,'TUITION',400,'UNPAID']] as const){
  await database.payment.create({data:{invoiceNo,purpose,amount,amountCents:amount*100,currency:'USD',description:'QA fee',status,userId:student.id,payerEmail:student.email,admissionId:fee.admissionId,enrollmentId:fee.enrollmentId,...(status==='PAID'?{paidAt:new Date(),receiptNo:invoiceNo+'-receipt'}:{})}})
 }
 const appeal=await database.reopenAppeal.create({data:{userId:student.id,programId:staffScope.programId,enrollmentId:staffScope.enrollmentId,semester:1,reason:'Synthetic reopening request',status:'PENDING',decisionDeadline:new Date(Date.now()+3600000)}})
 appealId=appeal.id
})
afterAll(async()=>database.$disconnect())
async function snapshot(user:Actor){
 actorId=user.id
 return today(new NextRequest('http://127.0.0.1/api/campus/today'))
}
const resources=(body:{tasks?:{resourceId:string}[]})=>body.tasks?.map(t=>t.resourceId)||[]
pgTest('official next reading switches from expired first unit to still-open second unit and clears after completion',async()=>{
 const initial=await snapshot(student)
 expect(initial.status).toBe(200)
 const first=await initial.json()
 expect(first.accountId).toBe(student.id)
 const readingTasks=first.tasks.filter((t:{kind:string;programId:string})=>t.kind==='reading'&&t.programId===reading.programId)
 expect(readingTasks.map((t:{resourceId:string})=>t.resourceId)).toEqual([readingSecond])
 const stored=await database.enrollment.findUniqueOrThrow({where:{id:reading.enrollmentId}})
 const end=new Date(stored.createdAt);end.setDate(end.getDate()+90)
 expect(readingTasks[0].dueAt).toBe(end.toISOString())
 await database.enrollment.update({where:{id:reading.enrollmentId},data:{completedUnits:JSON.stringify([readingSecond])}})
 const after=await snapshot(student)
 expect(after.status).toBe(200)
 expect(resources(await after.json())).not.toContain(readingSecond)
 expect(resources(await (await snapshot(other)).json())).not.toContain(readingSecond)
})
pgTest('approved installment suppresses original full tuition badge while current payable installment remains and settlement clears it',async()=>{
 const before=await snapshot(student)
 expect(before.status).toBe(200)
 expect(resources(await before.json())).toContain(tuitionNumber)
 const pending=await database.tuitionInstallmentAppeal.create({data:{admissionId:fee.admissionId,userId:student.id,programId:fee.programId,status:'PENDING',requestedInitialAmount:100}})
 const stillPayable=await snapshot(student);expect(stillPayable.status).toBe(200)
 expect(resources(await stillPayable.json())).toContain(tuitionNumber)
 await database.tuitionInstallmentAppeal.update({where:{id:pending.id},data:{status:'APPROVED',approvedInitialAmount:100}})
 await database.payment.create({data:{invoiceNo:installmentNumber,purpose:'TUITION_INSTALLMENT',amount:100,amountCents:10000,currency:'USD',description:'QA installment',status:'UNPAID',userId:student.id,payerEmail:student.email,admissionId:fee.admissionId,enrollmentId:fee.enrollmentId}})
 const approved=await snapshot(student)
 expect(approved.status).toBe(200)
 const list=resources(await approved.json())
 expect(list).not.toContain(tuitionNumber)
 expect(list).toContain(installmentNumber)
 expect(resources(await (await snapshot(other)).json())).not.toContain(installmentNumber)
 await database.payment.update({where:{invoiceNo:installmentNumber},data:{status:'PAID',paidAt:new Date(),receiptNo:installmentNumber+'-receipt'}})
 const settled=await snapshot(student)
 expect(settled.status).toBe(200)
 expect(resources(await settled.json())).not.toContain(installmentNumber)
})
pgTest('ordinary staff snapshot cannot return stale task after the authoritative supervisor changes while the query is in flight',async()=>{
 const first=await snapshot(staff)
 expect(first.status).toBe(200);expect(resources(await first.json())).toContain(appealId)
 expect(resources(await (await snapshot(replacement)).json())).not.toContain(appealId)
 afterAppealRead=async()=>{await database.admissionApplication.update({where:{id:staffScope.admissionId},data:{supervisorId:replacement.id,supervisorAt:new Date()}})}
 const race=await snapshot(staff)
 expect(race.status).toBe(503)
 expect(resources(await race.json())).not.toContain(appealId)
 expect(resources(await (await snapshot(replacement)).json())).toContain(appealId)
 await database.reopenAppeal.update({where:{id:appealId},data:{status:'APPROVED',decidedAt:new Date()}})
 expect(resources(await (await snapshot(replacement)).json())).not.toContain(appealId)
 expect(resources(await (await snapshot(admin)).json())).not.toContain(appealId)
})
pgTest('ordinary staff snapshot rejects a role or account revocation after the task read and consistently denies a visitor or suspended account',async()=>{
 const appeal=await database.reopenAppeal.create({data:{userId:student.id,programId:staffScope.programId,enrollmentId:staffScope.enrollmentId,semester:1,reason:'QA role revocation',status:'PENDING',decisionDeadline:new Date(Date.now()+3600000)}})
 const permitted=await snapshot(replacement);expect(permitted.status).toBe(200);expect(resources(await permitted.json())).toContain(appeal.id)
 afterAppealRead=async()=>{await database.user.update({where:{id:replacement.id},data:{status:'SUSPENDED'}})}
 const revoked=await snapshot(replacement);expect([401,403,503]).toContain(revoked.status);expect(resources(await revoked.json())).not.toContain(appeal.id)
 expect([401,403]).toContain((await snapshot(visitor)).status)
 expect([401,403]).toContain((await snapshot(disabled)).status)
})

pgTest('assignment tasks expose only the actual current deadline and change with submission, revision and official reschedule',async()=>{
 const due=new Date(Date.now()+2*3600000)
 const assignment=await database.programAssignment.create({data:{programId:reading.programId,title:'واجب تدريبي اصطناعي',description:'حل تمرين اصطناعي قصير.',semester:1,status:'PUBLISHED',dueAt:due}})
 const unknown=await database.programAssignment.create({data:{programId:otherScope.programId,title:'واجب الحساب الآخر',description:'اختبار',semester:1,status:'PUBLISHED',dueAt:due}})
 const now=await snapshot(student);expect(now.status).toBe(200)
 const list=await now.json()
 expect(list.tasks.find((t:{resourceId:string})=>t.resourceId===assignment.id)).toMatchObject({kind:'assignment',dueAt:due.toISOString(),programId:reading.programId})
 expect(resources(list)).not.toContain(unknown.id)
 expect(resources(await (await snapshot(other)).json())).not.toContain(assignment.id)
 const response=await database.assignmentSubmission.create({data:{assignmentId:assignment.id,userId:student.id,status:'SUBMITTED',answerText:'Synthetic answer not shown in badge',fileStorageKey:'fixture/private-marker'}})
 const submitted=await snapshot(student);expect(resources(await submitted.json())).not.toContain(assignment.id)
 await database.assignmentSubmission.update({where:{id:response.id},data:{status:'NEEDS_REVISION'}})
 const revised=await snapshot(student);expect(resources(await revised.json())).toContain(assignment.id)
 const moved=new Date(Date.now()+3*3600000)
 await database.programAssignment.update({where:{id:assignment.id},data:{dueAt:moved}})
 const changed=await snapshot(student);expect((await changed.json()).tasks.find((t:{resourceId:string})=>t.resourceId===assignment.id)).toMatchObject({dueAt:moved.toISOString()})
 await database.programAssignment.update({where:{id:assignment.id},data:{dueAt:new Date(Date.now()-60_000)}})
 const ended=await snapshot(student);expect(resources(await ended.json())).not.toContain(assignment.id)
})

pgTest('official semester approval removes reading and assignment reminders even when their original calendar deadlines remain in the future',async()=>{
 const unit=await database.unit.create({data:{programId:closure.programId,title:'وحدة الإغلاق التجريبية',order:1,semester:1,status:'APPROVED',summary:'QA',content:'[]'}})
 const assignment=await database.programAssignment.create({data:{programId:closure.programId,title:'واجب الإغلاق التجريبي',description:'واجب للتجربة الاصطناعية.',semester:1,status:'PUBLISHED',dueAt:new Date(Date.now()+3600000)}})
 const open=await snapshot(student)
 expect(open.status).toBe(200)
 const visible=resources(await open.json())
 expect(visible).toContain(unit.id);expect(visible).toContain(assignment.id)
 await database.enrollmentSemesterState.create({data:{enrollmentId:closure.enrollmentId,semester:1,status:'CLOSED',openedAt:new Date(Date.now()-day),closedAt:new Date(),result:'PASSED',approvedScore:83}})
 await database.semesterResultApproval.create({data:{enrollmentId:closure.enrollmentId,semester:1,status:'APPROVED',score:83,decidedAt:new Date(),decidedById:admin.id}})
 const closed=await snapshot(student)
 expect(closed.status).toBe(200)
 const after=resources(await closed.json())
 expect(after).not.toContain(unit.id)
 expect(after).not.toContain(assignment.id)
})

pgTest('confirmed official advisor appointment follows reschedule and cancellation for exactly the student and assigned supervisor',async()=>{
 const first=new Date(Date.now()+10*60_000)
 const line=await database.campusOfficeLine.create({data:{id:tag+'-meeting',visitor:student.id,host:staff.id,scope:'advisor',reference:reading.admissionId,booking:'confirmed',appointment:first}})
 const studentView=await snapshot(student)
 expect(studentView.status).toBe(200)
 expect((await studentView.json()).tasks.find((t:{resourceId:string})=>t.resourceId===line.id)).toMatchObject({kind:'meeting',programId:reading.programId,dueAt:first.toISOString()})
 const staffView=await snapshot(staff)
 expect(staffView.status).toBe(200)
 expect((await staffView.json()).tasks.find((t:{resourceId:string})=>t.resourceId===line.id)).toMatchObject({kind:'meeting',programId:reading.programId,dueAt:first.toISOString()})
 expect(resources(await (await snapshot(other)).json())).not.toContain(line.id)
 expect(resources(await (await snapshot(admin)).json())).not.toContain(line.id)
 await database.campusOfficeLine.update({where:{id:line.id},data:{appointment:new Date(Date.now()+90*60_000)}})
 expect(resources(await (await snapshot(student)).json())).not.toContain(line.id)
 expect(resources(await (await snapshot(staff)).json())).not.toContain(line.id)
 const moved=new Date(Date.now()+20*60_000)
 await database.campusOfficeLine.update({where:{id:line.id},data:{appointment:moved}})
 expect((await (await snapshot(student)).json()).tasks.find((t:{resourceId:string})=>t.resourceId===line.id)).toMatchObject({dueAt:moved.toISOString()})
 await database.campusOfficeLine.update({where:{id:line.id},data:{booking:null}})
 expect(resources(await (await snapshot(student)).json())).not.toContain(line.id)
 expect(resources(await (await snapshot(staff)).json())).not.toContain(line.id)
})


pgTest('ordinary student snapshot rejects a changed authoritative enrollment instead of projecting an old task or false zero',async()=>{
 const assignment=await database.programAssignment.create({data:{programId:reading.programId,title:'واجب تغيّر التسجيل',description:'تجربة اصطناعية.',semester:1,status:'PUBLISHED',dueAt:new Date(Date.now()+3600000)}})
 const before=await snapshot(student)
 expect(before.status).toBe(200);expect(resources(await before.json())).toContain(assignment.id)
 afterAssignmentRead=async()=>{await database.enrollment.update({where:{id:reading.enrollmentId},data:{status:'EXPIRED'}})}
 const stale=await snapshot(student)
 expect(stale.status).toBe(503)
 expect(resources(await stale.json())).not.toContain(assignment.id)
 const after=await snapshot(student)
 expect(after.status).toBe(200);expect(resources(await after.json())).not.toContain(assignment.id)
})

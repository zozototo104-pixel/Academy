import {getSessionUserForStatus} from './auth'
import {isVerifiedStudent,studentAdmissionOwnershipWhere} from './student-record-ownership'
import {shouldRequireEmailVerification} from './email-verification'
import {campusActorEmailDigest,campusBoundActorMatches,type CampusBoundScope,type CampusReadBinding} from './campus-read-binding'
import type {CampusContext,CampusProgram} from './campus-context'
import type {CampusTypedFact} from './campus-agent'
import {db} from './db'
import {OPEN_ENROLLMENT_STATUSES,WAITING_HUMAN_ENROLLMENT_STATUS,studyPeriodFields} from './enrollment-status'
import {isPrePlanHumanWaitingAdmission} from './learning-waiting-registration'
import {campusEnrollmentProgramState,campusApplicationProgramState,campusOwnWaitingReservation,parseStudentStudyMode} from './campus-account-program-state'
import type { CampusAccountContextFocus } from './campus-dialogue-academic-parameters'
const roles:Record<string,string>={GUEST:'زائر بلا تسجيل دخول',VISITOR:'حساب زائر مسجّل وموثق',UNVERIFIED:'حساب يحتاج توثيق البريد',DISABLED:'الحساب غير نشط أو مقيّد',ADMIN:'حساب إدارة',SUPERVISOR:'حساب مشرف',STUDENT:'حساب طالب أو متقدم موثّق'}
const states:Record<string,string>={pending:'طلب التحاق قيد المعالجة',unpaid:'بانتظار السداد',waiting:'بانتظار إطلاق الدفعة البشرية',active:'تسجيل نشط',GRADUATED:'تسجيل مكتمل (خريج)',EXPIRED:'انتهت مدة الدراسة',rejected:'طلب مرفوض'}
const fact=(value:string,outcome?:CampusTypedFact['outcome']):CampusTypedFact=>({type:'account_context',source:'official-account-status',tool:{name:'account.context'},value,...(outcome?{outcome}:{})})
type AccountRead={status:'allowed';facts:CampusTypedFact[];context:CampusContext;binding:CampusReadBinding}|{status:'denied'|'unavailable'}
/** Read current identity and the minimal programme state from the same
 * ownership and state rules used by the portal doors. The snapshot cannot
 * grow/shrink or change identity while an answer is being composed. */
async function readAccountSnapshot(scope?:CampusBoundScope,focus?:CampusAccountContextFocus,expectedActor?:Pick<CampusReadBinding,'actorId'|'role'|'actorEmailDigest'>):Promise<AccountRead>{
 try{
   const user=await getSessionUserForStatus({propagateLookupFailure:true})
   const role=!user?'GUEST':user.status!=='ACTIVE'?'DISABLED':user.role==='VISITOR'&&!shouldRequireEmailVerification(user)?'VISITOR':
     user.role==='ADMIN'||user.role==='SUPERVISOR'||isVerifiedStudent(user)?user.role:'UNVERIFIED'
   if(expectedActor&&(role!==expectedActor.role||(user?.id??null)!==expectedActor.actorId||expectedActor.actorEmailDigest!==undefined&&(!user?.email||campusActorEmailDigest(user.email)!==expectedActor.actorEmailDigest)))return {status:'denied'}
   if(scope&&(role!==scope.role||(user?.id??null)!==scope.actorId))return {status:'denied'}
   if(scope&&scope.kind!=='public'&&!campusBoundActorMatches(scope,user))return {status:'denied'}
   const out=[fact('نوع الحساب في السجل: '+(roles[role]??'حالة غير معروفة'))]
   const binding:CampusReadBinding={actorId:user?.id??null,role,...(user?.email?{actorEmailDigest:campusActorEmailDigest(user.email)}:{}),enrolled:[],admissions:[],publicProgramIds:[]}
   const context:CampusContext={role,name:user?.name??null,programs:[],cards:[]}
   if(role!=='STUDENT'){
     if(focus==='programs')return {status:'allowed',facts:[...out,fact('لا ترتبط برامج طلابية بدور هذا الحساب.')],context,binding}
     if(focus==='waiting_duration')return {status:'allowed',facts:[...out,fact('لا توجد فترة انتظار دفعة بشرية مرتبطة بهذا الدور.')],context,binding}
     return {status:'allowed',facts:out,context,binding}
   }
   if(!user||scope&&(scope.kind==='public'||!scope.enrollmentPairs))return {status:'denied'}
   // Identity of the account does not depend on any academic records.
   // For a programme-qualified identity, capture only the owned pairs so
   // that the selected programme is still independently validated.
   if(focus==='identity'&&scope?.kind!=='programme')return {status:'allowed',facts:out,context,binding}
   const pr=scope?.programId?{programId:scope.programId}:{}
   const key=(items:readonly {id:string;programId:string}[])=>JSON.stringify(items.map(row=>JSON.stringify([row.id,row.programId])).sort())
   const matchesScope=(enrollments:readonly {id:string;programId:string}[],admissions:readonly {id:string}[])=>!scope||(
     key(enrollments)===key(scope.enrollmentPairs!.map(row=>({id:row.enrollmentId,programId:row.programId})))&&
     JSON.stringify(admissions.map(row=>row.id).sort())===JSON.stringify([...scope.admissionIds].sort()))
   if(focus==='identity'||focus==='programs'){
     const [enrollments,admissions]=await Promise.all([
       db.enrollment.findMany({where:{userId:user.id,...pr},select:{id:true,programId:true,program:{select:{titleAr:true}}},orderBy:{createdAt:'desc'}}),
       db.admissionApplication.findMany({where:{...studentAdmissionOwnershipWhere(user),...pr},select:{id:true,programId:true,program:true},orderBy:{createdAt:'desc'}}),
     ])
     if(!matchesScope(enrollments,admissions))return {status:'unavailable'}
     const currentBinding={...binding,enrolled:enrollments.map(e=>({enrollmentId:e.id,programId:e.programId})),admissions:admissions.map(a=>({admissionId:a.id,programId:a.programId}))}
     const entries:{id:string;title:string;recordKind:'registration'|'application'}[]=enrollments.map(e=>({id:e.programId,title:e.program.titleAr,recordKind:'registration'}))
     for(const app of admissions){
       if(!app.programId)continue
       if(enrollments.some(e=>e.programId===app.programId)&&admissions.filter(a=>a.programId===app.programId).length===1)continue
       entries.push({id:app.programId,title:app.program,recordKind:'application'})
     }
     context.programs=[...new Set(entries.map(e=>e.id))].map(id=>({id,title:entries.find(e=>e.id===id)!.title,supervisor:null}))
     if(focus==='identity')return {status:'allowed',facts:out,context,binding:currentBinding}
     const facts=context.programs.map(p=>{
       const records=entries.filter(e=>e.id===p.id)
       return fact('برنامج «'+p.title+'»: '+(records.length===1?(records[0].recordKind==='application'?'طلب التحاق مرتبط':'تسجيل مرتبط'):
         'أكثر من سجل مرتبط ('+records.map(e=>e.recordKind==='application'?'طلب التحاق':'تسجيل').join('، ')+')'))
     })
     return {status:'allowed',facts:facts.length?facts:[fact('لا يظهر برنامج مرتبط بحسابك في النطاق المطلوب.')],context,binding:currentBinding}
   }
   if(focus==='waiting_duration'){
     const [enrollments,admissions]=await Promise.all([
       db.enrollment.findMany({where:{userId:user.id,...pr},select:{id:true,programId:true,status:true,program:{select:{titleAr:true}}},orderBy:{createdAt:'desc'}}),
       db.admissionApplication.findMany({where:{...studentAdmissionOwnershipWhere(user),...pr},select:{id:true,programId:true,program:true,status:true,studyModeChoice:true,learningWaitingRegistration:{select:{userId:true,programId:true,activatedAt:true,releasedAt:true}}},orderBy:{createdAt:'desc'}}),
     ])
     if(!matchesScope(enrollments,admissions))return {status:'unavailable'}
     const currentBinding={...binding,enrolled:enrollments.map(e=>({enrollmentId:e.id,programId:e.programId})),admissions:admissions.map(a=>({admissionId:a.id,programId:a.programId}))}
     const waiting=new Map(enrollments.filter(e=>e.status===WAITING_HUMAN_ENROLLMENT_STATUS).map(e=>[e.programId,e.program.titleAr]))
     for(const app of admissions){
       if(!app.programId)continue
       const registered=enrollments.filter(e=>e.programId===app.programId)
       const multiple=admissions.filter(a=>a.programId===app.programId).length>1
       const reserved=campusOwnWaitingReservation(app,user.id)||(!registered.length&&isPrePlanHumanWaitingAdmission(app))
       if(!reserved)continue
       if(!registered.length||multiple||registered.some(e=>e.status==='PENDING_PAYMENT'))waiting.set(app.programId,registered[0]?.program.titleAr??app.program)
     }
     const facts=[...waiting].map(([,title])=>fact('برنامج «'+title+'»: بانتظار إطلاق الدفعة البشرية؛ لم يبدأ التسجيل الدراسي؛ لا تُحتسب فترة الانتظار قبل التفعيل من مدة الدراسة.'))
     return {status:'allowed',context,binding:currentBinding,facts:facts.length?facts:[fact('لا يظهر برنامج في حالة انتظار دفعة بشرية ضمن النطاق المحدد؛ لا توجد فترة انتظار قبل التفعيل في سجلك الحالي.')]}
   }
   const [enrollments,admissions]=await Promise.all([
     db.enrollment.findMany({where:{userId:user.id,...pr},select:{
       id:true,programId:true,status:true,studyMode:true,createdAt:true,academicStartedAt:true,renewedUntil:true,extensionDays:true,certificateNo:true,
       program:{select:{titleAr:true,...studyPeriodFields}}
     },orderBy:{createdAt:'desc'}}),
     db.admissionApplication.findMany({where:{...studentAdmissionOwnershipWhere(user),...pr},select:{
       id:true,programId:true,program:true,status:true,studyModeChoice:true,
       learningWaitingRegistration:{select:{userId:true,programId:true,activatedAt:true,releasedAt:true}}
     },orderBy:{createdAt:'desc'}}),
   ])
   if(!matchesScope(enrollments,admissions))return {status:'unavailable'}
   const now=new Date()
   const programs:{id:string;title:string;state:CampusProgram['state'];phase?:string;recordKind:'registration'|'application';studyMode:ReturnType<typeof parseStudentStudyMode>;applicantOnly:boolean}[]=enrollments.map(e=>({
      id:e.programId,title:e.program.titleAr,state:[...OPEN_ENROLLMENT_STATUSES,'EXPIRED','PENDING_PAYMENT',WAITING_HUMAN_ENROLLMENT_STATUS].includes(e.status)?campusEnrollmentProgramState(e,now):undefined,phase:e.status,recordKind:'registration',
      studyMode:parseStudentStudyMode(e.studyMode),applicantOnly:e.status==='PENDING_PAYMENT'||e.status===WAITING_HUMAN_ENROLLMENT_STATUS,
   }))
   const enrolled=new Set(enrollments.map(e=>e.programId))
   const proposed=new Set(admissions.filter(app=>app.programId&&!enrolled.has(app.programId)&&isPrePlanHumanWaitingAdmission(app)).map(app=>app.id))
   for(const app of admissions){
     if(!app.programId)continue
     const registered=programs.filter(p=>p.id===app.programId&&p.recordKind==='registration')
     const multiple=admissions.filter(a=>a.programId===app.programId).length>1
     let state:CampusProgram['state']=campusApplicationProgramState(app.status)
     if((campusOwnWaitingReservation(app,user.id)||proposed.has(app.id))&&state!=='rejected')state='waiting'
     // A single current application linked by programme to a pending
     // registration retains the portal's waiting-state behaviour. Several
     // own applications are distinct records; do not overwrite one another.
     if(registered.length&&!multiple){
       const applicant=registered.find(p=>p.applicantOnly)
       if(applicant&&state==='waiting')applicant.state='waiting'
       continue
     }
     programs.push({id:app.programId,title:app.program,state,phase:app.status,recordKind:'application',
       studyMode:parseStudentStudyMode(app.studyModeChoice),applicantOnly:true})
   }
   const currentBinding={...binding,enrolled:enrollments.map(e=>({enrollmentId:e.id,programId:e.programId})),admissions:admissions.map(a=>({admissionId:a.id,programId:a.programId}))}
   context.programs=[...new Set(programs.map(p=>p.id))].map(id=>{
     const entries=programs.filter(e=>e.id===id),p=entries[0]
     return {id:p.id,title:p.title,state:entries.every(e=>e.state===p.state)?p.state:undefined,
       studyMode:entries.every(e=>e.studyMode===p.studyMode)?p.studyMode??undefined:undefined,
       applicantOnly:entries.every(e=>e.applicantOnly),supervisor:null}
   })
   if(!programs.length)return {status:'allowed',context,binding:currentBinding,facts:[...out,fact('لا يظهر برنامج مرتبط بحسابك في النطاق المطلوب.')]}
   const phases:Record<string,string>={THESIS:'في مرحلة إعداد بحث التخرج',SUPERVISOR_ASSIGNED:'تم تعيين المشرف وبانتظار تفعيل الدراسة',COMPLETED:'التسجيل مكتمل دون شهادة صادرة مرتبطة به'}
   const applicationPhases:Record<string,string>={DOCUMENTS_NEED_REPLACEMENT:'مطلوب استبدال مستندات في طلب الالتحاق؛ راجع مكتب القبول لمعرفة المستندات المطلوبة',CERTIFIED:'حالة طلب الالتحاق: تم إصدار الشهادة؛ هذه حالة الطلب لا حالة التسجيل الدراسي'}
   const describe=(p:typeof programs[number],includeWaitingNote:boolean)=>(p.recordKind==='application'&&p.phase&&applicationPhases[p.phase]&&p.state!=='waiting'?applicationPhases[p.phase]:p.state==='active'&&p.phase&&phases[p.phase]?phases[p.phase]:p.state?states[p.state]:'حالة التسجيل غير معروفة من السجل')+
     (p.studyMode==='HUMAN_LECTURER'?'؛ دراسة بمحاضر بشري':p.studyMode==='AI_SELF_STUDY'?'؛ دراسة ذاتية بالذكاء الاصطناعي':'')+
     (includeWaitingNote&&p.state==='waiting'&&p.applicantOnly?'؛ لم يبدأ التسجيل الدراسي؛ لا تُحتسب فترة الانتظار قبل التفعيل من مدة الدراسة.':'')
   const includeWaitingNote=focus!=='study_state'
   for(const id of new Set(programs.map(p=>p.id))){
     const entries=programs.filter(p=>p.id===id)
     out.push(fact('برنامج «'+entries[0].title+'»: '+(entries.length===1?describe(entries[0],includeWaitingNote):
       'يظهر أكثر من سجل مرتبط بهذا البرنامج؛ حالات السجلات: '+entries.map(e=>(e.recordKind==='application'?'طلب التحاق: ':'تسجيل: ')+describe(e,includeWaitingNote)).join(' | '))))
   }
   return {status:'allowed',facts:out,context,binding:currentBinding}
 }catch{return {status:'unavailable'}}
}
export async function verifyCampusAccountScope(scope:CampusBoundScope,expected?:readonly string[],focus?:CampusAccountContextFocus):Promise<'allowed'|'denied'|'unavailable'>{
 const current=await readAccountSnapshot(scope,focus)
 if(current.status!=='allowed')return current.status
 const values=current.facts.filter(f=>!f.outcome||f.outcome==='answer').map(f=>f.value)
 return !expected||JSON.stringify(values)===JSON.stringify(expected)?'allowed':'unavailable'
}
export async function readBoundCampusAccount(scope:CampusBoundScope,context:CampusContext,focus?:CampusAccountContextFocus):Promise<CampusTypedFact[]>{
 if(context.role!==scope.role)return [fact('تغيّرت حالة الحساب منذ قراءة السياق.','unavailable')]
 const read=await readAccountSnapshot(scope,focus)
 return read.status==='allowed'?read.facts:[fact(read.status==='denied'?'تغيّرت صلاحية الحساب؛ حدّث جلستك.':'تعذّر التحقق من حالة الحساب الحالية.',read.status)]
}

/** Initial account/cohort dialogue needs only this scope metadata. Do not
 * let unrelated invoices, certificates, or timetable failures block it. */
export async function readCampusAccountContext(focus?:'identity'|'programs',expectedActor?:Pick<CampusReadBinding,'actorId'|'role'|'actorEmailDigest'>){
 const result=await readAccountSnapshot(undefined,focus,expectedActor)
 if(result.status!=='allowed')throw Error('CAMPUS_ACCOUNT_CONTEXT_UNAVAILABLE')
 return {context:result.context,binding:result.binding}
}

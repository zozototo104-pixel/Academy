import {excludeTrainerPayments} from './trainer-portal-scope'
import { db } from './db'
import { isLecturesEnabledForProgram } from './lectures/config'

export function staffLectureScope(actor:{id:string;role:string}) {
  return actor.role==='ADMIN' ? {} :
    {OR:[{lecturerId:actor.id},{lecturerId:null,series:{supervisorId:actor.id}}]}
}

export async function staffSchedule(actor:{id:string;role:string},question='') {
  const now = new Date()
  const today = /اليوم/.test(question)
  const day = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Gaza',dateStyle:'short'})

  const sessions = await db.lectureSession.findMany({
    where:{...staffLectureScope(actor),status:{in:['SCHEDULED','LIVE']},endsAt:{gt:now}},
    select:{title:true,startsAt:true,series:{select:{programId:true}}},orderBy:{startsAt:'asc'},
  })
  const upcoming = sessions.filter(s=>isLecturesEnabledForProgram(s.series.programId) &&
    (!today || s.startsAt<=now || day.format(s.startsAt)===day.format(now)))
  const prefix = today ? 'اليوم بتوقيت غزة · ' : ''
  const [next] = upcoming
  return prefix + (next ? 'المحاضرات الجارية والقادمة '+upcoming.length+' · أقربها «'+next.title+'» '+
    next.startsAt.toLocaleString('ar',{timeZone:'Asia/Gaza'})+' بتوقيت غزة' : 'لا محاضرات جارية أو قادمة في نطاق الحساب.')
}

/** Count a payment only when every nonnull relation agrees with one
 * currently assigned student/programme pair. Cross-program invoices must
 * not inflate the supervisor's scope via a single matching link. */
export async function countAssignedUnpaidInvoices(pairs:{userId:string;programId:string}[]){
  if(!pairs.length)return 0
  return db.payment.count({where:{status:'UNPAID',AND:[excludeTrainerPayments,{OR:pairs.map(pair=>({
    AND:[
      {OR:[{userId:null},{userId:pair.userId}]},
      {OR:[{admissionId:null},{admission:{is:pair}}]},
      {OR:[{enrollmentId:null},{enrollment:{is:pair}}]},
      {OR:[{admission:{is:pair}},{enrollment:{is:pair}}]},
    ],
  }))}]}})
}

export async function assignedStaffFacts(pairs:{userId:string;programId:string}[]) {
  if(!pairs.length) return {exams:'لا توجد برامج معيّنة للمراجعة.',finance:'لا توجد برامج معيّنة لمتابعة الفواتير.',research:'لا توجد برامج معيّنة لمتابعة الرسائل.'}
  const [units,finals,theses,unpaid] = await Promise.all([
    db.examAttempt.count({where:{appealStatus:'PENDING',OR:pairs.map(({userId,programId})=>({userId,exam:{unit:{programId}}}))}}),
    db.programExamAttempt.count({where:{appealStatus:'PENDING',OR:pairs.map(({userId,programId})=>({userId,exam:{programId}}))}}),
    db.thesisSubmission.count({where:{admission:{is:{OR:pairs}}}}),
    countAssignedUnpaidInvoices(pairs),
  ])
  return {
    exams:'طلبات مراجعة الدرجات المعلقة · الوحدات '+units+' · الفصول '+finals,
    finance:'الفواتير غير المسدّدة المرتبطة ببرامج طلابك المعيّنين '+unpaid,
    research:'تسليمات الرسائل المرتبطة ببرامج طلابك المعيّنين '+theses,
  }
}

export async function staffCertificates(question:string, pairs?:{userId:string;programId:string}[]): Promise<Record<string,string>> {
  if (!/شهاد|تخرج/.test(question.normalize('NFKC').replace(/[ً-ْـ]/g,''))) return {}
  if (pairs && !pairs.length) return {certificates:'الشهادات · لا توجد تسجيلات معيّنة لفحصها.'}
  const {certificateCandidates} = await import('./certificate-candidates')
  const {counts,total}=await certificateCandidates(null,80,pairs)
  return {certificates:'الشهادات · من أحدث '+total+' طلبًا مرشحًا ضمن نطاق الحساب (حتى 80)، الجاهز للإصدار '+counts.ready+' وغير المستوفي '+counts.blocked}
}

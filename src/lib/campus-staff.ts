import { db } from './db'
import { isLecturesEnabledForProgram } from './lectures/config'

export function staffLectureScope(actor:{id:string;role:string}) {
  return actor.role==='ADMIN' ? {} :
    {OR:[{lecturerId:actor.id},{lecturerId:null,series:{supervisorId:actor.id}}]}
}

export async function staffSchedule(actor:{id:string;role:string}) {
  const sessions = await db.lectureSession.findMany({
    where:{...staffLectureScope(actor),status:{in:['SCHEDULED','LIVE']},endsAt:{gt:new Date()}},
    select:{title:true,startsAt:true,series:{select:{programId:true}}},orderBy:{startsAt:'asc'},
  })
  const upcoming = sessions.filter(s=>isLecturesEnabledForProgram(s.series.programId))
  const [next] = upcoming
  return next ? 'المحاضرات الجارية والقادمة '+upcoming.length+' · أقربها «'+next.title+'» '+
    next.startsAt.toLocaleString('ar',{timeZone:'Asia/Gaza'})+' بتوقيت غزة' : 'لا محاضرات جارية أو قادمة في نطاق الحساب.'
}

export async function assignedStaffFacts(pairs:{userId:string;programId:string}[]) {
  if(!pairs.length) return {exams:'لا توجد برامج معيّنة للمراجعة.',finance:'لا توجد برامج معيّنة لمتابعة الفواتير.',research:'لا توجد برامج معيّنة لمتابعة الرسائل.'}
  const [units,finals,theses,unpaid] = await Promise.all([
    db.examAttempt.count({where:{appealStatus:'PENDING',OR:pairs.map(({userId,programId})=>({userId,exam:{unit:{programId}}}))}}),
    db.programExamAttempt.count({where:{appealStatus:'PENDING',OR:pairs.map(({userId,programId})=>({userId,exam:{programId}}))}}),
    db.thesisSubmission.count({where:{admission:{is:{OR:pairs}}}}),
    db.payment.count({where:{status:'UNPAID',OR:[{admission:{is:{OR:pairs}}},{enrollment:{is:{OR:pairs}}}]}}),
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

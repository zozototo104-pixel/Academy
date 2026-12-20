import { NextRequest } from 'next/server'
import { GET as readThesis } from '@/app/api/thesis/route'
import { db } from './db'
import { deriveThesisJourney } from './thesis-journey'
import type { CampusContext } from './campus-context'

// The official handler reads the current cookies. No request leaves this process.
export async function campusThesis(userId:string, programId:string, context:CampusContext) {
  const program=context.programs.find(p=>p.id===programId && !p.applicantOnly)
  if(context.role!=='STUDENT'||!program||program.state==='EXPIRED')
    return {detail:'تعذّر فتح بحث هذا التسجيل. راجع حالة البرنامج في الاستقبال.'}
  if(program.researchRequired===false)
    return {detail:'بحث التخرج غير مطلوب في «'+program.title+'». للنشر افتح بوابة الباحث من مركز الأبحاث.'}
  const applications=await db.admissionApplication.findMany({
    where:{userId,programId,status:{not:'REJECTED'}}, select:{id:true}, take:2,
  })
  if(applications.length!==1)
    return {detail:'لم نتمكن من تحديد طلب دراسة واحد لبرنامج «'+program.title+'». اطلب مراجعة الربط من مكتب الأبحاث.'}
  const admissionId=applications[0].id
  const url=new URL('https://campus.invalid/api/thesis')
  url.searchParams.set('admissionId',admissionId)
  const response=await readThesis(new NextRequest(url))
  const history=context.cards.find(c=>c.label==='بحث التخرج' && c.programId===programId)
  const unavailable='تعذّر تحميل البحث. أعد فتح المكتب للمحاولة مجددًا.'
  if(!response.ok) return {detail:[history?.detail,response.status===404
    ? 'لا توجد مساحة تسليم متاحة لهذا التسجيل في بوابة الرسائل. راجع مكتب الأبحاث لمتابعة أرشيفك.'
    : unavailable].filter(Boolean).join('\n')}
  const data=await response.json()
  if(data.admission?.id!==admissionId || data.admission.programId!==programId) return {detail:unavailable}
  const registration=data.admissions.find((item:{id:string})=>item.id===admissionId)
  const journey=deriveThesisJourney({
    admissionStatus:data.admission.status,enrollmentStatus:registration?.enrollmentStatus,gate:data.thesisGate,
    titleRequest:data.titleRequests?.[0],thesis:data.thesis,titleScopeClear:data.titleScopeClear,
    deadlineExpired:data.deadline?.expired,
  })
  const current=journey.filter(s=>s.state==='CURRENT'||s.state==='ATTENTION')
  const detail=[history?.detail,...current.map(s=>s.title+' · '+s.detail),
    ...(data.thesisGate?.reasons ?? [])].filter(Boolean).join('\n')
  return {admissionId,detail:detail||'راجع مراحل البحث وملاحظات المشرف في مكتب البحث.'}
}

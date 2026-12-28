import { notFound } from 'next/navigation'
import { PaymentsTab, CertificatesTab } from '@/components/aact/DashboardExtras'
import { getCurrentUser } from '@/lib/auth'
import { shouldRequireEmailVerification } from '@/lib/email-verification'

export default async function Counter({params,searchParams}:{
  params:Promise<{desk:string}>
  searchParams:Promise<{invoice?:string|string[];plan?:string|string[];section?:string|string[];programId?:string|string[];studentId?:string|string[];admissionId?:string|string[]}>
}) {
  const {desk}=await params
  if(!['payments','certs','supervisor','admin','cohorts','researcher','thesis'].includes(desk)) notFound()
  const user=await getCurrentUser()
  if(user && user.status!=='ACTIVE') return <p dir="rtl">الحساب غير نشط. راجع مكتب الدعم.</p>
  if(!user) return <p dir="rtl">لم نجد جلسة نشطة. تحقّق من حسابك في المقر.</p>
  if(desk==='supervisor'){
    if(user.role!=='SUPERVISOR') return <p dir="rtl">مكتب المتابعة للمشرفين فقط. ارجع إلى الاستقبال لخدمات حسابك.</p>
    const {studentId,programId,admissionId,section}=await searchParams
    const {SupervisorView}=await import('@/components/aact/SupervisorView')
    if(studentId!==undefined||programId!==undefined||admissionId!==undefined){
      const {parseSupervisorTarget}=await import('@/lib/supervisor-service-target')
      const target=parseSupervisorTarget({studentId,programId,admissionId})
      const {verifySupervisorServiceTarget}=await import('@/lib/campus-supervisor-service-target')
      if(!target||(section!=='students'&&section!=='review')||!await verifySupervisorServiceTarget(user,target))
        return <p dir="rtl">الطالب والبرنامج غير متاحين ضمن نطاق إشرافك الحالي. أعد السؤال من المقر.</p>
      if(section==='review'){
        const {SupervisorGradeReviewTab}=await import('@/components/aact/SupervisorGradeReviewTab')
        return <main dir="rtl" className="bg-slate-50 p-3 text-slate-900"><SupervisorGradeReviewTab key={target.admissionId} target={target}/></main>
      }
      return <main dir="rtl" className="bg-slate-50 p-3 text-slate-900"><SupervisorView key={target.admissionId} target={target}/></main>
    }
    return <main dir="rtl" className="bg-slate-50 p-3 text-slate-900"><SupervisorView initialSection={typeof section==="string"?section:undefined}/></main>
  }
  if(desk==='admin'){
    if(user.role!=='ADMIN') return <p dir="rtl">إدارة المقر مخصصة للإدارة. ارجع إلى الاستقبال لخدمات حسابك.</p>
    const {section}=await searchParams
    const {default:CampusAdmin}=await import('@/components/campus/CampusAdmin')
    return <main dir="rtl" className="bg-slate-50 p-3 text-slate-900"><CampusAdmin initialSection={typeof section==="string"?section:undefined}/></main>
  }
  if(user.role!=='STUDENT') return <p dir="rtl">هذه معاملة طلابية. ارجع إلى مكتبك لعرض الخدمات الخاصة بدورك.</p>
  if(shouldRequireEmailVerification(user)) return <p dir="rtl">أكّد بريد حسابك أولًا ثم ارجع إلى المكتب.</p>
  if(desk==='researcher'){
    const {ResearchCounter}=await import('@/components/campus/ResearchCounter')
    return <main dir="rtl" className="min-w-0 bg-slate-50 p-3 text-slate-900"><ResearchCounter/></main>
  }
  if(desk==='thesis'){
    const {programId}=await searchParams
    if(typeof programId!=='string'||!/^[a-zA-Z0-9_-]+$/.test(programId)) notFound()
    const {readCampusContext}=await import('@/lib/campus-context')
    const {campusThesis}=await import('@/lib/campus-thesis')
    const context=await readCampusContext(programId)
    const {admissionId,detail}=await campusThesis(user.id,programId,context)
    if(!admissionId) return <p dir="rtl" className="whitespace-pre-line p-4">{detail}</p>
    const program=context.programs.find(p=>p.id===programId)
    const {StudentThesisTab}=await import('@/components/aact/StudentThesisTab')
    return <main dir="rtl" className="min-w-0 bg-slate-50 p-3 text-slate-900">
      <h1 className="mb-3 font-bold">بحث التخرج والمناقشة · {program?.title}</h1>
      <StudentThesisTab fixedAdmissionId={admissionId}/>
    </main>
  }
  if(desk==='cohorts'){
    const {programId}=await searchParams
    if(programId!==undefined&&(typeof programId!=='string'||!/^[a-zA-Z0-9_-]+$/.test(programId))) notFound()
    const {StudentLearningCohorts}=await import('@/components/aact/StudentLearningCohorts')
    return <main dir="rtl" className="bg-slate-50 p-3 text-slate-900"><StudentLearningCohorts key={programId} programId={programId}/></main>
  }
  const {invoice,plan}=await searchParams
  if(plan!==undefined && (desk!=='payments'||invoice!==undefined||typeof plan!=='string'||!/^[a-zA-Z0-9_-]+$/.test(plan))) notFound()
  return <main dir="rtl" className="min-h-dvh bg-[#fffdf7] p-3 text-slate-900">
    {desk==='payments' ? <PaymentsTab key={user.id+':'+(plan??'')} campusCounter refundViewerId={user.id} requestedPlan={plan} requestedInvoice={typeof invoice==='string'?invoice:undefined}/> : <CertificatesTab/>}
  </main>
}

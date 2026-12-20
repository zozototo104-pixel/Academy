import { notFound } from 'next/navigation'
import { PaymentsTab, CertificatesTab } from '@/components/aact/DashboardExtras'
import { getCurrentUser } from '@/lib/auth'
import { shouldRequireEmailVerification } from '@/lib/email-verification'

export default async function Counter({params,searchParams}:{
  params:Promise<{desk:string}>
  searchParams:Promise<{invoice?:string|string[];section?:string|string[];programId?:string|string[]}>
}) {
  const {desk}=await params
  if(!['payments','certs','supervisor','admin','cohorts'].includes(desk)) notFound()
  const user=await getCurrentUser()
  if(!user) return <p dir="rtl">لم نجد جلسة نشطة. تحقّق من حسابك في المقر.</p>
  if(desk==='supervisor'){
    if(user.role!=='SUPERVISOR') return <p dir="rtl">مكتب المتابعة للمشرفين فقط. ارجع إلى الاستقبال لخدمات حسابك.</p>
    const {SupervisorView}=await import('@/components/aact/SupervisorView')
    return <main dir="rtl" className="bg-slate-50 p-3 text-slate-900"><SupervisorView/></main>
  }
  if(desk==='admin'){
    if(user.role!=='ADMIN') return <p dir="rtl">إدارة المقر مخصصة للإدارة. ارجع إلى الاستقبال لخدمات حسابك.</p>
    const {section}=await searchParams
    const {default:CampusAdmin}=await import('@/components/campus/CampusAdmin')
    return <main dir="rtl" className="bg-slate-50 p-3 text-slate-900"><CampusAdmin initialSection={typeof section==="string"?section:undefined}/></main>
  }
  if(user.role!=='STUDENT') return <p dir="rtl">هذه معاملة طلابية. ارجع إلى مكتبك لعرض الخدمات الخاصة بدورك.</p>
  if(shouldRequireEmailVerification(user)) return <p dir="rtl">أكّد بريد حسابك أولًا ثم ارجع إلى المكتب.</p>
  if(desk==='cohorts'){
    const {programId}=await searchParams
    if(programId!==undefined&&(typeof programId!=='string'||!/^[a-zA-Z0-9_-]+$/.test(programId))) notFound()
    const {StudentLearningCohorts}=await import('@/components/aact/StudentLearningCohorts')
    return <main dir="rtl" className="bg-slate-50 p-3 text-slate-900"><StudentLearningCohorts key={programId} programId={programId}/></main>
  }
  const {invoice}=await searchParams
  return <main dir="rtl" className="min-h-dvh bg-[#fffdf7] p-3 text-slate-900">
    {desk==='payments' ? <PaymentsTab campusCounter requestedInvoice={typeof invoice==='string'?invoice:undefined}/> : <CertificatesTab/>}
  </main>
}

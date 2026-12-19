import { notFound } from 'next/navigation'
import { PaymentsTab, CertificatesTab } from '@/components/aact/DashboardExtras'
import { getCurrentUser } from '@/lib/auth'
import { shouldRequireEmailVerification } from '@/lib/email-verification'

export default async function Counter({params,searchParams}:{
  params:Promise<{desk:string}>
  searchParams:Promise<{invoice?:string|string[]}>
}) {
  const {desk}=await params
  if(desk!=='payments' && desk!=='certs') notFound()
  const user=await getCurrentUser()
  if(!user) return <p dir="rtl">لم نجد جلسة نشطة. تحقّق من حسابك في المقر.</p>
  if(user.role!=='STUDENT') return <p dir="rtl">هذه معاملة طلابية. ارجع إلى مكتبك لعرض الخدمات الخاصة بدورك.</p>
  if(shouldRequireEmailVerification(user)) return <p dir="rtl">أكّد بريد حسابك أولًا ثم ارجع إلى المكتب.</p>
  const {invoice}=await searchParams
  return <main dir="rtl" className="min-h-dvh bg-[#fffdf7] p-3 text-slate-900">
    {desk==='payments' ? <PaymentsTab requestedInvoice={typeof invoice==='string'?invoice:undefined}/> : <CertificatesTab/>}
  </main>
}

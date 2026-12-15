import Link from 'next/link'
import type { Metadata } from 'next'
import { getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { accreditationCategoryInvoiceSettled, accreditationHolderName, applicationFeeSettled, mapPortalCertificate, portalAccreditationStatus } from '@/lib/accreditation-certificate'
import { trainerApplicationWhere, trainerPaymentWhere, trainerPortalHref } from '@/lib/trainer-portal-scope'
import { TrainerPortalDocuments } from './TrainerPortalDocuments'
import { PaymentsTab } from '@/components/aact/DashboardExtras'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'بوابة المدرّب', robots: { index: false, follow: false } }

export default async function TrainerPage({ searchParams }: { searchParams: Promise<{ request?: string }> }) {
  const user = await getCurrentUser()
  const { request } = await searchParams
  const built = user ? await db.agentApplication.findMany({
    where: trainerApplicationWhere(user),
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true, repName: true, orgName: true, country: true, status: true, createdAt: true,
      accreditationType: true,
    },
  }) : []
  const selected = request ? built.find((item) => item.id === request) : built[0]
  const [certs, fees] = selected && user ? await Promise.all([
    db.certificate.findMany({
      where: { agentId: selected.id, type: 'ACCREDITATION', legacy: false, comprehensiveExamId: null },
      orderBy: { issuedAt: 'desc' },
    }),
    db.payment.findMany({
      where: trainerPaymentWhere(user, selected.id),
      select: { purpose: true, amount: true, amountCents: true, status: true },
    }),
  ]) : [[], []]
  const applicationSettled = fees.some((fee) => fee.purpose === 'ACCREDITATION_FEE' && applicationFeeSettled(fee))
  const categorySettled = fees.some((fee) => fee.purpose === 'ACCREDITATION' && accreditationCategoryInvoiceSettled(fee))
  const renderable = selected?.status === 'APPROVED' ? certs.map((cert) => ({ ...mapPortalCertificate(cert), issuedAt: cert.issuedAt.toISOString() })) : []
  const accreditation = portalAccreditationStatus(certs)
  let status = applicationSettled ? 'الطلب قيد المراجعة' : 'الطلب بانتظار تسوية رسوم التقديم'
  if (selected?.status === 'REJECTED') status = 'الطلب غير مقبول'
  if (selected?.status === 'REVOKED') status = 'اعتماد ملغى'
  if (selected?.status === 'APPROVED') {
    if (accreditation === 'ACTIVE') status = 'مدرّب معتمد'
    else if (accreditation === 'REVOKED') status = 'اعتماد ملغى'
    else status = categorySettled ? 'الطلب مقبول، بانتظار إصدار الشهادة' : 'الطلب مقبول، بانتظار تسوية رسوم الاعتماد'
  }

  return <main dir="rtl" className="min-h-screen bg-[#f6f0e3] px-4 py-8 text-[#0f2b46]">
    <div className="mx-auto max-w-4xl space-y-6">
      <header className="rounded-2xl bg-[#0f2b46] p-6 text-white">
        <p className="text-sm text-[#e0b83a]">الأكاديمية الأمريكية للاستشارات والتدريب</p>
        <h1 className="mt-2 text-2xl font-black">بوابة المدرّب</h1>
        <p className="mt-2 text-sm">طلب اعتمادك المهني، فواتيره، وشهادتك وكارنيهك.</p>
        {selected && <Link href="/dashboard" className="mt-3 inline-block text-sm font-bold text-[#e0b83a] underline">الانتقال إلى لوحة الطالب</Link>}
      </header>
      {!selected ? <section className="rounded-xl bg-white p-5 shadow-sm">
        {!user ? <Link href="/login" className="font-bold underline">سجّل الدخول بحسابك لمتابعة طلب الاعتماد</Link>
          : <><p>لا يوجد طلب اعتماد مدرّب بهذا الحساب في العرض المحدد.</p><Link href="/agent" className="mt-2 inline-block font-bold underline">الوكالة وطلبات الاعتماد</Link></>}
      </section> : <>
        {built.length > 1 && <nav aria-label="طلبات اعتماد المدرّب" className="flex flex-wrap gap-2">
          {built.map((item) => <Link key={item.id} href={trainerPortalHref({ requestId: item.id })}
            aria-current={selected.id === item.id ? 'page' : undefined} className="rounded-md bg-white px-3 py-2 text-sm underline">
            طلب {item.createdAt.toLocaleDateString('ar-EG')}
          </Link>)}
        </nav>}
        <section className="rounded-xl bg-white p-5 shadow-sm">
          <h2 className="text-lg font-black">{accreditationHolderName(selected)}</h2>
          <p className="mt-1 text-sm">{selected.country}</p>
          <p className="mt-2 font-bold">{status}</p>
          {selected.status === 'PENDING' && <p className="mt-2 text-sm">رسوم تقديم الطلب غير مستردة. تصدر فاتورة رسوم فئة الاعتماد بعد موافقة الإدارة.</p>}
        </section>
        <section aria-label="فواتير اعتماد المدرّب" className="space-y-3">
          <h2 className="text-lg font-black">فواتير ومنح طلب اعتماد المدرّب</h2>
          <PaymentsTab key={selected.id} trainerRequestId={selected.id} trainerPaymentClosed={['REJECTED', 'REVOKED'].includes(selected.status)} />
        </section>
        <TrainerPortalDocuments certificates={renderable} />
      </>}
    </div>
  </main>
}

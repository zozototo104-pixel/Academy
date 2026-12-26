import type { Metadata } from 'next'
import { headers } from 'next/headers'
import QRCode from 'qrcode'
import { db } from '@/lib/db'
import { displayedCertificateSerial } from '@/lib/legacy-certificate-files'
import { checkRateLimit, clientIpFromHeaders } from '@/lib/rate-limit'
import { buildCertificateCredential, certificateVerificationUrl, resolveCertificateAccessMode, verifyCertificateCredential } from '@/lib/w3c/certificate-credential'
import { captureCertificateBinding, certificateSnapshotCurrent } from '@/lib/certificate-read-snapshot'
import { researcherCertificateState } from '@/lib/academic-research'
import { evaluateCertificateRecordEligibility } from '@/lib/certificate-eligibility'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'التحقق من شهادة AACT',
  description: 'صفحة تحقق إلكترونية من شهادة صادرة عن الأكاديمية الأمريكية للاستشارات والتدريب.',
  robots: { index: false, follow: false, nocache: true },
}

type PageProps = { params: Promise<{ token: string }> }

function fmt(value: Date | string | null | undefined) {
  if (!value) return '—'
  const d = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleDateString('ar-EG', { year: 'numeric', month: 'long', day: 'numeric' })
}

// رموز QR الحقيقية 32 حرفًا سداسيًا (createCertificateQrToken). أي مدخل
// بغير هذا الشكل هو بحث برقم تسلسلي/قديم قابل للتعداد، فيخضع لحدّ المحاولات
// قبل لمس قاعدة البيانات — بنفس مكوّنات حدّ واجهة التحقق العامة
// (checkRateLimit: ‏20 محاولة/10 دقائق للرقم الواحد، و3 أضعافها لعنوان IP).
const QR_TOKEN_SHAPE = /^[0-9a-f]{32}$/i

export default async function CertificateVerifyPage({ params }: PageProps) {
  const { token } = await Promise.resolve(params)
  const clean = decodeURIComponent(token || '').trim()

  if (clean && !QR_TOKEN_SHAPE.test(clean)) {
    const ip = clientIpFromHeaders(await headers())
    const ipLimit = checkRateLimit(`certificates:verify-page:ip:${ip}`, 60, 10 * 60 * 1000)
    const subjectLimit = ipLimit.ok
      ? checkRateLimit(`certificates:verify-page:subject:${clean.toLowerCase()}`, 20, 10 * 60 * 1000)
      : ipLimit
    if (!subjectLimit.ok) {
      return (
        <main dir="rtl" className="min-h-screen bg-[#f8fafc] px-4 py-12">
          <section className="mx-auto max-w-2xl rounded-3xl border border-amber-200 bg-white p-8 text-center shadow-sm">
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-amber-50 text-2xl text-amber-600">!</div>
            <h1 className="text-2xl font-black text-amber-700">محاولات تحقق كثيرة</h1>
            <p className="mt-3 text-sm font-bold leading-7 text-slate-600">تم تجاوز حد محاولات التحقق بالرقم التسلسلي مؤقتًا. انتظر قليلًا ثم حاول مرة أخرى، أو امسح رمز QR المطبوع على الشهادة نفسها.</p>
            <a href="/?view=verify" className="mt-6 inline-flex rounded-xl bg-[#0f2b46] px-5 py-3 text-sm font-black text-[#f5f0e1]">العودة إلى صفحة التحقق</a>
          </section>
        </main>
      )
    }
  }

  const cert = clean
    ? await db.certificate.findFirst({
        where: { OR: [{ qrToken: clean }, { serial: clean }, { legacySerial: clean }] },
        select: {
          id: true,
          serial: true,
          legacySerial: true,
          qrPosition: true,
          qrToken: true,
          type: true,
        legacy: true,
          holderName: true,
          program: true,
          grade: true,
          country: true,
          issuedAt: true,
          valid: true,
          revokedAt: true,
          userId: true,
          enrollmentId: true,
          admissionId: true,
          agentId: true,
        },
      })
    : null

  if (!cert) {
    return (
      <main dir="rtl" className="min-h-screen bg-[#f8fafc] px-4 py-12">
        <section className="mx-auto max-w-2xl rounded-3xl border border-red-200 bg-white p-8 text-center shadow-sm">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-red-50 text-2xl text-red-600">!</div>
          <h1 className="text-2xl font-black text-red-700">تعذر التحقق من الشهادة</h1>
          <p className="mt-3 text-sm font-bold leading-7 text-slate-600">الرابط غير صحيح أو أن رمز التحقق غير موجود في سجلات الأكاديمية.</p>
          <a href="/?view=verify" className="mt-6 inline-flex rounded-xl bg-[#0f2b46] px-5 py-3 text-sm font-black text-[#f5f0e1]">العودة إلى صفحة التحقق</a>
        </section>
      </main>
    )
  }

  // وضع الوصول يقرر ما يُعرض: الرمز نفسه = تفاصيل كاملة؛ الرقم التسلسلي أو
  // القديم = الحد الأدنى العام فقط (الاسم، البرنامج، الرقم المعروض، حالة
  // الصلاحية) — بلا تقدير وبلا qrToken وبلا رابط PDF، وبلا QR لأنه يشفر
  // رابطًا مبنيًا على الرمز.
  const binding=await captureCertificateBinding(cert)
  const accessMode = resolveCertificateAccessMode(cert, clean)
  const viaToken = accessMode === 'TOKEN'
  // شهادة الباحث سنوية: ساعة ملف الباحث هي الحقيقة (منتهية قبل مسح الكرون
  // وبعده، وسارية فور التجديد)؛ بقية الأنواع بقاعدتها القائمة.
  const researcherProfile = cert.type === 'ACADEMIC_RESEARCHER'
    ? await db.academicResearcherProfile.findUnique({
        where: { certificateId: cert.id },
        select: { status: true, expiresAt: true, revokedAt: true, deletedAt: true },
      }).catch(() => null)
    : null
  const researcherState = researcherCertificateState(cert, researcherProfile)
  const eligibilityOk=cert.type!=='PROGRAM_COMPLETION'||(await evaluateCertificateRecordEligibility(cert)).ok
  const effectiveValid = researcherState ? researcherState === 'VALID' : cert.valid&&!cert.revokedAt&&eligibilityOk
  const credential = buildCertificateCredential({ ...cert, serial: displayedCertificateSerial(cert), valid: effectiveValid }, { accessMode })
  const verificationUrl = viaToken ? certificateVerificationUrl(cert) : ''
  const qr = viaToken ? await QRCode.toDataURL(verificationUrl, { width: 180, margin: 1 }).catch(() => '') : ''
  const proofOk = verifyCertificateCredential(credential)
  if(!await certificateSnapshotCurrent(cert,binding))return <main dir="rtl"><p>تغيرت حالة الشهادة. أعد التحقق من سجل الأكاديمية.</p><a href="/?view=verify">العودة إلى صفحة التحقق</a></main>

  return (
    <main dir="rtl" className="min-h-screen bg-gradient-to-b from-[#f8fafc] to-[#f7edd0]/40 px-4 py-10">
      <section className="mx-auto max-w-4xl overflow-hidden rounded-[2rem] border border-[#c9a227]/30 bg-white shadow-xl">
        <div className="bg-[#0f2b46] px-6 py-7 text-[#f5f0e1] sm:px-10">
          <p className="text-xs font-black tracking-[0.25em] text-[#c9a227]" dir="ltr">AACT VERIFICATION</p>
          <h1 className="mt-2 text-2xl font-black sm:text-3xl">التحقق الرسمي من الشهادة</h1>
          <p className="mt-2 text-sm font-bold leading-7 text-blue-100">هذه الصفحة تعرض حالة الشهادة وملف JSON قابل للتحقق وفق نموذج W3C Verifiable Credentials.</p>
        </div>

        <div className={`grid gap-6 p-6 sm:p-10 ${viaToken ? 'sm:grid-cols-[1fr_240px]' : ''}`}>
          <div className="space-y-4">
            <div className={`rounded-2xl border p-4 ${effectiveValid ? 'border-emerald-200 bg-emerald-50' : 'border-amber-200 bg-amber-50'}`}>
              <p className={`text-lg font-black ${effectiveValid ? 'text-emerald-700' : 'text-amber-700'}`}>{effectiveValid ? 'الشهادة صالحة ومسجلة' : researcherState === 'EXPIRED' ? `انتهت صلاحية الاعتماد السنوي بتاريخ ${fmt(researcherProfile?.expiresAt)} — يتطلب التجديد لدى الإدارة` : 'الشهادة موجودة لكنها غير فعالة'}</p>
              <p className="mt-1 text-xs font-bold text-slate-600">حالة التوقيع الداخلي: {proofOk ? 'تم التحقق من سلامة JSON' : 'تعذر التحقق من سلامة JSON'}</p>
            </div>

            <div className="grid gap-3 text-sm sm:grid-cols-2">
              <Info label="صاحب الشهادة" value={cert.holderName} />
              <Info label="الرقم التسلسلي" value={displayedCertificateSerial(cert)} ltr />
              <Info label="البرنامج / الاعتماد" value={cert.program} wide />
              {viaToken ? (
                <>
                  <Info label="التقدير" value={cert.grade || '—'} />
                  <Info label="الدولة" value={cert.country || '—'} />
                  <Info label="تاريخ الإصدار" value={fmt(cert.issuedAt)} />
                </>
              ) : null}
            </div>

            {cert.type === 'COMPREHENSIVE_EXAM' ? (
              <div className="rounded-2xl border border-teal-200 bg-teal-50 p-4">
                <p className="text-sm font-black text-teal-900">صدرت بناءً على اجتياز امتحان شامل لمعادلة مؤهل سابق</p>
                <p className="mt-1 text-xs font-bold leading-6 text-teal-800">التخصص: {cert.program}{viaToken ? <> — النتيجة: {cert.grade || '—'} — تاريخ الإصدار: {fmt(cert.issuedAt)}</> : null}</p>
              </div>
            ) : null}

            {viaToken ? (
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <p className="text-sm font-black text-[#0f2b46]">روابط التحقق</p>
                <div className="mt-3 space-y-2 text-xs font-bold">
                  <a className="block rounded-lg bg-white p-3 text-[#0f2b46] ring-1 ring-slate-200" href={verificationUrl} dir="ltr">{verificationUrl}</a>
                </div>
              </div>
            ) : (
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <p className="text-sm font-black text-[#0f2b46]">تم البحث بالرقم التسلسلي</p>
                <p className="mt-2 text-xs font-bold leading-6 text-slate-600">تظهر هنا بيانات التحقق العامة فقط. لعرض التقدير وملف الشهادة الرسمي، امسح رمز QR المطبوع على الشهادة نفسها، أو افتح التفاصيل من صفحة التحقق الرسمية ببيانات صاحب الشهادة (البريد المسجل وآخر 4 أرقام من الهاتف).</p>
                <a href="/?view=verify" className="mt-3 inline-flex rounded-xl bg-[#0f2b46] px-4 py-2 text-xs font-black text-[#f5f0e1]">فتح التفاصيل ببيانات صاحب الشهادة</a>
              </div>
            )}
          </div>

          {viaToken ? (
            <aside className="rounded-3xl border border-[#c9a227]/30 bg-[#fffaf0] p-5 text-center">
              {qr ? <img src={qr} alt="QR JSON-LD" className="mx-auto h-44 w-44 rounded-xl bg-white p-2 ring-1 ring-[#c9a227]/30" /> : null}
              <p className="mt-3 text-xs font-black text-[#0f2b46]">QR إلى صفحة التحقق الرسمية</p>
              <p className="mt-2 font-mono text-[11px] font-bold text-slate-500" dir="ltr">{cert.qrToken}</p>
              <a href={`/api/pdf/certificates/${encodeURIComponent(cert.qrToken)}`} className="mt-4 inline-flex w-full justify-center rounded-xl border border-[#c9a227] bg-white px-4 py-2 text-xs font-black text-[#a8841a]">PDF الشهادة</a>
            </aside>
          ) : null}
        </div>
      </section>
    </main>
  )
}

function Info({ label, value, ltr, wide }: { label: string; value: string; ltr?: boolean; wide?: boolean }) {
  return (
    <div className={`rounded-2xl border border-slate-100 bg-white p-4 ${wide ? 'sm:col-span-2' : ''}`}>
      <p className="text-[11px] font-black text-slate-400">{label}</p>
      <p className="mt-1 text-sm font-black text-[#0f2b46]" dir={ltr ? 'ltr' : 'rtl'}>{value}</p>
    </div>
  )
}

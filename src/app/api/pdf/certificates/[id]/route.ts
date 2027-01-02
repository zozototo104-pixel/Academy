import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { hasAgencyApplication, readAgencyCertificateOwner } from '@/lib/agency-certificate-owner'
import { certificateSnapshotCurrent } from '@/lib/certificate-read-snapshot'
import { resolveCertificateProgramBinding } from '@/lib/certificate-program-binding'
import { pdfDate, pdfResponse, pdfSafeText, renderOfficialPdf } from '@/lib/pdf/official'
import { certificateVerificationUrl, certificateCredentialUrl } from '@/lib/w3c/certificate-credential'
import { readStoredFile } from '@/lib/storage'
import { readLegacyCertificateStoredFile, sniffLegacyCertificateMime, stampLegacyCertificatePdf } from '@/lib/legacy-certificate-files'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type RouteContext = { params: Promise<{ id: string }> }

function certificateTypeLabel(type?: string | null) {
  const labels: Record<string, string> = {
    PROGRAM_COMPLETION: 'شهادة إتمام برنامج / Program Completion Certificate',
    ACCREDITATION: 'شهادة اعتماد / Accreditation Certificate',
    AGENCY: 'شهادة وكالة / Agency Certificate',
  }
  return labels[pdfSafeText(type, '')] || pdfSafeText(type, 'Certificate')
}

export async function GET(_req: NextRequest, context: RouteContext) {
  try {
    const user = await getCurrentUser()
    const { id } = await Promise.resolve(context.params)
    if (!id) return NextResponse.json({ error: 'معرّف الشهادة مطلوب' }, { status: 400 })

    const certificate = await db.certificate.findFirst({
      where: { OR: [{ id }, { serial: id }, { qrToken: id }, { legacySerial: id }] },
      include: {
        admission: { select: { id: true, userId: true, reference: true, fullName: true, email: true, country: true, program: true, programRef: { select: { titleAr: true, titleEn: true } } } },
        agent: { select: { id: true, userId: true, orgName: true, repName: true, email: true, country: true, territory: true, kind: true } },
        enrollment: { select: { program: { select: { titleAr: true, titleEn: true } } } },
      },
    })

    if (!certificate) return NextResponse.json({ error: 'الشهادة غير موجودة' }, { status: 404 })

    const publicByQrToken = Boolean(certificate.qrToken) && id === certificate.qrToken
    // Do not compare missing owner fields with an anonymous visitor's
    // missing id/email: undefined === undefined would expose private PDFs.
    const binding=certificate.type==='PROGRAM_COMPLETION'
      ?await resolveCertificateProgramBinding(certificate,{allowSerialFallback:false}):null
    const isAgency=certificate.type==='AGENCY'
    const linkedAgency=hasAgencyApplication(certificate)
    const agency=linkedAgency?await readAgencyCertificateOwner(certificate):null
    const canView=Boolean(user?.role==='ADMIN')||(linkedAgency
      ? Boolean(agency&&(publicByQrToken||user&&agency.userId===user.id))
      : isAgency
      ? publicByQrToken||Boolean(user&&certificate.userId===user.id)
      : binding
      ? binding.ok&&(publicByQrToken||Boolean(user&&binding.userId===user.id))
      : publicByQrToken||Boolean(user&&(certificate.userId===user.id||
        certificate.admission?.userId===user.id||
        (Boolean(user.email)&&certificate.admission?.email===user.email)||
        certificate.agent?.userId===user.id)))

    if (!canView) return NextResponse.json({ error: 'صلاحيات غير كافية لعرض الشهادة' }, { status: 403 })
    const changed=()=>NextResponse.json({error:'تغيرت حالة الشهادة. أعد التحقق.'},{status:503,headers:{'Cache-Control':'no-store'}})
    const stillPermitted=async()=>{
      const currentUser=await getCurrentUser()
      if(!(publicByQrToken||currentUser?.id===user?.id&&currentUser?.role===user?.role)||!await certificateSnapshotCurrent(certificate,binding))return false
      if(!linkedAgency)return true
      // Recheck the authoritative agency relationship, not unrelated cert links.
      return JSON.stringify(agency)===JSON.stringify(await readAgencyCertificateOwner(certificate))
    }
    // A programme award never inherits another agency's contact or territory.
    const agent=certificate.type==='PROGRAM_COMPLETION'?null:linkedAgency?agency:certificate.agent
    const admission=isAgency?null:certificate.admission
    const enrollment=isAgency?null:certificate.enrollment

    if (certificate.stampedFileKey) {
      const stamped = await readLegacyCertificateStoredFile(certificate.stampedFileKey, 'application/pdf', 30 * 1024 * 1024)
      if (stamped) {
        // A 10MB source can produce a PDF larger than Vercel's default
        // function response limit. The certificate access gate above must
        // run first; only then issue a short-lived signed object URL.
        if(!await stillPermitted())return changed()
        if (stamped.buffer.byteLength > 4 * 1024 * 1024) {
          const { createSignedStorageUrlForKey } = await import('@/lib/storage')
          const signedUrl = createSignedStorageUrlForKey(certificate.stampedFileKey, 300)
          if (!signedUrl) return NextResponse.json({ error: 'تعذر تجهيز رابط تنزيل الشهادة الكبيرة' }, { status: 503 })
          const response = NextResponse.redirect(new URL(signedUrl, _req.url), 302)
          response.headers.set('Cache-Control', 'no-store')
          return response
        }
        return pdfResponse(stamped.buffer, `${certificate.serial}.pdf`)
      }
    }

    try {
      const templateStore = (db as any).certificateTemplate
      const activeTemplate = templateStore?.findFirst
        ? await templateStore.findFirst({
          where: { certificateType: certificate.type, active: true },
          orderBy: { createdAt: 'desc' },
        }) || await templateStore.findFirst({
          where: { active: true },
          orderBy: { createdAt: 'desc' },
        })
        : null
      if (activeTemplate) {
        const storedTemplate = await readStoredFile({
          provider: activeTemplate.storageProvider,
          key: activeTemplate.storageKey,
          url: activeTemplate.fileUrl,
          mimeType: activeTemplate.mimeType,
        }).catch(() => null)
        const templateMime = storedTemplate ? sniffLegacyCertificateMime(storedTemplate.buffer) : null
        if (storedTemplate && templateMime) {
          const templatedPdf = await stampLegacyCertificatePdf({
            buffer: storedTemplate.buffer,
            mime: templateMime,
            serial: certificate.serial,
            qrToken: certificate.qrToken,
            stampLayout: activeTemplate.layoutJson as any,
            values: {
              holderName: certificate.holderName || admission?.fullName,
              holderNameEn: certificate.holderNameEn,
              program: certificate.program || enrollment?.program?.titleAr || admission?.program,
              programEn: certificate.programEn || enrollment?.program?.titleEn || admission?.programRef?.titleEn,
              grade: certificate.grade,
              gradeEn: certificate.gradeEn,
              issuedAt: certificate.issuedAt,
              serial: certificate.serial,
            },
          })
          if(!await stillPermitted())return changed()
          return pdfResponse(templatedPdf, `${certificate.serial}.pdf`)
        }
      }
    } catch (templateError) {
      console.error('certificate template PDF stamping failed; falling back to official PDF:', templateError)
    }

    const holder = pdfSafeText(certificate.holderNameEn || certificate.holderName || admission?.fullName || agent?.repName || agent?.orgName, 'Certificate Holder')
    const program = pdfSafeText(certificate.programEn || enrollment?.program?.titleEn || admission?.programRef?.titleEn || certificate.program || admission?.programRef?.titleAr || admission?.program || agent?.orgName, 'AACT Program')
    const grade = pdfSafeText(certificate.gradeEn || certificate.grade, '—')
    const englishFallback = certificate.type === 'PROGRAM_COMPLETION'
    const verificationUrl = certificateVerificationUrl(certificate)
    const credentialUrl = certificateCredentialUrl(certificate)

    const pdf = await renderOfficialPdf({
      title: englishFallback ? 'Official Certificate' : 'شهادة رسمية',
      subtitle: englishFallback ? 'Program Completion Certificate' : 'Official Certificate',
      documentLabel: 'OFFICIAL CERTIFICATE',
      reference: certificate.serial,
      issuedAt: certificate.issuedAt,
      status: certificate.valid ? 'صالحة / VALID' : 'ملغاة / REVOKED',
      statusTone: certificate.valid ? 'success' : 'warning',
      sections: [
        {
          title: englishFallback ? 'Certificate Details' : 'بيانات الشهادة / Certificate Details',
          rows: [
            { label: englishFallback ? 'Serial Number' : 'الرقم التسلسلي', value: certificate.serial, dir: 'ltr' },
            { label: englishFallback ? 'Certificate Type' : 'نوع الشهادة', value: englishFallback ? 'Program Completion Certificate' : certificateTypeLabel(certificate.type), dir: englishFallback ? 'ltr' : undefined },
            { label: englishFallback ? 'Issued At' : 'تاريخ الإصدار', value: pdfDate(certificate.issuedAt), dir: 'ltr' },
            { label: englishFallback ? 'Verification Token' : 'رمز التحقق', value: certificate.qrToken, dir: 'ltr' },
          ],
        },
        {
          title: englishFallback ? 'Holder Details' : 'بيانات المستفيد / Holder Details',
          rows: [
            { label: englishFallback ? 'Name' : 'الاسم', value: holder, dir: englishFallback ? 'ltr' : undefined },
            { label: englishFallback ? 'Country' : 'الدولة', value: certificate.country || admission?.country || agent?.country || '—', dir: englishFallback ? 'ltr' : undefined },
            { label: englishFallback ? 'Program' : 'البرنامج / الاعتماد', value: program, dir: englishFallback ? 'ltr' : undefined },
            { label: englishFallback ? 'Grade' : 'التقدير / النتيجة', value: grade, dir: englishFallback ? 'ltr' : undefined },
          ],
        },
        {
          title: 'التحقق / Verification',
          rows: [
            { label: 'رابط التحقق', value: verificationUrl, dir: 'ltr' },
            { label: 'JSON-LD / W3C VC', value: credentialUrl, dir: 'ltr' },
            { label: 'مرجع الطلب', value: admission?.reference || agent?.territory || '—', dir: 'ltr' },
          ],
          lines: ['تؤكد الأكاديمية أن هذه الوثيقة صادرة إلكترونياً من منصة AACT ويمكن التحقق منها عبر رمز التحقق أعلاه.'],
        },
      ],
      footer: 'هذه الشهادة صادرة إلكترونياً من منصة AACT ولا تتطلب توقيعاً يدوياً عند التحقق الإلكتروني.',
    })

    if(!await stillPermitted())return changed()
    return pdfResponse(pdf, `${certificate.serial}.pdf`)
  } catch (e) {
    console.error('certificate PDF error:', e)
    if (e instanceof Error && e.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'تسجيل الدخول مطلوب' }, { status: 401 })
    return NextResponse.json({ error: 'تعذر توليد PDF الشهادة' }, { status: 500 })
  }
}

import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { displayedCertificateSerial } from '@/lib/legacy-certificate-files'
import { enforceApiRateLimit } from '@/lib/rate-limit'
import { buildCertificateCredential, certificateSerialVerificationUrl, certificateVerificationUrl, resolveCertificateAccessMode, verifyCertificateCredential } from '@/lib/w3c/certificate-credential'
import { captureCertificateBinding, certificateSnapshotCurrent } from '@/lib/certificate-read-snapshot'
import { researcherCertificateState } from '@/lib/academic-research'
import { evaluateCertificateRecordEligibility } from '@/lib/certificate-eligibility'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type RouteContext = { params: Promise<{ token: string }> }

export async function GET(req: NextRequest, context: RouteContext) {
  try {
    const { token } = await Promise.resolve(context.params)
    const clean = decodeURIComponent(token || '').trim()
    if (!clean) return NextResponse.json({ error: 'رمز التحقق مطلوب' }, { status: 400 })

    if (req.headers.get('accept')?.includes('text/html')) {
      return NextResponse.redirect(certificateVerificationUrl({ qrToken: clean }), 307)
    }

    if (clean === '__route_probe__') {
      return new NextResponse(
        JSON.stringify({
          ok: true,
          route: 'w3c-certificate-verification',
          probe: true,
          '@context': ['https://www.w3.org/2018/credentials/v1'],
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/ld+json; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        }
      )
    }

    const limited = enforceApiRateLimit(req, 'w3c:certificate', 60, 10 * 60 * 1000, clean)
    if (limited) return limited

    const cert = await db.certificate.findFirst({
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
        revokedReason: true,
        userId: true,
        enrollmentId: true,
        admissionId: true,
        agentId: true,
      },
    })

    if (!cert) {
      return NextResponse.json({ valid: false, error: 'الشهادة غير موجودة أو رمز التحقق غير صحيح' }, { status: 404 })
    }

    const binding=await captureCertificateBinding(cert)
    const revokedAt = cert.revokedAt ? new Date(cert.revokedAt).toISOString() : null
    // شهادة الباحث سنوية: الساعة في ملف الباحث هي الحقيقة، فلا تظهر سارية
    // قبل مسح الكرون ولا ملغاة بعده، وتعود سارية فور التجديد. بقية الأنواع
    // تبقى بقاعدتها القائمة حرفياً.
    const researcherProfile = cert.type === 'ACADEMIC_RESEARCHER'
      ? await db.academicResearcherProfile.findUnique({
          where: { certificateId: cert.id },
          select: { status: true, expiresAt: true, revokedAt: true, deletedAt: true },
        }).catch(() => null)
      : null
    const researcherState = researcherCertificateState(cert, researcherProfile)
    const eligibilityOk=cert.type!=='PROGRAM_COMPLETION'||(await evaluateCertificateRecordEligibility(cert)).ok
    const effectiveValid = researcherState ? researcherState === 'VALID' : cert.valid && !revokedAt&&eligibilityOk
    const expiresAt = researcherProfile ? new Date(researcherProfile.expiresAt).toISOString() : null
    // البحث بالرقم التسلسلي/القديم (قابل للتخمين) لا يكشف qrToken ولا التقدير
    // داخل الاعتماد ولا في روابطه — نفس سياسة الإفصاح في صفحة التحقق وواجهة
    // /api/certificates/verify. من يقدّم الرمز نفسه يرى الاعتماد الكامل.
    const accessMode = resolveCertificateAccessMode(cert, clean)
    const displayedSerial = displayedCertificateSerial(cert)
    const credential = buildCertificateCredential({ ...cert, serial: displayedSerial, valid: effectiveValid }, { accessMode })
    if(!await certificateSnapshotCurrent(cert,binding))return NextResponse.json({error:'تغيرت حالة الشهادة. أعد التحقق.'},{status:503,headers:{'Cache-Control':'no-store'}})
    return new NextResponse(
      JSON.stringify({
        valid: effectiveValid,
        statusLabel: effectiveValid
          ? 'سارية'
          : researcherState === 'EXPIRED'
            ? `منتهية الصلاحية (${expiresAt?.slice(0, 10) || ''})`
            : !eligibilityOk&&cert.valid&&!revokedAt?'موقوفة':`ملغاة${revokedAt ? ` بتاريخ ${revokedAt.slice(0, 10)}` : ''}`,
        expiresAt,
        revokedAt,
        revokedReason: cert.revokedReason || null,
        proofVerified: verifyCertificateCredential(credential),
        verificationUrl: accessMode === 'TOKEN' ? certificateVerificationUrl(cert) : certificateSerialVerificationUrl(displayedSerial),
        credential,
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/ld+json; charset=utf-8',
          'Cache-Control': 'public, max-age=60, stale-while-revalidate=300',
        },
      }
    )
  } catch (e) {
    console.error('W3C certificate credential error:', e)
    return NextResponse.json({ error: 'تعذر توليد بيانات الشهادة القابلة للتحقق' }, { status: 500 })
  }
}

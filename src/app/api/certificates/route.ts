import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { evaluateCertificateRecordEligibility } from '@/lib/certificate-eligibility'

// GET /api/certificates — شهادات المستخدم الحالي
export async function GET() {
  try {
    const user = await getCurrentUser()
    if (!user) return NextResponse.json({ certificates: [] })
    const ownAdmissions = await db.admissionApplication.findMany({
      where: { userId: user.id },
      select: { id: true },
    })
    const certificates = await db.certificate.findMany({
      where: {
        valid: true, revokedAt: null,
        AND: [
          {OR:[{userId:null},{userId:user.id}]},
          {OR:[{admissionId:null},{admissionId:{in:ownAdmissions.map(a=>a.id)}}]},
          {OR:[{enrollmentId:null},{enrollment:{is:{userId:user.id}}}]},
        ],
        OR: [
          { userId: user.id },
          { userId:null,enrollment:{is:{userId:user.id,status:'COMPLETED'}} },
          { admissionId: { in: ownAdmissions.map((a) => a.id) } },
        ],
      },
      orderBy: { issuedAt: 'desc' },
    })
    const pendingReview:string[]=[]
    const visibleCertificates: any[] = []
    for (const cert of certificates) {
      const eligibility = await evaluateCertificateRecordEligibility(cert)
      if (eligibility.ok) visibleCertificates.push({ ...cert, eligibility })
      else if(cert.type==='PROGRAM_COMPLETION')pendingReview.push(cert.program+' · '+(eligibility.error||'يرجى مراجعة مكتب الشهادات للتحقق من الاستحقاق.'))
    }
    return NextResponse.json({ certificates: visibleCertificates, pendingReview },{headers:{'Cache-Control':'private, no-store'}})
  } catch (e) {
    console.error('certificates GET error:', e)
    return NextResponse.json({ error: 'تعذر تحميل الشهادات' }, { status: 500 })
  }
}

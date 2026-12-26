import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { evaluateCertificateRecordEligibility } from '@/lib/certificate-eligibility'

// GET /api/certificates — شهادات المستخدم الحالي
export async function GET() {
  try {
    const user = await getCurrentUser()
    if (!user) return NextResponse.json({ certificates: [] })
    const readAdmissions=()=>db.admissionApplication.findMany({
      where: { userId: user.id },
      select: { id: true },
    })
    const ownAdmissions=await readAdmissions()
    const readCertificates=(admissions:typeof ownAdmissions)=>db.certificate.findMany({
      where: {
        valid: true, revokedAt: null,
        OR: [
          {type:'AGENCY',agentId:{not:null},agent:{is:{kind:'AGENCY',userId:user.id}}},
          {type:'AGENCY',agentId:null,userId:user.id},
          {
            AND:[
              {type:{not:'AGENCY'}},
              {OR:[{userId:null},{userId:user.id}]},
              {OR:[{admissionId:null},{admissionId:{in:admissions.map(a=>a.id)}}]},
              {OR:[{enrollmentId:null},{enrollment:{is:{userId:user.id}}}]},
            ],
            OR:[
              {userId:user.id},
              {userId:null,enrollment:{is:{userId:user.id,status:'COMPLETED'}}},
              {admissionId:{in:admissions.map(a=>a.id)}},
            ],
          },
        ],
      },
      orderBy:[{issuedAt:'desc'},{id:'desc'}],
    })
    const certificates=await readCertificates(ownAdmissions)
    const pendingReview:string[]=[]
    const visibleCertificates: any[] = []
    for (const cert of certificates) {
      const eligibility = await evaluateCertificateRecordEligibility(cert)
      if (eligibility.ok) visibleCertificates.push(cert.type==='AGENCY'
        ? {...cert,userId:user.id,admissionId:null,enrollmentId:null,eligibility}
        : {...cert,eligibility})
      else if(cert.type==='PROGRAM_COMPLETION')pendingReview.push(cert.program+' · '+(eligibility.error||'يرجى مراجعة مكتب الشهادات للتحقق من الاستحقاق.'))
    }
    const freshAdmissions=await readAdmissions()
    const freshCertificates=await readCertificates(freshAdmissions)
    const fresh=await getCurrentUser()
    if(!fresh||fresh.id!==user.id||fresh.role!==user.role||
      JSON.stringify(ownAdmissions.map(a=>a.id).sort())!==JSON.stringify(freshAdmissions.map(a=>a.id).sort())||
      JSON.stringify(certificates)!==JSON.stringify(freshCertificates))
      return NextResponse.json({error:'تغيّرت حالة الشهادات أو الحساب؛ أعد المحاولة'},{status:503,headers:{'Cache-Control':'private, no-store'}})
    return NextResponse.json({ certificates: visibleCertificates, pendingReview },{headers:{'Cache-Control':'private, no-store'}})
  } catch (e) {
    console.error('certificates GET error:', e)
    return NextResponse.json({ error: 'تعذر تحميل الشهادات' }, { status: 500 })
  }
}

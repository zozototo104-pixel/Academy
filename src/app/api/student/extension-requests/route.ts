import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { audit } from '@/lib/notify'
import { isAactTestEmail } from '@/lib/prod-safety'

import { lockStudyEnrollment, validateRenewalScope } from '@/lib/semester-lifecycle'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POST /api/student/extension-requests — طلب تمديد بأسباب مقنعة.
// لا موافقة تلقائية: يبقى معلقًا حتى يقرر الأدمن.
export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser()
    if (!user) return NextResponse.json({ error: 'يجب تسجيل الدخول أولًا' }, { status: 401 })
    const body = await req.json().catch(() => ({}))
    const enrollmentId = String(body.enrollmentId || '')
    const requestedDays = Number(body.requestedDays)
    const reason = String(body.reason || '').trim()
    if (!enrollmentId) return NextResponse.json({ error: 'التسجيل مطلوب' }, { status: 400 })
    if (!Number.isInteger(requestedDays) || requestedDays < 1 || requestedDays > 365) {
      return NextResponse.json({ error: 'عدد أيام التمديد يجب أن يكون بين 1 و 365' }, { status: 400 })
    }
    if (reason.length < 10 || reason.length > 2000) {
      return NextResponse.json({ error: 'اكتب سببًا مقنعًا (10 أحرف على الأقل)' }, { status: 400 })
    }
    const semester = body.semester ?? null
    if (semester !== null && (!Number.isInteger(semester) || semester < 1)) {
      return NextResponse.json({ error: 'رقم الفصل غير صالح' }, { status: 400 })
    }
    const result = await db.$transaction(async tx => {
      const enrollment = await lockStudyEnrollment(tx, enrollmentId)
      if (!enrollment || enrollment.userId !== user.id) return { ok: false as const, status: 403, error: 'التسجيل غير موجود' }
      const current = await tx.user.findUnique({where:{id:user.id},select:{role:true,status:true}})
      if(!current||current.role!==user.role||current.status!=='ACTIVE')return {ok:false as const,status:403,error:'تغيّرت صلاحية الحساب'}
      const error = await validateRenewalScope(tx, enrollment, semester, new Date())
      if (error) return { ok: false as const, status: 409, error }
      const existing = await tx.programExtensionRequest.findFirst({ where: { enrollmentId, semester, status: 'PENDING' } })
      if(existing&&(existing.userId!==user.id||existing.programId!==enrollment.programId))
        return {ok:false as const,status:409,error:'تعذّر التحقق من ارتباط طلب التجديد بالتسجيل الحالي'}
      if (existing) return { ok: true as const, request: existing, created: false }
      const request = await tx.programExtensionRequest.create({
        data: { enrollmentId, userId: user.id, programId: enrollment.programId, semester, requestedDays, reason },
      })
      // Persist the original in-platform alert with the request, so a
      // failed alert can be retried without leaving an invisible request.
      const prog=await tx.program.findUnique({where:{id:enrollment.programId},select:{titleAr:true}})
      const scope=semester===null?'البرنامج':`الفصل ${semester}`
      const programPart=prog?.titleAr?` في برنامج «${prog.titleAr}»`:''
      const compactReason=reason.replace(/\s+/g,' ').trim()
      const reasonPart=compactReason?` — السبب: «${compactReason.length>110?`${compactReason.slice(0,110)}…`:compactReason}»`:''
      const admins=await tx.user.findMany({where:{role:'ADMIN',status:'ACTIVE'},select:{id:true,email:true}})
      const recipients=admins.filter(admin=>!isAactTestEmail(admin.email))
      if(recipients.length)await tx.notification.createMany({data:recipients.map(admin=>({
        userId:admin.id,type:'GENERAL',title:'التماس تجديد جديد',
        body:`قدّم الطالب ${user.name} طلب تجديد ${scope}${programPart} لمدة ${requestedDays} يومًا${reasonPart}. راجع قائمة طلبات التمديد.`,
        link:'/?view=admin&tab=students&section=extensions',
      }))})
      return { ok: true as const, request, created: true, scope, programPart }
    })
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    if (result.created) {
      await audit(user, 'EXTENSION_REQUEST_CREATED', 'ProgramExtensionRequest', result.request.id, `طلب تجديد ${result.scope}${result.programPart} (${requestedDays} يومًا)`)
    }
    return NextResponse.json({ ok: true, request: result.request })
  } catch (e) {
    console.error('extension request error', e)
    return NextResponse.json({ error: 'تعذر إرسال طلب التمديد' }, { status: 500 })
  }
}

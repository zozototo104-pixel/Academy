import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { audit } from '@/lib/notify'
import { isAactTestEmail } from '@/lib/prod-safety'
import type { Prisma } from '@prisma/client'
import { sendEmail, emailTemplate } from '@/lib/mailer'

import { lockStudyEnrollment, renewalEnd, studyDeadline, validateRenewalScope, withdrawSupersededSemesterRaises, supersedePendingSemesterRenewals } from '@/lib/semester-lifecycle'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// GET /api/admin/extension-requests — قائمة طلبات التمديد (المعلقة أولًا).
export async function GET(req: NextRequest) {
  try {
    const user = await getCurrentUser()
    if (!user || user.role !== 'ADMIN') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    const status = req.nextUrl.searchParams.get('status') || 'PENDING'
    const include={
      user:{select:{name:true,email:true}},
      program:{select:{titleAr:true}},
      enrollment:{select:{status:true,extensionDays:true,createdAt:true}},
    } satisfies Prisma.ProgramExtensionRequestInclude
    // Pending requests are the active queue; do not bury them behind
    // the bounded historical list. Keep pending oldest-first and
    // historical records newest-first in the remaining capacity.
    const readRequests=async()=>{
      const pending=status==='ALL'?await db.programExtensionRequest.findMany({
        where:{status:'PENDING'},orderBy:[{createdAt:'asc'},{id:'asc'}],take:100,include,
      }):[]
      const rest=status==='ALL'&&pending.length===100?[]:await db.programExtensionRequest.findMany({
        where:status==='ALL'?{status:{not:'PENDING'}}:{status},
        orderBy:[{createdAt:status==='PENDING'?'asc':'desc'},{id:status==='PENDING'?'asc':'desc'}],
        take:100-pending.length,include,
      })
      return [...pending,...rest]
    }
    const requests=await readRequests()
    const currentRequests=await readRequests()
    const fresh=await getCurrentUser()
    if(!fresh||fresh.id!==user.id||fresh.role!=='ADMIN'||JSON.stringify(requests)!==JSON.stringify(currentRequests))
      return NextResponse.json({error:'تغيّرت صلاحية الحساب؛ أعد المحاولة'},{status:503})
    return NextResponse.json({ requests })
  } catch (e) {
    console.error('admin extension requests error', e)
    return NextResponse.json({ error: 'تعذر تحميل طلبات التمديد' }, { status: 500 })
  }
}

// POST /api/admin/extension-requests — اعتماد أو رفض.
export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser()
    if (!user || user.role !== 'ADMIN') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    const body = await req.json().catch(() => ({}))
    const requestId = String(body.requestId || '')
    const action = String(body.action || '')
    const adminNote = String(body.adminNote || '').slice(0, 2000)
    if (!requestId || !['APPROVE', 'REJECT'].includes(action)) {
      return NextResponse.json({ error: 'طلب غير صالح' }, { status: 400 })
    }
    const request = await db.programExtensionRequest.findUnique({
      where: { id: requestId },
      include: { enrollment: true, user: { select: { name: true, email: true } }, program: { select: { titleAr: true } } },
    })
    if (!request) return NextResponse.json({ error: 'الطلب غير موجود' }, { status: 404 })
    if (request.status !== 'PENDING') return NextResponse.json({ error: 'هذا الطلب سبق البتّ فيه' }, { status: 409 })
    const grantedDays = Number(body.grantedDays)
    const approve = action === 'APPROVE'
    if (approve && (!Number.isInteger(grantedDays) || grantedDays < 1 || grantedDays > 365)) {
      return NextResponse.json({ error: 'عدد الأيام الممنوحة يجب أن يكون بين 1 و 365' }, { status: 400 })
    }
    const result = await db.$transaction(async tx => {
      const enrollment = await lockStudyEnrollment(tx, request.enrollmentId)
      if (!enrollment) return { ok:false as const,error: 'التسجيل غير موجود' }
      const current=await tx.user.findUnique({where:{id:user.id},select:{role:true,status:true}})
      if(!current||current.role!=='ADMIN'||current.status!=='ACTIVE')return {ok:false as const,error:'تغيّرت صلاحية الحساب'}
      const freshRequest=await tx.programExtensionRequest.findUnique({where:{id:requestId}})
      if(!freshRequest||freshRequest.status!=='PENDING'||freshRequest.enrollmentId!==enrollment.id||
          freshRequest.userId!==enrollment.userId||freshRequest.programId!==enrollment.programId||
          freshRequest.semester!==request.semester||freshRequest.userId!==request.userId||freshRequest.programId!==request.programId)
        return {ok:false as const,error:'تعذّر التحقق من ارتباط طلب التجديد بالتسجيل الحالي'}
      const now = new Date()
      if (approve) {
        const error = await validateRenewalScope(tx, enrollment, request.semester, now)
        if (error) return {ok:false as const,error}
      }
      const validUntil = approve ? renewalEnd(now, grantedDays, request.semester, studyDeadline(enrollment)) : null
      const changed = await tx.programExtensionRequest.updateMany({
        where: { id: requestId, status: 'PENDING', enrollmentId:enrollment.id,userId:enrollment.userId,programId:enrollment.programId,semester:request.semester },
        data: { status: approve ? 'APPROVED' : 'REJECTED', grantedDays: approve ? grantedDays : null, validUntil,
          adminNote: adminNote || null, decidedById: user.id, decidedAt: now },
      })
      if (!changed.count) return { ok:false as const,error: 'هذا الطلب سبق البتّ فيه' }
      if (approve) await withdrawSupersededSemesterRaises(tx, enrollment.id, request.semester, now)
      if (approve && request.semester === null) {
        await supersedePendingSemesterRenewals(tx, enrollment.id, user.id, now)
        await tx.enrollment.update({ where: { id: enrollment.id }, data: { status: 'ACTIVE', renewedUntil: validUntil } })
      }
      const scope=request.semester===null?'البرنامج':`الفصل ${request.semester}`
      const program=await tx.program.findUnique({where:{id:enrollment.programId},select:{titleAr:true}})
      const title=`${approve?'قُبل':'رُفض'} تجديد ${scope} — ${program?.titleAr??request.program.titleAr}`
      const notifyBody=[title,validUntil&&`المهلة حتى ${validUntil.toLocaleString('ar-EG',{timeZone:'Asia/Gaza'})}`,adminNote].filter(Boolean).join(' — ')
      const recipient=await tx.user.findUnique({where:{id:enrollment.userId},select:{email:true}})
      if(!isAactTestEmail(recipient?.email))await tx.notification.create({data:{
        userId:enrollment.userId,type:'GENERAL',title,body:notifyBody,link:'/?view=dashboard',
      }})
      return {ok:true as const,validUntil,title,notifyBody,email:recipient?.email}
    })
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 409 })
    const {title,notifyBody}=result
    await audit(user, approve ? 'EXTENSION_REQUEST_APPROVED' : 'EXTENSION_REQUEST_REJECTED', 'ProgramExtensionRequest', requestId, notifyBody)
    if(result.email) {
      await sendEmail({to:result.email,event:'EXTENSION_REQUEST_DECISION',subject:title,html:emailTemplate(title,`<p>${notifyBody.replace(/[<>]/g,'')}</p>`)}).catch(()=>{})
    }
    return NextResponse.json({ ok: true, validUntil: result.validUntil })
  } catch (e) {
    console.error('admin extension decision error', e)
    return NextResponse.json({ error: 'تعذر تنفيذ القرار' }, { status: 500 })
  }
}

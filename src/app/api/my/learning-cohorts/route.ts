import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'

export const dynamic = 'force-dynamic'

// Only the authenticated student's own current roster memberships.
// Never expose other students, internal plan drafts, or proposed dates.
export async function GET() {
  try {
    const actor = await requireUser()
    if (actor.role !== 'STUDENT') return NextResponse.json({ error: 'غير مصرح' }, { status: 403 })
    const members = await db.learningCohortMember.findMany({
      where: { releasedAt: null, enrollment: { userId: actor.id }, cohort: { status: { not: 'CANCELLED' } } },
      select: { enrollmentId: true, enrollment: { select: { programId: true, status: true } },
        cohort: { select: { id: true, title: true, programId: true, status: true, planRevision: true, scheduledStartAt: true, activatedAt:true,
          plan: { select: { revision: true, status: true, program: { select: { titleAr: true, active: true } }, supervisor: { select: { role: true, status: true } } } } } } },
      orderBy: { createdAt: 'desc' },
    })
    const cohorts = members.filter(m => m.enrollment.programId === m.cohort.programId).map(m => {
      const c = m.cohort
      const current = c.plan.status === 'APPROVED' && c.plan.revision === c.planRevision && c.plan.program.active && c.plan.supervisor.role === 'SUPERVISOR' && c.plan.supervisor.status === 'ACTIVE'
      const status = c.activatedAt ? 'STARTED' : current ? c.status : 'UNDER_REVIEW'
      return { enrollmentId: m.enrollmentId, programId: c.programId, programTitle: c.plan.program.titleAr, title: c.title, status,
        scheduledStartAt: status === 'SCHEDULE_APPROVED' || status === 'STARTED' ? c.scheduledStartAt : null }
    })
    const waiting=await db.learningWaitingRegistration.findMany({
      where:{userId:actor.id,activatedAt:null,admission:{status:'AWAITING_TUITION'}},
      select:{admissionId:true,programId:true,plan:{select:{revision:true,status:true,program:{select:{titleAr:true,active:true}},supervisor:{select:{role:true,status:true}}}},cohort:{select:{programId:true,title:true,status:true,scheduledStartAt:true,planRevision:true}}},
      orderBy:{reservedAt:'desc'},
    })
    const reservations=waiting.map(w=>{
      const c=w.cohort?.programId===w.programId?w.cohort:null
      const current=w.plan.status==='APPROVED'&&w.plan.program.active&&w.plan.supervisor.role==='SUPERVISOR'&&w.plan.supervisor.status==='ACTIVE'&&(!c||c.planRevision===w.plan.revision)
      const status=!current?'UNDER_REVIEW':!c||c.status==='CANCELLED'?'WAITING':c.status
      return {enrollmentId:'waiting:'+w.admissionId,programId:w.programId,programTitle:w.plan.program.titleAr,title:c&&c.status!=='CANCELLED'?c.title:'قائمة انتظار الدفعة',status,scheduledStartAt:status==='SCHEDULE_APPROVED'?c?.scheduledStartAt??null:null,waiting:true}
    })
    return NextResponse.json({ cohorts:[...cohorts,...reservations] }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    if (error instanceof Error && error.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'غير مصرح' }, { status: 401 })
    console.error('student learning cohorts', error)
    return NextResponse.json({ error: 'تعذر تحميل الدفعات' }, { status: 500 })
  }
}

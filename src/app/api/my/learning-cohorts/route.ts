import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { eligibleWaitingAdmissions } from '@/lib/learning-waiting-registration'
import { approvedTeachingMode } from '@/lib/learning-plan-policy'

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
          plan: { select: { revision: true, status: true, teachingMode: true, program: { select: { titleAr: true, active: true } }, supervisor: { select: { role: true, status: true } } } } } } },
      orderBy: { createdAt: 'desc' },
    })
    const cohorts = members.filter(m => m.enrollment.programId === m.cohort.programId).map(m => {
      const c = m.cohort
      const current = c.plan.status === 'APPROVED' && c.plan.revision === c.planRevision && c.plan.program.active && c.plan.supervisor.role === 'SUPERVISOR' && c.plan.supervisor.status === 'ACTIVE'
      const status = c.activatedAt ? 'STARTED' : current ? c.status : 'UNDER_REVIEW'
      return { enrollmentId: m.enrollmentId, programId: c.programId, programTitle: c.plan.program.titleAr, title: c.title, status,
        teachingMode: approvedTeachingMode(c.plan),
        activatedAt: c.activatedAt, scheduledStartAt: status === 'SCHEDULE_APPROVED' || status === 'STARTED' ? c.scheduledStartAt : null }
    })
    const waiting=await db.learningWaitingRegistration.findMany({
      where:{userId:actor.id,activatedAt:null,admission:{userId:actor.id,status:'AWAITING_TUITION'}},
      select:{admissionId:true,programId:true,admission:{select:{programId:true}},plan:{select:{revision:true,status:true,teachingMode:true,program:{select:{titleAr:true,active:true}},supervisor:{select:{role:true,status:true}}}},cohort:{select:{programId:true,title:true,status:true,scheduledStartAt:true,planRevision:true}}},
      orderBy:{reservedAt:'desc'},
    })
    // A durable reservation is not proof that its tuition is still settled.
    // Reuse canonical waiting eligibility (pending refund guard + net non-refunded receipts)
    // strictly within the authenticated student's own scope; never expose raw invoices/appeals.
    const ownWaiting = waiting.filter(w => w.admission.programId === w.programId)
    const eligibleIds = new Set<string>()
    const programIds = [...new Set(ownWaiting.map(w => w.programId))]
    for (const pid of programIds) {
      const scoped = ownWaiting
        .filter(w => w.programId === pid)
        .map(w => ({ admissionId: w.admissionId, userId: actor.id, programId: pid }))
      const eligible = await eligibleWaitingAdmissions(db, pid, scoped)
      for (const admissionId of eligible.keys()) eligibleIds.add(admissionId)
    }
    const reservations=ownWaiting.map(w=>{
      const c=w.cohort?.programId===w.programId?w.cohort:null
      const current=w.plan.status==='APPROVED'&&w.plan.program.active&&w.plan.supervisor.role==='SUPERVISOR'&&w.plan.supervisor.status==='ACTIVE'&&(!c||c.planRevision===w.plan.revision)
      const status=!current?'UNDER_REVIEW':!c||c.status==='CANCELLED'?'WAITING':c.status
      const financiallyEligible = eligibleIds.has(w.admissionId)
      return {financiallyEligible, activatedAt:null, teachingMode: approvedTeachingMode(w.plan), enrollmentId:'waiting:'+w.admissionId,programId:w.programId,programTitle:w.plan.program.titleAr,title:c&&c.status!=='CANCELLED'?c.title:'قائمة انتظار الدفعة',status,scheduledStartAt:status==='SCHEDULE_APPROVED'?c?.scheduledStartAt??null:null,waiting:true}
    })
    return NextResponse.json({ cohorts:[...cohorts,...reservations] }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    if (error instanceof Error && error.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'غير مصرح' }, { status: 401 })
    console.error('student learning cohorts', error)
    return NextResponse.json({ error: 'تعذر تحميل الدفعات' }, { status: 500 })
  }
}

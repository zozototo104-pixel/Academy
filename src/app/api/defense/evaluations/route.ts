import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { enforceApiRateLimit } from '@/lib/rate-limit'
import { cleanResearchText as clean, lockedResearch, ResearchError } from '@/lib/thesis-supervision'
import { archiveHash } from '@/lib/defense-archive'
import { defenseReportGeneration } from '@/lib/defense-sessions'
import { MEMBER_RUBRIC_VERSION, memberCriteria, parseMemberRubric, eligibleDefenseEvaluators, aggregateMemberEvaluations } from '@/lib/defense-member-rubric'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers })
const include = { members: { include: { user: { select: { status: true, role: true } } } }, attendanceEvents: true,
  memberEvaluations: true, evaluationApproval: true, thesis: { select: { id: true, userId: true, admissionId: true,
    status: true, fileVersion: true, planVersion: true, title: true, defenseDate: true, defenseMode: true,
    defenseMeetingUrl: true, defenseLocation: true, extractionCoverage: true, defenseStatus: true, defenseCompletedAt: true,
    admission: { select: { userId: true, status: true } }, defenseSessions: { orderBy: { attempt: 'desc' as const }, take: 1, select: { id: true } } } } } as const
type Session = NonNullable<Awaited<ReturnType<typeof load>>>
async function load(tx: Pick<typeof db, 'defenseSession'>, id: string) {
  return tx.defenseSession.findUnique({ where: { id }, include })
}
function allowed(session: Session, actor: { id: string; role: string }) {
  return actor.role === 'ADMIN' || (actor.role === 'SUPERVISOR' && session.admissionId != null &&
    session.admissionId === session.thesis.admissionId && session.thesis.admission?.userId === session.thesis.userId &&
    session.members.some(m => m.userId === actor.id && m.user.status === 'ACTIVE' && ['ADMIN','SUPERVISOR'].includes(m.user.role)))
}
function ready(session: Session) {
  const thesis = session.thesis
  return session.evaluationPolicy === MEMBER_RUBRIC_VERSION && session.state === 'COMPLETED' &&
    !!session.startedAt && !!session.endedAt && session.endedAt >= session.startedAt &&
    thesis.defenseSessions[0]?.id === session.id && thesis.status === 'SCHEDULED' &&
    thesis.admission?.status === 'SCHEDULED' && thesis.admission.userId === thesis.userId &&
    session.admissionId != null && session.admissionId === thesis.admissionId &&
    thesis.fileVersion === session.fileVersion && thesis.planVersion === session.planVersion &&
    session.reportGeneration === defenseReportGeneration(thesis) &&
    thesis.defenseDate?.getTime() === session.scheduledAt.getTime() &&
    thesis.defenseStatus === 'COMPLETED' && !!thesis.defenseCompletedAt
}
function fail(error: unknown) {
  if (error instanceof ResearchError) return reply({ error: error.message }, error.status)
  if (error instanceof Error && error.message === 'UNAUTHORIZED') return reply({ error: 'تسجيل الدخول مطلوب' },401)
  console.error('defense evaluation operation failed')
  return reply({ error: 'تعذر تنفيذ إجراء التقييم' },500)
}
export async function GET(req: NextRequest) {
  try {
    const actor = await requireUser()
    const sessionId = clean(req.nextUrl.searchParams.get('sessionId'))
    if (!sessionId || sessionId.length > 120) throw new ResearchError('حدد المحاولة',400)
    return reply(await db.$transaction(async tx => {
      const session = await load(tx,sessionId)
      if (!session || !allowed(session,actor)) throw new ResearchError('التقييم غير متاح',404)
      const eligible = eligibleDefenseEvaluators(session)
      const own = session.memberEvaluations.find(row => row.userId === actor.id)
      const aggregate = aggregateMemberEvaluations(eligible,session.memberEvaluations,session.committeeRevision,session.lifecycleRevision)
      const active = ready(session) && !session.evaluationApproval
      return { sessionId, policy: session.evaluationPolicy, state: session.state, committeeRevision: session.committeeRevision,
        lifecycleRevision: session.lifecycleRevision, criteria: memberCriteria, expectedCount: eligible.length,
        submittedCount: session.memberEvaluations.length,
        canSubmit: active && eligible.includes(actor.id) && !own,
        canApprove: active && actor.role === 'ADMIN' && !!aggregate,
        own: own ? { criteria: own.criteria, score: own.score, note: own.note } : null,
        // Independent evaluation: peers cannot read each other's notes or marks.
        rows: actor.role === 'ADMIN' ? session.memberEvaluations.map(row => ({ id: row.id, name: row.nameSnapshot, criteria: row.criteria, score: row.score, note: row.note })) : [],
        proposedScore: actor.role === 'ADMIN' ? aggregate?.score ?? null : null,
        approvedScore: session.evaluationApproval?.score ?? null,
      }
    },{ isolationLevel: 'RepeatableRead' }))
  } catch(error) { return fail(error) }
}
export async function POST(req: NextRequest) {
  try {
    const actor = await requireUser()
    const limited = enforceApiRateLimit(req,'defense-member-evaluation',20,60000,actor.id)
    if (limited) return limited
    const body = await req.json().catch(() => null)
    const sessionId = clean(body?.sessionId), requestId = clean(body?.requestId), action = clean(body?.action), note = clean(body?.note)
    const committeeRevision = body?.committeeRevision, lifecycleRevision = body?.lifecycleRevision
    if (!sessionId || sessionId.length > 120 || !/^[a-zA-Z0-9_-]{16,100}$/.test(requestId) || !['SUBMIT','APPROVE'].includes(action) ||
        !Number.isSafeInteger(committeeRevision) || committeeRevision < 0 || !Number.isSafeInteger(lifecycleRevision) || lifecycleRevision < 0 ||
        body?.confirmed !== true || note.length < 10 || note.length > 2000) throw new ResearchError('حدد المحاولة وأكد التقييم وسببه',400)
    const rubric = action === 'SUBMIT' ? parseMemberRubric(body?.criteria) : null
    if (action === 'SUBMIT' && !rubric) throw new ResearchError('أدخل جميع المعايير من صفر إلى عشرة',400)
    if (action === 'APPROVE' && actor.role !== 'ADMIN') throw new ResearchError('اعتماد التجميع للإدارة فقط',403)
    const hash = archiveHash([action,committeeRevision,lifecycleRevision,note,rubric?.criteria ?? null,body?.expectedScore ?? null])
    return reply(await db.$transaction(async tx => {
      const anchor = await tx.defenseSession.findUnique({ where: { id: sessionId }, select: { thesisId: true } })
      if (!anchor) throw new ResearchError('التقييم غير متاح',404)
      await lockedResearch(tx,anchor.thesisId)
      const session = await load(tx,sessionId)
      if (!session || !allowed(session,actor)) throw new ResearchError('التقييم غير متاح',404)
      const prior = action === 'SUBMIT' ? session.memberEvaluations.find(row => row.requestId === requestId) : session.evaluationApproval
      if (prior) {
        const owner = 'userId' in prior ? prior.userId : prior.actorId
        if (prior.requestId !== requestId || owner !== actor.id || prior.payloadHash !== hash) throw new ResearchError('الطلب سبق تسجيله ولا يمكن استبداله',409)
        return { ok: true, id: prior.id, score: prior.score, duplicate: true }
      }
      if (!ready(session) || session.evaluationApproval || session.committeeRevision !== committeeRevision ||
          session.lifecycleRevision !== lifecycleRevision) throw new ResearchError('تغيّرت المحاولة أو انتهى التقييم',409)
      const expected = eligibleDefenseEvaluators(session)
      if (!expected.length) throw new ResearchError('الحضور الموثق في البدء والإنهاء لا يحقق النصاب',409)
      if (action === 'SUBMIT') {
        const member = session.members.find(m => m.userId === actor.id && m.user.status === 'ACTIVE' && ['ADMIN','SUPERVISOR'].includes(m.user.role))
        if (!member || !expected.includes(actor.id) || !rubric) throw new ResearchError('التقييم لأعضاء اللجنة الحاضرين الموثقين فقط',403)
        if (session.memberEvaluations.some(row => row.userId === actor.id)) throw new ResearchError('تقييمك محفوظ ولا يمكن استبداله تلقائياً',409)
        const row = await tx.defenseMemberEvaluation.create({ data: {
          sessionId,userId:actor.id,nameSnapshot:member.nameSnapshot,requestId,payloadHash:hash,rubricVersion:MEMBER_RUBRIC_VERSION,
          criteria:rubric.criteria,score:rubric.score,note,committeeRevision,lifecycleRevision,
        } })
        await tx.auditLog.create({ data: { actorId:actor.id,actorName:actor.name,action:'DEFENSE_MEMBER_EVALUATION',entity:'DefenseSession',entityId:sessionId,details:JSON.stringify({ evaluationId:row.id }) } })
        return { ok:true,id:row.id,score:row.score,duplicate:false }
      }
      const aggregate = aggregateMemberEvaluations(expected,session.memberEvaluations,committeeRevision,lifecycleRevision)
      if (!aggregate || body.expectedScore !== aggregate.score) throw new ResearchError('تقييمات الحاضرين غير مكتملة أو تغيّر مجموعها',409)
      const approved = await tx.defenseEvaluationApproval.create({ data: {
        sessionId,requestId,payloadHash:hash,rubricVersion:MEMBER_RUBRIC_VERSION,evaluationIds:aggregate.evaluationIds,
        score:aggregate.score,reason:note,actorId:actor.id,actorName:actor.name,committeeRevision,lifecycleRevision,
      } })
      await tx.auditLog.create({ data: { actorId:actor.id,actorName:actor.name,action:'APPROVE_DEFENSE_AGGREGATE',entity:'DefenseSession',entityId:sessionId,details:JSON.stringify({ approvalId:approved.id,score:approved.score }) } })
      // Approval is not a result or graduation decision.
      return { ok:true,id:approved.id,score:approved.score,duplicate:false }
    }))
  } catch(error) { return fail(error) }
}

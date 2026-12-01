import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { enforceApiRateLimit } from '@/lib/rate-limit'
import { getStorageDownloadPathForKey } from '@/lib/storage'
import { thesisHistorySelect, thesisHistoryLinks } from '@/lib/thesis-file-history'
import { enqueueOutbox } from '@/lib/outbox'
import { canReviewResearch, canDecideResearchPlan, isResearchReviewer } from '@/lib/thesis-review-access'
import { lockedResearch, activeResearchProblem, requireActiveResearch, requireResearchStaff, reviewStages, researchStage, researchScopeRevision, decideResearchPlan, cleanResearchText as clean, ResearchError } from '@/lib/thesis-supervision'
import { defenseModes, validCommitteeScore } from '@/lib/thesis-meeting'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'no-store, private' }
const response = (value: unknown) => NextResponse.json(value, { headers })
function errorResponse(error: unknown) {
  if (error instanceof ResearchError) return NextResponse.json({ error: error.message }, { status: error.status, headers })
  if (error instanceof Error && error.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'تسجيل الدخول مطلوب' }, { status: 401, headers })
  console.error('research supervision operation failed')
  return NextResponse.json({ error: 'تعذر تنفيذ إجراء الإشراف على البحث' }, { status: 500, headers })
}

export async function GET(req: NextRequest) {
  try {
    const actor = await requireUser()
    const params = req.nextUrl.searchParams
    const id = clean(params.get('thesisId'))
    const page = Number(params.get('page') || 1)
    if (!Number.isSafeInteger(page) || page < 1 || id.length > 120) throw new ResearchError('معايير العرض غير صالحة', 400)
    if (!id) {
      // Explicit AI-only review queue, distinct from general supervised students.
      if (actor.role !== 'SUPERVISOR') throw new ResearchError('صلاحية الإشراف مطلوبة', 403)
      const rows = await db.thesisSubmission.findMany({ where: { researchReviewerId: actor.id, admission: { supervisionMode: 'AI', supervisorId: null } },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], select: {
          id: true, title: true, status: true, userId: true, admissionId: true, researchReviewerId: true,
          researchReviewerAdmissionId: true, researchReviewerAssignedAt: true,
          admission: { select: { userId: true, supervisorId: true, supervisionMode: true, supervisorAt: true, reference: true, program: true, fullName: true } },
        } })
      const valid = rows.filter(row => isResearchReviewer(row, actor))
      const currentPage = Math.min(page, Math.max(1, Math.ceil(valid.length / 20)))
      return response({ total: valid.length, page: currentPage, pageSize: 20, assignments: valid.slice((currentPage - 1) * 20, currentPage * 20).map(row => ({
        id: row.id, title: row.title, status: row.status, reference: row.admission?.reference, program: row.admission?.program, name: row.admission?.fullName,
      })) })
    }
    const data = await db.$transaction(async tx => {
      const row = await tx.thesisSubmission.findUnique({ where: { id }, select: {
        id: true, userId: true, admissionId: true, title: true, abstract: true, status: true, planVersion: true, fileVersion: true,
        researchReviewerId: true, researchReviewerAdmissionId: true, researchReviewerAssignedAt: true,
        planDelegateId: true, planDelegateGrantedAt: true, planDelegateAdmissionId: true,
        admission: { select: { id: true, userId: true, programId: true, supervisorId: true, supervisorAt: true, supervisionMode: true, reference: true, program: true, status: true } },
        extractionStatus: true, extractionError: true, digest: true, versions: thesisHistorySelect,
        fileStorageKey: true, supervisorReadyVersion: true, updatedAt: true,
      } })
      if (!row) throw new ResearchError('البحث غير متاح', 404)
      const student = actor.role === 'STUDENT' && row.userId === actor.id
      const staff = canReviewResearch(row, actor)
      if (!student && !staff) throw new ResearchError('البحث خارج نطاق صلاحياتك', 404)
      const where = { thesisId: id, ...(student ? { visibleToStudent: true } : {}) }
      const total = await tx.thesisSupervisionEntry.count({ where })
      const currentPage = Math.min(page, Math.max(1, Math.ceil(total / 15)))
      const entries = await tx.thesisSupervisionEntry.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 15, skip: (currentPage - 1) * 15,
        select: { id: true, planVersion: true, fileVersion: true, stage: true, kind: true, note: true, authorName: true, authorRole: true,
          visibleToStudent: true, proposedScore: true, recommendation: true, proposedDate: true, proposedMode: true, proposedCommittee: true, createdAt: true } })
      const reviewerActive = row.researchReviewerId && isResearchReviewer(row, { id: row.researchReviewerId, role: 'SUPERVISOR' })
      const assignedReviewer = reviewerActive ? await tx.user.findFirst({ where: { id: row.researchReviewerId!, role: 'SUPERVISOR', status: 'ACTIVE' }, select: { id: true, name: true } }) : null
      const admin = actor.role === 'ADMIN'
      const active = reviewStages.includes(row.status) && (await activeResearchProblem(tx, row)) === null
      const canAssign = admin && active && row.admission?.supervisionMode === 'AI' && !row.admission.supervisorId
      const canDelegate = admin && active && Boolean(row.admission?.supervisorId)
      const reviewerQuery = clean(params.get('reviewerQuery')).slice(0, 100)
      const candidates = canAssign ? await tx.user.findMany({ where: { role: 'SUPERVISOR', status: 'ACTIVE', ...(reviewerQuery ? { name: { contains: reviewerQuery, mode: 'insensitive' } } : {}) }, select: { id: true, name: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: 100 }) : []
      return {
        id, title: row.title, status: row.status, planVersion: row.planVersion, fileVersion: row.fileVersion, total, page: currentPage, pageSize: 15, entries,
        isStudent: student, canMessage: active, canPlan: active && canDecideResearchPlan(row, actor),
        canRecommend: staff && active && row.status === 'SUBMITTED' && row.extractionStatus === 'READY' && row.fileVersion > 0 && Boolean(row.fileStorageKey),
        canPropose: staff && active && row.status === 'SUBMITTED' && row.extractionStatus === 'READY' && row.fileVersion > 0 && row.supervisorReadyVersion === row.fileVersion && Boolean(row.fileStorageKey),
        canAssign, canDelegate, candidates, assignedReviewer, scopeRevision: admin ? researchScopeRevision(row) : null,
        hasReviewerGrant: admin && Boolean(row.researchReviewerId), hasPlanGrant: admin && Boolean(row.planDelegateId),
        delegated: Boolean(row.admission?.supervisorId && canDecideResearchPlan(row, { role: 'SUPERVISOR', id: row.admission.supervisorId })),
        staffResearch: staff ? { id, title: row.title, abstract: row.abstract, admissionId: row.admissionId, status: row.status, planVersion: row.planVersion,
          fileVersion: row.fileVersion, extractionStatus: row.extractionStatus, extractionError: row.extractionError, digest: row.digest,
          versions: thesisHistoryLinks(row.versions), supervisorReadyVersion: row.supervisorReadyVersion, updatedAt: row.updatedAt,
          downloadUrl: row.fileStorageKey ? getStorageDownloadPathForKey(row.fileStorageKey) : null } : null,
      }
    }, { isolationLevel: 'RepeatableRead' })
    return response(data)
  } catch (error) { return errorResponse(error) }
}
export async function POST(req: NextRequest) {
  try {
    const actor = await requireUser()
    const limited = enforceApiRateLimit(req, 'research-supervision', 40, 60_000, actor.id)
    if (limited) return limited
    const body = await req.json().catch(() => null)
    const id = clean(body?.thesisId), action = body?.action, note = clean(body?.note)
    if (!id || id.length > 120 || !['ASSIGN_REVIEWER','REVOKE_REVIEWER','GRANT_PLAN','REVOKE_PLAN','APPROVE_PLAN','REQUEST_PLAN_REVISION','MESSAGE','INTERNAL_NOTE','WRITTEN_RECOMMENDATION','DEFENSE_PROPOSAL'].includes(action) || note.length > 5000) throw new ResearchError('حدد البحث والإجراء', 400)
    const result = await db.$transaction(async tx => {
      const row = await lockedResearch(tx, id)
      const student = actor.role === 'STUDENT' && row.userId === actor.id
      const administrative = ['ASSIGN_REVIEWER','REVOKE_REVIEWER','GRANT_PLAN','REVOKE_PLAN'].includes(action)
      if (!student) requireResearchStaff(row, actor)
      if (administrative) {
        if (actor.role !== 'ADMIN') throw new ResearchError('الإجراء من صلاحيات الإدارة فقط', 403)
        if (body.planVersion !== row.planVersion || body.fileVersion !== row.fileVersion || body.scopeRevision !== researchScopeRevision(row)) throw new ResearchError('تغيّر نطاق البحث أو التعيين؛ حدّث الصفحة قبل القرار', 409)
        if (note.length < 10) throw new ResearchError('اكتب سبباً واضحاً للقرار', 400)
        if (action === 'ASSIGN_REVIEWER' || action === 'GRANT_PLAN') {
          await requireActiveResearch(tx, row)
          if (!reviewStages.includes(row.status)) throw new ResearchError('مرحلة البحث لا تسمح بالتعيين', 409)
        }
        const audit = (details: string) => tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name, action: 'THESIS_' + action, entity: 'ThesisSubmission', entityId: id, details } })
        const now = new Date()
        if (action === 'ASSIGN_REVIEWER') {
          const reviewerId = clean(body.reviewerId)
          if (row.admission?.supervisionMode !== 'AI' || row.admission.supervisorId || !reviewerId || reviewerId === row.userId) throw new ResearchError('المراجع الخاص للإشراف الذكي فقط', 409)
          const reviewer = await tx.user.findFirst({ where: { id: reviewerId, role: 'SUPERVISOR', status: 'ACTIVE' }, select: { id: true, name: true } })
          if (!reviewer) throw new ResearchError('اختر مراجعاً بشرياً نشطاً', 409)
          await tx.thesisSubmission.update({ where: { id }, data: { researchReviewerId: reviewer.id, researchReviewerAdmissionId: row.admissionId, researchReviewerAssignedAt: now } })
          const event = await audit((row.researchReviewerId || 'none') + ' → ' + reviewer.id + ': ' + note)
          if (!(await enqueueOutbox(tx, { key: 'thesis-reviewer:' + id + ':' + event.id, kind: 'THESIS', recipientUserId: reviewer.id, title: 'تعيينك مراجعاً بشرياً للبحث', body: 'تعيين للمراجعة البحثية فقط: «' + row.title + '».', link: '/supervisor' }))) throw new Error('REVIEWER_NOTICE_NOT_SAVED')
        } else if (action === 'REVOKE_REVIEWER') {
          await tx.thesisSubmission.update({ where: { id }, data: { researchReviewerId: null, researchReviewerAdmissionId: null, researchReviewerAssignedAt: null } })
          await audit((row.researchReviewerId || 'none') + ': ' + note)
        } else if (action === 'GRANT_PLAN') {
          const supervisorId = row.admission?.supervisorId
          if (!supervisorId || !(await tx.user.findFirst({ where: { id: supervisorId, role: 'SUPERVISOR', status: 'ACTIVE' }, select: { id: true } }))) throw new ResearchError('عيّن مشرفاً بشرياً نشطاً قبل التفويض', 409)
          await tx.thesisSubmission.update({ where: { id }, data: { planDelegateId: supervisorId, planDelegateAdmissionId: row.admissionId, planDelegateGrantedAt: now } })
          await audit(supervisorId + ': ' + note)
        } else {
          await tx.thesisSubmission.update({ where: { id }, data: { planDelegateId: null, planDelegateAdmissionId: null, planDelegateGrantedAt: null } })
          await audit((row.planDelegateId || 'none') + ': ' + note)
        }
        return { ok: true }
      }
      if (body.planVersion !== row.planVersion || body.fileVersion !== row.fileVersion) throw new ResearchError('تغيّرت مراجعة الخطة أو نسخة الملف؛ حدّث الصفحة', 409)
      if (action === 'APPROVE_PLAN' || action === 'REQUEST_PLAN_REVISION') {
        if (student) throw new ResearchError('مراجعة الخطة من صلاحيات المخولين', 403)
        await decideResearchPlan(tx, actor, row, action, body.planVersion, note)
        return { ok: true }
      }
      if (!reviewStages.includes(row.status)) throw new ResearchError('أغلقت مرحلة التواصل البحثي لهذه النسخة', 409)
      await requireActiveResearch(tx, row)
      if (note.length < 5) throw new ResearchError('اكتب رسالة أو ملاحظة واضحة', 400)
      if (student && action !== 'MESSAGE') throw new ResearchError('الإجراء للمراجعين فقط', 403)
      const data: { proposedScore?: number; recommendation?: string; proposedDate?: Date; proposedMode?: string; proposedCommittee?: string[] } = {}
      if (action === 'WRITTEN_RECOMMENDATION' || action === 'DEFENSE_PROPOSAL') {
        if (row.status !== 'SUBMITTED' || row.extractionStatus !== 'READY' || !row.fileStorageKey || row.fileVersion < 1) throw new ResearchError('تتطلب التوصية بحثاً نهائياً مكتمل المعالجة', 409)
        if (action === 'WRITTEN_RECOMMENDATION') {
          if (!validCommitteeScore(body.score) || !['READY','NEEDS_REVISION','NOT_READY'].includes(body.recommendation)) throw new ResearchError('حدد درجة مقترحة من 0 إلى 100 والتوصية', 400)
          data.proposedScore = body.score
          data.recommendation = body.recommendation
        } else {
          const date = new Date(body.date)
          const committee = Array.isArray(body.committee) ? body.committee.map(clean).filter(Boolean) : []
          if (row.supervisorReadyVersion !== row.fileVersion || !Number.isFinite(date.getTime()) || date <= new Date() ||
              typeof body.mode !== 'string' || !Object.hasOwn(defenseModes, body.mode) || !committee.length || committee.length > 6 || committee.some((v: string) => v.length > 120) || new Set(committee).size !== committee.length) throw new ResearchError('حدد موعداً مستقبلياً وطريقة ولجنة مقترحة بعد اعتماد الجاهزية', 400)
          data.proposedDate = date; data.proposedMode = body.mode; data.proposedCommittee = committee
        }
      }
      const visible = action === 'MESSAGE'
      const entry = await tx.thesisSupervisionEntry.create({ data: {
        thesisId: id, fileVersion: row.fileVersion, planVersion: row.planVersion, stage: researchStage(row.status),
        kind: action, note, visibleToStudent: visible, authorId: actor.id, authorName: actor.name || actor.role, authorRole: actor.role, ...data,
      } })
      // Notifications contain no confidential scores, question content or internal notes.
      const event = { key: 'thesis-supervision:' + id + ':' + entry.id, kind: 'THESIS', title: 'تحديث في مساحة البحث',
        body: 'تحديث للنسخة ' + row.fileVersion + ' من بحث «' + row.title + '». راجع مساحة البحث.' }
      if (visible && !student) {
        if (!(await enqueueOutbox(tx, { ...event, recipientUserId: row.userId, link: '/dashboard' }))) throw new Error('RESEARCH_NOTICE_NOT_SAVED')
      } else if (student || action === 'WRITTEN_RECOMMENDATION' || action === 'DEFENSE_PROPOSAL') {
        if (!(await enqueueOutbox(tx, { ...event, key: event.key + ':admins', recipientRole: 'ADMINS', link: '/admin' }))) throw new Error('RESEARCH_NOTICE_NOT_SAVED')
        const reviewer = row.researchReviewerId && isResearchReviewer(row, { id: row.researchReviewerId, role: 'SUPERVISOR' }) ? row.researchReviewerId : null
        const recipient = row.admission?.supervisorId || reviewer
        if (student && recipient && !(await enqueueOutbox(tx, { ...event, key: event.key + ':reviewer', recipientUserId: recipient, link: '/supervisor' }))) throw new Error('RESEARCH_NOTICE_NOT_SAVED')
      }
      return { ok: true, id: entry.id }
    })
    return response(result)
  } catch (error) { return errorResponse(error) }
}

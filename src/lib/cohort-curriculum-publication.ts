import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { cohortManualUnitPackage, manualExamData, type CohortManualUnitPackage } from './manual-unit-package'
import { cohortDraftSourceReadyAtLaunch, cohortDraftSourceStillCurrent } from './cohort-draft-source-evidence'
import { canPublishUnitExamFromQuestions } from './unit-exam-policy'

const storedManifest = z.array(z.object({
  id: z.string().uuid(), revision: z.number().int().positive(), payload: z.unknown(),
})).min(1).max(100)

export class CurriculumPublicationError extends Error {
  constructor(message: string, readonly status = 409) { super(message) }
}

type Input = { cohortId: string; versionId: string; planRevision: number; versionRevision: number }

/**
 * Materialize the exact immutable curriculum on the caller's serializable transaction.
 * This operation never enrolls anyone, edits existing content or sends notifications.
 */
export async function publishPreparedCohortCurriculum(
  tx: Prisma.TransactionClient, actorId: string, input: Input, now = new Date(),
) {
  const actor = await tx.user.findFirst({
    where: { id: actorId, role: 'ADMIN', status: 'ACTIVE' }, select: { id: true, name: true },
  })
  if (!actor) throw new CurriculumPublicationError('اعتماد إصدار المنهج من صلاحية الإدارة', 403)

  // Staging and cohort launch serialize on this same row.
  await tx.$queryRaw`SELECT id FROM "LearningCohort" WHERE id = ${input.cohortId} FOR UPDATE`
  const cohort = await tx.learningCohort.findUnique({
    where: { id: input.cohortId },
    select: { id: true, programId: true, planRevision: true, status: true, activatedAt: true,
      plan: { select: { revision: true, status: true, teachingMode: true,
        program: { select: { semestersCount: true } } } } },
  })
  const version = await tx.cohortCurriculumVersion.findFirst({
    where: { id: input.versionId, cohortId: input.cohortId },
    select: { id: true, revision: true, planRevision: true, manifest: true, activatedAt: true },
  })
  if (!cohort || !version) throw new CurriculumPublicationError('الإصدار غير موجود لهذه الدفعة', 404)
  if (version.revision !== input.versionRevision || version.planRevision !== input.planRevision) {
    throw new CurriculumPublicationError('تغيّر مرجع الإصدار؛ حدّث الصفحة')
  }
  if (version.activatedAt) return { id: version.id, activatedAt: version.activatedAt, replayed: true }
  if (cohort.activatedAt || cohort.status === 'CANCELLED'
    || cohort.plan.status !== 'APPROVED'
    || !['HUMAN_LED', 'HYBRID'].includes(cohort.plan.teachingMode)
    || cohort.plan.revision !== input.planRevision || cohort.planRevision !== input.planRevision) {
    throw new CurriculumPublicationError('يلزم إصدار حديث لدفعة لم تبدأ وخطة بشرية أو مدمجة معتمدة')
  }
  if (await tx.cohortCurriculumVersion.findFirst({
    where: { cohortId: cohort.id, planRevision: input.planRevision, activatedAt: { not: null } }, select: { id: true },
  })) throw new CurriculumPublicationError('لهذه الدفعة إصدار منشور على نسخة الخطة الحالية؛ لا يُستبدل تلقائيًا')

  const manifest = storedManifest.safeParse(version.manifest)
  if (!manifest.success || new Set(manifest.data.map(row => row.id)).size !== manifest.data.length) {
    throw new CurriculumPublicationError('تعذر التحقق من الحزم المحفوظة')
  }
  const reviewed: CohortManualUnitPackage[] = []
  for (const item of manifest.data) {
    const pkg = cohortManualUnitPackage.safeParse(item.payload)
    if (!pkg.success || pkg.data.cohortId !== cohort.id || pkg.data.programId !== cohort.programId
      || pkg.data.planRevision !== input.planRevision
      || pkg.data.semester > (cohort.plan.program.semestersCount || 2)
      || pkg.data.guide.sourceKnowledgeIds.length
      || !canPublishUnitExamFromQuestions(pkg.data.exam.questions)
      || !await cohortDraftSourceStillCurrent(tx, pkg.data, item.payload)) {
      throw new CurriculumPublicationError('تغير نطاق إحدى حزم الإصدار أو مصدرها؛ أعد المراجعة')
    }
    reviewed.push(pkg.data)
  }

  const claimed = await tx.cohortCurriculumVersion.updateMany({
    where: { id: version.id, cohortId: cohort.id, activatedAt: null }, data: { activatedAt: now },
  })
  if (claimed.count !== 1) throw new CurriculumPublicationError('تغيّر الإصدار؛ أعد المحاولة')

  // Order within the exact edition is stable. Existing units and exam attempts are immutable here.
  const ordering = await tx.unit.aggregate({ where: { programId: cohort.programId }, _max: { order: true } })
  let order = ordering._max.order ?? 0
  for (const pkg of reviewed) {
    const unit = await tx.unit.create({ data: {
      programId: cohort.programId, cohortCurriculumVersionId: version.id, order: ++order,
      semester: pkg.semester, sourceBookId: pkg.sourceBookId ?? null,
      title: pkg.title, summary: pkg.summary, objectives: JSON.stringify(pkg.objectives),
      content: JSON.stringify(pkg.content), status: 'APPROVED', generationVersion: 1,
    } })
    const guide = pkg.guide
    await tx.programStudyGuide.create({ data: {
      programId: cohort.programId, unitId: unit.id, semester: pkg.semester,
      title: guide.title, overview: guide.overview, objectives: JSON.stringify(guide.objectives),
      keyTerms: JSON.stringify(guide.keyTerms), sections: JSON.stringify(guide.sections),
      activities: JSON.stringify(guide.activities), discussionQuestions: JSON.stringify(guide.discussionQuestions),
      sourceKnowledgeIds: '[]', status: 'DRAFT', generatedBy: 'MANUAL_UNIT',
    } })
    const exam = await tx.exam.create({ data: { unitId: unit.id,
      title: pkg.exam.title, passScore: pkg.exam.passScore, status: 'READY' } })
    await tx.question.createMany({ data: pkg.exam.questions.map((q, i) => ({
      examId: exam.id, ...manualExamData(q, i + 1),
    })) })
  }
  await tx.auditLog.create({ data: {
    actorId: actor.id, actorName: actor.name || 'Admin', action: 'COHORT_CURRICULUM_PUBLISHED',
    entity: 'CohortCurriculumVersion', entityId: version.id,
    details: JSON.stringify({ cohortId: cohort.id, planRevision: version.planRevision,
      versionRevision: version.revision, units: reviewed.length }),
  } })
  return { id: version.id, activatedAt: now, replayed: false }
}

// Called while launch holds the cohort lock. No silent old-version selection
// and no fallback to unpinned study once an edition exists for this cohort.
export async function readCohortCurriculumForLaunch(
  tx: Prisma.TransactionClient,
  input: { cohortId: string; planRevision: number; selectedVersionId?: string },
) {
  const editions = await tx.cohortCurriculumVersion.findMany({
    where: { cohortId: input.cohortId, activatedAt: { not: null } },
    select: { id: true, planRevision: true },
  })
  if (!editions.length && !input.selectedVersionId) return null
  const selected = editions.find(edition => edition.id === input.selectedVersionId)
  if (!selected || selected.planRevision !== input.planRevision) {
    throw new CurriculumPublicationError('اختر إصدار المنهج المنشور لخطة الدفعة الحالية قبل الإطلاق')
  }
  return selected.id
}

// Revalidate only the selected edition under the launch transaction. Do not
// block progressive starts on unrelated missing material, or alter old pins.
export async function assertCohortCurriculumSourcesReadyAtLaunch(
  tx: Prisma.TransactionClient,
  input: { cohortId: string; programId: string; versionId: string; planRevision: number },
) {
  const version = await tx.cohortCurriculumVersion.findFirst({
    where: { id: input.versionId, cohortId: input.cohortId, planRevision: input.planRevision, activatedAt: { not: null } },
    select: { manifest: true },
  })
  const manifest = storedManifest.safeParse(version?.manifest)
  if (!manifest.success) throw new CurriculumPublicationError('تعذر التحقق من محتوى إصدار المنهج قبل الإطلاق')
  for (const item of manifest.data) {
    const pkg = cohortManualUnitPackage.safeParse(item.payload)
    if (!pkg.success || pkg.data.cohortId !== input.cohortId || pkg.data.programId !== input.programId
      || pkg.data.planRevision !== input.planRevision || (pkg.data.sourceBookId
        && !await cohortDraftSourceReadyAtLaunch(tx, pkg.data, item.payload))) {
      throw new CurriculumPublicationError('مصدر إحدى وحدات الإصدار المحدد تغيّر أو سُحبت إتاحته؛ راجع المصدر قبل إطلاق الدفعة')
    }
  }
}

import { Prisma } from '@prisma/client'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireAdmin } from '@/lib/auth'
import { cohortDraftSourceStillCurrent } from '@/lib/cohort-draft-source-evidence'
import { db } from '@/lib/db'
import { cohortManualUnitPackage } from '@/lib/manual-unit-package'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const staging = z.object({
  cohortId: z.string().trim().min(1).max(128),
  planRevision: z.number().int().positive(),
  requestId: z.string().uuid(),
  drafts: z.array(z.object({ id: z.string().uuid(), revision: z.number().int().positive() }).strict()).min(1).max(100),
}).strict().superRefine(({ drafts }, ctx) => {
  if (new Set(drafts.map(draft => draft.id)).size !== drafts.length) {
    ctx.addIssue({ code: 'custom', path: ['drafts'], message: 'لا تكرر المسودة في الإصدار' })
  }
})

const draftList = z.array(z.object({ id: z.string(), revision: z.number().int(), payload: z.unknown() }))
const headers = { 'Cache-Control': 'private, no-store' }

class StagingError extends Error {
  constructor(message: string, readonly status = 409) { super(message) }
}

export async function POST(req: NextRequest) {
  try {
    const actor = await requireAdmin()
    const parsed = staging.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return NextResponse.json({ error: 'بيانات إصدار المنهج غير مكتملة' }, { status: 400, headers })

    const input = parsed.data
    const chosen = [...input.drafts].sort((a, b) => a.id.localeCompare(b.id))
    const saved = await db.$transaction(async tx => {
      // Serialize the cohort, review versions and guarded source observations.
      await tx.$queryRaw`SELECT id FROM "LearningCohort" WHERE id = ${input.cohortId} FOR UPDATE`
      const readyActor = await tx.user.findFirst({
        where: { id: actor.id, status: 'ACTIVE', role: 'ADMIN' }, select: { id: true },
      })
      if (!readyActor) throw new StagingError('صلاحيات الإدارة مطلوبة', 403)

      const cohort = await tx.learningCohort.findUnique({
        where: { id: input.cohortId },
        select: { id: true, programId: true, planRevision: true, status: true, plan: { select: { revision: true, status: true } } },
      })
      if (!cohort) throw new StagingError('الدفعة غير موجودة', 404)
      if (cohort.status === 'CANCELLED' || cohort.plan.status !== 'APPROVED'
        || input.planRevision !== cohort.planRevision || cohort.plan.revision !== cohort.planRevision) {
        throw new StagingError('خطة الدفعة المعتمدة تغيّرت أو الدفعة ملغاة')
      }

      const previous = await tx.cohortCurriculumVersion.findUnique({ where: { id: input.requestId } })
      if (previous) {
        const original = draftList.safeParse(previous.manifest)
        const refs = original.success ? original.data.map(({ id, revision }) => ({ id, revision })) : null
        if (previous.cohortId !== cohort.id || previous.planRevision !== input.planRevision
          || previous.createdById !== actor.id || JSON.stringify(refs) !== JSON.stringify(chosen)) {
          throw new StagingError('استُخدم معرف الطلب لإصدار مختلف')
        }
        return { id: previous.id, revision: previous.revision, activatedAt: previous.activatedAt, replayed: true }
      }

      const ids = chosen.map(draft => draft.id)
      await tx.$queryRaw`SELECT id FROM "CohortManualUnitDraft"
        WHERE "cohortId" = ${cohort.id} AND id IN (${Prisma.join(ids)}) ORDER BY id FOR SHARE`
      const draftRows = await tx.cohortManualUnitDraft.findMany({
        where: { id: { in: ids }, cohortId: cohort.id }, orderBy: { id: 'asc' },
      })
      const byId = new Map(draftRows.map(draft => [draft.id, draft]))
      const manifest: Prisma.InputJsonObject[] = []
      for (const item of chosen) {
        const draft = byId.get(item.id)
        if (!draft || draft.planRevision !== input.planRevision || draft.revision !== item.revision
          || draft.status !== 'REVIEWED' || !draft.reviewedAt || !draft.reviewedById) {
          throw new StagingError('إحدى المسودات ليست مراجعة إداريًا على الإصدار المحدد')
        }
        const raw: unknown = JSON.parse(draft.payload)
        const savedPackage = cohortManualUnitPackage.safeParse(raw)
        if (!savedPackage.success || savedPackage.data.planRevision !== input.planRevision
          || !await cohortDraftSourceStillCurrent(tx, {
            cohortId: cohort.id, programId: cohort.programId,
            semester: savedPackage.data.semester, sourceBookId: savedPackage.data.sourceBookId,
          }, raw)) {
          throw new StagingError('تغيّر مصدر إحدى الوحدات أو إتاحته؛ تحتاج إلى مراجعة جديدة')
        }
        manifest.push({ id: draft.id, revision: draft.revision, payload: raw as Prisma.InputJsonObject })
      }

      const latest = await tx.cohortCurriculumVersion.findFirst({
        where: { cohortId: cohort.id }, orderBy: { revision: 'desc' }, select: { revision: true },
      })
      const version = await tx.cohortCurriculumVersion.create({
        data: { id: input.requestId, cohortId: cohort.id, planRevision: cohort.planRevision,
          revision: (latest?.revision ?? 0) + 1, createdById: actor.id, manifest },
        select: { id: true, revision: true, activatedAt: true },
      })
      await tx.auditLog.create({ data: {
        actorId: actor.id, actorName: actor.name || 'Admin', entity: 'CohortCurriculumVersion',
        entityId: version.id, action: 'COHORT_CURRICULUM_STAGED',
        details: JSON.stringify({ cohortId: cohort.id, planRevision: cohort.planRevision, drafts: chosen }),
      } })
      // Staging never creates student-visible units/assignments or modifies academic requirements.
      return { ...version, replayed: false }
    }, { isolationLevel: 'Serializable' })

    return NextResponse.json({ ok: true, version: saved, message: 'حُفظ إصدار المنهج للمراجعة النهائية. لم يُنشر للطلاب.' },
      { status: saved.replayed ? 200 : 201, headers })
  } catch (error: unknown) {
    if (error instanceof StagingError) return NextResponse.json({ error: error.message }, { status: error.status, headers })
    if (error instanceof Error && error.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403, headers })
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(error.code)) {
      return NextResponse.json({ error: 'تغيّر إصدار المنهج أو المسودات؛ أعد التحميل' }, { status: 409, headers })
    }
    console.error('cohort curriculum staging error', error)
    return NextResponse.json({ error: 'تعذر حفظ إصدار المنهج' }, { status: 500, headers })
  }
}

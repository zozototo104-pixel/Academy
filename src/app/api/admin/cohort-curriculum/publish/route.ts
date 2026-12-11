import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { curriculumPublicationQaIdentity, isMatchingCurriculumQaDatabase } from '@/lib/cohort-curriculum-qa'
import { CurriculumPublicationError, publishPreparedCohortCurriculum } from '@/lib/cohort-curriculum-publication'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const inputSchema = z.object({
  cohortId: z.string().trim().min(1).max(128),
  versionId: z.string().uuid(),
  planRevision: z.number().int().positive(),
  versionRevision: z.number().int().positive(),
}).strict()
const reply = (body: unknown, status: number) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })

export async function GET(request: NextRequest) {
  const disabled = { enabled: false, requiresEdition: false, canPublish: false, versions: [] }
  try {
    await requireAdmin()
    const identity = curriculumPublicationQaIdentity()
    if (!identity) return reply(disabled, 200)
    const cohortId = z.string().trim().min(1).max(128).safeParse(request.nextUrl.searchParams.get('cohortId'))
    if (!cohortId.success) return reply({ error: 'حدّد الدفعة' }, 400)
    return await db.$transaction(async tx => {
      if (!await isMatchingCurriculumQaDatabase(tx, identity)) return reply(disabled, 200)
      const cohort = await tx.learningCohort.findUnique({
        where: { id: cohortId.data },
        select: { id: true, planRevision: true, status: true, activatedAt: true,
          plan: { select: { revision: true, status: true, teachingMode: true } } },
      })
      if (!cohort) return reply({ error: 'الدفعة غير موجودة' }, 404)
      const published = await tx.cohortCurriculumVersion.findMany({
        where: { cohortId: cohort.id, activatedAt: { not: null } },
        select: { id: true, revision: true, planRevision: true }, orderBy: { revision: 'desc' },
      })
      const current = cohort.planRevision === cohort.plan.revision && cohort.plan.status === 'APPROVED'
      const versions = current ? published.filter(v => v.planRevision === cohort.planRevision) : []
      return reply({ enabled: true, requiresEdition: published.length > 0, versions,
        canPublish: current && !cohort.activatedAt && cohort.status !== 'CANCELLED'
          && ['HUMAN_LED', 'HYBRID'].includes(cohort.plan.teachingMode) && versions.length === 0 }, 200)
    }, { isolationLevel: 'RepeatableRead' })
  } catch (error) {
    if (error instanceof Error && error.message === 'UNAUTHORIZED') return reply({ error: 'صلاحيات الإدارة مطلوبة' }, 403)
    return reply({ error: 'تعذر تحميل حالة نشر الإصدار' }, 500)
  }
}

export async function POST(request: NextRequest) {
  try {
    const actor = await requireAdmin()
    const identity = curriculumPublicationQaIdentity()
    // No production activation until the separate curriculum release gate is accepted.
    if (!identity) {
      return reply({ error: 'نشر المنهج غير متاح في هذه البيئة' }, 404)
    }
    const input = inputSchema.safeParse(await request.json().catch(() => null))
    if (!input.success) return reply({ error: 'حدّد الدفعة وإصدار المنهج ونسخة الخطة بدقة' }, 400)
    const version = await db.$transaction(async tx => {
      // Do not trust the deployment flag or database name alone.
      if (!await isMatchingCurriculumQaDatabase(tx, identity)) {
        throw new CurriculumPublicationError('قاعدة المعاينة لا تطابق بيئة الاختبار المصرح بها', 409)
      }
      return publishPreparedCohortCurriculum(tx, actor.id, input.data)
    }, { isolationLevel: 'Serializable', timeout: 30000 })
    return reply({ ok: true, version }, version.replayed ? 200 : 201)
  } catch (error) {
    if (error instanceof CurriculumPublicationError) return reply({ error: error.message }, error.status)
    if (error instanceof Error && error.message === 'UNAUTHORIZED') return reply({ error: 'صلاحيات الإدارة مطلوبة' }, 403)
    if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(error.code)) {
      return reply({ error: 'تغيرت الدفعة أو النسخة؛ حدّث الصفحة' }, 409)
    }
    console.error('cohort curriculum publication error', error)
    return reply({ error: 'تعذر نشر إصدار المنهج' }, 500)
  }
}

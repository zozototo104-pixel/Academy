import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { CurriculumPublicationError, publishPreparedCohortCurriculum } from '@/lib/cohort-curriculum-publication'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const inputSchema = z.object({
  cohortId: z.string().trim().min(1).max(128),
  versionId: z.string().uuid(),
  planRevision: z.number().int().positive(),
  versionRevision: z.number().int().positive(),
}).strict()
const approvedQaFormat = /^[a-z0-9-]+:br-[a-z0-9-]+:academy_flexible_qa$/
const reply = (body: unknown, status: number) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })

export async function POST(request: NextRequest) {
  try {
    const actor = await requireAdmin()
    const identity = process.env.AACT_QA_DB_IDENTITY?.trim()
    // No production activation until the separate curriculum release gate is accepted.
    if (process.env.VERCEL_ENV !== 'preview' || process.env.AACT_COHORT_CURRICULUM_PUBLICATION_QA !== 'true'
      || !identity || !approvedQaFormat.test(identity)) {
      return reply({ error: 'نشر المنهج غير متاح في هذه البيئة' }, 404)
    }
    const input = inputSchema.safeParse(await request.json().catch(() => null))
    if (!input.success) return reply({ error: 'حدّد الدفعة وإصدار المنهج ونسخة الخطة بدقة' }, 400)
    const version = await db.$transaction(async tx => {
      // Do not trust the deployment flag or database name alone.
      const [current] = await tx.$queryRaw<Array<{ database: string; projectId: string | null; branchId: string | null }>>`
        SELECT current_database() AS "database", current_setting('neon.project_id', true) AS "projectId",
          current_setting('neon.branch_id', true) AS "branchId"
      `
      if (!current?.projectId || !current.branchId
        || [current.projectId, current.branchId, current.database].join(':') !== identity) {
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

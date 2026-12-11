import { NextRequest, NextResponse } from 'next/server'
import { getCurrentCohortContentScope } from '@/lib/cohort-curriculum-scope'
import { readableProgressiveGuides } from '@/lib/cohort-study-resource-visibility'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { STUDY_READ_ENROLLMENT_STATUSES } from '@/lib/enrollment-status'
import { cleanAcademicOutput, looksLikeBrokenGeneratedArabic, sanitizeAcademicList } from '@/lib/academic-output-quality'

function jsonArray(value: string | null) {
  if (!value) return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function cleanText(value: unknown, fallback: string, max = 3000) {
  const cleaned = cleanAcademicOutput(value, max)
  return cleaned && !looksLikeBrokenGeneratedArabic(cleaned) ? cleaned : fallback
}

function mapGuide(g: any) {
  const sections = jsonArray(g.sections)
    .map((s: any, i: number) => {
      const title = cleanText(s?.title, `محور دراسي ${i + 1}`, 180)
      const summary = cleanText(s?.summary, 'محور منظم من الكتب المقررة.', 1600)
      return {
        title,
        summary,
        outcomes: sanitizeAcademicList(s?.outcomes, ['شرح المحور وربطه بالتطبيق المهني'], 5, 180),
        sourceTitles: sanitizeAcademicList(s?.sourceTitles, ['بنك المعرفة'], 5, 160),
        sourceKnowledgeIds: Array.isArray(s?.sourceKnowledgeIds) ? s.sourceKnowledgeIds.filter((id: unknown) => typeof id === 'string') : [],
        pageRefs: Array.isArray(s?.pageRefs) ? s.pageRefs.filter((ref: unknown) => typeof ref === 'string') : [],
      }
    })
    .filter((s: any) => s.title && s.summary && !looksLikeBrokenGeneratedArabic(`${s.title}. ${s.summary}`))

  const title = cleanText(g.title, 'دليل الدراسة', 220)
  const overview = cleanText(g.overview, 'دليل دراسة منظم يربط الكتب المقررة بالتطبيق المهني والاختبارات.', 7000)
  if (looksLikeBrokenGeneratedArabic(`${title}. ${overview}`)) return null

  return {
    id: g.id,
    programId: g.programId,
    semester: g.semester,
    title,
    overview,
    objectives: sanitizeAcademicList(jsonArray(g.objectives), ['فهم محاور البرنامج وربطها بالتطبيق المهني'], 10, 220),
    keyTerms: sanitizeAcademicList(jsonArray(g.keyTerms), [], 18, 90),
    sourceKnowledgeIds: jsonArray(g.sourceKnowledgeIds),
    sections,
    activities: sanitizeAcademicList(jsonArray(g.activities), ['قراءة المحاور وكتابة ملخص تطبيقي قصير.'], 8, 300),
    discussionQuestions: sanitizeAcademicList(jsonArray(g.discussionQuestions), ['كيف يمكن توظيف هذا المحور في حالة مهنية؟'], 10, 320),
    status: g.status,
    updatedAt: g.updatedAt,
  }
}

export async function GET(req: NextRequest) {
  try {
    const user = await requireUser()
    const programId = req.nextUrl.searchParams.get('programId') || undefined
    const enrollments = await db.enrollment.findMany({
      where: { userId: user.id, status: { in: [...STUDY_READ_ENROLLMENT_STATUSES] }, ...(programId ? { programId } : {}) },
      select: { programId: true, cohortCurriculumVersionId: true, program: { select: { learningPlan: { select: { progressiveMaterialsEnabled: true } } } } },
    })
    if (!enrollments.length) return NextResponse.json({ guides: [] })

    const audiences = await Promise.all(enrollments.map(async enrollment => {
      const programId = enrollment.programId
      const versionId = enrollment.cohortCurriculumVersionId
        ? (await getCurrentCohortContentScope(db, user.id, programId)).versionId : null
      return {
        programId,
        OR: [
          { unitId: null },
          { unit: { is: {
            programId,
            OR: [
              { cohortCurriculumVersionId: null },
              ...(versionId ? [{ cohortCurriculumVersionId: versionId, status: 'APPROVED' }] : []),
            ],
          } } },
        ],
      }
    }))
    const guides = await db.programStudyGuide.findMany({
      where: { status: 'PUBLISHED', OR: audiences },
      orderBy: [{ semester: 'asc' }, { updatedAt: 'desc' }],
    })

    const restricted = new Set(enrollments.filter(e => e.program?.learningPlan?.progressiveMaterialsEnabled).map(e => e.programId))
    const readable = await readableProgressiveGuides(db, user.id, guides.filter(g => restricted.has(g.programId)))
    return NextResponse.json({ guides: guides.filter(g => !restricted.has(g.programId) || readable.has(g.id)).map(mapGuide).filter(Boolean) })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'يجب تسجيل الدخول' }, { status: 401 })
    console.error('student study guides GET error:', e)
    return NextResponse.json({ error: 'تعذر تحميل أدلة الدراسة' }, { status: 500 })
  }
}

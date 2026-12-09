import type { Prisma } from '@prisma/client'
import { visibleStudyBooks } from './learning-material-policy'

type Reader = Pick<Prisma.TransactionClient, 'unit' | 'book' | 'bookKnowledgeItem' | 'programStudyGuide' | 'programAssignment' | 'programExam'>
type Resource = { id: string; programId: string; unitId: string | null; ids: string[] | null }
type Guide = Pick<Prisma.ProgramStudyGuideGetPayload<object>, 'id' | 'programId' | 'unitId' | 'sections' | 'sourceKnowledgeIds'>
type Assignment = Pick<Prisma.ProgramAssignmentGetPayload<object>, 'id' | 'programId' | 'unitId' | 'sourceKnowledgeIds'>
type Item = Pick<Prisma.StudyScheduleItemGetPayload<object>, 'id' | 'programId' | 'type' | 'unitId' | 'studyGuideId' | 'assignmentId' | 'examId'>

function array(value: unknown): unknown[] | null {
  if (value == null) return []
  try {
    const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value
    return Array.isArray(parsed) ? parsed : null
  } catch { return null }
}

function sourceIds(value: unknown): string[] | null {
  const ids = array(value)
  return ids && ids.every((id): id is string => typeof id === 'string' && !!id.trim()) ? ids : null
}

function guideSources(guide: Guide): Resource {
  let ids = sourceIds(guide.sourceKnowledgeIds)
  const sections = array(guide.sections)
  if (!sections) ids = null
  // The overview can summarize every section. Do not partially redact a guide
  // while returning a summary derived from a withdrawn section.
  for (const section of sections ?? []) {
    if (!ids || !section || typeof section !== 'object' || Array.isArray(section)) { ids = null; break }
    const s = section as { sourceKnowledgeIds?: unknown; sourceReviewRequired?: unknown }
    const sectionIds = sourceIds(s.sourceKnowledgeIds)
    if (!sectionIds || s.sourceReviewRequired === true || (!guide.unitId && !sectionIds.length)) { ids = null; break }
    ids.push(...sectionIds)
  }
  return { id: guide.id, programId: guide.programId, unitId: guide.unitId, ids }
}

function assignmentSources(a: Assignment): Resource {
  return { id: a.id, programId: a.programId, unitId: a.unitId, ids: sourceIds(a.sourceKnowledgeIds) }
}

// Batched equivalent of canReadStudyUnitSource: validate every linked unit,
// and every cited knowledge item's own book, against the same canonical
// current-reader predicate. Never infer a release from a title or program ID.
async function resourceChecks(db: Reader, userId: string, resources: Resource[]) {
  const units = [...new Set(resources.flatMap(r => r.unitId ? [r.unitId] : []))]
  const ids = [...new Set(resources.flatMap(r => r.ids ?? []))]
  const [unitRows, citations] = await Promise.all([
    units.length ? db.unit.findMany({ where: { id: { in: units } }, select: { id: true, programId: true, sourceBookId: true } }) : [],
    ids.length ? db.bookKnowledgeItem.findMany({ where: { id: { in: ids } }, select: { id: true, programId: true, bookId: true } }) : [],
  ])
  const bookIds = [...new Set([...unitRows.map(u => u.sourceBookId), ...citations.map(k => k.bookId)].filter((id): id is string => !!id))]
  const books = bookIds.length ? await db.book.findMany({
    where: { id: { in: bookIds }, AND: [visibleStudyBooks(userId)] }, select: { id: true, programId: true },
  }) : []
  const bookProgram = new Map(books.map(b => [b.id, b.programId]))
  const unitProgram = new Map(unitRows.filter(u => u.sourceBookId && bookProgram.get(u.sourceBookId) === u.programId).map(u => [u.id, u.programId]))
  const citationProgram = new Map(citations.filter(k => k.bookId && bookProgram.get(k.bookId) === k.programId).map(k => [k.id, k.programId]))
  return (r: Resource) => r.ids !== null
    && (!r.unitId || unitProgram.get(r.unitId) === r.programId)
    && r.ids.every(id => citationProgram.get(id) === r.programId)
}

export async function readableProgressiveGuides(db: Reader, userId: string, guides: Guide[]) {
  const refs = guides.map(guideSources)
  const allowed = await resourceChecks(db, userId, refs)
  return new Set(refs.filter(r => (r.unitId || r.ids?.length) && allowed(r)).map(r => r.id))
}

export async function readableProgressiveAssignments(db: Reader, userId: string, assignments: Assignment[]) {
  const refs = assignments.map(assignmentSources)
  const allowed = await resourceChecks(db, userId, refs)
  return new Set(refs.filter(allowed).map(r => r.id))
}

type ScheduleAudience = { academicVersionId: string | null; currentVersionId: string | null; progressive: boolean }

export async function scopedStudySchedule<T extends Item>(
  db: Reader, userId: string, programId: string, items: T[], audience: ScheduleAudience,
) {
  const linked = (key: 'studyGuideId' | 'assignmentId' | 'examId') => [...new Set(items.map(i => i[key]).filter((id): id is string => !!id))]
  const g = linked('studyGuideId'), a = linked('assignmentId'), e = linked('examId')
  const [guides, assignments, exams] = await Promise.all([
    g.length ? db.programStudyGuide.findMany({ where: { id: { in: g } }, select: { id: true, programId: true, unitId: true, sections: true, sourceKnowledgeIds: true, status: true } }) : [],
    a.length ? db.programAssignment.findMany({ where: { id: { in: a } }, select: { id: true, programId: true, unitId: true, sourceKnowledgeIds: true, cohortCurriculumVersionId: true, status: true } }) : [],
    audience.progressive && e.length ? db.programExam.findMany({ where: { id: { in: e }, programId, status: 'READY' }, select: { id: true } }) : [],
  ])
  const guideById = new Map(guides.map(row => [row.id, row] as const))
  const assignmentById = new Map(assignments.map(row => [row.id, row] as const))
  const unitIds = [...new Set([...items, ...guides, ...assignments].flatMap(row => row.unitId ? [row.unitId] : []))]
  const units = unitIds.length ? await db.unit.findMany({
    where: { id: { in: unitIds } },
    select: { id: true, programId: true, cohortCurriculumVersionId: true, status: true },
  }) : []
  const unitById = new Map(units.map(row => [row.id, row] as const))

  function withinCurriculum(i: Item, versionId: string | null, visible: boolean) {
    if (i.programId !== programId) return false
    const guide = i.studyGuideId ? guideById.get(i.studyGuideId) : undefined
    const assignment = i.assignmentId ? assignmentById.get(i.assignmentId) : undefined
    if (guide && guide.programId !== programId) return false
    if (assignment && (assignment.programId !== programId || (assignment.cohortCurriculumVersionId
      && (assignment.cohortCurriculumVersionId !== versionId || (visible && assignment.status !== 'PUBLISHED'))))) return false
    return [i.unitId, guide?.unitId, assignment?.unitId].every(id => {
      const unit = id ? unitById.get(id) : undefined
      // Untagged legacy timetable rows keep their existing behavior; the
      // progressive release check still verifies that their links exist.
      return !unit || (unit.programId === programId && (!unit.cohortCurriculumVersionId
        || (unit.cohortCurriculumVersionId === versionId && (!visible || unit.status === 'APPROVED'))))
    })
  }

  // Visibility may shrink after withdrawal, but another curriculum (or the
  // disappearance of a book from the current audience) must not shift dates.
  const academicItems = items.filter(i => withinCurriculum(i, audience.academicVersionId, false))
  const currentItems = academicItems.filter(i => withinCurriculum(i, audience.currentVersionId, true))
  if (!audience.progressive) return { academicItems, visibleItems: currentItems }

  const guideRefs = guides.filter(r => r.programId === programId && r.status === 'PUBLISHED').map(guideSources)
  const assignmentRefs = assignments.filter(r => r.programId === programId && r.status === 'PUBLISHED').map(assignmentSources)
  const unitRef = (i: Item): Resource => ({ id: i.id, programId: i.programId, unitId: i.unitId, ids: [] })
  const allowed = await resourceChecks(db, userId, [...guideRefs, ...assignmentRefs, ...currentItems.map(unitRef)])
  const guideIds = new Set(guideRefs.filter(r => (r.unitId || r.ids?.length) && allowed(r)).map(r => r.id))
  const assignmentIds = new Set(assignmentRefs.filter(allowed).map(r => r.id))
  const examIds = new Set(exams.map(r => r.id))
  const visibleItems = currentItems.filter(i => {
    if (!allowed(unitRef(i))) return false
    if (i.studyGuideId && !guideIds.has(i.studyGuideId)) return false
    if (i.assignmentId && !assignmentIds.has(i.assignmentId)) return false
    if (i.examId && !examIds.has(i.examId)) return false
    if (i.type === 'UNIT') return !!i.unitId
    if (i.type === 'STUDY_GUIDE') return !!i.studyGuideId
    if (i.type === 'ASSIGNMENT') return !!i.assignmentId
    if (i.type === 'EXAM') return !!i.examId
    // Unlinked generated/imported reading text has no authoritative audience.
    return !!(i.unitId || i.studyGuideId || i.assignmentId || i.examId)
  })
  return { academicItems, visibleItems }
}

type UnitScope = { cohortCurriculumVersionId: string | null }
export function inCurriculum(row: UnitScope, versionId: string | null) {
  return row.cohortCurriculumVersionId == null || row.cohortCurriculumVersionId === versionId
}

export function visibleProgressUnits<T extends UnitScope & { sourceBookId: string | null }>(
  units: T[], versionId: string | null, restricted: boolean, books: ReadonlySet<string>,
) {
  return units.filter(u => inCurriculum(u, versionId) &&
    (!restricted || (u.sourceBookId !== null && books.has(u.sourceBookId))))
}

export function unitProgress<T extends UnitScope & { id: string }>(units: T[], versionId: string | null, done: string[]) {
  const academic = new Set(units.filter(u => inCurriculum(u, versionId)).map(u => u.id))
  const completed = new Set(done.filter(id => academic.has(id)))
  const totalUnits = academic.size
  const completedCount = completed.size
  const progress = totalUnits ? Math.round(completedCount / totalUnits * 100) : 0
  return { completedCount, totalUnits, progress, remaining: units.filter(u => academic.has(u.id) && !completed.has(u.id)) }
}

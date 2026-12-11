import { addDays, getSemesterUnitWindows } from './program-duration'

export type AssignmentWindow = {
  opensAt: Date
  dueAt: Date | null
  mode: 'UNIT' | 'UNIT_DAYS' | 'ENROLLMENT_DAYS' | 'SEMESTER_DAYS' | 'LEGACY_FIXED' | 'NONE'
}

// The date a semester became available to the student: the previous
// semester's result-approval timestamp (SemesterResultApproval.decidedAt,
// falling back to the row's updatedAt/createdAt). Null when the student has
// no approval record (legacy bypass) — the enrollment anchor applies.
export function semesterOpenedAtFromApproval(approval: {
  decidedAt?: Date | string | null
  updatedAt?: Date | string | null
  createdAt?: Date | string | null
} | null | undefined): Date | null {
  const raw = approval?.decidedAt ?? approval?.updatedAt ?? approval?.createdAt ?? null
  if (!raw) return null
  const date = raw instanceof Date ? raw : new Date(raw)
  return Number.isNaN(date.getTime()) ? null : date
}

// The same academic calendar as the unit/exam deadlines. A linked assignment's
// deadline clock starts at the student's unit date, NOT at enrollment. This
// timestamp is informational: students may submit early, as with unit exams.
// An optional shorter day limit begins on the UNIT start and cannot outlive it.
// Legacy non-unit fixed deadlines remain unchanged until explicitly converted.
export function assignmentWindow(args: {
  enrolledAt: Date
  extensionDays?: number | null
  semester: number
  unitId?: string | null
  dueDays?: number | null
  dueAtFixed?: Date | string | null
  // Date the student's semester became available: the previous semester's
  // result-approval date. Only used for semester 2+ unlinked assignments.
  semesterOpenedAt?: Date | string | null
  program: { category?: string | null; maxStudyDays?: number | null; semestersCount?: number | null }
  units: { id: string; semester: number; order: number }[]
}): AssignmentWindow {
  const enrolledAt = new Date(args.enrolledAt)
  const unit = args.unitId ? args.units.find((u) => u.id === args.unitId && u.semester === args.semester) : null
  const w = unit ? getSemesterUnitWindows(enrolledAt, args.program, args.units, args.extensionDays || 0)
    .find((window) => window.unitId === unit.id) : null
  if (w) {
    // An old fixed-date assignment may contain stale dueDays that were
    // historically ignored. Do not activate those days silently: use the
    // full unit window until the administrator edits the duration (which
    // clears the legacy date).
    const effectiveDays = args.dueAtFixed ? null : args.dueDays
    const shorterDue = effectiveDays != null && effectiveDays > 0 ? addDays(w.startAt, effectiveDays) : w.endAt
    return {
      opensAt: w.startAt,
      dueAt: new Date(Math.min(shorterDue.getTime(), w.endAt.getTime())),
      mode: effectiveDays != null && effectiveDays > 0 ? 'UNIT_DAYS' : 'UNIT',
    }
  }
  // An admin may select a unit as a source reference for a semester-3
  // project; a unit from a different semester must not set its deadline.
  if (args.dueAtFixed) {
    // Historical unlinked assignments may carry BOTH fields; the fixed
    // deadline won before this feature and must keep winning until edited.
    return { opensAt: enrolledAt, dueAt: new Date(args.dueAtFixed), mode: 'LEGACY_FIXED' }
  }
  if (args.dueDays != null && args.dueDays > 0) {
    // Advanced semesters open only after the previous semester's result is
    // approved, so an enrollment-anchored deadline would already be expired
    // before the student may submit. Anchor those to the previous
    // semester's approval date when known; semester 1 and enrollments
    // without an approval record keep the enrollment anchor.
    let anchor = enrolledAt
    let mode: AssignmentWindow['mode'] = 'ENROLLMENT_DAYS'
    if (args.semester > 1 && args.semesterOpenedAt) {
      const openedAt = new Date(args.semesterOpenedAt)
      if (!Number.isNaN(openedAt.getTime())) {
        anchor = openedAt
        mode = 'SEMESTER_DAYS'
      }
    }
    return { opensAt: anchor, dueAt: addDays(anchor, args.dueDays), mode }
  }
  return { opensAt: enrolledAt, dueAt: null, mode: 'NONE' }
}

// A renewal can extend the displayed deadline, never shorten it.
export function assignmentDueAtWithRenewal(dueAt: Date | null, validUntil?: Date | null): Date | null {
  return validUntil && (!dueAt || validUntil > dueAt) ? validUntil : dueAt
}

// Historical two-argument callers retain this compatibility function.
export function assignmentDueAt(
  enrolledAt: Date,
  dueDays?: number | null,
  dueAtFixed?: Date | string | null,
): Date | null {
  if (dueAtFixed) return new Date(dueAtFixed)
  if (!dueDays) return null
  const d = new Date(enrolledAt)
  d.setDate(d.getDate() + dueDays)
  return d
}

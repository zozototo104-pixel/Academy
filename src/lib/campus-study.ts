// Study-hall presence: a student studying on the platform itself (opening
// or solving a unit, an assignment, or an exam) appears seated in the
// campus study hall even without opening the campus. Display only — this
// never touches grades, official lecture attendance, or weights.
//
// Privacy (strictest option): identity, program, activity title and the
// assigned supervisor are all derived by the server from the session and
// records; the client only names the activity kind and id. Admin sees
// every seated student in detail, a supervisor only students assigned to
// them (same program), another student only anonymous seats with no name,
// program, activity kind/title or start time, and a visitor nothing.
// Email, phone and grades are never selected or returned.
//
// Expiry: study pages pulse every 15 seconds while visible; the shared
// campus-presence cutoff drops a seat 35 seconds after its last pulse, so
// closing the page or going idle removes the figure automatically.
export type StudyKind = 'unit' | 'assignment' | 'exam' | 'reading' | 'book'
export const studyKindLabels: Record<StudyKind, string> = {
  unit: 'صفحة وحدة مفتوحة',
  assignment: 'مساحة واجب مفتوحة',
  exam: 'يؤدي امتحانًا',
  reading: 'دليل دراسة مفتوح',
  book: 'عارض كتاب مفتوح',
}
export type StudyActivity = {
  userId: string
  kind: StudyKind
  activityId: string
  title: string
  programId: string
  program: string
  startedAt: number
}

export function isStudyKind(value: unknown): value is StudyKind {
  return value === 'unit' || value === 'assignment' || value === 'exam' || value === 'reading' || value === 'book'
}

export function encodeStudy(activity: StudyActivity): string {
  return JSON.stringify({ ...activity, title: activity.title.slice(0, 300), program: activity.program.slice(0, 300) })
}

export function decodeStudy(social: string | null): StudyActivity | null {
  if (!social) return null
  try {
    const value = JSON.parse(social) as Partial<StudyActivity>
    if (typeof value.userId !== 'string' || !value.userId || !isStudyKind(value.kind)) return null
    if (typeof value.programId !== 'string' || !value.programId) return null
    return {
      userId: value.userId,
      kind: value.kind,
      activityId: typeof value.activityId === 'string' ? value.activityId : '',
      title: typeof value.title === 'string' ? value.title.slice(0, 300) : '',
      programId: value.programId,
      program: typeof value.program === 'string' ? value.program.slice(0, 300) : '',
      startedAt: typeof value.startedAt === 'number' ? value.startedAt : 0,
    }
  } catch {
    return null
  }
}

// Who may see a seated student's details: admins see everyone, a supervisor
// sees only students assigned to them in that program, a student only
// themselves. `assigned` holds "userId:programId" pairs derived server-side
// from AdmissionApplication.supervisorId at read time.
export function canSeeStudyDetails(
  viewer: { id: string; role: string },
  studentId: string,
  programId: string,
  assigned: ReadonlySet<string>,
): boolean {
  if (viewer.role === 'ADMIN') return true
  if (viewer.role === 'SUPERVISOR') return assigned.has(`${studentId}:${programId}`)
  return viewer.id === studentId
}

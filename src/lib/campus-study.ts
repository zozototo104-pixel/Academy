// Study-hall presence: a student active anywhere on the platform (solving a
// unit, an assignment, a midterm, or reading) appears seated in the campus
// study hall even without opening the campus. Display only — this never
// touches grades, official attendance, or weights.
export type StudyKind = 'unit' | 'assignment' | 'exam' | 'reading' | 'study'
export const studyKindLabels: Record<StudyKind, string> = {
  unit: 'يحل وحدة',
  assignment: 'يحل واجبًا',
  exam: 'داخل امتحان',
  reading: 'يقرأ',
  study: 'يذاكر',
}
export type StudyActivity = {
  userId: string
  kind: StudyKind
  title: string
  programId: string | null
  program: string | null
  startedAt: number
}

// Classify the student's current platform page. Only study surfaces count;
// anything else (home, payments, messages, campus itself) is not studying.
export function classifyActivity(pathname: string, search: string): StudyKind | null {
  const path = pathname.toLowerCase()
  const query = search.toLowerCase()
  if (path.startsWith('/campus') || path.startsWith('/lecture-room')) return null
  const hay = path + '?' + query
  if (/exam|midterm|final|quiz|امتحان/.test(hay)) return 'exam'
  if (/assignment|homework|واجب/.test(hay)) return 'assignment'
  if (/\/unit|units|lesson|محاضرة-ورقية/.test(hay)) return 'unit'
  if (/book|guide|read|library|كتاب|دليل/.test(hay)) return 'reading'
  if (path.startsWith('/dashboard/program')) return 'study'
  return null
}

export function programIdFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/dashboard\/program\/([^/?#]+)/)
  return match ? decodeURIComponent(match[1]).slice(0, 80) : null
}

export function sanitizeTitle(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.replace(/\s*\|\s*AACT.*$/i, '').replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, 140)
}

export function encodeStudy(activity: StudyActivity): string {
  return JSON.stringify(activity).slice(0, 900)
}

export function decodeStudy(social: string | null): StudyActivity | null {
  if (!social) return null
  try {
    const value = JSON.parse(social) as Partial<StudyActivity>
    if (typeof value.userId !== 'string' || !value.userId) return null
    const kind = (Object.keys(studyKindLabels) as StudyKind[]).includes(value.kind as StudyKind)
      ? (value.kind as StudyKind)
      : 'study'
    return {
      userId: value.userId,
      kind,
      title: sanitizeTitle(value.title),
      programId: typeof value.programId === 'string' ? value.programId : null,
      program: typeof value.program === 'string' ? value.program.slice(0, 140) : null,
      startedAt: typeof value.startedAt === 'number' ? value.startedAt : 0,
    }
  } catch {
    return null
  }
}

// Who may see a seated student's details: admins see everyone, a supervisor
// sees only their assigned students, students see anonymous figures only.
export function canSeeStudyDetails(
  viewer: { id: string; role: string },
  studentId: string,
  assignedStudentIds: ReadonlySet<string>,
): boolean {
  if (viewer.role === 'ADMIN') return true
  if (viewer.role === 'SUPERVISOR') return assignedStudentIds.has(studentId)
  return viewer.id === studentId
}

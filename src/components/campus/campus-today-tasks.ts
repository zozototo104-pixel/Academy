import {campusTaskDestination,type CampusTaskKind} from './campus-guided-walk'

// Bounded exchange type agreed for «عليك اليوم»: a known kind, the program
// name, a title, a real near due time and a resource id. No URLs — the
// client picks the destination from its local allowlist by kind. The badge
// is for near-dated tasks only, for any role (student/admin/supervisor);
// a task with no real due time in the record never enters it.
export type TodayTaskKind = CampusTaskKind | 'appeal' | 'review' | 'decision' | 'intervention' | 'grading'
export type CampusTodayTask = {
  kind: TodayTaskKind;
  programName: string;
  title: string;
  dueAt: string;
  resourceId: string;
}
export type TodayTasksState =
  | {status: 'loading'}
  | {status: 'error'}
  | {status: 'ready'; tasks: CampusTodayTask[]}

const DESTINATION: Record<string,string> = {
  appeal: 'exams-appeals', review: 'administration', decision: 'administration',
  intervention: 'academic-supervisor', grading: 'academic-supervisor',
}
export function todayTaskDestination(kind: TodayTaskKind) {
  return DESTINATION[kind] || campusTaskDestination(kind as CampusTaskKind)
}

// Near windows by kind, from the platform/box rules. They only decide
// badge visibility; no official due time changes.
const WINDOW_MS: Record<TodayTaskKind,number> = {
  meeting: 30*60_000, lecture: 30*60_000, exam: 24*3600_000,
  reading: 72*3600_000, payment: 72*3600_000, appeal: 72*3600_000,
  review: 72*3600_000, decision: 72*3600_000, intervention: 72*3600_000, grading: 72*3600_000,
}
const KINDS = new Set(Object.keys(WINDOW_MS))
const text = (value: unknown, max: number) =>
  typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : null

export function validTodayTasks(input: unknown, now = Date.now()): CampusTodayTask[] {
  if (!Array.isArray(input)) return []
  const tasks: CampusTodayTask[] = []
  for (const item of input) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const programName = text(row.programName, 160) || text(row.programTitle, 160)
    const title = text(row.title, 200)
    const resourceId = text(row.resourceId, 128)
    if (!KINDS.has(String(row.kind)) || !programName || !title || !resourceId) continue
    if (!/^[A-Za-z0-9_-]+$/.test(resourceId)) continue
    if (typeof row.dueAt !== 'string' || Number.isNaN(Date.parse(row.dueAt))) continue
    const kind = row.kind as TodayTaskKind
    const delta = Date.parse(row.dueAt) - now
    if (delta > WINDOW_MS[kind]) continue
    // A closed exam / passed meeting or lecture is no longer actionable;
    // overdue reading/payment/reply work stays visible as overdue.
    if (delta <= 0 && (kind === 'exam' || kind === 'meeting' || kind === 'lecture')) continue
    tasks.push({kind, programName, title, dueAt: row.dueAt, resourceId})
  }
  return tasks.sort((a,b)=>Date.parse(a.dueAt)-Date.parse(b.dueAt))
}

export function dueLabel(dueAt: string, now = Date.now()) {
  const delta = Date.parse(dueAt) - now
  const when = new Intl.DateTimeFormat('ar',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Gaza'}).format(new Date(dueAt))
  if (delta <= 0) return 'متأخرة · '+when
  const minutes = Math.round(delta/60_000)
  if (minutes < 60) return 'بعد '+minutes+' دقيقة · '+when
  const hours = Math.round(delta/3600_000)
  if (hours < 24) return 'بعد '+hours+' ساعة · '+when
  const days = Math.round(delta/86400_000)
  return (days === 1 ? 'غدًا' : 'بعد '+days+' أيام')+' · '+when
}

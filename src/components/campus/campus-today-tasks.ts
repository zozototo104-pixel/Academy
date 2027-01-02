import {campusTaskDestination,type CampusTaskKind} from './campus-guided-walk'

// Bounded exchange type for «عليك اليوم» (Haris final design 15:53): one
// simple red badge with a few words about the single most important
// near-dated (or just-expired, action-needed) task; the rest ordered
// inside on press. No URLs — destination from the local allowlist.
export type TodayTaskKind = CampusTaskKind | 'appeal' | 'review' | 'decision' | 'intervention' | 'grading'
export type CampusTodayTask = {
  kind: TodayTaskKind;
  // Explicit scope: a program task carries its programId (names are display
  // only, never a key); a general task says so and is never a fallback
  // when program verification fails.
  scope: 'program' | 'general';
  programId: string | null;
  programName: string;
  title: string;
  // Null only for an unpaid invoice with no due date: shown as awaiting
  // payment, never with an invented countdown or date.
  dueAt: string | null;
  endsAt?: string;
  joinOpensAt?: string | null;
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
export const APPEALS_DESTINATION = 'exams-appeals'
export function todayTaskDestination(task: CampusTodayTask, now = Date.now()) {
  if(task.kind==='meeting' && task.scope==='general') return 'lecturer'
  if (isExpiredStudyTask(task,now)) return APPEALS_DESTINATION
  return DESTINATION[task.kind] || campusTaskDestination(task.kind as CampusTaskKind)
}
export function isExpiredStudyTask(task:CampusTodayTask,now=Date.now()) {
  return (task.kind==='exam'||task.kind==='reading') && task.dueAt!==null && Date.parse(task.dueAt)<=now
}
export const taskKey = (task: CampusTodayTask) =>
  [task.kind, task.scope, task.programId || '', task.resourceId].join(':')

// Near windows by kind (display only; no official due time changes).
const WINDOW_MS: Record<TodayTaskKind,number> = {
  meeting: 30*60_000, lecture: 30*60_000, exam: 24*3600_000,
  assignment: 72*3600_000, reading: 72*3600_000, payment: 72*3600_000, appeal: 72*3600_000,
  review: 72*3600_000, decision: 72*3600_000, intervention: 72*3600_000, grading: 72*3600_000,
}
const EXPIRED_KEEP_MS = 30*86400_000
const KINDS = new Set(Object.keys(WINDOW_MS))
const text = (value: unknown, max: number) =>
  typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : null

export function validTodayTasks(input: unknown, now = Date.now()): CampusTodayTask[] {
  if (!Array.isArray(input)) return []
  const seen = new Set<string>()
  const tasks: CampusTodayTask[] = []
  for (const item of input) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const title = text(row.title, 200)
    // Invoice numbers and similar real ids stay valid; URLs do not.
    const resourceId = text(row.resourceId, 128)
    if (typeof row.kind !== 'string' || !KINDS.has(row.kind) || !title || !resourceId) continue
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(resourceId) || resourceId.includes('..')) continue
    const kind = row.kind as TodayTaskKind
    // An unpaid invoice may carry no due date at all; every other kind
    // must be dated. A present-but-invalid date is rejected either way.
    const undated = kind==='payment' && (row.dueAt===undefined || row.dueAt===null)
    if (!undated && (typeof row.dueAt !== 'string' || Number.isNaN(Date.parse(row.dueAt)))) continue
    const dueAt = undated ? null : row.dueAt as string
    const delta = dueAt===null ? null : Date.parse(dueAt) - now
    if (kind==='assignment' && (delta===null || delta<=0 || row.scope==='general')) continue
    if (delta!==null && (delta > WINDOW_MS[kind] || delta < -EXPIRED_KEEP_MS)) continue
    const scheduled = kind==='meeting' || kind==='lecture'
    const endsAt = typeof row.endsAt==='string' ? row.endsAt : undefined
    if (scheduled && dueAt!==null && delta!==null && (endsAt ? !(Date.parse(endsAt)>Math.max(now,Date.parse(dueAt))) : delta<=0)) continue
    const general = row.scope === 'general'
    const programId = text(row.programId, 128)
    const programName = text(row.programName, 160) || text(row.programTitle, 160)
    if (!general && (!programId || !programName)) continue
    const joinOpensAt = typeof row.joinOpensAt === 'string' && !Number.isNaN(Date.parse(row.joinOpensAt))
      ? row.joinOpensAt : null
    const task: CampusTodayTask = {
      kind, ...(endsAt ? {endsAt} : {}), scope: general ? 'general' : 'program',
      programId: general ? null : programId,
      programName: programName || 'مهمة عامة',
      title, dueAt, joinOpensAt, resourceId,
    }
    const key = taskKey(task)
    if (seen.has(key)) continue
    seen.add(key)
    tasks.push(task)
  }
  // Expired needing action first, then nearest expiry (2h, today, tomorrow
  // fall out of due order), nearest first inside each band.
  const band = (task: CampusTodayTask) => {
    if (task.dueAt===null) return 4 // undated invoice: after every dated task
    const delta = Date.parse(task.dueAt) - now
    return delta <= 0 ? 0 : delta <= 2*3600_000 ? 1 : delta <= 24*3600_000 ? 2 : 3
  }
  return tasks.sort((a,b)=>band(a)-band(b) ||
    (a.dueAt===null || b.dueAt===null ? 0 : Date.parse(a.dueAt)-Date.parse(b.dueAt)))
}

export function dueLabel(dueAt: string, now = Date.now()) {
  const delta = Date.parse(dueAt) - now
  if (delta <= 0) return 'انتهى موعده'
  const minutes = Math.ceil(delta/60_000)
  if (minutes < 60) return 'باقي '+minutes+' دقيقة'
  const hours = Math.round(delta/3600_000)
  if (hours < 24) return 'باقي '+hours+' ساعة'
  const days = Math.round(delta/86400_000)
  return days === 1 ? 'غدًا' : 'بعد '+days+' أيام'
}
export const SHORT_LABEL: Record<TodayTaskKind,string> = {
  assignment:'تسليم واجب قريب', reading:'قراءة قرب موعدها', exam:'امتحان قرب يغلق', meeting:'لقاءك قريب',
  lecture:'محاضرة قريبة', payment:'فاتورة قرب سدادها', appeal:'التماس بانتظار ردك',
  review:'مراجعة بانتظار قرارك', decision:'قرار بانتظار اعتمادك',
  intervention:'طالب يحتاج تدخلك', grading:'تصحيح بانتظارك',
}
export function shortPhrase(task: CampusTodayTask, now = Date.now()) {
  if (task.dueAt===null) return 'فاتورة بانتظار الدفع'
  if (isExpiredStudyTask(task,now)) return 'انتهى موعد '+task.title+' — راجع موظفة الالتماسات'
  if (Date.parse(task.dueAt)<=now) {
    if (task.kind==='lecture') return 'وقت المحاضرة الآن'
    if (task.kind==='meeting') return 'موعد اللقاء الآن'
    return SHORT_LABEL[task.kind]+' — تجاوز الموعد'
  }
  return SHORT_LABEL[task.kind]+' — '+dueLabel(task.dueAt, now)
}
// Tasks belonging to one hall/desk, shown in that place's context on arrival.
export function tasksForDestination(tasks: CampusTodayTask[], destination: string, now = Date.now()) {
  return validTodayTasks(tasks, now).filter(task =>
    todayTaskDestination(task, now) === destination)
}

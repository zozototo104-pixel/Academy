import {taskKey,todayTaskDestination,validTodayTasks,type CampusTodayTask} from './campus-today-tasks'

export type TodaySnapshot = { accountId:string; tasks:CampusTodayTask[]; checkedAt:string }

export function decodeTodaySnapshot(value:unknown, now = Date.now()): TodaySnapshot | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  if (typeof row.accountId !== 'string' || !row.accountId.trim() ||
      typeof row.checkedAt !== 'string' || !Number.isFinite(Date.parse(row.checkedAt)) ||
      !Array.isArray(row.tasks)) return null
  return {accountId:row.accountId, tasks:validTodayTasks(row.tasks,now), checkedAt:row.checkedAt}
}

/** Recheck against a fresh, session-scoped read before opening any room. */
export function recheckTodayArrival(
  selected: {accountId:string; task:CampusTodayTask; destination:string},
  current: TodaySnapshot | null,
  now = Date.now(),
): CampusTodayTask | null {
  if (!current || current.accountId !== selected.accountId) return null
  const task = current.tasks.find(item => taskKey(item) === taskKey(selected.task))
  if (!task || task.endsAt!==selected.task.endsAt || todayTaskDestination(task,now)!==selected.destination) return null
  // An earlier deadline can still point to the same exams or appeals desk.
  // A rescheduled meeting or an extension requires a fresh selection.
  if (task.dueAt !== selected.task.dueAt) {
    // An undated invoice that gains a date (or the reverse) needs a fresh
    // selection; only an exam deadline moved earlier may continue.
    if (task.kind !== 'exam' || task.dueAt===null || selected.task.dueAt===null ||
        !(Date.parse(task.dueAt) < Date.parse(selected.task.dueAt))) return null
  }
  return task
}

/** Both badge refresh and arrival recheck use the same private, uncached source. */
export async function fetchTodaySnapshot(signal:AbortSignal, request:(url:string, options:RequestInit)=>Promise<Response> = fetch): Promise<TodaySnapshot | null> {
  if (signal.aborted) return null
  try {
    const response = await request('/api/campus/today',{cache:'no-store',credentials:'same-origin',signal})
    if (!response.ok || signal.aborted) return null
    const value:unknown = await response.json()
    return signal.aborted ? null : decodeTodaySnapshot(value)
  } catch {
    return null
  }
}

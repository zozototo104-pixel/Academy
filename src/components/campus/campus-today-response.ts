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
  if (!task || todayTaskDestination(task,now) !== selected.destination) return null
  return task
}

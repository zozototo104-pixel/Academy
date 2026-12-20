import type {CampusTaskKind} from './campus-guided-walk'

// Bounded exchange type agreed for «عليك اليوم»: a known kind, the program
// name, a title, an optional real due time and a resource id. No URLs —
// the client picks the destination from its local allowlist by kind.
export type CampusTodayTask = {
  kind: CampusTaskKind;
  programName: string;
  title: string;
  dueAt?: string | null;
  resourceId: string;
}
export type TodayTasksState =
  | {status: 'loading'}
  | {status: 'error'}
  | {status: 'ready'; tasks: CampusTodayTask[]}

const KINDS = new Set(['reading','exam','meeting','lecture','payment'])
const text = (value: unknown, max: number) =>
  typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : null

export function validTodayTasks(input: unknown): CampusTodayTask[] {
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
    let dueAt: string | null = null
    if (row.dueAt != null) {
      if (typeof row.dueAt !== 'string' || Number.isNaN(Date.parse(row.dueAt))) continue
      dueAt = row.dueAt
    }
    tasks.push({kind: row.kind as CampusTaskKind, programName, title, dueAt, resourceId})
  }
  return tasks
}

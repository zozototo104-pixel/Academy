import {createHash} from 'node:crypto'
import type { StudentExamFact } from './student-exam-summary'

const MAX_REFERENCES = 20
export const CAMPUS_EXAM_REFERENCE_TTL_MS = 15 * 60 * 1000

export type CampusExamConversationScope = Readonly<{
  actorId: string
  sessionId: string
  programId: string
  conversationId: string
  desk: string
}>
type ExamReference = Readonly<{ key: string; kind: StudentExamFact['kind'] }>

/** Internal snapshot only. Persist by an opaque handle; never use browser IDs as evidence. */
export type CampusExamListSnapshot = Readonly<{
  scope: CampusExamConversationScope
  shownAt: number
  references: readonly ExamReference[]
}>

type ExamTool = Readonly<{ name: string; ordinal?: number }>
type ExamToolTarget<T extends ExamTool> =
  | { tool: T; status: 'ok'; facts: StudentExamFact[] }
  | { tool: T; status: 'needs_target'; facts: [] }

// The caller must supply only entries confirmed as displayed, in the order
// actually delivered. A plan, failed reply or current catalog is not a list.
export function makeCampusExamListSnapshot(
  scope: CampusExamConversationScope, displayed: readonly StudentExamFact[], now = Date.now(),
): CampusExamListSnapshot | null {
  const references: ExamReference[] = []
  for (const fact of displayed) {
    if (fact.programId !== scope.programId ||
        references.some(ref => ref.key === fact.examId && ref.kind === fact.kind)) return null
    references.push({ key: fact.examId, kind: fact.kind })
    if (references.length === MAX_REFERENCES) break
  }
  return references.length && Number.isSafeInteger(now) ? { scope: { ...scope }, shownAt: now, references } : null
}

function validSnapshot(scope: CampusExamConversationScope, snapshot: CampusExamListSnapshot, now: number) {
  return Number.isSafeInteger(now) && Number.isSafeInteger(snapshot.shownAt) &&
    snapshot.shownAt <= now && now - snapshot.shownAt < CAMPUS_EXAM_REFERENCE_TTL_MS &&
    scope.actorId === snapshot.scope.actorId && scope.sessionId === snapshot.scope.sessionId &&
    scope.programId === snapshot.scope.programId && scope.conversationId === snapshot.scope.conversationId &&
    scope.desk === snapshot.scope.desk
}

/** Authorize the scope and re-read official facts before using this selector.
 * Neither a stored reference nor a successful selection authorizes an action.
 */
export function resolveCampusExamTargets<T extends ExamTool>(
  scope: CampusExamConversationScope, snapshot: CampusExamListSnapshot | null,
  current: readonly StudentExamFact[], tools: readonly T[], now = Date.now(),
): ExamToolTarget<T>[] {
  const authorized = current.filter(fact => fact.programId === scope.programId)
  const displayed = snapshot && validSnapshot(scope, snapshot, now) ? snapshot.references : []
  return tools.map(tool => {
    if (tool.ordinal === undefined) return { tool, status: 'ok', facts: authorized }
    if (!Number.isInteger(tool.ordinal) || tool.ordinal < 1 || tool.ordinal > MAX_REFERENCES) {
      return { tool, status: 'needs_target', facts: [] }
    }
    const reference = displayed[tool.ordinal - 1]
    const facts = reference ? authorized.filter(fact => fact.examId === reference.key && fact.kind === reference.kind) : []
    return facts.length === 1 ? { tool, status: 'ok', facts } : { tool, status: 'needs_target', facts: [] }
  })
}

/** Namespace the existing opaque reference by exact server-verified
 * registration without an additional DB schema or browser identifier.
 * Old handles cannot be used after a replacement registration. */
export function enrollmentBoundExamConversation(conversationId:string,enrollmentId:string):string{
  return 'e-'+createHash('sha256').update(JSON.stringify([conversationId,enrollmentId])).digest('hex')
}

import { scoreDefenseBreakdown } from '@/lib/thesis-defense-score'

// Reuse the already implemented defense rubric. This version is pinned to new
// attempts; no academic program weight or graduation threshold is changed.
export const MEMBER_RUBRIC_VERSION = 'HUMAN_RUBRIC_V1'
export const memberCriteria = [
  { key: 'methodology', label: 'المنهجية', weight: 25 },
  { key: 'results', label: 'النتائج', weight: 25 },
  { key: 'contribution', label: 'الإسهام العلمي', weight: 20 },
  { key: 'literature', label: 'الأدبيات والمراجع', weight: 15 },
  { key: 'presentation', label: 'العرض والمناقشة', weight: 15 },
] as const
export function parseMemberRubric(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (Object.keys(raw).length !== memberCriteria.length) return null
  const criteria: Record<string, number> = {}
  for (const item of memberCriteria) {
    const score = raw[item.key]
    if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 10) return null
    criteria[item.key] = score
  }
  const result = scoreDefenseBreakdown(memberCriteria.map(item => ({ criterion: item.key, score0to10: criteria[item.key] })), { requireAllCriteria: true })
  return result.score == null ? null : { criteria, score: result.score }
}
type Attendance = { phase: string; studentPresent: boolean; committeeRevision: number; memberUserIds: unknown }
export function eligibleDefenseEvaluators(session: { committeeRevision: number; quorum: number | null; chairUserId: string | null; members: { userId: string }[]; attendanceEvents: Attendance[] }) {
  const events = ['START','END'].map(phase => session.attendanceEvents.find(event => event.phase === phase && event.committeeRevision === session.committeeRevision))
  if (!session.chairUserId || session.quorum == null || session.quorum < 1 ||
      events.some(event => !event?.studentPresent || !Array.isArray(event.memberUserIds))) return []
  // Only real committee members documented at BOTH opening and closing vote.
  const ids = session.members.map(member => member.userId).filter(id => events.every(event => (event!.memberUserIds as unknown[]).includes(id))).sort()
  return ids.length >= session.quorum && ids.includes(session.chairUserId) ? ids : []
}
export function aggregateMemberEvaluations(expected: string[], rows: { id: string; userId: string; rubricVersion: string; criteria: unknown; score: number; committeeRevision: number; lifecycleRevision: number }[], committeeRevision: number, lifecycleRevision: number) {
  if (!expected.length || rows.length !== expected.length || new Set(expected).size !== expected.length ||
      new Set(rows.map(row => row.userId)).size !== rows.length || rows.some(row => !expected.includes(row.userId) ||
        row.rubricVersion !== MEMBER_RUBRIC_VERSION || row.committeeRevision !== committeeRevision ||
        row.lifecycleRevision !== lifecycleRevision || parseMemberRubric(row.criteria)?.score !== row.score)) return null
  return { score: Math.round(rows.reduce((sum,row) => sum + row.score,0) / rows.length), evaluationIds: rows.map(row => row.id).sort() }
}

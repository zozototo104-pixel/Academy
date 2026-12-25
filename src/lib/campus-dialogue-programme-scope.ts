import { campusProgramReferences } from './campus-program-targets'
import type { CampusReadBinding } from './campus-read-binding'
import { isCampusReferenceOnly } from './campus-request-plan'

export type CampusProgrammeRef = 'selected' | 'named' | 'prior' | 'only'
export type CampusProgrammeFilterRef = 'none' | 'selected' | 'named' | 'prior'
export type CampusProgrammeTarget = { id: string; title: string }
export type CampusStudentScopeResolution =
  | { kind: 'account' }
  | { kind: 'programme'; programId: string }
  | { kind: 'clarify' | 'denied' }
export type CampusProgrammeFilterResolution =
  | { kind: 'none' }
  | { kind: 'programme'; programId: string }
  | { kind: 'clarify' }

const programmeRefs = ['selected', 'named', 'prior', 'only'] as const
const filterRefs = ['none', 'selected', 'named', 'prior'] as const

export const isCampusProgrammeRef = (value: unknown): value is CampusProgrammeRef =>
  typeof value === 'string' && (programmeRefs as readonly string[]).includes(value)

export const isCampusProgrammeFilterRef = (value: unknown): value is CampusProgrammeFilterRef =>
  typeof value === 'string' && (filterRefs as readonly string[]).includes(value)

function isShortAmountOrContextFollowUp(text: string): boolean {
  if (isCampusReferenceOnly(text)) return true
  const normAr = text
    .normalize('NFKC')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/[ً-ْـٰ]/g, '')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim()
  if (/^(?:و?طيب\s+)?(?:و?كم|و?قديش|و?كام|و?بكم)(?:\s+(?:المبلغ|الفاتوره|الرسوم|الباقي|المتبقي|علي|عليا|المدفوع))?[ ؟?!.]*$/u.test(normAr)) {
    return true
  }
  return /^(?:ok|okay|so|and|well)?\s*,?\s*(?:how\s+much|what\s+about\s+(?:the\s+)?(?:amount|fee|fees|invoice|balance))\s*\??$/i.test(
    text.normalize('NFKC').trim(),
  )
}

function exactResolvedIds(references: ReturnType<typeof campusProgramReferences>): string[] {
  return references.length && references.every(r => r.kind === 'resolved' && r.targets.length === 1)
    ? [...new Set(references.flatMap(r => (r.kind === 'resolved' ? r.targets.map(t => t.id) : [])))]
    : []
}

/**
 * Shared student programme-reference resolver.
 * Programme wording is only a target, never a service classifier or authority.
 * A conflicting or unknown explicit current or inherited reference must never
 * silently fall back to the selected or only programme.
 */
export function resolveCampusStudentProgrammeScope(
  scope: 'account' | 'programme',
  programmeRef: CampusProgrammeRef | undefined,
  binding: CampusReadBinding,
  programmes: readonly CampusProgrammeTarget[],
  currentText: string,
  previousText: string | undefined,
  selectedId: string | undefined,
  opts?: { includeCertificates?: boolean },
): CampusStudentScopeResolution {
  if (binding.role !== 'STUDENT' || !binding.actorId) return { kind: 'denied' }
  const ownedIds = new Set([
    ...binding.enrolled.map(e => e.programId),
    ...binding.admissions.flatMap(a => (a.programId ? [a.programId] : [])),
    ...(opts?.includeCertificates
      ? (binding.certificates ?? []).flatMap(c => (c.programId ? [c.programId] : []))
      : []),
  ])
  const current = campusProgramReferences(currentText, programmes)
  const prior = previousText ? campusProgramReferences(previousText, programmes) : []
  const currentIds = exactResolvedIds(current)
  const priorIds = exactResolvedIds(prior)
  if (current.length && currentIds.length !== 1) return { kind: 'clarify' }
  if (scope === 'account') {
    if (programmeRef || current.length) return { kind: 'clarify' }
    if (prior.length && isShortAmountOrContextFollowUp(currentText)) return { kind: 'clarify' }
    return { kind: 'account' }
  }
  let programId: string | undefined
  switch (programmeRef) {
    case 'named':
      programId = currentIds.length === 1 ? currentIds[0] : undefined
      break
    case 'prior':
      if (current.length || priorIds.length !== 1) return { kind: 'clarify' }
      programId = priorIds[0]
      break
    case 'selected':
      if (current.length || (prior.length && (priorIds.length !== 1 || priorIds[0] !== selectedId))) {
        return { kind: 'clarify' }
      }
      programId = selectedId
      break
    case 'only':
      if (
        current.length ||
        ownedIds.size !== 1 ||
        (prior.length && (priorIds.length !== 1 || !ownedIds.has(priorIds[0])))
      ) {
        return { kind: 'clarify' }
      }
      programId = [...ownedIds][0]
      break
    default:
      return { kind: 'clarify' }
  }
  if (!programId) return { kind: 'clarify' }
  if (!ownedIds.has(programId)) return { kind: 'denied' }
  return { kind: 'programme', programId }
}

/**
 * Publication-filter resolver for library reads. A resolved programme here
 * filters permitted library materials only — it never grants enrollment access.
 */
export function resolveCampusPublicOrOwnedProgrammeFilter(
  filter: CampusProgrammeFilterRef,
  binding: CampusReadBinding,
  programmes: readonly CampusProgrammeTarget[],
  currentText: string,
  previousText: string | undefined,
  selectedId: string | undefined,
): CampusProgrammeFilterResolution {
  const current = campusProgramReferences(currentText, programmes)
  const prior = previousText ? campusProgramReferences(previousText, programmes) : []
  const currentIds = exactResolvedIds(current)
  const priorIds = exactResolvedIds(prior)
  if (filter === 'none') return current.some(r => r.kind === 'resolved') ? { kind: 'clarify' } : { kind: 'none' }
  if (current.length && currentIds.length !== 1) return { kind: 'clarify' }
  let programId: string | undefined
  switch (filter) {
    case 'named':
      programId = currentIds.length === 1 ? currentIds[0] : undefined
      break
    case 'prior':
      if (current.length || priorIds.length !== 1) return { kind: 'clarify' }
      programId = priorIds[0]
      break
    case 'selected':
      if (current.length || (prior.length && (priorIds.length !== 1 || priorIds[0] !== selectedId))) {
        return { kind: 'clarify' }
      }
      programId = selectedId
      break
    default:
      return { kind: 'clarify' }
  }
  if (!programId) return { kind: 'clarify' }
  const allowedIds = new Set([
    ...binding.publicProgramIds,
    ...binding.enrolled.map(e => e.programId),
    ...binding.admissions.flatMap(a => (a.programId ? [a.programId] : [])),
  ])
  if (!allowedIds.has(programId)) return { kind: 'clarify' }
  return { kind: 'programme', programId }
}

/**
 * Published programme target resolver for public actions (e.g. apply_program).
 */
export function resolveCampusPublicProgramRef(
  ref: CampusProgrammeFilterRef,
  publicProgramIds: readonly string[],
  publicPrograms: readonly CampusProgrammeTarget[],
  currentText: string,
  previousText: string | undefined,
  selectedId: string | undefined,
): CampusProgrammeFilterResolution {
  const current = campusProgramReferences(currentText, publicPrograms)
  const prior = previousText ? campusProgramReferences(previousText, publicPrograms) : []
  const currentIds = exactResolvedIds(current)
  const priorIds = exactResolvedIds(prior)
  if (current.length && currentIds.length !== 1) return { kind: 'clarify' }
  if (ref === 'none') return current.length ? { kind: 'clarify' } : { kind: 'none' }
  let programId: string | undefined
  switch (ref) {
    case 'named':
      programId = currentIds.length === 1 ? currentIds[0] : undefined
      break
    case 'prior':
      if (current.length || priorIds.length !== 1) return { kind: 'clarify' }
      programId = priorIds[0]
      break
    case 'selected':
      if (current.length || (prior.length && (priorIds.length !== 1 || priorIds[0] !== selectedId))) {
        return { kind: 'clarify' }
      }
      programId = selectedId
      break
    default:
      return { kind: 'clarify' }
  }
  if (!programId || !publicProgramIds.includes(programId)) return { kind: 'clarify' }
  return { kind: 'programme', programId }
}

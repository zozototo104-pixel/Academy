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

const normalizeScopeText = (value: string) => value.normalize('NFKC').toLowerCase()
  .replace(/[أإآٱ]/g, 'ا').replace(/[ً-ْـٰ]/g, '').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

// Positive evidence of an account-wide request, not an inference from
// the model choosing account. A named/unknown current reference still wins.
export function hasExplicitCampusAccountScope(text: string): boolean {
  const value = normalizeScopeText(text)
  if (/(?:^| )(?:لا|مش|مو|ليس|بدون|الا|غير)(?: |$)/u.test(value)) return false
  return /(?:^| )[وبل]?(?:كل|جميع|كافه) (?:برامجي|البرامج|برامج حسابي|ملفاتي|طلباتي|فواتيري|اقساطي)(?: |$)/u.test(value) ||
    /(?:^| )[وبل]?(?:حسابي بالكامل|كامل حسابي|حسابي ككل|نوع حسابي|نوع الحساب|صفه حسابي|دور حسابي|كل حسابي|كل ما علي)(?: |$)/u.test(value) ||
    /\b(?:all (?:my )?(?:programmes|programs|invoices|applications|records)|my entire account|my account type)\b/u.test(value)
}

export function hasExplicitCampusSelectedReference(text: string): boolean {
  const value = normalizeScopeText(text)
  return /(?:^| )[وبل]?(?:هالبرنامج|برنامجي|هذا البرنامج|هادا البرنامج|البرنامج الحالي|البرنامج المحدد|البرنامج المختار|البرنامج تبعي|(?:في|ضمن|عن|على) البرنامج)(?: |$)/u.test(value) ||
    /\b(?:this|my|the current|the selected) (?:program|programme)\b/u.test(value)
}

function isContextualReference(text: string): boolean {
  return isCampusReferenceOnly(text) || hasExplicitCampusSelectedReference(text) ||
    /^(?:و?طيب )?(?:و?كم|و?قديش|و?كام|و?بكم) (?:الرسوم|رسومه|المبلغ|المده|مدته|التكلفه|السعر)$/u.test(normalizeScopeText(text)) ||
    /(?:^| )(?:منها|منه|عليه|عليها|فيه|فيها|له|لها|نفسه|نفسها|هدا|هذا|هاي|هذه)(?: |$)/u.test(normalizeScopeText(text))
}

// A prior named target is not authority to expand to the account.
// If the model omitted the programme reference, ask for clarification
// unless the current user wording expressly broadens the scope.
export function campusAccountScopeWouldBroaden(
  currentText: string, previousText: string | undefined, programmes: readonly CampusProgrammeTarget[],
): boolean {
  if (campusProgramReferences(currentText, programmes).length || hasExplicitCampusSelectedReference(currentText)) return true
  if (!previousText || hasExplicitCampusAccountScope(currentText)) return false
  return campusProgramReferences(previousText, programmes).length > 0 || hasExplicitCampusSelectedReference(previousText)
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
    if (campusAccountScopeWouldBroaden(currentText, previousText, programmes)) return { kind: 'clarify' }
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
  topicalExplanation?: string,
): CampusProgrammeFilterResolution {
  const current = campusProgramReferences(currentText, programmes)
  const prior = previousText ? campusProgramReferences(previousText, programmes) : []
  const currentIds = exactResolvedIds(current)
  const priorIds = exactResolvedIds(prior)
  // An unfiltered explanation may contain the word «برنامج» as part of
  // a literal TOPIC (e.g. an explanation of a software program), not a
  // named academic record. Accept only grounded explanatory syntax with
  // no recognized programme, and never discard an unknown target in a
  // request for that programme's books/records or a prior selected target.
  const literalTopic=topicalExplanation&&normalizeScopeText(topicalExplanation)
  const topicalOnly=current.length===1&&current[0].kind==='unresolved'&&!!literalTopic&&
    new RegExp('(?:^| )(?:شرح|مفهوم|معني|فكره) برنامج '+literalTopic+'$','u').test(normalizeScopeText(currentText))
  if (filter === 'none') return (current.length&&!topicalOnly) || hasExplicitCampusSelectedReference(currentText) ||
    (prior.length && isContextualReference(currentText))
    ? { kind: 'clarify' } : { kind: 'none' }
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
  if (ref === 'none') return current.length || hasExplicitCampusSelectedReference(currentText) ||
    (prior.length && isContextualReference(currentText))
    ? { kind: 'clarify' } : { kind: 'none' }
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

/** Public discovery is independent of the private selected programme.
 * Literal catalogue search titles are evidence, not model-issued IDs.
 * Multiple exact names are permitted for a catalogue comparison only
 * when the literal search titles match the complete referenced set. */
export function resolveCampusPublicDiscoveryTarget(
  publicProgramIds: readonly string[],
  programmes: readonly CampusProgrammeTarget[],
  currentText: string,
  previousText: string | undefined,
  selectedId: string | undefined,
  searchTitles?: readonly string[],
): CampusProgrammeFilterResolution {
  const current = campusProgramReferences(currentText, programmes)
  const prior = previousText ? campusProgramReferences(previousText, programmes) : []
  const currentIds = exactResolvedIds(current)
  const priorIds = exactResolvedIds(prior)
  const inherited = !current.length && !!prior.length && isContextualReference(currentText)
  const ids = inherited ? priorIds : currentIds
  if ((current.length || inherited) && !ids.length) return { kind: 'clarify' }
  if (ids.some(id => !publicProgramIds.includes(id))) return { kind: 'clarify' }
  if (inherited && hasExplicitCampusSelectedReference(currentText) &&
    (ids.length !== 1 || ids[0] !== selectedId)) return { kind: 'clarify' }
  if (searchTitles?.length) {
    const words = normalizeScopeText(inherited ? previousText! : currentText)
    const normalized = searchTitles.map(normalizeScopeText)
    if (normalized.some(title => !title ||
      !new RegExp('(?:^| )[وبل]?' + title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?= |$)', 'u').test(words))) return { kind: 'clarify' }
    if (ids.length) {
      const exactTitles = new Set(programmes.filter(p => ids.includes(p.id)).map(p => normalizeScopeText(p.title)))
      if (normalized.length !== exactTitles.size || normalized.some(title => !exactTitles.has(title))) return { kind: 'clarify' }
    }
  }
  if (ids.length > 1) return searchTitles?.length ? { kind: 'none' } : { kind: 'clarify' }
  if (ids.length === 1) return { kind: 'programme', programId: ids[0] }
  if (hasExplicitCampusSelectedReference(currentText)) {
    return selectedId && publicProgramIds.includes(selectedId) && !searchTitles?.length
      ? { kind: 'programme', programId: selectedId } : { kind: 'clarify' }
  }
  return { kind: 'none' }
}

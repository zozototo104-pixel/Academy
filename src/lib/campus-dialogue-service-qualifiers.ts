import type { CampusDirectorInquiry } from './campus-intents'
import type { CampusMeetingKind } from './campus-agent'
import type { CampusSupportTarget } from './campus-support-target'

/** A model requests a narrow READ; it does not supply an actor, a record ID,
 * a programme ID, a URL, or an action. The registry and existing official
 * reader remain the authorization boundary. All values here are untrusted. */
export type CampusQualifiedService = 'support.status' | 'director.case' | 'meetings.schedule' | 'certificates.status'
export type CampusQualifierScope = 'account' | 'programme' | 'public'
type Category = 'complaints' | 'requests'
type Day = 'today' | 'yesterday'
export type CampusSupportReferenceChoice =
  | { source: 'current'; slots: readonly number[] }
  | { source: 'previous' }
  | { source: 'unspecified' }
export type CampusServiceQualifier =
  | { kind: 'aggregate'; category: Category | 'all' }
  | { kind: 'specific'; reference: CampusSupportReferenceChoice; day?: Day; category?: Category }
  | { kind: CampusDirectorInquiry }
  | { kind: CampusMeetingKind }
  | { kind: 'ceremony' }

type TicketEvidence = Readonly<{
  current: readonly string[]
  previous: readonly string[]
}>
// Exact format already accepted by the canonical support-ticket reader.
// This parses identifiers only, not intent, subject, dates, or question words.
const references = (text: string) => [...new Set(text.match(/(?<![a-z0-9])c[a-z0-9]{24}(?![a-z0-9])/gi) ?? [])]

/** Call on the original current clause and at most the immediately prior
 * user turn, never on model output or assistant-produced transcript.
 * Do not serialize local evidence as additional model data. Only slot
 * metadata is intended for the model alongside the original user message,
 * which this adapter does not edit. The previous turn is a reference hint,
 * not proof that the user owns even one ticket. */
export function prepareCampusSupportReferenceEvidence(currentText: string, previousUserText?: string) {
  const current = references(currentText)
  const previous = references(previousUserText ?? '')
  return {
    local: Object.freeze({current: Object.freeze(current), previous: Object.freeze(previous)}),
    model: {
      currentSlots: current.length <= 3 ? current.map((_, index) => index + 1) : [],
      currentReferenceCount: current.length,
      previousSingleReference: previous.length === 1,
    },
  }
}

export type CampusResolvedServiceQualifier =
  | { service: 'support.status'; kind: 'aggregate'; category: Category | 'all' }
  // Raw reference values below are server-only canonical reader arguments.
  | { service: 'support.status'; kind: 'specific'; target: Extract<CampusSupportTarget, {kind:'specific'}> }
  | { service: 'director.case'; kind: CampusDirectorInquiry }
  | { service: 'meetings.schedule'; kind: CampusMeetingKind }
  | { service: 'certificates.status'; kind: 'ceremony' }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
const closedKeys = (value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []) =>
  required.every(key => Object.hasOwn(value, key)) &&
  Object.keys(value).every(key => required.includes(key) || optional.includes(key))
const isCategory = (value: unknown): value is Category => value === 'complaints' || value === 'requests'
const isDay = (value: unknown): value is Day => value === 'today' || value === 'yesterday'
const isDirectorKind = (value: unknown): value is CampusDirectorInquiry =>
  value === 'procedure' || value === 'case' || value === 'booking' || value === 'recommendation'
const isMeetingKind = (value: unknown): value is CampusMeetingKind =>
  value === 'all' || value === 'personal' || value === 'advisor'

/** Resolve a closed model qualifier against CURRENT local text evidence.
 * Undefined means schema/target unsupported: retry understanding or clarify,
 * never fall back to a lexical/default/broader read. The caller must bind
 * the selected scope, then use the exact same resolved qualifier for the
 * initial read and every subsequent official-source revalidation.
 *
 * Support slots are relative to the ORIGINAL tool clause, not the entire
 * compound turn. The model cannot manufacture a reference or read a
 * foreign record: the canonical reader rechecks requesterId and CAMPUS.
 */
export function resolveCampusServiceQualifier(
  service: CampusQualifiedService, scope: CampusQualifierScope, value: unknown,
  evidence?: TicketEvidence,
): CampusResolvedServiceQualifier | undefined {
  if (!isRecord(value)) return undefined
  if (service === 'certificates.status') {
    if (!closedKeys(value, ['kind']) || value.kind !== 'ceremony' ||
        (scope !== 'programme' && scope !== 'account')) return undefined
    return { service, kind: 'ceremony' }
  }
  if (service === 'director.case') {
    if (!closedKeys(value, ['kind']) || !isDirectorKind(value.kind)) return undefined
    if (value.kind === 'procedure' ? scope !== 'public' : scope !== 'account' && scope !== 'programme') return undefined
    return { service, kind: value.kind }
  }
  if (service === 'meetings.schedule') {
    if (!closedKeys(value, ['kind']) || !isMeetingKind(value.kind)) return undefined
    // Programme scope of the official calendar suppresses personal invites.
    // Request advisor explicitly there; 'all' really means both calendars.
    if (scope !== 'account' && !(scope === 'programme' && value.kind === 'advisor')) return undefined
    return { service, kind: value.kind }
  }
  if (service !== 'support.status' || scope !== 'account' || !evidence) return undefined
  if (value.kind === 'aggregate') {
    if (!closedKeys(value, ['kind','category']) || !(value.category === 'all' || isCategory(value.category)) ||
        evidence.current.length) return undefined
    return { service, kind: 'aggregate', category: value.category }
  }
  if (value.kind !== 'specific' || !closedKeys(value, ['kind','reference'], ['day','category']) ||
      (Object.hasOwn(value,'day') && !isDay(value.day)) ||
      (Object.hasOwn(value,'category') && !isCategory(value.category)) ||
      !isRecord(value.reference)) return undefined
  const ref = value.reference
  let selected: string[]
  if (ref.source === 'current') {
    if (!closedKeys(ref, ['source','slots']) || !Array.isArray(ref.slots) ||
        ref.slots.length < 1 || ref.slots.length > 3 ||
        // A partially selected multi-ticket clause may not silently drop a
        // supplied reference; split the actual clause or clarify instead.
        ref.slots.length !== evidence.current.length ||
        new Set(ref.slots).size !== ref.slots.length ||
        !ref.slots.every((slot: unknown) => typeof slot === 'number' && Number.isInteger(slot) &&
          slot >= 1 && slot <= evidence.current.length)) return undefined
    selected = ref.slots.map(slot => evidence.current[slot - 1])
  } else if (ref.source === 'previous') {
    if (!closedKeys(ref, ['source']) || evidence.current.length || evidence.previous.length !== 1) return undefined
    selected = [...evidence.previous]
  } else if (ref.source === 'unspecified') {
    // The canonical reader refuses ambiguity (two matching rows); not a
    // latest-ticket shortcut. An explicit current or previous reference
    // must not be silently dropped to this broader path.
    if (!closedKeys(ref, ['source']) || evidence.current.length || evidence.previous.length) return undefined
    selected = []
  } else return undefined
  if (selected.some(ref => !/^c[a-z0-9]{24}$/i.test(ref))) return undefined
  return { service, kind: 'specific', target: {
    kind: 'specific', references: selected,
    ...(isDay(value.day) ? {day: value.day} : {}),
    ...(isCategory(value.category) ? {category: value.category} : {}),
  } }
}

/** Model prompt projection: options, not canned questions or answer text. */
export const CAMPUS_SERVICE_QUALIFIER_GUIDE = {
  'support.status': {
    scope:'account',
    aggregate:{kind:'aggregate',category:['all','complaints','requests']},
    specific:{kind:'specific',reference:[
      {source:'current',slots:'all referenced numeric current slots of this clause, 1–3'},
      {source:'previous',constraint:'explicit continuation of the immediately preceding single reference'},
      {source:'unspecified',constraint:'no supplied current/prior reference; reader checks unique match'},
    ],optional:{day:['today','yesterday'],category:['complaints','requests']}},
    unsupported:'ask clarification instead of dropping a date, target or unsupported qualifier',
  },
  'director.case': { kind: ['procedure','case','booking','recommendation'],
    scope:'public for procedure; account or programme for own case, booking or recommendation' },
  'certificates.status': {kind:['ceremony'], optional:true,
    scope:'فقط لموعد حفل تخرج الطالب نفسه أو حالته. احذف qualifier لسؤال الشهادة العادي. programme للبرنامج المحدد.'},
  'meetings.schedule': {kind:['all','personal','advisor'],
    scope:'account for all or personal; account or programme for advisor'},
} as const

import type { TextAiCallOpts } from './text-ai'

/**
 * Isolated shared-agent pilot for campus-shared-agent-experiment.
 *
 * This module is deliberately not wired to a route and grants no permission.
 * The caller injects the platform text completion contract and an official
 * public reader. Only synthetic/public questions belong in this pilot: a
 * question that looks private is rejected before either dependency runs.
 * Binding identifiers stay server-side and are never put in a model prompt;
 * official fact values stay local behind tokens during composition.
 */

export const CAMPUS_SHARED_AGENT_PILOT_SERVICES = [
  'programs.catalog',
  'admissions.application_help',
  'scholarships.offers',
  'support.access_help',
] as const

export type CampusSharedAgentPilotService =
  (typeof CAMPUS_SHARED_AGENT_PILOT_SERVICES)[number]

export interface CampusSharedAgentPilotBinding {
  accountId: string
  programId: string
  sessionGeneration: number
  requestId: string
  employeeId: string
}

export interface CampusSharedAgentPilotFact {
  id: string
  label: string
  value: string
  visibility: 'public'
  source: 'official-public'
}

export type CampusSharedAgentPilotComplete = (
  opts: TextAiCallOpts,
) => Promise<string>

export type CampusSharedAgentPilotReader = (input: {
  service: CampusSharedAgentPilotService
  binding: Readonly<CampusSharedAgentPilotBinding>
}) => Promise<readonly CampusSharedAgentPilotFact[]>

export type CampusSharedAgentPilotOutcome =
  | {
      status: 'answered'
      requestId: string
      employeeId: string
      services: CampusSharedAgentPilotService[]
      answer: string
      composition: 'model' | 'official-fallback'
    }
  | {
      status: 'clarify' | 'stale' | 'unavailable'
      requestId: string
      employeeId: string
      answer: string
    }

export interface CampusSharedAgentPilotInput {
  question: string
  binding: CampusSharedAgentPilotBinding
  complete: CampusSharedAgentPilotComplete
  readOfficial: CampusSharedAgentPilotReader
  /** Server-owned freshness check: account + program + session generation. */
  isBindingCurrent: (
    binding: Readonly<CampusSharedAgentPilotBinding>,
  ) => boolean | Promise<boolean>
  /** Optional once-only final delivery gate for late/retry races. */
  deliveryGate?: CampusSharedAgentPilotDeliveryGate
  timeoutMs?: number
}

type PlannerClause = {
  polarity: 'positive' | 'negative'
  owner: 'self' | 'other' | 'unknown'
  service: CampusSharedAgentPilotService | null
}

const SERVICE_SET = new Set<string>(CAMPUS_SHARED_AGENT_PILOT_SERVICES)
const CLARIFY_ANSWER = 'ممكن توضّح طلبك أكثر حتى أجيبك من المصدر الرسمي الصحيح؟'
const STALE_ANSWER = 'تغيّرت جلستك أو برنامجك، فألغيت الرد القديم حتى لا يصلك جواب غير مطابق.'
const UNAVAILABLE_ANSWER = 'تعذّر جلب المعلومة الرسمية الآن، فما رح أخمّن جوابًا.'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort()
  const expected = [...keys].sort()
  return actual.length === expected.length
    && actual.every((key, index) => key === expected[index])
}

function validBinding(binding: CampusSharedAgentPilotBinding): boolean {
  return Boolean(
    binding
    && [binding.accountId, binding.programId, binding.requestId, binding.employeeId]
      .every((value) => typeof value === 'string' && value.length > 0 && value.length <= 200)
    && Number.isSafeInteger(binding.sessionGeneration)
    && binding.sessionGeneration >= 0,
  )
}

/**
 * Public-pilot input gate. This is not a general private-data sanitizer and
 * must not be treated as one: private questions need a separately proven
 * design. Here, anything that looks like contact/credential/identifier data
 * fails closed before the planner or reader can see it.
 */
function looksPrivate(question: string): boolean {
  return /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/.test(question)
    || /https?:\/\/|www\./i.test(question)
    || /(?:\+?\d[\s().-]*){7,}\d/.test(question)
    || /\b(?:password|passcode|otp|token|secret|api[- ]?key)\b/i.test(question)
    || /(?:كلمة\s*السر|رمز\s*التحقق|رقم\s*الهوية|رقم\s*هويتي|جواز\s*السفر)/.test(question)
}

function parsePlanner(text: string): PlannerClause[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(parsed) || !exactKeys(parsed, ['clauses'])) return null
  if (!Array.isArray(parsed.clauses) || parsed.clauses.length < 1 || parsed.clauses.length > 3) {
    return null
  }

  const clauses: PlannerClause[] = []
  for (const raw of parsed.clauses) {
    if (!isRecord(raw) || !exactKeys(raw, ['polarity', 'owner', 'service'])) return null
    if (raw.polarity !== 'positive' && raw.polarity !== 'negative') return null
    if (raw.owner !== 'self' && raw.owner !== 'other' && raw.owner !== 'unknown') return null
    if (raw.service !== null
      && (typeof raw.service !== 'string' || !SERVICE_SET.has(raw.service))) return null
    clauses.push({
      polarity: raw.polarity,
      owner: raw.owner,
      service: raw.service as CampusSharedAgentPilotService | null,
    })
  }
  return clauses
}

function validFacts(
  facts: readonly CampusSharedAgentPilotFact[],
): facts is readonly CampusSharedAgentPilotFact[] {
  if (!Array.isArray(facts) || facts.length < 1 || facts.length > 12) return false
  const ids = new Set<string>()
  return facts.every((fact) => {
    if (!isRecord(fact) || !exactKeys(fact, ['id', 'label', 'value', 'visibility', 'source'])) {
      return false
    }
    if (typeof fact.id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,79}$/i.test(fact.id)) return false
    if (ids.has(fact.id)) return false
    ids.add(fact.id)
    return typeof fact.label === 'string'
      && fact.label.trim().length > 0
      && fact.label.length <= 160
      && typeof fact.value === 'string'
      && fact.value.trim().length > 0
      && fact.value.length <= 2000
      && fact.visibility === 'public'
      && fact.source === 'official-public'
      && !looksPrivate(fact.value)
  })
}

async function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('CAMPUS_SHARED_AGENT_PILOT_TIMEOUT')), timeoutMs)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function boundedTimeout(value: number | undefined): number {
  if (!Number.isFinite(value)) return 15_000
  return Math.min(60_000, Math.max(1, Math.floor(value as number)))
}

function outcome(
  status: 'clarify' | 'stale' | 'unavailable',
  binding: CampusSharedAgentPilotBinding,
): CampusSharedAgentPilotOutcome {
  return {
    status,
    requestId: binding.requestId,
    employeeId: binding.employeeId,
    answer: status === 'clarify'
      ? CLARIFY_ANSWER
      : status === 'stale' ? STALE_ANSWER : UNAVAILABLE_ANSWER,
  }
}

/**
 * Once-only final gate keyed by the complete server binding. A UI can use
 * the same identity to discard a late response after logout/program switch;
 * this gate proves the server-side half and does not claim display proof.
 */
export class CampusSharedAgentPilotDeliveryGate {
  private readonly claimed = new Set<string>()
  private readonly invalidated = new Set<string>()

  private bindingKey(binding: CampusSharedAgentPilotBinding): string {
    return [
      binding.accountId,
      binding.programId,
      String(binding.sessionGeneration),
      binding.requestId,
      binding.employeeId,
    ].join('\u0000')
  }

  private sessionKey(binding: CampusSharedAgentPilotBinding): string {
    return [binding.accountId, binding.programId, String(binding.sessionGeneration)].join('\u0000')
  }

  invalidate(binding: CampusSharedAgentPilotBinding): void {
    this.invalidated.add(this.sessionKey(binding))
  }

  claim(binding: CampusSharedAgentPilotBinding): boolean {
    if (!validBinding(binding) || this.invalidated.has(this.sessionKey(binding))) return false
    const key = this.bindingKey(binding)
    if (this.claimed.has(key)) return false
    this.claimed.add(key)
    return true
  }
}

export async function runCampusSharedAgentPilot(
  input: CampusSharedAgentPilotInput,
): Promise<CampusSharedAgentPilotOutcome> {
  const binding = { ...input.binding }
  if (!validBinding(binding)) return outcome('clarify', binding)

  const question = typeof input.question === 'string' ? input.question.trim() : ''
  if (!question || question.length > 1000 || looksPrivate(question)) {
    return outcome('clarify', binding)
  }

  const timeoutMs = boundedTimeout(input.timeoutMs)
  const stillCurrent = async (): Promise<boolean> => {
    try {
      return await withTimeout(Promise.resolve(input.isBindingCurrent(binding)), timeoutMs)
    } catch {
      return false
    }
  }

  if (!(await stillCurrent())) return outcome('stale', binding)

  let plannerText: string
  try {
    plannerText = await withTimeout(input.complete({
      system: [
        'أنت مخطط فهم فقط لمقر أكاديمية. لا تجب عن السؤال ولا تخترع حقائق.',
        'أعد JSON فقط بالشكل {"clauses":[{"polarity":"positive|negative","owner":"self|other|unknown","service":"...|null"}]}.',
        `الخدمات المسموحة فقط: ${CAMPUS_SHARED_AGENT_PILOT_SERVICES.join(', ')}.`,
        'كل بند مستقل وبنفس ترتيب السؤال، بحد أقصى ثلاثة بنود.',
        'النفي أو طلب شخص آخر أو الهدف المجهول يجب أن يظهر صراحة في polarity/owner/service.',
        'لا تضف معرفات أو روابط أو أسعارًا أو إجراءات أو أي مفتاح آخر.',
      ].join('\n'),
      history: [{ role: 'user', text: question }],
      temperature: 0,
      maxOutputTokens: 300,
      json: true,
      purpose: 'CHAT',
      taskLevel: 'GENERAL',
      timeoutMs,
    }), timeoutMs)
  } catch {
    return outcome('clarify', binding)
  }

  const clauses = parsePlanner(plannerText)
  if (!clauses || clauses.some((clause) => (
    clause.polarity !== 'positive' || clause.owner !== 'self' || clause.service === null
  ))) {
    return outcome('clarify', binding)
  }

  const services = [...new Set(clauses.map((clause) => clause.service as CampusSharedAgentPilotService))]
  if (!(await stillCurrent())) return outcome('stale', binding)

  const factsByService: Array<{
    service: CampusSharedAgentPilotService
    facts: readonly CampusSharedAgentPilotFact[]
  }> = []
  try {
    for (const service of services) {
      const facts = await withTimeout(
        input.readOfficial({ service, binding }),
        timeoutMs,
      )
      if (!validFacts(facts)) return outcome('unavailable', binding)
      factsByService.push({ service, facts })
      if (!(await stillCurrent())) return outcome('stale', binding)
    }
  } catch {
    return outcome('unavailable', binding)
  }

  const tokens: Array<{ token: string; label: string; value: string }> = []
  const tokenLines: string[] = []
  for (const { service, facts } of factsByService) {
    for (const fact of facts) {
      const token = `{{F${tokens.length + 1}}}`
      tokens.push({ token, label: fact.label, value: fact.value })
      // Labels and values stay local. The composer sees only the closed
      // service id and an opaque token, so it cannot paraphrase an unchosen
      // official text or leak a bound value.
      tokenLines.push(`${service} ${token}`)
    }
  }

  const officialFallback = tokens
    .map(({ label, value }) => `${label}: ${value}`)
    .join('\n')

  let answer = officialFallback
  let composition: 'model' | 'official-fallback' = 'official-fallback'
  try {
    const composed = await withTimeout(input.complete({
      system: [
        'صغ جوابًا طبيعيًا قصيرًا بالعربية من رموز الحقائق الرسمية فقط.',
        'استعمل كل رمز معطى مرة واحدة بالضبط، ولا تحذف أو تكرر أو تخترع رمزًا.',
        'لا تكتب أرقامًا أو عملات أو روابط أو وعودًا أو تنفيذًا؛ القيم الرسمية داخل الرموز.',
        'لا تذكر أنك نموذج ولا تشرح آلية الرموز.',
      ].join('\n'),
      history: [{ role: 'user', text: tokenLines.join('\n') }],
      temperature: 0.2,
      maxOutputTokens: 500,
      purpose: 'CHAT',
      taskLevel: 'GENERAL',
      timeoutMs,
    }), timeoutMs)

    const foundTokens = composed.match(/\{\{F\d+\}\}/g) ?? []
    const expectedTokens = tokens.map(({ token }) => token)
    const proseWithoutTokens = expectedTokens.reduce(
      (text, token) => text.replace(token, ''),
      composed,
    )
    const validComposition = composed.trim().length > 0
      && foundTokens.length === expectedTokens.length
      && expectedTokens.every((token) => foundTokens.filter((found) => found === token).length === 1)
      && !/\d/.test(proseWithoutTokens)
      && !/https?:\/\/|www\.|@/.test(proseWithoutTokens)
      && !/(?:دولار|شيكل|مجانًا|مجانا|مضمون|تم\s+(?:الدفع|الاعتماد|التسجيل|التنفيذ))/.test(proseWithoutTokens)

    if (validComposition) {
      answer = tokens.reduce(
        (text, { token, value }) => text.replace(token, value),
        composed.trim(),
      )
      composition = 'model'
    }
  } catch {
    // Selected official facts only; never widen to unselected candidates.
    answer = officialFallback
    composition = 'official-fallback'
  }

  if (!(await stillCurrent())) return outcome('stale', binding)
  if (input.deliveryGate && !input.deliveryGate.claim(binding)) {
    return outcome('stale', binding)
  }

  return {
    status: 'answered',
    requestId: binding.requestId,
    employeeId: binding.employeeId,
    services,
    answer,
    composition,
  }
}

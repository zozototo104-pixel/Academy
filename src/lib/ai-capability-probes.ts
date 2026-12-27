// Auto AI capability probes (step 4) — tiny, cheap, purpose-shaped checks.
//
// Probes run in the background refresh, and a separate quota-bounded
// first-task preflight may reuse these builders. Neither runs on every
// request. Background probes are capped and only for opted-in providers.
// A probe never invents a
// capability: a pass records the flag as probe-verified, a fail records
// the flag as probe-observed-false, and a probe that errors records
// nothing at all.
//
// The OCR probe plants a literal string: the refresh caller renders it
// onto a 1-page image (or, for a text-only smoke check, sends it as text)
// and asks the model to return it. The evaluator below only checks the
// returned text for the planted literal — it never sees the image itself,
// so it is unit-testable with a stubbed call function.
import { randomInt } from 'node:crypto'
import type { ModelCapability, TextAiPurpose } from './text-ai'
import { failureReason, failureState, type ReadinessReason, type ReadinessState } from './ai-auto-readiness'

export type ProbeKind = 'ocr' | 'json' | 'long-context' | 'text'

export interface ProbeCallInput {
  kind: ProbeKind
  prompt: string
  planted?: string
  expectedValue?: number
  inputChars?: number
  purpose?: TextAiPurpose
}

export interface ProbeCallResult {
  text: string
  ok: boolean
  error?: string
  status?: number
  retryAt?: number
  policyBlocked?: boolean
}

export type ProbeCallFn = (input: ProbeCallInput & { provider: string; model: string }) => Promise<ProbeCallResult>

export interface ProbeResult {
  kind: ProbeKind
  provider: string
  model: string
  purpose?: TextAiPurpose
  pass: boolean
  detail: string
  readiness?: ReadinessState
  httpStatus?: number
  reason?: ReadinessReason
  retryAt?: number
}

export const PROBE_MAX_MODELS_PER_PROVIDER_PER_RUN = 3
export const PROBE_LONG_CONTEXT_CHARS = 100_000

// Deterministic planted literal (seeded in tests). Production callers pass
// their own seed so the literal is not predictable across runs.
export function probePlantedLiteral(seed = '7Q3Z'): string {
  return `AUTO-PROBE-OCR-${String(seed).replace(/[^A-Za-z0-9]/g, '').slice(0, 12) || '7Q3Z'}`
}

export function buildOcrProbe(seed = '7Q3Z'): ProbeCallInput {
  const planted = probePlantedLiteral(seed)
  return {
    kind: 'ocr',
    // The planted literal is deliberately NOT in the prompt: the refresh
    // caller renders it onto the 1-page probe image (input.planted) and
    // the model must read it from the image. A prompt containing the
    // literal would let the model copy it without reading anything.
    planted,
    prompt: 'Read the page image and repeat exactly the code printed on it, with no other words.',
  }
}

// Ordinary CHAT only needs a working text response. The actual request
// still owns its structured schema or other task-specific validation.
export function buildTextProbe(purpose: string = 'CHAT'): ProbeCallInput {
  const examples: Record<string, { prompt: string; planted: string }> = {
    ANALYSIS: { prompt: 'A library opens on Monday and closes on Friday. Which day does it open? Reply with the day only.', planted: 'Monday' },
    GENERATION: { prompt: 'Fact: Paris is the capital of France. Complete this study flashcard: What is the capital of France? Reply with the answer only.', planted: 'Paris' },
    REVIEW: { prompt: 'Fact: whales are mammals. Correct the wrong category in this answer: whales are fish. Reply with the correct category only.', planted: 'mammals' },
    GRADING: { prompt: 'Correct answer: water. A student answered sand. Reply with the correct answer only.', planted: 'water' },
  }
  return { kind: 'text', ...(examples[purpose] || { prompt: 'Say hello in one short plain-text sentence.' }) }
}

// The optional seed makes the synthetic challenge reproducible in tests.
// Only the prompt is sent to the model. The answer stays with this probe.
export function buildJsonProbe(purpose = 'CHAT', seed = randomInt(2 ** 32)): ProbeCallInput {
  const a = 100 + seed % 900
  const b = 10 + Math.floor(seed / 900) % 40
  let instruction = `I have ${a} tickets and receive ${b} more. How many now?`
  let expectedValue = a + b
  if (purpose === 'ANALYSIS') {
    instruction = `Revenue is ${a} and expenses are ${b}. Calculate net profit.`
    expectedValue = a - b
  } else if (purpose === 'GRADING') {
    const factor = 11 + seed % 40
    const count = 5 + Math.floor(seed / 40) % 5
    instruction = `A learner says ${factor} times ${count} equals ${factor * count + 1}. Give the correct product.`
    expectedValue = factor * count
  } else if (purpose === 'REVIEW') {
    instruction = `Audit this invoice: ${a} plus ${b} is listed as ${a + b - 1}. Give the corrected total.`
  } else if (purpose === 'GENERATION') {
    instruction = `Generate the next integer in this arithmetic sequence: ${a}, ${a + b}, ${a + 2 * b}.`
    expectedValue = a + 3 * b
  }
  return { kind: 'json', expectedValue, prompt: `${instruction} Reply ONLY as JSON with keys "probe":true and "value":the computed integer.` }
}

export function buildLongContextProbe(chars: number = PROBE_LONG_CONTEXT_CHARS, seed = randomInt(2 ** 32)): ProbeCallInput {
  const size = Math.max(1_000, Math.floor(chars) || PROBE_LONG_CONTEXT_CHARS)
  const planted = seed.toString(16).padStart(8, '0').toUpperCase()
  const tail = `\nCODE: ${planted}\n`
  return {
    kind: 'long-context', planted, inputChars: size,
    prompt: `Return only the code following CODE near the end of the text.\n${'x'.repeat(size - tail.length)}${tail}`,
  }
}

export function evaluateProbeResponse(kind: ProbeKind, result: ProbeCallResult, input: ProbeCallInput): { pass: boolean; detail: string } {
  if (!result.ok) return { pass: false, detail: `probe call failed: ${String(result.error || 'unknown error').slice(0, 120)}` }
  const text = String(result.text || '')
  if (kind === 'text') return text.trim() && (!input.planted || text.trim().replace(/[.!?。]+$/, '').trim().toLowerCase() === input.planted.toLowerCase())
    ? { pass: true, detail: 'received a simple task-shaped text response' }
    : { pass: false, detail: 'empty or unrelated text response' }
  if (kind === 'ocr') {
    const planted = String(input.planted || '')
    if (!planted) return { pass: false, detail: 'ocr probe has no planted literal' }
    return text.includes(planted)
      ? { pass: true, detail: 'planted literal returned verbatim' }
      : { pass: false, detail: 'planted literal missing from response' }
  }
  if (kind === 'json') {
    try {
      const parsed = JSON.parse(text.trim())
      if (parsed && typeof parsed === 'object' && parsed.probe === true && Number.isInteger(input.expectedValue) && parsed.value === input.expectedValue) {
        return { pass: true, detail: 'valid JSON shape with expected keys' }
      }
      return { pass: false, detail: 'JSON parsed but shape differs from the requested object' }
    } catch {
      return { pass: false, detail: 'response is not valid JSON' }
    }
  }
  // long-context: require the marker from the far end of this input;
  // a truncation / context-length error in the text (or an empty reply)
  // means the input did not fit.
  if (!text.trim()) return { pass: false, detail: 'empty response to long-context input' }
  if (/context (length|window)|too long|truncat|maximum context|input too large/i.test(text)) {
    return { pass: false, detail: 'model reports the input exceeds its context' }
  }
  return input.planted && text.trim() === input.planted
    ? { pass: true, detail: `accepted a ${input.inputChars || 0}-char input` }
    : { pass: false, detail: 'model did not confirm acceptance of the long input' }
}

// Capability flags a probe outcome may set. A pass sets the flag true
// (probe-verified); a fail sets it false (probe-observed). A probe that
// errors (ok: false) sets nothing — an error is not evidence about the
// model. Long-context has no ModelCapability flag of its own: its outcome
// is recorded in the probe result only, and the scorer (step 5) reads the
// catalog contextLength, never an invented number.
export function probeCapabilityUpdate(kind: ProbeKind, pass: boolean): Partial<ModelCapability> {
  if (kind === 'ocr') return { ocr: pass }
  if (kind === 'json') return { extraction: pass }
  return {}
}

export interface RunCapabilityProbesInput {
  provider: string
  models: string[]
  kinds?: ProbeKind[]
  // Existing call slots may perform a different task-specific challenge.
  probeFor?: (model: string, slot: ProbeKind) => ProbeCallInput | null
  callModel: ProbeCallFn
  maxModelsPerRun?: number
  timeoutMs?: number
}

export interface RunCapabilityProbesResult {
  results: ProbeResult[]
  capabilityUpdates: Record<string, Partial<ModelCapability>>
  probedModels: string[]
  lastConsidered?: string
  skipped: string[]
}

// Run the probes for at most `maxModelsPerRun` models (default 3). Models
// beyond the cap are reported in `skipped`, never probed — the cap is the
// quota guard. Every probe call is awaited with a hard timeout via
// Promise.race so a hung model cannot stall the refresh.
export async function runCapabilityProbes(input: RunCapabilityProbesInput): Promise<RunCapabilityProbesResult> {
  const provider = String(input.provider || '').toUpperCase()
  const kinds = input.kinds?.length ? input.kinds : (['ocr', 'json'] as ProbeKind[])
  const maxModels = Math.max(0, Math.min(10, Math.floor(input.maxModelsPerRun ?? PROBE_MAX_MODELS_PER_PROVIDER_PER_RUN)))
  const timeoutMs = Math.max(1_000, Math.floor(input.timeoutMs ?? 15_000))
  const probedModels = input.models.slice(0, maxModels)
  const skipped = input.models.slice(maxModels)
  const results: ProbeResult[] = []
  const capabilityUpdates: Record<string, Partial<ModelCapability>> = {}
  const withTimeout = async (probe: ProbeCallInput & { provider: string; model: string }): Promise<ProbeCallResult> => {
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      const timeout = new Promise<ProbeCallResult>((resolve) => {
        timer = setTimeout(() => resolve({ text: '', ok: false, error: 'PROBE_TIMEOUT' }), timeoutMs)
      })
      return await Promise.race([input.callModel(probe), timeout])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
  for (const model of probedModels) {
    for (const slot of kinds) {
      const probe = input.probeFor ? input.probeFor(model, slot)
        : slot === 'ocr' ? buildOcrProbe() : slot === 'json' ? buildJsonProbe() : slot === 'text' ? buildTextProbe() : buildLongContextProbe()
      if (!probe) continue
      const kind = probe.kind
      let outcome: ProbeCallResult
      try {
        outcome = await withTimeout({ ...probe, provider, model })
      } catch (e: any) {
        outcome = { text: '', ok: false, status: Number(e?.status) || undefined, error: String(e?.message || 'PROBE_ERROR').slice(0, 120) }
      }
      // A local policy refusal is not evidence about the provider.
      if (outcome.policyBlocked) {
        if (!results.some(result => result.model === model)) skipped.push(model)
        break
      }
      const evaluated = evaluateProbeResponse(kind, outcome, probe)
      // A format mismatch is capability evidence, not an outage.
      const readiness = outcome.ok
        ? (evaluated.pass ? 'READY' : undefined)
        : failureState(outcome.status, outcome.error)
      results.push({ kind, provider, model, ...(probe.purpose ? { purpose: probe.purpose } : {}), pass: evaluated.pass, readiness,
        ...(!outcome.ok && readiness ? {
          ...(Number.isInteger(outcome.status) && Number(outcome.status) >= 100 && Number(outcome.status) <= 599 ? { httpStatus: outcome.status } : {}),
          reason: failureReason(readiness, outcome.status, outcome.error || ''),
        } : {}),
        ...(outcome.retryAt ? { retryAt: outcome.retryAt } : {}),
        detail: outcome.ok ? evaluated.detail : (readiness || 'PROBE_RESPONSE_INVALID') })
      if (!outcome.ok) break
      if (outcome.ok && (!probe.purpose || kind !== 'json' || evaluated.pass)) {
        // A task's wrong numeric value is not proof that JSON extraction
        // is impossible; only generic JSON failures demote that flag.
        capabilityUpdates[model] = { ...(capabilityUpdates[model] || {}), ...probeCapabilityUpdate(kind, evaluated.pass) }
      }
    }
  }
  const attempted = new Set(results.map(result => result.model))
  return { results, capabilityUpdates, probedModels: probedModels.filter(model => attempted.has(model)), skipped,
    lastConsidered: probedModels.at(-1) }
}

import { campusChatBudget, CAMPUS_CHAT_ATTEMPTS } from './campus-chat-budget'
import { createHash, randomUUID } from 'crypto'
import { readLocalQuotaHeadroom } from './ai-quota-headroom-adapter'
import { createDeclaredQuotaDispatch, LocalQuotaAdmissionDenied, localQuotaClaims, localQuotaTokenReservation, type QuotaDispatch } from './ai-quota-admission'
import { createPostgresQuotaLeaseStore, type QuotaLeaseStore } from './ai-quota-lease'
import { AI_QUOTA_IDENTITY_SETTING, parseQuotaRegistry, quotaCredential, quotaIdentitySecret, quotaRegistryMalformed, activeQuotaGroups, quotaPoolCooldownKey, quotaRegistryRevision, parseQuotaPoolCooldown, scopedQuotaFailure, stoppedByQuotaPool, type QuotaGroup } from './ai-quota-identity'
import { failureState, readinessForTask, loadVerdicts, readinessKey, readinessKeyScope, readinessWaitError, saveVerdict, verdict, type Readiness } from '@/lib/ai-auto-readiness'
import { evaluateProbeResponse } from './ai-capability-probes'
import { parseRetryAfterMs } from './ai-retry'
import { inventorySettingKey, parseInventory, persistInventory, projectInventory, settleInventory, type InventorySnapshot, type InventorySave } from './ai-inventory'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { request as httpsRequest } from 'node:https'
import { db } from '@/lib/db'
import { dbConnectionErrorCode } from '@/lib/db-connection-errors'
import { AUTO_LAST_SUCCESS_PREFIX, readLastSuccess, autoBatches, autoCostTier, clearObsoleteCostReason, isTrialCostTier, AI_AUTO_MODE_CONFIG_KEY, AI_AUTO_MODE_ENABLED_KEY, AI_AUTO_RANKING_ASR_KEY, AUTO_PURPOSES, autoRankingKey, AutoNoModelError, classifyAutoFailure, classifyAutoNoModel, emptyProviderDownState, filterVoiceModelsFromTextRanking, isAutoModeEnabled, isAutoRankingStale, isProviderDownLike, noModelPendingKey, parseAsrRanking, parseAutoModeConfig, parseAutoRanking, parseAutoRankingPayload, parseNoModelPendingEvent, recordNoModelPendingEvent, recordProviderDownHit, reconcileDiscoveryCatalog, resolveAutoCandidates, stickyOrderUnderAuto, TEXT_AI_RUN_TIMEOUT, type AsrRankingEntry, type AutoCandidate, type AutoBatchHeadroom, type AutoNoModelBootstrapSummary, type ProviderDownState } from '@/lib/ai-auto-mode'
import { enforceAiUserDailyCostCap, estimateAiCostCents, estimatePromptTokens, recordAiUsage } from '@/lib/ai-usage-accounting'
import { decryptSecret, isEncryptedSecret, isSecretKeyName, keyHashForRateLimit, redactSecrets, unsealSettingSecret } from '@/lib/secret-crypto'

export type TextAiProvider =
  | 'GEMINI'
  | 'OPENAI'
  | 'ANTHROPIC'
  | 'ZAI'
  | 'GROQ'
  | 'OPENROUTER'
  | 'DEEPINFRA'
  | 'TOGETHER'
  | 'UNOROUTER'
  | 'RELAYROUTER'
  | 'TOPTOOLS'
  | 'OPENAI_COMPAT'
  | 'ALBORIHI'
  | 'MISTRAL'
  | 'CLOUDFLARE'
  | 'APINEX'
  | 'OXION'
  | `CUSTOM_${string}`
  | 'AUTO'

// Additional OpenAI-compatible providers live in the existing Setting table.
// No built-in provider definition, key or routing policy is rewritten.
export const CUSTOM_AI_PROVIDERS_SETTING = 'AI_CUSTOM_PROVIDERS'
export interface CustomTextAiProvider {
  id: `CUSTOM_${string}`
  name: string
  baseUrl: string
  enabled: boolean
  selectedModel: string
  // Explicit admin consent: when true, this provider's priced models may be
  // listed and routed (billed to the admin's own subscription with the
  // provider), instead of the default free-only catalog.
  allowPaid: boolean
}
export function isCustomTextAiProviderId(value: unknown): value is `CUSTOM_${string}` {
  return /^CUSTOM_[A-Z0-9_]{4,32}$/.test(String(value || ''))
}
export function customTextAiKeySetting(id: string): string {
  if (!isCustomTextAiProviderId(id)) throw new Error('INVALID_CUSTOM_PROVIDER_ID')
  return `AI_CUSTOM_KEY_${id}`
}
export function normalizeCustomTextAiUrl(value: string): string {
  const raw = String(value || '').trim().replace(/\/+$/, '').replace(/\/(?:models|chat\/completions)$/i, '')
  let url: URL
  try { url = new URL(raw) } catch { throw new Error('CUSTOM_PROVIDER_URL_INVALID') }
  const host = url.hostname.toLowerCase()
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
    || (url.port && url.port !== '443') || !host.includes('.') || isIP(host)
    || /(^|\.)(localhost|local|internal|test|invalid|example)$/.test(host)
    || !/^[a-z0-9.-]+$/.test(host) || host.includes('..')
    || url.pathname.includes('..') || url.pathname.includes('//')) throw new Error('CUSTOM_PROVIDER_URL_UNSAFE')
  return url.toString().replace(/\/+$/, '')
}
// Use the SAME public-address policy both for saving an endpoint and for
// the socket lookup that immediately connects to it. Only public addresses
// are allowed; IPv4-mapped/translated IPv6 and address-embedding tunnels are
// rejected instead of bypassing the private-IPv4 checks.
function publicCustomTextAiAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) {
    const [a, b, c] = address.split('.').map(Number)
    return !(a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99)))
      || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
      || (a === 203 && b === 0 && c === 113))
  }
  if (family === 6) {
    const normalized = address.toLowerCase()
    if (!/^[23]/.test(normalized) || normalized.startsWith('2002:')) return false
    if (normalized.startsWith('2001:')) {
      const block = parseInt(normalized.split(':')[1] || '0', 16)
      if (block === 0 || block === 0x10 || block === 0x20 || block === 0xdb8) return false
    }
    return true
  }
  return false
}

export function __testCustomProviderPublicDnsForTests(records: Array<{ address: string }>): boolean {
  return records.length > 0 && records.every(({ address }) => publicCustomTextAiAddress(address))
}

// DNS checked when registering the endpoint and again at socket connection.
// Never pass a user-configured URL to ordinary fetch after only a preflight.
export async function assertPublicCustomTextAiUrl(value: string): Promise<string> {
  const url = normalizeCustomTextAiUrl(value)
  const records = await lookup(new URL(url).hostname, { all: true })
  if (!__testCustomProviderPublicDnsForTests(records)) throw new Error('CUSTOM_PROVIDER_ADDRESS_UNSAFE')
  return url
}
export function parseCustomTextAiProviders(value: unknown): CustomTextAiProvider[] {
  let rows: unknown
  try { rows = typeof value === 'string' ? JSON.parse(value || '[]') : value } catch { return [] }
  if (!Array.isArray(rows)) return []
  const seen = new Set<string>()
  return rows.slice(0, 32).flatMap((row): CustomTextAiProvider[] => {
    if (!row || typeof row !== 'object') return []
    const item = row as Record<string, unknown>
    const id = String(item.id || '')
    const name = String(item.name || '').trim()
    if (!isCustomTextAiProviderId(id) || seen.has(id) || !name || name.length > 80) return []
    let baseUrl = ''
    try { baseUrl = normalizeCustomTextAiUrl(String(item.baseUrl || '')) } catch { return [] }
    const selectedModel = String(item.selectedModel || '').trim()
    if (selectedModel && !/^[A-Za-z0-9][A-Za-z0-9_.\/:@-]{0,179}$/.test(selectedModel)) return []
    seen.add(id)
    return [{ id, name, baseUrl, enabled: item.enabled === true, selectedModel, allowPaid: item.allowPaid === true }]
  })
}

// Remove only direct references to a deleted custom provider. Existing
// built-in providers and their saved positions, tiers and model choices remain.
export const CUSTOM_AI_PROVIDER_REFERENCE_KEYS = [
  'AI_TEXT_PROVIDER',
  'AI_PROVIDER_FALLBACK_ORDER',
  'AI_PROVIDER_TIERS',
  'AI_ACADEMIC_ALLOWLIST',
  'AI_VERIFIER_PREFERRED',
  'AI_KNOWLEDGE_REPAIR_PROVIDER',
  'AI_KNOWLEDGE_REPAIR_MODEL',
] as const

export function settingsAfterCustomTextAiProviderDeletion(id: string, settings: Record<string, string>): Record<string, string> {
  if (!isCustomTextAiProviderId(id)) throw new Error('INVALID_CUSTOM_PROVIDER_ID')
  const next = { ...settings }
  if (settings.AI_TEXT_PROVIDER?.trim().toUpperCase() === id) next.AI_TEXT_PROVIDER = 'AUTO'
  if (settings.AI_KNOWLEDGE_REPAIR_PROVIDER?.trim().toUpperCase() === id) {
    next.AI_KNOWLEDGE_REPAIR_PROVIDER = 'AUTO'
    next.AI_KNOWLEDGE_REPAIR_MODEL = ''
  }
  for (const key of ['AI_PROVIDER_FALLBACK_ORDER', 'AI_PROVIDER_TIERS', 'AI_ACADEMIC_ALLOWLIST', 'AI_VERIFIER_PREFERRED'] as const) {
    if (!(key in settings)) continue
    next[key] = String(settings[key] || '')
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item && item.split(':', 1)[0].toUpperCase() !== id)
      .join(',')
  }
  return next
}

export type TextAiRouterPolicy = 'primary_first' | 'balanced' | 'quality_first' | 'cost_saver' | 'fallback_only'
export type TextAiRouterPolicySource = 'legacy' | 'admin'
export type TextAiPolicyRankBy = 'provider' | 'family'
export type TextAiTaskLevel = 'GENERAL' | 'ACADEMIC_DRAFT' | 'ACADEMIC_CRITICAL'
export type TextAiProviderTier = 'FREE' | 'PAID'
export type TextAiPaidUsageMode = 'off' | 'last_resort' | 'critical_first'
export type TextAiPurpose = 'CHAT' | 'ANALYSIS' | 'GENERATION' | 'GRADING' | 'VISION' | 'LONG_CONTEXT' | 'REVIEW'
export type TextAiPreferredModel = { provider: Exclude<TextAiProvider, 'AUTO'>; model: string }

export interface TextAiTurn {
  role: 'user' | 'model'
  text: string
}

export interface TextAiAttachment {
  mimeType: string
  base64: string
}

export interface TextAiCallOpts {
  system: string
  history: TextAiTurn[]
  temperature?: number
  maxOutputTokens?: number
  json?: boolean
  // Optional provider schema for a specific JSON task. The caller's validate
  // callback remains mandatory for interpreting the output.
  geminiResponseJsonSchema?: Record<string, unknown>
  // Scoped to book enrichment when APINEX's structured-output compatibility fails.
  apinexPromptOnlyJson?: boolean
  routerPolicy?: TextAiRouterPolicy
  taskLevel?: TextAiTaskLevel
  purpose?: TextAiPurpose
  attachments?: TextAiAttachment[]
  excludeProviders?: TextAiProvider[]
  preferredProviders?: TextAiProvider[]
  preferredModels?: TextAiPreferredModel[]
  // D2.1b: hard per-call restriction for stage profiles — when set, ONLY
  // these provider/model pairs may be attempted (a true allowlist, not a
  // preference). Unset (the default everywhere) = no effect at all.
  restrictToModels?: TextAiPreferredModel[]
  // Internal capability probe only: pin a single provider/model while the
  // public router is in auto mode. Never use for academic/live requests.
  skipAutoSelection?: boolean
  maxProviderModels?: Partial<Record<Exclude<TextAiProvider, 'AUTO'>, number>>
  providerRateLimitCooldown?: { provider: Exclude<TextAiProvider, 'AUTO'>; threshold: number; windowMs: number; cooldownMinutes: number }
  excludeModelFamilies?: string[]
  // Only for academic review generated by ALBORIHI; other providers keep strict cross-provider verification.
  allowAlborihiCrossFamilyVerifier?: boolean
  deadlineMs?: number
  timeoutMs?: number
  // Campus requests only: an empty reply or an oversized-payload
  // rejection is a property of the model + this exact payload, not of
  // the key, so skip straight to the next model instead of retrying
  // the same model on every key and burning the campus deadline.
  // Unset (the rest of the platform) = unchanged key-by-key behavior.
  skipModelOnEmptyOrOversized?: boolean
  // Checkpointed jobs can let the scheduler resume after a database interruption.
  preserveDbSettingsConnectionError?: boolean
  // Checkpointed summary jobs need a typed wait if no request was sent.
  reportPreflightProviderWait?: boolean
  stickyScope?: string
  userId?: string | null
  taskType?: string
  validate?: (text: string, context?: { provider: string; model: string; family?: string }) => void
}

export interface TextAiCompletionResult {
  text: string
  provider: Exclude<TextAiProvider, 'AUTO'>
  model: string
}

export interface TextAiAttemptDiagnostics {
  provider: string
  model: string
  keyIndex: number
  ok: boolean
  ms: number
  status?: number
  error?: string
  requestId?: string
  failureKind?: ReturnType<typeof classifyAutoFailure>['failureKind']
  cooldownScope?: ReturnType<typeof classifyAutoFailure>['cooldownScope']
  errorCode?: string
  at: string
}

export interface TextAiDiagnostics {
  selectedProvider: TextAiProvider
  activeProvider: Exclude<TextAiProvider, 'AUTO'> | null
  policy: TextAiRouterPolicy
  externalConfigured: boolean
  geminiConfigured: boolean
  openaiConfigured: boolean
  anthropicConfigured: boolean
  zaiConfigured: boolean
  groqConfigured: boolean
  openrouterConfigured: boolean
  deepinfraConfigured: boolean
  togetherConfigured: boolean
  unorouterConfigured: boolean
  relayrouterConfigured: boolean
  topToolsConfigured: boolean
  alborihiConfigured: boolean
  mistralConfigured: boolean
  cloudflareConfigured: boolean
  apinexConfigured: boolean
  oxionConfigured: boolean
  openaiCompatConfigured: boolean
  geminiModel: string
  openaiModel: string
  anthropicModel: string
  zaiModel: string
  groqModel: string
  openrouterModel: string
  deepinfraModel: string
  togetherModel: string
  unorouterModel: string
  relayrouterModel: string
  topToolsModel: string
  alborihiModel: string
  mistralModel: string
  cloudflareModel: string
  apinexModel: string
  oxionModel: string
  openaiCompatModel: string
  keyCounts: Record<string, number>
  cooldowns: Array<{ provider: string; key: string; until: string; reason: string }>
  lastResult: { provider: string; model: string; ok: boolean; error?: string; at: string } | null
  recentAttempts: TextAiAttemptDiagnostics[]
  message: string
}

export type TextAiRouterStateType = 'KEY_COOLDOWN' | 'MODEL_COOLDOWN' | 'PROVIDER_COOLDOWN' | 'NO_BALANCE' | 'MODEL_DEAD'

export interface TextAiRouterStateItem {
  type: TextAiRouterStateType
  source: 'db' | 'memory'
  provider: string
  keyIndex: number | null
  model: string | null
  until: string
  reason: string
  status: number | null
}

const OPENAI_TEXT_MODELS = ['gpt-5.1', 'gpt-5', 'gpt-5-mini']
const ANTHROPIC_TEXT_MODELS = ['claude-sonnet-4-5-20250929', 'claude-opus-4-1-20250805', 'claude-sonnet-4-20250514', 'claude-3-7-sonnet-20250219', 'claude-3-5-haiku-20241022']
const ZAI_TEXT_MODELS = ['glm-4.5', 'glm-4.5-air', 'glm-4.5-x', 'glm-4.5-airx']
const GEMINI_TEXT_MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-flash-latest', 'gemini-2.5-flash', 'gemini-2.5-flash-lite']
const GEMINI_MODEL_ALIASES: Record<string, string> = {
  'gemini-3.5-flash': 'gemini-3.5-flash-lite',
  'gemini-3.7-flash': 'gemini-3.8-flash',
  'gemini-2.0-flash': 'gemini-3.8-flash',
  'gemini-2.5-flash-live-preview': 'gemini-2.5-flash-native-audio-preview-12-2025',
}
const GROQ_TEXT_MODELS = ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant']
const OPENROUTER_TEXT_MODELS = ['openrouter/auto', 'meta-llama/llama-3.1-8b-instruct:free']
const DEEPINFRA_TEXT_MODELS = ['meta-llama/Llama-3.3-70B-Instruct', 'meta-llama/Meta-Llama-3.1-8B-Instruct']
const TOGETHER_TEXT_MODELS = ['meta-llama/Llama-3.3-70B-Instruct-Turbo', 'meta-llama/Meta-Llama-3.1-8B-Instruct-Turbo']
const UNOROUTER_TEXT_MODELS = [
  'gpt-5.6-sol:free',
  'gpt-5.4:free',
  'gpt-5.2:free',
  'gpt-oss-120b:free',
  'gpt-oss-120b-turbo:free',
  'gpt-oss-20b:free',
  'gpt-oss-20b-turbo:free',
  'glm-5.3-search:free',
  'glm-5.3-flash-search:free',
  'glm-5.3-flash-think-search:free',
  'glm-5.1-thinking:free',
  'glm-5.1:free',
  'gemini-3.8-flash-free:free',
  'gemini-3.7-flash-free:free',
  'nemotron-3-super-120b-a12b:free',
  'llama-4-maverick-17b-128e-instruct:free',
  'llama-4-scout:free',
  'llama-3.1-8b:free',
  'minimax-m2.5:free',
  'deepseek/deepseek-v3.2:free',
  'deepseek/deepseek-chat:free',
  'gpt-3.5-turbo:free',
  'gpt-4-turbo:free',
  'agnes-2.0-flash:free',
  'agnes-1.5-flash:free',
  'allam-2-7b:free',
  'bielik-11b-v3.0-instruct:free',
  'muse-glimmer-30b:free',
  'ox-alpha:free',
  'ling-3.0-flash-fin:free',
]
const RELAYROUTER_TEXT_MODELS = ['relayrouter/auto', 'claude-opus-4-8', 'gpt-5.5', 'gemini-3.5-flash']
const TOPTOOLS_TEXT_MODELS = ['top-tools-ai']
const ALBORIHI_TEXT_MODELS = ['claude-sonnet-5', 'claude-opus-4-6', 'gpt-5.6-luna']
const ALBORIHI_DEFAULT_BASE_URL = 'https://alborihi-ai.com/api/public/dev/v1'
// Mistral free plan is credit-based, not price-zero: every chat model on the
// account is usable until credits/rate limits hit, so discovery (see
// fetchMistralTextModels) takes all chat-family models instead of filtering
// on a free-price marker like the gateway branch does.
const MISTRAL_TEXT_MODELS = ['mistral-large-latest', 'mistral-medium-latest', 'mistral-small-latest', 'codestral-latest']
const MISTRAL_DEFAULT_BASE_URL = 'https://api.mistral.ai/v1'
// Workers AI publishes no OpenAI-style /models endpoint (only
// /v1/chat/completions and /v1/embeddings), so Cloudflare discovery falls
// back to this curated list of currently-free large models. The list is
// re-checked against the Workers AI catalog at review time, not at runtime.
const CLOUDFLARE_TEXT_MODELS = ['@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/openai/gpt-oss-120b', '@cf/nvidia/nemotron-3-120b-a12b', '@cf/ibm-granite/granite-4.0-h-micro']
// APInex publishes an OpenAI-compatible /models endpoint. Discovery (see
// fetchApinexTextModels) loads the free models automatically and drops the
// 9 subscription-only models that wear the same FREE tag; the curated list
// below is the fallback when discovery fails or returns nothing, and the
// source for validating a saved model choice. Free usage is metered as
// (input + output) * weight (x2-x4 per model), so the advertised 20M daily
// allowance is allowance tokens, not raw tokens. Re-check the list against
// apinex.bond/models?group=free at review time.
const APINEX_TEXT_MODELS = ['free/deepseek-v4.1-flash', 'free/glm-5.3-flash', 'free/gpt-6-luna', 'free/minimax-m3.1-flash', 'free/gemini-3.8-flash', 'free/deepseek-v4-pro-0813', 'free/glm-5.3', 'free/glm-5.3-flashx', 'free/mimo-v2.6-pro', 'free/kimi-k3', 'free/muse-spark-1.3', 'free/jev-1.13']
const APINEX_DEFAULT_BASE_URL = 'https://api.apinex.bond/v1'
// Oxion AI (oxionai.com) is an OpenAI-compatible gateway on a paid Pro plan
// (Haris, 2026-10-30). Its /v1/models catalog requires the account key, so
// discovery (generic OpenAI-compatible branch in liveFreeModels) is the real
// model source at runtime; the static list below is only the fallback when
// discovery fails, seeded with the flagship IDs from Oxion's own published
// catalog names — re-check against the live /models output once the key is
// configured. Gateway reserve: sits at the back of the coded orders.
const OXION_TEXT_MODELS = ['claude-sonnet-5', 'gpt-5.6', 'gemini-3.1-pro', 'deepseek-v4', 'kimi-k3', 'grok-4.6']
const OXION_DEFAULT_BASE_URL = 'https://www.oxionai.com/v1'
const ALBORIHI_MODEL_DISCOVERY_CACHE_MS = 6 * 60 * 60 * 1000
const OPENAI_COMPAT_TEXT_MODELS = ['auto']
const NVIDIA_OPENAI_COMPAT_TEXT_MODELS = [
  'deepseek-ai/deepseek-v3.2',
  'qwen/qwen3-235b-a22b',
  'moonshotai/kimi-k2-instruct-0905',
  'openai/gpt-oss-120b',
  'nvidia/nemotron-3-super-120b-a12b',
  'nvidia/llama-3.3-nemotron-super-49b-v1.5',
  'mistralai/mistral-large-3-675b-instruct-2512',
  'openai/gpt-oss-20b',
]
const NVIDIA_OPENAI_COMPAT_CALLABLE_MODEL_IDS = new Set(NVIDIA_OPENAI_COMPAT_TEXT_MODELS.map((model) => model.toLowerCase()))
const NVIDIA_OPENAI_COMPAT_MODEL_LIMIT = 4
const NVIDIA_OPENAI_COMPAT_DEAD_MODEL_MS = 24 * 60 * 60 * 1000
const NVIDIA_OPENAI_COMPAT_HARD_FAILURE_WINDOW_MS = 60 * 60 * 1000
const MAX_VISION_ATTACHMENT_BYTES = 15 * 1024 * 1024
const VISION_ATTEMPT_TIMEOUT_MS = 75_000
const VISION_OPENAI_COMPAT_PROVIDERS = new Set<TextAiProvider>(['OPENAI', 'OPENROUTER', 'OPENAI_COMPAT', 'ALBORIHI', 'APINEX'])
const VISION_NATIVE_PROVIDERS = new Set<TextAiProvider>(['GEMINI', 'ANTHROPIC', 'ZAI'])

const cooldowns = new Map<string, { until: number; reason: string; status?: number; model?: string }>()
const providerRateLimitHits = new Map<string, number[]>()
// Step 5 — PROVIDER_DOWN tracking: 5xx / network / DNS hits per
// provider (pure counting lives in ai-auto-mode.ts). A provider is
// declared down only after 3 hits in 60s across >= 2 distinct models;
// the provider-level cooldown then blocks all its keys at once.
let providerDownState: ProviderDownState = emptyProviderDownState()
const modelRateLimitHits = new Map<string, Array<{ model: string; at: number }>>()
const nvidiaHardModelFailureHits = new Map<string, number[]>()
let roundRobin = 0
let lastResult: TextAiDiagnostics['lastResult'] = null
let recentAttempts: TextAiAttemptDiagnostics[] = []
type ModelCapability = {
  contextLength?: number; vision?: boolean; modalities?: string[]; supportedParameters?: string[]; family?: string;
  // Step 4 — capability classification beyond vision/modalities. Every flag
  // below comes ONLY from provider /models metadata (see
  // capabilityFromModelRow) or from a real background probe / run-result
  // feedback (ai-capability-probes.ts, ai-auto-mode.ts). Name-based
  // inference is a last resort and is labelled `inferred: true` — it is
  // never presented as provider fact. `costTier` is 'unknown' unless the
  // row declares pricing: there is no balance API anywhere, so remaining
  // balance is never assumed (recorded as 'unknown').
  pdf?: boolean; ocr?: boolean; academic?: boolean; extraction?: boolean;
  enrichment?: boolean; audit?: boolean; tools?: boolean; voice?: boolean;
  maxOutputTokens?: number; costTier?: 'free' | 'paid' | 'unknown';
  costEvidence?: 'zero_price' | 'free_flag' | 'unverified';
  healthFreeEvidence?: 'zero_price' | 'free_flag';
  inferred?: boolean;
}
export type { ModelCapability }
type FreeModelsCacheEntry = {
  at: number; models: string[]; capabilities?: Record<string, ModelCapability>; paidModels?: string[]; discoveryOk?: boolean; sourceCount?: number;
  // Step 3 — discovery freshness + retirement state, persisted in the SAME
  // AI_MODELS_AVAILABLE:<cacheKey> payload (no second cache).
  // discoveredAt: first time this provider's catalog was seen.
  // lastError: set only when the last refresh FAILED (transient rule).
  // retired/renamed/missedCounts: reconciliation state from
  // reconcileDiscoveryCatalog (ai-auto-mode.ts). A failed refresh never
  // touches these — retirement needs 2 consecutive SUCCESSFUL refreshes.
  discoveredAt?: number; lastError?: string; retired?: string[]; renamed?: Record<string, string>; missedCounts?: Record<string, number>;
}
const freeModelsCache = new Map<string, FreeModelsCacheEntry>()
// A per-call observation, not the shared or persistent discovery cache.
// It is emitted only by a successful network fetch using the supplied key.
type HealthCatalogCapture = (entry: FreeModelsCacheEntry) => void
type InventoryObserver = (payload: unknown, redirected?: boolean) => void

type TextAiSettingStore = {
  read(keys: string[]): Promise<Record<string, string>>
  write(key: string, value: string): Promise<void>
  compareAndSet?(key: string, expected: string, value: string): Promise<boolean>
  delete?(key: string): Promise<void>
  increment?(key: string, amount: number): Promise<number>
  scan?(prefix: string): Promise<Record<string, string>>
}

let injectedStore: TextAiSettingStore | null = null
let injectedQuotaStore: QuotaLeaseStore | null = null
export function __setTextAiQuotaLeaseStoreForTests(store:QuotaLeaseStore|null) { injectedQuotaStore=store }
let persistentCooldownCache: { at: number; values: Record<string, string> } | null = null
let routerRequestSeq = 0
type StickyModel = { provider: ConcreteProvider; model: string; key: string; at: number }
const stickyModels = new Map<string, StickyModel>()

// OpenRouter's non-streaming response usage.cost is an actual, billed
// credit amount. Never infer a charge from output, token counts, or estimates.
// Scope the sticky positive observation to the *exact* request route/key.
const reportedPaidMemory = new Set<string>()
function reportedPaidKey(provider: string, baseUrl: string, key: string, model: string): string | undefined {
  if (baseUrl !== 'https://openrouter.ai/api/v1' || !key ||
      (provider !== 'OPENROUTER' && !isCustomTextAiProviderId(provider))) return undefined
  return 'AI_REPORTED_PAID:' + createHash('sha256').update(JSON.stringify([provider, baseUrl, key, model])).digest('hex')
}
function isReportedPaidRecord(raw: string | undefined): boolean {
  try {
    const row = JSON.parse(raw || '')
    return row?.source === 'openrouter_usage_cost' && typeof row.costCredits === 'number' &&
      Number.isFinite(row.costCredits) && row.costCredits > 0
  } catch { return false }
}
class ReportedPaidRegistryUnavailable extends Error { constructor() { super('REPORTED_PAID_REGISTRY_UNAVAILABLE') } }
async function readReportedPaidKeys(identities: string[], preserveDbError = false, strict = false): Promise<Set<string>> {
  const unique = [...new Set(identities)]
  const result = new Set(unique.filter(id => reportedPaidMemory.has(id)))
  const unread = unique.filter(id => !result.has(id))
  if (!unread.length) return result
  try {
    const rows = await settingStore().read(unread)
    for (const id of unread) if (isReportedPaidRecord(rows[id])) result.add(id)
  } catch (error) { rethrowDbConnectionIfPreserved(error, preserveDbError); if (strict) throw new ReportedPaidRegistryUnavailable() }
  return result
}
async function observeReportedPaid(provider: string, baseUrl: string, key: string, model: string, data: any, response: Response) {
  const id = reportedPaidKey(provider, baseUrl, key, model)
  const cost = data?.usage?.cost
  if (!id || !response.ok || response.redirected || typeof cost !== 'number' || !Number.isFinite(cost) || cost <= 0) return
  // Even an empty/invalid response may have already been billed. Mark it
  // before any validation or repair can dispatch the same billed route.
  reportedPaidMemory.add(id)
  try { await settingStore().write(id, JSON.stringify({ source: 'openrouter_usage_cost', costCredits: cost, observedAt: Date.now() })) }
  catch { console.warn('[text-ai-router] provider-reported charge could not be persisted', {provider,model}); /* response already billed; do not replay */ }
}

function hasDatabaseUrl(): boolean {
  return !!String(process.env.DATABASE_URL || '').trim()
}

function defaultSettingStore(): TextAiSettingStore {
  return {
    async read(keys) {
      if (!hasDatabaseUrl()) return Object.fromEntries(keys.map((k) => [k, '']))
      const rows = await db.setting.findMany({ where: { key: { in: keys } } })
      const out: Record<string, string> = Object.fromEntries(keys.map((k) => [k, '']))
      for (const row of rows) out[row.key] = String(row.value || '')
      return out
    },
    async write(key, value) {
      if (!hasDatabaseUrl()) return
      await db.setting.upsert({ where: { key }, update: { value }, create: { key, value } })
    },
    async compareAndSet(key, expected, value) {
      if (!hasDatabaseUrl()) return false
      if (expected) return (await db.setting.updateMany({ where: { key, value: expected }, data: { value } })).count === 1
      return (await db.$executeRaw`
        INSERT INTO "Setting" ("key", "value", "updatedAt")
        VALUES (${key}, ${value}, NOW())
        ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = NOW()
        WHERE "Setting"."value" = ${expected}
      `) === 1
    },
    async delete(key) {
      if (!hasDatabaseUrl()) return
      await db.setting.delete({ where: { key } }).catch(() => {})
    },
    async increment(key, amount) {
      if (!hasDatabaseUrl()) throw new Error('AI_SETTING_STORE_UNAVAILABLE')
      await db.$executeRaw`
        INSERT INTO "Setting" ("key", "value", "updatedAt")
        VALUES (${key}, ${String(amount)}, NOW())
        ON CONFLICT ("key") DO UPDATE
        SET "value" = ((COALESCE(NULLIF("Setting"."value", ''), '0'))::numeric + ${amount})::text,
            "updatedAt" = NOW()
      `
      const row = await db.setting.findUnique({ where: { key } })
      return Number(row?.value || 0) || 0
    },
    async scan(prefix) {
      if (!hasDatabaseUrl()) return {}
      const rows = await db.setting.findMany({ where: { key: { startsWith: prefix } }, take: 300 })
      return Object.fromEntries(rows.map((row) => [row.key, String(row.value || '')]))
    },
  }
}

function settingStore(): TextAiSettingStore {
  return injectedStore || defaultSettingStore()
}

export function __setTextAiSettingStoreForTests(store: TextAiSettingStore | null) {
  injectedStore = store
  persistentCooldownCache = null
  cachedRouterCooldownMinutes = normalizeRouterCooldownMinutesValue(env('AI_ROUTER_COOLDOWN_MINUTES')) || 15
}

export function __resetTextAiStateForTests() {
  cooldowns.clear()
  providerDownState = emptyProviderDownState()
  modelRateLimitHits.clear()
  nvidiaHardModelFailureHits.clear()
  roundRobin = 0
  lastResult = null
  recentAttempts = []
  freeModelsCache.clear()
  persistentCooldownCache = null
  cachedRouterCooldownMinutes = normalizeRouterCooldownMinutesValue(env('AI_ROUTER_COOLDOWN_MINUTES')) || 15
  routerRequestSeq = 0
  stickyModels.clear()
  reportedPaidMemory.clear()
}

function env(name: string): string {
  try {
    return process.env[name]?.trim() || ''
  } catch {
    return ''
  }
}

function normalizeRouterCooldownMinutesValue(value: unknown): number | null {
  const n = Number(value)
  if (!Number.isFinite(n)) return null
  const minutes = Math.floor(n)
  return minutes >= 1 && minutes <= 120 ? minutes : null
}

let cachedRouterCooldownMinutes = normalizeRouterCooldownMinutesValue(env('AI_ROUTER_COOLDOWN_MINUTES')) || 15

function routerCooldownMinutesFallback(): number {
  return normalizeRouterCooldownMinutesValue(cachedRouterCooldownMinutes) || normalizeRouterCooldownMinutesValue(env('AI_ROUTER_COOLDOWN_MINUTES')) || 15
}

export function __testResolveRouterCooldownMinutesForTests(settingValue: unknown, envValue: unknown): number {
  const saved = String(settingValue ?? '').trim()
  if (saved) return normalizeRouterCooldownMinutesValue(saved) || 15
  return normalizeRouterCooldownMinutesValue(envValue) || 15
}

function clean(value: unknown): string {
  return String(value || '')
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[?&#].*$/, '')
    .trim()
}

function normalizeProvider(value: unknown): TextAiProvider {
  const v = clean(value).toUpperCase()
  const allowed: TextAiProvider[] = ['GEMINI', 'OPENAI', 'ANTHROPIC', 'ZAI', 'GROQ', 'OPENROUTER', 'DEEPINFRA', 'TOGETHER', 'UNOROUTER', 'RELAYROUTER', 'TOPTOOLS', 'OPENAI_COMPAT', 'ALBORIHI', 'MISTRAL', 'CLOUDFLARE', 'APINEX', 'OXION', 'AUTO']
  return isCustomTextAiProviderId(v) ? v : allowed.includes(v as TextAiProvider) ? (v as TextAiProvider) : 'GEMINI'
}

function normalizePolicy(value: unknown): TextAiRouterPolicy {
  const v = clean(value).toLowerCase()
  if (v === 'balanced' || v === 'quality_first' || v === 'cost_saver' || v === 'fallback_only') return v
  return 'primary_first'
}

function normalizePolicySource(value: unknown): TextAiRouterPolicySource {
  return clean(value).toLowerCase() === 'admin' ? 'admin' : 'legacy'
}

function normalizePolicyRankBy(value: unknown): TextAiPolicyRankBy {
  return clean(value).toLowerCase() === 'family' ? 'family' : 'provider'
}

function booleanSetting(value: unknown): boolean {
  return ['1', 'true', 'yes', 'on'].includes(String(value || '').trim().toLowerCase())
}

function normalizeGeminiModelAlias(value: unknown): string {
  const v = clean(value).replace(/^models\//, '').toLowerCase()
  return GEMINI_MODEL_ALIASES[v] || v
}

function normalizeModel(value: unknown, defaults: string[]): string {
  const v = clean(value)
  if (!v || v === 'auto') return defaults[0]
  if (defaults.includes(v)) return v
  return /^[a-z0-9][a-z0-9_./:-]{1,160}$/i.test(v) ? v : defaults[0]
}

function normalizeGeminiTextModel(value: unknown): string {
  return normalizeModel(normalizeGeminiModelAlias(value), GEMINI_TEXT_MODELS)
}

const DEFAULT_ACADEMIC_ALLOWLIST = 'GEMINI:gemini-3.8-flash,GEMINI:gemini-3.5-flash-lite'
const DEFAULT_FAMILY_QUALITY_ORDER = 'claude,gpt,gemini,deepseek,qwen,kimi,glm,grok,gpt-oss,llama,other'
const DEFAULT_FAMILY_COST_ORDER = 'gpt-oss,llama,qwen,glm,deepseek,gemini,kimi,grok,gpt,claude,other'
const KNOWN_MODEL_FAMILIES = new Set(['claude', 'gpt', 'gemini', 'deepseek', 'qwen', 'kimi', 'glm', 'grok', 'gpt-oss', 'llama', 'other'])

export function parseProviderModelList(value: unknown, fallback = ''): TextAiPreferredModel[] {
  const out: TextAiPreferredModel[] = []
  for (const raw of String(value || fallback).split(',')) {
    const item = raw.trim()
    const separator = item.indexOf(':')
    if (separator <= 0) {
      if (item) console.warn('[text-ai-router] ignoring invalid academic allowlist item', { item, reason: 'MISSING_PROVIDER_SEPARATOR' })
      continue
    }
    const providerText = clean(item.slice(0, separator)).toUpperCase()
    const provider = normalizeProvider(providerText)
    const model = provider === 'GEMINI' ? normalizeGeminiModelAlias(item.slice(separator + 1)) : clean(item.slice(separator + 1))
    if (!providerText || provider === 'AUTO' || provider !== providerText || !model) {
      console.warn('[text-ai-router] ignoring invalid academic allowlist item', { item, reason: 'INVALID_PROVIDER_OR_MODEL' })
      continue
    }
    if (!validModelName(model) || /(^|[\/:.-])auto($|[\/:.-])/i.test(model)) {
      console.warn('[text-ai-router] ignoring invalid academic allowlist item', { item, reason: 'INVALID_MODEL_NAME' })
      continue
    }
    out.push({ provider: provider as ConcreteProvider, model })
  }
  return out
}

export function parseAcademicAllowlist(value: unknown): Array<{ provider: ConcreteProvider; model: string }> {
  return parseProviderModelList(value, DEFAULT_ACADEMIC_ALLOWLIST)
}

export function parseProviderTiers(value: unknown): Partial<Record<ConcreteProvider, TextAiProviderTier>> {
  const out: Partial<Record<ConcreteProvider, TextAiProviderTier>> = {}
  for (const raw of String(value || '').split(',')) {
    const item = raw.trim()
    if (!item) continue
    const [providerText, tierText, extra] = item.split(':')
    const provider = normalizeProvider(providerText)
    const tier = clean(tierText).toUpperCase()
    if (extra !== undefined || provider === 'AUTO' || provider !== clean(providerText).toUpperCase() || (tier !== 'PAID' && tier !== 'FREE')) continue
    out[provider as ConcreteProvider] = tier as TextAiProviderTier
  }
  return out
}

function parseFamilyOrder(value: unknown, fallback: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of String(value || fallback).split(',')) {
    const family = clean(raw).toLowerCase()
    if (!family || seen.has(family)) continue
    if (!KNOWN_MODEL_FAMILIES.has(family)) continue
    seen.add(family)
    out.push(family)
  }
  return out.length ? out : fallback.split(',')
}

// Haris's manual fallback order (Admin System setting AI_PROVIDER_FALLBACK_ORDER,
// «ترتيب المزودات الاحتياطية», 2026-10-30): a comma list of provider ids in the
// exact order the router must walk when a provider fails. Empty = no manual
// order saved, and routing keeps the coded policy orders bit-for-bit. Unknown
// or duplicate ids are dropped; providers missing from the saved list are
// appended by manualChain() in the coded primary order, so a newly added
// provider joins the end of the chain until the admin reorders it.
function parseProviderOrder(value: unknown): ConcreteProvider[] {
  const seen = new Set<string>()
  const out: ConcreteProvider[] = []
  for (const raw of String(value || '').split(',')) {
    const provider = clean(raw).toUpperCase()
    if (!provider || provider === 'AUTO' || seen.has(provider)) continue
    const normalized = normalizeProvider(provider)
    if (normalized === 'AUTO' || normalized !== provider) continue
    seen.add(provider)
    out.push(normalized as ConcreteProvider)
  }
  return out
}

export function __testParseProviderOrderForTests(value: unknown): string[] {
  return parseProviderOrder(value)
}

function sanitizeProviderTiersValue(value: unknown): string | null {
  const items = String(value || '').split(',').map((item) => item.trim()).filter(Boolean)
  for (const item of items) {
    const [providerText, tierText, extra] = item.split(':')
    const provider = normalizeProvider(providerText)
    const tier = clean(tierText).toUpperCase()
    if (extra !== undefined || provider === 'AUTO' || provider !== clean(providerText).toUpperCase() || (tier !== 'PAID' && tier !== 'FREE')) return null
  }
  return items.map((item) => {
    const [providerText, tierText] = item.split(':')
    return `${clean(providerText).toUpperCase()}:${clean(tierText).toUpperCase()}`
  }).join(',')
}

export function __testSanitizeProviderTiersForTests(value: unknown): string | null {
  return sanitizeProviderTiersValue(value)
}

function sanitizeProviderKey(raw: string): string {
  return String(raw || '')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u00A0]/g, '')
    .replace(/[^\x21-\x7E]/g, '')
    .trim()
}

function parseKeys(...values: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    for (const raw of String(value || '').split(/[\n,]+/)) {
      const key = sanitizeProviderKey(raw)
      if (!key || seen.has(key)) continue
      seen.add(key)
      out.push(key)
    }
  }
  return out
}

export function __testParseTextAiKeysForTests(...values: string[]): string[] {
  return parseKeys(...values)
}

function keyHash(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 10)
}

function providerCooldownId(provider: string): string {
  return `${provider}:provider`
}

function cooldownId(provider: string, key: string): string {
  return `${provider}:${keyHash(key)}`
}

function modelCooldownId(provider: string, key: string, model: string): string {
  return `${cooldownId(provider, key)}:${model}`
}

function persistentCooldownKey(provider: string, keyIndex: number, model?: string): string {
  return `AI_COOLDOWN:${provider}:${keyIndex}${model ? `:${model}` : ''}`
}

function modelDeadKey(provider: string, model: string): string {
  return `AI_MODEL_DEAD:${provider}:${model}`
}

function noBalanceKey(provider: string, keyIndex: number): string {
  return `AI_NO_BALANCE:${provider}:${keyIndex}`
}

function routerStatePayload(daysOrMs: number, reason: string, status?: number, keyValue?: string): string {
  const ms = daysOrMs > 1000 ? daysOrMs : daysOrMs * 24 * 60 * 60 * 1000
  return JSON.stringify({ until: new Date(Date.now() + ms).toISOString(), reason: reason.slice(0, 180), status: status || null, ...(keyValue ? { keyFp: keyHash(keyValue) } : {}) })
}

type PersistedCooldown = { until: number; reason: string; status?: number; keyFp?: string }

function parseCooldown(value: unknown): PersistedCooldown | null {
  try {
    const parsed = JSON.parse(String(value || '{}'))
    const until = Date.parse(String(parsed.until || '')) || Number(parsed.until || 0)
    if (!Number.isFinite(until) || until <= Date.now()) return null
    const keyFp = typeof parsed.keyFp === 'string' && /^[0-9a-f]{10}$/.test(parsed.keyFp) ? parsed.keyFp : undefined
    return { until, reason: String(parsed.reason || 'cooldown').slice(0, 180), status: Number(parsed.status || 0) || undefined, ...(keyFp ? { keyFp } : {}) }
  } catch {
    return null
  }
}

// Storage keys stay index-based (admin router-state listing/clearing parses
// them), but a fingerprinted payload only blocks the key that earned it:
// replacing a key in the same slot must not inherit the old key's cooldown.
// Legacy payloads without a fingerprint keep blocking until they expire —
// we cannot prove which key they belonged to. The fingerprint is a short
// SHA-256 slice, never the key itself, and is not exposed in snapshots.
function cooldownForKey(value: unknown, keyValue?: string): PersistedCooldown | null {
  const parsed = parseCooldown(value)
  if (parsed?.keyFp && keyValue && parsed.keyFp !== keyHash(keyValue)) return null
  return parsed
}

async function loadPersistentCooldowns(preserveDbError = false): Promise<Record<string, string>> {
  if (persistentCooldownCache && Date.now() - persistentCooldownCache.at < 30_000) return persistentCooldownCache.values
  try {
    const store = settingStore()
    const values = {
      ...(await store.scan?.('AI_COOLDOWN:') || {}),
      ...(await store.scan?.('AI_MODEL_DEAD:') || {}),
      ...(await store.scan?.('AI_NO_BALANCE:') || {}),
    }
    persistentCooldownCache = { at: Date.now(), values }
    for (const [key, value] of Object.entries(values)) {
      if (!parseCooldown(value)) settingStore().delete?.(key).catch(() => {})
    }
    return values
  } catch (error) {
    rethrowDbConnectionIfPreserved(error, preserveDbError)
    return {}
  }
}

function persistentModelCooldown(values: Record<string, string>, provider: string, keyIndex: number, model: string, keyValue?: string): PersistedCooldown | null {
  return cooldownForKey(values[persistentCooldownKey(provider, keyIndex, model)], keyValue)
}

function persistentKeyCooldown(values: Record<string, string>, provider: string, keyIndex: number, keyValue?: string): PersistedCooldown | null {
  return cooldownForKey(values[persistentCooldownKey(provider, keyIndex)], keyValue)
}

function persistentCooldown(values: Record<string, string>, provider: string, keyIndex: number, model: string, keyValue?: string): PersistedCooldown | null {
  return persistentModelCooldown(values, provider, keyIndex, model, keyValue) || persistentKeyCooldown(values, provider, keyIndex, keyValue)
}

function isPersistentCooling(values: Record<string, string>, provider: string, keyIndex: number, model: string, keyValue?: string): boolean {
  return !!persistentCooldown(values, provider, keyIndex, model, keyValue)
}

function isPersistentModelDead(values: Record<string, string>, provider: string, model: string): boolean {
  return !!parseCooldown(values[modelDeadKey(provider, model)])
}

function isPersistentNoBalance(values: Record<string, string>, provider: string, keyIndex: number, keyValue?: string): boolean {
  return !!cooldownForKey(values[noBalanceKey(provider, keyIndex)], keyValue)
}

async function markPersistentModelDead(provider: string, model: string, reason: string, status?: number, ttlDaysOrMs = 7): Promise<void> {
  try {
    await settingStore().write(modelDeadKey(provider, model), routerStatePayload(ttlDaysOrMs, reason, status))
    persistentCooldownCache = null
  } catch {
    // Persistent dead-model state is best-effort.
  }
}

async function markPersistentNoBalance(provider: string, keyIndex: number, reason: string, status?: number, keyValue?: string): Promise<void> {
  try {
    await settingStore().write(noBalanceKey(provider, keyIndex), routerStatePayload(24 * 60 * 60 * 1000, reason, status, keyValue))
    persistentCooldownCache = null
  } catch {
    // Persistent no-balance state is best-effort.
  }
}

async function markPersistentCooldown(provider: string, keyIndex: number, model: string | undefined, reason: string, status?: number, minutes?: number, keyValue?: string): Promise<void> {
  const fallback = routerCooldownMinutesFallback()
  const ttl = Math.max(1, Math.floor(minutes || fallback))
  const until = Date.now() + ttl * 60 * 1000
  const payload = JSON.stringify({ until: new Date(until).toISOString(), reason: reason.slice(0, 180), status: status || null, ...(keyValue ? { keyFp: keyHash(keyValue) } : {}) })
  try {
    await settingStore().write(persistentCooldownKey(provider, keyIndex, model), payload)
    persistentCooldownCache = null
  } catch {
    // Persistent cooldown storage is best-effort; keep in-memory routing behavior if DB/storage fails.
  }
}

function activeProviderCooldown(provider: string): { until: number; reason: string; status?: number; model?: string } | null {
  const id = providerCooldownId(provider)
  const item = cooldowns.get(id)
  if (!item) return null
  if (item.until <= Date.now()) {
    cooldowns.delete(id)
    return null
  }
  return item
}

function activeMemoryCooldown(provider: string, key: string): { until: number; reason: string; status?: number; model?: string } | null {
  const providerItem = activeProviderCooldown(provider)
  if (providerItem) return providerItem
  const id = cooldownId(provider, key)
  const item = cooldowns.get(id)
  if (!item) return null
  if (item.until <= Date.now()) {
    cooldowns.delete(id)
    return null
  }
  return item
}

function activeMemoryModelCooldown(provider: string, key: string, model: string): { until: number; reason: string; status?: number; model?: string } | null {
  const id = modelCooldownId(provider, key, model)
  const item = cooldowns.get(id)
  if (!item) return null
  if (item.until <= Date.now()) {
    cooldowns.delete(id)
    return null
  }
  return item
}

function isCooling(provider: string, key: string): boolean {
  return !!activeMemoryCooldown(provider, key)
}

function markCooldown(provider: string, key: string, reason: string, minutes?: number, status?: number) {
  const fallback = routerCooldownMinutesFallback()
  const ttl = Math.max(1, Math.floor(minutes || fallback))
  cooldowns.set(cooldownId(provider, key), { until: Date.now() + ttl * 60 * 1000, reason: reason.slice(0, 180), status })
}

function markProviderCooldown(provider: string, reason: string, minutes?: number, status?: number) {
  const fallback = routerCooldownMinutesFallback()
  const ttl = Math.max(1, Math.floor(minutes || fallback))
  cooldowns.set(providerCooldownId(provider), { until: Date.now() + ttl * 60 * 1000, reason: reason.slice(0, 180), status })
}

function recordProviderRateLimitAndMaybeCooldown(provider: ConcreteProvider, opts: TextAiCallOpts, reason: string, status?: number) {
  const rule = opts.providerRateLimitCooldown
  if (!rule || rule.provider !== provider) return
  const now = Date.now()
  const windowMs = Math.max(1000, Number(rule.windowMs || 60_000))
  const threshold = Math.max(1, Math.floor(Number(rule.threshold || 3)))
  const hits = (providerRateLimitHits.get(provider) || []).filter((at) => now - at <= windowMs)
  hits.push(now)
  providerRateLimitHits.set(provider, hits)
  if (__testProviderRateLimitCooldownForTests(hits, now, threshold, windowMs)) markProviderCooldown(provider, reason, rule.cooldownMinutes, status)
}

function markModelCooldown(provider: string, key: string, model: string, reason: string, minutes?: number, status?: number) {
  const ttl = Math.max(1, Math.floor(minutes || 2))
  cooldowns.set(modelCooldownId(provider, key, model), { until: Date.now() + ttl * 60 * 1000, reason: reason.slice(0, 180), status, model })
}

function aiProviderTimeoutMs(taskLevel: TextAiTaskLevel = 'GENERAL'): number {
  const defaults: Record<TextAiTaskLevel, number> = { GENERAL: 20_000, ACADEMIC_DRAFT: 40_000, ACADEMIC_CRITICAL: 55_000 }
  const configured = Number(env('AI_PROVIDER_TIMEOUT_MS'))
  const base = Number.isFinite(configured) && configured >= 3000 ? Math.floor(configured) : defaults[taskLevel]
  return Math.min(base, defaults[taskLevel])
}

function providerAttemptTimeoutMs(opts: TextAiCallOpts): number {
  if (Number.isFinite(opts.timeoutMs || NaN) && Number(opts.timeoutMs) > 0) return Math.floor(Number(opts.timeoutMs))
  return opts.purpose === 'VISION' || hasVisionAttachments(opts) ? VISION_ATTEMPT_TIMEOUT_MS : aiProviderTimeoutMs(opts.taskLevel || 'GENERAL')
}

function providerRequestTimeoutMs(provider: string, opts: TextAiCallOpts): number {
  const base = providerAttemptTimeoutMs(opts)
  if (provider !== 'ALBORIHI') return base
  const configured = Number(env('ALBORIHI_PROVIDER_TIMEOUT_MS'))
  const alborihiTimeout = Number.isFinite(configured) && configured > 0 ? Math.floor(configured) : 120_000
  return Math.max(base, 120_000, alborihiTimeout)
}

function aiDiscoveryTimeoutMs(): number {
  const configured = Number(env('AI_DISCOVERY_TIMEOUT_MS'))
  if (Number.isFinite(configured) && configured >= 1500) return Math.min(Math.floor(configured), 15000)
  return 5000
}

// Only a local, pre-transport deadline proves this attempt was never sent.
// Provider timeouts (including remote 504s) can still incur a charge.
class UnsentDeadline extends Error {
  readonly code = TEXT_AI_RUN_TIMEOUT
  readonly status = 504
}

function deadlineExceeded(): Error {
  // Step 5 — a run timeout is its own code, TEXT_AI_RUN_TIMEOUT,
  // distinct from TEXT_AI_ROUTER_FAILED: background jobs treat it as
  // pausable/resumable (retryAt preserved, progress kept), never as
  // "all models exhausted". The message stays AI_DEADLINE_EXCEEDED so
  // existing message-based checks keep working; question-verifier.ts
  // accepts both codes.
  return Object.assign(new Error('AI_DEADLINE_EXCEEDED'), { code: TEXT_AI_RUN_TIMEOUT, status: 504 })
}

function remainingTimeoutMs(deadlineMs?: number, defaultTimeoutMs = aiProviderTimeoutMs()): number {
  if (!Number.isFinite(deadlineMs || NaN)) return defaultTimeoutMs
  const remaining = Math.floor(Number(deadlineMs) - Date.now())
  if (remaining <= 0) throw new UnsentDeadline('AI_DEADLINE_EXCEEDED')
  return Math.max(1, Math.min(defaultTimeoutMs, remaining))
}

// Only admin-configured gateways use this request path. Node HTTPS resolves
// inside its socket lookup; we validate every returned address there and pass
// the validated address directly to the socket. Ordinary fetch would resolve
// DNS again after a preflight check (DNS rebinding / SSRF).
async function fetchCustomTextAiWithPinnedDns(provider: string, url: string, init: RequestInit, timeoutMs: number, deadlineMs?: number, beforeTransport?:()=>void): Promise<Response> {
  normalizeCustomTextAiUrl(url) // HTTPS, public DNS name, no userinfo or nonstandard port.
  if (init.body != null && typeof init.body !== 'string') throw new Error('CUSTOM_PROVIDER_INVALID_BODY')
  const effectiveTimeoutMs = remainingTimeoutMs(deadlineMs, timeoutMs)
  return new Promise<Response>((resolve, reject) => {
    beforeTransport?.()
    const request = httpsRequest(url, {
      method: init.method || 'GET',
      headers: { 'accept-encoding': 'identity', ...Object.fromEntries(new Headers(init.headers).entries()) },
      agent: false, // New socket and guarded lookup for every custom request.
      servername: new URL(url).hostname, // Preserve hostname TLS verification.
      lookup: (hostname, options, callback) => {
        lookup(hostname, { all: true }).then((addresses) => {
          if (!__testCustomProviderPublicDnsForTests(addresses)) {
            callback(new Error('CUSTOM_PROVIDER_ADDRESS_UNSAFE'), '')
            return
          }
          const pinned = addresses.find((entry) => entry.family === 4) || addresses[0]
          // Node 20+ may use autoSelectFamily and request { all: true }.
          // Returning a single string to that callback causes
          // ERR_INVALID_IP_ADDRESS before a connection is attempted.
          if (typeof options === 'object' && options.all) {
            (callback as (error: Error | null, addresses: Array<{ address: string; family: number }>) => void)(null, [pinned])
          } else {
            callback(null, pinned.address, pinned.family)
          }
        }, (error) => callback(error as Error, ''))
      },
    }, (response) => {
      const status = response.statusCode || 502
      if (status >= 300 && status < 400) {
        response.resume() // Never follow redirects to an unchecked destination.
        request.destroy(new Error('CUSTOM_PROVIDER_REDIRECT_DENIED'))
        return
      }
      const chunks: Buffer[] = []
      let size = 0
      response.on('data', (chunk: Buffer) => {
        const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        size += data.length
        if (size > 8 * 1024 * 1024) {
          request.destroy(new Error('CUSTOM_PROVIDER_RESPONSE_TOO_LARGE'))
          return
        }
        chunks.push(data)
      })
      response.on('error', (error) => { clearTimeout(timeout); reject(error) })
      response.on('aborted', () => { clearTimeout(timeout); reject(new Error('CUSTOM_PROVIDER_RESPONSE_ABORTED')) })
      response.on('end', () => {
        clearTimeout(timeout)
        const headers = new Headers()
        for (const [name, value] of Object.entries(response.headers)) {
          if (Array.isArray(value)) value.forEach((item) => headers.append(name, item))
          else if (typeof value === 'string') headers.set(name, value)
        }
        resolve(new Response(status === 204 || status === 205 ? null : Buffer.concat(chunks).toString('utf8'), { status, headers }))
      })
    })
    const timeout = setTimeout(() => {
      const error: any = new Error(`${provider}_PROVIDER_TIMEOUT_${effectiveTimeoutMs}ms`)
      error.code = 'AI_PROVIDER_TIMEOUT'
      error.status = 504
      request.destroy(error)
    }, effectiveTimeoutMs)
    // The total deadline covers DNS resolution, TLS, headers and full body.
    request.on('error', (error) => { clearTimeout(timeout); reject(error) })
    request.end(init.body as string | undefined)
  })
}

export async function __testFetchWithTimeout(provider: string, url: string, init: RequestInit = {}, timeoutMs = aiProviderTimeoutMs(), deadlineMs?: number, beforeTransport?:()=>void): Promise<Response> {
  if (beforeTransport && isCustomTextAiProviderId(provider)) return fetchCustomTextAiWithPinnedDns(provider,url,init,timeoutMs,deadlineMs,beforeTransport)
  if (isCustomTextAiProviderId(provider)) return fetchCustomTextAiWithPinnedDns(provider, url, init, timeoutMs, deadlineMs)
  const effectiveTimeoutMs = remainingTimeoutMs(deadlineMs, timeoutMs)
  let timer: ReturnType<typeof setTimeout> | null = null
  const fallbackController = new AbortController()
  const signal = typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(effectiveTimeoutMs)
    : fallbackController.signal
  if (signal === fallbackController.signal) timer = setTimeout(() => fallbackController.abort(), effectiveTimeoutMs)
  try {
    if(beforeTransport){beforeTransport();return await fetch(url,{...init,redirect:'error',signal})}
    return await fetch(url, { ...init, signal })
  } catch (e: any) {
    if (e?.name === 'AbortError' || e?.name === 'TimeoutError' || signal.aborted) {
      const err: any = new Error(`${provider}_PROVIDER_TIMEOUT_${effectiveTimeoutMs}ms`)
      err.status = 504
      err.code = 'AI_PROVIDER_TIMEOUT'
      throw err
    }
    throw e
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const fetchWithTimeout = __testFetchWithTimeout

function isTimeoutLike(e: any): boolean {
  const msg = String(e?.message || e || '').toLowerCase()
  const status = Number(e?.status || e?.code || 0)
  return status === 504 || /timeout|timed out|abort|deadline|etimedout|ai_provider_timeout/i.test(msg)
}

function isEmptyOrOversizedLike(e: any): boolean {
  const msg = String(e?.message || e || '').toLowerCase()
  const status = Number(e?.status || e?.code || 0)
  return status === 413
    || /empty_response|empty response|payload too large|request too large|message too long|context[_ ]length|maximum context|too many tokens|input.*too long/.test(msg)
    // Groq's actual oversized rejection: "Please reduce the length of
    // the messages or completion." (also seen as messages/completion).
    || /reduce (?:the )?length of (?:the )?(?:messages(?:\s*\/\s*completion)?|completion)/.test(msg)
}

export const __testEmptyOrOversizedLikeForTests = isEmptyOrOversizedLike

function isDeadModelLike(e: any): boolean {
  const msg = String(e?.message || e || '').toLowerCase()
  const status = Number(e?.status || e?.code || 0)
  return status === 404 && /no longer available|does not exist|not found/i.test(msg)
}

function isModelSubscriptionRestriction(message: string, status: number): boolean {
  return status === 402 && /model.*(only with a subscription|requires? (a )?subscription|not available|not accessible)|subscription.*(model|to use it)|model.*(paid plan|payment required)/i.test(message)
}

function isExplicitKeyBalanceExhaustion(message: string): boolean {
  return /(?:no|insufficient|exhausted|zero)\s+(?:account\s+)?(?:balance|credits?|funds)|(?:balance|credits?)\s+(?:is\s+)?(?:insufficient|exhausted|empty)|no credits remaining|recharge|top.?up|billing.*(?:account|key)/i.test(message)
}

function isNoBalanceLike(e: any): boolean {
  const msg = String(e?.message || e || '').toLowerCase()
  const status = Number(e?.status || e?.code || 0)
  if (isModelSubscriptionRestriction(msg, status)) return false
  return isExplicitKeyBalanceExhaustion(msg)
}

function isHighDemandLike(e: any): boolean {
  const msg = String(e?.message || e || '').toLowerCase()
  const status = Number(e?.status || e?.code || 0)
  return status === 503 || /busy|high demand|overloaded|temporarily unavailable|server busy|try again later|capacity/i.test(msg)
}

function highDemandCooldownScope(model: string, message: unknown, status?: number): 'model' | 'key' {
  if (String(model || '').trim() && Number(status || 0) === 503) return 'model'
  const msg = String(message || '').toLowerCase()
  if (String(model || '').trim() && /(busy|high demand|overloaded|temporarily unavailable|capacity)/i.test(msg)) return 'model'
  return 'key'
}

// Transient per-model failures (timeouts, HTTP 504, model-scoped high
// demand) cool the MODEL only. They never escalate to a key-level ban:
// a timeout or an upstream 5xx is evidence about that model's current
// responsiveness, not about the key or the account, so sibling models
// on the same key stay available. Key-level bans are reserved for
// key/account evidence and live in their own paths (auth failures,
// explicit balance exhaustion, classified quota scope).
async function applyTransientModelFailureCooldown(provider: ConcreteProvider, key: string, keyIndex: number, model: string, message: string, status: number | undefined): Promise<void> {
  markModelCooldown(provider, key, model, message, 2, status)
  await markPersistentCooldown(provider, keyIndex, model, message, status, 2, key)
}

export function __testHighDemandCooldownDecisionForTests(model: string, message: string, status?: number): 'model' | 'key' {
  return highDemandCooldownScope(model, message, status)
}

export async function __testApplyTransientModelFailureCooldownForTests(provider: ConcreteProvider, key: string, keyIndex: number, model: string, checkModel: string, message = 'provider timeout', status?: number) {
  await applyTransientModelFailureCooldown(provider, key, keyIndex, model, message, status)
  return {
    keyCooling: !!activeMemoryCooldown(provider, key),
    modelCooling: !!activeMemoryModelCooldown(provider, key, model),
    checkModelCooling: !!activeMemoryModelCooldown(provider, key, checkModel),
  }
}

function isQuotaLike(e: any): boolean {
  const msg = String(e?.message || e || '').toLowerCase()
  const status = Number(e?.status || e?.code || 0)
  return status === 429 || /quota|rate.?limit|resource exhausted|too many requests|insufficient_quota|insufficient balance|no resource package/i.test(msg)
}

function rateLimitMessageMentionsSpecificModel(model: string, message: unknown): boolean {
  const msg = String(message || '').toLowerCase()
  const safeModel = String(model || '').toLowerCase()
  return !!((safeModel && msg.includes(safeModel)) || /per model|model:\s*[a-z0-9][a-z0-9_.\/:\-]*|for\s+(the\s+)?model\s+[a-z0-9][a-z0-9_.\/:\-]*|on\s+[a-z0-9][a-z0-9_.\/:\-]*[:/.\-][a-z0-9_.\/:\-]*/i.test(msg))
}

function explicitAccountAllowance(message: unknown, status?: number): boolean {
  const text = String(message || '')
  return Number(status || 429) === 429 &&
    !/\bper[-\s]+model\b|\bmodel[-\s]+(?:specific|level|rate[-\s]*limit|quota)\b/i.test(text) &&
    /\b\d+(?:\.\d+)?\s+(?:requests?|calls?|tokens?)\s+(?:per|every)\s+(?:\d+(?:\.\d+)?\s+)?(?:seconds?|minutes?|hours?|days?)\s+(?:for|per)\s+(?:(?:this|the|your)\s+)?account\b/i.test(text)
}

export function classifyRateLimitScope(model: string, message: unknown, status?: number, auto = false, strictAccountScope = false): 'model' | 'key' {
  const msg = String(message || '').toLowerCase()
  const mentionsSpecificModel = rateLimitMessageMentionsSpecificModel(model, msg)
  if (Number(status || 0) === 402 || /free-models-per-day|insufficient_quota|billing|credit|insufficient balance/i.test(msg)) return 'key'
  if (strictAccountScope && explicitAccountAllowance(msg, status)) return 'key'
  // Bounded CHAT only: explicit account-wide quota wording takes priority
  // over an incidental model name, but an expressly per-model cap remains
  // model-scoped. A bare mention of an account is not evidence of scope.
  if (strictAccountScope &&
    !/\bper[-\s]+model\b|\bmodel[-\s]+(?:specific|level|rate limit|quota)\b/i.test(msg) &&
    /\b(?:rate[-\s]*limit|quota)\b[^.!?;]{0,80}\b(?:for|per)\s+(?:(?:this|the|your)\s+)?account\b|\baccount[-\s]+(?:wide|level|rate[-\s]*limit|quota|limit)\b/i.test(msg)) return 'key'
  if (mentionsSpecificModel) return 'model'
  if (/organization|account limit|api[_ -]?key|\bkey\b/i.test(msg) || (auto && /account (?:rate |quota )?limit|account quota/i.test(msg)) || (/per day/i.test(msg) && /account/i.test(msg))) return 'key'
  if (/per minute|every\s+\d+(?:\.\d+)?\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes)|\brpm\b|\btpm\b/i.test(msg)) return 'model'
  return 'model'
}

// Connection-test only (Haris 2026-12-18): an account/key-scope 429 means
// every remaining model/key of the same provider will hit the same cap, so
// the admin test must stop at the first one instead of burning the minute's
// quota model by model. Model-scope errors (402 subscription, 503, 504, or a
// 429 naming a specific model) return null so the test keeps trying the next
// model, exactly as before. Production routing is untouched.
export function accountRateLimitStopMessage(args: { provider: string; model: string; message: unknown; status?: number }): string | null {
  const status = Number(args.status || 0)
  if (status && status !== 429) return null
  const msg = String(args.message || '')
  if (rateLimitMessageMentionsSpecificModel(args.model, msg) && !explicitAccountAllowance(msg, status)) return null
  const accountScope = explicitAccountAllowance(msg, status) || /for this account|per account|account[-\s]?(wide|level)?\s*(rate\s*)?limit|rate limit[^.]*\baccount\b|account quota/i.test(msg)
  if (!accountScope && classifyRateLimitScope(args.model, msg, status || 429) !== 'key') return null
  if (!accountScope && !/rate.?limit|too many requests|quota/i.test(msg)) return null
  const retrySeconds = msg.match(/retry\s+(?:in|after)\s+(\d+(?:\.\d+)?)\s*s/i)
  const retryMinutes = msg.match(/retry\s+(?:in|after)\s+(\d+(?:\.\d+)?)\s*m(?:in)?\b/i)
  const waitSeconds = retrySeconds ? Math.ceil(Number(retrySeconds[1])) : retryMinutes ? Math.ceil(Number(retryMinutes[1]) * 60) : 0
  const maxPerMinute = msg.match(/max(?:imum)?\s+(\d+)\s+requests?\s+per\s+minute/i)
  return `توقف الاختبار عند أول حدّ حساب: مزود ${args.provider} وصل حد الطلبات على مستوى الحساب${maxPerMinute ? ` (${maxPerMinute[1]} طلبات بالدقيقة)` : ''}${waitSeconds > 0 ? ` — انتظر ${waitSeconds} ثانية ثم أعد الاختبار` : ''}. لم تُجرَّب باقي النماذج حتى لا تُحرق حصة الدقيقة.`
}

// HTTP Retry-After is expressed in seconds or an HTTP-date, never in
// milliseconds. Keep it separate from provider-native delay fields whose
// legacy unit handling must remain unchanged.
function headerRetryAfterCooldownMinutes(e: any): number | undefined {
  const raw = String(e?.retryAfterHeader || '').trim()
  if (!raw) return
  // Validate the HTTP grammar here: the shared parser is intentionally
  // permissive for other callers (e.g. Number('1e6') and Date.parse(ISO)).
  // For dates, the canonical round-trip also rejects impossible calendar
  // dates, incorrect weekdays and silently normalized clock values.
  if (!/^\d+$/.test(raw)) {
    if (!/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(raw)) return
    const date = new Date(raw)
    if (!Number.isFinite(date.getTime()) || date.toUTCString() !== raw) return
  }
  const now = Date.now()
  const delayMs = parseRetryAfterMs(raw, now)
  if (delayMs == null || !Number.isFinite(delayMs) || delayMs <= 0) return
  const minutes = Math.max(1, Math.ceil(delayMs / 60_000))
  // Reject unrepresentable dates rather than crashing while persisting a
  // cooldown. The provider's existing fallback still applies.
  if (Number.isFinite(new Date(now + minutes * 60_000).getTime())) return minutes
}

function providerHeaderCooldownMinutes(e: any, includeMs = false): number | undefined {
  const headerMinutes = headerRetryAfterCooldownMinutes(e)
  const rawMs = includeMs ? String(e?.retryAfterMsHeader || '').trim() : ''
  const milliseconds = /^\d+$/.test(rawMs) ? Number(rawMs) : NaN
  const roundedMinutes = Number.isFinite(milliseconds) && milliseconds > 0 ? Math.max(1, Math.ceil(milliseconds / 60_000)) : undefined
  const msHeaderMinutes = roundedMinutes !== undefined && Number.isFinite(new Date(Date.now() + roundedMinutes * 60_000).getTime()) ? roundedMinutes : undefined
  if (headerMinutes !== undefined || msHeaderMinutes !== undefined) return Math.max(headerMinutes || 0, msHeaderMinutes || 0)
}
function rateLimitCooldownMinutes(e: any, message: string, model?: string, includeMs = false): number {
  const headerMinutes = providerHeaderCooldownMinutes(e, includeMs)
  if (headerMinutes !== undefined) return headerMinutes
  const retryDelay = Number(e?.retryDelay || e?.retry_after || e?.retryAfter || 0)
  if (Number.isFinite(retryDelay) && retryDelay > 0) return Math.max(1, Math.ceil(retryDelay / (retryDelay > 1000 ? 60_000 : 60)))
  const msg = String(message || '')
  const seconds = msg.match(/retry\s+in\s+(\d+(?:\.\d+)?)\s*s/i)
  if (seconds) return Math.max(1, Math.ceil(Number(seconds[1]) / 60))
  const minutes = msg.match(/retry\s+in\s+(\d+(?:\.\d+)?)\s*m/i)
  if (minutes) return Math.max(1, Math.ceil(Number(minutes[1])))
  if (model && rateLimitMessageMentionsSpecificModel(model, msg) && /per\s*day|perday|daily/i.test(msg)) return 60
  return 2
}

// Account-wide evidence is stronger than a model cooldown. Honor the
// longest explicit provider delay; absent a reset, wait the full allowance
// interval rather than assuming a short reset for a long-period account cap.
function accountAllowanceCooldownMinutes(e: any, message: string): number {
  const text = String(message || '')
  const secondsPerUnit = (unit: string): number => /^d/i.test(unit) ? 86400 : /^h/i.test(unit) ? 3600 : /^m/i.test(unit) ? 60 : 1
  const explicitBodyWait = [...text.matchAll(/\bretry\s+(?:in|after)\s+(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d)\b/gi)]
    .map(match => Number(match[1]) * secondsPerUnit(match[2]))
    .filter(seconds => Number.isFinite(seconds) && seconds > 0 && Number.isFinite(new Date(Date.now() + seconds * 1000).getTime()))
  const header = providerHeaderCooldownMinutes(e, true)
  const reportedWait = Math.max(0, header || 0, ...explicitBodyWait.map(seconds => Math.ceil(seconds / 60)))
  if (reportedWait > 0) return reportedWait
  const allowance = text.match(/\b\d+(?:\.\d+)?\s+(?:requests?|calls?|tokens?)\s+(?:per|every)\s+(?:(\d+(?:\.\d+)?)\s+)?(seconds?|minutes?|hours?|days?)\s+(?:for|per)\s+(?:(?:this|the|your)\s+)?account\b/i)
  const period = allowance ? Math.ceil(Number(allowance[1] || 1) * secondsPerUnit(allowance[2]) / 60) : 0
  return Math.max(rateLimitCooldownMinutes(e, text, undefined, true), Number.isFinite(period) && Number.isFinite(new Date(Date.now() + period * 60_000).getTime()) ? period : 0)
}

function shouldEscalateModelRateLimit(provider: string, key: string, model: string, message: string): boolean {
  if (rateLimitMessageMentionsSpecificModel(model, message)) return false
  const id = cooldownId(provider, key)
  const now = Date.now()
  const recent = (modelRateLimitHits.get(id) || []).filter((hit) => now - hit.at <= 60_000)
  recent.push({ model, at: now })
  modelRateLimitHits.set(id, recent)
  return new Set(recent.map((hit) => hit.model)).size >= 2
}

export function __testRateLimitCooldownDecision(args: { provider: string; key: string; model: string; message: string; status?: number }) {
  const scope = classifyRateLimitScope(args.model, args.message, args.status)
  return { scope, escalates: scope === 'model' ? shouldEscalateModelRateLimit(args.provider, args.key, args.model, args.message) : false }
}

export function __testMarkModelCooldownForTests(provider: string, key: string, model: string, reason = 'test model cooldown') {
  markModelCooldown(provider, key, model, reason, 2, 429)
}

function isAuthLike(e: any): boolean {
  const msg = String(e?.message || e || '').toLowerCase()
  const status = Number(e?.status || e?.code || 0)
  return status === 401 || status === 403 || /api key|unauthorized|permission|forbidden|invalid key/i.test(msg)
}

function isSchemaFailureLike(e: any): boolean {
  const code = String(e?.code || '').toUpperCase()
  const msg = String(e?.message || e || '').toLowerCase()
  if (code === 'VALIDATION_REJECTED' && !/empty_batch_after_structural_validation|invalid_type|invalid_json|schema|zod/i.test(msg)) return false
  return code === 'INVALID_JSON_RESPONSE' || code === 'SCHEMA_VALIDATION_FAILED'
    || /invalid_json|invalid json|invalid_type|empty_batch_after_structural_validation|schema|zod|questions\.|correctanswer/i.test(msg)
}

function isNvidiaHardModelFailure(e: any, message: string, status?: number): boolean {
  const msg = String(message || e?.message || e || '').toLowerCase()
  return isSchemaFailureLike(e)
    || Number(status || 0) === 404
    || /not found|not available|no longer available|does not exist|model_not_found|invalid model/.test(msg)
}

async function recordNvidiaHardFailureAndMaybeDead(provider: ConcreteProvider, model: string, message: string, status?: number): Promise<boolean> {
  const id = `${provider}:${model}`
  const now = Date.now()
  const recent = (nvidiaHardModelFailureHits.get(id) || []).filter((at) => now - at <= NVIDIA_OPENAI_COMPAT_HARD_FAILURE_WINDOW_MS)
  recent.push(now)
  nvidiaHardModelFailureHits.set(id, recent)
  if (recent.length < 2) return false
  await markPersistentModelDead(provider, model, message, status, NVIDIA_OPENAI_COMPAT_DEAD_MODEL_MS)
  nvidiaHardModelFailureHits.delete(id)
  return true
}

export function __testNvidiaHardFailureThresholdForTests(timestamps: number[], now = Date.now()): boolean {
  return timestamps.filter((at) => Number.isFinite(at) && at <= now && now - at <= NVIDIA_OPENAI_COMPAT_HARD_FAILURE_WINDOW_MS).length >= 2
}

const STRICT_ENCRYPTED_SETTING_PROVIDERS = new Set(['GROQ', 'OPENROUTER', 'DEEPINFRA', 'TOGETHER', 'UNOROUTER', 'RELAYROUTER', 'TOPTOOLS', 'OPENAI_COMPAT', 'ALBORIHI', 'MISTRAL', 'CLOUDFLARE', 'APINEX', 'OXION'])
const LEGACY_PLAINTEXT_SETTING_PROVIDERS = new Set(['GEMINI', 'OPENAI', 'ANTHROPIC', 'ZAI'])

function providerFromSettingKey(key: string): string {
  for (const provider of [...STRICT_ENCRYPTED_SETTING_PROVIDERS, ...LEGACY_PLAINTEXT_SETTING_PROVIDERS]) if (key.startsWith(`${provider}_`)) return provider
  return ''
}

function decryptSettingValue(key: string, raw: string): string {
  const value = String(raw || '').trim()
  if (!value || !isSecretKeyName(key)) return value
  if (isEncryptedSecret(value)) {
    try {
      return decryptSecret(value).trim()
    } catch (error) {
      console.warn('[text-ai-router] encrypted setting key skipped', { key, error: redactSecrets((error as any)?.message || error) })
      return ''
    }
  }
  const provider = providerFromSettingKey(key)
  if (STRICT_ENCRYPTED_SETTING_PROVIDERS.has(provider)) return ''
  return value
}

export function __testDecryptTextAiSettingValue(key: string, raw: string): string {
  return decryptSettingValue(key, raw)
}

function rethrowDbConnectionIfPreserved(error: unknown, preserve: boolean) {
  if (preserve && dbConnectionErrorCode(error)) throw error
}

// Only the new durable OpenRouter CHAT pricing observation uses this
// strict read. Existing legacy discovery and routing retain their fallback
// behavior when a setting is missing or cannot be decrypted.
const OPENROUTER_PRICE_SETTINGS = new Set([
  AI_AUTO_MODE_ENABLED_KEY, 'AI_PROVIDER_TIERS', 'AI_PAID_MODELS', 'AI_PAID_USAGE_MODE',
  'OPENROUTER_BASE_URL', 'OPENROUTER_API_KEY', 'OPENROUTER_API_KEYS',
])
async function readSettings(keys: string[], preserveDbError = false, strictOpenRouterPriceRead = false): Promise<Record<string, string>> {
  try {
    const values = await settingStore().read(keys)
    const out: Record<string, string> = {}
    for (const key of keys) {
      if (strictOpenRouterPriceRead && OPENROUTER_PRICE_SETTINGS.has(key) &&
          (!Object.hasOwn(values, key) || typeof values[key] !== 'string')) throw Error('OPENROUTER_PRICE_SETTINGS_UNAVAILABLE')
      const raw = String(values[key] || '')
      const decoded = decryptSettingValue(key, raw)
      // The canonical settings reader returns an empty value for unreadable
      // encrypted/legacy plaintext credentials. That is appropriate for
      // diagnostics but cannot prove the configured key set for a write.
      if (strictOpenRouterPriceRead && (key === 'OPENROUTER_API_KEY' || key === 'OPENROUTER_API_KEYS') &&
          raw.trim() && !parseKeys(decoded).length) throw Error('OPENROUTER_PRICE_CREDENTIAL_UNAVAILABLE')
      out[key] = decoded
    }
    return out
  } catch (error) {
    if (strictOpenRouterPriceRead) throw error
    rethrowDbConnectionIfPreserved(error, preserveDbError)
    return {...Object.fromEntries(keys.map((k) => [k, ''])),...(keys.includes(AI_QUOTA_IDENTITY_SETTING)?{_quotaRegistryReadFailed:'1'}:{})}
  }
}

async function settings(preserveDbError = false, strictOpenRouterPriceRead = false) {
  const rows = await readSettings([
    'AI_TEXT_PROVIDER', 'AI_ROUTER_POLICY', 'AI_ROUTER_POLICY_SOURCE', 'AI_POLICY_RANK_BY', 'AI_FAMILY_QUALITY_ORDER', 'AI_FAMILY_COST_ORDER', 'AI_PROVIDER_TIERS', 'AI_PAID_FIRST', 'AI_ROUTER_ALLOW_PUBLIC_GATEWAYS', 'AI_ACADEMIC_ALLOWLIST', 'AI_ACADEMIC_ALLOWLIST_STRICT', 'AI_VERIFIER_PREFERRED', 'AI_VERIFIER_STRICT', 'AI_STICKY_ON_SUCCESS', 'AI_ROUTER_COOLDOWN_MINUTES', 'AI_PROVIDER_FALLBACK_ORDER', 'AI_PROVIDER_FALLBACK_ORDER_ENABLED',
    AI_AUTO_MODE_ENABLED_KEY, AI_AUTO_MODE_CONFIG_KEY, AI_QUOTA_IDENTITY_SETTING, ...AUTO_PURPOSES.map((purpose) => autoRankingKey(purpose)), AI_AUTO_RANKING_ASR_KEY,
    'AI_PAID_USAGE_MODE', 'AI_PAID_MODELS', 'AI_PAID_DAILY_LIMIT_USD', 'AI_PAID_MONTHLY_LIMIT_USD', 'AI_PROVIDER_TIER_OPENAI_COMPAT', CUSTOM_AI_PROVIDERS_SETTING,
    'GEMINI_API_KEY', 'GEMINI_API_KEYS', 'GEMINI_TEXT_MODEL',
    'OPENAI_API_KEY', 'OPENAI_API_KEYS', 'OPENAI_TEXT_MODEL', 'OPENAI_BASE_URL',
    'ANTHROPIC_API_KEY', 'ANTHROPIC_API_KEYS', 'ANTHROPIC_TEXT_MODEL',
    'ZAI_API_KEY', 'ZAI_API_KEYS', 'ZAI_TEXT_MODEL', 'ZAI_API_BASE',
    'GROQ_API_KEY', 'GROQ_API_KEYS', 'GROQ_TEXT_MODEL', 'GROQ_API_BASE',
    'OPENROUTER_API_KEY', 'OPENROUTER_API_KEYS', 'OPENROUTER_TEXT_MODEL', 'OPENROUTER_BASE_URL',
    'DEEPINFRA_API_KEY', 'DEEPINFRA_API_KEYS', 'DEEPINFRA_TEXT_MODEL', 'DEEPINFRA_BASE_URL',
    'TOGETHER_API_KEY', 'TOGETHER_API_KEYS', 'TOGETHER_TEXT_MODEL', 'TOGETHER_BASE_URL',
    'UNOROUTER_API_KEY', 'UNOROUTER_API_KEYS', 'UNOROUTER_TEXT_MODEL', 'UNOROUTER_BASE_URL',
    'RELAYROUTER_API_KEY', 'RELAYROUTER_API_KEYS', 'RELAYROUTER_TEXT_MODEL', 'RELAYROUTER_BASE_URL',
    'TOPTOOLS_API_KEY', 'TOPTOOLS_API_KEYS', 'TOPTOOLS_TEXT_MODEL', 'TOPTOOLS_BASE_URL',
    'OPENAI_COMPAT_API_KEY', 'OPENAI_COMPAT_API_KEYS', 'OPENAI_COMPAT_TEXT_MODEL', 'OPENAI_COMPAT_BASE_URL',
    'ALBORIHI_API_KEY', 'ALBORIHI_API_KEYS', 'ALBORIHI_TEXT_MODEL', 'ALBORIHI_BASE_URL',
    'MISTRAL_API_KEY', 'MISTRAL_API_KEYS', 'MISTRAL_TEXT_MODEL', 'MISTRAL_BASE_URL',
    'CLOUDFLARE_API_KEY', 'CLOUDFLARE_API_KEYS', 'CLOUDFLARE_TEXT_MODEL', 'CLOUDFLARE_BASE_URL',
    'APINEX_API_KEY', 'APINEX_API_KEYS', 'APINEX_TEXT_MODEL', 'APINEX_BASE_URL',
    'OXION_API_KEY', 'OXION_API_KEYS', 'OXION_TEXT_MODEL', 'OXION_BASE_URL',
  ], preserveDbError, strictOpenRouterPriceRead)
  const customProviders = parseCustomTextAiProviders(rows[CUSTOM_AI_PROVIDERS_SETTING])
  const customKeyRows = await readSettings(customProviders.map((entry) => customTextAiKeySetting(entry.id)), preserveDbError)
  const customProviderKeys: Record<string, string[]> = Object.fromEntries(customProviders.map((entry) => [
    entry.id, parseKeys(customKeyRows[customTextAiKeySetting(entry.id)]),
  ]))
  const provider = normalizeProvider(rows.AI_TEXT_PROVIDER || env('AI_TEXT_PROVIDER') || 'GEMINI')
  const policy = normalizePolicy(rows.AI_ROUTER_POLICY || env('AI_ROUTER_POLICY') || 'primary_first')
  const routerCooldownMinutes = __testResolveRouterCooldownMinutesForTests(rows.AI_ROUTER_COOLDOWN_MINUTES, env('AI_ROUTER_COOLDOWN_MINUTES'))
  cachedRouterCooldownMinutes = routerCooldownMinutes
  // The manual fallback order's on/off switch (AI_PROVIDER_FALLBACK_ORDER_ENABLED,
  // Haris 2026-10-30): unset means ENABLED, so a saved order is live the moment
  // it exists (the PR #159 semantics); an explicit 'false' parks the saved
  // order and hands routing back to the coded policies/families/paid-first.
  const manualOrderEnabledRaw = rows.AI_PROVIDER_FALLBACK_ORDER_ENABLED || env('AI_PROVIDER_FALLBACK_ORDER_ENABLED')
  const manualProviderOrderEnabled = manualOrderEnabledRaw === '' ? true : booleanSetting(manualOrderEnabledRaw)
  const openaiCompatBaseUrl = normalizeOpenAiCompatibleBaseUrl(rows.OPENAI_COMPAT_BASE_URL || env('OPENAI_COMPAT_BASE_URL') || '')
  const openaiCompatDefaults = isNvidiaOpenAiCompatibleBaseUrl(openaiCompatBaseUrl) ? NVIDIA_OPENAI_COMPAT_TEXT_MODELS : OPENAI_COMPAT_TEXT_MODELS
  const result = {
    provider,
    customProviders,
    customProviderKeys,
    quotaRegistryRaw: rows[AI_QUOTA_IDENTITY_SETTING] || '',
    quotaRegistryReadFailed: rows._quotaRegistryReadFailed==='1',
    quotaRegistryMalformed: quotaRegistryMalformed(rows[AI_QUOTA_IDENTITY_SETTING]||''),
    quotaRegistryConfigured: parseQuotaRegistry(rows[AI_QUOTA_IDENTITY_SETTING] || ''),
    quotaRegistry: quotaIdentitySecret() ? parseQuotaRegistry(rows[AI_QUOTA_IDENTITY_SETTING] || '') : {version:1 as const,groups:[] as QuotaGroup[]},
    policy,
    policySource: normalizePolicySource(rows.AI_ROUTER_POLICY_SOURCE || env('AI_ROUTER_POLICY_SOURCE') || 'legacy'),
    policyRankBy: normalizePolicyRankBy(rows.AI_POLICY_RANK_BY || env('AI_POLICY_RANK_BY') || 'provider'),
    familyQualityOrder: parseFamilyOrder(rows.AI_FAMILY_QUALITY_ORDER || env('AI_FAMILY_QUALITY_ORDER'), DEFAULT_FAMILY_QUALITY_ORDER),
    familyCostOrder: parseFamilyOrder(rows.AI_FAMILY_COST_ORDER || env('AI_FAMILY_COST_ORDER'), DEFAULT_FAMILY_COST_ORDER),
    providerTiers: parseProviderTiers(rows.AI_PROVIDER_TIERS || env('AI_PROVIDER_TIERS') || ''),
    paidFirst: booleanSetting(rows.AI_PAID_FIRST || env('AI_PAID_FIRST')),
    routerCooldownMinutes,
    allowPublicGateways: booleanSetting(rows.AI_ROUTER_ALLOW_PUBLIC_GATEWAYS || env('AI_ROUTER_ALLOW_PUBLIC_GATEWAYS')),
    academicAllowlist: parseAcademicAllowlist(rows.AI_ACADEMIC_ALLOWLIST || env('AI_ACADEMIC_ALLOWLIST') || DEFAULT_ACADEMIC_ALLOWLIST),
    academicAllowlistStrict: booleanSetting(rows.AI_ACADEMIC_ALLOWLIST_STRICT || env('AI_ACADEMIC_ALLOWLIST_STRICT')),
    verifierPreferred: parseProviderModelList(rows.AI_VERIFIER_PREFERRED || env('AI_VERIFIER_PREFERRED') || ''),
    verifierStrict: booleanSetting(rows.AI_VERIFIER_STRICT || env('AI_VERIFIER_STRICT')),
    stickyOnSuccess: booleanSetting(rows.AI_STICKY_ON_SUCCESS || env('AI_STICKY_ON_SUCCESS')),
    paidUsageMode: (['last_resort', 'critical_first'].includes(String(rows.AI_PAID_USAGE_MODE || env('AI_PAID_USAGE_MODE')).toLowerCase()) ? String(rows.AI_PAID_USAGE_MODE || env('AI_PAID_USAGE_MODE')).toLowerCase() : 'off') as TextAiPaidUsageMode,
    paidModels: parseKeys(rows.AI_PAID_MODELS || env('AI_PAID_MODELS')).filter((model) => validModelName(model) && academicModelAllowed('OPENAI_COMPAT', model)),
    autoPaidModels: new Set(parseKeys(rows.AI_PAID_MODELS || env('AI_PAID_MODELS')).map(model => model.toLowerCase())),
    paidDailyLimitUsd: Math.max(0, Number(rows.AI_PAID_DAILY_LIMIT_USD || env('AI_PAID_DAILY_LIMIT_USD') || 0) || 0),
    paidMonthlyLimitUsd: Math.max(0, Number(rows.AI_PAID_MONTHLY_LIMIT_USD || env('AI_PAID_MONTHLY_LIMIT_USD') || 0) || 0),
    openaiCompatTier: String(rows.AI_PROVIDER_TIER_OPENAI_COMPAT || env('AI_PROVIDER_TIER_OPENAI_COMPAT') || 'FREE').toUpperCase() === 'PAID' ? 'PAID' as TextAiProviderTier : 'FREE' as TextAiProviderTier,
    autoCompatTier: rows.AI_PROVIDER_TIER_OPENAI_COMPAT || env('AI_PROVIDER_TIER_OPENAI_COMPAT'),
    // Vision/text routing: env Gemini key first, then all configured DB keys with the existing key rotation/cooldown policy.
    geminiKeys: parseKeys(env('GEMINI_API_KEY'), env('GEMINI_API_KEYS'), rows.GEMINI_API_KEY, rows.GEMINI_API_KEYS),
    geminiModel: normalizeGeminiTextModel(rows.GEMINI_TEXT_MODEL || env('GEMINI_TEXT_MODEL')),
    openaiKeys: parseKeys(rows.OPENAI_API_KEY, rows.OPENAI_API_KEYS, env('OPENAI_API_KEY'), env('OPENAI_API_KEYS')),
    openaiModel: normalizeModel(rows.OPENAI_TEXT_MODEL || env('OPENAI_TEXT_MODEL'), OPENAI_TEXT_MODELS),
    openaiBaseUrl: (rows.OPENAI_BASE_URL || env('OPENAI_BASE_URL') || 'https://api.openai.com/v1').replace(/\/$/, ''),
    anthropicKeys: parseKeys(rows.ANTHROPIC_API_KEY, rows.ANTHROPIC_API_KEYS, env('ANTHROPIC_API_KEY'), env('ANTHROPIC_API_KEYS')),
    anthropicModel: normalizeModel(rows.ANTHROPIC_TEXT_MODEL || env('ANTHROPIC_TEXT_MODEL'), ANTHROPIC_TEXT_MODELS),
    zaiKeys: parseKeys(rows.ZAI_API_KEY, rows.ZAI_API_KEYS, env('ZAI_API_KEY'), env('ZAI_API_KEYS')),
    zaiModel: normalizeModel(rows.ZAI_TEXT_MODEL || env('ZAI_TEXT_MODEL'), ZAI_TEXT_MODELS),
    zaiBaseUrl: (rows.ZAI_API_BASE || env('ZAI_API_BASE') || 'https://api.z.ai/api/paas/v4').replace(/\/$/, ''),
    groqKeys: parseKeys(rows.GROQ_API_KEY, rows.GROQ_API_KEYS, env('GROQ_API_KEY'), env('GROQ_API_KEYS')),
    groqModel: normalizeModel(rows.GROQ_TEXT_MODEL || env('GROQ_TEXT_MODEL'), GROQ_TEXT_MODELS),
    groqBaseUrl: (rows.GROQ_API_BASE || env('GROQ_API_BASE') || 'https://api.groq.com/openai/v1').replace(/\/$/, ''),
    openrouterKeys: parseKeys(rows.OPENROUTER_API_KEY, rows.OPENROUTER_API_KEYS, env('OPENROUTER_API_KEY'), env('OPENROUTER_API_KEYS')),
    openrouterModel: normalizeModel(rows.OPENROUTER_TEXT_MODEL || env('OPENROUTER_TEXT_MODEL'), OPENROUTER_TEXT_MODELS),
    openrouterBaseUrl: (rows.OPENROUTER_BASE_URL || env('OPENROUTER_BASE_URL') || 'https://openrouter.ai/api/v1').replace(/\/$/, ''),
    deepinfraKeys: parseKeys(rows.DEEPINFRA_API_KEY, rows.DEEPINFRA_API_KEYS, env('DEEPINFRA_API_KEY'), env('DEEPINFRA_API_KEYS')),
    deepinfraModel: normalizeModel(rows.DEEPINFRA_TEXT_MODEL || env('DEEPINFRA_TEXT_MODEL'), DEEPINFRA_TEXT_MODELS),
    deepinfraBaseUrl: (rows.DEEPINFRA_BASE_URL || env('DEEPINFRA_BASE_URL') || 'https://api.deepinfra.com/v1').replace(/\/$/, ''),
    togetherKeys: parseKeys(rows.TOGETHER_API_KEY, rows.TOGETHER_API_KEYS, env('TOGETHER_API_KEY'), env('TOGETHER_API_KEYS')),
    togetherModel: normalizeModel(rows.TOGETHER_TEXT_MODEL || env('TOGETHER_TEXT_MODEL'), TOGETHER_TEXT_MODELS),
    togetherBaseUrl: (rows.TOGETHER_BASE_URL || env('TOGETHER_BASE_URL') || 'https://api.together.ai/v1').replace(/\/$/, ''),
    unorouterKeys: parseKeys(rows.UNOROUTER_API_KEY, rows.UNOROUTER_API_KEYS, env('UNOROUTER_API_KEY'), env('UNOROUTER_API_KEYS')),
    unorouterModel: normalizeModel(rows.UNOROUTER_TEXT_MODEL || env('UNOROUTER_TEXT_MODEL'), UNOROUTER_TEXT_MODELS),
    unorouterBaseUrl: (rows.UNOROUTER_BASE_URL || env('UNOROUTER_BASE_URL') || 'https://api.unorouter.com/v1').replace(/\/$/, ''),
    relayrouterKeys: parseKeys(rows.RELAYROUTER_API_KEY, rows.RELAYROUTER_API_KEYS, env('RELAYROUTER_API_KEY'), env('RELAYROUTER_API_KEYS')),
    relayrouterModel: normalizeModel(rows.RELAYROUTER_TEXT_MODEL || env('RELAYROUTER_TEXT_MODEL'), RELAYROUTER_TEXT_MODELS),
    relayrouterBaseUrl: (rows.RELAYROUTER_BASE_URL || env('RELAYROUTER_BASE_URL') || 'https://relayrouter.io/v1').replace(/\/$/, ''),
    topToolsKeys: parseKeys(rows.TOPTOOLS_API_KEY, rows.TOPTOOLS_API_KEYS, env('TOPTOOLS_API_KEY'), env('TOPTOOLS_API_KEYS')),
    topToolsModel: normalizeModel(rows.TOPTOOLS_TEXT_MODEL || env('TOPTOOLS_TEXT_MODEL'), TOPTOOLS_TEXT_MODELS),
    topToolsBaseUrl: (rows.TOPTOOLS_BASE_URL || env('TOPTOOLS_BASE_URL') || 'https://top-tools-ai.com/v1').replace(/\/$/, ''),
    alborihiKeys: parseKeys(rows.ALBORIHI_API_KEY, rows.ALBORIHI_API_KEYS, env('ALBORIHI_API_KEY'), env('ALBORIHI_API_KEYS')),
    alborihiModel: normalizeModel(rows.ALBORIHI_TEXT_MODEL || env('ALBORIHI_TEXT_MODEL'), ALBORIHI_TEXT_MODELS),
    alborihiBaseUrl: normalizeOpenAiCompatibleBaseUrl(rows.ALBORIHI_BASE_URL || env('ALBORIHI_BASE_URL') || ALBORIHI_DEFAULT_BASE_URL),
    mistralKeys: parseKeys(rows.MISTRAL_API_KEY, rows.MISTRAL_API_KEYS, env('MISTRAL_API_KEY'), env('MISTRAL_API_KEYS')),
    mistralModel: normalizeModel(rows.MISTRAL_TEXT_MODEL || env('MISTRAL_TEXT_MODEL'), MISTRAL_TEXT_MODELS),
    mistralBaseUrl: (rows.MISTRAL_BASE_URL || env('MISTRAL_BASE_URL') || MISTRAL_DEFAULT_BASE_URL).replace(/\/$/, ''),
    // No callable default: the base URL must contain the account id, so an
    // unset URL keeps the provider inert instead of calling a placeholder.
    cloudflareKeys: parseKeys(rows.CLOUDFLARE_API_KEY, rows.CLOUDFLARE_API_KEYS, env('CLOUDFLARE_API_KEY'), env('CLOUDFLARE_API_KEYS')),
    cloudflareModel: normalizeModel(rows.CLOUDFLARE_TEXT_MODEL || env('CLOUDFLARE_TEXT_MODEL'), CLOUDFLARE_TEXT_MODELS),
    cloudflareBaseUrl: (rows.CLOUDFLARE_BASE_URL || env('CLOUDFLARE_BASE_URL') || '').replace(/\/$/, ''),
    apinexKeys: parseKeys(rows.APINEX_API_KEY, rows.APINEX_API_KEYS, env('APINEX_API_KEY'), env('APINEX_API_KEYS')),
    apinexModel: normalizeModel(rows.APINEX_TEXT_MODEL || env('APINEX_TEXT_MODEL'), APINEX_TEXT_MODELS),
    apinexBaseUrl: (rows.APINEX_BASE_URL || env('APINEX_BASE_URL') || APINEX_DEFAULT_BASE_URL).replace(/\/$/, ''),
    oxionKeys: parseKeys(rows.OXION_API_KEY, rows.OXION_API_KEYS, env('OXION_API_KEY'), env('OXION_API_KEYS')),
    oxionModel: normalizeModel(rows.OXION_TEXT_MODEL || env('OXION_TEXT_MODEL'), OXION_TEXT_MODELS),
    oxionBaseUrl: (rows.OXION_BASE_URL || env('OXION_BASE_URL') || OXION_DEFAULT_BASE_URL).replace(/\/$/, ''),
    manualProviderOrder: parseProviderOrder(rows.AI_PROVIDER_FALLBACK_ORDER || env('AI_PROVIDER_FALLBACK_ORDER')),
    manualProviderOrderEnabled,
    // Auto provider/model management (step 1): OFF by default. The flag is
    // threaded through this object so router decisions can branch on it
    // without re-reading the DB. Manual keys are never written from auto
    // code — the ranking only wins at call time, when ON.
    autoMode: isAutoModeEnabled(rows[AI_AUTO_MODE_ENABLED_KEY] || env(AI_AUTO_MODE_ENABLED_KEY)),
    autoConfig: parseAutoModeConfig(rows[AI_AUTO_MODE_CONFIG_KEY] || env(AI_AUTO_MODE_CONFIG_KEY) || ''),
    autoRankingDates: Object.fromEntries(AUTO_PURPOSES.map(purpose =>
      [purpose, parseAutoRankingPayload(rows[autoRankingKey(purpose)]).computedAt])),
    autoRankings: Object.fromEntries(
      // Step 7h: a live/TTS model id can never enter text routing, even
      // if a stored ranking row lists one — it is dropped here, at the
      // single seam where rankings are read.
      AUTO_PURPOSES.map((purpose) => [purpose, filterVoiceModelsFromTextRanking(parseAutoRanking(rows[autoRankingKey(purpose)] || ''))]),
    ) as Record<TextAiPurpose, AutoCandidate[]>,
    // Step 7g: ASR selection reads its own ranking key (backends, not
    // text models); the text router never consumes it.
    autoAsrRanking: parseAsrRanking(rows[AI_AUTO_RANKING_ASR_KEY] || ''),
    openaiCompatKeys: parseKeys(rows.OPENAI_COMPAT_API_KEY, rows.OPENAI_COMPAT_API_KEYS, env('OPENAI_COMPAT_API_KEY'), env('OPENAI_COMPAT_API_KEYS')),
    openaiCompatModel: normalizeModel(rows.OPENAI_COMPAT_TEXT_MODEL || env('OPENAI_COMPAT_TEXT_MODEL'), openaiCompatDefaults),
    openaiCompatBaseUrl,
  }
  const paidIdentities = Object.values(result.autoRankings).flatMap(candidates => candidates.flatMap(candidate => {
    const custom = result.customProviders.find(entry => entry.id === candidate.provider && entry.enabled)
    const base = candidate.provider === 'OPENROUTER' ? result.openrouterBaseUrl : custom?.baseUrl || ''
    const keys = candidate.provider === 'OPENROUTER' ? result.openrouterKeys : result.customProviderKeys[candidate.provider] || []
    return keys.flatMap(key => reportedPaidKey(candidate.provider, base, key, candidate.model) || [])
  }))
  return { ...result, reportedPaid: await readReportedPaidKeys(paidIdentities, preserveDbError), catalogPaid: new Set<string>() }
}

type Settings = Awaited<ReturnType<typeof settings>>
type ConcreteProvider = Exclude<TextAiProvider, 'AUTO'>

function reportedPaidForCurrentKeys(s: Settings, provider: ConcreteProvider, model: string): boolean {
  const keys = providerKeys(s, provider)
  return !!keys.length && keys.every(key => {
    const id = reportedPaidKey(provider, baseFor(s, provider), key, model)
    return !!id && (s.reportedPaid.has(id) || reportedPaidMemory.has(id))
  })
}
async function reportedPaidForKey(s: Settings, provider: ConcreteProvider, key: string, model: string, preserveDbError = false): Promise<boolean> {
  const id = reportedPaidKey(provider, baseFor(s, provider), key, model)
  return !!id && (s.reportedPaid.has(id) || (await readReportedPaidKeys([id], preserveDbError, true)).has(id))
}
class ReportedPaidModelSkipped extends Error {
  constructor() { super('REPORTABLE_PAID_MODEL_SKIPPED') }
}

function limitProviderModels(provider: Exclude<TextAiProvider, 'AUTO'>, models: string[], maxProviderModels?: Partial<Record<Exclude<TextAiProvider, 'AUTO'>, number>>) {
  const limit = Math.max(0, Math.floor(Number(maxProviderModels?.[provider] || 0)))
  return limit > 0 ? models.slice(0, limit) : models
}

function rotateModelStart(models: string[], requestSeq: number): string[] {
  if (models.length <= 1) return models
  const start = Math.max(0, Math.floor(Number(requestSeq || 0))) % models.length
  return [...models.slice(start), ...models.slice(0, start)]
}

function providerModelsForRequest(provider: ConcreteProvider, s: Settings, models: string[], requestSeq: number, maxProviderModels?: Partial<Record<Exclude<TextAiProvider, 'AUTO'>, number>>): string[] {
  const nvidiaCompat = provider === 'OPENAI_COMPAT' && isNvidiaOpenAiCompatibleBaseUrl(s.openaiCompatBaseUrl)
  const ordered = nvidiaCompat ? rotateModelStart(models, Math.max(0, requestSeq - 1)) : models
  const limits = nvidiaCompat
    ? { OPENAI_COMPAT: NVIDIA_OPENAI_COMPAT_MODEL_LIMIT, ...(maxProviderModels || {}) }
    : maxProviderModels
  return limitProviderModels(provider, ordered, limits)
}

export function __testLimitProviderModelsForTests(provider: Exclude<TextAiProvider, 'AUTO'>, models: string[], maxProviderModels?: Partial<Record<Exclude<TextAiProvider, 'AUTO'>, number>>) {
  return limitProviderModels(provider, models, maxProviderModels)
}

export function __testNvidiaRoundRobinProviderModelsForTests(models: string[], requestSeq: number, maxProviderModels?: Partial<Record<Exclude<TextAiProvider, 'AUTO'>, number>>): string[] {
  return providerModelsForRequest('OPENAI_COMPAT', { openaiCompatBaseUrl: 'https://integrate.api.nvidia.com/v1' } as Settings, models, requestSeq, maxProviderModels)
}

export function __testProviderRateLimitCooldownForTests(timestamps: number[], now = Date.now(), threshold = 3, windowMs = 60_000) {
  return timestamps.filter((value) => Number.isFinite(value) && value <= now && now - value <= windowMs).length >= threshold
}

function providerKeys(s: Settings, provider: ConcreteProvider): string[] {
  // A provider with no keys is absent from the order, never a crash: partial
  // Settings objects (test helpers) omit fields, and the old switch returned
  // undefined for them, which crashed callers on `.length`.
  switch (provider) {
    case 'GEMINI': return s.geminiKeys || []
    case 'OPENAI': return s.openaiKeys || []
    case 'ANTHROPIC': return s.anthropicKeys || []
    case 'ZAI': return s.zaiKeys || []
    case 'GROQ': return s.groqKeys || []
    case 'OPENROUTER': return s.openrouterKeys || []
    case 'DEEPINFRA': return s.deepinfraKeys || []
    case 'TOGETHER': return s.togetherKeys || []
    case 'UNOROUTER': return s.unorouterKeys || []
    case 'RELAYROUTER': return s.relayrouterKeys || []
    case 'TOPTOOLS': return s.topToolsKeys || []
    case 'ALBORIHI': return s.alborihiBaseUrl ? (s.alborihiKeys || []) : []
    case 'MISTRAL': return s.mistralKeys || []
    case 'CLOUDFLARE': return s.cloudflareBaseUrl ? (s.cloudflareKeys || []) : []
    case 'APINEX': return s.apinexKeys || []
    case 'OXION': return s.oxionKeys || []
    case 'OPENAI_COMPAT': return s.openaiCompatBaseUrl ? (s.openaiCompatKeys || []) : []
    default: return s.customProviders?.some((entry) => entry.id === provider && entry.enabled) ? (s.customProviderKeys?.[provider] || []) : []
  }
}

const ROUTER_STATE_PROVIDERS: ConcreteProvider[] = ['GEMINI', 'OPENAI', 'ANTHROPIC', 'ZAI', 'GROQ', 'OPENROUTER', 'DEEPINFRA', 'TOGETHER', 'UNOROUTER', 'RELAYROUTER', 'TOPTOOLS', 'OPENAI_COMPAT', 'ALBORIHI', 'MISTRAL', 'CLOUDFLARE', 'APINEX', 'OXION']

// Hourly catalog discovery should rotate only providers that can actually
// authenticate. Skipping unconfigured built-ins means newly released models
// at active providers are discovered sooner without increasing cron frequency.
export async function textAiAutoConfiguredProviders(): Promise<string[]> {
  const s = await settings()
  return [...ROUTER_STATE_PROVIDERS, ...s.customProviders.filter((entry) => entry.enabled).map((entry) => entry.id)]
    .filter((provider) => providerKeys(s, provider).length > 0)
}

// Admin receives opaque credential identifiers only, never key material.
export async function textAiQuotaIdentitySnapshot() {
  if (!quotaIdentitySecret()) throw Error('QUOTA_IDENTITY_SECRET_UNAVAILABLE')
  const s = await settings(true)
  const providers = [...ROUTER_STATE_PROVIDERS, ...s.customProviders.filter(p=>p.enabled).map(p=>p.id)]
  const credentials = providers.flatMap(provider => providerKeys(s,provider).map((key,index)=>quotaCredential(provider,baseFor(s,provider),key,index+1)))
  return { credentials, registry: s.quotaRegistry, revision: quotaRegistryRevision(s.quotaRegistryRaw) }
}

// Shared read-only scope assessment: no dispatch or counter increments.
function observedAccountCooldownWait(s: Settings, provider: ConcreteProvider, identity: ReturnType<typeof quotaCredential> | undefined, persistentCooldowns: Record<string,string>): number {
  const registry = s.quotaRegistry
  const currentAccount = identity && activeQuotaGroups(registry, identity).find(g => g.scope === 'account')
  return Math.max(0, ...providerKeys(s, provider).map((otherKey, i) => {
    const cooldown = persistentKeyCooldown(persistentCooldowns, provider, i + 1, otherKey) || activeMemoryCooldown(provider, otherKey)
    if (cooldown?.status !== 429 || cooldown.reason !== 'ACCOUNT_QUOTA_EXHAUSTED') return 0
    const otherAccount = currentAccount && activeQuotaGroups(registry, quotaCredential(provider, baseFor(s, provider), otherKey, i + 1)).find(g => g.scope === 'account')
    return currentAccount && otherAccount && currentAccount.id !== otherAccount.id ? 0 : cooldown.until
  }))
}
function declaredPoolCooldownWait(s: Settings, identity: ReturnType<typeof quotaCredential>, model: string, cooldowns: Map<string,number>, requireSeparateAccount: boolean): number {
  return Math.max(0, ...s.quotaRegistry.groups.filter(g=>(cooldowns.get(g.id)||0)>Date.now() && stoppedByQuotaPool(s.quotaRegistry,identity,[g],model,requireSeparateAccount)).map(g=>cooldowns.get(g.id)||0))
}

async function saveQuotaPoolCooldown(group: QuotaGroup, until: number, errorCode: string, provenance = 'declared-pool+typed-upstream') {
  const store = settingStore(), key = quotaPoolCooldownKey(group)
  // Monotonic CAS, so a concurrent shorter cooldown cannot erase longer evidence.
  if (!store.compareAndSet) return
  try {
    for (let i=0;i<3;i++) {
      const raw = (await store.read([key]))[key] || ''
      if (parseQuotaPoolCooldown(raw, Date.now()) >= until) return
      if (await store.compareAndSet(key,raw,JSON.stringify({until,errorCode,provenance}))) return
    }
  } catch { /* Current request still stops the proven pool. Do not retry provider. */ }
}

type ClearTextAiRouterStateInput = {
  type?: string
  provider?: string
  keyIndex?: number | null
  model?: string | null
  clearProvider?: boolean
}

function persistentRouterStateItem(key: string, value: string): TextAiRouterStateItem | null {
  const parsed = parseCooldown(value)
  if (!parsed) return null
  const parts = key.split(':')
  if (parts[0] === 'AI_COOLDOWN') {
    const provider = parts[1] || ''
    const keyIndex = Number(parts[2])
    if (!provider || !Number.isInteger(keyIndex) || keyIndex < 0) return null
    const model = parts.length > 3 ? parts.slice(3).join(':') : null
    return {
      type: model ? 'MODEL_COOLDOWN' : 'KEY_COOLDOWN',
      source: 'db',
      provider,
      keyIndex,
      model,
      until: new Date(parsed.until).toISOString(),
      reason: parsed.reason,
      status: parsed.status || null,
    }
  }
  if (parts[0] === 'AI_MODEL_DEAD') {
    const provider = parts[1] || ''
    const model = parts.slice(2).join(':')
    if (!provider || !model) return null
    return { type: 'MODEL_DEAD', source: 'db', provider, keyIndex: null, model, until: new Date(parsed.until).toISOString(), reason: parsed.reason, status: parsed.status || null }
  }
  if (parts[0] === 'AI_NO_BALANCE') {
    const provider = parts[1] || ''
    const keyIndex = Number(parts[2])
    if (!provider || !Number.isInteger(keyIndex) || keyIndex < 0) return null
    return { type: 'NO_BALANCE', source: 'db', provider, keyIndex, model: null, until: new Date(parsed.until).toISOString(), reason: parsed.reason, status: parsed.status || null }
  }
  return null
}

function memoryKeyIndexLookup(s: Settings): Map<string, { provider: ConcreteProvider; keyIndex: number }> {
  const lookup = new Map<string, { provider: ConcreteProvider; keyIndex: number }>()
  for (const provider of [...ROUTER_STATE_PROVIDERS, ...(s.customProviders || []).map((entry) => entry.id)]) {
    providerKeys(s, provider).forEach((key, index) => lookup.set(cooldownId(provider, key), { provider, keyIndex: index }))
  }
  return lookup
}

function memoryRouterStateItems(s: Settings): TextAiRouterStateItem[] {
  const now = Date.now()
  const keyLookup = memoryKeyIndexLookup(s)
  const out: TextAiRouterStateItem[] = []
  for (const [id, item] of cooldowns.entries()) {
    if (item.until <= now) {
      cooldowns.delete(id)
      continue
    }
    if (id.endsWith(':provider')) {
      out.push({ type: 'PROVIDER_COOLDOWN', source: 'memory', provider: id.slice(0, -':provider'.length), keyIndex: null, model: item.model || null, until: new Date(item.until).toISOString(), reason: item.reason, status: item.status || null })
      continue
    }
    const parts = id.split(':')
    const baseId = parts.slice(0, 2).join(':')
    const match = keyLookup.get(baseId)
    if (!match) continue
    const model = item.model || (parts.length > 2 ? parts.slice(2).join(':') : '')
    out.push({
      type: model ? 'MODEL_COOLDOWN' : 'KEY_COOLDOWN',
      source: 'memory',
      provider: match.provider,
      keyIndex: match.keyIndex,
      model: model || null,
      until: new Date(item.until).toISOString(),
      reason: item.reason,
      status: item.status || null,
    })
  }
  return out
}

export async function textAiRouterStateSnapshot(): Promise<TextAiRouterStateItem[]> {
  const s = await settings()
  const persistent = await loadPersistentCooldowns()
  return [
    ...Object.entries(persistent).map(([key, value]) => persistentRouterStateItem(key, value)).filter((item): item is TextAiRouterStateItem => Boolean(item)),
    ...memoryRouterStateItems(s),
  ].sort((a, b) => a.provider.localeCompare(b.provider) || a.type.localeCompare(b.type) || String(a.keyIndex ?? '').localeCompare(String(b.keyIndex ?? '')) || String(a.model || '').localeCompare(String(b.model || '')))
}

function validRouterStateProvider(value: unknown): ConcreteProvider | null {
  const provider = normalizeProvider(value)
  return provider === 'AUTO' ? null : provider
}

function routerStateKeyForInput(input: ClearTextAiRouterStateInput): string | null {
  const provider = validRouterStateProvider(input.provider)
  if (!provider) return null
  const keyIndex = Number(input.keyIndex)
  const model = clean(input.model || '')
  if (input.type === 'MODEL_DEAD') return model ? modelDeadKey(provider, model) : null
  if (input.type === 'NO_BALANCE') return Number.isInteger(keyIndex) && keyIndex >= 0 ? noBalanceKey(provider, keyIndex) : null
  if (input.type === 'MODEL_COOLDOWN') return Number.isInteger(keyIndex) && keyIndex >= 0 && model ? persistentCooldownKey(provider, keyIndex, model) : null
  if (input.type === 'KEY_COOLDOWN') return Number.isInteger(keyIndex) && keyIndex >= 0 ? persistentCooldownKey(provider, keyIndex) : null
  return null
}

function clearMemoryRouterState(s: Settings, input: ClearTextAiRouterStateInput): number {
  const provider = validRouterStateProvider(input.provider)
  if (!provider) return 0
  let cleared = 0
  if (input.clearProvider || input.type === 'clear-provider') {
    for (const id of Array.from(cooldowns.keys())) {
      if (id === providerCooldownId(provider) || id.startsWith(`${provider}:`)) {
        cooldowns.delete(id)
        cleared += 1
      }
    }
    return cleared
  }
  if (input.type === 'PROVIDER_COOLDOWN') {
    const id = providerCooldownId(provider)
    if (cooldowns.delete(id)) cleared += 1
    return cleared
  }
  const keyIndex = Number(input.keyIndex)
  if (!Number.isInteger(keyIndex) || keyIndex < 0) return cleared
  const key = providerKeys(s, provider)[keyIndex]
  if (!key) return cleared
  const model = clean(input.model || '')
  if (input.type === 'MODEL_COOLDOWN' && model) {
    if (cooldowns.delete(modelCooldownId(provider, key, model))) cleared += 1
  } else if (input.type === 'KEY_COOLDOWN' || input.type === 'NO_BALANCE') {
    if (cooldowns.delete(cooldownId(provider, key))) cleared += 1
  }
  return cleared
}

export async function clearTextAiRouterState(input: ClearTextAiRouterStateInput): Promise<{ cleared: number; state: TextAiRouterStateItem[] }> {
  const s = await settings()
  const store = settingStore()
  const provider = validRouterStateProvider(input.provider)
  if (!provider) throw new Error('INVALID_ROUTER_STATE_PROVIDER')
  let cleared = clearMemoryRouterState(s, input)
  if (input.type === 'PROVIDER_COOLDOWN') {
    return { cleared, state: await textAiRouterStateSnapshot() }
  }
  if (input.clearProvider || input.type === 'clear-provider') {
    const values = await loadPersistentCooldowns()
    for (const key of Object.keys(values)) {
      if (key.startsWith(`AI_COOLDOWN:${provider}:`) || key.startsWith(`AI_NO_BALANCE:${provider}:`)) {
        await store.delete?.(key)
        cleared += 1
      }
    }
  } else {
    const key = routerStateKeyForInput(input)
    if (!key) throw new Error('INVALID_ROUTER_STATE_KEY')
    await store.delete?.(key)
    cleared += 1
  }
  persistentCooldownCache = null
  return { cleared, state: await textAiRouterStateSnapshot() }
}

export function __testTextAiRouterStatePayloadForTests(daysOrMs: number, reason: string, status?: number): string {
  return routerStatePayload(daysOrMs, reason, status)
}

function modelFor(s: Settings, provider: ConcreteProvider): string {
  switch (provider) {
    case 'GEMINI': return s.geminiModel
    case 'OPENAI': return s.openaiModel
    case 'ANTHROPIC': return s.anthropicModel
    case 'ZAI': return s.zaiModel
    case 'GROQ': return s.groqModel
    case 'OPENROUTER': return s.openrouterModel
    case 'DEEPINFRA': return s.deepinfraModel
    case 'TOGETHER': return s.togetherModel
    case 'UNOROUTER': return s.unorouterModel
    case 'RELAYROUTER': return s.relayrouterModel
    case 'TOPTOOLS': return s.topToolsModel
    case 'ALBORIHI': return s.alborihiModel
    case 'MISTRAL': return s.mistralModel
    case 'CLOUDFLARE': return s.cloudflareModel
    case 'APINEX': return s.apinexModel
    case 'OXION': return s.oxionModel
    case 'OPENAI_COMPAT': return s.openaiCompatModel
    default: return s.customProviders?.find((entry) => entry.id === provider)?.selectedModel || ''
  }
}

function baseFor(s: Settings, provider: ConcreteProvider): string {
  switch (provider) {
    case 'OPENAI': return s.openaiBaseUrl
    case 'ZAI': return s.zaiBaseUrl
    case 'GROQ': return s.groqBaseUrl
    case 'OPENROUTER': return s.openrouterBaseUrl
    case 'DEEPINFRA': return s.deepinfraBaseUrl
    case 'TOGETHER': return s.togetherBaseUrl
    case 'UNOROUTER': return s.unorouterBaseUrl
    case 'RELAYROUTER': return s.relayrouterBaseUrl
    case 'TOPTOOLS': return s.topToolsBaseUrl
    case 'ALBORIHI': return s.alborihiBaseUrl
    case 'MISTRAL': return s.mistralBaseUrl
    case 'CLOUDFLARE': return s.cloudflareBaseUrl
    case 'APINEX': return s.apinexBaseUrl
    case 'OXION': return s.oxionBaseUrl
    case 'OPENAI_COMPAT': return s.openaiCompatBaseUrl
    default: return s.customProviders?.find((entry) => entry.id === provider && entry.enabled)?.baseUrl || ''
  }
}

function staticTextModelsForProvider(provider: ConcreteProvider, s?: Settings): string[] {
  switch (provider) {
    case 'GEMINI': return GEMINI_TEXT_MODELS
    case 'OPENAI': return OPENAI_TEXT_MODELS
    case 'ANTHROPIC': return ANTHROPIC_TEXT_MODELS
    case 'ZAI': return ZAI_TEXT_MODELS
    case 'GROQ': return GROQ_TEXT_MODELS
    case 'OPENROUTER': return OPENROUTER_TEXT_MODELS
    case 'DEEPINFRA': return DEEPINFRA_TEXT_MODELS
    case 'TOGETHER': return TOGETHER_TEXT_MODELS
    case 'UNOROUTER': return UNOROUTER_TEXT_MODELS
    case 'RELAYROUTER': return RELAYROUTER_TEXT_MODELS
    case 'TOPTOOLS': return TOPTOOLS_TEXT_MODELS
    case 'ALBORIHI': return ALBORIHI_TEXT_MODELS
    case 'MISTRAL': return MISTRAL_TEXT_MODELS
    case 'CLOUDFLARE': return CLOUDFLARE_TEXT_MODELS
    case 'APINEX': return APINEX_TEXT_MODELS
    case 'OXION': return OXION_TEXT_MODELS
    case 'OPENAI_COMPAT': return s && isNvidiaOpenAiCompatibleBaseUrl(s.openaiCompatBaseUrl) ? NVIDIA_OPENAI_COMPAT_TEXT_MODELS : OPENAI_COMPAT_TEXT_MODELS
    default: return [] // Never invent a free-model catalog for a dynamic provider.
  }
}

function cacheKeyForFreeModels(provider: ConcreteProvider, baseUrl: string, key?: string): string {
  const keyHash = key ? createHash('sha256').update(key).digest('hex').slice(0, 12) : 'anonymous'
  const normalizedBaseUrl = provider === 'OPENAI_COMPAT'
    ? normalizeOpenAiCompatibleBaseUrl(baseUrl)
    : (baseUrl || '').replace(/\/$/, '')
  return `${provider}:${normalizedBaseUrl}:${keyHash}`
}

function persistentModelsCacheKey(cacheKey: string): string {
  return `AI_MODELS_AVAILABLE:${cacheKey}`
}

function apiRootFromBase(baseUrl: string, fallback: string): string {
  return (baseUrl || fallback).replace(/\/$/, '').replace(/\/v1$/, '')
}

function normalizeOpenAiCompatibleBaseUrl(baseUrl: string): string {
  return String(baseUrl || '')
    .trim()
    .replace(/[?#].*$/, '')
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/i, '')
    .replace(/\/responses$/i, '')
    .replace(/\/models$/i, '')
}

function isNvidiaOpenAiCompatibleBaseUrl(baseUrl: string): boolean {
  const normalized = normalizeOpenAiCompatibleBaseUrl(baseUrl)
  try {
    const host = new URL(normalized).hostname.toLowerCase()
    return host === 'integrate.api.nvidia.com'
  } catch {
    return /(^|\/\/)integrate\.api\.nvidia\.com(?:\/|$)/i.test(normalized)
  }
}

function validModelName(name: string): boolean {
  return /^[a-z0-9][a-z0-9_.\/:-]{1,180}$/i.test(name)
}

function modelId(row: any): string {
  return String(row?.id || row?.model_name || row?.model || row?.name || '').trim()
}

function isTextLikeModel(row: any): boolean {
  const id = modelId(row).toLowerCase()
  const type = String(row?.type || row?.modality || row?.architecture?.modality || row?.input_modalities?.join?.(',') || 'text').toLowerCase()
  if (/image|vision-only|video|audio|embedding|embed|moderation|guard|rerank|ocr-only|tts|stt|whisper/.test(`${type} ${id}`)) return false
  const contextLength = Number(row?.context_length ?? row?.contextLength ?? row?.context_window ?? row?.max_context_length ?? row?.max_tokens ?? NaN)
  if (Number.isFinite(contextLength) && contextLength > 0 && contextLength < 32000) return false
  const endpoints = Array.isArray(row?.supported_endpoint_types) ? row.supported_endpoint_types : []
  return endpoints.length === 0 || endpoints.includes('openai') || endpoints.includes('chat') || endpoints.includes('chat/completions')
}

function isAlborihiChatCapableModel(row: any): boolean {
  const id = modelId(row).toLowerCase()
  if (!id) return false
  const modalities = [
    ...(Array.isArray(row?.modalities) ? row.modalities : []),
    ...(Array.isArray(row?.input_modalities) ? row.input_modalities : []),
    ...(Array.isArray(row?.supported_modalities) ? row.supported_modalities : []),
    row?.architecture?.input_modalities,
    row?.architecture?.output_modalities,
    row?.architecture?.modality,
    row?.modality,
    row?.type,
  ].flat().filter(Boolean).map((v: unknown) => String(v).toLowerCase())
  const haystack = `${id} ${row?.name || ''} ${row?.owned_by || ''} ${row?.provider || ''} ${modalities.join(' ')}`.toLowerCase()
  if (/embedding|embed|moderation|guard|rerank|ocr-only|tts|stt|whisper|audio-only|image-only|video-only/.test(haystack)) return false
  const endpoints = Array.isArray(row?.supported_endpoint_types) ? row.supported_endpoint_types : []
  if (endpoints.length && !endpoints.some((endpoint: unknown) => /openai|chat|chat\/completions/i.test(String(endpoint)))) return false
  return !modalities.length || modalities.some((modality) => /text|image|vision|multimodal/.test(modality)) || /gpt|claude|gemini|grok|deepseek|qwen|llama|mistral|glm|kimi|sonar|command|nova|minimax|nemotron|phi|yi/.test(id)
}

function capabilityFromModelRow(row: any): ModelCapability {
  const contextLength = Number(row?.context_length ?? row?.contextLength ?? row?.context_window ?? row?.max_context_length ?? row?.max_tokens ?? NaN)
  // Some gateways (e.g. Coarena) declare vision only inside `capabilities`
  // ({vision: true, image_url: false, image_base64: true}) with no
  // `modalities` field. Map those flags into modalities so the vision gate
  // sees them; every existing source below keeps merging untouched.
  const capabilities = row?.capabilities
  const capsObj = capabilities && typeof capabilities === 'object' && !Array.isArray(capabilities) ? capabilities : undefined
  const boolCap = (name: string): boolean | undefined => capsObj?.[name] === true ? true : capsObj?.[name] === false ? false : undefined
  const capabilityModalities: unknown[] = Array.isArray(capabilities)
    ? capabilities
    : capsObj
      ? [
          capsObj.vision === true ? 'image' : null,
          capsObj.image_url === true ? 'image_url' : null,
          capsObj.image_base64 === true ? 'image' : null,
        ]
      : []
  const modalities = [
    ...(Array.isArray(row?.modalities) ? row.modalities : []),
    ...(Array.isArray(row?.input_modalities) ? row.input_modalities : []),
    ...(Array.isArray(row?.supported_modalities) ? row.supported_modalities : []),
    row?.architecture?.input_modalities,
    row?.architecture?.modality,
    ...capabilityModalities,
  ].flat().filter(Boolean).map((v: unknown) => String(v).toLowerCase())
  const supportedParameters = [
    ...(Array.isArray(row?.supported_parameters) ? row.supported_parameters : []),
    ...(Array.isArray(row?.supportedParameters) ? row.supportedParameters : []),
  ].map((v: unknown) => String(v))
  const modalityHaystack = modalities.join(' ').toLowerCase()
  const paramHaystack = supportedParameters.join(' ').toLowerCase()
  // Step 4 — vision is decided from provider metadata ONLY. A model named
  // `*-vision-*` with explicit text-only metadata is NOT vision-capable.
  // Name-based inference survives only as a last resort when the row
  // carries no metadata at all, and is then labelled `inferred: true`.
  const hasMetadata = modalities.length > 0 || !!capsObj || Array.isArray(capabilities)
    || row?.architecture != null || Number.isFinite(contextLength) || supportedParameters.length > 0
  const visionFromMetadata = /vision|image|multimodal|input_image|image_url/.test(modalityHaystack)
    || boolCap('vision') === true || boolCap('image_url') === true || boolCap('image_base64') === true
  let vision: boolean | undefined
  let inferred: boolean | undefined
  if (visionFromMetadata) vision = true
  else if (!hasMetadata) {
    if (/vision|image/.test(modelId(row).toLowerCase())) { vision = true; inferred = true }
  } else vision = false
  // Step 4 — further flags, each from explicit provider metadata only.
  // No name heuristic feeds these: a name is never proof of a capability.
  const maxOutputTokens = Number(row?.max_output_tokens ?? row?.max_completion_tokens ?? capsObj?.max_output_tokens ?? NaN)
  return {
    contextLength: Number.isFinite(contextLength) ? contextLength : undefined,
    vision,
    modalities,
    supportedParameters,
    family: typeof row?.family === 'string' ? row.family : undefined,
    pdf: boolCap('pdf') === true || boolCap('document') === true || /pdf|document/.test(modalityHaystack) ? true : undefined,
    ocr: boolCap('ocr') === true ? true : undefined,
    academic: boolCap('academic') === true ? true : undefined,
    extraction: boolCap('extraction') === true || boolCap('json_schema') === true || boolCap('structured_outputs') === true || boolCap('response_format') === true || /json_schema|structured_outputs|response_format|json_object/.test(paramHaystack) ? true : undefined,
    enrichment: boolCap('enrichment') === true ? true : undefined,
    audit: boolCap('audit') === true || boolCap('review') === true ? true : undefined,
    tools: boolCap('tools') === true || boolCap('function_calling') === true || supportedParameters.some((p) => /^(tools|function_calling|tool_choice)$/i.test(p)) ? true : undefined,
    voice: boolCap('voice') === true ? true : undefined,
    maxOutputTokens: Number.isFinite(maxOutputTokens) ? maxOutputTokens : undefined,
    ...catalogCost(row),
    healthFreeEvidence: healthFreeEvidenceFromCatalog(row),
    inferred,
  }
}

export function __testCapabilityFromModelRowForTests(row: any): ModelCapability {
  return capabilityFromModelRow(row)
}

function zeroish(value: unknown): boolean {
  if (value === 0) return true
  const n = Number(String(value ?? '').replace(/[^0-9.e-]/gi, ''))
  return Number.isFinite(n) && n === 0
}

const explicitlyZero = (value: unknown) => typeof value === 'number'
  ? Number.isFinite(value) && value === 0
  : typeof value === 'string' && /^(?:0+(?:\.0+)?|\.0+)(?:e[+-]?\d+)?$/i.test(value.trim())

// AUTO requires explicit evidence. Legacy name heuristics below are
// confined to catalog discovery and never authorize a completion.
function catalogCost(row: any): Pick<ModelCapability, 'costTier' | 'costEvidence'> {
  const pricing = row?.pricing ?? row?.price ?? row?.cost
  const denied = row?.free === false || row?.is_free === false
  const unverified = { costTier: 'unknown', costEvidence: 'unverified' } as const
  if (denied) return { costTier: 'paid' }
  if (pricing == null) {
    return row?.free === true || row?.is_free === true
      ? { costTier: 'free', costEvidence: 'free_flag' } : { costTier: 'unknown' }
  }
  if (typeof pricing !== 'object' || Array.isArray(pricing)) return unverified
  const input = pricing.prompt ?? pricing.input ?? pricing.prompt_tokens ?? pricing.input_tokens
  const output = pricing.completion ?? pricing.output ?? pricing.completion_tokens ?? pricing.output_tokens
  // Require both token prices and account for request or modality fees.
  const charges = [input, output, ...Object.entries(pricing).filter(([name]) => !/^(?:unit|currency|denominator|per_tokens|tokens_per_unit)$/i.test(name)).map(([,charge]) => charge)]
  const positive = (v: unknown) => (typeof v === 'number' ||
    (typeof v === 'string' && /^(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(v.trim()))) &&
    Number.isFinite(Number(v)) && Number(v) > 0
  if (charges.some(positive)) return { costTier: 'paid' }
  if (!charges.every(v => explicitlyZero(v) || positive(v))) return unverified
  return { costTier: 'free', costEvidence: 'zero_price' }
}

// The official authenticated catalog also lists presets and latest aliases.
// Their routing can change the serving model and its price, so they can
// never supply proof for themselves or their target. Recognize only these
// documented virtual identities; malformed/secret-like IDs still invalidate
// the entire observation, as do duplicates and incomplete envelopes.
function isOpenRouterVirtualCatalogRow(row: Record<string, unknown>, key: string): boolean {
  const id = row.id
  const nonsecret = (value: string) => value.length <= 181 && !value.includes(key) &&
    !value.includes('://') && !/(?:^|[:/@~])(?:sk-|AIza|gsk_|ghp_|Bearer)/i.test(value)
  if (typeof id !== 'string' || !nonsecret(id)) return false
  if (/^@preset\/[a-z0-9][a-z0-9_-]*$/i.test(id)) return true
  if (!/^~[a-z0-9][a-z0-9_.-]*\/[a-z0-9][a-z0-9_.-]*-latest$/i.test(id)) return false
  const target = row.alias_target
  if (!target || typeof target !== 'object' || Array.isArray(target) || !Object.hasOwn(target, 'slug')) return false
  const slug = (target as Record<string, unknown>).slug
  return typeof slug === 'string' && validModelName(slug) && slug.includes('/') && nonsecret(slug)
}

// OpenRouter's documented unfiltered, unpaginated GET /api/v1/models
// returns data, total_count and links.next:null. Validate unique canonical
// raw IDs *before* any projection can deduplicate or omit a nontext sibling.
function projectCompleteOpenRouterChatCost(payload: unknown, at: number, key: string): InventorySnapshot | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  const envelope = payload as Record<string, unknown>
  const data = envelope.data
  const links = envelope.links
  if (Object.keys(envelope).some(k => !['data', 'total_count', 'links'].includes(k)) ||
      !Array.isArray(data) || !Number.isSafeInteger(envelope.total_count) || envelope.total_count !== data.length ||
      !links || typeof links !== 'object' || Array.isArray(links) ||
      Object.keys(links).length !== 1 || (links as Record<string, unknown>).next !== null) return null
  const identities = new Set<string>()
  const concrete: Record<string, unknown>[] = []
  for (const item of data) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || !Object.hasOwn(item, 'id') ||
        typeof item.id !== 'string' || item.id !== item.id.trim() ||
        'model_name' in item || 'model' in item) return null
    const id = item.id.toLowerCase()
    if (identities.has(id)) return null
    identities.add(id)
    if (!validModelName(item.id)) {
      if (!isOpenRouterVirtualCatalogRow(item, key)) return null
      continue
    }
    concrete.push(item)
  }
  if (identities.size !== envelope.total_count || !concrete.length) return null
  // Complete raw coverage is separate from local text-capability filtering.
  // The inventory projector may legitimately omit a unique nontext model,
  // but its unsafe-ID/partial marker is never accepted as complete proof.
  const observed = projectInventory({ data: concrete }, at, 'OPENROUTER', [key], row => {
    const pricing = row.pricing
    if (!pricing || typeof pricing !== 'object' || Array.isArray(pricing) ||
        !Object.hasOwn(pricing, 'prompt') || !Object.hasOwn(pricing, 'completion') ||
        'price' in row || 'cost' in row) return { costTier: 'unknown' }
    return catalogCost(row)
  })
  return observed && !observed.partial ? observed : null
}

// The health button uses the same strict pricing evidence as discovery.
function healthFreeEvidenceFromCatalog(row: unknown): ModelCapability['healthFreeEvidence'] {
  const cost = catalogCost(row)
  return cost.costTier === 'free' && (cost.costEvidence === 'zero_price' || cost.costEvidence === 'free_flag') ? cost.costEvidence : undefined
}

export function __testHealthFreeEvidenceFromCatalogForTests(row: unknown) {
  return healthFreeEvidenceFromCatalog(row)
}

function strictlyFreeCustomModel(row: any, id: string): boolean {
  if (!id) return false
  // Explicit pricing always outranks free labels and model-name suffixes.
  // Reject unknown/partial prices: only declared zero input AND output is free.
  const publishedPrice = row?.pricing ?? row?.price ?? row?.cost
  if (publishedPrice !== undefined && publishedPrice !== null) {
    if (typeof publishedPrice !== 'object' || Array.isArray(publishedPrice)) return false
    const input = publishedPrice.prompt ?? publishedPrice.input ?? publishedPrice.prompt_tokens ?? publishedPrice.input_tokens
    const output = publishedPrice.completion ?? publishedPrice.output ?? publishedPrice.completion_tokens ?? publishedPrice.output_tokens
    return explicitlyZero(input) && explicitlyZero(output)
  }
  return id.endsWith(':free') || /(^|[-_/:])free($|[-_/:])/.test(id) || row?.is_free === true || row?.free === true
}

function isFreeModel(row: any, id: string): boolean {
  if (!id) return false
  if (id.endsWith(':free') || /(^|[-_/:])free($|[-_/:])/.test(id)) return true
  if (row?.is_free === true || row?.free === true) return true
  const pricing = row?.pricing || row?.price || row?.cost || {}
  const prompt = pricing.prompt ?? pricing.input ?? pricing.prompt_tokens ?? pricing.input_tokens
  const completion = pricing.completion ?? pricing.output ?? pricing.completion_tokens ?? pricing.output_tokens
  return (prompt !== undefined || completion !== undefined) && zeroish(prompt) && zeroish(completion)
}

export function __testCustomProviderFreeMetadataForTests(row: any, id: string): boolean {
  return strictlyFreeCustomModel(row, id)
}

function nvidiaModelHaystack(row: any, id: string): string {
  return `${id} ${row?.name || ''} ${row?.type || ''} ${row?.modality || ''} ${row?.task || ''} ${row?.description || ''} ${row?.owned_by || ''} ${row?.provider || ''}`.toLowerCase()
}

function explicitModelSizesB(text: string): number[] {
  const sizes: number[] = []
  const re = /(?:^|[-_/])(\d+(?:\.\d+)?)b(?=$|[-_/.])/gi
  let match: RegExpExecArray | null = null
  while ((match = re.exec(text))) {
    const value = Number(match[1])
    if (Number.isFinite(value)) sizes.push(value)
  }
  return sizes
}

function hasSmallExplicitModelSize(text: string): boolean {
  return explicitModelSizesB(text).some((size) => size < 20)
}

function isNvidiaFreeTrialTextModel(row: any, id: string): boolean {
  const haystack = nvidiaModelHaystack(row, id)
  const normalizedId = String(id || '').toLowerCase()
  if (!id || hasSmallExplicitModelSize(haystack)) return false
  if (/embed|embedding|rerank|retriev|guard|safety|reward|moderation|vision-only|\bvlm\b|\bvila\b|\bneva\b|paligemma|\bcode\b|coder|starcoder|codellama|codegemma|audio|speech|\basr\b|\btts\b|\bstt\b|translate|parse|\bocr\b|ocr-only|nv-clip|whisper/.test(haystack)) return false
  if (/\bbase\b/.test(haystack) && !/\binstruct\b/.test(haystack)) return false
  if (!NVIDIA_OPENAI_COMPAT_CALLABLE_MODEL_IDS.has(normalizedId)) return false
  if (/deepseek/.test(haystack)) return true
  if (/qwen(?:2\.5|3)/.test(haystack)) return true
  if (/llama-(?:3\.1|3\.3|4)/.test(haystack) && /\binstruct\b/.test(haystack)) return true
  if (/mistral-(?:large|medium|small-3)/.test(haystack)) return true
  if (/mixtral-8x22b/.test(haystack)) return true
  if (/gpt[-_]?oss/.test(haystack)) return true
  if (/nemotron/.test(haystack) && /(?:super|ultra)/.test(haystack)) return true
  if (/kimi|moonshot/.test(haystack)) return true
  if (/gemma-[23].*27b/.test(haystack)) return true
  if (/\bglm\b|glm[-_\d.]/.test(haystack)) return true
  if (/minimax/.test(haystack)) return true
  return false
}

function nvidiaOpenAiCompatModelRank(id: string): number {
  const n = id.toLowerCase()
  if (/deepseek.*(?:^|[-_/])v3(?:$|[-_/.\d])|deepseek[-_/]v3/.test(n)) return 1
  if (/qwen3.*235b/.test(n)) return 2
  if (/kimi|moonshot/.test(n)) return 3
  if (/gpt[-_]?oss.*120b/.test(n)) return 4
  if (/llama-3\.3.*70b/.test(n)) return 5
  if (/mistral-large/.test(n)) return 6
  if (/nemotron.*ultra/.test(n)) return 7
  if (/nemotron-3-super-120b|nemotron.*120b/.test(n)) return 8
  if (/llama-3\.3.*nemotron-super/.test(n)) return 9
  if (/nemotron.*super/.test(n)) return 10
  if (/gpt[-_]?oss.*20b/.test(n)) return 19
  return 20 + academicModelRank(id)
}

function nvidiaDiscoveredTextModelsFromRows(rows: any[]): string[] {
  return rows
    .filter((m) => m?.online !== false)
    .filter(isTextLikeModel)
    .map((m) => ({ raw: m, id: normalizeFreeModelName('OPENAI_COMPAT', modelId(m)) }))
    .filter(({ raw, id }) => validModelName(id) && isNvidiaFreeTrialTextModel(raw, id))
    .sort((a, b) => nvidiaOpenAiCompatModelRank(a.id) - nvidiaOpenAiCompatModelRank(b.id) || a.id.localeCompare(b.id))
    .map(({ id }) => id)
}

function nvidiaModelsAfterDiscovery(discovered: string[], staticDefaults: string[], discoveryOk: boolean): string[] {
  return discoveryOk ? discovered : (discovered.length ? discovered : staticDefaults)
}

export function __testNvidiaStaticIntersectionForTests(discovered: string[], discoveryOk = true): string[] {
  return nvidiaModelsAfterDiscovery(discovered, NVIDIA_OPENAI_COMPAT_TEXT_MODELS, discoveryOk)
}

export function __testFilterNvidiaFreeTrialTextModelsForTests(rows: any[]): string[] {
  return nvidiaDiscoveredTextModelsFromRows(rows)
}

function isStrongTopToolsTextModel(row: any, id: string): boolean {
  const haystack = `${id} ${row?.name || ''} ${row?.owned_by || ''} ${row?.provider || ''}`.toLowerCase()
  if (/embedding|moderation|rerank|whisper|tts|stt|audio|image|vision|dall|sdxl|stable-diffusion/.test(haystack)) return false
  return /gpt|claude|gemini|grok|deepseek|qwen|llama|mistral|mixtral|glm|kimi|command|nova|sonar|minimax|nemotron|yi-|phi-4|openai|anthropic|google|x-ai|cohere/.test(haystack)
}

function topToolsModelRank(id: string): number {
  const n = id.toLowerCase()
  if (/gpt-5|claude-opus|gemini-3|grok-4/.test(n)) return 1
  if (/gpt-4|claude-sonnet|gemini-2\.5|deepseek|qwen|llama-4|glm-5|kimi/.test(n)) return 2
  if (/mistral|mixtral|llama-3|command|nova|sonar|minimax|nemotron/.test(n)) return 3
  return 9
}

function rowsFromModelPayload(data: any): any[] {
  if (Array.isArray(data?.models)) return data.models
  if (Array.isArray(data?.data)) return data.data
  if (Array.isArray(data?.results)) return data.results
  if (Array.isArray(data)) return data
  return []
}

function normalizeFreeModelName(provider: ConcreteProvider, name: string): string {
  if (provider === 'UNOROUTER' && name && !name.endsWith(':free')) return `${name}:free`
  return name
}

// Step 3 — per-provider discovery adapters for the OpenAI-compatible
// family. A future provider is added by ONE row here, not a new `if`
// branch in liveFreeModels / fetchOpenAiCompatibleFreeModels.
// - kind 'openai-compat': the provider publishes a `/models` catalog.
// - kind 'static': the provider publishes NO /models endpoint — the
//   curated static list IS the catalog (Cloudflare Workers AI: only
//   /v1/chat/completions and /v1/embeddings exist).
// - freeFilter: which catalog filter applies (the old inline if-chain,
//   moved here verbatim). 'generic' = isFreeModel; 'nvidia' resolves at
//   call time from the base URL (Nvidia trial catalog vs plain compat).
// - timeoutMs: per-provider /models timeout override; unset inherits
//   aiDiscoveryTimeoutMs() (5 s default, AI_DISCOVERY_TIMEOUT_MS env).
export type DiscoveryFreeFilter = 'generic' | 'alborihi' | 'oxion' | 'toptools' | 'nvidia' | 'strict-free'
export interface DiscoveryAdapter {
  provider: string
  kind: 'openai-compat' | 'static'
  freeFilter: DiscoveryFreeFilter
  timeoutMs?: number
}
export const DISCOVERY_ADAPTERS: Record<string, DiscoveryAdapter> = {
  ZAI: { provider: 'ZAI', kind: 'openai-compat', freeFilter: 'generic' },
  CLOUDFLARE: { provider: 'CLOUDFLARE', kind: 'static', freeFilter: 'generic' },
  OXION: { provider: 'OXION', kind: 'openai-compat', freeFilter: 'oxion' },
  TOPTOOLS: { provider: 'TOPTOOLS', kind: 'openai-compat', freeFilter: 'toptools' },
  DEEPINFRA: { provider: 'DEEPINFRA', kind: 'openai-compat', freeFilter: 'generic' },
  TOGETHER: { provider: 'TOGETHER', kind: 'openai-compat', freeFilter: 'generic' },
  RELAYROUTER: { provider: 'RELAYROUTER', kind: 'openai-compat', freeFilter: 'generic' },
  OPENROUTER: { provider: 'OPENROUTER', kind: 'openai-compat', freeFilter: 'generic' },
  ALBORIHI: { provider: 'ALBORIHI', kind: 'openai-compat', freeFilter: 'alborihi' },
  OPENAI_COMPAT: { provider: 'OPENAI_COMPAT', kind: 'openai-compat', freeFilter: 'nvidia' },
}

export function discoveryAdapterFor(provider: string): DiscoveryAdapter | null {
  return DISCOVERY_ADAPTERS[String(provider || '').toUpperCase()] || null
}

export function __testDiscoveryAdapterForTests(provider: string): DiscoveryAdapter | null {
  return discoveryAdapterFor(provider)
}

export function __testGenericDiscoveryProvidersForTests(): string[] {
  return Object.keys(DISCOVERY_ADAPTERS)
}

// Shared /models fetch for the OpenAI-compatible family: returns the raw
// text-like catalog rows WITHOUT any free filter. The free catalog
// (fetchOpenAiCompatibleFreeModels) and the full discovered catalog used by
// the provider health check (textAiDiscoveredModelsForProvider) both read
// from here, so a provider whose models carry no free marking is still
// discoverable for diagnostics — the free filter only ever narrows routing.
async function fetchOpenAiCompatibleModelRows(provider: ConcreteProvider, baseUrl: string, key?: string, timeoutMs?: number, observeInventory?: InventoryObserver): Promise<{ rows: Array<{ raw: any; id: string }>; sourceCount: number; ok: boolean; status?: number }> {
  const normalizedBaseUrl = provider === 'OPENAI_COMPAT'
    ? normalizeOpenAiCompatibleBaseUrl(baseUrl)
    : (baseUrl || '').replace(/\/$/, '')
  if (!normalizedBaseUrl) return { rows: [], sourceCount: 0, ok: false }
  try {
    if (isCustomTextAiProviderId(provider)) await assertPublicCustomTextAiUrl(normalizedBaseUrl)
    const response = await fetchWithTimeout(provider, `${normalizedBaseUrl}/models`, {
      cache: 'no-store',
      ...(isCustomTextAiProviderId(provider) ? { redirect: 'error' as const } : {}),
      headers: key ? { Authorization: `Bearer ${key}` } : undefined,
    }, timeoutMs ?? aiDiscoveryTimeoutMs())
    // Step 3 — a non-2xx /models answer is a FAILED refresh, not an empty
    // catalog. Callers must keep the last good catalog (transient rule);
    // only `ok: true` may feed retirement detection.
    if (!response.ok) return { rows: [], sourceCount: 0, ok: false, status: response.status }
    const data = await response.json()
    const sourceRows = rowsFromModelPayload(data)
    // A successful HTTP status is not proof of a valid catalog. Preserve the
    // prior execution and retirement state on malformed/error responses.
    // Explicit empty arrays are still valid observations.
    const knownEnvelope = Array.isArray(data) || Array.isArray(data?.models) ||
      Array.isArray(data?.data) || Array.isArray(data?.results)
    const reportsError = Boolean(data?.error) || data?.success === false || data?.ok === false ||
      (Array.isArray(data?.errors) ? data.errors.length > 0 : Boolean(data?.errors)) ||
      /^(error|failed|failure)$/i.test(String(data?.status)) || Number(data?.status) >= 400
    if (!knownEnvelope || reportsError || sourceRows.some(row => {
      const id = row?.id || row?.model_name || row?.model || row?.name
      return typeof id !== 'string' || !id.trim() || /[\x00-\x1f\x7f]/.test(id) || /\s/.test(id.trim())
    })) return { rows: [], sourceCount: 0, ok: false }
    // Vendor-specific IDs may be valid catalog rows yet unsupported by our
    // existing executable-name filter. Do not hide supported siblings, but
    // do not erase the last good pool if no nonempty row can be recognized.
    if (sourceRows.length && !sourceRows.some(row => validModelName(normalizeFreeModelName(provider, modelId(row))))) {
      return { rows: [], sourceCount: 0, ok: false }
    }
    observeInventory?.(data, response.redirected)
    return {
      sourceCount: sourceRows.length,
      ok: true,
      status: response.status,
      rows: sourceRows
        .filter((m) => m?.online !== false)
        .filter((m) => provider === 'ALBORIHI' ? isAlborihiChatCapableModel(m) : isTextLikeModel(m))
        .map((m) => ({ raw: m, id: normalizeFreeModelName(provider, modelId(m)) }))
        .filter(({ id }) => validModelName(id)),
    }
  } catch {
    return { rows: [], sourceCount: 0, ok: false }
  }
}

type AutoCatalogObserver = (id: string, raw: Record<string, unknown>) => void

async function fetchOpenAiCompatibleFreeModels(provider: ConcreteProvider, baseUrl: string, key?: string, allowPaid = false, observe?: AutoCatalogObserver, capture?: HealthCatalogCapture, observeInventory?: InventoryObserver): Promise<{ models: string[]; discoveryOk: boolean; sourceCount: number; lastError?: string }> {
  const normalizedBaseUrl = provider === 'OPENAI_COMPAT'
    ? normalizeOpenAiCompatibleBaseUrl(baseUrl)
    : (baseUrl || '').replace(/\/$/, '')
  if (!normalizedBaseUrl) return { models: [], discoveryOk: false, sourceCount: 0, lastError: 'DISCOVERY_NO_BASE_URL' }
  const nvidiaCompat = provider === 'OPENAI_COMPAT' && isNvidiaOpenAiCompatibleBaseUrl(normalizedBaseUrl)
  const adapter = discoveryAdapterFor(provider)
  const timeoutMs = adapter?.timeoutMs
  try {
    const { rows: sourceRows, sourceCount, ok, status } = await fetchOpenAiCompatibleModelRows(provider, baseUrl, key, timeoutMs, observeInventory)
    // Transient failure: do NOT touch the cache — liveFreeModels keeps the
    // last good catalog and records discoveryOk:false + lastError.
    if (!ok) return { models: [], discoveryOk: false, sourceCount, lastError: `DISCOVERY_HTTP_${status || 'ERROR'}` }
    if (observe && !nvidiaCompat && (adapter?.freeFilter === 'generic' || provider === 'OPENAI_COMPAT')) {
      for (const { raw, id } of sourceRows) observe(id, raw)
    }
    const rows = sourceRows
      .filter(({ raw, id }) => (
        // A custom provider the admin explicitly marked as allowing paid
        // models behaves like Oxion: every text-like catalog model is a
        // candidate, billed to the admin's own subscription with the provider.
        allowPaid
          ? true
          : provider === 'ALBORIHI'
            ? true
            : provider === 'OXION'
              // Oxion is a paid-plan gateway: the account key itself defines
              // access, so every text-like catalog model is a candidate (the
              // free-model marker check below would drop the whole catalog).
              ? true
              : provider === 'TOPTOOLS'
                ? isStrongTopToolsTextModel(raw, id)
                : nvidiaCompat
                  ? isNvidiaFreeTrialTextModel(raw, id)
                  : isCustomTextAiProviderId(provider) ? strictlyFreeCustomModel(raw, id) : isFreeModel(raw, id)
      ))
    const orderedRows = provider === 'TOPTOOLS'
      ? rows.sort((a, b) => topToolsModelRank(a.id) - topToolsModelRank(b.id) || a.id.localeCompare(b.id))
      : nvidiaCompat
        ? rows.sort((a, b) => nvidiaOpenAiCompatModelRank(a.id) - nvidiaOpenAiCompatModelRank(b.id) || a.id.localeCompare(b.id))
        : rows
    const models = orderedRows.map(({ id }) => id)
    const capabilities = Object.fromEntries(orderedRows.map(({ raw, id }) => [id, capabilityFromModelRow(raw)]))
    const paidModels = [...new Set(sourceRows.filter(({raw}) => catalogCost(raw).costTier === 'paid').map(({id}) => id))]
    const observed = { at: Date.now(), models, capabilities, paidModels, discoveryOk: true, sourceCount: nvidiaCompat ? sourceCount : undefined }
    freeModelsCache.set(cacheKeyForFreeModels(provider, normalizedBaseUrl, key), observed)
    capture?.({ ...observed, capabilities: Object.fromEntries(sourceRows.map(({ raw, id }) => [id, capabilityFromModelRow(raw)])) })
    return { models, discoveryOk: true, sourceCount }
  } catch {
    return { models: [], discoveryOk: false, sourceCount: 0, lastError: 'DISCOVERY_ERROR' }
  }
}

export async function __testDiscoverOpenAiCompatibleFreeModelsForTests(baseUrl: string, key?: string): Promise<string[]> {
  return (await fetchOpenAiCompatibleFreeModels('OPENAI_COMPAT', baseUrl, key)).models
}

export async function __testDiscoverAlborihiModelsForTests(baseUrl = ALBORIHI_DEFAULT_BASE_URL, key?: string): Promise<string[]> {
  return (await fetchOpenAiCompatibleFreeModels('ALBORIHI', baseUrl, key)).models
}

export function __testNormalizeOpenAiCompatibleBaseUrlForTests(baseUrl: string): string {
  return normalizeOpenAiCompatibleBaseUrl(baseUrl)
}

function isGroqTextChatModel(row: any): boolean {
  const id = modelId(row).toLowerCase()
  const haystack = `${id} ${row?.type || ''} ${row?.owned_by || ''} ${row?.object || ''}`.toLowerCase()
  if (!id) return false
  if (/whisper|tts|orpheus|playai|guard|compound|embed|embedding|audio|speech|image|vision|moderation|rerank|transcribe|stt/.test(haystack)) return false
  return true
}

async function fetchGroqTextModels(baseUrl: string, key?: string, capture?: HealthCatalogCapture, observeInventory?: InventoryObserver): Promise<string[]> {
  if (!baseUrl) return []
  try {
    const response = await fetchWithTimeout('GROQ', `${baseUrl.replace(/\/$/, '')}/models`, {
      cache: 'no-store',
      headers: key ? { Authorization: `Bearer ${key}` } : undefined,
    }, aiDiscoveryTimeoutMs())
    if (!response.ok) return []
    const data = await response.json().catch(() => ({}))
    observeInventory?.(data)
    const rows = rowsFromModelPayload(data)
      .filter((m) => m?.online !== false)
      .filter(isGroqTextChatModel)
      .map((m) => ({ raw: m, id: modelId(m) }))
      .filter(({ id }) => validModelName(id))
    const models = rows.map(({ id }) => id)
    const capabilities = Object.fromEntries(rows.map(({ raw, id }) => [id, capabilityFromModelRow(raw)]))
    const observed = { at: Date.now(), models, capabilities }
    freeModelsCache.set(cacheKeyForFreeModels('GROQ', baseUrl, key), observed)
    capture?.(observed)
    console.info('[text-ai-router] groq models discovered', { count: models.length })
    return models
  } catch {
    return []
  }
}

export async function __testDiscoverGroqTextModelsForTests(baseUrl: string, key?: string): Promise<string[]> {
  return fetchGroqTextModels(baseUrl, key)
}

export async function __testGroqTextModelsWithFallbackForTests(baseUrl: string, key?: string): Promise<string[]> {
  const models = await fetchGroqTextModels(baseUrl, key)
  return models.length ? models : GROQ_TEXT_MODELS
}

// Mistral's /models lists the whole catalog, including non-chat models
// (embed, moderation, OCR, voice) that have no chat completions endpoint.
// The chat-family allowlist below keeps discovery to chat models only;
// pricing is deliberately NOT filtered, because the Mistral free plan is
// credit-based rather than price-zero.
const MISTRAL_CHAT_MODEL_PATTERN = /^(mistral-(large|medium|small)|codestral|ministral|open-mistral|open-mixtral)/

async function fetchMistralTextModels(baseUrl: string, key?: string, capture?: HealthCatalogCapture, observeInventory?: InventoryObserver): Promise<string[]> {
  if (!baseUrl) return []
  try {
    const response = await fetchWithTimeout('MISTRAL', `${baseUrl.replace(/\/$/, '')}/models`, {
      cache: 'no-store',
      headers: key ? { Authorization: `Bearer ${key}` } : undefined,
    }, aiDiscoveryTimeoutMs())
    if (!response.ok) return []
    const data = await response.json().catch(() => ({}))
    observeInventory?.(data)
    const rows = rowsFromModelPayload(data)
      .filter((m) => m?.online !== false)
      .filter(isTextLikeModel)
      .filter((m) => MISTRAL_CHAT_MODEL_PATTERN.test(modelId(m).toLowerCase()))
      .map((m) => ({ raw: m, id: modelId(m) }))
      .filter(({ id }) => validModelName(id))
    const models = rows.map(({ id }) => id)
    const capabilities = Object.fromEntries(rows.map(({ raw, id }) => [id, capabilityFromModelRow(raw)]))
    const observed = { at: Date.now(), models, capabilities, discoveryOk: true }
    freeModelsCache.set(cacheKeyForFreeModels('MISTRAL', baseUrl, key), observed)
    capture?.(observed)
    console.info('[text-ai-router] mistral models discovered', { count: models.length })
    return models
  } catch {
    return []
  }
}

export async function __testDiscoverMistralTextModelsForTests(baseUrl: string, key?: string): Promise<string[]> {
  return fetchMistralTextModels(baseUrl, key)
}

// APInex /v1/models lists the whole catalog, and its FREE group mixes 9
// subscription-only models under the same FREE tag (verified on the live
// models page 2026-10-28), so discovery keeps only free/ IDs that are NOT
// in the subscription-only blocklist below. New genuinely-free models then
// appear automatically; a future subscription-only model needs a blocklist
// update here. The static APINEX_TEXT_MODELS list stays as the fallback
// when discovery fails or returns nothing.
const APINEX_SUBSCRIPTION_ONLY_MODELS = new Set([
  'free/minimax-m3',
  'free/qwen-3.8-max',
  'free/deepseek-v4-flash-0731',
  'free/mimo-v2.6-flash',
  'free/claude-sonnet-4.6',
  'free/hy4',
  'free/claude-opus-4.6',
  'free/gemini-3.1-pro',
  'free/kimi-k2.8',
])

async function fetchApinexTextModels(baseUrl: string, key?: string, observe?: AutoCatalogObserver, capture?: HealthCatalogCapture, observeInventory?: InventoryObserver): Promise<string[]> {
  if (!baseUrl) return []
  try {
    const response = await fetchWithTimeout('APINEX', `${baseUrl.replace(/\/$/, '')}/models`, {
      cache: 'no-store',
      headers: key ? { Authorization: `Bearer ${key}` } : undefined,
    }, aiDiscoveryTimeoutMs())
    if (!response.ok) return []
    const data = await response.json().catch(() => ({}))
    observeInventory?.(data)
    const sourceRows = rowsFromModelPayload(data)
      .filter((m) => m?.online !== false)
      .filter(isTextLikeModel)
      .map((m) => ({ raw: m, id: modelId(m) }))
      .filter(({ id }) => validModelName(id))
    const rows = sourceRows.filter(({ id }) => !APINEX_SUBSCRIPTION_ONLY_MODELS.has(id.toLowerCase()))
      .filter(({ id, raw }) => {
        observe?.(id, raw)
        return id.toLowerCase().startsWith('free/')
      })
    const models = rows.map(({ id }) => id)
    const capabilities = Object.fromEntries(rows.map(({ raw, id }) => [id, capabilityFromModelRow(raw)]))
    const paidModels = [...new Set(sourceRows.filter(({raw,id}) => catalogCost(raw).costTier === 'paid' || APINEX_SUBSCRIPTION_ONLY_MODELS.has(id.toLowerCase())).map(({id}) => id))]
    const observed = { at: Date.now(), models, capabilities, paidModels, discoveryOk: true }
    freeModelsCache.set(cacheKeyForFreeModels('APINEX', baseUrl, key), observed)
    capture?.(observed)
    console.info('[text-ai-router] apinex models discovered', { count: models.length })
    return models
  } catch {
    return []
  }
}

export async function __testDiscoverApinexTextModelsForTests(baseUrl: string, key?: string): Promise<string[]> {
  return fetchApinexTextModels(baseUrl, key)
}

// Native first-party discovery (Haris's «كل النماذج تحدث تلقائيا», 2026-10-30):
// GEMINI / OPENAI / ANTHROPIC were the last providers whose candidate pools
// came only from the coded static lists. Each now reads its own live catalog
// through the same cache as the gateways; the static list stays as the
// fallback when discovery fails or returns nothing (modelFallbacks).
async function fetchGeminiTextModels(key?: string, capture?: HealthCatalogCapture, observeInventory?: InventoryObserver): Promise<string[]> {
  if (!key) return []
  try {
    const response = await fetchWithTimeout('GEMINI', `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`, {
      cache: 'no-store',
    }, aiDiscoveryTimeoutMs())
    if (!response.ok) return []
    const data = await response.json().catch(() => ({}))
    observeInventory?.(data)
    const rows = rowsFromModelPayload(data)
      .filter((m) => !Array.isArray(m?.supportedGenerationMethods) || m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => ({ raw: m, id: modelId(m).replace(/^models\//, '') }))
      .filter(({ id }) => validModelName(id) && isTextLikeModel({ id }))
    const models = rows.map(({ id }) => id)
    const capabilities = Object.fromEntries(rows.map(({ raw, id }) => [id, capabilityFromModelRow(raw)]))
    const observed = { at: Date.now(), models, capabilities, discoveryOk: true }
    freeModelsCache.set(cacheKeyForFreeModels('GEMINI', '', key), observed)
    capture?.(observed)
    console.info('[text-ai-router] gemini models discovered', { count: models.length })
    return models
  } catch {
    return []
  }
}

export async function __testDiscoverGeminiTextModelsForTests(key?: string): Promise<string[]> {
  return fetchGeminiTextModels(key)
}

async function fetchAnthropicTextModels(key?: string, capture?: HealthCatalogCapture, observeInventory?: InventoryObserver): Promise<string[]> {
  if (!key) return []
  try {
    const response = await fetchWithTimeout('ANTHROPIC', 'https://api.anthropic.com/v1/models?limit=100', {
      cache: 'no-store',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    }, aiDiscoveryTimeoutMs())
    if (!response.ok) return []
    const data = await response.json().catch(() => ({}))
    observeInventory?.(data)
    const rows = rowsFromModelPayload(data)
      .map((m) => ({ raw: m, id: modelId(m) }))
      .filter(({ id }) => validModelName(id) && isTextLikeModel({ id }))
    const models = rows.map(({ id }) => id)
    const capabilities = Object.fromEntries(rows.map(({ raw, id }) => [id, capabilityFromModelRow(raw)]))
    const observed = { at: Date.now(), models, capabilities, discoveryOk: true }
    freeModelsCache.set(cacheKeyForFreeModels('ANTHROPIC', '', key), observed)
    capture?.(observed)
    console.info('[text-ai-router] anthropic models discovered', { count: models.length })
    return models
  } catch {
    return []
  }
}

export async function __testDiscoverAnthropicTextModelsForTests(key?: string): Promise<string[]> {
  return fetchAnthropicTextModels(key)
}

// OpenAI's /models returns every artifact on the account (fine-tunes, audio,
// realtime, search, legacy completions). Discovery keeps only first-party
// chat families and drops fine-tunes and non-chat variants explicitly; the
// shared text-like filter and the health ordering do the rest.
async function fetchOpenAiTextModels(baseUrl: string, key?: string, capture?: HealthCatalogCapture, observeInventory?: InventoryObserver): Promise<string[]> {
  if (!baseUrl) return []
  try {
    const response = await fetchWithTimeout('OPENAI', `${baseUrl.replace(/\/$/, '')}/models`, {
      cache: 'no-store',
      headers: key ? { Authorization: `Bearer ${key}` } : undefined,
    }, aiDiscoveryTimeoutMs())
    if (!response.ok) return []
    const data = await response.json().catch(() => ({}))
    observeInventory?.(data)
    const rows = rowsFromModelPayload(data)
      .map((m) => ({ raw: m, id: modelId(m) }))
      .filter(({ id }) => validModelName(id) && isTextLikeModel({ id }))
      .filter(({ id }) => /^(gpt-|o\d|chatgpt-)/i.test(id))
      .filter(({ id }) => !/^ft:/i.test(id) && !/audio|realtime|image|tts|transcribe|search|instruct/i.test(id))
    const models = rows.map(({ id }) => id)
    const capabilities = Object.fromEntries(rows.map(({ raw, id }) => [id, capabilityFromModelRow(raw)]))
    const observed = { at: Date.now(), models, capabilities, discoveryOk: true }
    freeModelsCache.set(cacheKeyForFreeModels('OPENAI', baseUrl, key), observed)
    capture?.(observed)
    console.info('[text-ai-router] openai models discovered', { count: models.length })
    return models
  } catch {
    return []
  }
}

export async function __testDiscoverOpenAiTextModelsForTests(baseUrl: string, key?: string): Promise<string[]> {
  return fetchOpenAiTextModels(baseUrl, key)
}

function freeModelsMemoryCacheMs(provider: ConcreteProvider): number {
  return provider === 'ALBORIHI' ? ALBORIHI_MODEL_DISCOVERY_CACHE_MS : 30 * 60 * 1000
}

function freeModelsPersistentCacheMs(provider: ConcreteProvider): number {
  return isCustomTextAiProviderId(provider) ? 30 * 60 * 1000 : provider === 'ALBORIHI' ? ALBORIHI_MODEL_DISCOVERY_CACHE_MS : 24 * 60 * 60 * 1000
}

// Discovery is background traffic: it must never spend a request on a key the
// router itself is avoiding. A key is skipped while ANY cooldown covers it —
// key-level or model-level, in memory or persisted — or while it is marked
// no-balance. When every key is cooling, the first key is used anyway
// (discovery is best-effort and the static list covers a failure), mirroring
// candidateKeys' fallback.
async function discoveryKey(provider: ConcreteProvider, s: Settings, preserveDbError = false): Promise<string> {
  const keys = providerKeys(s, provider)
  if (keys.length <= 1) return keys[0] || ''
  const persistent = await loadPersistentCooldowns(preserveDbError)
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index]
    if (activeMemoryCooldown(provider, key)) continue
    const modelPrefix = `${cooldownId(provider, key)}:`
    let memoryModelCooling = false
    for (const [id, item] of cooldowns) {
      if (id.startsWith(modelPrefix) && item.until > Date.now()) { memoryModelCooling = true; break }
    }
    if (memoryModelCooling) continue
    if (persistentKeyCooldown(persistent, provider, index + 1, key)) continue
    if (isPersistentNoBalance(persistent, provider, index + 1, key)) continue
    const persistentPrefix = `${persistentCooldownKey(provider, index + 1)}:`
    if (Object.entries(persistent).some(([name, value]) => name.startsWith(persistentPrefix) && cooldownForKey(value, key))) continue
    return key
  }
  return keys[0]
}

async function liveFreeModels(provider: ConcreteProvider, s: Settings, opts?: { forceRefresh?: boolean; observe?: AutoCatalogObserver; preserveDbError?: boolean; awaitInventory?: boolean; recordExistingChatCost?: boolean; healthDiscovery?: { key: string; capture: HealthCatalogCapture; onInventorySave?: (pending: Promise<boolean>) => void } }): Promise<string[]> {
  const baseUrl = baseFor(s, provider)
  const key = opts?.healthDiscovery?.key ?? await discoveryKey(provider, s, opts?.preserveDbError)
  const capture = opts?.healthDiscovery?.capture
  const cacheKey = cacheKeyForFreeModels(provider, baseUrl, key)
  const now = Date.now()
  const cached = freeModelsCache.get(cacheKey)
  if (cached && !opts?.forceRefresh && now - cached.at < freeModelsMemoryCacheMs(provider)) return cached.models
  // Previous persistent catalog (stale or absent): the transient-failure
  // rule and the retirement reconciler both read from it. It is captured
  // BEFORE the fetch so a failed fetch can restore it verbatim.
  let previous: FreeModelsCacheEntry | null = null
  try {
    const persisted = (await settingStore().read([persistentModelsCacheKey(cacheKey)]))[persistentModelsCacheKey(cacheKey)]
    const parsed = persisted ? JSON.parse(persisted) : null
    if (parsed && typeof parsed === 'object') {
      previous = {
        at: Number(parsed.at || 0) || now,
        models: Array.isArray(parsed.models) ? parsed.models.map(String).filter(validModelName) : [],
        capabilities: parsed.capabilities && typeof parsed.capabilities === 'object' ? parsed.capabilities as Record<string, ModelCapability> : undefined,
        paidModels: Array.isArray(parsed.paidModels) ? parsed.paidModels.filter((id: unknown): id is string => typeof id === 'string' && validModelName(id)) : undefined,
        discoveryOk: parsed.discoveryOk === true,
        sourceCount: Number.isFinite(Number(parsed.sourceCount ?? parsed.discoveredCount)) ? Number(parsed.sourceCount ?? parsed.discoveredCount) : undefined,
        discoveredAt: Number.isFinite(Number(parsed.discoveredAt)) ? Number(parsed.discoveredAt) : undefined,
        lastError: typeof parsed.lastError === 'string' ? parsed.lastError : undefined,
        retired: Array.isArray(parsed.retired) ? parsed.retired.map(String) : undefined,
        renamed: parsed.renamed && typeof parsed.renamed === 'object' ? parsed.renamed as Record<string, string> : undefined,
        missedCounts: parsed.missedCounts && typeof parsed.missedCounts === 'object' ? parsed.missedCounts as Record<string, number> : undefined,
      }
      if (Array.isArray(parsed?.models) && Number(parsed.at || 0) > 0 && now - Number(parsed.at) < freeModelsPersistentCacheMs(provider) && !opts?.forceRefresh) {
        const models = previous.models
        freeModelsCache.set(cacheKey, { ...previous, at: now, discoveryOk: previous.discoveryOk === true || models.length > 0 })
        return models
      }
    }
  } catch (error) {
    // A checkpointed job must not lose its reconciliation baseline to a
    // classified connection error and call that a failed discovery.
    rethrowDbConnectionIfPreserved(error, opts?.preserveDbError === true)
    // Otherwise the persistent model discovery cache is best-effort.
  }

  const inventoryObservation: { snapshot?: InventorySnapshot | null } = {}
  let authenticatedChatCost: InventorySnapshot | null = null
  const observeInventory: InventoryObserver = (payload, redirected) => {
    try {
      // Only the existing administrator-requested official OpenRouter GET,
      // with its exact single configured credential and no redirect.
      if (opts?.recordExistingChatCost && provider === 'OPENROUTER' && s.autoMode &&
          baseUrl === 'https://openrouter.ai/api/v1' && redirected === false && key &&
          providerKeys(s, provider).length === 1 && providerKeys(s, provider)[0] === key) {
        authenticatedChatCost = projectCompleteOpenRouterChatCost(payload, now, key)
      }
    } catch { /* no price proof from an invalid catalog */ }
    // The existing diagnostic inventory is independent; keep its behavior
    // even when the stricter CHAT observation refuses ambiguous evidence.
    try { if (key) inventoryObservation.snapshot = projectInventory(payload, now, provider, providerKeys(s, provider), catalogCost) } catch { /* diagnostic only */ }
  }
  let models: string[] = []
  // Did this refresh SUCCEED? Dedicated fetchers only write the in-memory
  // cache on HTTP success (they return [] without touching it on !ok /
  // exception), so a fresh cache entry is the success signal for them.
  // The generic branch reports ok explicitly. A failed refresh is NOT an
  // empty catalog — see the transient rule below.
  let genericResult: { discoveryOk: boolean; lastError?: string } | null = null
  if (provider === 'UNOROUTER') {
    const root = apiRootFromBase(s.unorouterBaseUrl, 'https://api.unorouter.com/v1')
    try {
      const response = await fetchWithTimeout(provider, `${root}/api/pricing/catalog`, { cache: 'no-store' }, aiDiscoveryTimeoutMs())
      const data: any = await response.json().catch(() => ({}))
      if (response.ok) observeInventory(data)
      const rows = rowsFromModelPayload(data)
        .filter((m) => m?.online !== false)
        .filter(isTextLikeModel)
        .map((m) => ({ raw: m, id: normalizeFreeModelName(provider, modelId(m)) }))
        .filter(({ id }) => validModelName(id))
        .filter(({ id, raw }) => {
          if (response.ok) opts?.observe?.(id, raw)
          return raw?.is_free === true
        })
      models = rows.map(({ id }) => id)
      freeModelsCache.set(cacheKey, { at: now, models, capabilities: Object.fromEntries(rows.map(({ raw, id }) => [id, capabilityFromModelRow(raw)])) })
    } catch {
      models = []
    }
  } else if (provider === 'GEMINI') {
    models = await fetchGeminiTextModels(key, capture, observeInventory)
  } else if (provider === 'ANTHROPIC') {
    models = await fetchAnthropicTextModels(key, capture, observeInventory)
  } else if (provider === 'OPENAI') {
    models = await fetchOpenAiTextModels(baseUrl, key, capture, observeInventory)
  } else if (provider === 'GROQ') {
    models = await fetchGroqTextModels(baseUrl, key, capture, observeInventory)
  } else if (provider === 'MISTRAL') {
    models = await fetchMistralTextModels(baseUrl, key, capture, observeInventory)
  } else if (provider === 'APINEX') {
    models = await fetchApinexTextModels(baseUrl, key, opts?.observe, capture, observeInventory)
  } else if (isCustomTextAiProviderId(provider) || discoveryAdapterFor(provider)) {
    const adapter = discoveryAdapterFor(provider)
    if (adapter?.kind === 'static') {
      // Cloudflare Workers AI publishes no /models endpoint: the curated
      // list supplies callable candidates without a remote discovery result.
      models = staticTextModelsForProvider(provider, s)
      freeModelsCache.set(cacheKey, { at: now, models, capabilities: {}, discoveryOk: true, sourceCount: 0 })
    } else {
      const allowPaid = isCustomTextAiProviderId(provider) && s.customProviders?.some((entry) => entry.id === provider && entry.allowPaid === true)
      const result = await fetchOpenAiCompatibleFreeModels(provider, baseUrl, key, allowPaid, opts?.observe, capture, observeInventory)
      genericResult = result
      models = result.models
    }
  }

  models = [...new Set(models)]
  const cachedWithCapabilities = freeModelsCache.get(cacheKey)
  const capabilities = cachedWithCapabilities?.capabilities
  const paidModels = cachedWithCapabilities?.paidModels
  const sourceCount = cachedWithCapabilities?.sourceCount
  const fetchSucceeded = genericResult !== null
    ? genericResult.discoveryOk === true
    : (cachedWithCapabilities !== undefined && cachedWithCapabilities.at >= now)
  if (fetchSucceeded && authenticatedChatCost) {
    // Pricing is not task readiness. Apply the one observed response only
    // to existing CHAT rows; neither discover new candidates nor re-rank.
    const observation: InventorySnapshot = authenticatedChatCost
    const scope = pricingObservationScope(s, provider)
    const modelCounts = new Map<string, number>()
    for (const item of observation.models) modelCounts.set(item.model.toLowerCase(), (modelCounts.get(item.model.toLowerCase()) || 0) + 1)
    const observedModels = observation.models.filter(item => item.available !== false &&
      modelCounts.get(item.model.toLowerCase()) === 1 && item.price === 'free' && item.evidence === 'zero_price').map(item => item.model)
    if (scope && observedModels.length) {
      await (await import('./ai-auto-refresh')).persistExistingChatZeroPrice({
        store: settingStore(), provider, scope, observedAt: observation.observedAt, models: observedModels,
        currentModels: async () => {
          const active = await settings(true, true)
          const keys = providerKeys(active, provider)
          if (!active.autoMode || baseFor(active, provider) !== baseUrl || keys.length !== 1 || keys[0] !== key ||
              pricingObservationScope(active, provider) !== scope) return null
          return new Set(observedModels.filter(model => autoCostTier({ provider, model, costTier: 'free', costEvidence: 'zero_price' },
            active.providerTiers[provider], active.autoPaidModels, active.autoCompatTier) === 'free'))
        },
      }).catch(() => {}) // the legacy diagnostic refresh remains best-effort
    }
  }
  if (inventoryObservation.snapshot && fetchSucceeded && key) {
    const pending = persistInventory(settingStore(), inventorySettingKey(provider, baseUrl, key), inventoryObservation.snapshot)
    if (opts?.healthDiscovery) opts.healthDiscovery.onInventorySave?.(pending)
    else if (opts?.awaitInventory) await settleInventory([pending], Date.now() + 1000)
  }
  const discoveredAt = previous?.discoveredAt ?? (models.length ? now : undefined)
  let discoveryOk: boolean | undefined
  let lastError: string | undefined
  let retired = previous?.retired
  let renamed = previous?.renamed
  let missedCounts = previous?.missedCounts
  if (!fetchSucceeded) {
    // TRANSIENT-FAILURE RULE: keep the last good catalog, mark the refresh
    // failed, never empty the candidate pool, never mark anything retired.
    // Retirement requires 2 consecutive SUCCESSFUL refreshes (reconciler).
    if (previous && (previous.models.length || previous.paidModels?.length)) {
      models = previous.models
      discoveryOk = false
      lastError = genericResult?.lastError || 'DISCOVERY_FAILED'
      freeModelsCache.set(cacheKey, { at: now, models, capabilities: previous.capabilities, paidModels: previous.paidModels, discoveryOk, sourceCount: previous.sourceCount, discoveredAt: previous.discoveredAt, lastError, retired, renamed, missedCounts })
      settingStore().write(persistentModelsCacheKey(cacheKey), JSON.stringify({ at: now, models, capabilities: previous.capabilities, paidModels: previous.paidModels, discoveryOk, sourceCount: previous.sourceCount, discoveredAt: previous.discoveredAt, lastError, retired, renamed, missedCounts })).catch(() => {})
      return models
    }
    discoveryOk = false
    lastError = genericResult?.lastError || 'DISCOVERY_FAILED'
  } else {
    // Successful refresh: reconcile against the previous catalog.
    const reconciled = reconcileDiscoveryCatalog(
      previous ? { models: previous.models, capabilities: previous.capabilities, missedCounts: previous.missedCounts, retired: previous.retired } : null,
      { models, capabilities },
      { provider, nowMs: now, familyOf: (model) => modelFamily(model) },
    )
    discoveryOk = true
    retired = reconciled.retired.length ? reconciled.retired : undefined
    renamed = Object.keys(reconciled.renamed).length ? reconciled.renamed : undefined
    missedCounts = Object.keys(reconciled.missedCounts).length ? reconciled.missedCounts : undefined
  }
  freeModelsCache.set(cacheKey, { at: now, models, capabilities, paidModels, discoveryOk, sourceCount, discoveredAt, lastError, retired, renamed, missedCounts })
  if (models.length || discoveryOk) {
    settingStore().write(persistentModelsCacheKey(cacheKey), JSON.stringify({ at: now, models, capabilities, paidModels, discoveryOk, sourceCount, discoveredAt, lastError, retired, renamed, missedCounts })).catch(() => {})
  }
  return models
}

// Manual / background refresh of one provider's discovery catalog.
// Evicts the in-memory + persistent entries first so the fetch below is a
// real refresh (not a cache hit), then returns the reconciled outcome.
// Used by the auto-refresh cron and the admin "refresh now" action.
// Never writes to manual keys (AI_PROVIDER_FALLBACK_ORDER,
// {PROVIDER}_TEXT_MODEL, stage profiles) — discovery only reads them.
export interface DiscoveryRefreshResult {
  autoCapabilities?: Record<string, ModelCapability>
  provider: string
  models: string[]
  discoveryOk: boolean
  sourceCount?: number
  lastError?: string
  retired?: string[]
  renamed?: Record<string, string>
}
export async function refreshDiscoveryForProvider(providerValue: unknown, forAutoRanking = false, preserveDbError = false, awaitInventory = false, recordExistingChatCost = false): Promise<DiscoveryRefreshResult> {
  const provider = normalizeProvider(providerValue)
  if (provider === 'AUTO') throw new Error('INVALID_DISCOVERY_PROVIDER')
  const concrete = provider as ConcreteProvider
  if (isCustomTextAiProviderId(concrete)) {
    const catalog = await refreshCustomTextAiFreeModels(concrete, preserveDbError, awaitInventory)
    return { provider: concrete, models: catalog.models, discoveryOk: catalog.discoveredCount > 0, sourceCount: catalog.discoveredCount }
  }
  const s = await settings(preserveDbError)
  const key = await discoveryKey(concrete, s, preserveDbError)
  const cacheKey = cacheKeyForFreeModels(concrete, baseFor(s, concrete), key)
  freeModelsCache.delete(cacheKey)
  // The persistent row is NOT deleted: liveFreeModels reads it as the
  // reconciliation baseline (previous catalog) and overwrites it with the
  // fresh result. Deleting it would erase retirement history.
  // Supplemental catalog rows are private to automatic ranking. Never
  // expand the manual catalog, custom free-only policy or trial allowlists.
  const extra = new Map<string, ModelCapability>()
  const observe: AutoCatalogObserver | undefined = forAutoRanking && s.autoMode ? (id, raw) => {
    if (raw.is_free === false || raw.free === false || raw.active === false || raw.enabled === false) return
    if (s.autoPaidModels.has(id.toLowerCase()) || s.providerTiers[concrete] === 'PAID' ||
        (concrete === 'OPENAI_COMPAT' && s.openaiCompatTier === 'PAID')) return
    const capability = capabilityFromModelRow(raw)
    if (capability.costTier === 'paid') return
    // Preserve unpriced text models in AUTO inventory. Price and health
    // are resolved independently downstream. Manual lists stay unchanged.
    extra.set(id, capability)
  } : undefined
  const models = await liveFreeModels(concrete, s, { forceRefresh: true, observe, preserveDbError, awaitInventory, recordExistingChatCost })
  const entry = freeModelsCache.get(cacheKey)
  for (const model of models) extra.delete(model)
  return {
    provider: concrete,
    models: extra.size ? [...models, ...extra.keys()] : models,
    ...(extra.size ? { autoCapabilities: Object.fromEntries(extra) } : {}),
    discoveryOk: entry?.discoveryOk === true,
    sourceCount: entry?.sourceCount,
    lastError: entry?.lastError,
    retired: entry?.retired,
    renamed: entry?.renamed,
  }
}

export function __testStaticTextModelsForTests(provider: string): string[] {
  return staticTextModelsForProvider(normalizeProvider(provider) as ConcreteProvider)
}

// Public read of the hardcoded fallback list for one provider (used by the
// auto-refresh reconciler to warn when a hardcoded model vanishes from
// discovery). Read-only: discovery never edits this list.
export function textAiStaticTextModels(providerValue: unknown): string[] {
  return staticTextModelsForProvider(normalizeProvider(providerValue) as ConcreteProvider)
}

export function __testDiscoveryEntryForTests(provider: string): FreeModelsCacheEntry | null {
  for (const [key, entry] of freeModelsCache) {
    if (key.startsWith(`${String(provider || '').toUpperCase()}:`)) return entry
  }
  return null
}

function academicModelAllowed(provider: ConcreteProvider, model: string): boolean {
  const id = model.toLowerCase()
  if (!id || /(^|\/|-)auto$/i.test(id) || id === 'auto') return false
  if (/dall-e|image|embedding|rerank|whisper|tts|orpheus|playai|stt|audio|moderation/.test(id)) return false
  if (/\b(?:7b|8b|9b|11b|13b|14b|20b|22b|24b|27b)\b/i.test(id)) return false
  if (/gpt-3\.5/.test(id)) return false
  if (provider === 'TOPTOOLS' && topToolsModelRank(model) > 2) return false
  return true
}

function academicModelRank(model: string): number {
  const id = model.toLowerCase()
  if (/gemini-(?:3\.8|3\.5)-flash/.test(id)) return 1
  if (/gpt-oss-120b|deepseek.*v3\.2|glm-5|llama-4-maverick|nemotron.*120b/.test(id)) return 2
  if (/claude-(?:opus|sonnet)|gpt-[45]|gemini-2\.5|qwen.*(?:32b|70b|72b)|llama.*70b|mistral.*large/.test(id)) return 3
  return 9
}

function modelCapabilityAllowed(model: string): boolean {
  const id = model.toLowerCase()
  if (/image|vision-only|audio|tts|whisper|orpheus|playai|embed|embedding|moderation|guard|rerank|ocr-only/.test(id)) return false
  return true
}

function modelCapabilitiesFor(provider: ConcreteProvider, s: Settings, model: string): ModelCapability | null {
  const cacheKey = cacheKeyForFreeModels(provider, baseFor(s, provider), providerKeys(s, provider)[0])
  return freeModelsCache.get(cacheKey)?.capabilities?.[model] || null
}

// Called immediately after background discovery, on the same worker.
// Exposes only catalog metadata, never keys or user-selected model values.
export async function textAiAutoCapabilitiesForProvider(providerValue: string, preserveDbError = false): Promise<Record<string, ModelCapability>> {
  const s = await settings(preserveDbError)
  const provider = normalizeProvider(providerValue)
  if (provider === 'AUTO') return {}
  return { ...(freeModelDiscoveryEntry(provider, s)?.capabilities || {}) }
}

function resolvedFamilyFromCatalog(model: string, declaredFamily?: string): string {
  const family = modelFamily(declaredFamily || '')
  return family !== 'unknown' ? family : modelFamily(model)
}

export function __testResolvedAlborihiFamilyForTests(model: string, declaredFamily?: string): string {
  return resolvedFamilyFromCatalog(model, declaredFamily)
}

function alborihiModelFamily(s: Settings, model: string): string {
  return resolvedFamilyFromCatalog(model, modelCapabilitiesFor('ALBORIHI', s, model)?.family)
}

export async function resolvedTextAiModelFamily(provider: string, model: string): Promise<string> {
  if (String(provider).trim().toUpperCase() !== 'ALBORIHI') return modelFamily(model)
  const s = await settings()
  if (!freeModelDiscoveryEntry('ALBORIHI', s)) await liveFreeModels('ALBORIHI', s)
  return alborihiModelFamily(s, model)
}

function freeModelDiscoveryEntry(provider: ConcreteProvider, s: Settings): FreeModelsCacheEntry | null {
  return freeModelsCache.get(cacheKeyForFreeModels(provider, baseFor(s, provider), providerKeys(s, provider)[0])) || null
}

// Retain explicit positive catalog prices even when the free discovery
// list omits that model. Read existing per-key cache only; no new network
// discovery or price proof is required for an unknown model's trial.
async function loadCatalogPaid(s: Settings, providers: readonly string[], preserveDbError = false) {
  const entries = [...new Set(providers)].flatMap(value => {
    const provider = value as ConcreteProvider
    return providerKeys(s, provider).map(key => ({provider, cacheKey: cacheKeyForFreeModels(provider, baseFor(s, provider), key)}))
  })
  const add = (provider: string, entry: FreeModelsCacheEntry | undefined) => {
    if (!entry) return
    for (const model of Array.isArray(entry.paidModels) ? entry.paidModels : []) if (typeof model === 'string' && validModelName(model)) s.catalogPaid.add(provider + ':' + model.toLowerCase())
    for (const [model, cap] of Object.entries(entry.capabilities && typeof entry.capabilities === 'object' ? entry.capabilities : {})) if (validModelName(model) && cap?.costTier === 'paid') s.catalogPaid.add(provider + ':' + model.toLowerCase())
  }
  const missing = entries.filter(({provider,cacheKey}) => {
    const live = freeModelsCache.get(cacheKey)
    if (live) add(provider, live)
    return !live
  })
  if (!missing.length) return
  try {
    const rows = await settingStore().read(missing.map(x => persistentModelsCacheKey(x.cacheKey)))
    for (const {provider,cacheKey} of missing) {
      try { add(provider, JSON.parse(rows[persistentModelsCacheKey(cacheKey)] || 'null') || undefined) } catch { /* malformed catalog is not price proof */ }
    }
  } catch (error) { rethrowDbConnectionIfPreserved(error, preserveDbError) }
}

function nvidiaDiscoverySucceeded(s: Settings): boolean {
  return freeModelDiscoveryEntry('OPENAI_COMPAT', s)?.discoveryOk === true
}

function nvidiaDiscoverySourceCount(s: Settings): number {
  const entry = freeModelDiscoveryEntry('OPENAI_COMPAT', s)
  const sourceCount = Number(entry?.sourceCount ?? NaN)
  if (Number.isFinite(sourceCount) && sourceCount > 0) return Math.max(0, Math.floor(sourceCount))
  return entry?.discoveryOk ? entry.models.length : 0
}

export function modelAllowedForPurpose(model: string, purpose?: TextAiPurpose, capability?: ModelCapability | null): boolean {
  if (!purpose) return true
  if (purpose === 'VISION') {
    // Gemini /models may omit input modalities entirely. Unknown capability is not
    // proof of text-only support; the provider/model attachment guard runs later.
    if (!capability || !capability.modalities?.length) return true
    return capability.vision === true || capability.modalities.some((m) => /image|vision/.test(m))
  }
  if (purpose === 'LONG_CONTEXT') {
    if (!capability || !capability.contextLength) return true
    return capability.contextLength >= 64_000
  }
  return true
}

type ModelStats = { autoRecent?: number[]; success: number; fail: Record<string, number>; avgMs: number; jsonOk: number; jsonTotal: number; evidenceOk: number; evidenceTotal: number }

function modelStatsKey(provider: string, model: string): string {
  return `AI_MODEL_STATS:${provider}:${model}`
}

function purposeModelStatsKey(purpose: TextAiPurpose | undefined, provider: string, model: string): string {
  return purpose ? `AI_MODEL_STATS:${purpose}:${provider}:${model}` : modelStatsKey(provider, model)
}

function modelHealthKey(provider: string, model: string): string {
  return `AI_MODEL_HEALTH:${provider}:${model}`
}

type ModelHealth = { ok: boolean; latencyMs?: number; checkedAt?: string; status?: number; error?: string;
  keyScope?: string; keyFingerprint?: string; freeEvidence?: ModelCapability['healthFreeEvidence']; catalogCheckedAt?: string; chatChallengePassed?: boolean }

type PublicModelHealth = Omit<ModelHealth, 'keyScope' | 'keyFingerprint'>

function parseModelHealth(raw: unknown): ModelHealth | null {
  try {
    const parsed = JSON.parse(String(raw || '{}'))
    if (typeof parsed.ok !== 'boolean') return null
    return { ok: parsed.ok, latencyMs: Number(parsed.latencyMs || 0) || undefined, checkedAt: String(parsed.checkedAt || ''), status: Number(parsed.status || 0) || undefined, error: String(parsed.error || '').slice(0, 240),
      keyScope: typeof parsed.keyScope === 'string' ? parsed.keyScope : undefined,
      keyFingerprint: typeof parsed.keyFingerprint === 'string' ? parsed.keyFingerprint : undefined,
      freeEvidence: parsed.freeEvidence === 'zero_price' || parsed.freeEvidence === 'free_flag' ? parsed.freeEvidence : undefined,
      catalogCheckedAt: typeof parsed.catalogCheckedAt === 'string' ? parsed.catalogCheckedAt : undefined,
      chatChallengePassed: typeof parsed.chatChallengePassed === 'boolean' ? parsed.chatChallengePassed : undefined }
  } catch {
    return null
  }
}

function recentFailedHealth(health: ModelHealth | null): boolean {
  if (!health || health.ok) return false
  const checkedAt = Date.parse(String(health.checkedAt || ''))
  if (!Number.isFinite(checkedAt) || checkedAt > Date.now() || Date.now() - checkedAt >= 30 * 60 * 1000) return false
  const status = Number(health.status || 0)
  const error = String(health.error || '').toLowerCase()
  if (/empty_response|timeout|deadline|provider_timeout|timed out/.test(error)) return false
  if (status === 401 || status === 403 || status === 404) return true
  if (status === 400 && /terms|acceptance|does not exist|do not have access|not found|invalid model|model.*not/.test(error)) return true
  return /dead model|does not exist|do not have access|not found|model_not_found|invalid model/.test(error)
}

export function __testRecentFailedHealthSkipForTests(health: ModelHealth | null): boolean {
  return recentFailedHealth(health)
}

export function __testApplyRecentFailedHealthSkip(models: string[], failedModels: string[]): string[] {
  const failed = new Set(failedModels)
  const filtered = models.filter((model) => !failed.has(model))
  return filtered.length ? filtered : models
}

function healthForCurrentKeys(health: ModelHealth | null, keys: string[]): ModelHealth | null {
  if (!health) return null
  if (health.keyScope && health.keyScope !== readinessKeyScope(keys)) return null
  // A failed probe of one key is not evidence all other keys are unavailable.
  if (!health.ok && health.keyFingerprint && keys.length > 1) return null
  return health
}

async function readModelHealth(provider: ConcreteProvider, models: string[], activeKeys: string[]): Promise<Map<string, ModelHealth | null>> {
  try {
    const keys = models.map((model) => modelHealthKey(provider, model))
    const rows = await settingStore().read(keys)
    return new Map(models.map((model) => [model, healthForCurrentKeys(parseModelHealth(rows[modelHealthKey(provider, model)]), activeKeys)]))
  } catch {
    return new Map(models.map((model) => [model, null]))
  }
}

function parseModelStats(raw: unknown): ModelStats {
  try {
    const parsed = JSON.parse(String(raw || '{}'))
    return {
      ...(Array.isArray(parsed.autoRecent) ? { autoRecent: parsed.autoRecent.slice(-32) } : {}),
      success: Number(parsed.success || 0) || 0,
      fail: typeof parsed.fail === 'object' && parsed.fail ? parsed.fail : {},
      avgMs: Number(parsed.avgMs || 0) || 0,
      jsonOk: Number(parsed.jsonOk || 0) || 0,
      jsonTotal: Number(parsed.jsonTotal || 0) || 0,
      evidenceOk: Number(parsed.evidenceOk || 0) || 0,
      evidenceTotal: Number(parsed.evidenceTotal || 0) || 0,
    }
  } catch {
    return { success: 0, fail: {}, avgMs: 0, jsonOk: 0, jsonTotal: 0, evidenceOk: 0, evidenceTotal: 0 }
  }
}

function healthScore(stats: ModelStats): number {
  const failCount = Object.values(stats.fail || {}).reduce((sum, n) => sum + (Number(n) || 0), 0)
  const total = stats.success + failCount
  if (!total) return 0.35
  const successRate = stats.success / total
  const jsonRate = stats.jsonTotal ? stats.jsonOk / stats.jsonTotal : 0.5
  const evidenceRate = stats.evidenceTotal ? stats.evidenceOk / stats.evidenceTotal : 0.5
  const latencyPenalty = stats.avgMs ? Math.min(0.25, stats.avgMs / 120000) : 0.05
  return successRate * 0.55 + jsonRate * 0.2 + evidenceRate * 0.2 - latencyPenalty
}

async function readModelStats(provider: ConcreteProvider, models: readonly string[], purpose?: TextAiPurpose): Promise<Map<string, ModelStats>> {
  if (!models.length) return new Map()
  try {
    const purposeKeys = models.map((model) => purposeModelStatsKey(purpose, provider, model))
    const generalKeys = models.map((model) => modelStatsKey(provider, model))
    const rows = await settingStore().read([...purposeKeys, ...generalKeys])
    return new Map(models.map((model) => {
      const purposeStats = parseModelStats(rows[purposeModelStatsKey(purpose, provider, model)])
      const total = purposeStats.success + Object.values(purposeStats.fail || {}).reduce((sum, n) => sum + (Number(n) || 0), 0)
      return [model, total >= 5 ? purposeStats : parseModelStats(rows[modelStatsKey(provider, model)])]
    }))
  } catch {
    return new Map(models.map((model) => [model, parseModelStats('')]))
  }
}

async function recordModelStats(provider: ConcreteProvider, model: string, result: { ok: boolean; reason?: string; ms: number; jsonOk?: boolean; evidenceOk?: boolean }, purpose?: TextAiPurpose, auto = false): Promise<void> {
  const updateStats = (current: ModelStats) => {
    if (auto) current.autoRecent = [...(current.autoRecent || []).slice(-31), result.ok ? Date.now() : -Date.now()]
    const fail = { ...(current.fail || {}) }
    if (result.ok) current.success += 1
    else fail[result.reason || 'other'] = (fail[result.reason || 'other'] || 0) + 1
    current.fail = fail
    current.avgMs = current.avgMs ? Math.round(current.avgMs * 0.8 + result.ms * 0.2) : result.ms
    if (typeof result.jsonOk === 'boolean') {
      current.jsonTotal += 1
      if (result.jsonOk) current.jsonOk += 1
    }
    if (typeof result.evidenceOk === 'boolean') {
      current.evidenceTotal += 1
      if (result.evidenceOk) current.evidenceOk += 1
    }
    return current
  }
  try {
    const keys = [modelStatsKey(provider, model), ...(purpose ? [purposeModelStatsKey(purpose, provider, model)] : [])]
    const rows = await settingStore().read(keys)
    for (const key of keys) await settingStore().write(key, JSON.stringify(updateStats(parseModelStats(rows[key]))))
  } catch {
    // Model health stats are best-effort and must not affect routing.
  }
}

async function orderModelsByHealth(provider: ConcreteProvider, models: string[], taskLevel: TextAiTaskLevel, explore: boolean, purpose?: TextAiPurpose): Promise<string[]> {
  const stats = await readModelStats(provider, models, purpose)
  const sorted = [...models].sort((a, b) => {
    const scoreDiff = healthScore(stats.get(b) || parseModelStats('')) - healthScore(stats.get(a) || parseModelStats(''))
    if (Math.abs(scoreDiff) > 0.03) return scoreDiff
    if (taskLevel !== 'GENERAL') return academicModelRank(a) - academicModelRank(b)
    return 0
  })
  if (explore) {
    const unseen = sorted.find((model) => {
      const s = stats.get(model) || parseModelStats('')
      return s.success === 0 && Object.values(s.fail || {}).reduce((sum, n) => sum + (Number(n) || 0), 0) === 0
    })
    if (unseen) return [unseen, ...sorted.filter((model) => model !== unseen)]
  }
  return sorted
}

async function modelFallbacks(s: Settings, provider: ConcreteProvider, taskLevel: TextAiTaskLevel = 'GENERAL', explore = false, purpose?: TextAiPurpose): Promise<string[]> {
  const selected = modelFor(s, provider)
  const staticDefaults = staticTextModelsForProvider(provider, s)
  const discoveredFree = await liveFreeModels(provider, s)
  const nvidiaCompat = provider === 'OPENAI_COMPAT' && isNvidiaOpenAiCompatibleBaseUrl(s.openaiCompatBaseUrl)
  const nvidiaDiscovered = nvidiaCompat && nvidiaDiscoverySucceeded(s)
  const alborihiDiscovered = provider === 'ALBORIHI' && freeModelDiscoveryEntry(provider, s)?.discoveryOk === true && discoveredFree.length > 0
  const allowPaid = isCustomTextAiProviderId(provider) && s.customProviders?.some((entry) => entry.id === provider && entry.allowPaid === true)
  const strictDiscovered = nvidiaDiscovered || alborihiDiscovered || (isCustomTextAiProviderId(provider) && !allowPaid)
  const discoveredSet = new Set(discoveredFree.map((model) => model.toLowerCase()))
  const selectedIsAuto = /(^|\/|-)auto$/i.test(selected) || selected === 'auto'
  const selectedPart = selected && !selectedIsAuto && (!strictDiscovered || discoveredSet.has(selected.toLowerCase())) ? [selected] : []
  const academicPreferred = (taskLevel === 'GENERAL' ? [] : s.academicAllowlist.filter((item) => item.provider === provider).map((item) => item.model))
    .filter((model) => !strictDiscovered || discoveredSet.has(model.toLowerCase()))
  const discoveredOrFallback = nvidiaCompat ? nvidiaModelsAfterDiscovery(discoveredFree, staticDefaults, nvidiaDiscovered) : (discoveredFree.length ? discoveredFree : staticDefaults)
  const sourceModels = taskLevel !== 'GENERAL' && s.academicAllowlistStrict
    ? academicPreferred
    : [...academicPreferred, ...selectedPart, ...discoveredOrFallback]
  const models = [...new Set(sourceModels.filter(Boolean))]
    .filter((model) => !nvidiaCompat || NVIDIA_OPENAI_COMPAT_CALLABLE_MODEL_IDS.has(model.toLowerCase()))
    .filter((model) => !strictDiscovered || discoveredSet.has(model.toLowerCase()))
    .filter(modelCapabilityAllowed)
    .filter((model) => modelAllowedForPurpose(model, purpose, modelCapabilitiesFor(provider, s, model)))
  const allowed = taskLevel === 'GENERAL' ? models : models.filter((model) => academicModelAllowed(provider, model))
  return orderModelsByHealth(provider, sortModelsByFamily(s, provider, allowed, taskLevel), taskLevel, explore, purpose)
}

export async function __testModelFallbacksForTests(providerValue: unknown, taskLevel: TextAiTaskLevel = 'GENERAL'): Promise<string[]> {
  const s = await settings()
  const provider = normalizeProvider(providerValue) as ConcreteProvider
  return modelFallbacks(s, provider, taskLevel)
}

const ACADEMY_PRIMARY_TEXT_PROVIDER_ORDER: ConcreteProvider[] = [
  'GEMINI',
  'UNOROUTER',
  'OPENROUTER',
  'TOPTOOLS',
  'OPENAI',
  'ANTHROPIC',
  'ZAI',
  'GROQ',
  'RELAYROUTER',
  'DEEPINFRA',
  'TOGETHER',
  'OPENAI_COMPAT',
  'ALBORIHI',
  'MISTRAL',
  'CLOUDFLARE',
  'APINEX',
  'OXION',
]

export function __testPrimaryProviderOrder(): string[] {
  return [...ACADEMY_PRIMARY_TEXT_PROVIDER_ORDER]
}

export function __testAcademicModelAllowedForTests(provider: Exclude<TextAiProvider, 'AUTO'>, model: string): boolean {
  return academicModelAllowed(provider, model)
}

function selectedFirst(selected: ConcreteProvider | null, order: ConcreteProvider[]): ConcreteProvider[] {
  return selected ? [selected, ...order.filter((provider) => provider !== selected)] : order
}

function familyRankOrder(s: Settings): string[] {
  return s.policy === 'cost_saver' ? s.familyCostOrder : s.familyQualityOrder
}

function familyRankIndex(order: string[], family: string): number {
  const normalized = KNOWN_MODEL_FAMILIES.has(family) ? family : 'other'
  const idx = order.indexOf(normalized)
  return idx >= 0 ? idx : order.length
}

function rankModelFamily(s: Settings, provider: ConcreteProvider, model: string): string {
  const catalogFamily = provider === 'ALBORIHI' ? alborihiModelFamily(s, model) : 'unknown'
  const family = catalogFamily !== 'unknown' ? catalogFamily : rankFamily(model)
  return KNOWN_MODEL_FAMILIES.has(family) ? family : 'other'
}

function candidateModelsForFamilyRanking(s: Settings, provider: ConcreteProvider, taskLevel: TextAiTaskLevel): string[] {
  const selected = modelFor(s, provider)
  const selectedPart = selected && !/(^|\/|-)auto$/i.test(selected) && selected !== 'auto' ? [selected] : []
  const academicPreferred = taskLevel === 'GENERAL' ? [] : s.academicAllowlist.filter((item) => item.provider === provider).map((item) => item.model)
  const source = taskLevel !== 'GENERAL' && s.academicAllowlistStrict
    ? academicPreferred
    : [...academicPreferred, ...selectedPart, ...staticTextModelsForProvider(provider, s)]
  return [...new Set(source.filter(Boolean))]
}

function canRankProvidersByFamily(s: Settings, taskLevel: TextAiTaskLevel): taskLevel is Exclude<TextAiTaskLevel, 'GENERAL'> {
  return taskLevel !== 'GENERAL' && s.policyRankBy === 'family' && (s.policy === 'quality_first' || s.policy === 'cost_saver')
}

function sortProvidersByFamily(s: Settings, order: ConcreteProvider[], taskLevel: Exclude<TextAiTaskLevel, 'GENERAL'>): ConcreteProvider[] {
  if (s.policyRankBy !== 'family' || (s.policy !== 'quality_first' && s.policy !== 'cost_saver')) return order
  const familyOrder = familyRankOrder(s)
  const tierRank = (provider: ConcreteProvider) => {
    if (!s.paidFirst) return 0
    const tier = providerTierFor(s, provider)
    if (tier === 'PAID') return 0
    if (tier === 'FREE') return 1
    return 2
  }
  return order.map((provider, index) => ({ provider, index, tier: tierRank(provider), rank: Math.min(...candidateModelsForFamilyRanking(s, provider, taskLevel).map((model) => familyRankIndex(familyOrder, rankModelFamily(s, provider, model))), familyOrder.length) }))
    .sort((a, b) => a.tier - b.tier || a.rank - b.rank || a.index - b.index)
    .map((item) => item.provider)
}

function sortModelsByFamily(s: Settings, provider: ConcreteProvider, models: string[], taskLevel: TextAiTaskLevel): string[] {
  if (taskLevel === 'GENERAL' || s.policyRankBy !== 'family' || (s.policy !== 'quality_first' && s.policy !== 'cost_saver')) return models
  const familyOrder = familyRankOrder(s)
  return models.map((model, index) => ({ model, index, rank: familyRankIndex(familyOrder, rankModelFamily(s, provider, model)) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((item) => item.model)
}

function providerTierFor(s: Settings, provider: ConcreteProvider): TextAiProviderTier | null {
  return s.providerTiers[provider] || (provider === 'OPENAI_COMPAT' ? s.openaiCompatTier : null)
}

function applyPaidFirst(s: Settings, order: ConcreteProvider[], taskLevel: TextAiTaskLevel): ConcreteProvider[] {
  if (!s.paidFirst || taskLevel === 'GENERAL') return order
  const rank = (provider: ConcreteProvider) => {
    const tier = providerTierFor(s, provider)
    if (tier === 'PAID') return 0
    if (tier === 'FREE') return 1
    return 2
  }
  return order.map((provider, index) => ({ provider, index, rank: rank(provider) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((item) => item.provider)
}

function baseOrder(s: Settings, taskLevel: TextAiTaskLevel = 'GENERAL'): ConcreteProvider[] {
  const selected = s.provider === 'AUTO' ? null : s.provider
  const customTail = (s.customProviders || []).filter((entry) => entry.enabled).map((entry) => entry.id)
  const quality: ConcreteProvider[] = ['ANTHROPIC', 'OPENAI', 'GEMINI', 'UNOROUTER', 'OPENROUTER', 'RELAYROUTER', 'TOPTOOLS', 'ZAI', 'GROQ', 'DEEPINFRA', 'TOGETHER', 'OPENAI_COMPAT', 'ALBORIHI', 'MISTRAL', 'CLOUDFLARE', 'APINEX', 'OXION', ...customTail]
  const cost: ConcreteProvider[] = ['GROQ', 'ZAI', 'UNOROUTER', 'OPENROUTER', 'RELAYROUTER', 'TOPTOOLS', 'DEEPINFRA', 'TOGETHER', 'OPENAI_COMPAT', 'GEMINI', 'OPENAI', 'ANTHROPIC', 'ALBORIHI', 'MISTRAL', 'CLOUDFLARE', 'APINEX', 'OXION', ...customTail]
  const primary: ConcreteProvider[] = [...ACADEMY_PRIMARY_TEXT_PROVIDER_ORDER, ...customTail]
  if (s.policy === 'quality_first') return selectedFirst(selected, canRankProvidersByFamily(s, taskLevel) ? sortProvidersByFamily(s, quality, taskLevel) : quality)
  if (s.policy === 'cost_saver') return selectedFirst(selected, canRankProvidersByFamily(s, taskLevel) ? sortProvidersByFamily(s, cost, taskLevel) : cost)
  if (s.policy === 'fallback_only' && selected) return [selected]
  if (s.policy === 'balanced') return primary.slice(roundRobin++ % Math.max(1, primary.length)).concat(primary.slice(0, (roundRobin - 1) % Math.max(1, primary.length)))
  return selectedFirst(selected, primary)
}

// The admin's manual chain: his saved order first, then any providers the
// saved list omits (in the coded primary order) so new providers join the end.
function manualChain(s: Settings): ConcreteProvider[] {
  const saved = s.manualProviderOrder || []
  if (!saved.length) return []
  const available: ConcreteProvider[] = [...ACADEMY_PRIMARY_TEXT_PROVIDER_ORDER, ...(s.customProviders || []).filter((entry) => entry.enabled).map((entry) => entry.id)]
  return [...saved, ...available.filter((provider) => !saved.includes(provider))]
}

function providerOrder(s: Settings, taskLevel: TextAiTaskLevel = 'GENERAL'): ConcreteProvider[] {
  const publicGateways = new Set<ConcreteProvider>(['OPENROUTER', 'DEEPINFRA', 'TOGETHER', 'UNOROUTER', 'RELAYROUTER', 'TOPTOOLS', 'OPENAI_COMPAT'])
  const academyAlwaysAllowed = new Set<ConcreteProvider>(['UNOROUTER', 'OPENROUTER', 'TOPTOOLS'])
  const manual = manualChain(s)
  if (manual.length && s.manualProviderOrderEnabled) {
    // Manual order saved: Haris's order is literal law (2026-10-30 ruling) —
    // the coded policy lists, paid-first and family reshuffles do NOT touch
    // provider order. A concretely selected provider leads; «balanced» only
    // rotates the start point of HIS list, keeping his relative order. The
    // remaining guards are factual, not preferential: keyless providers are
    // skipped, the public-gateway permission still gates general traffic, and
    // the academic allowlist still advances first for book work (in his
    // relative order). «fallback_only» keeps its single-provider meaning.
    const selected = s.provider === 'AUTO' ? null : s.provider
    if (s.policy === 'fallback_only' && selected) return providerKeys(s, selected).length ? [selected] : []
    let chain = selected ? [selected, ...manual.filter((provider) => provider !== selected)] : [...manual]
    if (s.policy === 'balanced' && !selected) {
      const start = roundRobin++ % chain.length
      chain = chain.slice(start).concat(chain.slice(0, start))
    }
    if (taskLevel !== 'GENERAL') {
      const preferred = [...new Set(s.academicAllowlist.map((item) => item.provider))]
      chain = [...chain.filter((provider) => preferred.includes(provider)), ...chain.filter((provider) => !preferred.includes(provider))]
    }
    return chain.filter((provider) => {
      if (!providerKeys(s, provider).length) return false
      if (taskLevel === 'GENERAL' && publicGateways.has(provider) && !s.allowPublicGateways && s.provider !== provider && !academyAlwaysAllowed.has(provider)) return false
      return true
    })
  }
  if (taskLevel !== 'GENERAL') {
    const preferred = [...new Set(s.academicAllowlist.map((item) => item.provider))]
    const rest = baseOrder(s, taskLevel).filter((provider) => !preferred.includes(provider))
    const selected = s.provider === 'AUTO' ? null : s.provider
    const academicOrder = s.policySource === 'admin' && s.policy === 'primary_first' && selected
      ? [selected, ...preferred.filter((provider) => provider !== selected), ...rest.filter((provider) => provider !== selected)]
      : [...preferred, ...rest]
    const paidOrdered = applyPaidFirst(s, academicOrder, taskLevel)
    const policyOrdered = sortProvidersByFamily(s, paidOrdered, taskLevel)
    const ordered = policyOrdered.filter((provider) => providerKeys(s, provider).length > 0)
    if (s.policySource === 'admin' && s.policy === 'primary_first' && selected) return ordered
    return ordered.includes('OPENAI') ? [...ordered.filter((provider) => provider !== 'OPENAI'), 'OPENAI'] : ordered
  }
  return baseOrder(s, taskLevel).filter((provider) => {
    if (!providerKeys(s, provider).length) return false
    if (publicGateways.has(provider) && !s.allowPublicGateways && s.provider !== provider && !academyAlwaysAllowed.has(provider)) return false
    return true
  })
}

export function __testVisionOrderForTests(providers: string[]): string[] {
  return visionPriorityOrder(providers as ConcreteProvider[])
}

export function __testVisionSupportForTests(args: { provider: string; model: string; vision?: boolean; modalities?: string[]; pdf?: boolean }): boolean {
  const capability: ModelCapability | null = args.vision === undefined && !args.modalities
    ? null
    : { vision: args.vision === true, modalities: args.modalities || [] }
  const attachments: TextAiAttachment[] = [{ mimeType: args.pdf ? 'application/pdf' : 'image/png', base64: '' }]
  return modelSupportsVisionAttachment(args.provider as ConcreteProvider, args.model, capability, attachments)
}

export function __testB2ProviderOrderForTests(args: { policy?: TextAiRouterPolicy; rankBy?: TextAiPolicyRankBy; taskLevel?: TextAiTaskLevel; providerTiers?: string; paidFirst?: boolean; allowlist?: string; strict?: boolean; provider?: TextAiProvider; topToolsModel?: string; alborihiModel?: string; groqModel?: string; geminiModel?: string; openaiCompatTier?: TextAiProviderTier; manualOrder?: string; manualOrderEnabled?: boolean }): string[] {
  const s = {
    provider: normalizeProvider(args.provider || 'AUTO'),
    policy: normalizePolicy(args.policy || 'primary_first'),
    policySource: 'admin',
    policyRankBy: normalizePolicyRankBy(args.rankBy || 'provider'),
    familyQualityOrder: parseFamilyOrder('', DEFAULT_FAMILY_QUALITY_ORDER),
    familyCostOrder: parseFamilyOrder('', DEFAULT_FAMILY_COST_ORDER),
    providerTiers: parseProviderTiers(args.providerTiers || ''),
    paidFirst: args.paidFirst === true,
    academicAllowlist: parseAcademicAllowlist(args.allowlist || DEFAULT_ACADEMIC_ALLOWLIST),
    academicAllowlistStrict: args.strict === true,
    allowPublicGateways: true,
    geminiKeys: ['k'], openaiKeys: ['k'], anthropicKeys: ['k'], zaiKeys: ['k'], groqKeys: ['k'], openrouterKeys: ['k'], deepinfraKeys: ['k'], togetherKeys: ['k'], unorouterKeys: ['k'], relayrouterKeys: ['k'], topToolsKeys: ['k'], alborihiKeys: ['k'], openaiCompatKeys: ['k'], mistralKeys: ['k'], cloudflareKeys: ['k'], apinexKeys: ['k'], oxionKeys: ['k'],
    geminiModel: args.geminiModel || 'gemini-3.8-flash', openaiModel: 'gpt-5.1', anthropicModel: 'claude-sonnet-4-5-20250929', zaiModel: 'glm-4.5', groqModel: args.groqModel || 'llama-3.3-70b-versatile', openrouterModel: 'openrouter/auto', deepinfraModel: 'meta-llama/Llama-3.3-70B-Instruct', togetherModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', unorouterModel: 'gpt-oss-120b:free', relayrouterModel: 'claude-opus-4-8', topToolsModel: args.topToolsModel || 'top-tools-ai', alborihiModel: args.alborihiModel || 'claude-sonnet-5', openaiCompatModel: 'auto', mistralModel: 'mistral-large-latest', cloudflareModel: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', apinexModel: 'free/deepseek-v4.1-flash', oxionModel: 'claude-sonnet-5',
    openaiCompatBaseUrl: 'https://compat.test/v1', alborihiBaseUrl: ALBORIHI_DEFAULT_BASE_URL, mistralBaseUrl: MISTRAL_DEFAULT_BASE_URL, cloudflareBaseUrl: 'https://api.cloudflare.com/client/v4/accounts/test123/ai/v1', apinexBaseUrl: APINEX_DEFAULT_BASE_URL, oxionBaseUrl: OXION_DEFAULT_BASE_URL, openaiCompatTier: args.openaiCompatTier || 'FREE',
    manualProviderOrder: parseProviderOrder(args.manualOrder || ''),
    manualProviderOrderEnabled: args.manualOrderEnabled !== false,
  } as Settings
  const taskLevel = args.taskLevel || (args.rankBy === 'family' ? 'ACADEMIC_CRITICAL' : 'GENERAL')
  return providerOrder(s, taskLevel)
}

function resolveRouterPolicy(purpose: TextAiPurpose | undefined, s: Settings, hardcoded?: TextAiRouterPolicy): TextAiRouterPolicy {
  void purpose
  return s.policySource === 'admin' ? s.policy : (hardcoded || s.policy)
}

export function __testResolveRouterPolicyForTests(policySource: TextAiRouterPolicySource, adminPolicy: TextAiRouterPolicy, hardcoded?: TextAiRouterPolicy): TextAiRouterPolicy {
  const s = { policySource, policy: adminPolicy } as Settings
  return resolveRouterPolicy(undefined, s, hardcoded)
}

export async function hasExternalTextAi(): Promise<boolean> {
  const s = await settings()
  return providerOrder(s).length > 0
}

// Auto mode (steps 1-2): the toggle and the stored ranking for a purpose,
// for the governed Gemini shim and the stage runner. Read-only — these
// never write a Setting.
export async function isTextAiAutoModeEnabled(): Promise<boolean> {
  const s = await settings()
  return s.autoMode
}

export async function autoRankingForPurpose(purpose?: TextAiPurpose): Promise<AutoCandidate[]> {
  const s = await settings()
  return [...(s.autoRankings[purpose || 'CHAT'] || [])]
}

// Step 7g: the ASR backend ranking (AI_AUTO_RANKING:ASR), for asr.ts.
// Read-only; the text router never consumes this key.
export async function autoAsrRanking(): Promise<AsrRankingEntry[]> {
  const s = await settings()
  return [...(s.autoAsrRanking || [])]
}

export async function __testModelCapabilitiesForTests(provider: string, model: string): Promise<ReturnType<typeof modelCapabilitiesFor>> {
  const s = await settings()
  return modelCapabilitiesFor(normalizeProvider(provider) as ConcreteProvider, s, model)
}

async function recordQuestionVerifierNoCandidate(lines: string[]) {
  if (!lines.length) return
  const summary = lines.slice(0, 80).join('\n').slice(0, 5000)
  console.warn(`[question-verifier] no-candidate\n${summary}`)
  try { await settingStore().write('QUESTION_VERIFIER_LAST_NO_CANDIDATE', summary) } catch { /* best-effort diagnostic persistence */ }
}

function cooldownList() {
  const now = Date.now()
  return [...cooldowns.entries()]
    .filter(([, v]) => v.until > now)
    .map(([id, v]) => ({ provider: id.split(':')[0], key: id.split(':')[1], until: new Date(v.until).toISOString(), reason: v.reason }))
}

// Evict only runtime state of the deleted custom provider. Usage history and
// existing provider caches remain untouched.
export function forgetCustomTextAiProviderRuntimeState(providerId: string): void {
  if (!isCustomTextAiProviderId(providerId)) throw new Error('INVALID_CUSTOM_PROVIDER_ID')
  for (const key of freeModelsCache.keys()) {
    if (key.startsWith(`${providerId}:`)) freeModelsCache.delete(key)
  }
  for (const key of cooldowns.keys()) {
    if (key.startsWith(`${providerId}:`)) cooldowns.delete(key)
  }
  for (const [scope, sticky] of stickyModels) {
    if (sticky.provider === providerId) stickyModels.delete(scope)
  }
  for (const key of modelRateLimitHits.keys()) {
    if (key.startsWith(`${providerId}:`)) modelRateLimitHits.delete(key)
  }
  persistentCooldownCache = null
  if (lastResult?.provider === providerId) lastResult = null
  recentAttempts = recentAttempts.filter((entry) => entry.provider !== providerId)
}

export async function refreshCustomTextAiFreeModels(providerId: string, preserveDbError = false, awaitInventory = false): Promise<{ provider: string; models: string[]; discoveredCount: number; staticCount: number; message: string }> {
  if (!isCustomTextAiProviderId(providerId)) throw new Error('INVALID_CUSTOM_PROVIDER_ID')
  const s = await settings(preserveDbError)
  const config = s.customProviders.find((entry) => entry.id === providerId)
  if (!config) throw new Error('CUSTOM_PROVIDER_NOT_FOUND')
  if (!config.enabled) throw new Error('CUSTOM_PROVIDER_DISABLED')
  const key = await discoveryKey(providerId, s, preserveDbError)
  const cacheKey = cacheKeyForFreeModels(providerId, config.baseUrl, key)
  freeModelsCache.delete(cacheKey)
  // The persistent row stays: it is the reconciliation baseline. Only the
  // in-memory entry is evicted; the force flag below skips the fresh
  // persistent early return so the fetch below is a real refresh.
  return textAiFreeModelsForProvider(providerId, { forceRefresh: true, preserveDbError, awaitInventory })
}

export async function textAiFreeModelsForProvider(providerValue: unknown, opts?: { forceRefresh?: boolean; preserveDbError?: boolean; awaitInventory?: boolean }): Promise<{ provider: string; models: string[]; discoveredCount: number; staticCount: number; message: string }> {
  const s = await settings(opts?.preserveDbError)
  const provider = normalizeProvider(providerValue)
  if (provider === 'AUTO') {
    const providers = providerOrder(s)
    const models = providers.map((p) => `${p}:${modelFor(s, p) || 'auto'}`)
    return {
      provider: 'AUTO',
      models,
      discoveredCount: 0,
      staticCount: models.length,
      message: models.length
        ? 'وضع AUTO يعرض المزودات النشطة فقط. اختر مزوداً محدداً لتحميل كتالوج نماذجه.'
        : 'لا توجد مزودات متاحة في وضع AUTO حالياً.',
    }
  }
  const concrete = provider as ConcreteProvider
  if (isCustomTextAiProviderId(concrete) && !s.customProviders.some((entry) => entry.id === concrete && entry.enabled)) {
    return { provider: concrete, models: [], discoveredCount: 0, staticCount: 0, message: 'المزوّد غير مفعل أو غير موجود.' }
  }
  const staticDefaults = staticTextModelsForProvider(concrete, s)
  const discoveredRaw = discoveryAdapterFor(concrete)?.kind === 'static' ? [] : await liveFreeModels(concrete, s, { ...(opts?.forceRefresh ? { forceRefresh: true } : {}), preserveDbError: opts?.preserveDbError, awaitInventory: opts?.awaitInventory })
  const nvidiaCompat = concrete === 'OPENAI_COMPAT' && isNvidiaOpenAiCompatibleBaseUrl(s.openaiCompatBaseUrl)
  const nvidiaDiscovered = nvidiaCompat && nvidiaDiscoverySucceeded(s)
  const alborihiDiscovered = concrete === 'ALBORIHI' && freeModelDiscoveryEntry(concrete, s)?.discoveryOk === true && discoveredRaw.length > 0
  const allowPaid = isCustomTextAiProviderId(concrete) && s.customProviders.some((entry) => entry.id === concrete && entry.allowPaid === true)
  const strictDiscovered = nvidiaDiscovered || alborihiDiscovered || (isCustomTextAiProviderId(concrete) && !allowPaid)
  const discovered = discoveredRaw.filter((model) => !nvidiaCompat || NVIDIA_OPENAI_COMPAT_CALLABLE_MODEL_IDS.has(model.toLowerCase()))
  const discoveredSet = new Set(discovered.map((model) => model.toLowerCase()))
  const selected = modelFor(s, concrete)
  const selectedPart = selected && !/(^|\/|-)auto$/i.test(selected) && selected !== 'auto' && (!nvidiaCompat || NVIDIA_OPENAI_COMPAT_CALLABLE_MODEL_IDS.has(selected.toLowerCase())) && (!strictDiscovered || discoveredSet.has(selected.toLowerCase())) ? [selected] : []
  const models = [...new Set([...selectedPart, ...discovered, ...(strictDiscovered ? [] : staticDefaults)].filter(Boolean))]
  const catalogLabel = isCustomTextAiProviderId(concrete) ? (allowPaid ? 'نموذج متاح' : 'نموذج مجاني مؤكد') : concrete === 'ALBORIHI'
    ? 'نموذج مسموح للمفتاح'
    : concrete === 'TOPTOOLS'
      ? 'نموذج متاح'
      : concrete === 'OPENAI_COMPAT' && isNvidiaOpenAiCompatibleBaseUrl(s.openaiCompatBaseUrl)
        ? 'نموذج متاح بتجربة مجانية'
        : 'نموذج مجاني'
  return {
    provider: concrete,
    models,
    discoveredCount: discovered.length,
    staticCount: staticDefaults.length,
    message: discovered.length
      ? `تم اكتشاف ${discovered.length} ${catalogLabel} من المزود.`
      : concrete === 'ALBORIHI'
        ? 'لم يعرض Alborihi AI نماذج مسموحة عبر /models، لذلك تظهر القائمة الاحتياطية الثابتة فقط.'
        : concrete === 'TOPTOOLS'
          ? 'لم يعرض Top Tools AI نماذج عبر /models، لذلك يظهر النموذج الاحتياطي فقط.'
          : allowPaid
            ? 'لم يعرض المزود نماذج عبر API، لذلك لا توجد قائمة للاختيار.'
            : 'لم يعرض المزود نماذج مجانية عبر API، لذلك تظهر القائمة الاحتياطية الثابتة فقط.',
  }
}

// Full discovered catalog for the OpenAI-compatible family: every text-like
// model the provider lists on /models, with NO free filter. This is a
// DIAGNOSTIC source only — the provider health check uses it when the free
// catalog is empty, so "check all models of the provider" can still probe
// the models the admin actually sees. It must never feed routing: routing
// stays on the free catalog (textAiFreeModelsForProvider / modelFallbacks),
// so no paid model is ever attempted automatically — except a custom provider
// the admin explicitly marked as allowing paid models, whose full catalog
// then feeds routing for that provider only (and except a model the admin
// pinned directly in a stage profile, which routing attempts as ordered).
export async function textAiDiscoveredModelsForProvider(providerValue: unknown): Promise<{ provider: string; models: string[]; discoveredCount: number }> {
  const s = await settings()
  const provider = normalizeProvider(providerValue)
  if (provider === 'AUTO') return { provider: 'AUTO', models: [], discoveredCount: 0 }
  const concrete = provider as ConcreteProvider
  const compatFamily = ['OPENAI_COMPAT', 'OPENROUTER', 'DEEPINFRA', 'TOGETHER', 'UNOROUTER', 'RELAYROUTER', 'TOPTOOLS', 'ALBORIHI', 'OXION']
  if (!compatFamily.includes(concrete) && !isCustomTextAiProviderId(concrete)) {
    return { provider: concrete, models: [], discoveredCount: 0 }
  }
  if (isCustomTextAiProviderId(concrete) && !s.customProviders.some((entry) => entry.id === concrete && entry.enabled)) {
    return { provider: concrete, models: [], discoveredCount: 0 }
  }
  const baseUrl = baseFor(s, concrete)
  const key = await discoveryKey(concrete, s)
  const { rows } = await fetchOpenAiCompatibleModelRows(concrete, baseUrl, key)
  const selected = modelFor(s, concrete)
  const selectedFirst = selected && !/(^|\/|-)auto$/i.test(selected) && selected !== 'auto' && rows.some(({ id }) => id.toLowerCase() === selected.toLowerCase()) ? [selected] : []
  const models = [...new Set([...selectedFirst, ...rows.map(({ id }) => id)].filter(Boolean))]
  return { provider: concrete, models, discoveredCount: rows.length }
}

function isReasoningHealthModel(model: string): boolean {
  return /gpt-oss|qwen3|qwq|deepseek-r1|reasoning|thinking|gemini-3\.8|\bpro\b|gpt-5/i.test(model)
}

function healthCheckMaxOutputTokens(provider: ConcreteProvider, model: string): number {
  // CoArena free reasoning models need room to produce a visible answer.
  if (provider === 'CUSTOM_421999B38709' && /^(deepseek-v4-1-flash-1017|gemini-3-8-flash|gpt-6-luna)$/i.test(model)) return 1024
  if (isReasoningHealthModel(model)) return 256
  return provider === 'OPENAI' ? 64 : 8
}

export function __testHealthCheckMaxOutputTokensForTests(provider: Exclude<TextAiProvider, 'AUTO'>, model: string): number {
  return healthCheckMaxOutputTokens(provider, model)
}

type HealthCheckResult = { provider: string; model: string; ok: boolean; latencyMs?: number; status?: number; retryAt?: string; error?: string;
  skipped?: 'COST_NOT_PROVEN' | 'PAID_BLOCKED' | 'UNSUPPORTED_TEXT_MODEL' | 'NO_KEY' | 'ACTIVE_BLOCK' | 'KEY_CHANGED' | 'READINESS_UNAVAILABLE' | 'DEADLINE';
  freeEvidence?: ModelCapability['healthFreeEvidence']; catalogCheckedAt?: string; chatChallengePassed?: boolean }

// The hourly cron callers share this durable bookmark. Manual health
// checks deliberately never read or mutate it. Names, not catalog indexes,
// keep the cycle stable when models/providers are added or retired.
const AI_HEALTH_SWEEP_CURSOR = 'AI_HEALTH_SWEEP_CURSOR'
type HealthSweepBookmark = { provider?: string; models: Record<string, string> }

function afterHealthBookmark<T extends string>(names: readonly T[], last?: string): T[] {
  const sorted = [...new Set(names)].sort()
  const next = last ? sorted.findIndex(name => name > last) : 0
  const start = next < 0 ? 0 : next
  return [...sorted.slice(start), ...sorted.slice(0, start)]
}

function parseHealthSweepBookmark(raw: string, providers: readonly ConcreteProvider[]): HealthSweepBookmark {
  try {
    const row = JSON.parse(raw || '{}')
    const provider = typeof row?.provider === 'string' && /^[A-Z0-9_]{1,40}$/.test(row.provider) ? row.provider : undefined
    const models = Object.fromEntries(providers.flatMap(candidate => {
      const model = row?.models?.[candidate]
      // Configured/static names can include provider syntax such as @cf/.
      // The bookmark is only an ordering anchor, never a model to execute.
      return typeof model === 'string' && model.length > 0 && model.length <= 200 && !/[\r\n]/.test(model) ? [[candidate, model]] : []
    }))
    return { provider, models }
  } catch { return { models: {} } }
}

async function claimHealthSweepBookmark(providers: readonly ConcreteProvider[]) {
  const store = settingStore()
  if (!store.compareAndSet) return null
  let expected = (await store.read([AI_HEALTH_SWEEP_CURSOR]))[AI_HEALTH_SWEEP_CURSOR] || ''
  const state = parseHealthSweepBookmark(expected, providers)
  // Refresh the revision even if the names have not moved (single-provider
  // pool, empty catalog, or wrap-around). The same serialized bookmark can
  // never reappear and let a stale worker win CAS after a newer worker.
  const advance = async (provider?: ConcreteProvider, model?: string) => {
    const next: HealthSweepBookmark = {
      provider: provider ?? state.provider,
      models: model && provider ? { ...state.models, [provider]: model } : state.models,
    }
    const value = JSON.stringify({ ...next, revision: randomUUID() })
    if (!await store.compareAndSet!(AI_HEALTH_SWEEP_CURSOR, expected, value)) return false
    expected = value
    Object.assign(state, next)
    return true
  }
  const current = async () => (await store.read([AI_HEALTH_SWEEP_CURSOR]))[AI_HEALTH_SWEEP_CURSOR] === expected
  return await advance() ? { state, advance, current } : null
}

export async function textAiCheckAllModelHealth(opts: { maxMs?: number; provider?: string; model?: string; models?: string[]; scheduled?: boolean; inventoryDeadlineMs?: number } = {}): Promise<{ checked: number; results: HealthCheckResult[]; inventorySave: InventorySave }> {
  const pendingInventory: Promise<boolean>[] = []
  const s = await settings()
  const startMs = Date.now()
  const results: HealthCheckResult[] = []
  const selectedProvider = opts.provider?.trim().toUpperCase()
  const selectedModel = opts.model?.trim()
  if (selectedModel && !selectedProvider) throw new Error('المزود مطلوب')
  if (selectedProvider && !selectedModel && !opts.models) throw new Error('النموذج مطلوب')
  if (selectedModel && (selectedModel.length > 200 || /[\r\n]/.test(selectedModel))) throw new Error('اسم النموذج غير صالح')
  if (opts.models && (!selectedProvider || opts.models.length > 1000 || opts.models.some((model) => !model || model.length > 200 || /[\r\n]/.test(model)))) throw new Error('قائمة النماذج غير صالحة')
  const scheduled = opts.scheduled === true && !selectedProvider && !selectedModel && !opts.models
  const maxMs = scheduled ? 40_000 : 120_000
  const deadlineMs = startMs + Math.max(5_000, Math.min(maxMs, opts.maxMs || maxMs))
  const finish = async () => ({checked: results.filter(row => !row.skipped).length, results, inventorySave: await settleInventory(pendingInventory, Math.min(deadlineMs, opts.inventoryDeadlineMs ?? deadlineMs))})
  const allowedProviders = providerOrder(scheduled && s.policy === 'fallback_only' ? { ...s, policy: 'primary_first' } : s)
  if (selectedProvider && !allowedProviders.includes(selectedProvider as ConcreteProvider)) throw new Error('المزود غير متاح')
  // The same provider policy gates apply to scheduled inspection, except
  // fallback_only keeps its one-provider budget while rotating the allowed
  // configured providers instead of permanently testing the selected one.
  const cursor = scheduled && allowedProviders.length ? await claimHealthSweepBookmark(allowedProviders) : null
  if (scheduled && !cursor) return finish()
  const providers = cursor
    ? afterHealthBookmark(allowedProviders, cursor.state.provider).slice(0, s.policy === 'fallback_only' ? 1 : allowedProviders.length)
    : allowedProviders
  for (const provider of providers) {
    if (selectedProvider && provider !== selectedProvider) continue
    if (Date.now() >= deadlineMs - 1000) break
    // Advance before starting discovery. A slow/failed catalog must not
    // pin the next sweep to the same provider and starve all its peers.
    if (cursor && !await cursor.advance(provider)) break
    const key = await discoveryKey(provider, s)
    if (cursor && (!await cursor.current() || Date.now() >= deadlineMs - 1000)) break
    // Pin the actual key for the fetch and the generation; the capture is
    // private to this invocation and never populated by a cached/fallback row.
    const discoveryStarted = Date.now()
    const observation: { catalog?: FreeModelsCacheEntry } = {}
    const inventory = key ? await liveFreeModels(provider, s, {
      forceRefresh: true,
      healthDiscovery: { key, capture: entry => { observation.catalog = entry }, onInventorySave: promise => pendingInventory.push(promise) },
    }) : []
    const catalog = observation.catalog
    const selected = modelFor(s, provider)
    const candidates = [...new Set([...(selected && !/(^|\/|-)auto$/i.test(selected) ? [selected] : []),
      ...(inventory.length ? inventory : staticTextModelsForProvider(provider, s))])].filter(modelCapabilityAllowed)
    const models = opts.models ? [...new Set(opts.models)] : selectedModel ? [selectedModel] :
      cursor ? afterHealthBookmark(candidates, cursor.state.models[provider]).slice(0, 3) :
        (await orderModelsByHealth(provider, sortModelsByFamily(s, provider, candidates, 'GENERAL'), 'GENERAL', false)).slice(0, 3)
    for (const model of models) {
      if (Date.now() >= deadlineMs - 1000) break
      // Count inspected names (including unknown/blocked rows) toward
      // the existing cap. No extra generative request is introduced.
      if (cursor && !await cursor.advance(provider, model)) return finish()
      if (cursor && Date.now() >= deadlineMs - 1000) break
      if (!modelCapabilityAllowed(model) || !filterVoiceModelsFromTextRanking([{ provider, model }]).length) {
        results.push({provider,model,ok:false,skipped:'UNSUPPORTED_TEXT_MODEL',error:'ليس نموذج محادثة نصية'}); continue
      }
      if (!key) { results.push({ provider, model, ok: false, skipped: 'NO_KEY', error: 'لا يوجد مفتاح لهذا المزود' }); continue }
      const freeEvidence = catalog && catalog.at >= discoveryStarted && catalog.at < deadlineMs && catalog.models.includes(model)
        ? catalog.capabilities?.[model]?.healthFreeEvidence : undefined

      const keyScope = readinessKeyScope(providerKeys(s, provider))
      const identity = { provider, model, keyScope }
      const keyFingerprint = createHash('sha256').update(key).digest('hex')
      const catalogCheckedAt = catalog ? new Date(catalog.at).toISOString() : undefined
      // Re-read the active settings immediately before dispatch so a key
      // rotation or paid policy change during discovery cannot reuse evidence.
      let active = await settings(true)
      let activeKeys = providerKeys(active, provider)
      if (!keyScope || !activeKeys.includes(key) || readinessKeyScope(activeKeys) !== keyScope || baseFor(active, provider) !== baseFor(s, provider)) {
        results.push({ provider, model, ok: false, skipped: 'KEY_CHANGED', error: 'تغير المفتاح أو إعداد المزود أثناء الفحص' })
        continue
      }
      const observed = catalog && catalog.at >= discoveryStarted && catalog.at < deadlineMs
        ? catalog.capabilities?.[model] : undefined
      const pricingScope = pricingObservationScope(active, provider)
      let durableCostAllowsProbe = true
      if (active.autoMode && observed && pricingScope && modelCapabilityAllowed(model)) {
        try {
          // Only a model actually observed by this invocation can change
          // durable ranking cost. This never writes task proof or adds an
          // unranked candidate, and does not extend unrelated rank age.
          const savedCost = await (await import('./ai-auto-refresh')).persistObservedRankingCost({
            store: settingStore(), provider, model, observedAt: discoveryStarted, scope: pricingScope,
            capability: freeEvidence && autoCostTier({ provider, model, costTier: 'free', costEvidence: freeEvidence },
              active.providerTiers[provider], active.autoPaidModels, active.autoCompatTier) === 'free'
              ? observed : { ...observed, costTier: observed.costTier === 'paid' ? 'paid' : 'unknown', costEvidence: 'unverified' },
          })
          // Unknown costs are explicitly allowed for trial, not re-labelled
          // free. A newer paid observation still blocks on the fresh read.
          durableCostAllowsProbe = observed.costTier !== 'paid' && (!freeEvidence || savedCost)
        } catch { durableCostAllowsProbe = false }
        // Recheck scope and the canonical CHAT price after CAS. No older
        // local catalog may authorize a probe against newer negative data.
        active = await settings(true)
        activeKeys = providerKeys(active, provider)
        if (!activeKeys.includes(key) || pricingObservationScope(active, provider) !== pricingScope) {
          results.push({ provider, model, ok: false, skipped: 'KEY_CHANGED', error: 'تغير المفتاح أو إعداد المزود أثناء الفحص' })
          continue
        }
        const currentPrice = active.autoRankings.CHAT.find(row => row.provider === provider && row.model === model)
        if (currentPrice?.costObservedAt && (currentPrice.costObservedAt > discoveryStarted ||
          autoCostTierAtDispatch(active, provider, model, currentPrice) === 'paid')) durableCostAllowsProbe = false
      }
      const currentPrice = active.autoRankings.CHAT.find(row => row.provider === provider && row.model === model)
      if (!durableCostAllowsProbe || observed?.costTier === 'paid' || autoCostTierAtDispatch(active, provider, model, currentPrice) === 'paid' ||
          (!active.autoMode && (!freeEvidence || autoCostTier({ provider, model, costTier: 'free', costEvidence: freeEvidence }, active.providerTiers[provider], active.autoPaidModels, active.autoCompatTier) !== 'free'))) {
        results.push({ provider, model, ok: false, skipped: active.autoMode ? 'PAID_BLOCKED' : 'COST_NOT_PROVEN', error: active.autoMode ? 'النموذج مدفوع أو تغير تصنيفه أثناء الفحص؛ لم يُستدعَ' : 'لم يثبت الكتالوج مجانية النموذج لهذا المفتاح؛ لم يُجرَ فحص توليدي' })
        continue
      }
      if (active.autoMode) {
        try {
          const current = (await loadVerdicts(settingStore(), [identity])).get(readinessKey(identity))
          if (current && current.state !== 'READY') {
            results.push({ provider, model, ok: false, skipped: 'ACTIVE_BLOCK', status: current.httpStatus || (current.state === 'QUOTA' ? 429 : current.state === 'PAYMENT_REQUIRED' ? 402 : undefined), retryAt: new Date(current.until).toISOString(), error: 'حظر تنفيذ نشط؛ لم يُستدعَ النموذج' })
            continue
          }
        } catch {
          results.push({ provider, model, ok: false, skipped: 'READINESS_UNAVAILABLE', error: 'تعذر التحقق من حكم الجاهزية' })
          continue
        }
      }
      // Discovery can fall back to a cooling key for catalog metadata, but
      // a generative health check must respect the router's exact key/model
      // blocks. Read these records directly, not the discovery cache: another
      // worker may have blocked this credential while its catalog was fetched.
      const keyIndex = activeKeys.indexOf(key) + 1
      const subscriptionModel = active.autoMode && activeKeys.length > 1
        ? `auto-subscription:${keyHashForRateLimit(key)}:${model}` : undefined
      const stateKeys = [noBalanceKey(provider, keyIndex), persistentCooldownKey(provider, keyIndex),
        persistentCooldownKey(provider, keyIndex, model), modelDeadKey(provider, model),
        ...(subscriptionModel ? [persistentCooldownKey(provider, keyIndex, subscriptionModel)] : [])]
      try {
        const state = await settingStore().read(stateKeys)
        if (stateKeys.some(name => typeof state[name] !== 'string')) throw new Error('AI_HEALTH_BLOCK_STATE_UNAVAILABLE')
        if (isPersistentNoBalance(state, provider, keyIndex, key) ||
          persistentKeyCooldown(state, provider, keyIndex, key) ||
          persistentModelCooldown(state, provider, keyIndex, model, key) ||
          isPersistentModelDead(state, provider, model) || activeMemoryCooldown(provider, key) ||
          activeMemoryModelCooldown(provider, key, model) || (subscriptionModel &&
            (persistentModelCooldown(state, provider, keyIndex, subscriptionModel, key) ||
              activeMemoryModelCooldown(provider, key, subscriptionModel)))) {
          results.push({ provider, model, ok: false, skipped: 'ACTIVE_BLOCK', error: 'حظر تنفيذ نشط؛ لم يُستدعَ النموذج' })
          continue
        }
      } catch {
        results.push({ provider, model, ok: false, skipped: 'READINESS_UNAVAILABLE', error: 'تعذر التحقق من حظر التنفيذ' })
        continue
      }
      if (Date.now() >= deadlineMs - 1000) break
      // A newer scheduled worker may have claimed the cursor during the
      // existing DB/price checks. Do not begin another generation then.
      if (cursor && (!await cursor.current() || Date.now() >= deadlineMs - 1000)) return finish()
      // Re-read immediately before sending: a charge observed by another
      // request during the readiness checks must stop this next attempt.
      active = await settings(true)
      activeKeys = providerKeys(active, provider)
      if (!activeKeys.includes(key) || readinessKeyScope(activeKeys) !== keyScope || baseFor(active, provider) !== baseFor(s, provider)) {
        results.push({ provider, model, ok: false, skipped: 'KEY_CHANGED', error: 'تغير المفتاح أو إعداد المزود أثناء الفحص' })
        continue
      }
      if (autoCostTierAtDispatch(active, provider, model, active.autoRankings.CHAT.find(row => row.provider === provider && row.model === model)) === 'paid' || (!active.autoMode && !freeEvidence)) {
        results.push({ provider, model, ok: false, skipped: active.autoMode ? 'PAID_BLOCKED' : 'COST_NOT_PROVEN', error: 'تغير تصنيف النموذج أثناء الفحص؛ لم يُستدعَ' })
        continue
      }
      if (Date.now() >= deadlineMs - 1000) return finish()
      if (active.autoMode) {
        try {
          const retryAt = await keyRateRetryAt(provider, key, true)
          if (retryAt != null) { results.push({provider,model,ok:false,skipped:'ACTIVE_BLOCK',status:429,retryAt:new Date(retryAt).toISOString(),error:'بلغ المفتاح حده المؤقت'}); continue }
        } catch { results.push({provider,model,ok:false,skipped:'READINESS_UNAVAILABLE',error:'تعذر قراءة حد المفتاح'}); continue }
      }
      const started = Date.now()
      try {
        const healthTimeoutMs = (provider === 'GEMINI' && /(?:3\.8|pro)/i.test(model)) || (provider === 'CUSTOM_421999B38709' && healthCheckMaxOutputTokens(provider, model) === 1024) ? 30_000 : 15_000
        // Reuse the SAME single generative request, not a second health call.
        // CHAT health is a single plain-text smoke check, not a structured exam.
        const probe = (await import('./ai-auto-refresh')).taskProbe('CHAT')
        const maxOutputTokens = healthCheckMaxOutputTokens(provider, model)
        const answer = await callProvider(provider, active, key, model, {
          system: active.autoMode ? 'Answer the prompt exactly as instructed, with nothing else.' : 'أجب بكلمة واحدة.',
          history: [{ role: 'user', text: active.autoMode ? probe.prompt : 'اكتب: ok' }],
          maxOutputTokens: active.autoMode ? Math.max(128, maxOutputTokens) : maxOutputTokens,
          ...(active.autoMode && probe.kind === 'json' ? { json: true } : {}),
          timeoutMs: healthTimeoutMs, deadlineMs: Math.min(Date.now() + healthTimeoutMs, deadlineMs),
        })
        const chatChallengePassed = active.autoMode ? evaluateProbeResponse(probe.kind, { ok: true, text: answer }, probe).pass : undefined
        const result = { provider, model, ok: active.autoMode ? !!answer.trim() : /^ok[.!]?$/i.test(answer.trim()),
          latencyMs: Date.now() - started, freeEvidence, catalogCheckedAt, chatChallengePassed }
        results.push(result)
        // Persistence failure must not be interpreted as a second failed
        // model attempt, or create readiness without its actual-key evidence.
        try {
          await settingStore().write(modelHealthKey(provider, model), JSON.stringify({ ...result, checkedAt: new Date().toISOString(), keyScope, keyFingerprint }))
          // CAS rejects newer negative observations and active blocks and
          // merges task evidence. A contract-invalid CHAT response invalidates
          // only CHAT. Generic/manual or skipped checks do not change it.
          if (chatChallengePassed !== undefined && result.ok) {
            await saveVerdict(settingStore(), identity, {
              ...verdict('READY', 'health', started, undefined, keyScope),
              checks: { CHAT: chatChallengePassed ? started : 0 },
            })
          }
        } catch { /* No second provider attempt or readiness claim. */ }
      } catch (e: any) {
        if (e instanceof ReportedPaidRegistryUnavailable) {
          results.push({provider,model,ok:false,skipped:'READINESS_UNAVAILABLE',error:'تعذر قراءة سجل الخصم المبلّغ عنه'}); continue
        }
        if (e instanceof ReportedPaidModelSkipped) {
          results.push({ provider, model, ok: false, skipped: 'PAID_BLOCKED', error: 'سبق أن أبلغ المزود عن تكلفة فعلية لهذا المسار' })
          continue
        }
        if (e instanceof UnsentDeadline) {
          results.push({ provider, model, ok: false, skipped: 'DEADLINE', error: 'انتهت مهلة الفحص قبل الإرسال' })
          return finish()
        }
        const status = Number(e?.status || e?.code || 0) || undefined
        const raw = String(e?.message || e)
        const error = redactSecrets(raw.split(key).join('[redacted]')).slice(0, 240)
        console.warn('[ai-health] check failed', { provider, model, status, error: error.slice(0, 120) })
        if (status === 429 && accountRateLimitStopMessage({provider,model,message:error,status})) {
          const minutes = rateLimitCooldownMinutes(e,error,model)
          markCooldown(provider,key,error,minutes,status)
          await markPersistentCooldown(provider,activeKeys.indexOf(key)+1,undefined,error,status,minutes,key)
        }
        const result = { provider, model, ok: false, latencyMs: Date.now() - started, status, error, freeEvidence, catalogCheckedAt }
        results.push(result)
        try {
          await settingStore().write(modelHealthKey(provider, model), JSON.stringify({ ...result, checkedAt: new Date().toISOString(), keyScope, keyFingerprint }))
        } catch { /* A storage failure is not a provider response. */ }
        // This health request used one key; it cannot block untested keys.
        const failedState = active.autoMode && activeKeys.length === 1 ? failureState(status, error) : undefined
        if (failedState) {
          const retryAt = Number(e?.retryAt)
          await saveVerdict(settingStore(), identity, verdict(failedState, 'health', started,
            Number.isFinite(retryAt) && retryAt > started ? retryAt - started : undefined, keyScope, { status, detail: error }))
        }
      }
    }
  }
  return finish()
}

export async function textAiInventorySnapshot(providerValue: string): Promise<InventorySnapshot | null> {
  try {
    const provider = normalizeProvider(providerValue)
    if (provider === 'AUTO' || provider !== providerValue) return null
    const s = await settings()
    if (isCustomTextAiProviderId(provider) && !s.customProviders.some(entry => entry.id === provider && entry.enabled)) return null
    const keys = providerKeys(s, provider)
    if (!keys.length) return null
    // Read only snapshots bound to currently configured keys, without invoking
    // discovery or mutating cooldown state. Display the newest single-key observation.
    const names = [...new Set(keys.map(key => inventorySettingKey(provider, baseFor(s, provider), key)))]
    const saved = await settingStore().read(names)
    return names.map(name => parseInventory(saved[name] || '', keys))
      .filter((snapshot): snapshot is InventorySnapshot => snapshot !== null && snapshot.observedAt <= Date.now())
      .sort((a,b) => b.observedAt - a.observedAt)[0] || null
  } catch { return null }
}

export async function textAiModelHealthSnapshot(): Promise<Array<{ provider: string; model: string; status: string; health?: PublicModelHealth | null; stats?: ModelStats | null; purposeScores?: Record<string, number> }>> {
  // Keep historical stats in storage, but don't list deleted custom providers
  // as live/healthy models in the administrator's model-health view.
  const registry = await settingStore().read([CUSTOM_AI_PROVIDERS_SETTING])
  const registeredCustomIds = new Set(parseCustomTextAiProviders(registry[CUSTOM_AI_PROVIDERS_SETTING]).map((entry) => entry.id))
  const rows = await settingStore().scan?.('AI_MODEL_') || {}
  const active = await settings()
  const models = new Map<string, { provider: string; model: string; status?: string; health?: ModelHealth | null; stats?: ModelStats | null; purposeScores?: Record<string, number> }>()
  const ensure = (provider: string, model: string) => {
    const id = `${provider}:${model}`
    if (!models.has(id)) models.set(id, { provider, model, purposeScores: {} })
    return models.get(id)!
  }
  for (const [key, value] of Object.entries(rows)) {
    if (key.startsWith('AI_MODEL_HEALTH:')) {
      const [, provider, ...modelParts] = key.split(':')
      ensure(provider, modelParts.join(':')).health = parseModelHealth(value)
    } else if (key.startsWith('AI_MODEL_STATS:')) {
      const parts = key.split(':')
      if (['CHAT', 'ANALYSIS', 'GENERATION', 'GRADING', 'VISION', 'LONG_CONTEXT', 'REVIEW'].includes(parts[1])) {
        const [, purpose, provider, ...modelParts] = parts
        ensure(provider, modelParts.join(':')).purposeScores![purpose] = healthScore(parseModelStats(value))
      } else {
        const [, provider, ...modelParts] = parts
        ensure(provider, modelParts.join(':')).stats = parseModelStats(value)
      }
    } else if (key.startsWith('AI_MODEL_DEAD:')) {
      const [, provider, ...modelParts] = key.split(':')
      ensure(provider, modelParts.join(':')).status = 'ميت'
    }
  }
  return [...models.values()]
    .filter((row) => !isCustomTextAiProviderId(row.provider) || registeredCustomIds.has(row.provider))
    .map((row) => {
      const keys = providerKeys(active, row.provider as ConcreteProvider)
      const health = row.health
      const checkedAt = Date.parse(health?.checkedAt || '')
      const current = !!health?.keyScope && health.keyScope === readinessKeyScope(keys) &&
        !!health.keyFingerprint && keys.some(key => createHash('sha256').update(key).digest('hex') === health.keyFingerprint) &&
        Number.isFinite(checkedAt) && checkedAt <= Date.now() && Date.now() - checkedAt < 24 * 60 * 60_000
      // The key hashes are internal evidence. The admin API only receives
      // the observation and its time, never either fingerprint.
      const visibleHealth: PublicModelHealth | null = current && health ? {
        ok: health.ok, latencyMs: health.latencyMs, checkedAt: health.checkedAt,
        status: health.status, error: health.error, freeEvidence: health.freeEvidence,
        catalogCheckedAt: health.catalogCheckedAt, chatChallengePassed: health.chatChallengePassed,
      } : null
      return { ...row, health: visibleHealth,
        status: row.status || (health && !current ? 'فحص قديم أو بمفتاح سابق' :
          visibleHealth ? recentFailedHealth(visibleHealth) ? 'فشل الفحص' : visibleHealth.ok ? 'استجاب مفتاح واحد' : 'لم يطابق الفحص' : 'غير مفحوص') }
    })
}

export async function textAiDiagnostics(): Promise<TextAiDiagnostics> {
  const s = await settings()
  const order = providerOrder(s)
  const counts: Record<string, number> = {
    ...Object.fromEntries((s.customProviders || []).map((entry) => [entry.id, s.customProviderKeys?.[entry.id]?.length || 0])),
    GEMINI: s.geminiKeys.length,
    OPENAI: s.openaiKeys.length,
    ANTHROPIC: s.anthropicKeys.length,
    ZAI: s.zaiKeys.length,
    GROQ: s.groqKeys.length,
    OPENROUTER: s.openrouterKeys.length,
    DEEPINFRA: s.deepinfraKeys.length,
    TOGETHER: s.togetherKeys.length,
    UNOROUTER: s.unorouterKeys.length,
    RELAYROUTER: s.relayrouterKeys.length,
    TOPTOOLS: s.topToolsKeys.length,
    ALBORIHI: s.alborihiKeys.length,
    MISTRAL: s.mistralKeys.length,
    CLOUDFLARE: s.cloudflareKeys.length,
    APINEX: s.apinexKeys.length,
    OXION: s.oxionKeys.length,
    OPENAI_COMPAT: s.openaiCompatKeys.length,
  }
  return {
    selectedProvider: s.provider,
    activeProvider: order[0] || null,
    policy: s.policy,
    externalConfigured: order.length > 0,
    geminiConfigured: counts.GEMINI > 0,
    openaiConfigured: counts.OPENAI > 0,
    anthropicConfigured: counts.ANTHROPIC > 0,
    zaiConfigured: counts.ZAI > 0,
    groqConfigured: counts.GROQ > 0,
    openrouterConfigured: counts.OPENROUTER > 0,
    deepinfraConfigured: counts.DEEPINFRA > 0,
    togetherConfigured: counts.TOGETHER > 0,
    unorouterConfigured: counts.UNOROUTER > 0,
    relayrouterConfigured: counts.RELAYROUTER > 0,
    topToolsConfigured: counts.TOPTOOLS > 0,
    alborihiConfigured: counts.ALBORIHI > 0,
    mistralConfigured: counts.MISTRAL > 0,
    cloudflareConfigured: counts.CLOUDFLARE > 0,
    apinexConfigured: counts.APINEX > 0,
    oxionConfigured: counts.OXION > 0,
    openaiCompatConfigured: counts.OPENAI_COMPAT > 0,
    geminiModel: s.geminiModel,
    openaiModel: s.openaiModel,
    anthropicModel: s.anthropicModel,
    zaiModel: s.zaiModel,
    groqModel: s.groqModel,
    openrouterModel: s.openrouterModel,
    deepinfraModel: s.deepinfraModel,
    togetherModel: s.togetherModel,
    unorouterModel: s.unorouterModel,
    relayrouterModel: s.relayrouterModel,
    topToolsModel: s.topToolsModel,
    alborihiModel: s.alborihiModel,
    mistralModel: s.mistralModel,
    cloudflareModel: s.cloudflareModel,
    apinexModel: s.apinexModel,
    oxionModel: s.oxionModel,
    openaiCompatModel: s.openaiCompatModel,
    keyCounts: counts,
    cooldowns: cooldownList(),
    lastResult,
    recentAttempts,
    message: order.length ? `AI Router جاهز. المزود التالي: ${order[0]} — السياسة: ${s.policy}` : 'لا يوجد مزود نصوص مضبوط حالياً أو أن البوابات العامة غير مسموحة.',
  }
}

function promptWithJsonInstruction(opts: TextAiCallOpts): string {
  return opts.json ? `${opts.system}\n\nأعد الناتج بصيغة JSON صالحة فقط بدون Markdown وبدون أي شرح خارج JSON.` : opts.system
}

function stripThinkBlocks(text: string): string {
  return String(text || '').replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '').trim()
}

function nvidiaNeedsNoThinkDirective(provider: string, baseUrl: string, model: string): boolean {
  return provider === 'OPENAI_COMPAT'
    && isNvidiaOpenAiCompatibleBaseUrl(baseUrl)
    && /nemotron|qwen3|deepseek[-_/]?r1/i.test(model)
}

function withNvidiaNoThinkDirective(provider: string, baseUrl: string, model: string, opts: TextAiCallOpts): TextAiCallOpts {
  if (!nvidiaNeedsNoThinkDirective(provider, baseUrl, model)) return opts
  const system = String(opts.system || '')
  if (system.trimStart().startsWith('/no_think')) return opts
  return { ...opts, system: `/no_think\n${system}` }
}

export function __testStripThinkBlocksForTests(text: string): string {
  return stripThinkBlocks(text)
}

export function __testNvidiaSystemPromptForTests(baseUrl: string, model: string, system: string): string {
  return withNvidiaNoThinkDirective('OPENAI_COMPAT', baseUrl, model, { system, history: [] }).system
}

function isNvidiaChatCompletionsRequest(provider: string, baseUrl: string): boolean {
  return provider === 'OPENAI_COMPAT' && isNvidiaOpenAiCompatibleBaseUrl(baseUrl)
}

function nvidiaChatBodyExtras(provider: string, baseUrl: string, model: string): Record<string, unknown> {
  if (!isNvidiaChatCompletionsRequest(provider, baseUrl)) return {}
  const id = model.toLowerCase()
  return {
    ...(/nemotron|qwen3/.test(id) ? { chat_template_kwargs: { enable_thinking: false } } : {}),
    ...(/gpt[-_]?oss/.test(id) ? { reasoning_effort: 'low' } : {}),
  }
}

function chatCompletionsMaxTokens(provider: string, baseUrl: string, opts: TextAiCallOpts): number {
  const requested = Number(opts.maxOutputTokens ?? (opts.json ? 4096 : 2048))
  const safe = Math.max(16, Number.isFinite(requested) ? requested : (opts.json ? 4096 : 2048))
  return isNvidiaChatCompletionsRequest(provider, baseUrl) ? Math.max(1024, safe) : safe
}

function openAiChatCompletionsBody(provider: string, baseUrl: string, model: string, opts: TextAiCallOpts): Record<string, unknown> {
  return {
    model,
    messages: toOpenAiChatMessages(opts),
    max_tokens: chatCompletionsMaxTokens(provider, baseUrl, opts),
    temperature: opts.temperature ?? (opts.json ? 0.2 : 0.6),
    ...(opts.json && !(provider === 'APINEX' && opts.apinexPromptOnlyJson) ? { response_format: { type: 'json_object' } } : {}),
    ...(provider === 'ZAI' ? { thinking: { type: model.startsWith('glm-4.5') ? 'enabled' : 'disabled' }, reasoning_effort: model.startsWith('glm-4.5') ? 'max' : undefined } : {}),
    ...nvidiaChatBodyExtras(provider, baseUrl, model),
  }
}

export function __testOpenAiChatCompletionsBodyForTests(provider: string, baseUrl: string, model: string, opts: TextAiCallOpts): Record<string, unknown> {
  return openAiChatCompletionsBody(provider, baseUrl, model, withNvidiaNoThinkDirective(provider, baseUrl, model, opts))
}

function normalizedAttachments(opts: TextAiCallOpts): TextAiAttachment[] {
  const out: TextAiAttachment[] = []
  for (const attachment of opts.attachments || []) {
    const mimeType = String(attachment?.mimeType || '').toLowerCase().trim()
    const base64 = String(attachment?.base64 || '').replace(/^data:[^,]+,/, '').trim()
    if (!mimeType || !base64) continue
    const bytes = Math.ceil(base64.length * 3 / 4)
    if (bytes > MAX_VISION_ATTACHMENT_BYTES) {
      const error: any = new Error('VISION_ATTACHMENT_TOO_LARGE')
      error.status = 413
      throw error
    }
    out.push({ mimeType, base64 })
  }
  return out
}

function hasVisionAttachments(opts: TextAiCallOpts): boolean {
  return normalizedAttachments(opts).length > 0
}

function attachmentDataUrl(attachment: TextAiAttachment) {
  return `data:${attachment.mimeType};base64,${attachment.base64}`
}

function attachmentIncludesPdf(attachments?: TextAiAttachment[]) {
  return (attachments || []).some((item) => item.mimeType === 'application/pdf')
}

function providerSupportsVisionAttachments(provider: ConcreteProvider, capability?: ModelCapability | null) {
  // The built-in vision allowlists are unchanged. A custom OpenAI-compatible
  // gateway is eligible ONLY if its live /models metadata confirms image input.
  return VISION_NATIVE_PROVIDERS.has(provider) || VISION_OPENAI_COMPAT_PROVIDERS.has(provider)
    || (isCustomTextAiProviderId(provider) && capability?.modalities?.some((modality) =>
      /image|vision|multimodal|input_image|image_url/.test(modality)) === true)
}

// Haris's vision queue (2026-10-30 ruling): for attachment calls, GEMINI
// leads and APINEX is second; every other vision provider keeps its
// existing relative order behind them. Vision calls only — the manual
// provider order still governs text traffic untouched, and explicit
// per-call preferred providers are still sorted ahead by the caller.
function visionPriorityOrder(providers: ConcreteProvider[]): ConcreteProvider[] {
  const pinned: ConcreteProvider[] = ['GEMINI', 'APINEX']
  return [
    ...pinned.filter((provider) => providers.includes(provider)),
    ...providers.filter((provider) => !pinned.includes(provider)),
  ]
}

function modelSupportsVisionAttachment(provider: ConcreteProvider, model: string, capability: ModelCapability | null, attachments: TextAiAttachment[]): boolean {
  if (!attachments.length) return true
  const id = model.toLowerCase()
  const modalities = (capability?.modalities || []).join(' ').toLowerCase()
  // Some custom /models catalogs omit input modalities even for Gemini/Claude.
  // Probe only known image-capable text families, with PNG only; the provider
  // request and OCR validation must still succeed. Explicit text-only metadata
  // and PDF attachments never gain inferred vision support.
  const customPngProbe = isCustomTextAiProviderId(provider)
    && !attachmentIncludesPdf(attachments)
    && !capability?.modalities?.length
    && /(?:^|[\/_-])(?:gemini[-_.]\d|claude[-_.]|gpt-4o(?:[-_.]|$)|glm-5v(?:[-_.]|$))/.test(id)
  if (!providerSupportsVisionAttachments(provider, capability) && !customPngProbe) return false
  if (provider === 'ALBORIHI' && !capability) return false
  const vision = capability?.vision === true || /vision|image|multimodal|input_image|image_url|gemini|claude|gpt-4o|gpt-5|glm-4\.5|glm-5v|auto/.test(`${id} ${modalities}`)
  if (!vision) return false
  if (attachmentIncludesPdf(attachments)) {
    if (provider === 'ALBORIHI') return false
    // Never assume a model can handle documents merely from a familiar name.
    if (isCustomTextAiProviderId(provider)) return /pdf|document|file/.test(modalities)
    return /pdf|document|file|gemini|claude|gpt-4o|gpt-5|auto/.test(`${id} ${modalities}`)
  }
  return true
}

function userTextForAttachments(opts: TextAiCallOpts) {
  return opts.history.filter((m) => m.role === 'user' && m.text?.trim()).map((m) => m.text).join('\n\n').trim() || 'حلّل المرفقات المرسلة.'
}

function toChatMessages(opts: TextAiCallOpts): { role: 'system' | 'user' | 'assistant'; content: string }[] {
  return [
    { role: 'system', content: promptWithJsonInstruction(opts) },
    ...opts.history.filter((m) => m.text?.trim()).map((m) => ({ role: m.role === 'user' ? 'user' as const : 'assistant' as const, content: m.text })),
  ]
}

function toGeminiContents(opts: TextAiCallOpts) {
  const contents = opts.history.filter((m) => m.text?.trim()).map((m) => ({
    role: m.role === 'user' ? 'user' : 'model',
    parts: [{ text: m.text } as any],
  }))
  const attachments = normalizedAttachments(opts)
  if (attachments.length) {
    contents.push({
      role: 'user',
      parts: [
        { text: userTextForAttachments(opts) } as any,
        ...attachments.map((attachment) => ({ inlineData: { mimeType: attachment.mimeType, data: attachment.base64 } })),
      ],
    })
  }
  return contents
}

function openAiVisionContent(opts: TextAiCallOpts, mode: 'responses' | 'chat') {
  const attachments = normalizedAttachments(opts)
  const textPart = mode === 'responses' ? { type: 'input_text', text: userTextForAttachments(opts) } : { type: 'text', text: userTextForAttachments(opts) }
  const parts: any[] = [textPart]
  for (const attachment of attachments) {
    const url = attachmentDataUrl(attachment)
    if (attachment.mimeType === 'application/pdf') {
      parts.push(mode === 'responses'
        ? { type: 'input_file', filename: 'attachment.pdf', file_data: url }
        : { type: 'file', file: { filename: 'attachment.pdf', file_data: url } })
    } else {
      parts.push(mode === 'responses'
        ? { type: 'input_image', image_url: url }
        : { type: 'image_url', image_url: { url } })
    }
  }
  return parts
}

function toOpenAiResponsesInput(opts: TextAiCallOpts): any[] {
  const attachments = normalizedAttachments(opts)
  if (!attachments.length) return toChatMessages(opts)
  return [
    { role: 'system', content: promptWithJsonInstruction(opts) },
    { role: 'user', content: openAiVisionContent(opts, 'responses') },
  ]
}

function toOpenAiChatMessages(opts: TextAiCallOpts): any[] {
  const attachments = normalizedAttachments(opts)
  if (!attachments.length) return toChatMessages(opts)
  return [
    { role: 'system', content: promptWithJsonInstruction(opts) },
    { role: 'user', content: openAiVisionContent(opts, 'chat') },
  ]
}

function toAnthropicMessages(opts: TextAiCallOpts): any[] {
  const attachments = normalizedAttachments(opts)
  if (!attachments.length) return opts.history.filter((m) => m.text?.trim()).map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.text }))
  return [{
    role: 'user',
    content: [
      { type: 'text', text: userTextForAttachments(opts) },
      ...attachments.map((attachment) => attachment.mimeType === 'application/pdf'
        ? { type: 'document', source: { type: 'base64', media_type: attachment.mimeType, data: attachment.base64 } }
        : { type: 'image', source: { type: 'base64', media_type: attachment.mimeType, data: attachment.base64 } }),
    ],
  }]
}

async function parseResponse(response: Response, observe?: (status:number)=>void): Promise<any> {
  const text = await response.text().then(body=>{observe?.(response.status);return body}).catch(() => '')
  try {
    return text ? JSON.parse(text) : {}
  } catch {
    return { raw: text }
  }
}

function responseHeader(response: Response | undefined, name: string): string {
  try {
    return response?.headers?.get(name)?.trim() || ''
  } catch {
    return ''
  }
}

function providerErrorCodeFromPayload(data: any): string {
  return String(data?.error?.code || data?.error?.type || data?.code || data?.type || '').trim().toLowerCase()
}

function requestIdFromPayload(data: any, response?: Response): string {
  return String(responseHeader(response, 'x-request-id') || data?.error?.request_id || data?.request_id || data?.requestId || '').trim().slice(0, 120)
}

function throwHttp(provider: string, status: number, data: any, response?: Response): never {
  const err: any = new Error(data?.error?.message || data?.message || data?.raw || `${provider} HTTP ${status}`)
  err.status = status
  const code = providerErrorCodeFromPayload(data)
  if (code) err.providerErrorCode = code
  const detailCode = String(data?.error?.details?.error_code || '').trim().toLowerCase()
  if (detailCode) err.providerDetailErrorCode = detailCode
  if (responseHeader(response, 'x-should-retry').toLowerCase() === 'false') err.providerShouldRetry = false
  const requestId = requestIdFromPayload(data, response)
  if (requestId) err.requestId = requestId
  const retryAfter = responseHeader(response, 'retry-after')
  if (retryAfter) err.retryAfterHeader = retryAfter
  if (provider === 'OpenAI') {
    const retryAfterMs = responseHeader(response, 'retry-after-ms')
    if (retryAfterMs) err.retryAfterMsHeader = retryAfterMs
  }
  throw err
}

function statusFromError(e: any): number | undefined {
  const status = Number(e?.status || e?.code || 0)
  return Number.isFinite(status) && status >= 100 && status <= 599 ? status : undefined
}

function requestIdFromError(e: any): string | undefined {
  const value = String(e?.requestId || e?.request_id || e?.headers?.['x-request-id'] || '').trim().slice(0, 120)
  return value || undefined
}

function providerErrorCode(e: any): string {
  return String(e?.providerErrorCode || e?.error?.code || e?.code || '').trim().toLowerCase()
}

function retryAfterCooldownMinutes(e: any, fallbackMinutes = 15): number {
  const headerMinutes = headerRetryAfterCooldownMinutes(e)
  if (headerMinutes !== undefined) return headerMinutes
  const raw = String(e?.retryAfter || e?.retry_after || e?.retryDelay || '').trim()
  const seconds = Number(raw)
  if (Number.isFinite(seconds) && seconds > 0) return Math.max(1, Math.ceil(seconds / (seconds > 1000 ? 60_000 : 60)))
  const dateMs = Date.parse(raw)
  if (Number.isFinite(dateMs) && dateMs > Date.now()) return Math.max(1, Math.ceil((dateMs - Date.now()) / 60_000))
  return Math.max(1, Math.floor(fallbackMinutes))
}

type ProviderFailureAction = 'continue' | 'break' | 'unhandled'

async function handleAlborihiFailure(args: { key: string; keyIndex: number; model: string; error: any; message: string; status?: number }): Promise<ProviderFailureAction> {
  const status = Number(args.status || 0)
  const code = providerErrorCode(args.error)
  const reason = args.message || code || `ALBORIHI_HTTP_${status || 'ERROR'}`

  if (status === 401 && (!code || code === 'invalid_api_key' || code === 'missing_api_key')) {
    markCooldown('ALBORIHI', args.key, reason, 60, status)
    await markPersistentCooldown('ALBORIHI', args.keyIndex, undefined, reason, status, 60, args.key)
    return 'continue'
  }

  if (status === 402 && ['subscription_inactive', 'free_credit_exhausted', 'free_not_eligible'].includes(code)) {
    markCooldown('ALBORIHI', args.key, reason, 24 * 60, status)
    await markPersistentNoBalance('ALBORIHI', args.keyIndex, reason, status, args.key)
    return 'continue'
  }

  if (status === 403 && ['key_pending_approval', 'key_disabled', 'key_expired', 'account_suspended'].includes(code)) {
    markCooldown('ALBORIHI', args.key, reason, 60, status)
    await markPersistentCooldown('ALBORIHI', args.keyIndex, undefined, reason, status, 60, args.key)
    return 'continue'
  }

  if ((status === 403 && code === 'model_not_allowed') || (status === 404 && code === 'model_not_found')) {
    await markPersistentModelDead('ALBORIHI', args.model, reason, status)
    return 'break'
  }

  if (status === 429) {
    const minutes = retryAfterCooldownMinutes(args.error, 15)
    if (['daily_token_cap', 'plan_quota_exhausted', 'key_budget_exhausted'].includes(code)) {
      markCooldown('ALBORIHI', args.key, reason, 24 * 60, status)
      await markPersistentNoBalance('ALBORIHI', args.keyIndex, reason, status, args.key)
      return 'continue'
    }
    markCooldown('ALBORIHI', args.key, reason, minutes, status)
    await markPersistentCooldown('ALBORIHI', args.keyIndex, undefined, reason, status, minutes, args.key)
    return 'continue'
  }

  if (status === 503 && ['provider_unavailable', 'service_paused'].includes(code)) return 'unhandled'
  return 'unhandled'
}

function recordAttempt(attempt: TextAiAttemptDiagnostics) {
  recentAttempts = [...recentAttempts, attempt].slice(-50)
  const label = attempt.ok ? 'ok' : 'failed'
  const error = attempt.error ? redactSecrets(attempt.error).slice(0, 220) : undefined
  console.info('[text-ai-router]', label, {
    provider: attempt.provider,
    model: attempt.model,
    keyIndex: attempt.keyIndex,
    ms: attempt.ms,
    status: attempt.status,
    requestId: attempt.requestId,
    error,
  })
}

const GEMINI_LIVE_ROUTER_MODEL = 'gemini-live'

export type GeminiLiveRouterKey = { key: string; keyIndex: number }

function isAuthOrNoBalanceMemoryCooling(provider: string, key: string): boolean {
  const item = activeMemoryCooldown(provider, key)
  if (!item) return false
  if (item.status !== undefined && item.status !== null) {
    const status = Number(item.status)
    return status === 401 || status === 402 || status === 403
  }
  return /AUTH|UNAUTHENTICATED|PERMISSION_DENIED|API_KEY|NO_BALANCE|INSUFFICIENT|BILLING|PAYMENT_REQUIRED/i.test(item.reason)
}

function isGeminiLivePersistentCooling(values: Record<string, string>, keyIndex: number, keyValue?: string): boolean {
  if (persistentModelCooldown(values, 'GEMINI', keyIndex, GEMINI_LIVE_ROUTER_MODEL, keyValue)) return true
  const keyCooldown = persistentKeyCooldown(values, 'GEMINI', keyIndex, keyValue)
  if (!keyCooldown) return false
  const status = Number(keyCooldown.status || 0)
  return status === 401 || status === 402 || status === 403
}

export async function geminiKeysForLive(): Promise<GeminiLiveRouterKey[]> {
  const s = await settings()
  const persistentCooldowns = await loadPersistentCooldowns()
  return providerKeys(s, 'GEMINI')
    .map((key, index) => ({ key, keyIndex: index + 1 }))
    .filter(({ key, keyIndex }) => !isAuthOrNoBalanceMemoryCooling('GEMINI', key) && !isPersistentNoBalance(persistentCooldowns, 'GEMINI', keyIndex, key) && !isGeminiLivePersistentCooling(persistentCooldowns, keyIndex, key))
}

export function reportGeminiLiveKeySuccess(keyIndex: number, model: string, ms = 0): void {
  const at = new Date().toISOString()
  const safeModel = String(model || GEMINI_LIVE_ROUTER_MODEL).slice(0, 180)
  lastResult = { provider: 'GEMINI', model: safeModel, ok: true, at }
  recordAttempt({ provider: 'GEMINI', model: safeModel, keyIndex, ok: true, ms: Math.max(0, Math.floor(ms || 0)), at })
}

export async function reportGeminiLiveKeyFailure(keyIndex: number, error: unknown): Promise<void> {
  const s = await settings()
  const key = providerKeys(s, 'GEMINI')[Math.max(0, keyIndex - 1)] || ''
  const status = statusFromError(error)
  const msg = redactSecrets((error as any)?.message || error).slice(0, 240)
  const model = String((error as any)?.model || GEMINI_LIVE_ROUTER_MODEL).slice(0, 180)
  const at = new Date().toISOString()
  const ms = Math.max(0, Math.floor(Number((error as any)?.ms || 0) || 0))
  lastResult = { provider: 'GEMINI', model, ok: false, error: msg, at }
  recordAttempt({ provider: 'GEMINI', model, keyIndex, ok: false, ms, status, error: msg, at })

  if (!key) return
  if (isNoBalanceLike(error)) {
    markCooldown('GEMINI', key, msg, 24 * 60, status)
    await markPersistentNoBalance('GEMINI', keyIndex, msg, status, key)
    return
  }
  if (isQuotaLike(error)) {
    const scope = classifyRateLimitScope(model, msg, status)
    const minutes = rateLimitCooldownMinutes(error, msg, model)
    if (scope === 'model') {
      markModelCooldown('GEMINI', key, model, msg, minutes, status)
      await markPersistentCooldown('GEMINI', keyIndex, model, msg, status, minutes, key)
    } else {
      markCooldown('GEMINI', key, msg, minutes, status)
      await markPersistentCooldown('GEMINI', keyIndex, undefined, msg, status, minutes, key)
    }
    return
  }
  if (isAuthLike(error)) {
    markCooldown('GEMINI', key, msg, 60, status)
    await markPersistentCooldown('GEMINI', keyIndex, GEMINI_LIVE_ROUTER_MODEL, msg, status, 60, key)
  }
}

async function callGemini(key: string, model: string, opts: TextAiCallOpts, observe?: (status:number)=>void, beforeTransport?:()=>void): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`
  const response = await fetchWithTimeout('Gemini', url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: toGeminiContents(opts),
      systemInstruction: { parts: [{ text: promptWithJsonInstruction(opts) }] },
      generationConfig: {
        maxOutputTokens: opts.maxOutputTokens ?? (opts.json ? 4096 : 2048),
        responseMimeType: opts.json ? 'application/json' : undefined,
        ...(opts.json && opts.geminiResponseJsonSchema
          ? { responseJsonSchema: opts.geminiResponseJsonSchema }
          : {}),
      },
    }),
  }, providerAttemptTimeoutMs(opts), opts.deadlineMs,beforeTransport)
  const data = await parseResponse(response,observe)
  if (!response.ok) throwHttp('Gemini', response.status, data, response)
  const text = (data?.candidates?.[0]?.content?.parts || []).map((p: any) => p?.text || '').join('\n').trim()
  if (!text) throw new Error('GEMINI_EMPTY_RESPONSE')
  return text
}

function extractOpenAiText(data: any): string {
  if (typeof data?.output_text === 'string') return data.output_text
  const chunks: string[] = []
  for (const item of data?.output || []) for (const part of item?.content || []) {
    if (typeof part?.text === 'string') chunks.push(part.text)
    if (typeof part?.content === 'string') chunks.push(part.content)
  }
  return chunks.join('\n').trim()
}

function openAiResponsesBody(model: string, opts: TextAiCallOpts) {
  return { model, input: toOpenAiResponsesInput(opts), max_output_tokens: Math.max(16, Number(opts.maxOutputTokens ?? (opts.json ? 4096 : 2048))) }
}

export function __testOpenAiResponsesBodyForTests(model: string, opts: TextAiCallOpts) {
  return openAiResponsesBody(model, opts)
}

async function callOpenAIResponses(s: Settings, key: string, model: string, opts: TextAiCallOpts, observe?: (status:number)=>void, beforeTransport?:()=>void): Promise<string> {
  const response = await fetchWithTimeout('OpenAI', `${s.openaiBaseUrl}/responses`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(openAiResponsesBody(model, opts)),
  }, providerAttemptTimeoutMs(opts), opts.deadlineMs,beforeTransport)
  const data = await parseResponse(response,observe)
  if (!response.ok) throwHttp('OpenAI', response.status, data, response)
  const text = extractOpenAiText(data)
  if (!text) throw new Error('OPENAI_EMPTY_RESPONSE')
  return text
}

async function callAnthropic(key: string, model: string, opts: TextAiCallOpts, observe?: (status:number)=>void, beforeTransport?:()=>void): Promise<string> {
  const messages = toAnthropicMessages(opts)
  const response = await fetchWithTimeout('Anthropic', 'https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, system: promptWithJsonInstruction(opts), messages, max_tokens: opts.maxOutputTokens ?? (opts.json ? 4096 : 2048) }),
  }, providerAttemptTimeoutMs(opts), opts.deadlineMs,beforeTransport)
  const data = await parseResponse(response,observe)
  if (!response.ok) throwHttp('Anthropic', response.status, data, response)
  const text = (data?.content || []).map((p: any) => p?.text || '').join('\n').trim()
  if (!text) throw new Error('ANTHROPIC_EMPTY_RESPONSE')
  return text
}

async function callZaiVision(model: string, opts: TextAiCallOpts): Promise<string> {
  const attachments = normalizedAttachments(opts)
  if (!attachments.length) throw new Error('ZAI_VISION_REQUIRES_ATTACHMENT')
  const { getZAI } = await import('@/lib/ai')
  const zai = await getZAI()
  if (opts.deadlineMs) remainingTimeoutMs(opts.deadlineMs, 1)
  const response = await zai.chat.completions.createVision({
    model,
    messages: [{ role: 'user', content: openAiVisionContent(opts, 'chat') }],
    thinking: { type: model.startsWith('glm-4.5') ? 'enabled' : 'disabled' },
  } as any)
  const text = String(response?.choices?.[0]?.message?.content || '').trim()
  if (!text) throw new Error('ZAI_EMPTY_RESPONSE')
  return text
}

// OpenAI-compatible gateways may return text as an array of content parts.
// Reasoning content is deliberately excluded: it is not an academic answer.
export function __testChatCompletionVisibleTextForTests(message: any): string {
  const content = message?.content
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content.map((part: any) => typeof part === 'string' ? part : (part?.type === 'text' && typeof part?.text === 'string' ? part.text : '')).filter(Boolean).join('\n').trim()
}

async function callChatCompletions(provider: string, baseUrl: string, key: string, model: string, opts: TextAiCallOpts, observe?: (status:number)=>void, beforeTransport?:()=>void): Promise<string> {
  const providerOpts = withNvidiaNoThinkDirective(provider, baseUrl, model, opts)
  if (isCustomTextAiProviderId(provider)) await assertPublicCustomTextAiUrl(baseUrl)
  const response = await fetchWithTimeout(provider, `${baseUrl}/chat/completions`, {
    method: 'POST',
    ...(isCustomTextAiProviderId(provider) ? { redirect: 'error' as const } : {}),
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      ...(provider === 'OPENROUTER' ? { 'HTTP-Referer': env('NEXT_PUBLIC_APP_URL') || 'https://academy.local', 'X-Title': 'AACT Academy' } : {}),
    },
    body: JSON.stringify(openAiChatCompletionsBody(provider, baseUrl, model, providerOpts)),
  }, providerRequestTimeoutMs(provider, providerOpts), providerOpts.deadlineMs,beforeTransport)
  const data = await parseResponse(response,observe)
  if (!response.ok) throwHttp(provider, response.status, data, response)
  await observeReportedPaid(provider, baseUrl, key, model, data, response)
  const choice = data?.choices?.[0] || {}
  const message = choice.message || {}
  const text = __testChatCompletionVisibleTextForTests(message)
  if (provider === 'APINEX' && opts.taskType === 'BOOK_ENRICH' && ['length', 'max_tokens', 'max_output_tokens'].includes(String(choice.finish_reason || '').toLowerCase())) {
    const err: any = new Error('BOOK_AI_RESPONSE_TRUNCATED')
    err.code = 'BOOK_AI_RESPONSE_TRUNCATED'
    err.finishReason = String(choice.finish_reason)
    throw err
  }
  if (!text) {
    const finish = String(choice.finish_reason || '').toLowerCase()
    const safeFinish = /^[a-z_]{1,40}$/.test(finish) ? finish : 'unknown'
    const diagnostic = provider === 'CUSTOM_421999B38709' ? ` (finish=${safeFinish}, reasoning=${Boolean(message?.reasoning_content || message?.reasoning)}, contentType=${Array.isArray(message?.content) ? 'array' : typeof message?.content})` : ''
    const err: any = new Error(`${provider}_EMPTY_RESPONSE${diagnostic}`)
    if (isNvidiaChatCompletionsRequest(provider, baseUrl) && message?.reasoning_content) err.code = 'EMPTY_RESPONSE'
    throw err
  }
  return text
}

async function callProvider(provider: ConcreteProvider, s: Settings, key: string, model: string, opts: TextAiCallOpts, paidReserved = false, observe?: (status:number)=>void, beforeTransport?:()=>void): Promise<string> {
  if (!paidReserved && await reportedPaidForKey(s, provider, key, model, opts.preserveDbSettingsConnectionError)) throw new ReportedPaidModelSkipped()
  // The reservation may have waited on a database lock. Check again
  // before entering any adapter, including SDK paths without fetch.
  if (opts.deadlineMs) remainingTimeoutMs(opts.deadlineMs, 1)
  if (provider === 'GEMINI') return callGemini(key, model, opts, observe,beforeTransport)
  if (provider === 'OPENAI') return callOpenAIResponses(s, key, model, opts, observe,beforeTransport)
  if (provider === 'ANTHROPIC') return callAnthropic(key, model, opts, observe,beforeTransport)
  if (provider === 'ZAI' && hasVisionAttachments(opts)) return callZaiVision(model, opts)
  return callChatCompletions(provider, baseFor(s, provider), key, model, opts, observe,beforeTransport)
}

function tryRepairJsonText(raw: string): { ok: true; text: string } | { ok: false; reason: string } {
  const source = stripThinkBlocks(String(raw || '')).trim()
  const candidates: string[] = []
  const stripped = source
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```$/i, '')
    .trim()
  candidates.push(stripped)
  const firstObject = stripped.indexOf('{')
  const lastObject = stripped.lastIndexOf('}')
  if (firstObject >= 0 && lastObject > firstObject) candidates.push(stripped.slice(firstObject, lastObject + 1))
  const firstArray = stripped.indexOf('[')
  const lastArray = stripped.lastIndexOf(']')
  if (firstArray >= 0 && lastArray > firstArray) candidates.push(stripped.slice(firstArray, lastArray + 1))
  for (const candidate of candidates) {
    const normalized = candidate
      .replace(/[“”]/g, '"')
      .replace(/[‘’]/g, "'")
      .replace(/,\s*([}\]])/g, '$1')
      .trim()
    try {
      return { ok: true, text: JSON.stringify(JSON.parse(normalized)) }
    } catch {
      // Try the next extracted candidate before failing the JSON response.
    }
  }
  return { ok: false, reason: 'INVALID_JSON_RESPONSE' }
}

export function __testTryRepairJsonTextForTests(raw: string): { ok: true; text: string } | { ok: false; reason: string } {
  return tryRepairJsonText(raw)
}

export function __testNvidiaCompatSmartFilterSmokeForTests(): { models: string[]; firstWindow: string[]; secondWindow: string[]; repairedJson: string } {
  const rows = [
    { id: 'nvidia/embed-qa' },
    { id: 'meta/llama-3.3-70b-coder' },
    { id: 'qwen/qwen3-8b-instruct' },
    { id: 'nvidia/vila-vlm' },
    { id: 'moonshotai/kimi-k2.6' },
    { id: 'mistralai/mistral-large' },
    { id: 'nvidia/llama-3.1-nemotron-ultra-253b-v1' },
    { id: 'openai/gpt-oss-120b' },
    { id: 'moonshotai/kimi-k2-instruct-0905' },
    { id: 'qwen/qwen3-235b-a22b' },
    { id: 'deepseek-ai/deepseek-v3.2' },
    { id: 'nvidia/nemotron-3-super-120b-a12b' },
    { id: 'mistralai/mistral-large-3-675b-instruct-2512' },
  ]
  const models = nvidiaDiscoveredTextModelsFromRows(rows)
  const expected = [
    'deepseek-ai/deepseek-v3.2',
    'qwen/qwen3-235b-a22b',
    'moonshotai/kimi-k2-instruct-0905',
    'openai/gpt-oss-120b',
    'mistralai/mistral-large-3-675b-instruct-2512',
    'nvidia/nemotron-3-super-120b-a12b',
  ]
  if (JSON.stringify(models) !== JSON.stringify(expected)) throw new Error('NVIDIA_SMART_FILTER_TEST_FAILED')
  const firstWindow = __testNvidiaRoundRobinProviderModelsForTests(models, 1)
  const secondWindow = __testNvidiaRoundRobinProviderModelsForTests(models, 2)
  if (firstWindow.length !== 4 || secondWindow.length !== 4 || firstWindow[0] === secondWindow[0]) throw new Error('NVIDIA_ROUND_ROBIN_TEST_FAILED')
  const repaired = tryRepairJsonText('<think>internal reasoning</think>{"ok":true}')
  if (!repaired.ok || repaired.text !== '{"ok":true}') throw new Error('NVIDIA_THINK_STRIP_TEST_FAILED')
  const nemotronBody = __testOpenAiChatCompletionsBodyForTests('OPENAI_COMPAT', 'https://integrate.api.nvidia.com/v1', 'nvidia/nemotron-3-super-120b-a12b', { system: 'sys', history: [], maxOutputTokens: 32 }) as any
  if (nemotronBody?.chat_template_kwargs?.enable_thinking !== false || nemotronBody.max_tokens !== 1024) throw new Error('NVIDIA_NEMOTRON_BODY_TEST_FAILED')
  const gptOssBody = __testOpenAiChatCompletionsBodyForTests('OPENAI_COMPAT', 'https://integrate.api.nvidia.com/v1', 'openai/gpt-oss-20b', { system: 'sys', history: [], maxOutputTokens: 32 }) as any
  if (gptOssBody.reasoning_effort !== 'low' || gptOssBody.max_tokens !== 1024) throw new Error('NVIDIA_GPT_OSS_BODY_TEST_FAILED')
  const otherBody = __testOpenAiChatCompletionsBodyForTests('GROQ', 'https://api.groq.com/openai/v1', 'llama-3.3-70b-versatile', { system: 'sys', history: [], maxOutputTokens: 32 }) as any
  if (otherBody.chat_template_kwargs || otherBody.reasoning_effort || otherBody.max_tokens !== 32) throw new Error('NON_NVIDIA_BODY_CHANGED')
  const intersected = __testNvidiaStaticIntersectionForTests(['openai/gpt-oss-120b'])
  if (JSON.stringify(intersected) !== JSON.stringify(['openai/gpt-oss-120b'])) throw new Error('NVIDIA_STATIC_INTERSECTION_TEST_FAILED')
  return { models, firstWindow, secondWindow, repairedJson: repaired.text }
}

class ChatAttemptLimitError extends Error {}
async function callProviderWithJsonRepair(provider: ConcreteProvider, s: Settings, key: string, model: string, opts: TextAiCallOpts, paid: boolean, consumeAttempt?: () => void, quotaDispatch?: QuotaDispatch): Promise<{ text: string; jsonOk?: boolean; retriedJson?: boolean } | null> {
  if(!quotaDispatch) consumeAttempt?.()
  const first = await callWithBudget(provider, s, key, model, opts, paid, quotaDispatch, consumeAttempt)
  if (first === null) return null
  if (!opts.json) return { text: first }
  if (opts.geminiResponseJsonSchema) {
    // Do not extract objects from arrays, repair broken structure or rewrite
    // literal quotations in schema-bound reports. Validate the exact response.
    try {
      const parsed: unknown = JSON.parse(first)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('ROOT_OBJECT_REQUIRED')
      return { text: first, jsonOk: true }
    } catch {
      const error = Object.assign(new Error('SCHEMA_VALIDATION_FAILED: expected one JSON object'), { code: 'SCHEMA_VALIDATION_FAILED' })
      throw error
    }
  }
  const repaired = tryRepairJsonText(first)
  if (repaired.ok) return { text: repaired.text, jsonOk: true }

  if(!quotaDispatch) consumeAttempt?.()
  const retry = await callWithBudget(provider, s, key, model, {
    ...opts,
    ...(provider === 'APINEX' && opts.taskType === 'BOOK_ENRICH' ? { apinexPromptOnlyJson: true } : {}),
    system: `${opts.system}\n\nإعادة إلزامية: الرد السابق لم يكن JSON صالحاً. أعد JSON فقط بدون أي نص تمهيدي أو Markdown أو شرح.`,
    history: [
      ...opts.history,
      { role: 'model', text: first.slice(0, 2000) },
      { role: 'user', text: 'أعد نفس المطلوب بصيغة JSON صالحة فقط، بدون أي نص خارج JSON.' },
    ],
  }, paid, quotaDispatch, consumeAttempt)
  if (retry === null) return null
  const repairedRetry = tryRepairJsonText(retry)
  if (repairedRetry.ok) return { text: repairedRetry.text, jsonOk: true, retriedJson: true }
  const error: any = new Error('INVALID_JSON_RESPONSE')
  error.code = 'INVALID_JSON_RESPONSE'
  throw error
}

function candidateKeys(provider: ConcreteProvider, s: Settings): string[] {
  const keys = providerKeys(s, provider)
  const available = keys.filter((key) => !isCooling(provider, key))
  return available.length ? available : keys
}

function routerReasonBucket(attempt: TextAiAttemptDiagnostics): string {
  if (attempt.failureKind === 'NO_BALANCE') return 'no_balance'
  if (attempt.failureKind === 'QUOTA_EXHAUSTED') return 'rate_limit'
  const msg = String(attempt.error || '').toLowerCase()
  if (attempt.status === 404 && /no longer available|does not exist|not found/.test(msg)) return 'dead_model'
  if (attempt.status === 402 || /balance|recharge|top.?up|payment required/.test(msg)) return 'no_balance'
  if (attempt.status === 429 || /rate.?limit|too many requests|resource exhausted|quota/.test(msg)) return 'rate_limit'
  if (attempt.status === 504 || /timeout|deadline|abort/.test(msg)) return 'timeout'
  if (attempt.status === 503 || /high demand|overloaded|capacity/.test(msg)) return 'high_demand'
  // Step 5/6b — the OCR quality gate is a distinct failure bucket so the
  // scorer can demote a model in VISION rank for failing the gate
  // (validate() garbage / empty OCR output), not just for HTTP errors.
  if (/ocr_text_failed_verification|ocr_all_pages_empty|ocr_returned_no_text/.test(msg)) return 'ocr_gate_failed'
  if (/validation_rejected|invalid_json|invalid json|invalid_type|empty_batch_after_structural_validation|schema|zod/.test(msg)) return 'schemaFail'
  if (/invalid|json/.test(msg)) return 'invalid_response'
  return attempt.ok ? 'ok' : 'other'
}

function logRouterSummary(attempts: TextAiAttemptDiagnostics[], ok: boolean): void {
  const counts: Record<string, number> = {}
  for (const attempt of attempts) counts[routerReasonBucket(attempt)] = (counts[routerReasonBucket(attempt)] || 0) + 1
  console.info('[text-ai-router] summary', { ok, attempts: attempts.length, counts })
}

function academicProviderUnavailable(attempts: TextAiAttemptDiagnostics[]): Error {
  const activeCooldowns = [...cooldowns.values()].filter((item) => item.until > Date.now())
  const err: any = new Error('AI_ACADEMIC_PROVIDER_UNAVAILABLE')
  err.code = 'AI_ACADEMIC_PROVIDER_UNAVAILABLE'
  err.retryAt = activeCooldowns.length ? new Date(Math.min(...activeCooldowns.map((item) => item.until))).toISOString() : null
  err.attempts = attempts
  return err
}

export function __testAcademicProviderUnavailableCodeForTests(): string {
  return (academicProviderUnavailable([]) as any).code
}

function verifierUnavailable(attempts: TextAiAttemptDiagnostics[]): Error {
  const err: any = new Error('AI_VERIFIER_UNAVAILABLE')
  err.code = 'AI_VERIFIER_UNAVAILABLE'
  err.attempts = attempts
  return err
}

function verifierSameFamilyUnavailable(attempts: TextAiAttemptDiagnostics[]): Error {
  const err: any = new Error('AI_VERIFIER_SAME_FAMILY')
  err.code = 'AI_VERIFIER_SAME_FAMILY'
  err.attempts = attempts
  return err
}

function normalizedFamilyInput(model: string): string {
  return String(model || '').trim().toLowerCase()
    .replace(/^models\//, '')
    .replace(/^google\//, '')
    .replace(/^anthropic\//, '')
    .replace(/^openai\//, '')
    .replace(/^meta-llama\//, '')
    .replace(/^qwen\//, '')
    .replace(/^deepseek\//, '')
    .replace(/^mistralai\//, '')
    .replace(/^moonshotai\//, '')
    .replace(/^cohere\//, '')
}

export function modelFamily(model: string): string {
  const normalized = normalizedFamilyInput(model)
  if (/gemini|gemma/.test(normalized)) return 'gemini'
  if (/\bgpt[-_]?|gpt[-_]?oss|o\d(?:[-_]|$)|chatgpt/.test(normalized)) return 'gpt'
  if (/claude|sonnet|opus|haiku/.test(normalized)) return 'claude'
  if (/llama|codellama/.test(normalized)) return 'llama'
  if (/qwen/.test(normalized)) return 'qwen'
  if (/deepseek/.test(normalized)) return 'deepseek'
  if (/mistral|mixtral/.test(normalized)) return 'mistral'
  if (/glm/.test(normalized)) return 'glm'
  if (/nemotron/.test(normalized)) return 'nemotron'
  if (/minimax/.test(normalized)) return 'minimax'
  if (/kimi|moonshot/.test(normalized)) return 'kimi'
  if (/grok/.test(normalized)) return 'grok'
  if (/phi(?:[-_\d]|$)/.test(normalized)) return 'phi'
  if (/command|cohere/.test(normalized)) return 'cohere'
  if (/\byi(?:[-_\d]|$)/.test(normalized)) return 'yi'
  if (/ernie/.test(normalized)) return 'ernie'
  if (/hunyuan/.test(normalized)) return 'hunyuan'
  if (/\bling(?:[-_\d.]|$)/.test(normalized)) return 'ling'
  return 'unknown'
}

function rankFamily(model: string): string {
  const normalized = normalizedFamilyInput(model)
  if (/gpt[-_]?oss/.test(normalized)) return 'gpt-oss'
  if (/claude|sonnet|opus|haiku/.test(normalized)) return 'claude'
  if (/\bgpt[-_]?|o\d(?:[-_]|$)|chatgpt/.test(normalized)) return 'gpt'
  if (/gemini|gemma/.test(normalized)) return 'gemini'
  if (/deepseek/.test(normalized)) return 'deepseek'
  if (/qwen/.test(normalized)) return 'qwen'
  if (/glm/.test(normalized)) return 'glm'
  if (/kimi|moonshot/.test(normalized)) return 'kimi'
  if (/grok/.test(normalized)) return 'grok'
  if (/llama|codellama/.test(normalized)) return 'llama'
  return 'other'
}

function excludedConcreteProviders(excludeProviders?: readonly TextAiProvider[]): Set<ConcreteProvider> {
  return new Set((excludeProviders || []).filter((provider): provider is ConcreteProvider => provider !== 'AUTO'))
}

function excludedModelFamilies(excludeModelFamilies?: readonly string[]): Set<string> {
  return new Set((excludeModelFamilies || []).map(modelFamily).filter(Boolean))
}

function modelFamilyAllowed(model: string, excludedFamilies: Set<string>): boolean {
  return !excludedFamilies.has(modelFamily(model))
}

export function __testQuestionVerifierCandidatePlan(args: { preferred?: TextAiPreferredModel[]; fallback?: TextAiPreferredModel[]; generatorProvider?: TextAiProvider; generatorModel?: string; cooldown?: string[]; noBalance?: string[] }) {
  const excludedProvider = args.generatorProvider && args.generatorProvider !== 'AUTO' ? args.generatorProvider : null
  const excludedFamily = modelFamily(args.generatorModel || '')
  const cooldown = new Set(args.cooldown || [])
  const noBalance = new Set(args.noBalance || [])
  const diagnostics: string[] = []
  const ordered: TextAiPreferredModel[] = []
  for (const item of [...(args.preferred || []), ...(args.fallback || [])]) {
    const key = `${item.provider}:${item.model}`
    if (excludedProvider && item.provider === excludedProvider && item.model.toLowerCase() === String(args.generatorModel || '').toLowerCase()) diagnostics.push(`${key} SAME_MODEL_AS_GENERATOR`)
    else if (excludedFamily && modelFamily(item.model) === excludedFamily) diagnostics.push(`${key} SAME_FAMILY_AS_GENERATOR`)
    else if (cooldown.has(key) || cooldown.has(item.provider)) diagnostics.push(`${key} COOLDOWN`)
    else if (noBalance.has(key) || noBalance.has(item.provider)) diagnostics.push(`${key} NO_BALANCE`)
    else ordered.push(item)
  }
  return { ordered, diagnostics }
}

function isVerifierCall(opts: TextAiCallOpts): boolean {
  return (opts.purpose === 'REVIEW' && opts.taskLevel === 'ACADEMIC_CRITICAL')
    || (opts.excludeProviders || []).some((provider) => provider !== 'AUTO')
}

function providerModelListContains(list: readonly TextAiPreferredModel[], provider: ConcreteProvider, model: string): boolean {
  return list.some((item) => item.provider === provider && item.model.toLowerCase() === model.toLowerCase())
}

// D2.1b: per-call hard restriction (stage-profile allowlist). Returns the
// subset of `models` allowed for `provider`, or the list unchanged when
// no restriction was requested.
function applyModelRestriction(models: string[], provider: string, restrictToModels?: readonly TextAiPreferredModel[]): string[] {
  if (!restrictToModels?.length) return models
  const allowed = new Set(restrictToModels.filter((m) => m.provider === provider).map((m) => m.model.toLowerCase()))
  return models.filter((model) => allowed.has(model.toLowerCase()))
}

export function __testApplyModelRestrictionForTests(models: string[], provider: string, restrictToModels?: readonly TextAiPreferredModel[]): string[] {
  return applyModelRestriction(models, provider, restrictToModels)
}

// For a schema-bound scientific report, intersect the router's candidate
// pool with the configured academic allowlist. Do not override paid,
// health, cooldown, stage restrictions or the AUTO qualified ranking.
// Models retired for a particular test key are not globally blacklisted.
function structuredReportCandidateAllowed(s: Settings, provider: ConcreteProvider, model: string): boolean {
  return providerModelListContains(s.academicAllowlist, provider, model)
    && academicModelAllowed(provider, model)
    && modelCapabilityAllowed(model)
    && !/computer[-_. ]?use/i.test(model)
}

function strictCandidateModelsForRequest(s: Settings, provider: ConcreteProvider, models: string[], taskLevel: TextAiTaskLevel, verifierCall: boolean, autoOverride = false): string[] {
  // Music/video generators cannot return a text verdict. Recheck the final
  // verifier pool so a saved ranking, explicit preference or sticky pin
  // cannot reintroduce them. This does not change generation candidates.
  if (verifierCall) models = models.filter((model) => !/(?:^|[/:])(?:lyria|veo)(?:$|[-_.0-9])/i.test(model.trim()))
  // Auto's qualified ranking replaces manual model selections. The
  // independence and payment checks still run on the actual candidates.
  if (autoOverride) return models
  if (verifierCall) return s.verifierStrict ? models.filter((model) => providerModelListContains(s.verifierPreferred, provider, model)) : models
  if (taskLevel !== 'GENERAL' && s.academicAllowlistStrict) return models.filter((model) => providerModelListContains(s.academicAllowlist, provider, model))
  return models
}

export function __testStrictCandidateModelsForTests(args: { provider: TextAiProvider; models: string[]; taskLevel?: TextAiTaskLevel; verifierCall?: boolean; academicAllowlist?: string; academicStrict?: boolean; verifierPreferred?: string; verifierStrict?: boolean; autoOverride?: boolean }): string[] {
  const provider = normalizeProvider(args.provider)
  if (provider === 'AUTO') return []
  const s = {
    academicAllowlist: parseAcademicAllowlist(args.academicAllowlist || DEFAULT_ACADEMIC_ALLOWLIST),
    academicAllowlistStrict: args.academicStrict === true,
    verifierPreferred: parseProviderModelList(args.verifierPreferred || ''),
    verifierStrict: args.verifierStrict === true,
  } as Settings
  return strictCandidateModelsForRequest(s, provider, args.models, args.taskLevel || 'GENERAL', args.verifierCall === true, args.autoOverride === true)
}

function stickyScopeForRequest(s: Settings, opts: TextAiCallOpts, verifierCall: boolean, taskLevel: TextAiTaskLevel): string | null {
  // Synthetic background probes must not take over a real task's sticky pin.
  if (opts.skipAutoSelection) return null
  if (opts.stickyScope) return opts.stickyScope
  if (!s.autoMode && (!s.stickyOnSuccess || (taskLevel === 'GENERAL' && !verifierCall))) return null
  const route = clean(opts.taskType || opts.purpose || 'CHAT') || 'CHAT'
  return `${route}:${verifierCall ? 'verify' : 'gen'}`
}

function autoStickySettingKey(scope: string): string {
  return `AI_AUTO_STICKY:${createHash('sha256').update(scope).digest('hex').slice(0, 24)}`
}

function stickyVerifierFamilyBlocked(s: Settings, opts: TextAiCallOpts, sticky: StickyModel, excludedFamilies: Set<string>, allowAlborihiCrossFamilyVerifier: boolean): boolean {
  if (!isVerifierCall(opts)) return false
  const family = sticky.provider === 'ALBORIHI' && allowAlborihiCrossFamilyVerifier ? alborihiModelFamily(s, sticky.model) : modelFamily(sticky.model)
  return family !== 'unknown' && excludedFamilies.has(family)
}

async function resolveUsableStickyModel(args: {
  s: Settings
  opts: TextAiCallOpts
  scope: string | null
  preferredModels: TextAiPreferredModel[]
  orderedProviders: ConcreteProvider[]
  taskLevel: TextAiTaskLevel
  verifierCall: boolean
  excludedFamilies: Set<string>
  persistentCooldowns: Record<string, string>
  attachments: TextAiAttachment[]
  exploreModels: boolean
  autoOverride: boolean
  allowAlborihiCrossFamilyVerifier: boolean
  estimatedPaidCost: number
}): Promise<{ sticky: StickyModel | null; deleteSticky: boolean }> {
  if (!args.scope) return { sticky: null, deleteSticky: false }
  const sticky = stickyModels.get(args.scope)
  if (!sticky || !args.orderedProviders.includes(sticky.provider)) return { sticky: null, deleteSticky: false }
  if (stickyVerifierFamilyBlocked(args.s, args.opts, sticky, args.excludedFamilies, args.allowAlborihiCrossFamilyVerifier)) return { sticky: null, deleteSticky: false }
  const keys = providerKeys(args.s, sticky.provider)
  const keyIndex = keys.indexOf(sticky.key) + 1
  if (keyIndex <= 0) return { sticky: null, deleteSticky: false }
  if (isPersistentModelDead(args.persistentCooldowns, sticky.provider, sticky.model)) return { sticky: null, deleteSticky: true }
  if (isPersistentNoBalance(args.persistentCooldowns, sticky.provider, keyIndex, sticky.key)) return { sticky: null, deleteSticky: true }
  if (activeMemoryCooldown(sticky.provider, sticky.key) || activeMemoryModelCooldown(sticky.provider, sticky.key, sticky.model)) return { sticky: null, deleteSticky: false }
  if (persistentKeyCooldown(args.persistentCooldowns, sticky.provider, keyIndex, sticky.key) || persistentModelCooldown(args.persistentCooldowns, sticky.provider, keyIndex, sticky.model, sticky.key)) return { sticky: null, deleteSticky: false }
  if (sticky.provider === 'OPENAI_COMPAT' && args.s.openaiCompatTier === 'PAID' && !(await paidBudgetAvailable(args.s, args.estimatedPaidCost, false, args.opts.preserveDbSettingsConnectionError))) return { sticky: null, deleteSticky: true }

  const providerPreferredModels = args.preferredModels.filter((item) => item.provider === sticky.provider).map((item) => item.model)
  const fallbackModels = args.autoOverride || (args.verifierCall && args.s.verifierStrict) ? [] : await modelFallbacks(args.s, sticky.provider, args.taskLevel, args.exploreModels, args.opts.purpose)
  const sameProviderAlborihiReview = args.allowAlborihiCrossFamilyVerifier && sticky.provider === 'ALBORIHI'
  const discoveredAlborihiModels = sameProviderAlborihiReview ? freeModelDiscoveryEntry('ALBORIHI', args.s) : null
  const candidateModels = strictCandidateModelsForRequest(args.s, sticky.provider, [...new Set([...providerPreferredModels, ...fallbackModels])], args.taskLevel, args.verifierCall, args.autoOverride)
    .filter((model) => !discoveredAlborihiModels?.discoveryOk || discoveredAlborihiModels.models.some((id) => id.toLowerCase() === model.toLowerCase()))
  const eligibleFamily = (model: string) => {
    if (!sameProviderAlborihiReview) return modelFamilyAllowed(model, args.excludedFamilies)
    const family = alborihiModelFamily(args.s, model)
    return family !== 'unknown' && !args.excludedFamilies.has(family)
  }
  const baseModels = candidateModels
    .filter(eligibleFamily)
    .filter((model) => modelSupportsVisionAttachment(sticky.provider, model, modelCapabilitiesFor(sticky.provider, args.s, model), args.attachments))
  return { sticky: baseModels.includes(sticky.model) ? sticky : null, deleteSticky: false }
}

export function __testStickyScopeForTests(args: { stickyOnSuccess?: boolean; stickyScope?: string; purpose?: TextAiPurpose; taskType?: string; verifierCall?: boolean; taskLevel?: TextAiTaskLevel }): string | null {
  return stickyScopeForRequest({ stickyOnSuccess: args.stickyOnSuccess === true } as Settings, { system: '', history: [], stickyScope: args.stickyScope, purpose: args.purpose, taskType: args.taskType } as TextAiCallOpts, args.verifierCall === true, args.taskLevel || 'ACADEMIC_CRITICAL')
}

export function __testStickyCandidateOrderForTests(args: { stickyOnSuccess?: boolean; scope?: string; provider?: TextAiProvider; model?: string; key?: string; candidates: string[]; verifierCall?: boolean; generatorModel?: string; cooldown?: boolean; noBalance?: boolean; modelDead?: boolean; strictCandidates?: string[]; taskLevel?: TextAiTaskLevel }): string[] {
  __resetTextAiStateForTests()
  const provider = normalizeProvider(args.provider || 'ALBORIHI')
  if (provider === 'AUTO') return args.candidates
  const scope = stickyScopeForRequest({ stickyOnSuccess: args.stickyOnSuccess === true } as Settings, { system: '', history: [], stickyScope: args.scope, purpose: 'GENERATION' } as TextAiCallOpts, args.verifierCall === true, args.taskLevel || 'ACADEMIC_CRITICAL')
  if (scope && args.model && args.key) stickyModels.set(scope, { provider, model: args.model, key: args.key, at: Date.now() })
  const sticky = scope ? stickyModels.get(scope) : null
  if (!sticky) return args.candidates
  if (args.verifierCall && modelFamily(sticky.model) === modelFamily(args.generatorModel || '')) return args.candidates
  if (args.cooldown || args.noBalance || args.modelDead) return args.candidates
  const allowed = args.strictCandidates || args.candidates
  if (!allowed.includes(sticky.model) || !args.candidates.includes(sticky.model)) return args.candidates
  return [sticky.model, ...args.candidates.filter((model) => model !== sticky.model)]
}

function utcDateKey(): string {
  return new Date().toISOString().slice(0, 10)
}

function utcMonthKey(): string {
  return new Date().toISOString().slice(0, 7)
}

function estimatedPaidCostUsd(opts: TextAiCallOpts): number {
  const configured = Number(env('AI_PAID_DEFAULT_CALL_COST_USD'))
  if (Number.isFinite(configured) && configured > 0) return configured
  const approxInput = opts.history.reduce((sum, item) => sum + String(item.text || '').length, 0) / 4
  const approxOutput = Number(opts.maxOutputTokens || (opts.json ? 4096 : 2048))
  return Math.max(0.002, ((approxInput + approxOutput) / 1000) * 0.01)
}

async function paidBudgetAvailable(s: Settings, estimatedCost: number, autoPaid = false, preserveDbError = false): Promise<boolean> {
  if (s.paidUsageMode === 'off') return false
  if (!autoPaid && s.openaiCompatTier !== 'PAID') return true
  const dayKey = `AI_PAID_SPEND:DAY:${utcDateKey()}`
  const monthKey = `AI_PAID_SPEND:MONTH:${utcMonthKey()}`
  try {
    const values = await settingStore().read([dayKey, monthKey])
    const day = Number(values[dayKey] || 0) || 0
    const month = Number(values[monthKey] || 0) || 0
    if (s.paidDailyLimitUsd > 0 && day + estimatedCost > s.paidDailyLimitUsd) return false
    if (s.paidMonthlyLimitUsd > 0 && month + estimatedCost > s.paidMonthlyLimitUsd) return false
    return true
  } catch (error) {
    rethrowDbConnectionIfPreserved(error, preserveDbError)
    return false
  }
}

class PaidReservationInterrupted extends Error {
  constructor(readonly dbError: unknown) {
    super('AI_PAID_RESERVATION_INTERRUPTED')
  }
}

// One transaction takes day then month in fixed order. PostgreSQL evaluates
// the conflict predicate against the locked row, including concurrent commits.
// Never hold a transaction open while waiting for the provider.
async function adjustPaidSpend(s: Settings, date: string, amount: number, preserveDbError = false): Promise<boolean> {
  const counters: [string, number][] = [
    [`AI_PAID_SPEND:DAY:${date}`, s.paidDailyLimitUsd],
    [`AI_PAID_SPEND:MONTH:${date.slice(0, 7)}`, s.paidMonthlyLimitUsd],
  ]
  try {
    const store = injectedStore
    if (store) {
      // In-memory test stores expose atomic increments instead of SQL.
      if (!store.increment) return false
      const changed: string[] = []
      for (const [key, limit] of counters) {
        const total = await store.increment(key, amount)
        changed.push(key)
        if (amount > 0 && limit > 0 && total > limit) {
          for (const item of changed) await store.increment(item, -amount)
          return false
        }
      }
      return true
    }
    if (!hasDatabaseUrl()) return false
    await db.$transaction(async tx => {
      for (const [key, limit] of counters) {
        if (amount > 0 && limit > 0 && amount > limit) throw new Error('AI_PAID_LIMIT')
        if (amount < 0) {
          // Never recreate a missing counter as a negative credit.
          const released = await tx.$executeRaw`
            UPDATE "Setting" SET "value" = ("value"::numeric + ${String(amount)}::numeric)::text, "updatedAt" = NOW()
            WHERE "key" = ${key} AND "value"::numeric >= ${String(-amount)}::numeric
          `
          if (released !== 1) throw new Error('AI_PAID_RELEASE')
          continue
        }
        const changed = await tx.$executeRaw`
          INSERT INTO "Setting" ("key", "value", "updatedAt")
          VALUES (${key}, ${String(amount)}, NOW())
          ON CONFLICT ("key") DO UPDATE SET
            "value" = (COALESCE(NULLIF("Setting"."value", ''), '0')::numeric + EXCLUDED."value"::numeric)::text,
            "updatedAt" = NOW()
          WHERE ${String(limit)}::numeric = 0 OR
            COALESCE(NULLIF("Setting"."value", ''), '0')::numeric + EXCLUDED."value"::numeric <= ${String(limit)}::numeric
        `
        if (changed !== 1) throw new Error('AI_PAID_LIMIT')
      }
    })
    return true
  } catch (error) {
    // No provider request has been issued for THIS reservation, although
    // a JSON-repair caller already completed (and was charged for) its
    // first call. A lost commit acknowledgement is not evidence that the
    // counters are zero, so never compensate or replay it here: the
    // checkpoint resumes later and may repeat the work from its save point.
    if (preserveDbError && dbConnectionErrorCode(error)) throw new PaidReservationInterrupted(error)
    return false
  }
}

async function callWithBudget(provider: ConcreteProvider, s: Settings, key: string, model: string, opts: TextAiCallOpts, paid: boolean, quotaDispatch?:QuotaDispatch,consumeAttempt?:()=>void) {
  // JSON repair re-enters here without another iteration of the router.
  if (opts.deadlineMs) remainingTimeoutMs(opts.deadlineMs, 1)
  // Budget the adapter-effective system prompt and output ceiling, not
  // just caller input (NVIDIA adds an instruction/minimum output; native
  // OpenAI Responses also clamps output).
  const quotaInput=()=>{
    const actual = provider==='GEMINI'||provider==='ANTHROPIC'||provider==='OPENAI' ? opts : withNvidiaNoThinkDirective(provider,baseFor(s,provider),model,opts)
    const output=provider==='OPENAI'?Math.max(16,Number(actual.maxOutputTokens??(actual.json?4096:2048))):provider==='GEMINI'||provider==='ANTHROPIC'?(actual.maxOutputTokens??(actual.json?4096:2048)):chatCompletionsMaxTokens(provider,baseFor(s,provider),actual)
    return {...actual,system:promptWithJsonInstruction(actual),maxOutputTokens:output}
  }
  const dispatch = (paidReserved:boolean) => quotaDispatch ? quotaDispatch((observe,beforeTransport)=>callProvider(provider,s,key,model,opts,paidReserved,observe,beforeTransport),quotaInput(),opts.deadlineMs,consumeAttempt) : callProvider(provider,s,key,model,opts,paidReserved)
  if (!paid) return dispatch(false)
  const date = utcDateKey()
  const amount = estimatedPaidCostUsd(opts)
  if (s.paidUsageMode === 'off' || !Number.isFinite(amount) || !(await adjustPaidSpend(s, date, amount, opts.preserveDbSettingsConnectionError === true))) return null
  try {
    return await dispatch(true)
  } catch (error) {
    // Explicit rejections did not generate output. Keep the reservation on
    // ambiguous timeouts or lost responses, and on later validation errors.
    if (error instanceof UnsentDeadline || error instanceof LocalQuotaAdmissionDenied || error instanceof ChatAttemptLimitError || [401, 402, 403, 429].includes(statusFromError(error) || 0)) {
      await adjustPaidSpend(s, date, -amount)
    }
    throw error
  }
}

function rateWindowStart(window: 'rpm' | 'rpd') {
  const now = new Date()
  if (window === 'rpm') return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours(), now.getUTCMinutes()))
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
}

async function keyRateRetryAt(provider: ConcreteProvider, key: string, preserveDbError = false): Promise<number | null> {
  if (!hasDatabaseUrl()) return null
  const settingKey = `AI_KEY_LIMIT:${provider}`
  let raw: string
  try {
    raw = (await settingStore().read([settingKey]))[settingKey]
  } catch (error) {
    rethrowDbConnectionIfPreserved(error, preserveDbError)
    return null
  }
  if (!raw) return null
  try {
    const limits = JSON.parse(raw)
    const hash = keyHashForRateLimit(key)
    for (const window of ['rpm', 'rpd'] as const) {
      const max = Number(limits?.[window] || 0)
      if (!Number.isFinite(max) || max <= 0) continue
      const windowStart = rateWindowStart(window)
      await db.keyRateWindow.upsert({
        where: { keyHash_window_windowStart: { keyHash: hash, window, windowStart } },
        create: { keyHash: hash, window, windowStart, count: 1 },
        update: { count: { increment: 1 } },
      })
      const row = await db.keyRateWindow.findUnique({ where: { keyHash_window_windowStart: { keyHash: hash, window, windowStart } }, select: { count: true } })
      if ((row?.count || 0) > max) {
        if (window === 'rpd') return windowStart.getTime() + 86_400_000
        // A minute reset cannot make a daily-exhausted key usable. Read
        // the day without charging another slot for a rejected request.
        const daily = Number(limits.rpd)
        if (Number.isFinite(daily) && daily > 0) {
          const day = rateWindowStart('rpd')
          const used = await db.keyRateWindow.findUnique({
            where: { keyHash_window_windowStart: { keyHash: hash, window: 'rpd', windowStart: day } },
            select: { count: true },
          }).catch(error => {
            rethrowDbConnectionIfPreserved(error, preserveDbError)
            return null
          })
          if ((used?.count || 0) >= daily) return day.getTime() + 86_400_000
        }
        return windowStart.getTime() + 60_000
      }
    }
  } catch (error) {
    // Stop before contacting the provider. An increment may have committed
    // before the disconnect; do not replay or compensate it in this request.
    rethrowDbConnectionIfPreserved(error, preserveDbError)
    return null
  }
  return null
}

// Decision 3 (Haris 2026-11-24): classify a zero-qualified auto outcome
// from the stored evidence, persist a pending event ONLY for a proven
// empty pool (or a never-computed ranking), and return the typed error
// the caller throws. Best-effort throughout: a persistence failure must
// never turn a routing failure into a different error.
async function buildAutoNoModelError(args: {
  purpose: string
  excludedReasons: string[]
  bootstrap: AutoNoModelBootstrapSummary | null
  configuredProviders: string[]
  rankingUsed: AutoCandidate[]
  preserveDbError?: boolean
}): Promise<AutoNoModelError> {
  const purpose = String(args.purpose || 'CHAT').toUpperCase()
  const pendingKey = noModelPendingKey(purpose)
  let storedRowPresent = false
  let storedComputedAt: string | null = null
  let lastRefreshAllFailed = false
  let previousEvent = null as ReturnType<typeof parseNoModelPendingEvent>
  try {
    const autoRefresh = await import('./ai-auto-refresh')
    const rows = await settingStore().read([
      autoRankingKey(purpose),
      pendingKey,
      autoRefresh.AI_AUTO_LAST_REFRESH_KEY,
    ])
    const rankingRaw = String(rows[autoRankingKey(purpose)] || '')
    storedRowPresent = rankingRaw.trim().length > 0
    storedComputedAt = parseAutoRankingPayload(rankingRaw || '').computedAt
    const lastRefresh = autoRefresh.parseLastRefreshState(rows[autoRefresh.AI_AUTO_LAST_REFRESH_KEY] || '')
    const results = Object.values(lastRefresh.results || {})
    lastRefreshAllFailed = results.length > 0 && results.every((result) => result.discoveryOk === false)
    previousEvent = parseNoModelPendingEvent(rows[pendingKey] || '')
  } catch (error) {
    // A classified connection error is not evidence that no model exists.
    rethrowDbConnectionIfPreserved(error, args.preserveDbError === true)
    // Other reads are best-effort: classification falls back to the
    // bootstrap + ranking evidence already in hand.
  }
  const classification = classifyAutoNoModel({
    bootstrap: args.bootstrap,
    configuredProviders: args.configuredProviders,
    storedRowPresent,
    storedCandidates: args.rankingUsed,
    storedComputedAt,
    excludedReasons: args.excludedReasons,
    lastRefreshAllFailed,
  })
  if (classification.writeEvent) {
    try {
      // writeEvent is true only for PROVEN_EMPTY / NEVER_COMPUTED, so
      // this cast holds by construction of classifyAutoNoModel.
      const event = recordNoModelPendingEvent(previousEvent, {
        purpose,
        cause: classification.cause as 'PROVEN_EMPTY' | 'NEVER_COMPUTED',
        excludedReasons: args.excludedReasons,
        rankingComputedAt: storedComputedAt,
        bootstrap: args.bootstrap,
      })
      await settingStore().write(pendingKey, JSON.stringify(event))
    } catch {
      // Best-effort diagnostic persistence (same precedent as
      // recordQuestionVerifierNoCandidate): never break the request path.
    }
  }
  if (classification.cause === 'DISCOVERY_FAILED') {
    return new AutoNoModelError({
      code: 'AI_AUTO_DISCOVERY_FAILED',
      cause: 'DISCOVERY_FAILED',
      purpose,
      message: `AI_AUTO_DISCOVERY_FAILED:${purpose}`,
      excludedReasons: args.excludedReasons,
      pendingKey: null,
      failedProviders: [...(args.bootstrap?.failed || [])],
    })
  }
  if (classification.cause === 'BOOTSTRAP_IN_PROGRESS') {
    return new AutoNoModelError({
      code: 'AI_AUTO_BOOTSTRAP_IN_PROGRESS',
      cause: 'BOOTSTRAP_IN_PROGRESS',
      purpose,
      message: `AI_AUTO_BOOTSTRAP_IN_PROGRESS:${purpose}`,
      excludedReasons: args.excludedReasons,
      pendingKey: null,
    })
  }
  return new AutoNoModelError({
    code: 'AI_AUTO_NO_QUALIFIED_MODEL_FOR_TASK',
    cause: classification.cause,
    purpose,
    message: `AI_AUTO_NO_QUALIFIED_MODEL_FOR_TASK:${purpose}`,
    excludedReasons: args.excludedReasons,
    pendingKey,
  })
}

// Inventory may change between ranking and dispatch. Never interpret a
// stale FREE label or an account spend ceiling as fresh price evidence.
function pricingObservationScope(s: Settings, provider: ConcreteProvider): string | undefined {
  const keys = [...new Set(providerKeys(s, provider))].sort()
  return keys.length ? createHash('sha256').update(JSON.stringify([provider, baseFor(s, provider), keys])).digest('hex') : undefined
}

function autoCostTierAtDispatch(s: Settings, provider: ConcreteProvider, model: string, ranked?: Pick<AutoCandidate, 'costTier' | 'costEvidence' | 'costObservedAt' | 'costScope'>): 'free' | 'paid' | 'unknown' {
  if (reportedPaidForCurrentKeys(s, provider, model) || s.catalogPaid.has(provider + ':' + model.toLowerCase()) ||
      freeModelDiscoveryEntry(provider, s)?.paidModels?.some(id => id.toLowerCase() === model.toLowerCase()) ||
      Object.values(s.autoRankings).some(rows => rows.some(row => row.provider === provider && row.model.toLowerCase() === model.toLowerCase() && row.costTier === 'paid'))) return 'paid'
  const currentCatalog = modelCapabilitiesFor(provider, s, model)
  const tier = (row?: Pick<AutoCandidate, 'costTier' | 'costEvidence'>) =>
    autoCostTier({ provider, model, costTier: row?.costTier, costEvidence: row?.costEvidence },
      s.providerTiers[provider], s.autoPaidModels, s.autoCompatTier)
  // A known paid model stays paid irrespective of a stale/missing scope.
  // APInex's documented subscription-only names remain outside the free pool.
  if (tier() === 'paid' || ranked?.costTier === 'paid' || currentCatalog?.costTier === 'paid' ||
      ((provider === 'APINEX' || isCustomTextAiProviderId(provider)) && baseFor(s, provider) === APINEX_DEFAULT_BASE_URL && APINEX_SUBSCRIPTION_ONLY_MODELS.has(model.toLowerCase()))) return 'paid'
  const invalidScope = ranked?.costScope && (!ranked.costObservedAt || ranked.costObservedAt > Date.now() || Date.now() - ranked.costObservedAt >= 24 * 60 * 60_000 || ranked.costScope !== pricingObservationScope(s, provider))
  const entry = freeModelDiscoveryEntry(provider, s)
  const catalog = !invalidScope && ranked?.costObservedAt && entry && entry.at < ranked.costObservedAt ? null : currentCatalog
  return (!invalidScope && ranked && tier(ranked) === 'free') || (catalog && tier(catalog) === 'free') || tier() === 'free' ? 'free' : 'unknown'
}

function autoProbeCostTier(s: Settings, provider: ConcreteProvider, model: string) {
  return autoCostTierAtDispatch(s, provider, model, s.autoRankings.CHAT.find(c => c.provider === provider && c.model === model))
}

export async function textAiComplete(opts: TextAiCallOpts): Promise<string> {
  const attachments = normalizedAttachments(opts)
  const visionCall = attachments.length > 0
  const requestBudget = !visionCall && (opts.purpose ?? 'CHAT') === 'CHAT' &&
    (opts.taskLevel ?? 'GENERAL') === 'GENERAL' && !opts.skipAutoSelection
    ? campusChatBudget() : undefined
  if (requestBudget) {
    // Declarations bind the request even when this stage never visits the provider.
    for (const [provider, cap] of Object.entries(opts.maxProviderModels ?? {})) {
      if (typeof cap === 'number' && Number.isFinite(cap) && cap > 0)
        requestBudget.limits.set(provider, Math.min(requestBudget.limits.get(provider) ?? Infinity, Math.floor(cap)))
    }
    const deadlineMs = Math.min(requestBudget.deadlineMs,
      Number.isFinite(opts.deadlineMs) ? Number(opts.deadlineMs) : Infinity)
    if (Date.now() >= deadlineMs) throw deadlineExceeded()
    opts = { ...opts, deadlineMs }
  }
  const effectiveOpts = visionCall ? { ...opts, attachments, purpose: opts.purpose || 'VISION', deadlineMs: opts.deadlineMs || Date.now() + VISION_ATTEMPT_TIMEOUT_MS } : opts
  const preserveDbError = effectiveOpts.preserveDbSettingsConnectionError === true
  const baseSettings = await settings(preserveDbError)
  let taskSettings = baseSettings
  const taskPurpose = effectiveOpts.purpose || 'CHAT'
  if (!visionCall && taskPurpose==='CHAT' && (effectiveOpts.taskLevel||'GENERAL')==='GENERAL' && Number.isFinite(effectiveOpts.deadlineMs) && !effectiveOpts.skipAutoSelection && (baseSettings.quotaRegistryReadFailed || baseSettings.autoMode && baseSettings.quotaRegistryMalformed)) {
    // A settings read failure can hide the saved AUTO selection itself;
    // do not silently fall back to a route which bypasses configured caps.
    throw Object.assign(new Error('AI_QUOTA_REGISTRY_UNAVAILABLE'),{code:'AI_QUOTA_REGISTRY_UNAVAILABLE',retryAt:new Date(Date.now()+5000).toISOString()})
  }
  // Decision 3 (Haris 2026-11-24): the bootstrap result is evidence for
  // the choke point below — a failed discovery, a lost lease and a
  // proven-empty pool are three different answers, and only the last
  // one records a "no model" event for Haris to choose on.
  let bootstrapOutcome: AutoNoModelBootstrapSummary | null = null
  let bootstrapConfiguredProviders: string[] = []
  const computedAt = baseSettings.autoRankingDates[taskPurpose]
  // Reuse the catalog lease for expired rankings. A deadline-bound live
  // request never starts an additional sweep of a populated catalog.
  const stale = computedAt && !effectiveOpts.deadlineMs &&
    isAutoRankingStale({ computedAt }, baseSettings.autoConfig.refreshIntervalMinutes)
  if (baseSettings.autoMode && !effectiveOpts.skipAutoSelection &&
    (stale || !(baseSettings.autoRankings[taskPurpose] || []).some((item) => !clearObsoleteCostReason(item.excludedReason)))) {
    try {
      const autoRefresh = await import('./ai-auto-refresh')
      const providers = [...new Set([
        ...autoRefresh.ROUND_ROBIN_PROVIDERS,
        ...baseSettings.customProviders.filter((entry) => entry.enabled).map((entry) => entry.id),
      ])].filter((provider) => providerKeys(baseSettings, provider as ConcreteProvider).length > 0)
      bootstrapConfiguredProviders = [...providers]
      bootstrapOutcome = await autoRefresh.bootstrapAutoRankingsForTask({
        store: settingStore(),
        providers,
        capabilitiesForProvider: (provider: string) => textAiAutoCapabilitiesForProvider(provider, preserveDbError),
        preserveDbConnectionError: preserveDbError,
        timeBudgetMs: 10_000,
      })
      const key = autoRankingKey(taskPurpose)
      const raw = (await settingStore().read([key]))[key]
      const ranked = filterVoiceModelsFromTextRanking(parseAutoRanking(raw || ''))
      if (ranked.length) taskSettings = {
        ...baseSettings,
        autoRankings: { ...baseSettings.autoRankings, [taskPurpose]: ranked },
      }
    } catch (error) {
      rethrowDbConnectionIfPreserved(error, preserveDbError)
      // Discovery or its DB claim is unavailable: the last stored
      // ranking stays in place and the choke point below classifies the
      // outcome from the stored evidence instead of silently falling
      // back to manual. The hourly cron retries discovery on its own.
      bootstrapOutcome = null
    }
  }
  if (taskSettings.autoMode) await loadCatalogPaid(taskSettings, [...(taskSettings.autoRankings[taskPurpose] || []).map(c => c.provider), ...((effectiveOpts.restrictToModels || []).map(c => c.provider))], preserveDbError)
  const resolvedPolicy = resolveRouterPolicy(effectiveOpts.purpose, taskSettings, effectiveOpts.routerPolicy)
  const s: Settings = resolvedPolicy === taskSettings.policy ? taskSettings : { ...taskSettings, policy: resolvedPolicy }
  const taskLevel = effectiveOpts.taskLevel || 'GENERAL'
  const excluded = excludedConcreteProviders(effectiveOpts.excludeProviders)
  const excludedFamilies = excludedModelFamilies(effectiveOpts.excludeModelFamilies)
  const allowAlborihiCrossFamilyVerifier = effectiveOpts.allowAlborihiCrossFamilyVerifier === true
    && effectiveOpts.purpose === 'REVIEW'
    && taskLevel === 'ACADEMIC_CRITICAL'
    && [...excludedFamilies].some((family) => family !== 'unknown')
  // Keep the verifier exclusion contract for all other providers and requests.
  if (allowAlborihiCrossFamilyVerifier) excluded.delete('ALBORIHI')
  const verifierCall = isVerifierCall(effectiveOpts)
  const stickyScope = stickyScopeForRequest(s, effectiveOpts, verifierCall, taskLevel)
  let preferredModels = verifierCall
    ? (s.verifierStrict ? s.verifierPreferred : [...(effectiveOpts.preferredModels || []), ...s.verifierPreferred])
    : (effectiveOpts.preferredModels || [])
  const preferredModelProviders = preferredModels.map((item) => item.provider).filter(Boolean)
  let preferredProviders = [...new Set([...(effectiveOpts.preferredProviders || []).filter(Boolean), ...preferredModelProviders])]
  // Auto mode choke point: qualified candidates replace all manual routing.
  // On first use a bounded catalog scan above populates the ranking. If
  // nothing qualifies, fail with a typed error and — only for a proven
  // empty pool or a never-computed ranking — record a pending event so
  // Haris can choose (manual now, or stay on auto) from the monitoring
  // dashboard. A failed discovery or a lost bootstrap lease is a
  // different, transient answer and records nothing.
  const autoResolution = resolveAutoCandidates({
    autoMode: s.autoMode && effectiveOpts.skipAutoSelection !== true,
    // AUTO probes use CHAT under the hood. Apply verifier eligibility
    // here, before the empty-pool check or any such probe can run.
    ranking: (s.autoRankings[taskPurpose] ?? [])
      .map(candidate => {
        if (!s.autoMode || effectiveOpts.skipAutoSelection) return candidate
        const provider = candidate.provider as ConcreteProvider
        const costTier = autoCostTierAtDispatch(s, provider, candidate.model, candidate)
        return { ...candidate, costTier, excludedReason: clearObsoleteCostReason(candidate.excludedReason) ||
          (costTier === 'paid' && s.paidUsageMode === 'off' ? 'PAID_BLOCKED' : undefined) }
      })
      .filter(candidate => !effectiveOpts.geminiResponseJsonSchema ||
        structuredReportCandidateAllowed(s, candidate.provider as ConcreteProvider, candidate.model))
      .map(candidate => verifierCall && !candidate.excludedReason && !strictCandidateModelsForRequest(
        s, candidate.provider as ConcreteProvider, [candidate.model], taskLevel, verifierCall, true,
      ).length ? { ...candidate, excludedReason: 'VERIFIER_REQUIRES_TEXT_OUTPUT' } : candidate),
    purpose: effectiveOpts.purpose,
    taskType: effectiveOpts.taskType,
    excludeProviders: [...excluded],
    excludeModelFamilies: [...excludedFamilies],
    modelFamily: (_provider, model) => modelFamily(model),
    preferredProviders,
    preferredModels,
    restrictToModels: effectiveOpts.restrictToModels,
    paidBlockedModels: s.paidUsageMode === 'off' ? s.paidModels : [],
  })
  if (autoResolution.autoOverride && !autoResolution.autoCandidates.length) {
    throw await buildAutoNoModelError({
      purpose: effectiveOpts.purpose || 'CHAT',
      excludedReasons: autoResolution.excludedReasons,
      bootstrap: bootstrapOutcome,
      configuredProviders: bootstrapConfiguredProviders,
      rankingUsed: s.autoRankings[effectiveOpts.purpose || 'CHAT'] || [],
      preserveDbError,
    })
  }
  const waiting: Readiness[] = []
  const eligibleCount = autoResolution.autoCandidates.length
  const providerScope = (provider: string) => readinessKeyScope(providerKeys(s, provider as ConcreteProvider))
  if (autoResolution.autoOverride && eligibleCount) {
    const pool = autoResolution.autoCandidates
    const store = settingStore()
    const scopedPool = pool.map(c => ({ provider: c.provider, model: c.model, keyScope: providerScope(c.provider) }))
    const records = await loadVerdicts(store, scopedPool)
    const withReadiness = () => pool.map(candidate => ({
      ...candidate, readiness: providerScope(candidate.provider) ? readinessForTask(records.get(readinessKey(candidate)), taskPurpose) : undefined,
    }))
    let candidates: typeof pool = withReadiness()
    try {
      const refresh = await import('./ai-auto-refresh')
      const key = refresh.taskPreflightKey(taskPurpose)
      const lastKey = AUTO_LAST_SUCCESS_PREFIX + taskPurpose
      const observations = await store.read([key, lastKey])
      const saved = refresh.parseTaskPreflight(observations[key] || '')
      const age = saved ? Date.now() - saved.at : Infinity
      candidates = refresh.orderByTaskPreflight(
        withReadiness(), age >= 0 && age < refresh.AI_AUTO_TASK_PREFLIGHT_VALID_MS ? saved : null,
        readLastSuccess(observations[lastKey]), taskPurpose,
      )
    } catch (error) {
      rethrowDbConnectionIfPreserved(error, preserveDbError)
      // The scoped operational verdicts were read above. Missing optional
      // ordering hints cannot block a known-free route. Paid stays fail-closed.
      candidates = candidates.filter(c => isTrialCostTier(c.costTier) || (c.readiness && c.readiness.state !== 'READY'))
    }
    candidates = candidates.filter(candidate => {
      const record = candidate.readiness
      // Missing or expired purpose evidence is not an operational failure.
      // Free candidates may attempt the real request; its validator still runs.
      if (!record) return isTrialCostTier(candidate.costTier) && !!providerScope(candidate.provider)
      if (record.state === 'READY') return isTrialCostTier(candidate.costTier) || candidate.availability !== 'failed'
      // A stale catalog entry without credentials has no usable retry time.
      const provider = candidate.provider as ConcreteProvider
      if (providerKeys(s, provider).length && (!visionCall ||
          modelSupportsVisionAttachment(provider, candidate.model, modelCapabilitiesFor(provider, s, candidate.model), attachments))) {
        waiting.push(record)
      }
      return false
    })
    if (!candidates.length) {
      if (waiting.length) throw readinessWaitError(waiting)
      throw Object.assign(new Error('AI_AUTO_READINESS_REQUIRED'), { code: 'AI_AUTO_READINESS_REQUIRED' })
    }
    autoResolution.autoCandidates = candidates
    autoResolution.preferredModels = candidates.map(({ provider, model }) => ({ provider: provider as TextAiPreferredModel['provider'], model }))
    autoResolution.preferredProviders = [...new Set(candidates.map(({ provider }) => provider))]
  }
  if (autoResolution.autoOverride) {
    preferredModels = autoResolution.preferredModels
    // Auto rankings hold validated provider ids, including CUSTOM_* ids
    // that the TextAiProvider union does not cover — the cast is at this
    // seam only; downstream treats providers as ids, not union members.
    preferredProviders = autoResolution.preferredProviders as TextAiProvider[]
  }
  const effectiveRestrictToModels = autoResolution.autoOverride
    ? autoResolution.preferredModels
    : effectiveOpts.restrictToModels
  const probePinnedModels = effectiveOpts.skipAutoSelection ? (effectiveOpts.restrictToModels || []) : []
  if (effectiveOpts.skipAutoSelection && (probePinnedModels.length !== 1 ||
      !isTrialCostTier(autoProbeCostTier(s, probePinnedModels[0].provider, probePinnedModels[0].model)))) {
    throw Object.assign(new Error('AI_PROBE_NOT_FREE'), { code: 'AI_PROBE_NOT_FREE' })
  }
  const probePinnedProviders = probePinnedModels.length
    ? [...new Set(probePinnedModels.map((item) => item.provider))] as ConcreteProvider[] : null
  const publicGateways = new Set(['OPENROUTER', 'DEEPINFRA', 'TOGETHER', 'UNOROUTER', 'RELAYROUTER', 'TOPTOOLS', 'OPENAI_COMPAT'])
  const publicAlwaysAllowed = new Set(['UNOROUTER', 'OPENROUTER', 'TOPTOOLS'])
  const baseOrderedProviders = (autoResolution.autoOverride
    ? preferredProviders.filter((provider) => provider !== 'AUTO') as ConcreteProvider[]
    : probePinnedProviders || providerOrder(s, taskLevel))
    .filter((provider) => providerKeys(s, provider).length > 0)
    .filter((provider) => !autoResolution.autoOverride || taskLevel !== 'GENERAL' || !publicGateways.has(provider)
      || publicAlwaysAllowed.has(provider) || s.allowPublicGateways)
    .filter((provider) => !excluded.has(provider))
    .filter((provider) => !visionCall || isCustomTextAiProviderId(provider) || providerSupportsVisionAttachments(provider))
  const visionOrderedProviders = visionCall ? visionPriorityOrder(baseOrderedProviders) : baseOrderedProviders
  const orderedProviders = preferredProviders.length
    ? [...visionOrderedProviders].sort((a, b) => {
      const ai = preferredProviders.indexOf(a)
      const bi = preferredProviders.indexOf(b)
      if (ai === -1 && bi === -1) return 0
      if (ai === -1) return 1
      if (bi === -1) return -1
      return ai - bi
    })
    : visionOrderedProviders
  let providers = orderedProviders
  const restrictSet = (effectiveRestrictToModels?.length)
    ? new Set(effectiveRestrictToModels.map((m) => m.provider as string))
    : null
  if (restrictSet) providers = providers.filter((provider) => restrictSet.has(provider))
  if (!providers.length) {
    if (autoResolution.autoOverride && waiting.length) throw readinessWaitError(waiting)
    if (isVerifierCall(effectiveOpts)) throw verifierUnavailable([])
    if (taskLevel === 'ACADEMIC_CRITICAL') throw academicProviderUnavailable([])
    throw new Error(visionCall ? 'TEXT_AI_ROUTER_NO_VISION_PROVIDER' : 'TEXT_AI_ROUTER_NOT_CONFIGURED')
  }
  const errors: string[] = []
  const attempts: TextAiAttemptDiagnostics[] = []
  let preflightRetryAt: number | undefined
  const notePreflightWait = (until: number | undefined, status?: number) => {
    if (!effectiveOpts.reportPreflightProviderWait || !until || !Number.isFinite(until) || until <= Date.now()) return
    if (status !== undefined && status !== 429 && (status < 500 || status > 599)) return
    preflightRetryAt = preflightRetryAt === undefined ? until : Math.min(preflightRetryAt, until)
  }
  const persistentCooldowns = await loadPersistentCooldowns()
  // Persist only the provider/model, never an API key. A new serverless
  // worker reconstructs the key from the current configured key pool.
  const autoStickyKey = s.autoMode && !effectiveOpts.skipAutoSelection && stickyScope
    ? autoStickySettingKey(stickyScope) : null
  if (autoStickyKey && stickyScope && !stickyModels.has(stickyScope)) {
    try {
      const raw = (await settingStore().read([autoStickyKey]))[autoStickyKey]
      const saved = JSON.parse(raw || 'null') as { provider?: string; model?: string; at?: number } | null
      const model = autoResolution.autoCandidates.find((candidate) =>
        candidate.provider === saved?.provider && candidate.model === saved?.model)
      const savedAt = saved?.at
      if (model && typeof savedAt === 'number' && savedAt > 0 && savedAt <= Date.now() && Date.now() - savedAt < 86_400_000) {
        const candidateProvider = model.provider as ConcreteProvider
        const key = providerKeys(s, candidateProvider)[0]
        if (key) stickyModels.set(stickyScope, { provider: candidateProvider, model: model.model, key, at: savedAt })
      }
    } catch { /* no durable pin yet */ }
  }
  const exploreModels = ++routerRequestSeq % 5 === 0
  const estimatedPaidCost = estimatedPaidCostUsd(effectiveOpts)
  const stickyResolution = await resolveUsableStickyModel({
    s,
    opts: effectiveOpts,
    scope: stickyScope,
    preferredModels,
    orderedProviders,
    taskLevel,
    verifierCall,
    excludedFamilies,
    persistentCooldowns,
    attachments,
    exploreModels,
    autoOverride: autoResolution.autoOverride,
    allowAlborihiCrossFamilyVerifier,
    estimatedPaidCost,
  })
  if (stickyScope && stickyResolution.deleteSticky) stickyModels.delete(stickyScope)
  const stickyAt = stickyResolution.sticky?.at
  const usableSticky = autoResolution.autoOverride && stickyResolution.sticky && (
    !stickyAt || stickyAt > Date.now() || Date.now() - stickyAt >= 86_400_000 ||
    !autoResolution.autoCandidates.some((candidate) => candidate.provider === stickyResolution.sticky?.provider &&
      candidate.model === stickyResolution.sticky?.model && candidate.availability !== 'failed' &&
      candidate.readiness?.state === 'READY' && candidate.readiness.at <= Date.now() && candidate.readiness.until > Date.now()))
    ? null : stickyResolution.sticky
  // A working model stays pinned within its task scope while it remains
  // qualified; a failed/removed/cooldown model gives way to the ranking.
  const stickyFirst = !usableSticky || stickyOrderUnderAuto({
    autoMode: s.autoMode,
    autoOverride: autoResolution.autoOverride,
    autoTop: autoResolution.autoCandidates[0] || null,
    sticky: usableSticky,
  }) === 'sticky-first'
  if (usableSticky && stickyFirst) providers = [usableSticky.provider, ...providers.filter((provider) => provider !== usableSticky.provider)]
  if (restrictSet) providers = providers.filter((provider) => restrictSet.has(provider))
  const estimatedInputTokens = estimatePromptTokens(effectiveOpts.system, effectiveOpts.history)
  const estimatedOutputTokens = Number(effectiveOpts.maxOutputTokens || (effectiveOpts.json ? 4096 : 2048))
  await enforceAiUserDailyCostCap({
    userId: effectiveOpts.userId,
    estimatedCostCents: estimateAiCostCents(estimatedInputTokens, estimatedOutputTokens),
  })
  let probeFailure: Readiness | undefined
  let nonWaitFailure = false
  let paidAvailable: boolean | null = null
  let skippedCooldownUntil: number | null = null
  let onlySameFamilyModelsExcluded = false
  const skipModelsThisRequest = new Set<string>()
  const verifierNoCandidate: string[] = []
  const noteNoCandidate = (provider: string, model: string, reason: string) => {
    if (isVerifierCall(effectiveOpts)) verifierNoCandidate.push(`${provider}:${model || '-'} ${redactSecrets(reason).slice(0, 220)}`)
  }
  // Skip notes for EVERY call (not just verifier calls): candidates skipped
  // before an attempt (cooldown / no-balance / dead model / health) otherwise
  // leave no trace, so the final error names only the attempted providers and
  // reads as if the chain had a single provider. Reasons are fixed codes —
  // never raw provider text — so downstream substring classifiers stay safe.
  const skipNotes: string[] = []
  const noteSkip = (provider: string, model: string, reason: string) => {
    const entry = `${provider}/${model || '-'} (${reason})`
    if (!skipNotes.includes(entry) && skipNotes.length < 8) skipNotes.push(entry)
  }
  if (isVerifierCall(effectiveOpts)) {
    for (const provider of baseOrder(s)) {
      if (excluded.has(provider)) noteNoCandidate(provider, modelFor(s, provider), 'SAME_PROVIDER_AS_GENERATOR')
      else if (!providerKeys(s, provider).length) noteNoCandidate(provider, modelFor(s, provider), 'NOT_CONFIGURED')
    }
  }

  // A bounded, ordinary CHAT request must reach another provider before
  // spending its whole deadline on one slow route. Do not change manual,
  // academic, vision, health, or known paid request timing.
  const boundedAutoChat = autoResolution.autoOverride && taskPurpose === 'CHAT' && taskLevel === 'GENERAL' &&
    Number.isFinite(effectiveOpts.deadlineMs)
  const persistentPoolCooldowns = new Map<string, number>()
  let poolCooldownReadFailed = false
  if (autoResolution.autoOverride && s.quotaRegistry.groups.length) {
    try {
      const values = await settingStore().read(s.quotaRegistry.groups.map(quotaPoolCooldownKey))
      for (const g of s.quotaRegistry.groups) {
        const until = parseQuotaPoolCooldown(values[quotaPoolCooldownKey(g)] || '', Date.now())
        if (until) persistentPoolCooldowns.set(g.id,until)
      }
    } catch (error) { rethrowDbConnectionIfPreserved(error, preserveDbError); poolCooldownReadFailed = true }
  }
  const localQuotaStore = boundedAutoChat && !visionCall && s.quotaRegistry.groups.some(g=>g.limits) ? injectedQuotaStore||createPostgresQuotaLeaseStore(db) : undefined
  let headroom:AutoBatchHeadroom|undefined
  if(localQuotaStore && !poolCooldownReadFailed) {
    // Actual local counter rows only; missing/stale evidence is neutral.
    // Limit optional reading to a short fraction of the caller deadline.
    const remaining=Number(effectiveOpts.deadlineMs)-Date.now()
    if(remaining>800) {
      let timer:ReturnType<typeof setTimeout>|undefined
      try {
        const at=Date.now(),claims=localQuotaClaims(s.quotaRegistry.groups,at,localQuotaTokenReservation(effectiveOpts))
        const observations=await Promise.race([readLocalQuotaHeadroom(localQuotaStore,claims),new Promise<[]>(resolve=>{timer=setTimeout(()=>resolve([]),Math.min(700,Math.floor(remaining/5)))})])
        if(observations.length) {
          const scopePaths=(candidate:AutoCandidate)=>{
            const provider=candidate.provider as ConcreteProvider
            if(candidate.costTier==='paid'||candidate.excludedReason||isPersistentModelDead(persistentCooldowns,provider,candidate.model))return []
            const keys=providerKeys(s,provider), base=baseFor(s,provider)
            return keys.flatMap((key,i)=>{
              const identity=quotaCredential(provider,base,key,i+1)
              const groups=activeQuotaGroups(s.quotaRegistry,identity,candidate.model)
              if(s.quotaRegistry.groups.some(g=>g.provider===provider&&g.limits&&(g.scope!=='model'||g.model===candidate.model)&&!groups.some(x=>x.scope===g.scope)))return []
              if(s.quotaRegistry.groups.some(g=>(persistentPoolCooldowns.get(g.id)||0)>Date.now()&&stoppedByQuotaPool(s.quotaRegistry,identity,[g],candidate.model,true)))return []
              if(isPersistentNoBalance(persistentCooldowns,provider,i+1,key)||persistentKeyCooldown(persistentCooldowns,provider,i+1,key)||persistentModelCooldown(persistentCooldowns,provider,i+1,candidate.model,key)||activeMemoryCooldown(provider,key)||activeMemoryModelCooldown(provider,key,candidate.model))return []
              const subscription=`auto-subscription:${keyHashForRateLimit(key)}:${candidate.model}`
              if(keys.length>1&&(persistentModelCooldown(persistentCooldowns,provider,i+1,subscription,key)||activeMemoryModelCooldown(provider,key,subscription)))return []
              const paidId=reportedPaidKey(provider,base,key,candidate.model)
              if(paidId&&(s.reportedPaid.has(paidId)||reportedPaidMemory.has(paidId)))return []
              // No explicit configured cap is an unknown alternative, not
              // positive evidence. The pure scorer treats [] neutrally.
              return [groups.filter(g=>g.limits).map(g=>g.id)]
            })
          }
          headroom={observations,nowMs:Date.now(),scopePaths}
        }
      }catch{/* An optional ordering hint never gates admission. */}finally{if(timer)clearTimeout(timer)}
    }
  }
  const buildAutoBatches = (hint?:AutoBatchHeadroom)=>autoBatches(providers,autoResolution.autoCandidates,s.paidUsageMode,taskLevel==='ACADEMIC_CRITICAL',usableSticky,boundedAutoChat?1:3,hint,!!requestBudget && boundedAutoChat)
  const batches = autoResolution.autoOverride ? (()=>{
    if(!headroom)return buildAutoBatches()
    try{return buildAutoBatches(headroom)}catch{return buildAutoBatches()}
  })() : providers.map(provider => ({ provider, tier: undefined, models: undefined }))
  const readyUntil = autoResolution.autoOverride
    ? new Map(autoResolution.autoCandidates.filter(c => c.costTier === 'paid').map(c => [readinessKey(c), c.readiness?.until]))
    : null
  const shared = boundedAutoChat ? requestBudget : undefined
  const spentSlots = shared?.spent ?? new Map<string, number>()
  const stoppedProvidersThisRequest = shared?.stopped ?? new Set<string>()
  const stoppedPoolsThisRequest: QuotaGroup[] = shared?.pools ?? []
  // Count dispatch slots including the existing single JSON repair. A
  // bounded CHAT request cannot burn the catalog in one rapid failure run.
  // Other task-specific/manual policies stay unchanged.
  const maxChatAttempts = CAMPUS_CHAT_ATTEMPTS
  const counter = shared ?? { attempts: 0 }
  const consumeChatAttempt = boundedAutoChat ? () => {
    if (counter.attempts >= maxChatAttempts) throw new ChatAttemptLimitError('CHAT_ROUTE_ATTEMPT_LIMIT')
    counter.attempts++
  } : undefined
  batchLoop: for (const [batchIndex, batch] of batches.entries()) {
    const { provider } = batch
    // Rotation of the server identity secret invalidates declarations. Do
    // not silently escape configured limits when no current credential can
    // be matched to the provider's configured scopes.
    if(boundedAutoChat && !visionCall && s.quotaRegistryConfigured.groups.some(g=>g.provider===provider&&g.limits)) {
      const active=quotaIdentitySecret()&&providerKeys(s,provider).some((key,i)=>s.quotaRegistryConfigured.groups.some(g=>g.provider===provider&&g.credentialIds.includes(quotaCredential(provider,baseFor(s,provider),key,i+1).id)))
      if(!active){noteSkip(provider,'-','QUOTA_IDENTITY_RELINK_REQUIRED');continue}
    }
    if (stoppedProvidersThisRequest.has(provider)) {
      noteSkip(provider, '-', 'UPSTREAM_STOP_THIS_REQUEST')
      continue
    }
    const autoPaid = batch.tier === 'paid'
    // Known-paid calls are budget-gated in manual mode too: the admin's
    // chosen order stands, but a full daily/monthly cap (or paid OFF)
    // must mean zero provider calls, and spend is reserved before calling.
    const paidCall = autoPaid || (provider === 'OPENAI_COMPAT' && s.openaiCompatTier === 'PAID')
    if (paidCall) {
      if (paidAvailable == null) paidAvailable = await paidBudgetAvailable(s, estimatedPaidCost, autoPaid, preserveDbError)
      if (!paidAvailable) {
        noteNoCandidate(provider, modelFor(s, provider), 'NO_BALANCE')
        continue
      }
    }
    const providerPreferredModels = batch.models || [
      ...preferredModels.filter((item) => item.provider === provider).map((item) => item.model),
      ...probePinnedModels.filter((item) => item.provider === provider).map((item) => item.model),
    ]
    if (isVerifierCall(effectiveOpts) && taskLevel !== 'GENERAL') {
      const selectedModel = modelFor(s, provider)
      if (selectedModel && !academicModelAllowed(provider, selectedModel) && !providerPreferredModels.includes(selectedModel)) noteNoCandidate(provider, selectedModel, 'NOT_IN_ALLOWLIST')
    }
    const fallbackModels = autoResolution.autoOverride || probePinnedProviders || (verifierCall && s.verifierStrict) ? []
      : await modelFallbacks(s, provider, taskLevel, exploreModels, effectiveOpts.purpose)
    const sameProviderAlborihiReview = allowAlborihiCrossFamilyVerifier && provider === 'ALBORIHI'
    const discoveredAlborihiModels = sameProviderAlborihiReview ? freeModelDiscoveryEntry('ALBORIHI', s) : null
    const candidateModels = applyModelRestriction(strictCandidateModelsForRequest(s, provider, [...new Set([...providerPreferredModels, ...fallbackModels])], taskLevel, verifierCall, autoResolution.autoOverride), provider, effectiveRestrictToModels)
      .filter((model) => !discoveredAlborihiModels?.discoveryOk || discoveredAlborihiModels.models.some((id) => id.toLowerCase() === model.toLowerCase()))
    const eligibleFamily = (model: string) => {
      if (!sameProviderAlborihiReview) return modelFamilyAllowed(model, excludedFamilies)
      const family = alborihiModelFamily(s, model)
      return family !== 'unknown' && !excludedFamilies.has(family)
    }
    for (const model of candidateModels) {
      if (!eligibleFamily(model)) noteNoCandidate(provider, model, sameProviderAlborihiReview && alborihiModelFamily(s, model) === 'unknown' ? 'FAMILY_UNKNOWN' : 'SAME_FAMILY_AS_GENERATOR')
    }
    const baseModels = candidateModels
      .filter((model) => !effectiveOpts.geminiResponseJsonSchema || structuredReportCandidateAllowed(s, provider, model))
      .filter(eligibleFamily)
      .filter((model) => effectiveOpts.skipAutoSelection || modelSupportsVisionAttachment(provider, model, modelCapabilitiesFor(provider, s, model), attachments))
    const orderedModels = stickyFirst && usableSticky && usableSticky.provider === provider && baseModels.includes(usableSticky.model)
      ? [usableSticky.model, ...baseModels.filter((model) => model !== usableSticky.model)]
      : baseModels
    const health = await readModelHealth(provider, orderedModels, providerKeys(s, provider))
    for (const model of orderedModels) {
      if (recentFailedHealth(health.get(model) || null)) {
        noteNoCandidate(provider, model, 'HEALTH_SKIP')
        noteSkip(provider, model, 'HEALTH_SKIP')
      }
    }
    const healthFilteredModels = orderedModels.filter((model) => !recentFailedHealth(health.get(model) || null))
    const stickyEligibleModels = autoResolution.autoOverride || healthFilteredModels.length ? healthFilteredModels : orderedModels
    const routedModels = providerModelsForRequest(provider, s, stickyEligibleModels, routerRequestSeq, effectiveOpts.maxProviderModels)
    let models = stickyFirst && usableSticky && usableSticky.provider === provider && stickyEligibleModels.includes(usableSticky.model)
      ? [usableSticky.model, ...routedModels.filter((model) => model !== usableSticky.model)].slice(0, routedModels.length)
      : routedModels
    if (autoResolution.autoOverride) {
      // A request cap applies to the whole provider, not once per reserve or tier.
      const nvidia = provider === 'OPENAI_COMPAT' && isNvidiaOpenAiCompatibleBaseUrl(s.openaiCompatBaseUrl)
      const limit = effectiveOpts.maxProviderModels?.[provider] ?? (nvidia ? NVIDIA_OPENAI_COMPAT_MODEL_LIMIT : 0)
      const used = spentSlots.get(provider) || 0
      const cap = Math.min(shared?.limits.get(provider) ?? Infinity, limit > 0 ? limit : Infinity)
      if (Number.isFinite(cap)) {
        shared?.limits.set(provider, cap)
        models = models.slice(0, Math.max(0, cap - used))
      }
    }
    if (isVerifierCall(effectiveOpts) && candidateModels.length > 0 && models.length === 0) onlySameFamilyModelsExcluded = true
    if (!models.length) noteSkip(provider, '-', candidateModels.length ? 'ALL_MODELS_SKIPPED' : 'NO_MODELS')
    modelLoop: for (const model of models) {
      if (skipModelsThisRequest.has(`${provider}:${model}`)) continue
      if (isPersistentModelDead(persistentCooldowns, provider, model)) {
        noteNoCandidate(provider, model, 'MODEL_DEAD')
        noteSkip(provider, model, 'MODEL_DEAD')
        continue
      }
      let stickyKeyQueue: string[] | null = null
      if (usableSticky && usableSticky.provider === provider && usableSticky.model === model) {
        const routedKeys = candidateKeys(provider, s)
        stickyKeyQueue = routedKeys.includes(usableSticky.key)
          ? [usableSticky.key, ...routedKeys.filter((candidateKey) => candidateKey !== usableSticky.key)]
          : null
      }
      let countedSlot = false
      const failures: Readiness[] = []
      let localLimit = false
      const rememberCooldown = (cooldown: { until: number; status?: number; reason: string } | null | undefined) => {
        if (!cooldown || (!autoResolution.autoOverride && !effectiveOpts.skipAutoSelection)) return
        const state = failureState(cooldown.status, cooldown.reason) || 'UNAVAILABLE'
        failures.push({ ...verdict(state, 'task', Date.now(), undefined, undefined, { status: cooldown.status, detail: cooldown.reason }), until: cooldown.until })
      }
      for (const key of candidateKeys(provider, s)) {
        const currentKey = stickyKeyQueue ? (stickyKeyQueue.shift() || key) : key
        const keyIndex = Math.max(1, providerKeys(s, provider).indexOf(currentKey) + 1)
        const identity = autoResolution.autoOverride && s.quotaRegistry.groups.length ? quotaCredential(provider,baseFor(s,provider),currentKey,keyIndex) : undefined
        if (identity) {
          // A known pool's active cooldown also prevents assuming UNKNOWN
          // siblings are independent during that window. Never persist an
          // invented membership for unknown credentials.
          if (poolCooldownReadFailed && s.quotaRegistry.groups.some(g=>g.provider===provider)) {
            noteSkip(provider,model,'QUOTA_POOL_STATE_UNAVAILABLE')
            continue
          }
          const durableWait = declaredPoolCooldownWait(s, identity, model, persistentPoolCooldowns, boundedAutoChat)
          if (durableWait > Date.now()) {
            localLimit = true
            noteSkip(provider,model,'COOLDOWN_DECLARED_POOL')
            notePreflightWait(durableWait,429)
            rememberCooldown({until:durableWait,status:429,reason:'QUOTA_EXHAUSTED'})
            skippedCooldownUntil = skippedCooldownUntil == null ? durableWait : Math.min(skippedCooldownUntil,durableWait)
            continue
          }
          // If an administrator explicitly sets a local cap, unmanaged
          // siblings cannot escape it by claiming independence. Require a
          // declaration at every applicable capped scope, without inventing
          // a membership or cap for the unbound credential. The default
          // with no configured local limits remains B1/B2 behavior.
          const groupsForKey=activeQuotaGroups(s.quotaRegistry,identity,model)
          if(localQuotaStore&&s.quotaRegistry.groups.some(g=>g.provider===provider&&g.limits&&(g.scope!=='model'||g.model===model)&&!groupsForKey.some(x=>x.scope===g.scope))) {
            noteSkip(provider,model,'QUOTA_IDENTITY_RELINK_REQUIRED');continue
          }
          if (stoppedByQuotaPool(s.quotaRegistry,identity,stoppedPoolsThisRequest,model,boundedAutoChat)) {
            localLimit = true
            noteSkip(provider,model,'UPSTREAM_DECLARED_POOL_STOP_THIS_REQUEST')
            continue
          }
        }
        if (boundedAutoChat) {
          // A provider's explicit account limit is not permission to try
          // unknown sibling credentials. Require proven separate account.
          const accountWait = observedAccountCooldownWait(s, provider, identity, persistentCooldowns)
          if (accountWait > Date.now()) {
            localLimit = true
            noteSkip(provider, model, 'COOLDOWN_ACCOUNT')
            notePreflightWait(accountWait, 429)
            rememberCooldown({until:accountWait,status:429,reason:'QUOTA_EXHAUSTED'})
            skippedCooldownUntil = skippedCooldownUntil == null ? accountWait : Math.min(skippedCooldownUntil, accountWait)
            continue
          }
        }
        const persistedKeyCooldown = persistentKeyCooldown(persistentCooldowns, provider, keyIndex, currentKey)
        const autoKeyModel = (autoResolution.autoOverride || effectiveOpts.skipAutoSelection) && providerKeys(s, provider).length > 1
          ? `auto-subscription:${keyHashForRateLimit(currentKey)}:${model}` : undefined
        const persistedModelCooldown = persistentModelCooldown(persistentCooldowns, provider, keyIndex, model, currentKey)
          || (autoKeyModel ? persistentModelCooldown(persistentCooldowns, provider, keyIndex, autoKeyModel, currentKey) : undefined)
        const memoryKeyCooldown = activeMemoryCooldown(provider, currentKey)
        const memoryModelCooldown = activeMemoryModelCooldown(provider, currentKey, model)
          || (autoKeyModel ? activeMemoryModelCooldown(provider, currentKey, autoKeyModel) : undefined)
        if (isPersistentNoBalance(persistentCooldowns, provider, keyIndex, currentKey)) {
          noteNoCandidate(provider, model, 'NO_BALANCE')
          noteSkip(provider, model, 'NO_BALANCE')
          continue
        }
        if (memoryKeyCooldown || persistedKeyCooldown) {
          const cooldown = persistedKeyCooldown || memoryKeyCooldown
          notePreflightWait(cooldown?.until, cooldown?.status)
          rememberCooldown(cooldown)
          if (cooldown) skippedCooldownUntil = skippedCooldownUntil == null ? cooldown.until : Math.min(skippedCooldownUntil, cooldown.until)
          noteNoCandidate(provider, model, `COOLDOWN(key)(${new Date((cooldown?.until || Date.now())).toISOString()})`)
          noteSkip(provider, model, 'COOLDOWN_KEY')
          continue
        }
        if (memoryModelCooldown || persistedModelCooldown) {
          const cooldown = persistedModelCooldown || memoryModelCooldown
          notePreflightWait(cooldown?.until, cooldown?.status)
          rememberCooldown(cooldown)
          if (cooldown) skippedCooldownUntil = skippedCooldownUntil == null ? cooldown.until : Math.min(skippedCooldownUntil, cooldown.until)
          noteNoCandidate(provider, model, `COOLDOWN(model)(${new Date((cooldown?.until || Date.now())).toISOString()})`)
          noteSkip(provider, model, 'COOLDOWN_MODEL')
          continue
        }
        let knownReportedPaid: boolean
        try { knownReportedPaid = await reportedPaidForKey(s, provider, currentKey, model, preserveDbError) }
        catch (error) { rethrowDbConnectionIfPreserved(error, preserveDbError); noteSkip(provider, model, 'REPORTED_PAID_REGISTRY_UNAVAILABLE'); continue }
        const paidForKey = paidCall || (knownReportedPaid && !autoResolution.autoOverride && !effectiveOpts.skipAutoSelection && s.paidUsageMode !== 'off')
        if (knownReportedPaid && !paidForKey) {
          noteNoCandidate(provider, model, 'PAID_BLOCKED')
          noteSkip(provider, model, 'PAID_BLOCKED')
          continue
        }
        if (boundedAutoChat && counter.attempts >= maxChatAttempts) {
          noteSkip(provider, model, 'CHAT_ROUTE_ATTEMPT_LIMIT')
          errors.push('CHAT_ROUTE_ATTEMPT_LIMIT')
          nonWaitFailure = true
          break batchLoop
        }
        const retryAt = await keyRateRetryAt(provider, currentKey, preserveDbError)
        if (retryAt != null) {
          notePreflightWait(retryAt, 429)
          // This key has no slot until the next UTC window. Still try its
          // siblings before reporting a wait for the whole task.
          if (autoResolution.autoOverride) {
            localLimit = true
            failures.push({ state: 'QUOTA', source: 'task', at: Date.now(), until: retryAt })
          }
          noteNoCandidate(provider, model, 'REQUEST_FAILED(rate_limit)')
          noteSkip(provider, model, 'RATE_LIMIT')
          continue
        }
        if (Number.isFinite(effectiveOpts.deadlineMs || NaN) && Date.now() >= Number(effectiveOpts.deadlineMs)) throw deadlineExceeded()
        // The initial batch may have consumed the remaining lifetime of
        // this reserve. Recheck locally before using a slot or reserving spend.
        if (autoPaid && readyUntil && (readyUntil.get(readinessKey({ provider, model })) ?? 0) <= Date.now()) {
          noteNoCandidate(provider, model, 'READINESS_EXPIRED')
          continue modelLoop
        }
        if (autoResolution.autoOverride && !countedSlot) {
          spentSlots.set(provider, (spentSlots.get(provider) || 0) + 1)
          countedSlot = true
        }
        const started = Date.now()
        const remaining = Number(effectiveOpts.deadlineMs) - started
        const otherProvider = boundedAutoChat && !paidForKey && batches.slice(batchIndex + 1).some(next => next.provider !== provider && next.tier !== 'paid' && !stoppedProvidersThisRequest.has(next.provider))
        // One route (including any JSON repair) gets at most 10s and half
        // the remaining time while another nonpaid trial route exists.
        // Keep the caller's overall deadline and full configured timeout
        // if the application is already on its last provider.
        const sliceMs = otherProvider && remaining > 200 ? Math.min(10_000, Math.floor(remaining / 2), providerAttemptTimeoutMs(effectiveOpts)) : 0
        const sliceUntil = sliceMs > 0 && sliceMs < remaining ? started + sliceMs : undefined
        const attemptOpts = sliceUntil ? { ...effectiveOpts, deadlineMs: sliceUntil } : effectiveOpts
        try {
          // Only the deadline-bounded text CHAT lane opts into new local
          // caps. Unconfigured groups and other routes retain existing policy.
          const quotaDispatch = boundedAutoChat && !visionCall && identity && s.quotaRegistry.groups.some(g=>g.provider===provider && g.limits) ? createDeclaredQuotaDispatch({registry:s.quotaRegistry,provider,base:baseFor(s,provider),key:currentKey,keyIndex,model,store:localQuotaStore!,knownUnsent:error=>error instanceof UnsentDeadline||error instanceof ReportedPaidModelSkipped||error instanceof ReportedPaidRegistryUnavailable}) : undefined
          const providerResult = await callProviderWithJsonRepair(provider, s, currentKey, model, attemptOpts, paidForKey, consumeChatAttempt,quotaDispatch)
          if (!providerResult) {
            paidAvailable = false
            noteNoCandidate(provider, model, 'NO_BALANCE')
            break modelLoop
          }
          const text = providerResult.text
          effectiveOpts.validate?.(text, { provider, model, ...(provider === 'ALBORIHI' && allowAlborihiCrossFamilyVerifier ? { family: alborihiModelFamily(s, model) } : {}) })
          const at = new Date().toISOString()
          const ms = Date.now() - started
          if (!effectiveOpts.skipAutoSelection) await recordModelStats(provider, model, { ok: true, ms, jsonOk: providerResult.jsonOk, evidenceOk: true }, effectiveOpts.purpose, autoResolution.autoOverride)
          lastResult = { provider, model, ok: true, at }
          if (stickyScope) stickyModels.set(stickyScope, { provider, model, key: currentKey, at: Date.now() })
          if (autoStickyKey) {
            try { await settingStore().write(autoStickyKey, JSON.stringify({ provider, model, at: Date.now() })) } catch { /* best effort */ }
          }
          const attempt = { provider, model, keyIndex, ok: true, ms, at }
          attempts.push(attempt)
          recordAttempt(attempt)
          await recordAiUsage({
            userId: effectiveOpts.userId,
            provider,
            model,
            taskType: effectiveOpts.taskType || effectiveOpts.purpose || 'CHAT',
            inputTokens: estimatedInputTokens,
            outputText: text,
          })
          if (autoResolution.autoOverride) {
            const success = verdict('READY', 'task', started)
            if ((taskPurpose === 'CHAT' && text.trim()) || providerResult.jsonOk || effectiveOpts.validate && (taskPurpose === 'VISION' || taskPurpose === 'LONG_CONTEXT')) success.checks = { [taskPurpose]: success.at }
            await saveVerdict(settingStore(), { provider, model, keyScope: providerScope(provider) }, success)
            const reason = attempts.length > 1 ? 'fallback' :
              usableSticky?.provider === provider && usableSticky.model === model ? 'sticky' : 'eligible'
            try {
              await settingStore().write(AUTO_LAST_SUCCESS_PREFIX + taskPurpose, JSON.stringify({
                provider, model, at, ms, reason, tier: batch.tier, attempts: attempts.length,
              }))
            } catch { /* diagnostic storage must never trigger another completion */ }
          }
          if (provider === 'OPENAI' && taskLevel !== 'GENERAL') console.warn('paid fallback used: OPENAI academic router')
          logRouterSummary(attempts, true)
          return text
        } catch (e: any) {
          if (e instanceof ChatAttemptLimitError) {
            noteSkip(provider, model, 'CHAT_ROUTE_ATTEMPT_LIMIT')
            errors.push('CHAT_ROUTE_ATTEMPT_LIMIT')
            nonWaitFailure = true
            break batchLoop
          }
          if (e instanceof ReportedPaidRegistryUnavailable) {
            noteSkip(provider,model,'REPORTED_PAID_REGISTRY_UNAVAILABLE'); continue
          }
          if (e instanceof ReportedPaidModelSkipped) {
            noteNoCandidate(provider, model, 'PAID_BLOCKED')
            noteSkip(provider, model, 'PAID_BLOCKED')
            continue
          }
          if (sliceUntil && Date.now() < Number(effectiveOpts.deadlineMs) &&
              (e instanceof UnsentDeadline || e?.code === 'AI_PROVIDER_TIMEOUT' ||
                // Response-body aborts are normalized to empty responses by
                // the adapters. Only treat one at the local slice boundary
                // as a local budget failure, not an immediate empty reply.
                (Date.now() >= sliceUntil - 5 && /_EMPTY_RESPONSE\b/.test(String(e?.message || ''))))) {
            // This is our short local time allocation, not evidence that
            // the provider or model is unavailable. Skip only this model
            // in this request; leave its durable health/cooldown untouched.
            const at = new Date().toISOString()
            const attempt = { provider, model, keyIndex, ok: false, ms: Date.now() - started, error: 'CHAT_ROUTE_SLICE_EXHAUSTED', at }
            attempts.push(attempt)
            recordAttempt(attempt)
            errors.push(`${provider}/${model}: CHAT_ROUTE_SLICE_EXHAUSTED`)
            nonWaitFailure = true
            skipModelsThisRequest.add(`${provider}:${model}`)
            break
          }
          // The last eligible, non-paid AUTO CHAT route may have received only
          // the remainder of the caller's deadline, even without sliceUntil.
          // A local abort at that shorter boundary is not a provider outage.
          // Preserve its durable readiness and propagate the real run timeout.
          if (boundedAutoChat && !paidForKey && remaining > 0 &&
              remaining < providerRequestTimeoutMs(provider, effectiveOpts) &&
              Date.now() >= Number(effectiveOpts.deadlineMs) - 5 &&
              (e?.code === 'AI_PROVIDER_TIMEOUT' || /_EMPTY_RESPONSE\b/.test(String(e?.message || '')))) {
            const attempt = { provider, model, keyIndex, ok: false, ms: Date.now() - started, error: TEXT_AI_RUN_TIMEOUT, at: new Date().toISOString() }
            attempts.push(attempt)
            recordAttempt(attempt)
            throw deadlineExceeded()
          }
          if (e instanceof LocalQuotaAdmissionDenied) {
            localLimit = true
            if (e.group && !stoppedPoolsThisRequest.some(g=>g.id===e.group!.id)) stoppedPoolsThisRequest.push(e.group)
            if (!e.group && e.reason!=='limit') stoppedProvidersThisRequest.add(provider)
            notePreflightWait(e.retryAt,429)
            rememberCooldown({until:e.retryAt,status:429,reason:'QUOTA_EXHAUSTED'})
            skippedCooldownUntil=skippedCooldownUntil==null?e.retryAt:Math.min(skippedCooldownUntil,e.retryAt)
            noteSkip(provider,model,e.message)
            continue
          }
          if (e instanceof UnsentDeadline) throw deadlineExceeded()
          if (e instanceof PaidReservationInterrupted) throw e.dbError
          const at = new Date().toISOString()
          const ms = Date.now() - started
          const rawError = String(e?.message || e)
          const msg = redactSecrets(isCustomTextAiProviderId(provider) && currentKey ? rawError.split(currentKey).join('[redacted]') : rawError).slice(0, 240)
          const status = statusFromError(e)
          const rawRequestId = requestIdFromError(e)
          const requestId = rawRequestId
            ? __testRedactCustomTextAiErrorForTests(provider, currentKey, rawRequestId).slice(0, 120)
            : undefined
          let autoFailure = classifyAutoFailure(e, status, autoResolution.autoOverride ? { provider,
            nativeOpenAi: provider === 'OPENAI' && /^https:\/\/api\.openai\.com(?:\/|$)/i.test(s.openaiBaseUrl),
            quotaScope: isQuotaLike(e) ? classifyRateLimitScope(model, msg, status, true, boundedAutoChat) : undefined,
            strictRequestStop: boundedAutoChat,
          } : undefined)
          const accountAllowance = boundedAutoChat && status === 429 && autoFailure.failureKind === 'QUOTA_EXHAUSTED' &&
            (autoFailure.cooldownScope === 'KEY' || autoFailure.errorCode === 'UPSTREAM_STOP_RETRY') &&
            explicitAccountAllowance(msg, status)
          if (accountAllowance) autoFailure = { ...autoFailure, cooldownScope: 'KEY', errorCode: 'ACCOUNT_QUOTA_EXHAUSTED', stopProviderForRequest: true }
          const accountPool = accountAllowance && identity ? activeQuotaGroups(s.quotaRegistry, identity).find(g => g.scope === 'account') : undefined
          const quotaPool = accountPool || (autoResolution.autoOverride && identity && (e?.providerShouldRetry !== false || boundedAutoChat) && autoFailure.stopProviderForRequest ? scopedQuotaFailure(autoFailure.errorCode,identity,baseFor(s,provider),s.quotaRegistry) : undefined)
          const classifiedQuota = autoResolution.autoOverride && (autoFailure.stopProviderForRequest || autoFailure.failureKind === 'QUOTA_EXHAUSTED')
          lastResult = { provider, model, ok: false, error: msg, at }
          const attempt = { provider, model, keyIndex, ok: false, ms, status, error: msg, ...(requestId ? { requestId } : {}), at,
            ...(classifiedQuota ? { failureKind: autoFailure.failureKind, cooldownScope: quotaPool ? 'DECLARED_POOL' as const : autoFailure.cooldownScope, errorCode: autoFailure.errorCode } : {}) }
          attempts.push(attempt)
          recordAttempt(attempt)
          errors.push(`${provider}/${model}/key#${keyIndex}: ${msg}`)
          noteNoCandidate(provider, model, `REQUEST_FAILED(${status || 'unknown'}, ${msg})`)
          if (stickyScope && usableSticky && usableSticky.provider === provider && usableSticky.model === model) {
            stickyModels.delete(stickyScope)
            if (autoStickyKey) {
              try { await settingStore().write(autoStickyKey, '') } catch { /* best effort */ }
            }
          }
          // Billing/stop metadata says nothing about the quality or
          // readiness of this model. Do not demote innocent sibling models.
          if (!effectiveOpts.skipAutoSelection && !autoFailure.stopProviderForRequest) await recordModelStats(provider, model, { ok: false, reason: routerReasonBucket(attempt), ms, jsonOk: effectiveOpts.json ? false : undefined, evidenceOk: e?.code === 'VALIDATION_REJECTED' ? false : undefined }, effectiveOpts.purpose, autoResolution.autoOverride)
          // Step 5 — OUTPUT_QUALITY: a validate() / OCR-gate rejection
          // or empty output skips THIS model for this purpose only. The
          // key is untouched (garbage output is not evidence about the
          // key) and no cooldown is set; the next model is tried now.
          // The OUTPUT_QUALITY bucket must win over the timeout classifier
          // below (a rejection message may mention "timeout" without the
          // failure being a timeout), so this runs before it.
          // Paid credit exhaustion does not imply a free sibling needs credit.
          const autoState = autoResolution.autoOverride || effectiveOpts.skipAutoSelection
            ? (status !== 401 && isExplicitKeyBalanceExhaustion(msg) ? 'PAYMENT_REQUIRED' : failureState(status, msg))
            : undefined
          if (autoResolution.autoOverride) {
            if (!autoState || autoFailure.failureKind === 'OUTPUT_QUALITY' || autoFailure.failureKind === 'SCHEMA') {
              nonWaitFailure = true
            }
            // Record only classified failure metadata, never prompts or keys.
            // This best-effort insert must not delay the next candidate.
            try {
              void db.aiAutoFailoverEvent?.create({ data: {
                provider, model, keyIndex,
                purpose: effectiveOpts.purpose || 'CHAT',
                taskType: effectiveOpts.taskType || null,
                failureKind: autoFailure.failureKind,
                cooldownScope: quotaPool ? 'DECLARED_POOL' : autoFailure.stopProviderForRequest ? autoFailure.cooldownScope : autoState === 'PAYMENT_REQUIRED' ? 'MODEL' : autoFailure.cooldownScope,
                detail: { status: status || null, errorCode: autoFailure.errorCode, ...(quotaPool?{scope:quotaPool.scope,provenance:accountAllowance?'declared-pool+explicit-account':'declared-pool+typed-upstream'}:{}) },
              } }).catch(() => {})
            } catch { /* optional telemetry must never block failover */ }
          }
          if (autoResolution.autoOverride && autoFailure.stopProviderForRequest) {
            // Respect billing/explicit stop. Scope KEY only when the
            // upstream's typed error proves it. Otherwise do not write a
            // durable invented key/account/model readiness verdict.
            if (autoFailure.cooldownScope === 'KEY') {
              const minutes = autoFailure.failureKind === 'QUOTA_EXHAUSTED'
                ? (accountAllowance ? accountAllowanceCooldownMinutes(e, msg) : rateLimitCooldownMinutes(e, msg, model, true)) : providerHeaderCooldownMinutes(e, true) ?? 24 * 60
              markCooldown(provider, currentKey, autoFailure.errorCode, minutes, status)
              await markPersistentCooldown(provider, keyIndex, undefined, autoFailure.errorCode, status, minutes, currentKey)
              if (boundedAutoChat && autoFailure.failureKind==='QUOTA_EXHAUSTED') {
                const until=Date.now()+minutes*60_000
                notePreflightWait(until,status)
                rememberCooldown({until,status,reason:'QUOTA_EXHAUSTED'})
                waiting.push(...failures)
                skippedCooldownUntil=skippedCooldownUntil==null?until:Math.min(skippedCooldownUntil,until)
              }
            }
            const pool = quotaPool
            if (pool) {
              // Known explicit native project/org cap + deliberate admin group.
              // Unmapped siblings cannot act as independent pools in this request.
              const minutes = accountAllowance ? accountAllowanceCooldownMinutes(e,msg) : providerHeaderCooldownMinutes(e,true) ?? 24*60
              const until = Date.now() + minutes*60_000
              persistentPoolCooldowns.set(pool.id,until)
              if (!stoppedPoolsThisRequest.some(g=>g.id===pool.id)) stoppedPoolsThisRequest.push(pool)
              await saveQuotaPoolCooldown(pool,until,autoFailure.errorCode,accountAllowance?'declared-pool+explicit-account':'declared-pool+typed-upstream')
              noteSkip(provider,model,'UPSTREAM_DECLARED_POOL_STOP_THIS_REQUEST')
              // Local scope wait never poisons the provider/model readiness.
              localLimit = true
              notePreflightWait(until,status)
              rememberCooldown({until,status,reason:'QUOTA_EXHAUSTED'})
              skippedCooldownUntil = skippedCooldownUntil == null ? until : Math.min(skippedCooldownUntil,until)
              // Keep the known pool evidence, but an explicit negative retry
              // instruction also stops this provider for this request.
              if (boundedAutoChat && (accountAllowance || e?.providerShouldRetry === false)) {
                stoppedProvidersThisRequest.add(provider)
                waiting.push(...failures)
                continue batchLoop
              }
              // Only a separately declared identity at this same scope can try.
              continue
            }
            stoppedProvidersThisRequest.add(provider)
            noteSkip(provider, model, autoFailure.errorCode)
            if (!(boundedAutoChat && autoFailure.failureKind==='QUOTA_EXHAUSTED' && autoFailure.cooldownScope==='KEY')) nonWaitFailure = true
            continue batchLoop
          }
          if (autoFailure.failureKind === 'OUTPUT_QUALITY') {
            skipModelsThisRequest.add(`${provider}:${model}`)
            break
          }
          if (effectiveOpts.skipModelOnEmptyOrOversized && isEmptyOrOversizedLike(e)) {
            skipModelsThisRequest.add(`${provider}:${model}`)
            break
          }
          if (autoResolution.autoOverride || effectiveOpts.skipAutoSelection) {
            const state = autoState
            if (state) {
              const retry = state === 'QUOTA' ? rateLimitCooldownMinutes(e, msg, model, autoResolution.autoOverride) * 60_000 : undefined
              failures.push(verdict(state, 'task', Date.now(), retry, undefined, { status, detail: msg }))
            }
            // A provider can return 403 for an upgrade. Never cool the whole
            // key for a model subscription; allow a sibling immediately.
            if (state === 'PAYMENT_REQUIRED') {
              // The same model+credential restriction applies in both
              // selection modes. Keep genuine account-balance handling as
              // before, and never broaden a subscription refusal to siblings.
              const modelRestriction = status === 402 &&
                (isModelSubscriptionRestriction(msg, status) || !isExplicitKeyBalanceExhaustion(msg))
              const blockedModel = modelRestriction ? model : autoKeyModel
              if (blockedModel) {
                markModelCooldown(provider, currentKey, blockedModel, state, 360, status)
                await markPersistentCooldown(provider, keyIndex, blockedModel, state, status, 360, currentKey)
              }
              continue
            }
          }
          // Step 5 — PROVIDER_DOWN: repeated 5xx / network / DNS errors
          // across models of one provider cool the WHOLE provider once
          // the threshold is met, instead of hammering each model in turn.
          // BELOW the threshold a 500 is still one bad key, not a dead
          // provider: the model is NOT skipped and the next key is tried
          // (a plain 500 must never skip the remaining keys of a model —
          // the sticky-disabled key-order tests pin this). Only when the
          // threshold is met (>=3 hits in 60s across >=2 models) does the
          // provider cool and the model loop break.
          if (autoFailure.failureKind === 'PROVIDER_DOWN' || isProviderDownLike(e, status)) {
            const down = recordProviderDownHit(providerDownState, provider, model)
            providerDownState = down.state
            if (down.providerDown) {
              markProviderCooldown(provider, msg, 15, status)
              noteSkip(provider, model, 'PROVIDER_DOWN')
              skipModelsThisRequest.add(`${provider}:${model}`)
              break
            }
          }
          if (provider === 'ALBORIHI') {
            const action = await handleAlborihiFailure({ key: currentKey, keyIndex, model, error: e, message: msg, status })
            if (action === 'break') {
              skipModelsThisRequest.add(`${provider}:${model}`)
              break
            }
            if (action === 'continue') continue
          }
          if (provider === 'OPENAI_COMPAT' && isNvidiaOpenAiCompatibleBaseUrl(s.openaiCompatBaseUrl) && isNvidiaHardModelFailure(e, msg, status)) {
            skipModelsThisRequest.add(`${provider}:${model}`)
            await recordNvidiaHardFailureAndMaybeDead(provider, model, msg, status)
            break
          }
          if (isSchemaFailureLike(e)) {
            skipModelsThisRequest.add(`${provider}:${model}`)
            break
          }
          if (isDeadModelLike(e)) {
            skipModelsThisRequest.add(`${provider}:${model}`)
            await markPersistentModelDead(provider, model, msg, status)
            break
          }
          if (status === 402 || isNoBalanceLike(e)) {
            // HTTP 402 alone does not prove that the entire key is out of credit.
            // A model-specific payment/subscription restriction must not block its siblings.
            if (status === 402 && (isModelSubscriptionRestriction(msg, status) || !isExplicitKeyBalanceExhaustion(msg))) {
              // Persist the same model+credential cooldown consulted by
              // both modes, while allowing another credential for this model.
              markModelCooldown(provider, currentKey, model, 'PAYMENT_REQUIRED', 360, status)
              await markPersistentCooldown(provider, keyIndex, model, 'PAYMENT_REQUIRED', status, 360, currentKey)
              continue
            }
            markCooldown(provider, currentKey, msg, 24 * 60, status)
            await markPersistentNoBalance(provider, keyIndex, msg, status, currentKey)
            continue
          }
          if (isHighDemandLike(e)) {
            skipModelsThisRequest.add(`${provider}:${model}`)
            if (highDemandCooldownScope(model, msg, status) === 'model') {
              await applyTransientModelFailureCooldown(provider, currentKey, keyIndex, model, msg, status)
            } else {
              markCooldown(provider, currentKey, msg, 1, status)
              await markPersistentCooldown(provider, keyIndex, undefined, msg, status, 1, currentKey)
            }
            break
          }
          if (isTimeoutLike(e)) {
            skipModelsThisRequest.add(`${provider}:${model}`)
            await applyTransientModelFailureCooldown(provider, currentKey, keyIndex, model, msg, status)
            break
          }
          if (isQuotaLike(e)) {
            recordProviderRateLimitAndMaybeCooldown(provider, effectiveOpts, msg, status)
            const scope = autoResolution.autoOverride && autoFailure.failureKind === 'QUOTA_EXHAUSTED' ? (autoFailure.cooldownScope === 'KEY' ? 'key' : 'model') : classifyRateLimitScope(model, msg, status)
            const minutes = rateLimitCooldownMinutes(e, msg, model, autoResolution.autoOverride)
            if (scope === 'key') {
              markCooldown(provider, currentKey, msg, minutes, status)
              await markPersistentCooldown(provider, keyIndex, undefined, msg, status, minutes, currentKey)
            } else {
              markModelCooldown(provider, currentKey, model, msg, minutes, status)
              await markPersistentCooldown(provider, keyIndex, model, msg, status, minutes, currentKey)
              if (!autoResolution.autoOverride && !effectiveOpts.skipAutoSelection && shouldEscalateModelRateLimit(provider, currentKey, model, msg)) {
                markCooldown(provider, currentKey, msg, minutes, status)
                await markPersistentCooldown(provider, keyIndex, undefined, msg, status, minutes, currentKey)
              }
            }
            if (autoResolution.autoOverride) continue
          }
          if (isAuthLike(e)) {
            markCooldown(provider, currentKey, msg, 60, status)
            await markPersistentCooldown(provider, keyIndex, model, msg, status, 60, currentKey)
          }
        }
      }
      // Only after exhausting the keys for this model. A later working key
      // returns above and must never inherit the previous key's failure.
      // A shorter quota wait on one key wins over a subscription block
      // on another, independent of key order. Keep per-key cooldowns.
      const failedReadiness = failures.sort((a, b) => a.until - b.until)[0]
      if (effectiveOpts.skipAutoSelection && failedReadiness) probeFailure = failedReadiness
      if (autoResolution.autoOverride && failedReadiness) {
        waiting.push(failedReadiness)
        // A local cap can be edited or another key added. Do not turn it
        // into a provider-wide model block for other requests.
        if (!localLimit) await saveVerdict(settingStore(), { provider, model, keyScope: providerScope(provider) }, failedReadiness)
      }
    }
  }

  logRouterSummary(attempts, false)
  if (effectiveOpts.skipAutoSelection && (attempts.length || probeFailure)) {
    const last = attempts[attempts.length - 1]
    if (probeFailure) {
      const status = { PAYMENT_REQUIRED: 402, QUOTA: 429, UNAVAILABLE: 503, READY: 200 }[probeFailure.state]
      throw Object.assign(new Error(probeFailure.state), { status, retryAt: probeFailure.until })
    }
    throw Object.assign(new Error(last.error || 'PROBE_FAILED'), { status: last.status })
  }
  if (Number.isFinite(effectiveOpts.deadlineMs || NaN) && Date.now() >= Number(effectiveOpts.deadlineMs)) throw deadlineExceeded()
  if (isVerifierCall(effectiveOpts)) await recordQuestionVerifierNoCandidate(verifierNoCandidate)
  // Budget, health, capability and key filters may skip alternatives without
  // making a call. Their presence in the initial ranking must not turn a
  // temporary wait into a failed book chunk. Keep actual content errors.
  if (autoResolution.autoOverride && waiting.length && !nonWaitFailure) throw readinessWaitError(waiting)
  if (isVerifierCall(effectiveOpts) && attempts.length === 0 && onlySameFamilyModelsExcluded) throw verifierSameFamilyUnavailable(attempts)
  if (isVerifierCall(effectiveOpts)) throw verifierUnavailable(attempts)
  if (taskLevel === 'ACADEMIC_CRITICAL') {
    const err: any = academicProviderUnavailable(attempts)
    if (skippedCooldownUntil) err.retryAt = new Date(skippedCooldownUntil).toISOString()
    throw err
  }
  if (preflightRetryAt !== undefined && attempts.length === 0 && preflightRetryAt > Date.now()) {
    throw Object.assign(new Error('TEXT_AI_PREFLIGHT_PROVIDER_WAIT'), { code: 'TEXT_AI_PREFLIGHT_PROVIDER_WAIT',
      retryAt: new Date(preflightRetryAt).toISOString() })
  }
  const failureMessage = errors.join(' | ') || 'TEXT_AI_ROUTER_FAILED'
  throw new Error(skipNotes.length ? `${failureMessage} || تخطّى: ${skipNotes.join('، ')}` : failureMessage)
}

// D0 telemetry: the effective router configuration the academic pipeline
// runs under, in a log-friendly shape. Read-only; used by
// src/lib/ai-pipeline-log.ts to stamp every pipeline run with the exact
// configuration (profile) version it executed under.
export async function pipelineConfigSnapshot(): Promise<{ policy: string; allowedModels: string[]; verifierPreferred: string[] }> {
  const s = await settings()
  return {
    policy: s.policy,
    allowedModels: s.academicAllowlist.map((m) => `${m.provider}:${m.model}`),
    verifierPreferred: s.verifierPreferred.map((m) => `${m.provider}:${m.model}`),
  }
}

export async function textAiCompleteWithMetadata(opts: TextAiCallOpts): Promise<TextAiCompletionResult> {
  let context: { provider?: string; model?: string } = {}
  const text = await textAiComplete({
    ...opts,
    validate: (output, providerContext) => {
      opts.validate?.(output, providerContext)
      context = providerContext || {}
    },
  })
  if (!context.provider || !context.model) throw new Error('TEXT_AI_ROUTER_MISSING_PROVIDER_METADATA')
  return { text, provider: context.provider as ConcreteProvider, model: context.model }
}

export async function textAiCompleteJsonWithMetadata(opts: Omit<TextAiCallOpts, 'json'>): Promise<TextAiCompletionResult> {
  return textAiCompleteWithMetadata({ ...opts, json: true })
}

export async function textAiCompleteJson(opts: Omit<TextAiCallOpts, 'json'>): Promise<string> {
  return textAiComplete({ ...opts, json: true })
}

export async function* textAiStreamText(opts: TextAiCallOpts): AsyncGenerator<string> {
  yield await textAiComplete(opts)
}

// Provider-controlled error messages may echo an API key, including keys
// that do not match the generic secret patterns. Scrub the exact custom key
// before truncating, recording, or returning diagnostic text.
export function __testRedactCustomTextAiErrorForTests(provider: string, key: string, message: string): string {
  const raw = String(message || '')
  if (!isCustomTextAiProviderId(provider) || !key) return raw
  return redactSecrets(raw.split(key).join('[redacted]'))
}

export async function textAiTestConnection(): Promise<{ ok: boolean; provider?: string; model?: string; reply?: string; error?: string; nvidiaDiscovery?: { count: number; selected: string[] } }> {
  const s = await settings()
  const providers = providerOrder(s)
  if (!providers.length) return { ok: false, error: 'TEXT_AI_ROUTER_NOT_CONFIGURED' }
  const errors: string[] = []
  let accountStop: { provider: string; message: string } | undefined
  let nvidiaDiscovery: { count: number; selected: string[] } | undefined
  const requestSeq = ++routerRequestSeq
  for (const provider of providers) {
    const providerModels = providerModelsForRequest(provider, s, await modelFallbacks(s, provider), requestSeq)
    if (provider === 'OPENAI_COMPAT' && isNvidiaOpenAiCompatibleBaseUrl(s.openaiCompatBaseUrl)) {
      nvidiaDiscovery = { count: nvidiaDiscoverySourceCount(s), selected: providerModels.slice(0, 4) }
    }
    modelLoop: for (const model of providerModels) {
      for (const key of candidateKeys(provider, s).slice(0, 2)) {
        const started = Date.now()
        const keyIndex = Math.max(1, providerKeys(s, provider).indexOf(key) + 1)
        try {
          const reply = await callProvider(provider, s, key, model, { system: 'أجب بكلمة واحدة فقط.', history: [{ role: 'user', text: 'اكتب: جاهز' }], maxOutputTokens: 32 })
          const at = new Date().toISOString()
          const ms = Date.now() - started
          lastResult = { provider, model, ok: true, at }
          recordAttempt({ provider, model, keyIndex, ok: true, ms, at })
          return { ok: true, provider, model, reply, ...(nvidiaDiscovery ? { nvidiaDiscovery } : {}) }
        } catch (e: any) {
          if (e instanceof ReportedPaidRegistryUnavailable) {
            errors.push(`${provider}/${model}: REPORTED_PAID_REGISTRY_UNAVAILABLE`); continue
          }
          if (e instanceof ReportedPaidModelSkipped) {
            errors.push(`${provider}/${model}: PAID_BLOCKED`)
            continue
          }
          const at = new Date().toISOString()
          const ms = Date.now() - started
          const msg = __testRedactCustomTextAiErrorForTests(provider, key, String(e?.message || e)).slice(0, 260)
          const status = statusFromError(e)
          const rawRequestId = requestIdFromError(e)
          const requestId = rawRequestId
            ? __testRedactCustomTextAiErrorForTests(provider, key, rawRequestId).slice(0, 120)
            : undefined
          lastResult = { provider, model, ok: false, error: msg, at }
          recordAttempt({ provider, model, keyIndex, ok: false, ms, status, error: msg, ...(requestId ? { requestId } : {}), at })
          errors.push(`${provider}/${model}/key#${keyIndex}: ${msg}`)
          const stopMessage = accountRateLimitStopMessage({ provider, model, message: msg, status })
          if (stopMessage) {
            // Account cap: stop this provider's remaining models/keys only.
            // Other providers have separate quotas, so the test continues to
            // the next provider; the wait message stays in the final result.
            if (!accountStop) accountStop = { provider, message: stopMessage }
            if (isQuotaLike(e)) markCooldown(provider, key, msg, undefined, status)
            break modelLoop
          }
          if (provider === 'OPENAI_COMPAT' && isNvidiaOpenAiCompatibleBaseUrl(s.openaiCompatBaseUrl) && isNvidiaHardModelFailure(e, msg, status)) {
            await recordNvidiaHardFailureAndMaybeDead(provider, model, msg, status)
            break
          }
          if (isTimeoutLike(e)) markCooldown(provider, key, msg, 2, status)
          if (isQuotaLike(e)) markCooldown(provider, key, msg, undefined, status)
          if (isAuthLike(e)) markCooldown(provider, key, msg, 60, status)
        }
      }
    }
  }
  const otherErrors = accountStop ? errors.filter((entry) => !entry.startsWith(`${accountStop.provider}/`)).slice(0, 2) : errors.slice(0, 4)
  return { ok: false, error: [accountStop?.message, ...otherErrors].filter(Boolean).join(' | ') || 'تعذر اختبار أي مزود نصوص متاح. راجع المفاتيح أو النماذج أو حالة cooldown.', ...(nvidiaDiscovery ? { nvidiaDiscovery } : {}) }
}

// Read-only current key-set scope for health scoring. Never expose credentials.
export async function textAiMonitoringKeyState(provider: string): Promise<{ scope?: string; singleKey: boolean }> {
  try {
    const s = await settings()
    const keys = providerKeys(s, provider as ConcreteProvider)
    return { scope: readinessKeyScope(keys), singleKey: keys.length === 1 }
  } catch {
    return { singleKey: false }
  }
}

// Admin GET snapshot only: share the router's cost/key/health evidence,
// never run discovery, increment key usage, reserve spend, or probe a model.
export async function textAiAutoMonitoringPolicy(candidates: AutoCandidate[]) {
  const s = await settings()
  const store = settingStore()
  const providers = [...new Set(candidates.map(c => c.provider))] as ConcreteProvider[]
  await loadCatalogPaid(s, providers)
  const modelKeys = [...new Set(candidates.map(c => modelHealthKey(c.provider, c.model)))]
  const limitKeys = providers.map(provider => `AI_KEY_LIMIT:${provider}`)
  const [healthRows, limitRows, persistedCooldowns, dead, noBalance, budgetAvailable] = await Promise.all([
    store.read(modelKeys), store.read(limitKeys),
    store.scan?.('AI_COOLDOWN:') || {}, store.scan?.('AI_MODEL_DEAD:') || {}, store.scan?.('AI_NO_BALANCE:') || {},
    paidBudgetAvailable(s, estimatedPaidCostUsd({ history: [], system: '', maxOutputTokens: 1 }), true),
  ])
  const persistent = { ...persistedCooldowns, ...dead, ...noBalance } as Record<string, string>
  const poolCooldowns = new Map<string, number>()
  let poolCooldownReadFailed = false
  if (s.autoMode && s.quotaRegistry.groups.length) {
    try {
      const values = await store.read(s.quotaRegistry.groups.map(quotaPoolCooldownKey))
      for (const g of s.quotaRegistry.groups) {
        const until = parseQuotaPoolCooldown(values[quotaPoolCooldownKey(g)] || '', Date.now())
        if (until) poolCooldowns.set(g.id, until)
      }
    } catch { poolCooldownReadFailed = true }
  }
  const rateWait = new Map<string, number>()
  // The real counter helper increments BEFORE a call; never invoke it
  // here. Only read existing windows to assess the next local slot.
  if (hasDatabaseUrl()) {
    const checks: Array<{ provider: string; keyHash: string; window: 'rpm' | 'rpd'; windowStart: Date; max: number }> = []
    for (const provider of providers) {
      let limits: { rpm?: number; rpd?: number }
      try { limits = JSON.parse(limitRows[`AI_KEY_LIMIT:${provider}`] || '{}') || {} } catch { continue }
      for (const window of ['rpm', 'rpd'] as const) {
        const max = Number(limits[window])
        if (!Number.isFinite(max) || max <= 0) continue
        const windowStart = rateWindowStart(window)
        for (const key of providerKeys(s, provider)) checks.push({ provider, keyHash: keyHashForRateLimit(key), window, windowStart, max })
      }
    }
    if (checks.length) {
      const rows = await db.keyRateWindow.findMany({
        where: { OR: checks.map(({ keyHash, window, windowStart }) => ({ keyHash, window, windowStart })) },
        select: { keyHash: true, window: true, windowStart: true, count: true },
      })
      const counts = new Map(rows.map(row => [`${row.keyHash}:${row.window}:${row.windowStart.getTime()}`, row.count]))
      for (const check of checks) {
        if ((counts.get(`${check.keyHash}:${check.window}:${check.windowStart.getTime()}`) || 0) >= check.max) {
          const key = `${check.provider}:${check.keyHash}`
          rateWait.set(key, Math.max(rateWait.get(key) || 0, check.windowStart.getTime() + (check.window === 'rpm' ? 60_000 : 86_400_000)))
        }
      }
    }
  }
  const routerState = [
    ...Object.entries(persistent).map(([key, value]) => persistentRouterStateItem(key, value)).filter((item): item is TextAiRouterStateItem => Boolean(item)),
    ...memoryRouterStateItems(s),
  ].sort((a, b) => a.provider.localeCompare(b.provider) || a.type.localeCompare(b.type) || String(a.keyIndex ?? '').localeCompare(String(b.keyIndex ?? '')) || String(a.model || '').localeCompare(String(b.model || '')))
    // Scoped subscription cooldown identifiers contain a key fingerprint;
    // only the public model identifier belongs in the dashboard.
    .map(item => ({ ...item, model: item.model?.replace(/^auto-subscription:[^:]+:/, '') || null }))
  return {
    auto: s.autoMode, paidMode: s.paidUsageMode, budgetAvailable, routerState,
    inspect(candidate: AutoCandidate, purpose: TextAiPurpose): { costTier: ReturnType<typeof autoCostTierAtDispatch>; keyScope?: string; excludedReason?: string; retryAt?: number } {
      const provider = candidate.provider as ConcreteProvider
      const model = candidate.model
      const keys = providerKeys(s, provider)
      const keyScope = readinessKeyScope(keys)
      const costTier = autoCostTierAtDispatch(s, provider, model, candidate)
      const evidence = { costTier, keyScope }
      if (!keys.length) return { ...evidence, excludedReason: 'NO_KEY' }
      // Same gateway restriction as the router's GENERAL request path.
      if (!s.allowPublicGateways && ['DEEPINFRA', 'TOGETHER', 'RELAYROUTER', 'OPENAI_COMPAT'].includes(provider)) return { ...evidence, excludedReason: 'GATEWAY_BLOCKED' }
      if (!filterVoiceModelsFromTextRanking([candidate]).length) return { ...evidence, excludedReason: 'UNSUPPORTED_TEXT_MODEL' }
      if (purpose === 'VISION' && !modelSupportsVisionAttachment(provider, model, modelCapabilitiesFor(provider, s, model), [{ mimeType: 'image/png', base64: '' }])) return { ...evidence, excludedReason: 'CAPABILITY_MISSING:vision/ocr' }
      const health = healthForCurrentKeys(parseModelHealth(healthRows[modelHealthKey(provider, model)]), keys)
      if (recentFailedHealth(health)) return { ...evidence, excludedReason: 'HEALTH_SKIP' }
      if (isPersistentModelDead(persistent, provider, model)) return { ...evidence, excludedReason: 'MODEL_DEAD' }
      // CHAT card describes ordinary bounded dialogue; mirror its current
      // shared-account and declared-pool cooldown gates, not model guesses.
      const boundedChat = s.autoMode && purpose === 'CHAT'
      if (boundedChat && poolCooldownReadFailed && s.quotaRegistry.groups.some(g => g.provider === provider)) return { ...evidence, excludedReason: 'QUOTA_POOL_STATE_UNAVAILABLE' }
      const cooldownEnds = candidateKeys(provider, s).map(key => {
        const index = Math.max(1, keys.indexOf(key) + 1)
        const autoKeyModel = keys.length > 1 ? `auto-subscription:${keyHashForRateLimit(key)}:${model}` : undefined
        const identity = boundedChat && s.quotaRegistry.groups.length ? quotaCredential(provider, baseFor(s,provider), key, index) : undefined
        return Math.max(
          boundedChat ? observedAccountCooldownWait(s, provider, identity, persistent) : 0,
          identity ? declaredPoolCooldownWait(s, identity, model, poolCooldowns, true) : 0,
          cooldownForKey(persistent[noBalanceKey(provider, index)], key)?.until || 0,
          persistentKeyCooldown(persistent, provider, index, key)?.until || 0,
          persistentModelCooldown(persistent, provider, index, model, key)?.until || 0,
          autoKeyModel ? persistentModelCooldown(persistent, provider, index, autoKeyModel, key)?.until || 0 : 0,
          activeMemoryCooldown(provider, key)?.until || 0,
          activeMemoryModelCooldown(provider, key, model)?.until || 0,
          autoKeyModel ? activeMemoryModelCooldown(provider, key, autoKeyModel)?.until || 0 : 0,
          rateWait.get(`${provider}:${keyHashForRateLimit(key)}`) || 0,
        )
      })
      // A single cooled key does not prohibit the same model on its other
      // configured keys. This is key-set readiness, not per-key proof.
      if (cooldownEnds.length && cooldownEnds.every(until => until > Date.now())) return {
        ...evidence, excludedReason: 'QUOTA_COOLDOWN', retryAt: Math.min(...cooldownEnds),
      }
      return evidence
    },
  }
}

export async function textAiProviderKeyScope(provider: string): Promise<string | undefined> {
  try {
    const s = await settings()
    return readinessKeyScope(providerKeys(s, provider as ConcreteProvider))
  } catch {
    return undefined
  }
}


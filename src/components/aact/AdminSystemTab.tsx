'use client'

import { useEffect, useState } from 'react'
import { AdminAiQuotaIdentity } from './AdminAiQuotaIdentity'
import { api } from '@/lib/store'
import { useToast } from '@/hooks/use-toast'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import {
  Loader2, Mail, CreditCard, Network, SendHorizonal, ShieldCheck, Save,
  CheckCircle2, XCircle, Clock3, Info, Bot, Radio, Upload,
  ChevronUp, ChevronDown, Trash2,
} from 'lucide-react'

interface EmailLog {
  id: string
  to: string
  subject: string
  event: string
  status: string
  error?: string | null
  createdAt: string
}

interface PaymentMethodStatus {
  id: string
  label: string
  enabled: boolean
  configured: boolean
  kind: 'gateway' | 'manual' | 'placeholder'
  reason?: string
}

interface PaymentDiagnostics {
  mode: 'SANDBOX' | 'LIVE'
  sandboxAllowed: boolean
  stripeConfigured: boolean
  stripeWebhookConfigured: boolean
  stripeKeyKind: 'live' | 'test' | 'unknown' | 'missing'
  paypalConfigured: boolean
  paypalApiBase: string
  paypalBaseKind: 'live' | 'sandbox' | 'custom' | 'missing'
  usdtConfigured?: boolean
  usdtNetwork?: string
  trueGatewayCount: number
  warnings: string[]
  errors: string[]
  methods: PaymentMethodStatus[]
}

interface LaunchReadinessItem {
  id: string
  label: string
  status: 'ok' | 'warn' | 'error'
  detail: string
}

interface BackupStatus {
  configured: {
    secretConfigured: boolean
    storageConfigured: boolean
    encryptionConfigured?: boolean
    localFallbackAllowed: boolean
    includeSessions: boolean
    isolatedRestoreEnabled?: boolean
    tableCount: number
  }
  recent: Array<{ id: string; action: string; entityId?: string | null; details?: string | null; createdAt: string }>
}

interface BackupRunResult {
  ok: boolean
  fileName: string
  exportedAt: string
  durationMs: number
  tables: number
  counts: Record<string, number>
  errors: Array<{ table: string; error: string }>
  encrypted?: boolean
  storage: { provider: string; key: string; size: number; mimeType: string; url?: string }
  checksum: { sha256: string; uncompressedSha256?: string; uncompressedBytes?: number; compressedBytes?: number; encryptedSha256?: string; encryptedBytes?: number }
}

type TextInventory = { observedAt: number; partial?: boolean; models: Array<{ model: string; price: "free" | "paid" | "unknown"; evidence: string; available: boolean | null }> }

interface TextAiModelHealth {
  inventory?: TextInventory | null
  ok: boolean
  provider: string
  available: string[]
  excluded: Array<{ key: string; kind: string; reason: string; status?: number | null; until: string }>
  top: Array<{ provider: string; model: string; score: number; success: number; failCount: number; avgMs: number }>
  health?: Array<{ provider: string; model: string; status: string; purposeScores?: Record<string, number>; health?: { ok: boolean; latencyMs?: number; checkedAt?: string; status?: number; error?: string; chatChallengePassed?: boolean } | null }>
}

interface TextAiRouterStateItem {
  type: 'KEY_COOLDOWN' | 'MODEL_COOLDOWN' | 'PROVIDER_COOLDOWN' | 'NO_BALANCE' | 'MODEL_DEAD'
  source: 'db' | 'memory'
  provider: string
  keyIndex: number | null
  model: string | null
  until: string
  reason: string
  status: number | null
}

interface BackupInspectResult {
  ok: boolean
  mode: 'inspect' | 'restore'
  encrypted?: boolean
  storage?: { provider: string; key: string; size: number; mimeType: string }
  meta?: Record<string, unknown> | null
  tables?: Array<{ name: string; rows?: number; expected?: number; mismatch?: boolean }>
  integrity?: { valid: boolean; errors: string[]; expectedTables: number; includedTables: number; missingTables: string[] }
  tableCount?: number
  results?: Array<{ table: string; rows: number; processed: number; skipped?: boolean; error?: string }>
  errors?: Array<{ table: string; error?: string }>
}

type PrivateFilesSource = 'AdmissionDocument' | 'PaymentProof' | 'AssignmentSubmission' | 'ThesisSubmission' | 'ServiceDeliverable'

interface PrivateFilesTypeReport {
  label: string
  records: number
  toMigrate: number
  alreadyPrivate: number
  missing: number
  storageKeyUpdates: number
  missingIds: string[]
}

interface PrivateFilesReport {
  ok: boolean
  mode: 'dry-run' | 'execute'
  executed: boolean
  batchSize: number
  processed: number
  cursor: string | null
  nextCursor: string | null
  done: boolean
  byType: Record<PrivateFilesSource, PrivateFilesTypeReport>
  notes: string[]
}

const PRIVATE_FILE_TYPE_ORDER: PrivateFilesSource[] = ['AdmissionDocument', 'PaymentProof', 'AssignmentSubmission', 'ThesisSubmission', 'ServiceDeliverable']

type CustomProviderSummary = {
  id: string
  name: string
  baseUrl: string
  enabled: boolean
  selectedModel: string
  allowPaid: boolean
  hasKey: boolean
}

interface SystemData {
  customProviders?: CustomProviderSummary[]
  values: Record<string, string>
  secretsSet: Record<string, boolean>
  secretsEncryption?: { configured: boolean; unencryptedKeys: string[] }
  smtpEnabled: boolean
  resendConfigured?: boolean
  paymentMode: string
  payment?: PaymentDiagnostics
  launchReadiness?: LaunchReadinessItem[]
  turnConfigured: boolean
  gemini?: {
    source: 'env' | 'db' | 'none'
    adminKeySet: boolean
    envKeySet: boolean
    activeMask: string
  }
  textAi?: {
    selectedProvider: string
    activeProvider: string | null
    policy?: 'primary_first' | 'balanced' | 'quality_first' | 'cost_saver' | 'fallback_only'
    externalConfigured: boolean
    keyCounts?: Record<string, number>
    cooldowns?: Array<{ provider: string; key: string; until: string; reason: string }>
    lastResult?: { provider: string; model: string; ok: boolean; error?: string; at: string } | null
    openaiConfigured: boolean
    anthropicConfigured: boolean
    zaiConfigured: boolean
    openaiModel: string
    anthropicModel: string
    zaiModel: string
    message: string
  }
  agent?: {
    enabled: boolean
    provider: 'LOCAL_OPENAI' | 'GEMINI' | 'AUTO'
    source: 'settings' | 'env' | 'none'
    baseUrl: string
    model: string
  }
  emails: EmailLog[]
}

const GEMINI_SUPERVISOR_LIVE_MODEL_CHOICES = [
  { value: 'gemini-3.8-live', label: 'Gemini 3.8 Live — المشرف الذكي / أقل تأخير' },
  { value: 'gemini-3.1-flash-live-preview', label: 'Gemini 3.1 Flash Live Preview — احتياطي' },
  { value: 'gemini-2.5-flash-native-audio-preview-12-2025', label: 'Gemini 2.5 Flash Native Audio — توافق قديم' },
]

const GEMINI_DISCUSSION_LIVE_MODEL_CHOICES = [
  { value: 'gemini-3.8-live-extended-thinking', label: 'Gemini 3.8 Live Extended Thinking — المناقشة / الدفاع' },
  { value: 'gemini-3.8-live', label: 'Gemini 3.8 Live — احتياطي للمناقشة' },
  { value: 'gemini-3.1-flash-live-preview', label: 'Gemini 3.1 Flash Live Preview — توافق قديم' },
]

const GEMINI_THINKING_CHOICES = [
  { value: 'high', label: 'High — تفكير أعمق للمناقشة' },
  { value: 'medium', label: 'Medium — توازن' },
  { value: 'low', label: 'Low — سرعة أعلى' },
]

export const TEXT_PROVIDER_CHOICES = [
  { value: 'GEMINI', label: 'Gemini Router — مفاتيح Gemini متعددة للنصوص' },
  { value: 'AUTO', label: 'تلقائي — Router بين كل المزودين المتاحين' },
  { value: 'OPENAI', label: 'OpenAI / ChatGPT للنصوص' },
  { value: 'ANTHROPIC', label: 'Claude للنصوص' },
  { value: 'ZAI', label: 'GLM / Z.AI للنصوص' },
  { value: 'GROQ', label: 'Groq — سريع للنماذج المفتوحة' },
  { value: 'OPENROUTER', label: 'OpenRouter — بوابة نماذج متعددة' },
  { value: 'DEEPINFRA', label: 'DeepInfra — نماذج مفتوحة' },
  { value: 'TOGETHER', label: 'Together AI — نماذج مفتوحة' },
  { value: 'UNOROUTER', label: 'UnoRouter — خط احتياطي أخير' },
  { value: 'ALBORIHI', label: 'Alborihi AI — بوابة OpenAI-compatible مدفوعة' },
  { value: 'RELAYROUTER', label: 'RelayRouter — بوابة نماذج متعددة مدفوعة' },
  { value: 'TOPTOOLS', label: 'Top Tools AI — بوابة OpenAI-compatible' },
  { value: 'OPENAI_COMPAT', label: 'OpenAI-compatible Gateway — Relay/LiteLLM/خاص' },
  { value: 'MISTRAL', label: 'Mistral AI — نماذج كبيرة بخطة مجانية' },
  { value: 'CLOUDFLARE', label: 'Cloudflare Workers AI — نماذج مفتوحة بحصة يومية' },
  { value: 'APINEX', label: 'APInex — بوابة مجانية بحصة يومية (احتياط أخير)' },
  { value: 'OXION', label: 'Oxion AI — بوابة مدفوعة بخطة Pro (احتياطي)' },
]

const ROUTER_POLICY_CHOICES = [
  { value: 'primary_first', label: 'Primary First — يبدأ بالمزود المختار ثم الاحتياطات' },
  { value: 'balanced', label: 'Balanced — تدوير بسيط بين المزودين' },
  { value: 'quality_first', label: 'Quality First — Claude/OpenAI ثم البقية' },
  { value: 'cost_saver', label: 'Cost Saver — Groq/GLM/Gateways أولاً' },
  { value: 'fallback_only', label: 'Fallback Only — المزود المختار فقط' },
]

const ROUTER_POLICY_SOURCE_CHOICES = [
  { value: 'legacy', label: 'افتراضي النظام — يحافظ على السياسات المكتوبة بالكود' },
  { value: 'admin', label: 'سياسة لوحة الإدارة — تستخدم القائمة أعلاه في المسارات الأكاديمية' },
]

const POLICY_RANK_BY_CHOICES = [
  { value: 'provider', label: 'اسم المزوّد — الحالي' },
  { value: 'family', label: 'عائلة النموذج' },
]

const DEFAULT_FAMILY_QUALITY_ORDER = 'claude,gpt,gemini,deepseek,qwen,kimi,glm,grok,gpt-oss,llama,other'
const DEFAULT_FAMILY_COST_ORDER = 'gpt-oss,llama,qwen,glm,deepseek,gemini,kimi,grok,gpt,claude,other'

const OPENAI_TEXT_MODEL_CHOICES = [
  { value: 'gpt-5.1', label: 'GPT-5.1 — تحليل وتوليد قوي' },
  { value: 'gpt-5', label: 'GPT-5 — احتياطي قوي' },
  { value: 'gpt-5-mini', label: 'GPT-5 Mini — أسرع وأوفر' },
]

const ANTHROPIC_TEXT_MODEL_CHOICES = [
  { value: 'claude-opus-5', label: 'Claude Opus 5 — أعلى خيار عند توفره في حسابك' },
  { value: 'claude-sonnet-4-5-20250929', label: 'Claude Sonnet 4.5 — قوي للتحليل والكتابة' },
  { value: 'claude-opus-4-1-20250805', label: 'Claude Opus 4.1 — احتياطي قوي' },
  { value: 'claude-sonnet-4-20250514', label: 'Claude Sonnet 4 — احتياطي' },
  { value: 'claude-3-7-sonnet-20250219', label: 'Claude Sonnet 3.7 — احتياطي' },
]

const ZAI_TEXT_MODEL_CHOICES = [
  { value: 'glm-4.5', label: 'GLM-4.5 — أقوى نموذج GLM عام' },
  { value: 'glm-4.5-air', label: 'GLM-4.5 Air — أسرع وأوفر' },
  { value: 'glm-4.5-x', label: 'GLM-4.5 X — أداء أعلى عند توفره' },
  { value: 'glm-4.5-airx', label: 'GLM-4.5 AirX — سريع عند توفره' },
]

const GEMINI_TEXT_ROUTER_MODEL_CHOICES = [
  { value: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash — افتراضي للنصوص' },
  { value: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash — احتياطي' },
  { value: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash — احتياطي قديم' },
]

const GROQ_TEXT_MODEL_CHOICES = [
  { value: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B Versatile — جودة أفضل' },
  { value: 'llama-3.1-8b-instant', label: 'Llama 3.1 8B Instant — أسرع' },
]

const OPENROUTER_TEXT_MODEL_CHOICES = [
  { value: 'openrouter/auto', label: 'OpenRouter Auto — يختار المتاح' },
  { value: 'meta-llama/llama-3.1-8b-instruct:free', label: 'Llama مجاني عند توفره' },
]

const OPEN_MODEL_GATEWAY_CHOICES = [
  { value: 'meta-llama/Llama-3.3-70B-Instruct', label: 'Llama 3.3 70B Instruct' },
  { value: 'meta-llama/Meta-Llama-3.1-8B-Instruct', label: 'Llama 3.1 8B Instruct' },
]

const UNOROUTER_TEXT_MODEL_CHOICES = [
  { value: 'gpt-5.6-sol:free', label: 'gpt-5.6-sol:free — مجاني' },
  { value: 'gpt-5.4:free', label: 'gpt-5.4:free — مجاني' },
  { value: 'gpt-5.2:free', label: 'gpt-5.2:free — مجاني' },
  { value: 'gpt-oss-120b:free', label: 'gpt-oss-120b:free — مجاني' },
  { value: 'gpt-oss-120b-turbo:free', label: 'gpt-oss-120b-turbo:free — مجاني' },
  { value: 'gpt-oss-20b:free', label: 'gpt-oss-20b:free — مجاني' },
  { value: 'gpt-oss-20b-turbo:free', label: 'gpt-oss-20b-turbo:free — مجاني' },
  { value: 'glm-5.3-search:free', label: 'glm-5.3-search:free — مجاني' },
  { value: 'glm-5.3-flash-search:free', label: 'glm-5.3-flash-search:free — مجاني' },
  { value: 'glm-5.3-flash-think-search:free', label: 'glm-5.3-flash-think-search:free — مجاني' },
  { value: 'glm-5.1-thinking:free', label: 'glm-5.1-thinking:free — مجاني' },
  { value: 'glm-5.1:free', label: 'glm-5.1:free — مجاني' },
  { value: 'gemini-3.8-flash-free:free', label: 'gemini-3.8-flash-free:free — مجاني' },
  { value: 'gemini-3.7-flash-free:free', label: 'gemini-3.7-flash-free:free — مجاني' },
  { value: 'nemotron-3-super-120b-a12b:free', label: 'nemotron-3-super-120b-a12b:free — مجاني' },
  { value: 'llama-4-maverick-17b-128e-instruct:free', label: 'llama-4-maverick-17b-128e-instruct:free — مجاني' },
  { value: 'llama-4-scout:free', label: 'llama-4-scout:free — مجاني' },
  { value: 'llama-3.1-8b:free', label: 'llama-3.1-8b:free — مجاني' },
  { value: 'minimax-m2.5:free', label: 'minimax-m2.5:free — مجاني' },
  { value: 'deepseek/deepseek-v3.2:free', label: 'deepseek/deepseek-v3.2:free — مجاني' },
  { value: 'deepseek/deepseek-chat:free', label: 'DeepSeek Chat Free — مجاني' },
  { value: 'mistral-medium-3.5:free', label: 'mistral-medium-3.5:free — مجاني' },
  { value: 'allam-2-7b:free', label: 'allam-2-7b:free — مجاني' },
  { value: 'bielik-11b-v3.0-instruct:free', label: 'bielik-11b-v3.0-instruct:free — مجاني' },
  { value: 'muse-glimmer-30b:free', label: 'muse-glimmer-30b:free — مجاني' },
  { value: 'ox-alpha:free', label: 'ox-alpha:free — مجاني' },
  { value: 'ling-3.0-flash-fin:free', label: 'ling-3.0-flash-fin:free — مجاني' },
]

const RELAYROUTER_TEXT_MODEL_CHOICES = [
  { value: 'relayrouter/auto', label: 'RelayRouter Auto — يختار النموذج المناسب' },
  { value: 'claude-opus-4-8', label: 'Claude Opus 4.8 عبر RelayRouter' },
  { value: 'gpt-5.5', label: 'GPT-5.5 عبر RelayRouter' },
  { value: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash عبر RelayRouter' },
]

const TOPTOOLS_TEXT_MODEL_CHOICES = [
  { value: 'top-tools-ai', label: 'top-tools-ai — احتياطي إذا تعذر تحميل كتالوج /models' },
]

const ALBORIHI_TEXT_MODEL_CHOICES = [
  { value: 'claude-sonnet-5', label: 'claude-sonnet-5 — افتراضي Alborihi' },
  { value: 'claude-opus-4-6', label: 'claude-opus-4-6 — احتياطي Alborihi' },
  { value: 'gpt-5.6-luna', label: 'gpt-5.6-luna — احتياطي Alborihi' },
]

const MISTRAL_TEXT_MODEL_CHOICES = [
  { value: 'mistral-large-latest', label: 'mistral-large-latest — الأقوى، افتراضي Mistral' },
  { value: 'mistral-medium-latest', label: 'mistral-medium-latest — توازن جودة وسرعة' },
  { value: 'mistral-small-latest', label: 'mistral-small-latest — سريع واقتصادي' },
  { value: 'codestral-latest', label: 'codestral-latest — متخصص بالكود' },
]

const CLOUDFLARE_TEXT_MODEL_CHOICES = [
  { value: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', label: 'Llama 3.3 70B — جودة أفضل' },
  { value: '@cf/openai/gpt-oss-120b', label: 'GPT-OSS 120B — قوي ومفتوح' },
  { value: '@cf/nvidia/nemotron-3-120b-a12b', label: 'Nemotron 3 120B — قوي ومفتوح' },
  { value: '@cf/ibm-granite/granite-4.0-h-micro', label: 'Granite 4.0 H Micro — خفيف احتياطي' },
]

const APINEX_TEXT_MODEL_CHOICES = [
  { value: 'free/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash — مجاني، سياق 1M' },
  { value: 'free/glm-5.3-flash', label: 'GLM 5.3 Flash — مجاني، سياق 1M' },
  { value: 'free/gpt-6-luna', label: 'GPT 6 Luna — مجاني، سياق 1M' },
  { value: 'free/minimax-m3.1-flash', label: 'MiniMax M3.1 Flash — مجاني، وزن ×2' },
  { value: 'free/gemini-3.8-flash', label: 'Gemini 3.8 Flash — مجاني، سياق 1M' },
  { value: 'free/deepseek-v4-pro-0813', label: 'DeepSeek V4 Pro — مجاني، سياق 1M' },
  { value: 'free/glm-5.3', label: 'GLM 5.3 — مجاني، وزن ×4' },
  { value: 'free/glm-5.3-flashx', label: 'GLM 5.3 FlashX — مجاني، سياق 1M' },
  { value: 'free/mimo-v2.6-pro', label: 'Mimo V2.6 Pro — مجاني، وزن ×2' },
  { value: 'free/kimi-k3', label: 'Kimi K3 — مجاني، سياق 1M' },
  { value: 'free/muse-spark-1.3', label: 'Muse Spark 1.3 — مجاني، سياق 1M' },
  { value: 'free/jev-1.13', label: 'Jev 1.13 — مجاني، سياق 64K فقط' },
]

const OXION_TEXT_MODEL_CHOICES = [
  { value: 'claude-sonnet-5', label: 'Claude Sonnet 5 — رائد متوازن' },
  { value: 'gpt-5.6', label: 'GPT 5.6 — رائد OpenAI' },
  { value: 'gemini-3.1-pro', label: 'Gemini 3.1 Pro — رائد Google' },
  { value: 'deepseek-v4', label: 'DeepSeek V4 — قوي واقتصادي' },
  { value: 'kimi-k3', label: 'Kimi K3 — سياق طويل' },
  { value: 'grok-4.6', label: 'Grok 4.6 — رائد xAI' },
]

const GEMINI_VOICE_CHOICES = [
  'Charon', 'Aoede', 'Puck', 'Kore', 'Fenrir', 'Leda', 'Orus', 'Zephyr', 'Achernar', 'Algenib', 'Callirrhoe', 'Despina', 'Erinome', 'Gacrux', 'Iapetus', 'Laomedeia', 'Pulcherrima', 'Rasalgethi', 'Sadachbia', 'Schedar', 'Sulafat', 'Umbriel', 'Vindemiatrix', 'Zubenelgenubi'
]

// تبويب «النظام: البريد والدفع» في لوحة الإدارة — مركز واحد لكل تكاملات المنصة الخارجية
export function AdminSystemTab() {
  const { toast } = useToast()
  const [data, setData] = useState<SystemData | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [paymentQrUploading, setPaymentQrUploading] = useState(false)
  const [form, setForm] = useState<Record<string, string>>({})
  const [customDraft, setCustomDraft] = useState({ id: '', name: '', baseUrl: '', apiKey: '', enabled: true, allowPaid: false })
  const [customBusy, setCustomBusy] = useState(false)
  const [customDeleteTarget, setCustomDeleteTarget] = useState<CustomProviderSummary | null>(null)
  const [openGeminiSection, setOpenGeminiSection] = useState<'core' | 'routing' | 'providers' | 'health' | 'cooldowns' | 'tests' | null>('core')
  const toggleGeminiSection = (section: 'core' | 'routing' | 'providers' | 'health' | 'cooldowns' | 'tests') => {
    const y = typeof window !== 'undefined' ? window.scrollY : 0
    setOpenGeminiSection((current) => (current === section ? null : section))
    if (typeof window !== 'undefined') window.setTimeout(() => window.scrollTo({ top: y, behavior: 'auto' }), 0)
  }
  const [textModelCatalog, setTextModelCatalog] = useState<Record<string, { models: string[]; message: string; discoveredCount: number; staticCount: number }>>({})
  const [textModelHealth, setTextModelHealth] = useState<TextAiModelHealth | null>(null)
  type HealthCheckResultRow = { provider: string; model: string; ok: boolean; latencyMs?: number; error?: string; skipped?: 'COST_NOT_PROVEN' | 'PAID_BLOCKED' | 'UNSUPPORTED_TEXT_MODEL' | 'NO_KEY' | 'ACTIVE_BLOCK' | 'KEY_CHANGED' | 'READINESS_UNAVAILABLE' | 'DEADLINE'; chatChallengePassed?: boolean }
  const [lastHealthCheck, setLastHealthCheck] = useState<{ label: string; at: string; results: HealthCheckResultRow[] } | null>(null)
  const [healthSelectedModel, setHealthSelectedModel] = useState('')
  const [textModelHealthLoading, setTextModelHealthLoading] = useState(false)
  const [routerState, setRouterState] = useState<TextAiRouterStateItem[]>([])
  const [routerStateLoading, setRouterStateLoading] = useState(false)
  const [routerStateClearing, setRouterStateClearing] = useState<string | null>(null)
  const [backupStatus, setBackupStatus] = useState<BackupStatus | null>(null)
  const [backupBusy, setBackupBusy] = useState(false)
  const [lastBackup, setLastBackup] = useState<BackupRunResult | null>(null)
  const [restoreKey, setRestoreKey] = useState('')
  const [restoreConfirm, setRestoreConfirm] = useState('')
  const [restoreBusy, setRestoreBusy] = useState(false)
  const [restorePreview, setRestorePreview] = useState<BackupInspectResult | null>(null)
  const [privateFilesBusy, setPrivateFilesBusy] = useState(false)
  const [privateFilesReport, setPrivateFilesReport] = useState<PrivateFilesReport | null>(null)
  const [privateFilesScanned, setPrivateFilesScanned] = useState(false)
  const [privateFilesConfirm, setPrivateFilesConfirm] = useState('')
  const [privateFilesProgress, setPrivateFilesProgress] = useState({ batches: 0, records: 0 })

  const load = () => {
    setLoading(true)
    setRouterStateLoading(true)
    api<SystemData>('/api/admin/system')
      .then((d) => {
        setData(d)
        setForm(d.values)
        return api<{ ok: boolean; state: TextAiRouterStateItem[] }>('/api/admin/system', { method: 'POST', body: JSON.stringify({ action: 'router-state' }) })
          .then((result) => setRouterState(result.state || []))
          .catch((e) => toast({ title: 'تعذر تحميل حالة الراوتر', description: e.message, variant: 'destructive' }))
      })
      .catch((e) => toast({ title: 'خطأ', description: e.message, variant: 'destructive' }))
      .finally(() => {
        setLoading(false)
        setRouterStateLoading(false)
      })
  }

  const loadBackupStatus = () => {
    api<BackupStatus>('/api/admin/backups')
      .then((status) => setBackupStatus(status))
      .catch(() => null)
  }

  useEffect(() => {
    load()
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => loadBackupStatus(), 600)
    return () => window.clearTimeout(timer)
  }, [])

  const activeTextProviderForModels = form.AI_TEXT_PROVIDER || data?.textAi?.selectedProvider || 'GEMINI'
  const catalogProviderForModels = activeTextProviderForModels === 'AUTO'
    ? (data?.textAi?.activeProvider || 'GEMINI')
    : activeTextProviderForModels

  type LoadTextModelHealthOpts = { notify?: boolean }
  const loadTextModelHealth = (opts?: LoadTextModelHealthOpts) => {
    if (!catalogProviderForModels) return
    setTextModelHealthLoading(true)
    api<TextAiModelHealth>('/api/admin/system', {
      method: 'POST',
      body: JSON.stringify({ action: 'text-ai-model-health', provider: catalogProviderForModels }),
    })
      .then((r) => {
        setTextModelHealth(r)
        if (opts?.notify) toast({ title: 'تم تحديث صحة النماذج', description: `${r.available?.length || 0} نموذج في كتالوج التنفيذ لدى ${catalogProviderForModels}.` })
      })
      .catch(() => {
        setTextModelHealth(null)
        if (opts?.notify) toast({ title: 'تعذر تحديث صحة النماذج', variant: 'destructive' })
      })
      .finally(() => setTextModelHealthLoading(false))
  }

  const refreshTextModelHealthNow = () => {
    setLastHealthCheck(null)
    loadTextModelHealth({ notify: true })
  }

  const loadRouterState = async () => {
    setRouterStateLoading(true)
    try {
      const result = await api<{ ok: boolean; state: TextAiRouterStateItem[] }>('/api/admin/system', { method: 'POST', body: JSON.stringify({ action: 'router-state' }) })
      setRouterState(result.state || [])
    } catch (e: any) {
      toast({ title: 'تعذر تحميل حالة الراوتر', description: e.message, variant: 'destructive' })
    } finally {
      setRouterStateLoading(false)
    }
  }

  const clearRouterStateItem = async (item: TextAiRouterStateItem) => {
    const clearId = `${item.type}:${item.provider}:${item.keyIndex ?? ''}:${item.model || ''}`
    setRouterStateClearing(clearId)
    try {
      const result = await api<{ ok: boolean; state: TextAiRouterStateItem[] }>('/api/admin/system', {
        method: 'POST',
        body: JSON.stringify({ action: 'clear-router-state', type: item.type, provider: item.provider, keyIndex: item.keyIndex, model: item.model }),
      })
      setRouterState(result.state || [])
      toast({ title: 'تم مسح حالة الراوتر', description: `${item.provider}${item.model ? ` / ${item.model}` : ''}` })
    } catch (e: any) {
      toast({ title: 'تعذر مسح الحالة', description: e.message, variant: 'destructive' })
    } finally {
      setRouterStateClearing(null)
    }
  }

  const clearRouterProvider = async (provider: string) => {
    const clearId = `clear-provider:${provider}`
    setRouterStateClearing(clearId)
    try {
      const result = await api<{ ok: boolean; state: TextAiRouterStateItem[] }>('/api/admin/system', {
        method: 'POST',
        body: JSON.stringify({ action: 'clear-router-state', type: 'clear-provider', provider, clearProvider: true }),
      })
      setRouterState(result.state || [])
      toast({ title: 'تم مسح تبريدات المزوّد', description: provider })
    } catch (e: any) {
      toast({ title: 'تعذر مسح تبريدات المزوّد', description: e.message, variant: 'destructive' })
    } finally {
      setRouterStateClearing(null)
    }
  }

  const checkSelectedTextModelNow = async () => {
    const model = healthSelectedModel.trim()
    if (!model) {
      toast({ title: 'اختر نموذجاً أولاً', variant: 'destructive' })
      return
    }
    setTextModelHealthLoading(true)
    try {
      const result = await api<{ checked: number; results: Array<HealthCheckResultRow> }>('/api/admin/system', {
        method: 'POST',
        body: JSON.stringify({ action: 'text-ai-check-selected', provider: catalogProviderForModels, model }),
      })
      const checked = result.results?.[0]
      if (!checked) throw new Error('لم يُنفّذ الفحص؛ تأكد من وجود مفتاح صالح للمزود المختار')
      toast({ title: checked.skipped ? 'لم يُنفّذ الفحص' : checked.chatChallengePassed === true ? 'استجاب واجتاز تحدي CHAT' : checked.chatChallengePassed === false ? 'استجاب ولم يجتز تحدي CHAT' : checked.ok ? 'استجاب مفتاح النموذج' : 'فشل فحص النموذج', description: `${catalogProviderForModels}/${model}${checked?.error ? ` — ${checked.error}` : ''}`, variant: checked.skipped || checked.ok ? 'default' : 'destructive' })
      setLastHealthCheck({ label: `فحص النموذج المحدد — ${catalogProviderForModels}/${model}`, at: new Date().toISOString(), results: result.results || [] })
      loadTextModelHealth()
    } catch (e: any) {
      toast({ title: 'تعذر فحص النموذج', description: e.message, variant: 'destructive' })
      setTextModelHealthLoading(false)
    }
  }

  const checkProviderModelsNow = async () => {
    setTextModelHealthLoading(true)
    try {
      const result = await api<{ checked: number; total: number; complete: boolean; results: Array<HealthCheckResultRow> }>('/api/admin/system', {
        method: 'POST',
        body: JSON.stringify({ action: 'text-ai-check-provider', provider: catalogProviderForModels }),
      })
      toast({ title: result.complete ? 'اكتمل فحص نماذج المزود' : result.results.some(row => row.skipped === 'DEADLINE') ? 'فحص جزئي — انتهت المهلة' : result.results.some(row => row.skipped) ? 'تُخطيت نماذج غير مؤهلة للفحص' : 'فحص جزئي — انتهت المهلة', description: `فُحص ${result.checked} من ${result.total} نموذج لدى ${catalogProviderForModels}.` })
      setLastHealthCheck({ label: `فحص كل نماذج المزود — ${catalogProviderForModels}`, at: new Date().toISOString(), results: result.results || [] })
      loadTextModelHealth()
    } catch (e: any) {
      toast({ title: 'تعذر فحص نماذج المزود', description: e.message, variant: 'destructive' })
      setTextModelHealthLoading(false)
    }
  }

  const checkAllTextModelsNow = async () => {
    setTextModelHealthLoading(true)
    try {
      const result = await api<{ ok: boolean; checked: number; results: Array<HealthCheckResultRow> }>('/api/admin/system', { method: 'POST', body: JSON.stringify({ action: 'text-ai-check-all' }) })
      toast({ title: 'انتهى فحص صحة المزودين', description: `فُحص ${result.checked || 0} نموذج؛ النماذج المدفوعة أو غير المتاحة لا تُستدعى.` })
      setLastHealthCheck({ label: 'فحص الكل', at: new Date().toISOString(), results: result.results || [] })
      loadTextModelHealth()
    } catch (e: any) {
      toast({ title: 'تعذر فحص المزودين', description: e.message, variant: 'destructive' })
      setTextModelHealthLoading(false)
    }
  }

  const toggleAiModel = async (provider: string, model: string) => {
    setTextModelHealthLoading(true)
    try {
      const result = await api<{ ok: boolean; disabled: boolean }>('/api/admin/system', { method: 'POST', body: JSON.stringify({ action: 'toggle-ai-model-dead', provider, modelName: model }) })
      toast({ title: result.disabled ? 'تم تعطيل النموذج' : 'تم تفعيل النموذج', description: `${provider}/${model}` })
      loadTextModelHealth()
    } catch (e: any) {
      toast({ title: 'تعذر تغيير حالة النموذج', description: e.message, variant: 'destructive' })
      setTextModelHealthLoading(false)
    }
  }

  const addAcademicAllowlistModel = async (provider: string, model: string) => {
    setTextModelHealthLoading(true)
    try {
      const allowlistItem = `${provider}:${model}`
      const result = await api<{ ok: boolean; allowlist: string }>('/api/admin/system', { method: 'POST', body: JSON.stringify({ action: 'add-academic-allowlist', allowlistItem }) })
      set('AI_ACADEMIC_ALLOWLIST', result.allowlist || allowlistItem)
      toast({ title: 'تمت الإضافة للمهام الحساسة', description: allowlistItem })
    } catch (e: any) {
      toast({ title: 'تعذر الإضافة للمهام الحساسة', description: e.message, variant: 'destructive' })
    } finally {
      setTextModelHealthLoading(false)
    }
  }

  const encryptLegacySecrets = async () => {
    setSaving(true)
    try {
      const result = await api<{ ok: boolean; encryptedCount: number }>('/api/admin/system', { method: 'POST', body: JSON.stringify({ action: 'encrypt-legacy-secrets' }) })
      toast({ title: 'تم تشفير المفاتيح القديمة', description: `تم تشفير ${result.encryptedCount || 0} قيمة.` })
      await load()
    } catch (e: any) {
      toast({ title: 'تعذر تشفير المفاتيح', description: e.message, variant: 'destructive' })
    } finally {
      setSaving(false)
    }
  }

  useEffect(() => {
    setTextModelHealth(null)
    setLastHealthCheck(null)
  }, [catalogProviderForModels])

  useEffect(() => {
    if (!data || !catalogProviderForModels || textModelCatalog[catalogProviderForModels]) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      api<{ ok: boolean; provider: string; models: string[]; message: string; discoveredCount: number; staticCount: number }>('/api/admin/system', {
        method: 'POST',
        body: JSON.stringify({ action: 'text-ai-models', provider: catalogProviderForModels }),
      })
        .then((r) => {
          if (cancelled || !r?.provider) return
          setTextModelCatalog((prev) => ({
            ...prev,
            [r.provider]: { models: r.models || [], message: r.message || '', discoveredCount: r.discoveredCount || 0, staticCount: r.staticCount || 0 },
          }))
        })
        .catch(() => null)
    }, 1200)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [data, catalogProviderForModels, textModelCatalog])

  const set = (k: string, v: string) => setForm((prev) => ({ ...prev, [k]: v }))

  const save = async () => {
    setSaving(true)
    try {
      const d = await api<{ ok: boolean; values: Record<string, string>; gemini?: SystemData['gemini']; textAi?: SystemData['textAi']; agent?: SystemData['agent'] }>('/api/admin/system', {
        method: 'PATCH',
        body: JSON.stringify(form),
      })
      toast({ title: 'تم الحفظ', description: 'تم تطبيق الإعدادات. الحقول السرية لا تتغير إلا إذا كتبت قيمة جديدة فيها.', variant: 'default' as any })
      setData((prev) => (prev ? { ...prev, values: d.values, gemini: d.gemini || prev.gemini, textAi: d.textAi || prev.textAi, agent: d.agent || prev.agent } : prev))
      setForm(d.values)
      load()
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setSaving(false)
    }
  }

  // Custom gateways use their own admin actions. They never modify any of
  // the legacy fields in form, even if some system settings remain unsaved.
  const saveCustomProvider = async () => {
    setCustomBusy(true)
    try {
      const result = await api<{ ok: boolean; id: string; customProviders: CustomProviderSummary[] }>('/api/admin/system', {
        method: 'POST',
        body: JSON.stringify({ action: 'save-custom-ai-provider', ...customDraft }),
      })
      setData((prev) => prev ? { ...prev, customProviders: result.customProviders } : prev)
      setCustomDraft({ id: '', name: '', baseUrl: '', apiKey: '', enabled: true, allowPaid: false })
      toast({ title: 'تم حفظ المزوّد الجديد', description: 'تم تشفير مفتاحه. يمكن اختياره من القائمة والترتيب اليدوي.' })
      if (customDraft.enabled) {
        try {
          const catalog = await api<{ provider: string; models: string[]; message: string; discoveredCount: number; staticCount: number }>('/api/admin/system', {
            method: 'POST', body: JSON.stringify({ action: 'refresh-custom-ai-models', id: result.id }),
          })
          setTextModelCatalog((prev) => ({ ...prev, [catalog.provider]: catalog }))
          toast({ title: 'تحديث نماذج المزوّد', description: catalog.message })
        } catch {
          toast({ title: customDraft.allowPaid ? 'المزوّد محفوظ، لكن تعذر اكتشاف نماذج المزوّد' : 'المزوّد محفوظ، لكن تعذر اكتشاف نماذج مجانية مؤكدة', description: 'تأكد من دعم /models، ثم جرّب تحديث النماذج.', variant: 'destructive' })
        }
      }
    } catch (e: any) {
      toast({ title: 'تعذّر إضافة المزوّد', description: e.message, variant: 'destructive' })
    } finally {
      setCustomBusy(false)
    }
  }

  const deleteCustomProvider = async (id: string) => {
    setCustomBusy(true)
    try {
      const result = await api<{
        ok: boolean
        deletedProvider: string
        clearedSettings: Record<string, string>
        customProviders: CustomProviderSummary[]
      }>('/api/admin/system', {
        method: 'POST',
        body: JSON.stringify({ action: 'delete-custom-ai-provider', id }),
      })
      setData((prev) => prev ? {
        ...prev,
        customProviders: result.customProviders,
        values: { ...prev.values, ...result.clearedSettings },
      } : prev)
      setForm((prev) => ({ ...prev, ...result.clearedSettings }))
      setTextModelCatalog((prev) => {
        const next = { ...prev }
        delete next[id]
        return next
      })
      if (customDraft.id === id) setCustomDraft({ id: '', name: '', baseUrl: '', apiKey: '', enabled: true, allowPaid: false })
      setCustomDeleteTarget(null)
      toast({ title: 'تم حذف المزوّد', description: 'حُذف تعريفه ومفتاحه، وأزيل من إعدادات الترتيب والاختيار دون تغيير المزوّدين الأساسيين.' })
    } catch (e: any) {
      toast({ title: 'تعذر حذف المزوّد', description: e.message, variant: 'destructive' })
    } finally {
      setCustomBusy(false)
    }
  }

  const toggleCustomProvider = async (id: string, enabled: boolean) => {
    setCustomBusy(true)
    try {
      const r = await api<{ customProviders: CustomProviderSummary[] }>('/api/admin/system', {
        method: 'POST', body: JSON.stringify({ action: 'toggle-custom-ai-provider', id, enabled }),
      })
      setData((prev) => prev ? { ...prev, customProviders: r.customProviders } : prev)
      toast({ title: enabled ? 'تم تفعيل المزوّد' : 'تم إيقاف المزوّد' })
    } catch (e: any) {
      toast({ title: 'تعذّر تغيير حالة المزوّد', description: e.message, variant: 'destructive' })
    } finally {
      setCustomBusy(false)
    }
  }

  const refreshCustomModels = async (id: string) => {
    setCustomBusy(true)
    try {
      const catalog = await api<{ provider: string; models: string[]; message: string; discoveredCount: number; staticCount: number }>('/api/admin/system', {
        method: 'POST', body: JSON.stringify({ action: 'refresh-custom-ai-models', id }),
      })
      setTextModelCatalog((prev) => ({ ...prev, [catalog.provider]: catalog }))
      toast({ title: 'نتيجة تحديث النماذج', description: catalog.message })
    } catch (e: any) {
      toast({ title: 'تعذّر تحديث النماذج', description: e.message, variant: 'destructive' })
    } finally {
      setCustomBusy(false)
    }
  }

  const selectCustomModel = async (id: string, model: string) => {
    setCustomBusy(true)
    try {
      const r = await api<{ customProviders: CustomProviderSummary[] }>('/api/admin/system', {
        method: 'POST', body: JSON.stringify({ action: 'select-custom-ai-model', id, model }),
      })
      setData((prev) => prev ? { ...prev, customProviders: r.customProviders } : prev)
      const paid = (r.customProviders || []).some((entry) => entry.id === id && entry.allowPaid === true)
      toast({ title: paid ? 'تم اعتماد النموذج — مدفوع من اشتراكك في المزوّد' : 'تم اعتماد النموذج المجاني', description: model })
    } catch (e: any) {
      toast({ title: 'تعذّر اختيار النموذج', description: e.message, variant: 'destructive' })
    } finally {
      setCustomBusy(false)
    }
  }

  const uploadBinanceQr = async (file?: File | null) => {
    if (!file) return
    setPaymentQrUploading(true)
    try {
      const body = new FormData()
      body.set('asset', 'BINANCE_PAY_QR')
      body.set('file', file)
      const result = await api<{ ok: boolean; url: string }>('/api/admin/system/payment-assets', {
        method: 'POST',
        body,
      })
      setForm((prev) => ({
        ...prev,
        USDT_BINANCE_PAY_QR_IMAGE_URL: result.url,
        USDT_NETWORK: 'BINANCE_PAY',
      }))
      toast({ title: 'تم رفع QR', description: 'تم حفظ صورة Binance Pay QR في إعدادات الدفع.' })
    } catch (e: any) {
      toast({ title: 'فشل رفع QR', description: e.message, variant: 'destructive' })
    } finally {
      setPaymentQrUploading(false)
    }
  }

  const checkWhatsAppTemplate = async () => {
    setTesting(true)
    try {
      const d = await api<{ checked: boolean; ok: boolean; message: string }>('/api/admin/system', {
        method: 'POST',
        body: JSON.stringify({
          action: 'check-comprehensive-whatsapp-template',
          templateName: form.COMPREHENSIVE_EXAM_WHATSAPP_TEMPLATE,
          languageCode: form.COMPREHENSIVE_EXAM_WHATSAPP_LANGUAGE || 'ar',
          wabaId: form.COMPREHENSIVE_EXAM_WHATSAPP_WABA_ID,
        }),
      })
      toast({
        title: d.checked ? (d.ok ? 'القالب معتمد ومتطابق' : 'القالب غير متطابق') : 'تعذّر التحقق من Meta',
        description: d.message,
        variant: d.ok ? 'default' : 'destructive',
      } as any)
    } catch (e: any) {
      toast({ title: 'تعذّر فحص قالب واتساب', description: e.message, variant: 'destructive' })
    } finally {
      setTesting(false)
    }
  }

  const testEmail = async () => {
    setTesting(true)
    try {
      const d = await api<{ ok: boolean; message: string }>('/api/admin/system', {
        method: 'POST',
        body: JSON.stringify({ action: 'test-email' }),
      })
      toast({ title: d.ok ? 'تم الإرسال' : 'تنبيه', description: d.message, variant: d.ok ? 'default' : 'destructive' } as any)
      load()
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setTesting(false)
    }
  }

  const testLocalAgent = async () => {
    setTesting(true)
    try {
      const d = await api<{ ok: boolean; title?: string; message: string; agent?: SystemData['agent'] }>('/api/admin/system', {
        method: 'POST',
        body: JSON.stringify({ action: 'test-local-agent' }),
      })
      if (d.agent) setData((prev) => (prev ? { ...prev, agent: d.agent } : prev))
      toast({ title: d.title || (d.ok ? 'الوكيل يعمل' : 'فشل الوكيل'), description: d.message, variant: d.ok ? 'default' : 'destructive' } as any)
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setTesting(false)
    }
  }

  const testGeminiText = async () => {
    setTesting(true)
    try {
      const d = await api<{ ok: boolean; title?: string; message: string; gemini?: SystemData['gemini'] }>('/api/admin/system', {
        method: 'POST',
        body: JSON.stringify({ action: 'test-gemini-text' }),
      })
      if (d.gemini) setData((prev) => (prev ? { ...prev, gemini: d.gemini } : prev))
      toast({ title: d.title || (d.ok ? 'Gemini يعمل' : 'فشل Gemini'), description: d.message, variant: d.ok ? 'default' : 'destructive' } as any)
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setTesting(false)
    }
  }

  const testTextAi = async () => {
    setTesting(true)
    try {
      const d = await api<{ ok: boolean; title?: string; message: string; textAi?: SystemData['textAi'] }>('/api/admin/system', {
        method: 'POST',
        body: JSON.stringify({ action: 'test-text-ai' }),
      })
      if (d.textAi) setData((prev) => (prev ? { ...prev, textAi: d.textAi } : prev))
      toast({ title: d.title || (d.ok ? 'مزود النصوص يعمل' : 'فشل مزود النصوص'), description: d.message, variant: d.ok ? 'default' : 'destructive' } as any)
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setTesting(false)
    }
  }

  const testGeminiLive = async (purpose: 'SUPERVISOR' | 'DISCUSSION' = 'SUPERVISOR') => {
    setTesting(true)
    try {
      const d = await api<{ ok: boolean; title?: string; message: string }>('/api/admin/system', {
        method: 'POST',
        body: JSON.stringify({
          action: 'test-gemini-live',
          purpose,
          model: purpose === 'DISCUSSION' ? form.GEMINI_DISCUSSION_LIVE_MODEL : form.GEMINI_SUPERVISOR_LIVE_MODEL,
          voice: form.GEMINI_TTS_VOICE,
        }),
      })
      toast({ title: d.title || (d.ok ? 'Gemini Live يعمل' : 'فشل Gemini Live'), description: d.message, variant: d.ok ? 'default' : 'destructive' } as any)
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setTesting(false)
    }
  }

  const runBackup = async () => {
    setBackupBusy(true)
    try {
      const result = await api<BackupRunResult>('/api/admin/backups', { method: 'POST' })
      setLastBackup(result)
      setRestoreKey(result.storage.key || '')
      const status = await api<BackupStatus>('/api/admin/backups').catch(() => null)
      if (status) setBackupStatus(status)
      toast({
        title: result.ok ? 'تم إنشاء النسخة الاحتياطية' : 'اكتملت النسخة مع تنبيهات',
        description: `${result.storage.provider} · ${(result.storage.size / 1024 / 1024).toFixed(2)} MB · ${result.tables} جدول`,
        variant: result.ok ? 'default' : 'destructive',
      } as any)
    } catch (e: any) {
      toast({ title: 'فشل النسخ الاحتياطي', description: e.message, variant: 'destructive' })
    } finally {
      setBackupBusy(false)
    }
  }

  const inspectBackup = async () => {
    if (!restoreKey.trim()) {
      toast({ title: 'أدخل مفتاح النسخة', description: 'انسخ storage.key من آخر نسخة أو من سجل التخزين.', variant: 'destructive' })
      return
    }
    setRestoreBusy(true)
    try {
      const result = await api<BackupInspectResult>('/api/admin/backups/restore', {
        method: 'POST',
        body: JSON.stringify({ action: 'inspect', key: restoreKey.trim(), provider: 's3' }),
      })
      setRestorePreview(result)
      toast({ title: 'تم فحص النسخة بنجاح', description: `${result.tables?.length || 0} جدول داخل النسخة المشفرة.` })
    } catch (e: any) {
      toast({ title: 'فشل فحص النسخة', description: e.message, variant: 'destructive' })
    } finally {
      setRestoreBusy(false)
    }
  }

  const restoreBackup = async () => {
    if (restoreConfirm.trim() !== 'RESTORE') {
      toast({ title: 'تأكيد مطلوب', description: 'اكتب RESTORE حرفياً قبل الاستيراد.', variant: 'destructive' })
      return
    }
    setRestoreBusy(true)
    try {
      const result = await api<BackupInspectResult>('/api/admin/backups/restore', {
        method: 'POST',
        body: JSON.stringify({ action: 'restore', key: restoreKey.trim(), provider: 's3', confirm: restoreConfirm.trim() }),
      })
      setRestorePreview(result)
      toast({ title: result.ok ? 'تم الاستيراد' : 'اكتمل الاستيراد مع أخطاء', description: `${result.results?.length || 0} جدول تمت معالجته.`, variant: result.ok ? 'default' : 'destructive' } as any)
    } catch (e: any) {
      toast({ title: 'فشل استيراد النسخة', description: e.message, variant: 'destructive' })
    } finally {
      setRestoreBusy(false)
    }
  }

  const emptyPrivateFilesReport = (mode: 'dry-run' | 'execute'): PrivateFilesReport => ({
    ok: true,
    mode,
    executed: mode === 'execute',
    batchSize: 50,
    processed: 0,
    cursor: null,
    nextCursor: null,
    done: false,
    byType: PRIVATE_FILE_TYPE_ORDER.reduce((acc, source) => {
      acc[source] = { label: source, records: 0, toMigrate: 0, alreadyPrivate: 0, missing: 0, storageKeyUpdates: 0, missingIds: [] }
      return acc
    }, {} as Record<PrivateFilesSource, PrivateFilesTypeReport>),
    notes: [],
  })

  const mergePrivateFilesReports = (a: PrivateFilesReport, b: PrivateFilesReport): PrivateFilesReport => {
    const merged = emptyPrivateFilesReport(b.mode)
    merged.executed = a.executed || b.executed
    merged.processed = a.processed + b.processed
    merged.batchSize = b.batchSize || a.batchSize
    merged.cursor = b.cursor
    merged.nextCursor = b.nextCursor
    merged.done = b.done
    merged.notes = [...new Set([...(a.notes || []), ...(b.notes || [])])]
    for (const source of PRIVATE_FILE_TYPE_ORDER) {
      const left = a.byType[source]
      const right = b.byType[source]
      merged.byType[source] = {
        label: right?.label || left?.label || source,
        records: (left?.records || 0) + (right?.records || 0),
        toMigrate: (left?.toMigrate || 0) + (right?.toMigrate || 0),
        alreadyPrivate: (left?.alreadyPrivate || 0) + (right?.alreadyPrivate || 0),
        missing: (left?.missing || 0) + (right?.missing || 0),
        storageKeyUpdates: (left?.storageKeyUpdates || 0) + (right?.storageKeyUpdates || 0),
        missingIds: [...new Set([...(left?.missingIds || []), ...(right?.missingIds || [])])],
      }
    }
    return merged
  }

  const runPrivateFilesMaintenance = async (mode: 'dry-run' | 'execute') => {
    if (mode === 'execute' && privateFilesConfirm.trim() !== 'نعم انقل') {
      toast({ title: 'تأكيد مطلوب', description: 'اكتب «نعم انقل» قبل تنفيذ النقل.', variant: 'destructive' })
      return
    }
    setPrivateFilesBusy(true)
    setPrivateFilesProgress({ batches: 0, records: 0 })
    if (mode === 'dry-run') setPrivateFilesScanned(false)
    try {
      let cursor: string | null = null
      let aggregate = emptyPrivateFilesReport(mode)
      let batches = 0
      do {
        const batch = await api<PrivateFilesReport>('/api/admin/maintenance/private-files', {
          method: 'POST',
          body: JSON.stringify({ mode, confirm: mode === 'execute' ? privateFilesConfirm.trim() : undefined, cursor }),
        })
        batches += 1
        aggregate = mergePrivateFilesReports(aggregate, batch)
        setPrivateFilesReport(aggregate)
        setPrivateFilesProgress({ batches, records: aggregate.processed })
        cursor = batch.nextCursor
      } while (cursor)
      if (mode === 'dry-run') setPrivateFilesScanned(true)
      toast({ title: mode === 'dry-run' ? 'اكتمل الفحص بدون تغيير' : 'اكتمل تنفيذ النقل', description: `${aggregate.processed} سجل عبر ${batches} دفعات.` })
    } catch (e: any) {
      toast({ title: 'تعذر تشغيل نقل الملفات', description: e.message, variant: 'destructive' })
    } finally {
      setPrivateFilesBusy(false)
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 className="h-8 w-8 animate-spin text-[#c9a227]" />
      </div>
    )
  }
  if (!data) return null

  const routerStateTypeLabels: Record<TextAiRouterStateItem['type'], string> = {
    KEY_COOLDOWN: 'تبريد مفتاح',
    MODEL_COOLDOWN: 'تبريد نموذج',
    PROVIDER_COOLDOWN: 'تبريد مزوّد',
    NO_BALANCE: 'بلا رصيد',
    MODEL_DEAD: 'نموذج معطّل',
  }
  const routerStateByProvider = routerState.reduce((acc, item) => {
    acc[item.provider] = acc[item.provider] || []
    acc[item.provider].push(item)
    return acc
  }, {} as Record<string, TextAiRouterStateItem[]>)
  const routerStateClearId = (item: TextAiRouterStateItem) => `${item.source}:${item.type}:${item.provider}:${item.keyIndex ?? ''}:${item.model || ''}`
  const routerStateUntil = (value: string) => {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
  }
  const textProviderHelp = form.AI_ROUTER_POLICY_SOURCE === 'admin'
    ? form.AI_ROUTER_POLICY === 'primary_first'
      ? 'المزوّد المختار يُجرَّب أولاً، بعده قائمة المهام الحساسة، ثم الباقي (إذا القائمة غير صارمة).'
      : 'الترتيب حسب سياسة التوجيه المختارة.'
    : 'في المهام الأكاديمية تتقدّم قائمة المهام الحساسة على المزوّد المختار.'
  const routerPolicyHelp = form.AI_POLICY_RANK_BY === 'family'
    ? 'الجودة والتكلفة ترتّب حسب عائلة النموذج.'
    : 'الجودة والتكلفة ترتّب حسب المزوّد حالياً.'
  const academicAllowlistHelp = form.AI_ACADEMIC_ALLOWLIST_STRICT === 'true' || form.AI_ACADEMIC_ALLOWLIST_STRICT === '1'
    ? 'صارمة: لا تُجرَّب أي نماذج خارجها.'
    : 'قائمة أولوية: تُجرّب أولاً بالترتيب، وقد يجرّب النظام نماذج أخرى بعدها.'

  const statusBadge = (s: string) => {
    if (s === 'SENT') return { cls: 'bg-emerald-100 text-emerald-700', icon: <CheckCircle2 className="h-3 w-3" />, label: 'أُرسل' }
    if (s === 'FAILED') return { cls: 'bg-red-100 text-red-600', icon: <XCircle className="h-3 w-3" />, label: 'فشل' }
    return { cls: 'bg-amber-100 text-amber-700', icon: <Clock3 className="h-3 w-3" />, label: 'تخطى (لا بريد)' }
  }

  const F = (k: string, label: string, placeholder = '', type = 'text', hint = '') => (
    <div key={k} className="min-w-0 space-y-1">
      <Label className="block max-w-full break-words text-[11px] font-black text-[#0f2b46]">{label}</Label>
      <Input
        type={type}
        value={form[k] ?? ''}
        onChange={(e) => set(k, e.target.value)}
        placeholder={placeholder}
        dir={type === 'password' || k.includes('KEY') || k.includes('SECRET') || k.includes('PASS') || k === 'AI_PROVIDER_TIERS' || k === 'AI_FAMILY_QUALITY_ORDER' || k === 'AI_FAMILY_COST_ORDER' || k === 'COMPREHENSIVE_EXAM_WHATSAPP_LANGUAGE' || k === 'COMPREHENSIVE_EXAM_WHATSAPP_WABA_ID' ? 'ltr' : undefined}
        className="h-9 min-w-0 w-full max-w-full bg-white text-sm"
      />
      {hint && <p className="text-[10px] leading-relaxed text-slate-400">{hint}</p>}
    </div>
  )

  const SelectF = (k: string, label: string, options: { value: string; label: string }[], hint = '') => {
    const current = form[k] || options[0]?.value || ''
    const normalizedOptions = current && !options.some((o) => o.value === current)
      ? [{ value: current, label: `${current} — محفوظ سابقاً` }, ...options]
      : options
    return (
      <div key={k} className="min-w-0 space-y-1">
        <Label className="block max-w-full break-words text-[11px] font-black text-[#0f2b46]">{label}</Label>
        <Select value={current} onValueChange={(v) => set(k, v)}>
          <SelectTrigger className="min-h-11 h-auto min-w-0 w-full max-w-full overflow-hidden whitespace-normal bg-white py-2 text-sm" dir="rtl">
            <span className="min-w-0 flex-1 break-words text-right leading-5">{normalizedOptions.find((opt) => opt.value === current)?.label || 'اختر'}</span>
          </SelectTrigger>
          <SelectContent className="max-w-[calc(100vw-1rem)]" dir="rtl">
            {normalizedOptions.map((opt) => (
              <SelectItem key={opt.value} value={opt.value} className="min-w-0 whitespace-normal break-words">{opt.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {hint && <p className="text-[10px] leading-relaxed text-slate-400">{hint}</p>}
      </div>
    )
  }

  const modelOptions = (provider: string, fallback: { value: string; label: string }[]) => {
    const catalog = textModelCatalog[provider]
    const dynamic = (catalog?.models || []).map((model) => ({
      value: model,
      label: `${model}${catalog?.discoveredCount ? ' — مكتشف تلقائياً' : ''}`,
    }))
    const seen = new Set<string>()
    return [...dynamic, ...fallback].filter((opt) => {
      if (!opt.value || seen.has(opt.value)) return false
      seen.add(opt.value)
      return true
    })
  }

  const modelHint = (provider: string, fallback = '') => {
    const catalog = textModelCatalog[provider]
    return catalog?.message ? `${catalog.message}${fallback ? ` — ${fallback}` : ''}` : fallback
  }

  const geminiDiag = data.gemini
  const geminiSourceLabel = geminiDiag?.source === 'db'
    ? 'مفتاح لوحة الإدارة'
    : geminiDiag?.source === 'env'
      ? 'مفتاح Vercel الافتراضي'
      : 'لا يوجد مفتاح فعّال'
  const textAiDiag = data.textAi
  const currentTextProvider = form.AI_TEXT_PROVIDER || textAiDiag?.selectedProvider || 'GEMINI'
  const customChoices = (data.customProviders || []).map((entry) => ({ value: entry.id, label: `${entry.name} — مزوّد مضاف من الإدارة` }))
  const allTextProviderChoices = [...TEXT_PROVIDER_CHOICES, ...customChoices]
  // «ترتيب المزودات الاحتياطية» (2026-10-30): القائمة المعروضة = ترتيب الأدمن
  // المحفوظ أولاً ثم بقية المزودين بالترتيب الافتراضي المكتوب، حتى يرى كل
  // المزودين دائماً ويحرّك من يشاء. الحفظ يتم عبر حقل AI_PROVIDER_FALLBACK_ORDER.
  const FALLBACK_ORDER_DEFAULT = ['GEMINI', 'UNOROUTER', 'OPENROUTER', 'TOPTOOLS', 'OPENAI', 'ANTHROPIC', 'ZAI', 'GROQ', 'RELAYROUTER', 'DEEPINFRA', 'TOGETHER', 'OPENAI_COMPAT', 'ALBORIHI', 'MISTRAL', 'CLOUDFLARE', 'APINEX', 'OXION', ...(data.customProviders || []).map((entry) => entry.id)]
  const savedFallbackOrder = String(form.AI_PROVIDER_FALLBACK_ORDER || '').split(',').map((x) => x.trim().toUpperCase()).filter((x) => FALLBACK_ORDER_DEFAULT.includes(x))
  const displayFallbackOrder = [...savedFallbackOrder, ...FALLBACK_ORDER_DEFAULT.filter((p) => !savedFallbackOrder.includes(p))]
  const moveInFallbackOrder = (idx: number, dir: -1 | 1) => {
    const next = [...displayFallbackOrder]
    const j = idx + dir
    if (j < 0 || j >= next.length) return
    const tmp = next[idx]
    next[idx] = next[j]
    next[j] = tmp
    set('AI_PROVIDER_FALLBACK_ORDER', next.join(','))
  }
  const fallbackProviderLabel = (p: string) => allTextProviderChoices.find((c) => c.value === p)?.label.split('—')[0].trim() || p
  // مفتاح إطفاء الترتيب اليدوي: غير المضبوط = مفعّل (الترتيب المحفوظ يعمل فور
  // حفظه)؛ الإطفاء الصريح يركن الترتيب ويرجع السياسات والعائلات والمدفوع أولاً.
  const fallbackOrderEnabled = form.AI_PROVIDER_FALLBACK_ORDER_ENABLED !== 'false' && form.AI_PROVIDER_FALLBACK_ORDER_ENABLED !== '0'
  const agentDiag = data.agent
  const agentSourceLabel = agentDiag?.source === 'settings'
    ? 'إعدادات لوحة الإدارة'
    : agentDiag?.source === 'env'
      ? 'متغيرات السيرفر/Vercel'
      : 'غير مضبوط'
  const currentPaymentMode = (form.PAYMENT_MODE || data.paymentMode || 'SANDBOX') as 'SANDBOX' | 'LIVE'

  return (
    <div className="w-full min-w-0 max-w-full space-y-4">
      <div className="rounded-xl border border-[#0f2b46]/10 bg-white p-3 text-[11px] font-bold leading-relaxed text-slate-600">
        <ShieldCheck className="ml-1 inline h-4 w-4 text-[#a8841a]" />
        إدارة الأسرار: القيم المقنّعة مثل •••••• محفوظة ولا تتغير عند الحفظ. لتغيير أي سر اكتب قيمة جديدة، ولا تُرسل مفاتيح Stripe/Gemini/Resend خارج لوحة الإدارة أو Vercel.
      </div>
      <Tabs defaultValue="mail" dir="rtl">
        <TabsList className="grid h-auto w-full grid-cols-2 gap-1 rounded-xl bg-[#f1f5f9] p-1 sm:grid-cols-6">
          <TabsTrigger value="mail" className="gap-1.5 text-[11px] font-bold sm:text-xs">
            <Mail className="h-3.5 w-3.5" /> الإشعارات البريدية
          </TabsTrigger>
          <TabsTrigger value="pay" className="gap-1.5 text-[11px] font-bold sm:text-xs">
            <CreditCard className="h-3.5 w-3.5" /> بوابات الدفع
          </TabsTrigger>
          <TabsTrigger value="gemini" className="gap-1.5 text-[11px] font-bold sm:text-xs">
            <Bot className="h-3.5 w-3.5" /> Gemini / AI
          </TabsTrigger>
          <TabsTrigger value="launch" className="gap-1.5 text-[11px] font-bold sm:text-xs">
            <ShieldCheck className="h-3.5 w-3.5" /> جاهزية الإطلاق
          </TabsTrigger>
          <TabsTrigger value="agent" className="gap-1.5 text-[11px] font-bold sm:text-xs">
            <Bot className="h-3.5 w-3.5" /> الوكيل المفتوح
          </TabsTrigger>
          <TabsTrigger value="turn" className="gap-1.5 text-[11px] font-bold sm:text-xs">
            <Network className="h-3.5 w-3.5" /> TURN للفيديو
          </TabsTrigger>
        </TabsList>

        {/* ===== الإشعارات البريدية ===== */}
        <TabsContent value="mail" className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#0f2b46]/10 bg-white p-3 text-[11px] font-bold text-slate-600">
            <Info className="h-4 w-4 text-[#a8841a]" />
            اضبط Resend كخيار أساسي للإشعارات، أو SMTP كبديل. سترسل المنصة إشعارات التسجيل، طلبات الالتحاق، الإيصالات، قرارات القبول، الامتحانات، مواعيد المناقشات، والشهادات.
          </div>
          <div className="grid gap-3 rounded-2xl border border-emerald-100 bg-emerald-50/50 p-4 sm:grid-cols-2">
            <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-[11px] font-black text-emerald-800">Resend — الإرسال الموصى به للإنتاج</h4>
              <Badge className={data.resendConfigured ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}>
                {data.resendConfigured ? 'Resend مضبوط' : 'Resend غير مضبوط'}
              </Badge>
            </div>
            {F('RESEND_API_KEY', 'Resend API Key', data.secretsSet.RESEND_API_KEY ? 'محفوظ — اكتب مفتاحاً جديداً للتغيير' : 're_...', 'password', 'يفضّل حفظه في Vercel أو هنا. لن يظهر للمتصفح.')}
            {F('MAIL_FROM', 'عنوان المرسل MAIL_FROM', 'AACT <notifications@your-domain.com>', 'text', 'يجب أن يكون من نطاق موثق داخل Resend.')}
            {F('RESEND_FROM', 'عنوان Resend بديل RESEND_FROM', 'notifications@your-domain.com', 'text', 'اختياري؛ يستخدم إذا لم تضبط MAIL_FROM.')}
          </div>
          <div className="grid gap-3 rounded-2xl border border-[#0f2b46]/10 bg-[#f8fafc] p-4 sm:grid-cols-2">
            {F('SMTP_HOST', 'خادم SMTP', 'smtp.gmail.com', 'text', 'مثال: smtp.gmail.com أو mail.aact.academy')}
            {F('SMTP_PORT', 'المنفذ', '587', 'text', '587 مع TLS أو 465 مع SSL')}
            {F('SMTP_USER', 'اسم المستخدم (البريد)', 'notifications@aact.academy')}
            {F('SMTP_PASS', 'كلمة المرور / كلمة تطبيق', data.secretsSet.SMTP_PASS ? 'محفوظة — اكتب جديدة للتغيير' : 'app-password', 'password')}
            {F('SMTP_FROM', 'البريد المرسل From', 'notifications@aact.academy')}
            {F('SMTP_NAME', 'اسم المرسل المعروض', 'الأكاديمية الأمريكية للاستشارات والتدريب')}
            <div className="flex items-center justify-between rounded-xl border border-[#0f2b46]/10 bg-white px-4 py-3 sm:col-span-2">
              <div>
                <p className="text-xs font-black text-[#0f2b46]">تفعيل الإرسال الفعلي</p>
                <p className="text-[10px] text-slate-500">خاص بـ SMTP فقط. إذا كان SMTP معطلاً يمكن أن يرسل Resend عند ضبط مفتاحه وعنوان المرسل.</p>
              </div>
              <div className="flex items-center gap-2">
                <input type="hidden" value={form.SMTP_ENABLED ?? ''} />
                <Switch
                  checked={form.SMTP_ENABLED === '1'}
                  onCheckedChange={(v) => set('SMTP_ENABLED', v ? '1' : '0')}
                />
                <Badge className={data.smtpEnabled ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500'}>
                  {data.smtpEnabled ? 'يعمل الآن' : 'غير مهيأ'}
                </Badge>
              </div>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={save} disabled={saving} className="bg-[#0f2b46] font-extrabold text-[#f5f0e1] hover:bg-[#12365c]">
              {saving ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Save className="ml-2 h-4 w-4" />} حفظ إعدادات البريد
            </Button>
            <Button onClick={testEmail} disabled={testing} variant="outline" className="border-[#c9a227] font-extrabold text-[#a8841a] hover:bg-[#f7edd0]">
              {testing ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <SendHorizonal className="ml-2 h-4 w-4" />} إرسال رسالة تجريبية لبريدي
            </Button>
          </div>

          {/* سجل البريد */}
          <div className="overflow-hidden rounded-2xl border border-[#0f2b46]/10 bg-white">
            <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
              <h4 className="text-xs font-black text-[#0f2b46]">سجل الإشعارات البريدية (آخر 50)</h4>
            </div>
            <div className="aact-scroll max-h-72 overflow-y-auto">
              {data.emails.length === 0 ? (
                <p className="p-6 text-center text-xs font-bold text-slate-400">لا رسائل بعد — ستظهر هنا فور حدوث الأحداث</p>
              ) : (
                data.emails.map((e) => {
                  const b = statusBadge(e.status)
                  return (
                    <div key={e.id} className="flex items-start justify-between gap-3 border-b border-slate-50 px-4 py-2.5">
                      <div className="min-w-0">
                        <p className="truncate text-[11px] font-black text-[#0f2b46]">{e.subject}</p>
                        <p dir="ltr" className="truncate text-right text-[10px] text-slate-400">{e.to} · {e.event}</p>
                        {e.error && <p className="mt-0.5 truncate text-[9px] text-red-400">{e.error}</p>}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="text-[9px] text-slate-300">{new Date(e.createdAt).toLocaleDateString('ar-EG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
                        <Badge className={`gap-1 text-[9px] ${b.cls}`}>{b.icon} {b.label}</Badge>
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </div>
        </TabsContent>

        {/* ===== بوابات الدفع ===== */}
        <TabsContent value="pay" className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#0f2b46]/10 bg-white p-3 text-[11px] font-bold leading-relaxed text-slate-600">
            <ShieldCheck className="h-4 w-4 text-emerald-600" />
            أدخل مفاتيح مزودي الدفع الفعليين وشغّل وضع LIVE. لوحة التنبيهات أدناه تكشف مفاتيح Stripe التجريبية، PayPal sandbox، غياب Webhook، وحالة كل طريقة دفع قبل ظهورها للطالب.
          </div>
          {data.payment && (
            <div className="space-y-3">
              <div className="grid gap-3 rounded-2xl border border-[#0f2b46]/10 bg-white p-4 sm:grid-cols-4">
                <div className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-100">
                  <p className="text-[10px] font-bold text-slate-500">الوضع الفعلي</p>
                  <p className={data.payment.mode === 'LIVE' ? 'mt-1 font-black text-emerald-700' : 'mt-1 font-black text-amber-700'}>{data.payment.mode}</p>
                </div>
                <div className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-100">
                  <p className="text-[10px] font-bold text-slate-500">Stripe Key</p>
                  <p className={data.payment.stripeKeyKind === 'live' ? 'mt-1 font-black text-emerald-700' : data.payment.stripeKeyKind === 'test' ? 'mt-1 font-black text-red-600' : 'mt-1 font-black text-slate-400'}>{data.payment.stripeKeyKind}</p>
                </div>
                <div className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-100">
                  <p className="text-[10px] font-bold text-slate-500">PayPal Base</p>
                  <p className={data.payment.paypalBaseKind === 'live' ? 'mt-1 font-black text-emerald-700' : data.payment.paypalBaseKind === 'sandbox' ? 'mt-1 font-black text-red-600' : 'mt-1 font-black text-slate-400'}>{data.payment.paypalBaseKind}</p>
                </div>
                <div className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-100">
                  <p className="text-[10px] font-bold text-slate-500">بوابات حقيقية فعالة</p>
                  <p className={data.payment.trueGatewayCount > 0 ? 'mt-1 font-black text-emerald-700' : 'mt-1 font-black text-red-600'}>{data.payment.trueGatewayCount}</p>
                </div>
              </div>
              {(data.payment.errors || []).map((msg) => (
                <div key={msg} className="rounded-xl border border-red-100 bg-red-50 p-3 text-[11px] font-bold leading-relaxed text-red-700">{msg}</div>
              ))}
              {(data.payment.warnings || []).map((msg) => (
                <div key={msg} className="rounded-xl border border-amber-100 bg-amber-50 p-3 text-[11px] font-bold leading-relaxed text-amber-700">{msg}</div>
              ))}
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {(data.payment.methods || []).map((m) => (
                  <div key={m.id} className={`rounded-xl border p-3 text-[11px] font-bold ${m.enabled ? 'border-emerald-100 bg-emerald-50 text-emerald-800' : 'border-slate-100 bg-slate-50 text-slate-500'}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span>{m.label}</span>
                      <Badge className={m.enabled ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-600'}>{m.enabled ? 'مفعلة' : 'مقفلة'}</Badge>
                    </div>
                    {!m.enabled && m.reason && <p className="mt-2 leading-relaxed text-slate-500">{m.reason}</p>}
                  </div>
                ))}
              </div>
            </div>
          )}
          <div className="grid gap-3 rounded-2xl border border-[#0f2b46]/10 bg-[#f8fafc] p-4 sm:grid-cols-2">
            <div className="flex min-w-0 flex-col items-stretch gap-3 rounded-xl border border-[#0f2b46]/10 bg-white px-3 py-3 sm:col-span-2 sm:px-4 xl:flex-row xl:items-center xl:justify-between">
              <div className="min-w-0">
                <p className="text-xs font-black text-[#0f2b46]">وضع الدفع العام</p>
                <p className="text-[10px] leading-relaxed text-slate-500">
                  SANDBOX = محاكاة داخل المنصة (للتجربة) · LIVE = دفع حقيقي عبر المزودين المفعّلين
                </p>
              </div>
              <div role="group" aria-label="وضع الدفع العام" className="grid w-full shrink-0 grid-cols-2 overflow-hidden rounded-lg border border-[#0f2b46]/15 xl:w-auto">
                {['SANDBOX', 'LIVE'].map((m) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={currentPaymentMode === m}
                    onClick={() => set('PAYMENT_MODE', m)}
                    className={`min-h-11 min-w-0 px-2 py-2 text-[11px] font-black transition-colors ${currentPaymentMode === m ? 'bg-[#0f2b46] text-[#e0b83a]' : 'bg-white text-slate-500 hover:bg-slate-50'}`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
            <div className="sm:col-span-2">
              <h4 className="mb-2 flex items-center gap-1.5 text-[11px] font-black text-[#a8841a]">
                <CreditCard className="h-3.5 w-3.5" /> Stripe (بطاقات دولية)
              </h4>
            </div>
            {F('STRIPE_SECRET_KEY', 'Secret Key', data.secretsSet.STRIPE_SECRET_KEY ? 'محفوظ — اكتب مفتاحاً جديداً للتغيير' : 'sk_live_...', 'password', 'من لوحة Stripe → Developers → API keys')}
            {F('STRIPE_WEBHOOK_SECRET', 'Webhook Signing Secret', data.secretsSet.STRIPE_WEBHOOK_SECRET ? 'محفوظ — اكتب جديداً للتغيير' : 'whsec_...', 'password', 'أنشئ Webhook يشير إلى: /api/payments/webhook/stripe (حدث checkout.session.completed)')}
            <div className="sm:col-span-2">
              <h4 className="mb-2 mt-1 flex items-center gap-1.5 text-[11px] font-black text-[#a8841a]">
                <CreditCard className="h-3.5 w-3.5" /> PayPal
              </h4>
            </div>
            {F('PAYPAL_CLIENT_ID', 'Client ID', '', 'text', 'من developer.paypal.com → تطبيقك')}
            {F('PAYPAL_SECRET', 'Client Secret', data.secretsSet.PAYPAL_SECRET ? 'محفوظ — اكتب جديداً للتغيير' : '', 'password')}
            {F('PAYPAL_API_BASE', 'API Base', 'https://api-m.paypal.com', 'text', 'حقيقي: api-m.paypal.com — اختبار فقط: api-m.sandbox.paypal.com')}
            <div className="sm:col-span-2">
              <h4 className="mb-2 mt-1 flex items-center gap-1.5 text-[11px] font-black text-[#a8841a]">
                <CreditCard className="h-3.5 w-3.5" /> USDT — دفع يدوي بتأكيد الإدارة
              </h4>
            </div>
            {F('USDT_WALLET_ADDRESS', 'عنوان محفظة USDT', 'مثال: T... أو 0x...', 'text', 'يظهر للطالب عند اختيار USDT، ولا يتم اعتماد السداد حتى تؤكده الإدارة.')}
            {F('USDT_BINANCE_PAY_USER_ID', 'Binance Pay ID', 'مثال: User-xxxxx', 'text', 'ضع حساب Binance Pay الرسمي هنا بدلاً من حفظه داخل الكود. إذا تركته فارغاً لن يظهر كحساب مضبوط.')}
            <div className="space-y-1 sm:col-span-2">
              <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
                {F('USDT_BINANCE_PAY_QR_IMAGE_URL', 'رابط صورة QR لـ Binance Pay', 'مثال: /binance-pay-qr.svg أو رابط صورة من التخزين', 'text', 'يمكن وضع رابط يدوي أو رفع صورة QR مباشرة من هنا.')}
                <label className="inline-flex h-9 cursor-pointer items-center justify-center rounded-md border border-[#c9a227]/40 bg-white px-3 text-xs font-black text-[#0f2b46] shadow-sm hover:bg-[#fff8e6]">
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    disabled={paymentQrUploading}
                    onChange={(e) => {
                      const file = e.target.files?.[0]
                      uploadBinanceQr(file)
                      e.currentTarget.value = ''
                    }}
                  />
                  {paymentQrUploading ? <Loader2 className="ml-1 h-4 w-4 animate-spin" /> : <Upload className="ml-1 h-4 w-4" />}
                  رفع صورة QR
                </label>
              </div>
              {form.USDT_BINANCE_PAY_QR_IMAGE_URL && (
                <div className="mt-2 flex flex-wrap items-center gap-3 rounded-xl border border-[#c9a227]/20 bg-white p-3">
                  <img src={form.USDT_BINANCE_PAY_QR_IMAGE_URL} alt="Binance Pay QR" className="h-24 w-24 rounded-lg border object-contain" />
                  <div className="min-w-0 flex-1">
                    <p className="text-[11px] font-black text-[#0f2b46]">الصورة الحالية المحفوظة للدفع عبر Binance Pay</p>
                    <p className="mt-1 break-all font-mono text-[10px] text-slate-500" dir="ltr">{form.USDT_BINANCE_PAY_QR_IMAGE_URL}</p>
                  </div>
                </div>
              )}
            </div>
            {SelectF('USDT_NETWORK', 'الشبكة', [
              { value: 'TRC20', label: 'TRC20 — تحقق آلي عبر TronGrid' },
              { value: 'BEP20', label: 'BEP20 — مراجعة إدارية عبر TxID' },
              { value: 'ERC20', label: 'ERC20 — مراجعة إدارية عبر TxID' },
              { value: 'BINANCE_PAY', label: 'Binance Pay — دفع يدوي عبر ID/QR' },
            ], 'التحقق الآلي مفعّل حالياً لشبكة TRC20 فقط. BEP20/ERC20/Binance Pay تحتاج اعتماداً إدارياً بعد المراجعة.')}
            {F('USDT_PAYMENT_INSTRUCTIONS', 'تعليمات إضافية', 'أرسل TxID بعد التحويل ولا تعتمد الدفعة قبل تأكيد الإدارة', 'text', 'اختياري: تعليمات تظهر ضمن رسالة الدفع للطالب.')}
          </div>
          <Button onClick={save} disabled={saving} className="bg-[#0f2b46] font-extrabold text-[#f5f0e1] hover:bg-[#12365c]">
            {saving ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Save className="ml-2 h-4 w-4" />} حفظ إعدادات الدفع
          </Button>
          <div className="rounded-xl bg-[#f7edd0]/60 p-3 text-[10px] font-bold leading-relaxed text-[#5c4d1a]">
            <p className="mb-1 font-black">حالة الوضع الحالي: {data.paymentMode === 'LIVE' ? 'LIVE — دفع حقيقي عبر المزودين المفعّلين' : 'SANDBOX — محاكاة / غير إنتاجي'}</p>
            ملاحظة: في الإنتاج لا تعمل SANDBOX تلقائياً. إذا لم تضبط Stripe live أو PayPal live ستظهر طرق الدفع للطالب كمقفلة مع رسالة توضيحية بدلاً من إنشاء إيصال تجريبي.
          </div>
        </TabsContent>

        {/* ===== Gemini / AI ===== */}
        <TabsContent value="gemini" className="mt-4 space-y-4">
          <div className="grid gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-[11px] font-bold leading-relaxed text-emerald-800 sm:grid-cols-3">
            <div><Bot className="ml-1 inline h-4 w-4" /> نموذج النصوص: الامتحانات، التصحيح، المشرف الذكي، تحليل القبول، والبحث.</div>
            <div><Radio className="ml-1 inline h-4 w-4" /> Gemini Live: محادثة صوتية حية عبر WebSocket، وليس مجرد Text→TTS.</div>
            <div><Info className="ml-1 inline h-4 w-4" /> يمكن الآن اختيار مزود نصوص خارجي للامتحانات والتحليل، مع بقاء Gemini Live منفصلاً للصوت.</div>
          </div>
          <div className="grid gap-3 rounded-2xl border border-[#c9a227]/30 bg-[#fffaf0] p-4 text-xs font-bold text-[#0f2b46] sm:grid-cols-3">
            <div className="rounded-xl bg-white p-3 ring-1 ring-[#c9a227]/20">
              <p className="text-[10px] text-slate-500">المفتاح المستخدم الآن</p>
              <p className="mt-1 font-black text-[#a8841a]">{geminiSourceLabel}</p>
              {geminiDiag?.activeMask && <p className="mt-1 font-mono text-[10px] text-slate-400" dir="ltr">{geminiDiag.activeMask}</p>}
            </div>
            <div className="rounded-xl bg-white p-3 ring-1 ring-[#c9a227]/20">
              <p className="text-[10px] text-slate-500">مفتاح لوحة الإدارة</p>
              <p className={geminiDiag?.adminKeySet ? 'mt-1 font-black text-emerald-700' : 'mt-1 font-black text-slate-400'}>{geminiDiag?.adminKeySet ? 'موجود وله الأولوية' : 'غير موجود'}</p>
            </div>
            <div className="rounded-xl bg-white p-3 ring-1 ring-[#c9a227]/20">
              <p className="text-[10px] text-slate-500">مفتاح Vercel الافتراضي</p>
              <p className={geminiDiag?.envKeySet ? 'mt-1 font-black text-emerald-700' : 'mt-1 font-black text-slate-400'}>{geminiDiag?.envKeySet ? 'موجود كاحتياطي' : 'غير موجود'}</p>
            </div>
          </div>
          <div className="grid gap-2 rounded-2xl border border-[#0f2b46]/10 bg-white p-3 sm:grid-cols-2 lg:grid-cols-3" aria-label="مساحات عمل Gemini / AI">
            {([
              ['core', 'Gemini الأساسي والصوت الحي', `${form.GEMINI_SUPERVISOR_LIVE_MODEL || 'Live المشرف'} · ${form.GEMINI_DISCUSSION_LIVE_MODEL || 'Live المناقشة'}`],
              ['routing', 'سياسات توجيه الذكاء', `${currentTextProvider} · ${form.AI_ROUTER_POLICY || 'balanced'}`],
              ['providers', 'مزوّدو النصوص والمفاتيح', 'حقول المزوّد المختار و AUTO'],
              ['health', 'صحة النماذج وتشخيصها', textModelHealth ? `${textModelHealth.available?.length || 0} نموذج في كتالوج التنفيذ` : 'لم يتم تحميل فحص الصحة بعد'],
              ['cooldowns', 'حالات الراوتر والتبريد', routerStateLoading ? 'تحميل حالات الراوتر' : `${routerState.length} حالة محمّلة`],
              ['tests', 'اختبارات الاتصال', 'أزرار اختبار Text و Live فقط'],
            ] as const).map(([value, title, summary]) => {
              const active = openGeminiSection === value
              return (
                <button
                  key={value}
                  type="button"
                  aria-expanded={active}
                  aria-controls={value === 'health' ? 'gemini-section-health gemini-section-health-models' : `gemini-section-${value}`}
                  onClick={() => toggleGeminiSection(value)}
                  className={`rounded-xl border px-3 py-2 text-right transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c9a227] focus-visible:ring-offset-2 ${active ? 'border-[#c9a227]/60 bg-[#fffaf0] text-[#0f2b46]' : 'border-slate-100 bg-slate-50 text-slate-500 hover:bg-slate-100'}`}
                >
                  <span className="block text-xs font-black">{title}</span>
                  <span className="mt-1 block truncate text-[10px] font-bold opacity-80">{summary}</span>
                </button>
              )
            })}
          </div>
          <div id="gemini-section-core" role="region" aria-label="Gemini الأساسي والصوت الحي" hidden={openGeminiSection !== 'core'}>
          <div className="grid gap-3 rounded-2xl border border-[#0f2b46]/10 bg-[#f8fafc] p-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <h4 className="mb-2 flex items-center gap-1.5 text-[11px] font-black text-[#a8841a]"><Bot className="h-3.5 w-3.5" /> Gemini الأساسي والصوت الحي</h4>
            </div>
            {F('GEMINI_API_KEY', 'مفتاح Gemini API', data.secretsSet.GEMINI_API_KEY ? 'محفوظ — اكتب مفتاحاً جديداً للتغيير' : 'AIza...', 'password', 'يبقى في السيرفر ولا يظهر في المتصفح')}
            {F('GEMINI_TEXT_MODEL', 'نموذج Gemini للنصوص / احتياطي', 'gemini-3.8-flash', 'text', 'يستخدم عند اختيار Gemini أو عند فشل مزود النصوص الخارجي. لا تضع نموذج Live هنا.')}
            {F('GEMINI_TTS_MODEL', 'نموذج TTS', 'gemini-3.8-flash-lite-tts', 'text', 'للردود الصوتية غير Live فقط')}
            {SelectF('GEMINI_TTS_VOICE', 'الصوت المختار GEMINI_TTS_VOICE — Gemini Live / TTS', GEMINI_VOICE_CHOICES.map((v) => ({ value: v, label: v })), 'اختر الصوت من القائمة بدلاً من كتابته يدوياً. الموصى به حالياً: Charon.')}
            {SelectF('GEMINI_SUPERVISOR_LIVE_MODEL', 'Live للمشرف الذكي', GEMINI_SUPERVISOR_LIVE_MODEL_CHOICES, 'الموصى به: gemini-3.8-live للمشرف اليومي منخفض التأخير.')}
            {SelectF('GEMINI_DISCUSSION_LIVE_MODEL', 'Live للمناقشة / الدفاع', GEMINI_DISCUSSION_LIVE_MODEL_CHOICES, 'الموصى به: gemini-3.8-live-extended-thinking للمناقشات والدفاع الأكاديمي.')}
            {SelectF('GEMINI_DISCUSSION_THINKING_LEVEL', 'مستوى التفكير للمناقشة', GEMINI_THINKING_CHOICES, 'يطبق على Live الحديث عند دعم النموذج.')}
            <div className="sm:col-span-2 rounded-xl border border-teal-200 bg-white p-3">
              <h4 className="text-xs font-black text-teal-900">Gemini Live للمقر (مستقل عن المشرف الأكاديمي)</h4>
              <p className="mt-1 text-[11px] leading-5">الإدارة تلقائيًا دون اشتراك، والآخرون باشتراك المقر الساري. لا تفعّله إلا بعد التأكد من مشروع Gemini مدفوع وسياسة الخصوصية؛ لا يستخدم مفاتيح Gemini المجانية أو العامة احتياطياً.</p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {F('CAMPUS_GEMINI_LIVE_PAID_API_KEY', 'مفتاح مشروع Gemini Live المدفوع للمقر', 'محفوظ مشفرًا عند الإعداد', 'password', 'مفتاح مشروع مرتبط فعليًا بحساب فوترة Google نشط. لا يظهر للمستخدمين.')}
                {SelectF('CAMPUS_GEMINI_LIVE_ENABLED', 'تفعيل الصوت الخارجي للمقر', [{ value: 'false', label: 'مغلق (الافتراضي)' }, { value: 'true', label: 'مفعّل — أؤكد أن المشروع مدفوع ومأذون' }], 'عند غياب المفتاح المخصص أو تعذر التحقق تبقى الخدمة مغلقة.')}
                {F('CAMPUS_GEMINI_LIVE_SESSION_MINUTES', 'حد المكالمة للمشترك (دقائق)', '10', 'number', 'من 1 إلى 30 دقيقة للجلسة؛ لا تتجاوز صلاحية الاشتراك.')}
                {F('CAMPUS_GEMINI_LIVE_ADMIN_SESSION_MINUTES', 'حد المكالمة للإدارة (دقائق)', '30', 'number', 'حد الجلسة الواحدة، لا اشتراك إضافي للإدارة.')}
              </div>
            </div>
          </div>
          </div>

          <div id="gemini-section-routing" role="region" aria-label="سياسات توجيه الذكاء" hidden={openGeminiSection !== 'routing'} className="min-w-0 max-w-full">
          <div className="grid min-w-0 grid-cols-1 gap-3 rounded-2xl border border-indigo-100 bg-indigo-50/50 p-3 sm:grid-cols-2 sm:p-4">
            <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-[11px] font-black text-indigo-900">مزود النصوص الخارجي — للامتحانات والتحليل والتصحيح والقراءة النصية</h4>
                <p className="mt-1 text-[10px] font-bold leading-relaxed text-indigo-700">هذا القسم لا يغير الصوت ولا Gemini Live. عند ضبطه ستستخدم وظائف النصوص المزود المختار، ويبقى Gemini احتياطياً عند توفر مفتاحه.</p>
              </div>
              <Badge className={textAiDiag?.externalConfigured ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-600'}>{textAiDiag?.externalConfigured ? `نشط: ${textAiDiag.activeProvider}` : 'Gemini / غير خارجي'}</Badge>
            </div>
            {SelectF('AI_TEXT_PROVIDER', 'مزود النصوص', allTextProviderChoices, textProviderHelp)}
            {SelectF('AI_ROUTER_POLICY', 'سياسة التوجيه', ROUTER_POLICY_CHOICES, routerPolicyHelp)}
            {SelectF('AI_ROUTER_POLICY_SOURCE', 'مصدر سياسة الراوتر', ROUTER_POLICY_SOURCE_CHOICES, 'افتراضي النظام يحافظ على balanced/primary_first المكتوبة في الكود. سياسة لوحة الإدارة تجعل المسارات تستخدم AI_ROUTER_POLICY.')}
            {SelectF('AI_POLICY_RANK_BY', 'ترتيب الجودة والتكلفة حسب', POLICY_RANK_BY_CHOICES, 'provider يحافظ على السلوك الحالي، وfamily يرتب quality_first/cost_saver حسب عائلة النموذج.')}
            {F('AI_PROVIDER_TIERS', 'مستويات المزودين AI_PROVIDER_TIERS', 'ALBORIHI:PAID,GROQ:FREE,GEMINI:FREE', 'text', 'مثال: ALBORIHI:PAID,GROQ:FREE,GEMINI:FREE')}
            <div className="flex items-center justify-between rounded-xl border border-indigo-100 bg-white px-4 py-3">
              <div>
                <p className="text-xs font-black text-indigo-900">المدفوع أولاً بالمهام الأكاديمية</p>
                <p className="text-[10px] leading-relaxed text-indigo-700">عند التفعيل، المهام الأكاديمية والمدقق يجربون مزودي PAID قبل FREE ثم غير المصنّفين، ولا يؤثر على الشات العام.</p>
              </div>
              <Switch checked={form.AI_PAID_FIRST === 'true' || form.AI_PAID_FIRST === '1'} onCheckedChange={(v) => set('AI_PAID_FIRST', v ? 'true' : 'false')} />
            </div>
            {F('AI_FAMILY_QUALITY_ORDER', 'ترتيب عائلات الجودة AI_FAMILY_QUALITY_ORDER', DEFAULT_FAMILY_QUALITY_ORDER, 'text', 'اختياري. اتركه فارغاً لاستخدام الترتيب الافتراضي.')}
            {F('AI_FAMILY_COST_ORDER', 'ترتيب عائلات التوفير AI_FAMILY_COST_ORDER', DEFAULT_FAMILY_COST_ORDER, 'text', 'اختياري. اتركه فارغاً لاستخدام الترتيب الافتراضي.')}
            {F('AI_ROUTER_COOLDOWN_MINUTES', 'مدة التبريد الافتراضية (دقائق)', '15', 'number', 'رقم من 1 إلى 120. إذا تُرك فارغاً أو خارج النطاق يعود إلى 15 دقيقة.')}
            <div className="flex items-center justify-between rounded-xl border border-indigo-100 bg-white px-4 py-3 sm:col-span-2">
              <div>
                <p className="text-xs font-black text-indigo-900">الوضع التلقائي لاختيار المزود والنموذج</p>
                <p className="text-[10px] leading-relaxed text-indigo-700">عند التفعيل يفحص النظام المزودين تدريجياً، ويختار النماذج المؤهلة بالترتيب لكل مهمة. لا يطبّق اختياراتك اليدوية أثناء الوضع التلقائي؛ وترجع كما كانت عند إطفائه. المدفوع يبقى محظوراً إلا بإذنك، والمدقق يمكن أن يستخدم نفس المزوّد بشرط اختلاف نموذج المولّد وعائلته.</p>
              </div>
              <Switch checked={form.AI_AUTO_MODE_ENABLED === '1' || form.AI_AUTO_MODE_ENABLED === 'true'} onCheckedChange={(v) => set('AI_AUTO_MODE_ENABLED', v ? '1' : '0')} />
            </div>
            <AdminAiQuotaIdentity />
            <div className="rounded-xl border border-indigo-100 bg-white px-4 py-3 sm:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-black text-indigo-900">ترتيب المزودات الاحتياطية</p>
                  <p className="mt-1 text-[10px] font-bold leading-relaxed text-indigo-700">عند فشل مزود ينتقل التنفيذ إلى التالي بهذا الترتيب حرفياً — السياسات لا تعيد ترتيبه. المزود بلا مفتاح محفوظ يُتخطى تلقائياً. المزود المختار أعلاه (إن لم يكن AUTO) يبقى أولاً ثم يتبعه هذا الترتيب.</p>
                </div>
                {savedFallbackOrder.length ? (
                  <Button type="button" variant="outline" size="sm" className="h-7 text-[10px] font-extrabold" onClick={() => set('AI_PROVIDER_FALLBACK_ORDER', '')}>إعادة لترتيب النظام الافتراضي</Button>
                ) : (
                  <Badge className="bg-slate-100 text-slate-600">حالياً: ترتيب النظام الافتراضي — حرّك أي مزود لحفظ ترتيبك</Badge>
                )}
              </div>
              <div className="mt-3 flex items-center justify-between rounded-lg border border-indigo-100 bg-indigo-50/50 px-3 py-2">
                <div>
                  <p className="text-[11px] font-black text-indigo-900">تفعيل الترتيب اليدوي</p>
                  <p className="text-[10px] font-bold leading-relaxed text-indigo-700">{fallbackOrderEnabled ? 'مفعّل: ترتيبك أعلاه هو الذي يمشي عليه التنفيذ.' : 'مطفأ: ترتيبك محفوظ كما هو، والتنفيذ يرجع للسياسات وترتيب العائلات والمدفوع أولاً.'}</p>
                </div>
                <Switch checked={fallbackOrderEnabled} onCheckedChange={(v) => set('AI_PROVIDER_FALLBACK_ORDER_ENABLED', v ? 'true' : 'false')} />
              </div>
              <div className={`mt-3 grid gap-1 ${fallbackOrderEnabled ? '' : 'pointer-events-none opacity-50'}`}>
                {displayFallbackOrder.map((p, idx) => (
                  <div key={p} className="flex items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50/60 px-3 py-1.5">
                    <div className="flex items-center gap-2">
                      <span className="w-6 text-center text-[11px] font-black text-indigo-900">{idx + 1}</span>
                      <span className="text-[11px] font-extrabold text-slate-700">{fallbackProviderLabel(p)}</span>
                      <span className="text-[9px] font-bold text-slate-400" dir="ltr">{p}</span>
                      {textAiDiag?.keyCounts && !textAiDiag.keyCounts[p] ? <Badge className="bg-amber-100 text-amber-700">لا مفتاح — يُتخطى</Badge> : null}
                    </div>
                    <div className="flex items-center gap-1">
                      <Button type="button" variant="outline" size="sm" className="h-7 w-7 p-0" disabled={idx === 0} onClick={() => moveInFallbackOrder(idx, -1)} aria-label={`تقديم ${p}`}><ChevronUp className="h-4 w-4" /></Button>
                      <Button type="button" variant="outline" size="sm" className="h-7 w-7 p-0" disabled={idx === displayFallbackOrder.length - 1} onClick={() => moveInFallbackOrder(idx, 1)} aria-label={`تأخير ${p}`}><ChevronDown className="h-4 w-4" /></Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            {F('AI_ACADEMIC_ALLOWLIST', 'قائمة المهام الحساسة AI_ACADEMIC_ALLOWLIST', 'GEMINI:gemini-3.5-flash,GEMINI:gemini-3.8-flash', 'text', academicAllowlistHelp)}
            <div className="flex items-center justify-between rounded-xl border border-indigo-100 bg-white px-4 py-3">
              <div>
                <p className="text-xs font-black text-indigo-900">قائمة صارمة للمهام الحساسة</p>
                <p className="text-[10px] leading-relaxed text-indigo-700">عند التفعيل، المهام الأكاديمية تستخدم نماذج AI_ACADEMIC_ALLOWLIST فقط ولا تجرب نماذج مكتشفة خارجها.</p>
              </div>
              <Switch checked={form.AI_ACADEMIC_ALLOWLIST_STRICT === 'true' || form.AI_ACADEMIC_ALLOWLIST_STRICT === '1'} onCheckedChange={(v) => set('AI_ACADEMIC_ALLOWLIST_STRICT', v ? 'true' : 'false')} />
            </div>
            {F('AI_VERIFIER_PREFERRED', 'نماذج مدقق الأسئلة المفضلة AI_VERIFIER_PREFERRED', 'OPENAI:gpt-5.1,ANTHROPIC:claude-sonnet-4-5-20250929', 'text', 'تُجرّب كمدققين أولاً بنفس صيغة provider:model، مفصولة بفواصل. ممنوع auto.')}
            <div className="flex items-center justify-between rounded-xl border border-indigo-100 bg-white px-4 py-3">
              <div>
                <p className="text-xs font-black text-indigo-900">مدقق صارم</p>
                <p className="text-[10px] leading-relaxed text-indigo-700">عند التفعيل، مدقق الأسئلة يستخدم AI_VERIFIER_PREFERRED فقط، وإذا لم يتوفر مدقق يبقى السؤال بانتظار المراجعة.</p>
              </div>
              <Switch checked={form.AI_VERIFIER_STRICT === 'true' || form.AI_VERIFIER_STRICT === '1'} onCheckedChange={(v) => set('AI_VERIFIER_STRICT', v ? 'true' : 'false')} />
            </div>
            <div className="flex items-center justify-between rounded-xl border border-indigo-100 bg-white px-4 py-3">
              <div>
                <p className="text-xs font-black text-indigo-900">ثبّت على النموذج الناجح</p>
                <p className="text-[10px] leading-relaxed text-indigo-700">عند التفعيل، كل مسار نصي يجرب آخر نموذج ناجح له أولاً ما دام متاحاً وضمن القيود.</p>
              </div>
              <Switch checked={form.AI_STICKY_ON_SUCCESS === 'true' || form.AI_STICKY_ON_SUCCESS === '1'} onCheckedChange={(v) => set('AI_STICKY_ON_SUCCESS', v ? 'true' : 'false')} />
            </div>
            <div className="flex items-center justify-between rounded-xl border border-indigo-100 bg-white px-4 py-3 sm:col-span-2">
              <div>
                <p className="text-xs font-black text-indigo-900">السماح بالبوابات العامة كاحتياط</p>
                <p className="text-[10px] leading-relaxed text-indigo-700">OpenRouter/DeepInfra/Together/UnoRouter/RelayRouter/Top Tools AI/OpenAI-compatible تُستخدم في AUTO فقط عند تفعيل هذا الخيار، أو عند اختيارها كمزود مباشر.</p>
              </div>
              <Switch checked={form.AI_ROUTER_ALLOW_PUBLIC_GATEWAYS === '1'} onCheckedChange={(v) => set('AI_ROUTER_ALLOW_PUBLIC_GATEWAYS', v ? '1' : '0')} />
            </div>
            {data.secretsEncryption && (!data.secretsEncryption.configured || data.secretsEncryption.unencryptedKeys?.length > 0) && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-[10px] font-bold leading-relaxed text-amber-800 sm:col-span-2">
                {!data.secretsEncryption.configured ? 'تنبيه: AACT_SECRETS_KEY غير مضبوط في Vercel؛ لا يمكن حفظ مفاتيح جديدة من لوحة الإدارة.' : `يوجد ${data.secretsEncryption.unencryptedKeys.length} مفتاح قديم غير مشفر.`}
                {data.secretsEncryption.configured && !!data.secretsEncryption.unencryptedKeys?.length && (
                  <Button type="button" size="sm" variant="outline" disabled={saving} onClick={encryptLegacySecrets} className="mr-2 h-7 border-amber-300 text-[10px] font-black text-amber-800">تشفير المفاتيح القديمة</Button>
                )}
              </div>
            )}
          </div>
          </div>

          <div id="gemini-section-health" role="region" aria-label="صحة النماذج وتشخيصها" hidden={openGeminiSection !== 'health'}>
          <div className="grid gap-3 rounded-2xl border border-indigo-100 bg-indigo-50/50 p-4 sm:grid-cols-2">
            <div className="rounded-xl bg-white p-3 text-[10px] font-bold leading-relaxed text-indigo-700 ring-1 ring-indigo-100">
              {textAiDiag?.message || 'لم يتم تحميل تشخيص مزود النصوص بعد.'}
              {textAiDiag?.lastResult && (
                <p className={textAiDiag.lastResult.ok ? 'mt-1 text-emerald-700' : 'mt-1 text-red-600'}>
                  آخر محاولة: {textAiDiag.lastResult.provider}/{textAiDiag.lastResult.model} — {textAiDiag.lastResult.ok ? 'نجحت' : textAiDiag.lastResult.error}
                </p>
              )}
            </div>
            {textAiDiag?.keyCounts && (
              <div className="grid gap-2 rounded-xl bg-white p-3 text-[10px] font-bold text-slate-600 ring-1 ring-indigo-100 sm:col-span-2 sm:grid-cols-5">
                {Object.entries(textAiDiag.keyCounts).map(([provider, count]) => (
                  <div key={provider} className="flex items-center justify-between rounded-lg bg-slate-50 px-2 py-1">
                    <span>{provider}</span><Badge className={count ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-500'}>{count}</Badge>
                  </div>
                ))}
              </div>
            )}
            {!!textAiDiag?.cooldowns?.length && (
              <div className="rounded-xl border border-amber-100 bg-amber-50 p-3 text-[10px] font-bold leading-relaxed text-amber-700 sm:col-span-2">
                مفاتيح في cooldown: {textAiDiag.cooldowns.map((c) => `${c.provider} حتى ${new Date(c.until).toLocaleTimeString('ar')}`).join('، ')}
              </div>
            )}
          </div>
          </div>

          <div id="gemini-section-cooldowns" role="region" aria-label="حالات الراوتر والتبريد" hidden={openGeminiSection !== 'cooldowns'}>
          <div className="grid gap-3 rounded-2xl border border-indigo-100 bg-indigo-50/50 p-4 sm:grid-cols-2">
            <div className="rounded-xl border border-indigo-100 bg-white p-3 text-[10px] font-bold leading-relaxed text-slate-600 ring-1 ring-indigo-100 sm:col-span-2">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-black text-indigo-900">حالة الراوتر</p>
                  <p className="text-[10px] text-slate-500">تبريدات المفاتيح والنماذج، نقص الرصيد، والنماذج المعطلة. لا يتم عرض أي مفتاح API أو جزء منه.</p>
                </div>
                <Button type="button" size="sm" variant="outline" disabled={routerStateLoading} onClick={loadRouterState} className="border-indigo-200 text-[10px] font-black text-indigo-700">
                  {routerStateLoading ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : <Clock3 className="ml-1 h-3 w-3" />} تحديث
                </Button>
              </div>
              {!routerState.length ? (
                <div className="rounded-lg bg-slate-50 p-3 text-slate-500">لا توجد حالات تبريد أو استبعاد فعالة حالياً.</div>
              ) : (
                <div className="space-y-3">
                  {Object.entries(routerStateByProvider).map(([provider, items]) => (
                    <div key={provider} className="rounded-xl border border-slate-100 bg-slate-50 p-2">
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <p className="font-black text-indigo-900">{provider}</p>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!!routerStateClearing}
                          onClick={() => clearRouterProvider(provider)}
                          className="h-7 border-amber-200 text-[10px] font-black text-amber-700"
                        >
                          {routerStateClearing === `clear-provider:${provider}` ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null} مسح كل تبريدات المزوّد
                        </Button>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full min-w-[680px] text-right text-[10px]">
                          <thead className="text-slate-400">
                            <tr>
                              <th className="px-2 py-1">النوع</th>
                              <th className="px-2 py-1">المفتاح</th>
                              <th className="px-2 py-1">النموذج</th>
                              <th className="px-2 py-1">حتى</th>
                              <th className="px-2 py-1">السبب</th>
                              <th className="px-2 py-1">الحالة</th>
                              <th className="px-2 py-1">إجراء</th>
                            </tr>
                          </thead>
                          <tbody>
                            {items.map((item) => (
                              <tr key={routerStateClearId(item)} className="border-t border-slate-100">
                                <td className="px-2 py-1 font-black text-slate-700">{routerStateTypeLabels[item.type]}</td>
                                <td className="px-2 py-1">{item.keyIndex === null ? '—' : `#${item.keyIndex + 1}`}</td>
                                <td className="px-2 py-1" dir="ltr">{item.model || '—'}</td>
                                <td className="px-2 py-1">{routerStateUntil(item.until)}</td>
                                <td className="px-2 py-1">{item.reason || '—'}</td>
                                <td className="px-2 py-1">{item.status || '—'}</td>
                                <td className="px-2 py-1">
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={!!routerStateClearing}
                                    onClick={() => clearRouterStateItem(item)}
                                    className="h-7 border-red-100 text-[10px] font-black text-red-600"
                                  >
                                    {routerStateClearing === routerStateClearId(item) ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null} مسح
                                  </Button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          </div>

          <div id="gemini-section-health-models" role="region" aria-label="صحة النماذج النصية" hidden={openGeminiSection !== 'health'}>
          <div className="grid gap-3 rounded-2xl border border-indigo-100 bg-indigo-50/50 p-4 sm:grid-cols-2">
            <div className="rounded-xl border border-indigo-100 bg-white p-3 text-[10px] font-bold leading-relaxed text-slate-600 ring-1 ring-indigo-100 sm:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-black text-indigo-900">صحة نماذج النصوص — {catalogProviderForModels}</p>
                  <p className="text-[10px] text-slate-500">هذا فحص استجابة لمفتاح واحد، وليس تأهيلًا لكل مهمة. في الوضع التلقائي يمكن فحص مجهول التكلفة؛ المدفوع المعروف يُستبعد.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" disabled={textModelHealthLoading} onClick={refreshTextModelHealthNow} className="border-indigo-200 text-[10px] font-black text-indigo-700">
                    {textModelHealthLoading ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : <Bot className="ml-1 h-3 w-3" />} تحديث صحة النماذج
                  </Button>
                  <Button type="button" size="sm" variant="outline" disabled={textModelHealthLoading || !healthSelectedModel.trim()} onClick={checkSelectedTextModelNow} className="border-indigo-200 text-[10px] font-black text-indigo-700">فحص النموذج المحدد</Button>
                  <Button type="button" size="sm" variant="outline" disabled={textModelHealthLoading} onClick={checkProviderModelsNow} className="border-indigo-200 text-[10px] font-black text-indigo-700">فحص كل نماذج المزود</Button>
                  <Button type="button" size="sm" variant="outline" disabled={textModelHealthLoading} onClick={checkAllTextModelsNow} className="border-emerald-200 text-[10px] font-black text-emerald-700">
                    فحص الكل هلأ
                  </Button>
                </div>
              </div>
              <div className="mt-3 min-w-0 space-y-1">
                <label htmlFor="health-selected-model" className="block text-[10px] font-bold text-indigo-900">النموذج المطلوب فحصه — {catalogProviderForModels}</label>
                <input id="health-selected-model" list="health-model-options" value={healthSelectedModel} onChange={(e) => setHealthSelectedModel(e.target.value)} placeholder="اختر أو اكتب اسم النموذج بدقة" dir="ltr" className="w-full min-w-0 rounded-lg border border-indigo-200 bg-white px-3 py-2 text-xs text-slate-800" />
                <datalist id="health-model-options">{(textModelCatalog[catalogProviderForModels]?.models || []).map((model) => <option key={model} value={model} />)}</datalist>
              </div>
              {lastHealthCheck && (
                <div className="mt-3 rounded-lg border border-emerald-100 bg-emerald-50 p-2 text-emerald-800">
                  <p className="mb-1 font-black">نتائج آخر فحص — {lastHealthCheck.label}</p>
                  <p className="mb-1 text-[10px]">{new Date(lastHealthCheck.at).toLocaleString('ar')} — {lastHealthCheck.results.filter((r) => r.ok).length} استجابة من {lastHealthCheck.results.filter(r => !r.skipped).length} فحص · {lastHealthCheck.results.filter(r => r.skipped).length} دون فحص</p>
                  {!lastHealthCheck.results.length && (
                    <p className="text-[10px]">لم يُفحص أي نموذج في هذه المحاولة.</p>
                  )}
                  {lastHealthCheck.results.slice(0, 100).map((item) => {
                    const isDead = textModelHealth?.health?.some((h) => h.provider === item.provider && h.model === item.model && h.status === 'ميت')
                    return (
                      <div key={`${item.provider}:${item.model}`} className="flex min-w-0 flex-col gap-2 border-b border-emerald-200/70 py-2 text-[10px] last:border-b-0 sm:flex-row sm:items-start sm:justify-between">
                        <span dir="ltr" className="block min-w-0 w-full whitespace-normal break-all leading-relaxed sm:flex-1">{item.provider}/{item.model} — {item.skipped ? 'لم يُفحص' : item.ok ? 'استجاب المفتاح' : 'فشل'} — {item.latencyMs != null ? `${Math.round(item.latencyMs)}ms` : 'no-check'}{item.chatChallengePassed === true ? ' — اجتاز تحدي CHAT' : item.chatChallengePassed === false ? ' — لم يجتز تحدي CHAT' : ''}{item.ok ? '' : ` — ${String(item.error || '').slice(0, 120)}`}</span>
                        <div className="flex min-w-0 flex-wrap gap-1 sm:shrink-0">
                          <Button type="button" size="sm" variant="outline" disabled={textModelHealthLoading} onClick={() => toggleAiModel(item.provider, item.model)} className="h-6 px-2 text-[10px]">{isDead ? 'تفعيل' : 'تعطيل'}</Button>
                        </div>
                      </div>
                    )
                  })}
                  {lastHealthCheck.results.length > 100 && (
                    <p className="mt-1 text-[10px]">يعرض أول 100 من {lastHealthCheck.results.length} نموذجاً.</p>
                  )}
                </div>
              )}
              {textModelHealth?.provider === catalogProviderForModels && (textModelHealth.inventory ? (
                <details className="mt-3 rounded-lg border border-indigo-100 p-2">
                  <summary className="cursor-pointer font-black">جرد مفتاح واحد: {textModelHealth.inventory.models.length} نموذج{ textModelHealth.inventory.partial ? " (جزئي)" : "" } · {new Date(textModelHealth.inventory.observedAt).toLocaleString('ar')}</summary>
                  <p className="text-[10px] text-slate-500">هذه لقطة بيانات المزود، لا تثبت صحة النموذج أو أهلية المهمة.</p>
                  <div className="max-h-80 overflow-y-auto">
                    {textModelHealth.inventory.models.map(model => <div key={model.model} className="border-b py-1 break-words"><bdi dir="ltr">{model.model}</bdi> · {model.price === 'free' ? 'مجاني بحسب الكتالوج' : model.price === 'paid' ? 'مدفوع بحسب الكتالوج' : 'تكلفة مجهولة'} ({model.evidence === 'zero_price' ? 'سعر صفري' : model.evidence === 'free_flag' ? 'تصريح بالمجانية' : model.evidence === 'positive_price' ? 'سعر موجب' : model.evidence === 'not_free' ? 'لا يعلن المجانية' : model.evidence === 'conflict' ? 'بيانات متعارضة' : 'دون دليل سعر'}) · {model.available === false ? 'غير متاح بحسب الكتالوج' : 'الصحة تحتاج دليلًا مستقلًا'}</div>)}
                  </div>
                </details>
              ) : <p className="mt-2 text-[10px]">لا توجد لقطة جرد موثقة للمفتاح الحالي حتى الآن.</p>)}
              {textModelHealth ? (
                <div className="mt-3 grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3 [&>div]:min-w-0">
                  <div className="rounded-lg bg-indigo-50 p-2 text-indigo-800">كتالوج التنفيذ: {textModelHealth.available?.length || 0}</div>
                  <div className="rounded-lg bg-amber-50 p-2 text-amber-700">المستبعد: {textModelHealth.excluded?.length || 0}</div>
                  <div className="rounded-lg bg-emerald-50 p-2 text-emerald-700">ترتيب تاريخي: {textModelHealth.top?.length || 0}</div>
                  {!!textModelHealth.excluded?.length && (
                    <div className="rounded-lg border border-amber-100 bg-amber-50 p-2 text-amber-800 sm:col-span-3">
                      <p className="mb-1 font-black">المستبعد حالياً</p>
                      {textModelHealth.excluded.slice(0, 5).map((item) => (
                        <div key={item.key} dir="ltr" className="min-w-0 whitespace-normal break-all text-[10px] leading-relaxed">{item.kind}: {item.key} — {item.reason} — until {new Date(item.until).toLocaleString('ar')}</div>
                      ))}
                    </div>
                  )}
                  {!!textModelHealth.top?.length && (
                    <div className="rounded-lg border border-emerald-100 bg-emerald-50 p-2 text-emerald-800 sm:col-span-3">
                      <p className="mb-1 font-black">أفضل 5 حسب health score</p>
                      {textModelHealth.top.map((item) => (
                        <div key={`${item.provider}:${item.model}`} dir="ltr" className="min-w-0 whitespace-normal break-all text-[10px] leading-relaxed">{item.provider}/{item.model} — score {item.score.toFixed(2)} — ok {item.success} / fail {item.failCount} — avg {Math.round(item.avgMs || 0)}ms</div>
                      ))}
                    </div>
                  )}
                  {!!textModelHealth.health?.length && (
                    <div className="rounded-lg border border-slate-100 bg-slate-50 p-2 text-slate-700 sm:col-span-3">
                      <p className="mb-1 font-black">فحوص الصحة والغرض</p>
                      {textModelHealth.health.slice(0, 40).map((item) => (
                        <div key={`${item.provider}:${item.model}`} className="flex min-w-0 flex-col gap-2 border-b border-slate-200/70 py-2 text-[10px] last:border-b-0 sm:flex-row sm:items-start sm:justify-between">
                          <span dir="ltr" className="block min-w-0 w-full whitespace-normal break-all leading-relaxed sm:flex-1">{item.provider}/{item.model} — {item.status} — {item.health?.latencyMs ? `${Math.round(item.health.latencyMs)}ms` : 'no-check'}{item.health?.chatChallengePassed === true ? ' — اجتاز تحدي CHAT وقت الفحص' : item.health?.chatChallengePassed === false ? ' — لم يجتز تحدي CHAT' : ''} — {Object.entries(item.purposeScores || {}).map(([p, s]) => `${p}:${Number(s).toFixed(2)}`).join(' ')}{item.health && item.health.ok === false ? ` — ${item.health.status || 'ERR'} ${String(item.health.error || '').slice(0, 120)}` : ''}</span>
                          <div className="flex min-w-0 flex-wrap gap-1 sm:shrink-0">
                            <Button type="button" size="sm" variant="outline" disabled={textModelHealthLoading} onClick={() => addAcademicAllowlistModel(item.provider, item.model)} className="h-6 px-2 text-[10px]">أضف للمهام الحساسة</Button>
                            <Button type="button" size="sm" variant="outline" disabled={textModelHealthLoading} onClick={() => toggleAiModel(item.provider, item.model)} className="h-6 px-2 text-[10px]">{item.status === 'ميت' ? 'تفعيل' : 'تعطيل'}</Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <p className="mt-2 text-[10px] text-slate-400">اضغط تحديث لعرض صحة النماذج لهذا المزود.</p>
              )}
            </div>
          </div>
          </div>

          <div id="gemini-section-providers" role="region" aria-label="مزوّدو النصوص والمفاتيح" hidden={openGeminiSection !== 'providers'} className="min-w-0 max-w-full">
          <div className="grid min-w-0 grid-cols-1 gap-3 rounded-2xl border border-indigo-100 bg-indigo-50/50 p-3 sm:grid-cols-2 sm:p-4">
            <div className="sm:col-span-2 rounded-xl bg-white p-3 text-[10px] font-bold leading-relaxed text-indigo-700 ring-1 ring-indigo-100">
              مزوّد النصوص الحالي: {currentTextProvider}. عند AUTO تبقى إعدادات المزوّدات كما يعرضها الكود الحالي، وفتح هذه المساحة لا يغيّر AI_TEXT_PROVIDER.
            </div>
            <div className="sm:col-span-2 space-y-3 rounded-xl border border-emerald-200 bg-white p-3">
              <div>
                <h4 className="text-sm font-black text-emerald-900">إضافة مزوّد ذكاء اصطناعي جديد</h4>
                <p className="mt-1 text-[11px] text-slate-600">
                  أضف الاسم ورابط HTTPS من نوع OpenAI-compatible ومفتاح API، دون تعديل المزوّدين الموجودين.
                  بعد الحفظ سيظهر في اختيار المزوّد والترتيب اليدوي، وتُكتشف نماذجه المجانية من /models.
                </p>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <div>
                  <Label className="text-xs">اسم المزوّد</Label>
                  <Input value={customDraft.name} maxLength={80} onChange={(e) => setCustomDraft((old) => ({ ...old, name: e.target.value }))} placeholder="مثال: My AI Gateway" />
                </div>
                <div>
                  <Label className="text-xs">رابط API الأساسي</Label>
                  <Input dir="ltr" value={customDraft.baseUrl} onChange={(e) => setCustomDraft((old) => ({ ...old, baseUrl: e.target.value }))} placeholder="https://api.example-provider.com/v1" />
                </div>
                <div className="sm:col-span-2">
                  <Label className="text-xs">مفتاح API {customDraft.id ? '— اتركه فارغًا للاحتفاظ بالمفتاح المحفوظ' : '— مطلوب'}</Label>
                  <Input dir="ltr" type="password" autoComplete="new-password" value={customDraft.apiKey} onChange={(e) => setCustomDraft((old) => ({ ...old, apiKey: e.target.value }))} placeholder={customDraft.id ? 'محفوظ — لا يظهر المفتاح القديم' : 'مفتاح مزوّدك الجديد'} />
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <Switch checked={customDraft.enabled} disabled={customBusy} onCheckedChange={(enabled) => setCustomDraft((old) => ({ ...old, enabled }))} />
                <span className="text-xs">المزوّد مفعّل</span>
                <Switch checked={customDraft.allowPaid} disabled={customBusy} onCheckedChange={(allowPaid) => setCustomDraft((old) => ({ ...old, allowPaid }))} />
                <span className="text-xs">اسمح بالنماذج المدفوعة لهذا المزوّد</span>
                <Button type="button" size="sm" disabled={customBusy || customDraft.name.trim().length < 2 || !customDraft.baseUrl.trim() || (!customDraft.id && !customDraft.apiKey.trim())} onClick={() => void saveCustomProvider()}>
                  {customBusy && <Loader2 className="ml-1 h-3 w-3 animate-spin" />} {customDraft.id ? 'حفظ تعديل المزوّد' : 'إضافة المزوّد'}
                </Button>
                {customDraft.id && <Button type="button" variant="outline" size="sm" onClick={() => setCustomDraft({ id: '', name: '', baseUrl: '', apiKey: '', enabled: true, allowPaid: false })}>إلغاء التعديل</Button>}
              </div>
              <p className="text-[10px] text-amber-800">تظهر قائمة «مجاني مؤكد» فقط عندما يعلن المزوّد مجانية النموذج أو سعر الإدخال والإخراج صفرًا. إذا لم يعلن ذلك، لن نخمن مجانيته أو نشغله تلقائيًا. إذا فعّلت «اسمح بالمدفوع» لمزوّد، تظهر كل نماذجه في القائمة، واختيار نموذج مدفوع يُحسب من اشتراكك في هذا المزوّد.</p>
              {(data.customProviders || []).map((entry) => {
                const freeModels = textModelCatalog[entry.id]?.models || []
                return (
                  <div key={entry.id} className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-black">{entry.name}</span>
                      <code className="text-[10px] text-slate-500">{entry.id}</code>
                      <Badge className={entry.enabled ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-600'}>{entry.enabled ? 'مفعّل' : 'معطّل'}</Badge>
                      {entry.allowPaid && <Badge className="bg-amber-100 text-amber-800">يسمح بالمدفوع</Badge>}
                      <Badge>{entry.hasKey ? 'المفتاح محفوظ ومشفّر' : 'لا يوجد مفتاح'}</Badge>
                    </div>
                    <p dir="ltr" className="break-all text-[10px] text-slate-500">{entry.baseUrl}</p>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" disabled={customBusy} onClick={() => setCustomDraft({ id: entry.id, name: entry.name, baseUrl: entry.baseUrl, apiKey: '', enabled: entry.enabled, allowPaid: entry.allowPaid === true })}>تعديل الرابط أو المفتاح</Button>
                      <Button size="sm" variant="outline" disabled={customBusy} onClick={() => void toggleCustomProvider(entry.id, !entry.enabled)}>{entry.enabled ? 'إيقاف' : 'تفعيل'}</Button>
                      <Button size="sm" variant="outline" disabled={customBusy || !entry.enabled} onClick={() => void refreshCustomModels(entry.id)}>{entry.allowPaid ? 'تحديث النماذج' : 'تحديث النماذج المجانية'}</Button>
                      <Button size="sm" variant="destructive" disabled={customBusy} onClick={() => setCustomDeleteTarget(entry)}><Trash2 className="ml-1 h-3 w-3" /> حذف المزوّد</Button>
                    </div>
                    {freeModels.length ? (
                      <div className="space-y-1">
                        <Label className="text-xs">{entry.allowPaid ? 'النموذج المعتمد' : 'النموذج المجاني المعتمد'}</Label>
                        <Select value={freeModels.includes(entry.selectedModel) ? entry.selectedModel : undefined} onValueChange={(model) => void selectCustomModel(entry.id, model)} disabled={customBusy || !entry.enabled}>
                          <SelectTrigger className="w-full bg-white" dir="ltr"><SelectValue placeholder={entry.allowPaid ? 'اختر نموذجًا من نماذج المزوّد المكتشفة' : 'اختر نموذجًا من النماذج المجانية المكتشفة'} /></SelectTrigger>
                          <SelectContent>{freeModels.map((model) => <SelectItem key={model} value={model} dir="ltr">{model}</SelectItem>)}</SelectContent>
                        </Select>
                        {entry.allowPaid && <p className="text-[10px] text-amber-800">النماذج المدفوعة هنا تُحسب من اشتراكك في هذا المزوّد.</p>}
                      </div>
                    ) : (
                      <p className="text-[11px] text-slate-500">{textModelCatalog[entry.id]?.message || 'اختر هذا المزوّد من قائمة النصوص أو اضغط تحديث النماذج لتحميل كتالوجه.'}</p>
                    )}
                  </div>
                )
              })}
              <AlertDialog open={!!customDeleteTarget} onOpenChange={(open) => { if (!open && !customBusy) setCustomDeleteTarget(null) }}>
                <AlertDialogContent dir="rtl">
                  <AlertDialogHeader>
                    <AlertDialogTitle>تأكيد حذف مزوّد الذكاء الاصطناعي</AlertDialogTitle>
                    <AlertDialogDescription className="text-right leading-7">
                      هل تريد حذف «{customDeleteTarget?.name}» نهائيًا؟
                      سيتم حذف مفتاح API المحفوظ وتعريف المزوّد ونماذجه من قوائم الاختيار والترتيب اليدوي.
                      إذا كان المزوّد مختارًا حاليًا فسيعود الاختيار إلى AUTO.
                      لن تتأثر المزوّدات الأساسية أو سجلات الاستخدام التاريخية.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel disabled={customBusy}>تراجع</AlertDialogCancel>
                    <AlertDialogAction
                      className="bg-destructive text-white hover:bg-destructive/90"
                      disabled={customBusy || !customDeleteTarget}
                      onClick={(event) => {
                        event.preventDefault()
                        if (customDeleteTarget) void deleteCustomProvider(customDeleteTarget.id)
                      }}
                    >
                      {customBusy && <Loader2 className="ml-2 h-3 w-3 animate-spin" />}
                      تأكيد حذف المزوّد
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
            {currentTextProvider === 'GEMINI' || currentTextProvider === 'AUTO' ? (
              <>
                {F('GEMINI_API_KEYS', 'مفاتيح Gemini للنصوص — متعددة', data.secretsSet.GEMINI_API_KEYS ? 'محفوظة — اكتب قيماً جديدة للتغيير' : 'key1,key2,key3', 'password', 'اكتب أكثر من مفتاح مفصولاً بفاصلة. الحصص غالباً على مستوى المشروع، لكن هذا يفيد عند وجود مشاريع/مفاتيح مستقلة.')}
                {SelectF('GEMINI_TEXT_MODEL', 'نموذج Gemini داخل Router', modelOptions('GEMINI', GEMINI_TEXT_ROUTER_MODEL_CHOICES), modelHint('GEMINI', 'يستخدم للنصوص فقط، وليس Gemini Live.'))}
              </>
            ) : null}
            {currentTextProvider === 'OPENAI' || currentTextProvider === 'AUTO' ? (
              <>
                {F('OPENAI_API_KEY', 'OpenAI API Key', data.secretsSet.OPENAI_API_KEY ? 'محفوظ — اكتب مفتاحاً جديداً للتغيير' : 'sk-...', 'password', 'يستخدم لنماذج ChatGPT / OpenAI النصية فقط.')}
                {F('OPENAI_API_KEYS', 'OpenAI API Keys متعددة', data.secretsSet.OPENAI_API_KEYS ? 'محفوظة — اكتب قيماً جديدة للتغيير' : 'sk-...,sk-...', 'password', 'اختياري: مفاتيح متعددة مفصولة بفاصلة للـ failover.')}
                {SelectF('OPENAI_TEXT_MODEL', 'نموذج OpenAI للنصوص', modelOptions('OPENAI', OPENAI_TEXT_MODEL_CHOICES), modelHint('OPENAI', 'للتوليد والتحليل والأسئلة. يمكن كتابة نموذج محفوظ سابقاً أيضاً.'))}
                {F('OPENAI_BASE_URL', 'OpenAI Base URL اختياري', 'https://api.openai.com/v1', 'text', 'اتركه افتراضياً إلا إذا كنت تستخدم بوابة متوافقة.')}
              </>
            ) : null}
            {currentTextProvider === 'ANTHROPIC' || currentTextProvider === 'AUTO' ? (
              <>
                {F('ANTHROPIC_API_KEY', 'Anthropic API Key', data.secretsSet.ANTHROPIC_API_KEY ? 'محفوظ — اكتب مفتاحاً جديداً للتغيير' : 'sk-ant-...', 'password', 'يستخدم Claude للنصوص والتحليل.')}
                {F('ANTHROPIC_API_KEYS', 'Anthropic API Keys متعددة', data.secretsSet.ANTHROPIC_API_KEYS ? 'محفوظة — اكتب قيماً جديدة للتغيير' : 'sk-ant-...,sk-ant-...', 'password', 'اختياري: مفاتيح متعددة مفصولة بفاصلة للـ failover.')}
                {SelectF('ANTHROPIC_TEXT_MODEL', 'نموذج Claude للنصوص', modelOptions('ANTHROPIC', ANTHROPIC_TEXT_MODEL_CHOICES), modelHint('ANTHROPIC', 'Sonnet للتحليل المتوازن، Opus للمهام الأثقل عند توفره.'))}
              </>
            ) : null}
            {currentTextProvider === 'ZAI' || currentTextProvider === 'AUTO' ? (
              <>
                {F('ZAI_API_KEY', 'Z.AI / GLM API Key', data.secretsSet.ZAI_API_KEY ? 'محفوظ — اكتب مفتاحاً جديداً للتغيير' : 'zai-...', 'password', 'يستخدم GLM-4.5 للنصوص والتحليل.')}
                {F('ZAI_API_KEYS', 'Z.AI / GLM API Keys متعددة', data.secretsSet.ZAI_API_KEYS ? 'محفوظة — اكتب قيماً جديدة للتغيير' : 'key1,key2', 'password', 'اختياري: مفاتيح متعددة مفصولة بفاصلة للـ failover.')}
                {SelectF('ZAI_TEXT_MODEL', 'نموذج GLM للنصوص', modelOptions('ZAI', ZAI_TEXT_MODEL_CHOICES), modelHint('ZAI', 'GLM-4.5 أحدث عائلة GLM قوية للنصوص والاستدلال.'))}
                {F('ZAI_API_BASE', 'Z.AI API Base', 'https://api.z.ai/api/paas/v4', 'text', 'متوافق مع chat/completions.')}
              </>
            ) : null}
            {currentTextProvider === 'GROQ' || currentTextProvider === 'AUTO' ? (
              <>
                {F('GROQ_API_KEYS', 'Groq API Keys', data.secretsSet.GROQ_API_KEYS ? 'محفوظة — اكتب قيماً جديدة للتغيير' : 'gsk_...,gsk_...', 'password', 'مفاتيح متعددة مفصولة بفاصلة.')}
                {SelectF('GROQ_TEXT_MODEL', 'نموذج Groq', modelOptions('GROQ', GROQ_TEXT_MODEL_CHOICES), modelHint('GROQ', 'مناسب للمسودات السريعة والأسئلة القصيرة.'))}
                {F('GROQ_API_BASE', 'Groq Base URL', 'https://api.groq.com/openai/v1', 'text')}
              </>
            ) : null}
            {currentTextProvider === 'OPENROUTER' || currentTextProvider === 'AUTO' ? (
              <>
                {F('OPENROUTER_API_KEYS', 'OpenRouter API Keys', data.secretsSet.OPENROUTER_API_KEYS ? 'محفوظة — اكتب قيماً جديدة للتغيير' : 'sk-or-...,sk-or-...', 'password', 'يستخدم فقط عند تفعيل البوابات العامة أو اختياره مباشرة.')}
                {SelectF('OPENROUTER_TEXT_MODEL', 'نموذج OpenRouter', modelOptions('OPENROUTER', OPENROUTER_TEXT_MODEL_CHOICES), modelHint('OPENROUTER', 'openrouter/auto يختار مساراً متاحاً عند المزود.'))}
                {F('OPENROUTER_BASE_URL', 'OpenRouter Base URL', 'https://openrouter.ai/api/v1', 'text')}
              </>
            ) : null}
            {currentTextProvider === 'DEEPINFRA' || currentTextProvider === 'AUTO' ? (
              <>
                {F('DEEPINFRA_API_KEYS', 'DeepInfra API Keys', data.secretsSet.DEEPINFRA_API_KEYS ? 'محفوظة — اكتب قيماً جديدة للتغيير' : 'key1,key2', 'password')}
                {SelectF('DEEPINFRA_TEXT_MODEL', 'نموذج DeepInfra', modelOptions('DEEPINFRA', OPEN_MODEL_GATEWAY_CHOICES), modelHint('DEEPINFRA', 'نماذج مفتوحة عبر DeepInfra.'))}
                {F('DEEPINFRA_BASE_URL', 'DeepInfra Base URL', 'https://api.deepinfra.com/v1', 'text')}
              </>
            ) : null}
            {currentTextProvider === 'TOGETHER' || currentTextProvider === 'AUTO' ? (
              <>
                {F('TOGETHER_API_KEYS', 'Together API Keys', data.secretsSet.TOGETHER_API_KEYS ? 'محفوظة — اكتب قيماً جديدة للتغيير' : 'key1,key2', 'password')}
                {SelectF('TOGETHER_TEXT_MODEL', 'نموذج Together', modelOptions('TOGETHER', OPEN_MODEL_GATEWAY_CHOICES), modelHint('TOGETHER', 'نماذج مفتوحة عبر Together.'))}
                {F('TOGETHER_BASE_URL', 'Together Base URL', 'https://api.together.ai/v1', 'text')}
              </>
            ) : null}
            {currentTextProvider === 'UNOROUTER' || currentTextProvider === 'AUTO' ? (
              <>
                {F('UNOROUTER_API_KEYS', 'UnoRouter API Keys', data.secretsSet.UNOROUTER_API_KEYS ? 'محفوظة — اكتب قيماً جديدة للتغيير' : 'key1,key2', 'password', 'خط دفاع أخير عند توفره.')}
                {SelectF('UNOROUTER_TEXT_MODEL', 'نموذج UnoRouter', modelOptions('UNOROUTER', UNOROUTER_TEXT_MODEL_CHOICES), modelHint('UNOROUTER', 'استخدم النماذج المجانية فقط عندما تكون متاحة في حسابك.'))}
                {F('UNOROUTER_BASE_URL', 'UnoRouter Base URL', 'https://api.unorouter.com/v1', 'text')}
              </>
            ) : null}
            {currentTextProvider === 'ALBORIHI' || currentTextProvider === 'AUTO' ? (
              <>
                {F('ALBORIHI_API_KEYS', 'Alborihi AI API Keys', data.secretsSet.ALBORIHI_API_KEYS ? 'محفوظة — اكتب قيماً جديدة للتغيير' : 'key1,key2', 'password', 'مفتاح أو أكثر من Alborihi AI مفصول بفاصلة. لا تضع المفتاح داخل الكود.')}
                {SelectF('ALBORIHI_TEXT_MODEL', 'نموذج Alborihi AI', modelOptions('ALBORIHI', ALBORIHI_TEXT_MODEL_CHOICES), modelHint('ALBORIHI', 'يتم تحميل نماذج حسابك تلقائياً من /models، والقائمة الثابتة هنا احتياط فقط.'))}
                {F('ALBORIHI_BASE_URL', 'Alborihi AI Base URL', 'https://alborihi-ai.com/api/public/dev/v1', 'text', 'يجب أن يدعم /chat/completions بنمط OpenAI-compatible.')}
              </>
            ) : null}
            {currentTextProvider === 'RELAYROUTER' || currentTextProvider === 'AUTO' ? (
              <>
                {F('RELAYROUTER_API_KEYS', 'RelayRouter API Keys', data.secretsSet.RELAYROUTER_API_KEYS ? 'محفوظة — اكتب قيماً جديدة للتغيير' : 'rr_...,rr_...', 'password', 'مفتاح أو أكثر من RelayRouter مفصول بفاصلة.')}
                {SelectF('RELAYROUTER_TEXT_MODEL', 'نموذج RelayRouter', modelOptions('RELAYROUTER', RELAYROUTER_TEXT_MODEL_CHOICES), modelHint('RELAYROUTER', 'يمكنك اختيار auto أو نموذج محدد من لوحة RelayRouter.'))}
                {F('RELAYROUTER_BASE_URL', 'RelayRouter Base URL', 'https://relayrouter.io/v1', 'text')}
              </>
            ) : null}
            {currentTextProvider === 'TOPTOOLS' || currentTextProvider === 'AUTO' ? (
              <>
                {F('TOPTOOLS_API_KEYS', 'Top Tools AI API Keys', data.secretsSet.TOPTOOLS_API_KEYS ? 'محفوظة — اكتب قيماً جديدة للتغيير' : 'sk-...', 'password', 'مفتاح أو أكثر من Top Tools AI مفصول بفاصلة. لا تضع المفتاح داخل الكود.')}
                {SelectF('TOPTOOLS_TEXT_MODEL', 'نموذج Top Tools AI', modelOptions('TOPTOOLS', TOPTOOLS_TEXT_MODEL_CHOICES), modelHint('TOPTOOLS', 'يتم تحميل نماذج حسابك تلقائياً من /models، والقائمة الثابتة هنا احتياط فقط.'))}
                {F('TOPTOOLS_BASE_URL', 'Top Tools AI Base URL', 'https://top-tools-ai.com/v1', 'text', 'يجب أن يدعم /chat/completions بنمط OpenAI-compatible.')}
              </>
            ) : null}
            {currentTextProvider === 'OPENAI_COMPAT' || currentTextProvider === 'AUTO' ? (
              <>
                {F('OPENAI_COMPAT_API_KEYS', 'OpenAI-compatible API Keys', data.secretsSet.OPENAI_COMPAT_API_KEYS ? 'محفوظة — اكتب قيماً جديدة للتغيير' : 'key1,key2', 'password', 'RelayFreeLLM / LiteLLM / Gateway خاص.')}
                {SelectF('OPENAI_COMPAT_TEXT_MODEL', 'نموذج OpenAI-compatible', modelOptions('OPENAI_COMPAT', [{ value: 'auto', label: 'auto — يختار Gateway النموذج' }]), modelHint('OPENAI_COMPAT', 'إذا عرض Gateway نماذج مجانية عبر /models ستظهر هنا تلقائياً.'))}
                {F('OPENAI_COMPAT_BASE_URL', 'OpenAI-compatible Base URL', 'https://your-gateway.example/v1', 'text', 'يجب أن يدعم /chat/completions.')}
              </>
            ) : null}
            {currentTextProvider === 'MISTRAL' || currentTextProvider === 'AUTO' ? (
              <>
                {F('MISTRAL_API_KEYS', 'Mistral AI API Keys', data.secretsSet.MISTRAL_API_KEYS ? 'محفوظة — اكتب قيماً جديدة للتغيير' : 'key1,key2', 'password', 'مفتاح أو أكثر من Mistral AI مفصول بفاصلة. لا تضع المفتاح داخل الكود.')}
                {SelectF('MISTRAL_TEXT_MODEL', 'نموذج Mistral AI', modelOptions('MISTRAL', MISTRAL_TEXT_MODEL_CHOICES), modelHint('MISTRAL', 'يتم تحميل نماذج حسابك تلقائياً من /models، والقائمة الثابتة هنا احتياط فقط.'))}
                {F('MISTRAL_BASE_URL', 'Mistral AI Base URL', 'https://api.mistral.ai/v1', 'text', 'يجب أن يدعم /chat/completions بنمط OpenAI-compatible.')}
              </>
            ) : null}
            {currentTextProvider === 'CLOUDFLARE' || currentTextProvider === 'AUTO' ? (
              <>
                {F('CLOUDFLARE_API_KEYS', 'Cloudflare Workers AI API Keys', data.secretsSet.CLOUDFLARE_API_KEYS ? 'محفوظة — اكتب قيماً جديدة للتغيير' : 'key1,key2', 'password', 'توكن API بحساب Cloudflare مع صلاحية Workers AI Read. لا تضع المفتاح داخل الكود.')}
                {SelectF('CLOUDFLARE_TEXT_MODEL', 'نموذج Cloudflare Workers AI', modelOptions('CLOUDFLARE', CLOUDFLARE_TEXT_MODEL_CHOICES), modelHint('CLOUDFLARE', 'القائمة الثابتة هنا هي المصدر لأن Workers AI لا يعرض /models، والحصة اليومية 10,000 وحدة حساب مشتركة.'))}
                {F('CLOUDFLARE_BASE_URL', 'Cloudflare Workers AI Base URL', 'https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1', 'text', 'ضع رقم حساب Cloudflare مكان {account_id}. يجب أن يدعم /chat/completions بنمط OpenAI-compatible.')}
              </>
            ) : null}
            {currentTextProvider === 'APINEX' || currentTextProvider === 'AUTO' ? (
              <>
                {F('APINEX_API_KEYS', 'APInex API Keys', data.secretsSet.APINEX_API_KEYS ? 'محفوظة — اكتب قيماً جديدة للتغيير' : 'sk-apx...', 'password', 'مفتاح أو أكثر من APInex مفصول بفاصلة، يبدأ بـ sk-apx. لا تضع المفتاح داخل الكود.')}
                {SelectF('APINEX_TEXT_MODEL', 'نموذج APInex', modelOptions('APINEX', APINEX_TEXT_MODEL_CHOICES), modelHint('APINEX', 'يتم تحميل النماذج المجانية تلقائياً من /models، ونماذج الاشتراك فقط مستبعدة، والقائمة الثابتة احتياط إذا فشل التحميل. انتبه: الخصم من الحصة = الرموز × وزن (×2 إلى ×4)، فالـ 20 مليون حصة تعادل أقل بالرموز الخام.'))}
                {F('APINEX_BASE_URL', 'APInex Base URL', 'https://api.apinex.bond/v1', 'text', 'يجب أن يدعم /chat/completions بنمط OpenAI-compatible. حد الطلبات منخفض (5–15 طلب/دقيقة حسب صفحة الموقع) — احتياط أخير، ليس خطاً رئيسياً.')}
              </>
            ) : null}
            {currentTextProvider === 'OXION' || currentTextProvider === 'AUTO' ? (
              <>
                {F('OXION_API_KEYS', 'Oxion AI API Keys', data.secretsSet.OXION_API_KEYS ? 'محفوظة — اكتب قيماً جديدة للتغيير' : 'cc_...', 'password', 'مفتاح أو أكثر من Oxion AI مفصول بفاصلة، يبدأ بـ cc_. لا تضع المفتاح داخل الكود.')}
                {SelectF('OXION_TEXT_MODEL', 'نموذج Oxion AI', modelOptions('OXION', OXION_TEXT_MODEL_CHOICES), modelHint('OXION', 'يتم تحميل نماذج حسابك تلقائياً من /models عند توفر المفتاح، والقائمة الثابتة احتياط فقط إذا فشل التحميل. خطة Pro: 200M توكن شهرياً.'))}
                {F('OXION_BASE_URL', 'Oxion AI Base URL', 'https://www.oxionai.com/v1', 'text', 'يجب أن يدعم /chat/completions بنمط OpenAI-compatible.')}
              </>
            ) : null}
            <div className="sm:col-span-2 rounded-xl border border-teal-200 bg-white p-3">
              <h4 className="text-[11px] font-black text-teal-900">بحث الإنترنت للامتحان الشامل (Tavily)</h4>
              <p className="mt-1 text-[10px] font-bold leading-relaxed text-slate-600">مفتاح مجاني من tavily.com — 1000 بحث شهرياً، من غير بطاقة. يُستخدم فقط لتوليد أسئلة الامتحان الشامل من نتائج البحث عبر الإنترنت.</p>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {F('TAVILY_API_KEY', 'مفتاح Tavily API', data.secretsSet.TAVILY_API_KEY ? 'محفوظ — اكتب مفتاحاً جديداً للتغيير' : 'tvly-...', 'password', 'يبقى في السيرفر ولا يظهر في المتصفح')}
              </div>
            </div>
            <div className="sm:col-span-2 rounded-xl border border-teal-200 bg-white p-3">
              <h4 className="text-[11px] font-black text-teal-900">قالب واتساب لدعوة الامتحان الشامل</h4>
              <p className="mt-1 text-[10px] font-bold leading-relaxed text-slate-600">اسم قالب واتساب المعتمد في Meta الذي تُرسَل به دعوة الامتحان الشامل. القالب نفسه يُنشأ ويُعتمَد في حساب Meta (WhatsApp Manager ← Message Templates) ويجب أن يحمل 4 خانات نصية بالترتيب: 1) اسم المرشح 2) عنوان الامتحان 3) تاريخ انتهاء الدعوة 4) رابط الامتحان. بلا اسم محفوظ هنا تُرسَل الدعوة بالبريد فقط وتظهر واتساب «غير مهيأ» — لا إرسال صامت أبداً.</p>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {F('COMPREHENSIVE_EXAM_WHATSAPP_TEMPLATE', 'اسم قالب دعوة الامتحان الشامل', 'مثال: comprehensive_exam_invite_ar', 'text', 'اسم القالب كما هو في Meta بالضبط — ليس سراً ولا مفتاحاً')}
                {F('COMPREHENSIVE_EXAM_WHATSAPP_LANGUAGE', 'لغة القالب المعتمدة في Meta', 'ar_EG', 'text', 'مثل ar_EG للعربية (مصر)، أو ar للعربية العامة. فارغة = ar للحفاظ على القوالب القديمة.')}
                {F('COMPREHENSIVE_EXAM_WHATSAPP_WABA_ID', 'معرّف حساب واتساب التجاري WABA ID (اختياري)', '123456789012345', 'text', 'يُستخدم للتحقق من حالة القالب ولغته قبل الإرسال. ليس رقم الهاتف ولا Phone Number ID، وفحص Meta يحتاج صلاحية whatsapp_business_management.')}
              </div>
              <Button type="button" onClick={checkWhatsAppTemplate} disabled={testing || !form.COMPREHENSIVE_EXAM_WHATSAPP_TEMPLATE?.trim()} variant="outline" className="mt-3 border-teal-300 font-extrabold text-teal-800">
                {testing ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <ShieldCheck className="ml-2 h-4 w-4" />} فحص القالب عند Meta (بدون إرسال)
              </Button>
            </div>
          </div>
          </div>
          <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-[#0f2b46]/10 bg-white p-3">
            <Button onClick={save} disabled={saving} className="bg-[#0f2b46] font-extrabold text-[#f5f0e1] hover:bg-[#12365c]">
              {saving ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Save className="ml-2 h-4 w-4" />} حفظ إعدادات النظام
            </Button>
            <p className="text-[10px] font-bold leading-relaxed text-slate-500">الحفظ يستخدم نفس دالة save الحالية ويحفظ كائن إعدادات النظام كاملًا، وليس القسم المفتوح فقط.</p>
          </div>
          <div id="gemini-section-tests" role="region" aria-label="اختبارات الاتصال" hidden={openGeminiSection !== 'tests'}>
          <div className="flex flex-wrap gap-2 rounded-2xl border border-[#0f2b46]/10 bg-white p-3">
            <Button onClick={testGeminiText} disabled={testing} variant="outline" className="border-[#c9a227] font-extrabold text-[#a8841a] hover:bg-[#fffaf0]">
              {testing ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Bot className="ml-2 h-4 w-4" />} اختبار Gemini Text
            </Button>
            <Button onClick={testTextAi} disabled={testing} variant="outline" className="border-indigo-300 font-extrabold text-indigo-700 hover:bg-indigo-50">
              {testing ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Bot className="ml-2 h-4 w-4" />} اختبار مزود النصوص الخارجي
            </Button>
            <Button onClick={() => testGeminiLive('SUPERVISOR')} disabled={testing} variant="outline" className="border-emerald-300 font-extrabold text-emerald-700 hover:bg-emerald-50">
              {testing ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Radio className="ml-2 h-4 w-4" />} اختبار Live المشرف
            </Button>
            <Button onClick={() => testGeminiLive('DISCUSSION')} disabled={testing} variant="outline" className="border-emerald-300 font-extrabold text-emerald-700 hover:bg-emerald-50">
              {testing ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Radio className="ml-2 h-4 w-4" />} اختبار Live المناقشة
            </Button>
          </div>
          </div>
          <div className="rounded-xl bg-[#f7edd0]/60 p-3 text-[10px] font-bold leading-relaxed text-[#5c4d1a]">
            إذا ظهر 429 فالمفتاح سليم لكن الحصة انتهت مؤقتاً. Live الحديث يستخدم للمشرف gemini-3.8-live وللمناقشة gemini-3.8-live-extended-thinking. مزودات OpenAI/Claude/GLM تخص النصوص فقط ولا تغيّر الصوت أو Live.
          </div>
        </TabsContent>

        {/* ===== جاهزية الإطلاق ===== */}
        <TabsContent value="launch" className="mt-4 space-y-4">
          <div className="rounded-xl border border-[#0f2b46]/10 bg-white p-3 text-[11px] font-bold leading-relaxed text-slate-600">
            <ShieldCheck className="ml-1 inline h-4 w-4 text-emerald-600" />
            هذه اللوحة قراءة وتشخيص فقط: لا تعدّل البيانات ولا ترفع ملفات. هدفها إعطاء الإدارة صورة سريعة قبل الإطلاق.
            <div className="mt-3 flex flex-wrap gap-2">
              <Button asChild size="sm" variant="outline" className="border-emerald-200 font-black text-emerald-700">
                <a href="/api/admin/monitoring" target="_blank" rel="noreferrer">تقرير الأداء والمراقبة JSON</a>
              </Button>
              <Button asChild size="sm" variant="outline" className="border-purple-200 font-black text-purple-700">
                <a href="/api/admin/launch-quality" target="_blank" rel="noreferrer">فحص جودة الذكاء والسرعة JSON</a>
              </Button>
              <Button asChild size="sm" variant="outline" className="border-blue-200 font-black text-blue-700">
                <a href="/api/health" target="_blank" rel="noreferrer">Health Check عام</a>
              </Button>
            </div>
          </div>
          <div className="rounded-2xl border border-cyan-100 bg-white p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h4 className="text-sm font-black text-[#0f2b46]">نقل الملفات للتخزين الخاص</h4>
                <p className="mt-1 text-[11px] font-bold leading-relaxed text-slate-500">
                  يفحص ملفات القبول والدفع والواجبات والبحث وتسليمات الخدمات، ثم ينقلها للتخزين الخاص على دفعات. التقرير لا يعرض أسماء أو إيميلات أو روابط.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => runPrivateFilesMaintenance('dry-run')} disabled={privateFilesBusy} variant="outline" className="border-cyan-200 font-black text-cyan-700">
                  {privateFilesBusy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Info className="ml-2 h-4 w-4" />}
                  فحص بدون تغيير
                </Button>
                <Button onClick={() => runPrivateFilesMaintenance('execute')} disabled={privateFilesBusy || !privateFilesScanned || privateFilesConfirm.trim() !== 'نعم انقل'} className="bg-cyan-700 font-black text-white hover:bg-cyan-800">
                  {privateFilesBusy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Upload className="ml-2 h-4 w-4" />}
                  تنفيذ النقل
                </Button>
              </div>
            </div>
            <div className="mt-3 grid gap-3 lg:grid-cols-[1fr_220px]">
              <div>
                <Label className="text-[11px] font-black text-slate-600">تأكيد التنفيذ</Label>
                <Input value={privateFilesConfirm} onChange={(e) => setPrivateFilesConfirm(e.target.value)} disabled={privateFilesBusy} placeholder="اكتب: نعم انقل" className="mt-1 font-bold" />
              </div>
              <div className="rounded-xl bg-cyan-50 p-3 text-[11px] font-black text-cyan-900 ring-1 ring-cyan-100">
                <div>الدفعات: {privateFilesProgress.batches}</div>
                <div className="mt-1">السجلات المعالجة: {privateFilesProgress.records}</div>
                <div className="mt-1">الحالة: {privateFilesBusy ? 'قيد التشغيل' : privateFilesReport?.done ? 'مكتمل' : 'جاهز'}</div>
              </div>
            </div>
            {privateFilesReport && (
              <div className="mt-4 overflow-x-auto rounded-2xl border border-slate-100">
                <table className="min-w-full text-right text-[11px] font-bold">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="p-2">النوع</th>
                      <th className="p-2">السجلات</th>
                      <th className="p-2">سينقل/نُقل</th>
                      <th className="p-2">موجود أصلاً</th>
                      <th className="p-2">مفقود</th>
                      <th className="p-2">تحديث storageKey</th>
                      <th className="p-2">IDs المفقودة</th>
                    </tr>
                  </thead>
                  <tbody>
                    {PRIVATE_FILE_TYPE_ORDER.map((source) => {
                      const row = privateFilesReport.byType[source]
                      return (
                        <tr key={source} className="border-t border-slate-100">
                          <td className="p-2 text-[#0f2b46]">{row?.label || source}</td>
                          <td className="p-2">{row?.records || 0}</td>
                          <td className="p-2">{row?.toMigrate || 0}</td>
                          <td className="p-2">{row?.alreadyPrivate || 0}</td>
                          <td className="p-2">{row?.missing || 0}</td>
                          <td className="p-2">{row?.storageKeyUpdates || 0}</td>
                          <td className="max-w-[260px] p-2 font-mono text-[10px]" dir="ltr">{row?.missingIds?.length ? row.missingIds.join(', ') : '—'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
                {privateFilesReport.notes?.length ? (
                  <div className="border-t border-amber-100 bg-amber-50 p-3 text-[11px] font-bold leading-relaxed text-amber-900">
                    {privateFilesReport.notes.map((note, index) => <div key={index}>• {note}</div>)}
                  </div>
                ) : null}
              </div>
            )}
          </div>
          <div className="rounded-2xl border border-[#0f2b46]/10 bg-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h4 className="text-sm font-black text-[#0f2b46]">النسخ الاحتياطي الدوري</h4>
                <p className="mt-1 text-[11px] font-bold leading-relaxed text-slate-500">
                  نسخة مشفرة ومضغوطة من صفوف قاعدة البيانات عبر Vercel Cron، محفوظة في R2/S3 عند ضبط التخزين. لا تتضمن ملفات الكتب أو الفيديو أو المرفقات المخزنة في R2/S3؛ هذه تحتاج نسخة ملفات مستقلة. النسخ اليدوي قد يستغرق دقيقة حسب حجم البيانات.
                </p>
              </div>
              <Button onClick={runBackup} disabled={backupBusy} className="bg-[#0f2b46] font-black text-[#f5f0e1] hover:bg-[#12365c]">
                {backupBusy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <ShieldCheck className="ml-2 h-4 w-4" />}
                تشغيل نسخة الآن
              </Button>
            </div>
            <div className="mt-4 grid gap-2 sm:grid-cols-4">
              <div className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-100">
                <p className="text-[10px] font-bold text-slate-500">سر التشغيل</p>
                <Badge className={backupStatus?.configured.secretConfigured ? 'mt-1 bg-emerald-100 text-emerald-700' : 'mt-1 bg-red-100 text-red-700'}>{backupStatus?.configured.secretConfigured ? 'مضبوط' : 'غير مضبوط'}</Badge>
              </div>
              <div className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-100">
                <p className="text-[10px] font-bold text-slate-500">التخزين الخارجي</p>
                <Badge className={backupStatus?.configured.storageConfigured ? 'mt-1 bg-emerald-100 text-emerald-700' : 'mt-1 bg-amber-100 text-amber-700'}>{backupStatus?.configured.storageConfigured ? 'R2/S3' : backupStatus?.configured.localFallbackAllowed ? 'محلي مؤقت' : 'غير مضبوط'}</Badge>
              </div>
              <div className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-100">
                <p className="text-[10px] font-bold text-slate-500">الجداول</p>
                <p className="mt-1 font-black text-[#0f2b46]">{backupStatus?.configured.tableCount || 0}</p>
              </div>
              <div className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-100">
                <p className="text-[10px] font-bold text-slate-500">الجلسات</p>
                <Badge className={backupStatus?.configured.includeSessions ? 'mt-1 bg-amber-100 text-amber-700' : 'mt-1 bg-slate-200 text-slate-600'}>{backupStatus?.configured.includeSessions ? 'مضمنة' : 'مستبعدة افتراضياً'}</Badge>
              </div>
            </div>
            {lastBackup && (
              <div className="mt-3 rounded-xl border border-emerald-100 bg-emerald-50 p-3 text-[11px] font-bold leading-relaxed text-emerald-800">
                آخر نسخة الآن: {lastBackup.fileName} · {(lastBackup.storage.size / 1024 / 1024).toFixed(2)} MB · SHA256: <span className="font-mono" dir="ltr">{lastBackup.checksum.sha256.slice(0, 16)}…</span>
                <div className="mt-2 break-all rounded-lg bg-white/70 p-2 font-mono text-[10px] text-emerald-900" dir="ltr">{lastBackup.storage.key}</div>
                {['ProgramExam', 'ProgramQuestion', 'QuestionBankItem', 'Exam', 'Question'].some((key) => typeof lastBackup.counts?.[key] === 'number') && (
                  <div className="mt-2 grid gap-1 sm:grid-cols-2 lg:grid-cols-5">
                    {[
                      ['ProgramExam', 'امتحانات البرامج'],
                      ['ProgramQuestion', 'أسئلة امتحانات البرامج'],
                      ['QuestionBankItem', 'بنك الأسئلة'],
                      ['Exam', 'امتحانات الوحدات'],
                      ['Question', 'أسئلة الوحدات'],
                    ].map(([key, label]) => (
                      <div key={key} className="rounded-lg bg-white/80 px-2 py-1 text-center text-[10px] text-emerald-900">
                        <div>{label}</div>
                        <div className="font-mono text-xs" dir="ltr">{lastBackup.counts?.[key] ?? 0}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div className="mt-4 rounded-2xl border border-amber-100 bg-amber-50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h5 className="text-xs font-black text-amber-900">فحص أو استيراد نسخة احتياطية مشفرة</h5>
                  <p className="mt-1 text-[11px] font-bold leading-relaxed text-amber-800">
                    هذه نسخة صفوف قاعدة البيانات فقط، وليست نسخة الملفات المخزنة خارجيًا. الفحص قراءة فقط؛ الاستعادة لا تعمل على قاعدة الإنتاج ولا تدعم الدمج أو skipDuplicates. تتطلب قاعدة اختبار معزولة وفارغة ونسخةً كاملةً متوافقة، وإلا ترفض العملية.
                  </p>
                </div>
                <Badge className={backupStatus?.configured.encryptionConfigured ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'}>
                  {backupStatus?.configured.encryptionConfigured ? 'التشفير مضبوط' : 'مفتاح التشفير غير مضبوط'}
                </Badge>
              </div>
              <div className="mt-3 grid gap-3 lg:grid-cols-[1fr_160px_180px]">
                <div>
                  <Label className="text-[11px] font-black text-amber-900">storage.key</Label>
                  <Input value={restoreKey} onChange={(e) => setRestoreKey(e.target.value)} placeholder="backups/db/2026-.../aact-db-backup....jsonl.gz.enc" className="mt-1 rounded-xl bg-white font-mono text-xs" dir="ltr" />
                </div>
                <div>
                  <Label className="text-[11px] font-black text-amber-900">تأكيد الاستيراد</Label>
                  <Input value={restoreConfirm} onChange={(e) => setRestoreConfirm(e.target.value)} placeholder="RESTORE" className="mt-1 rounded-xl bg-white font-mono text-xs" dir="ltr" />
                </div>
                <div className="flex items-end gap-2">
                  <Button type="button" onClick={inspectBackup} disabled={restoreBusy || !restoreKey.trim()} variant="outline" className="flex-1 border-amber-300 bg-white font-black text-amber-800">
                    {restoreBusy ? <Loader2 className="ml-1 h-4 w-4 animate-spin" /> : <Info className="ml-1 h-4 w-4" />}
                    فحص
                  </Button>
                  <Button type="button" onClick={restoreBackup} disabled={restoreBusy || restoreConfirm.trim() !== 'RESTORE' || !backupStatus?.configured.isolatedRestoreEnabled} className="flex-1 bg-red-700 font-black text-white hover:bg-red-800">
                    استيراد
                  </Button>
                </div>
              </div>
              {restorePreview && (
                <div className="mt-3 rounded-xl border border-amber-100 bg-white p-3 text-[11px] font-bold leading-relaxed text-slate-600">
                  {restorePreview.integrity && (
                    <div className={restorePreview.integrity.valid
                      ? 'mb-3 rounded-lg bg-emerald-50 p-2 text-emerald-800'
                      : 'mb-3 rounded-lg bg-red-50 p-2 text-red-800'}>
                      {restorePreview.integrity.valid
                        ? `فحص التغطية سليم: ${restorePreview.integrity.includedTables}/${restorePreview.integrity.expectedTables} جدول، وكل أعداد الصفوف متطابقة.`
                        : `هذه النسخة ليست صالحة للاستعادة الشاملة: ${restorePreview.integrity.missingTables.length} جدول ناقص. ${restorePreview.integrity.errors.join('، ')}`}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>وضع العملية: <b>{restorePreview.mode === 'restore' ? 'استيراد' : 'فحص فقط'}</b></span>
                    <span>{restorePreview.tables?.length || restorePreview.results?.length || 0} جدول</span>
                  </div>
                  {!!restorePreview.tables?.length && (
                    <div className="mt-2 grid max-h-48 gap-1 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
                      {restorePreview.tables.map((table) => (
                        <div key={table.name} className="rounded-lg bg-slate-50 px-2 py-1">
                          <span className="font-mono text-[10px]" dir="ltr">{table.name}</span> · {table.rows ?? 0}
                        </div>
                      ))}
                    </div>
                  )}
                  {!!restorePreview.results?.length && (
                    <div className="mt-2 grid max-h-48 gap-1 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
                      {restorePreview.results.slice(0, 24).map((table) => (
                        <div key={table.table} className={table.error ? 'rounded-lg bg-red-50 px-2 py-1 text-red-700' : 'rounded-lg bg-emerald-50 px-2 py-1 text-emerald-700'}>
                          <span className="font-mono text-[10px]" dir="ltr">{table.table}</span> · {table.processed}/{table.rows}{table.error ? ' · خطأ' : ''}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
            {!!backupStatus?.recent?.length && (
              <div className="mt-3 overflow-hidden rounded-xl border border-slate-100">
                {backupStatus.recent.slice(0, 5).map((b) => (
                  <div key={b.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-50 px-3 py-2 text-[10px] font-bold text-slate-500 last:border-0">
                    <span className={b.action === 'DB_BACKUP_SUCCESS' ? 'text-emerald-700' : b.action === 'DB_BACKUP_PARTIAL' ? 'text-amber-700' : 'text-red-700'}>{b.action}</span>
                    <span dir="ltr" className="font-mono">{b.entityId || '—'}</span>
                    <span>{new Date(b.createdAt).toLocaleString('ar-EG')}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {(data.launchReadiness || []).map((item) => (
              <div key={item.id} className={`rounded-2xl border p-4 ${item.status === 'ok' ? 'border-emerald-100 bg-emerald-50' : item.status === 'error' ? 'border-red-100 bg-red-50' : 'border-amber-100 bg-amber-50'}`}>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h4 className="text-xs font-black text-[#0f2b46]">{item.label}</h4>
                  <Badge className={item.status === 'ok' ? 'bg-emerald-100 text-emerald-700' : item.status === 'error' ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-700'}>
                    {item.status === 'ok' ? 'جاهز' : item.status === 'error' ? 'خطأ' : 'تنبيه'}
                  </Badge>
                </div>
                <p className="text-[11px] font-bold leading-relaxed text-slate-600">{item.detail}</p>
              </div>
            ))}
          </div>
          {(!data.launchReadiness || data.launchReadiness.length === 0) && (
            <div className="rounded-xl bg-slate-50 p-6 text-center text-xs font-bold text-slate-400">لا توجد بيانات جاهزية حالياً.</div>
          )}
          <div className="rounded-xl bg-[#f7edd0]/60 p-3 text-[10px] font-bold leading-relaxed text-[#5c4d1a]">
            التخزين R2 له تقرير سلامة مستقل موجود في لوحة الإدارة، لذلك لم يتم تكرار فحصه هنا. راجع تقرير سلامة التخزين عند تحديث الكتب أو الملفات الكبيرة.
          </div>
        </TabsContent>

        {/* ===== الوكيل الذكي المفتوح المصدر ===== */}
        <TabsContent value="agent" className="mt-4 space-y-4">
          <div className="rounded-xl border border-[#c9a227]/30 bg-[#fffaf0] p-4 text-[11px] font-bold leading-relaxed text-[#5c4d1a]">
            <Bot className="ml-1 inline h-4 w-4 text-[#a8841a]" />
            هذا هو عقل الوكيل الذكي المتكامل للمنصة. إذا ضبطت نموذجاً مفتوح المصدر محلياً عبر Ollama أو أي OpenAI-compatible endpoint فسيستخدمه الوكيل أولاً، ويظل المشرف الذكي الأكاديمي شخصية داخل هذا الوكيل. إذا لم تضبطه، يرجع النظام إلى Gemini/الاحتياطات الحالية.
          </div>

          <div className="grid gap-3 rounded-2xl border border-[#0f2b46]/10 bg-white p-4 text-xs font-bold sm:grid-cols-4">
            <div className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-100">
              <p className="text-[10px] text-slate-500">حالة الوكيل المحلي</p>
              <p className={agentDiag?.enabled ? 'mt-1 font-black text-emerald-700' : 'mt-1 font-black text-amber-700'}>{agentDiag?.enabled ? 'مفعل ويستخدم نموذجاً مفتوح المصدر' : 'غير مفعل — يستخدم Gemini/الاحتياطي'}</p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-100">
              <p className="text-[10px] text-slate-500">مصدر الإعداد</p>
              <p className="mt-1 font-black text-[#0f2b46]">{agentSourceLabel}</p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-100">
              <p className="text-[10px] text-slate-500">النموذج</p>
              <p className="mt-1 truncate font-mono text-[11px] font-black text-[#a8841a]" dir="ltr">{agentDiag?.model || '—'}</p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-100">
              <p className="text-[10px] text-slate-500">Endpoint</p>
              <p className="mt-1 truncate font-mono text-[10px] font-bold text-slate-500" dir="ltr">{agentDiag?.baseUrl || '—'}</p>
            </div>
          </div>

          <div className="grid gap-3 rounded-2xl border border-[#0f2b46]/10 bg-[#f8fafc] p-4 sm:grid-cols-2">
            {SelectF('AI_AGENT_PROVIDER', 'محرك الوكيل الرئيسي', [
              { value: 'AUTO', label: 'AUTO — استخدم المحلي إن وجد وإلا Gemini' },
              { value: 'LOCAL_OPENAI', label: 'LOCAL_OPENAI — نموذج مفتوح المصدر محلي/ذاتي' },
              { value: 'GEMINI', label: 'GEMINI — تعطيل المحلي واستخدام Gemini' },
            ], 'للتشغيل المجاني اضبط LOCAL_OPENAI مع Ollama أو LM Studio أو vLLM.')}
            {F('AI_AGENT_MODEL', 'اسم نموذج الوكيل المحلي', 'qwen2.5:7b-instruct', 'text', 'مثال Ollama: qwen2.5:7b-instruct أو llama3.1:8b-instruct أو mistral:7b')}
            {F('AI_AGENT_BASE_URL', 'رابط خادم النموذج OpenAI-compatible', 'http://localhost:11434/v1', 'text', 'على Vercel لا يمكن استخدام localhost؛ يجب أن يكون رابط VPS/خادم عام آمن يشغل Ollama أو vLLM.')}
            {F('AI_AGENT_API_KEY', 'API Key اختياري للوكيل المحلي', data.secretsSet.AI_AGENT_API_KEY ? 'محفوظ — اكتب جديداً للتغيير' : 'اتركه فارغاً مع Ollama غالباً', 'password', 'مع Ollama غالباً أي قيمة مثل ollama تكفي؛ مع vLLM/خادم محمي ضع المفتاح هنا.')}
          </div>

          <div className="flex flex-wrap gap-2">
            <Button onClick={save} disabled={saving} className="bg-[#0f2b46] font-extrabold text-[#f5f0e1] hover:bg-[#12365c]">
              {saving ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Save className="ml-2 h-4 w-4" />} حفظ إعدادات الوكيل
            </Button>
            <Button onClick={testLocalAgent} disabled={testing} variant="outline" className="border-[#c9a227] font-extrabold text-[#a8841a] hover:bg-[#fffaf0]">
              {testing ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Bot className="ml-2 h-4 w-4" />} اختبار الوكيل المحلي
            </Button>
          </div>

          <div className="rounded-xl bg-slate-50 p-3 text-[10px] font-bold leading-relaxed text-slate-500">
            لتشغيل مجاني فعلياً تحتاج خادماً أو جهازاً يبقى متصلاً بالإنترنت ويشغل النموذج. المشاريع المفتوحة المصدر مجانية ككود، لكن التشغيل على آلاف الطلاب يحتاج موارد CPU/GPU وذاكرة واتصال مستقر.
          </div>
        </TabsContent>

        {/* ===== TURN ===== */}
        <TabsContent value="turn" className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#0f2b46]/10 bg-white p-3 text-[11px] font-bold leading-relaxed text-slate-600">
            <Network className="h-4 w-4 text-[#a8841a]" />
            خادم TURN يضمن اتصال الفيديو كونفرنس عبر شبكات NAT الصارمة وشركات الاتصالات وشبكات الجامعات: عندما يتعذر الاتصال المباشر (P2P) بين الطالب واللجنة تتوسط خوادمك البث بالفيديو والصوت. التوصية: نشر coturn على VPS عام (دليل جاهز في docs/turn-setup.md داخل المشروع).
          </div>
          <div className="grid gap-3 rounded-2xl border border-[#0f2b46]/10 bg-[#f8fafc] p-4 sm:grid-cols-2">
            {F('TURN_URL', 'عنوان خادم TURN (UDP)', 'turn:turn.aact.academy:3478', 'text', 'يبدأ بـ turn: ويشمل المنفذ — يُدخل تلقائياً في ICE Servers')}
            {F('TURN_TCP_URL', 'عنوان TURN احتياطي TCP/TLS', 'turns:turn.aact.academy:5349?transport=tcp', 'text', 'للشبكات التي تحجب UDP — يبدأ بـ turns: للـ TLS')}
            {F('TURN_USERNAME', 'اسم المستخدم', 'aact')}
            {F('TURN_CREDENTIAL', 'كلمة المرور', data.secretsSet.TURN_CREDENTIAL ? 'محفوظة — اكتب جديدة للتغيير' : '', 'password', 'نفس بيانات coturn (lt-cred-mech)')}
            {F('STUN_URLS', 'خوادم STUN (مفصولة بفواصل)', 'stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302', 'text', 'اكتشف العنوان العام — تُستخدم دائماً قبل TURN')}
          </div>
          <div className="flex min-w-0 flex-col items-stretch gap-3 lg:flex-row lg:flex-wrap lg:items-center lg:justify-between">
            <Badge className={`max-w-full whitespace-normal text-right leading-relaxed [overflow-wrap:anywhere] ${data.turnConfigured ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>
              {data.turnConfigured ? 'TURN مهيأ — اتصال مضمون عبر أي شبكة' : 'بدون TURN — الاتصال المباشر P2P عبر STUN فقط'}
            </Badge>
            <Button onClick={save} disabled={saving} className="h-auto min-h-11 w-full max-w-full shrink-0 whitespace-normal bg-[#0f2b46] font-extrabold text-[#f5f0e1] hover:bg-[#12365c] lg:w-auto">
              {saving ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Save className="ml-2 h-4 w-4" />} حفظ إعدادات TURN
            </Button>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  )
}

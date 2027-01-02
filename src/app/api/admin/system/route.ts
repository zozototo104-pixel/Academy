import { NextRequest, NextResponse as UnsafeNextResponse } from 'next/server'
import { randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { audit } from '@/lib/notify'
import { sendEmail, getSmtpConfig, emailTemplate } from '@/lib/mailer'
import { ensureGeminiKey, hasGemini, invalidateGeminiKeyCache, normalizeGeminiModelName, geminiActiveLiveModel, isValidGeminiLiveModel, geminiApiKey, isQuotaError, isAuthError, isModelUnavailableError, isInvalidArgumentError, geminiKeyDiagnostics, geminiTestConnection } from '@/lib/gemini'
import { localAgentDiagnostics, testLocalAgentConnection } from '@/lib/open-source-llm'
import { getGatewayConfig, paymentDiagnostics } from '@/lib/payments'
import { textAiInventorySnapshot, assertPublicCustomTextAiUrl, forgetCustomTextAiProviderRuntimeState, CUSTOM_AI_PROVIDERS_SETTING, CUSTOM_AI_PROVIDER_REFERENCE_KEYS, customTextAiKeySetting, isCustomTextAiProviderId, parseCustomTextAiProviders, settingsAfterCustomTextAiProviderDeletion, refreshCustomTextAiFreeModels, refreshDiscoveryForProvider, clearTextAiRouterState, textAiCheckAllModelHealth, textAiDiagnostics, textAiDiscoveredModelsForProvider, textAiFreeModelsForProvider, textAiModelHealthSnapshot, textAiRouterStateSnapshot, textAiTestConnection } from '@/lib/text-ai'
import { clearSecretCache, decryptSecret, encryptSecret, hasSecretEncryptionKey, isEncryptedSecret, isMaskedSecret, isSecretKeyName, redactDeep, redactSecrets, secretLast4 } from '@/lib/secret-crypto'
import { AI_AUTO_MODE_TRANSITIONS_KEY, autoRankingKey, isAutoModeEnabled, parseAutoRanking, parseAutoModeTransitions, recordAutoModeTransition } from '@/lib/ai-auto-mode'

const NextResponse = {
  json: (body: unknown, init?: ResponseInit) => UnsafeNextResponse.json(redactDeep(body), init),
}

const SYSTEM_KEYS = [
  'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'SMTP_NAME', 'SMTP_ENABLED',
  'RESEND_API_KEY', 'MAIL_FROM', 'RESEND_FROM',
  'PAYMENT_MODE', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET',
  'PAYPAL_CLIENT_ID', 'PAYPAL_SECRET', 'PAYPAL_API_BASE',
  'USDT_WALLET_ADDRESS', 'USDT_BINANCE_PAY_USER_ID', 'USDT_BINANCE_PAY_QR_IMAGE_URL', 'USDT_NETWORK', 'USDT_PAYMENT_INSTRUCTIONS',
  'TURN_URL', 'TURN_TCP_URL', 'TURN_USERNAME', 'TURN_CREDENTIAL', 'STUN_URLS',
  'CAMPUS_GEMINI_LIVE_PAID_API_KEY', 'CAMPUS_GEMINI_LIVE_ENABLED', 'CAMPUS_GEMINI_LIVE_SESSION_MINUTES', 'CAMPUS_GEMINI_LIVE_ADMIN_SESSION_MINUTES',
  'GEMINI_API_KEY', 'GEMINI_API_KEYS', 'GEMINI_TEXT_MODEL', 'GEMINI_TTS_MODEL', 'GEMINI_LIVE_MODEL', 'GEMINI_SUPERVISOR_LIVE_MODEL', 'GEMINI_DISCUSSION_LIVE_MODEL', 'GEMINI_DISCUSSION_THINKING_LEVEL', 'GEMINI_TTS_VOICE',
  'TAVILY_API_KEY',
  'COMPREHENSIVE_EXAM_WHATSAPP_TEMPLATE', 'COMPREHENSIVE_EXAM_WHATSAPP_LANGUAGE', 'COMPREHENSIVE_EXAM_WHATSAPP_WABA_ID',
  'AI_KNOWLEDGE_REPAIR_PROVIDER', 'AI_KNOWLEDGE_REPAIR_MODEL', 'AI_KNOWLEDGE_REPAIR_INTERVAL_SECONDS', 'AI_KNOWLEDGE_REPAIR_CALLS_PER_RUN',
  'AI_TEXT_PROVIDER', 'AI_ROUTER_POLICY', 'AI_ROUTER_POLICY_SOURCE', 'AI_POLICY_RANK_BY', 'AI_FAMILY_QUALITY_ORDER', 'AI_FAMILY_COST_ORDER', 'AI_PROVIDER_TIERS', 'AI_PAID_FIRST', 'AI_ROUTER_ALLOW_PUBLIC_GATEWAYS', 'AI_ACADEMIC_ALLOWLIST', 'AI_ACADEMIC_ALLOWLIST_STRICT', 'AI_VERIFIER_PREFERRED', 'AI_VERIFIER_STRICT', 'AI_STICKY_ON_SUCCESS', 'AI_ROUTER_COOLDOWN_MINUTES', 'AI_PROVIDER_FALLBACK_ORDER', 'AI_PROVIDER_FALLBACK_ORDER_ENABLED',
  'AI_AUTO_MODE_ENABLED', 'AI_AUTO_MODE_CONFIG',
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
  'ALBORIHI_API_KEY', 'ALBORIHI_API_KEYS', 'ALBORIHI_TEXT_MODEL', 'ALBORIHI_BASE_URL',
  'MISTRAL_API_KEY', 'MISTRAL_API_KEYS', 'MISTRAL_TEXT_MODEL', 'MISTRAL_BASE_URL',
  'CLOUDFLARE_API_KEY', 'CLOUDFLARE_API_KEYS', 'CLOUDFLARE_TEXT_MODEL', 'CLOUDFLARE_BASE_URL',
  'APINEX_API_KEY', 'APINEX_API_KEYS', 'APINEX_TEXT_MODEL', 'APINEX_BASE_URL',
  'OXION_API_KEY', 'OXION_API_KEYS', 'OXION_TEXT_MODEL', 'OXION_BASE_URL',
  'OPENAI_COMPAT_API_KEY', 'OPENAI_COMPAT_API_KEYS', 'OPENAI_COMPAT_TEXT_MODEL', 'OPENAI_COMPAT_BASE_URL',
  'AI_AGENT_PROVIDER', 'AI_AGENT_BASE_URL', 'AI_AGENT_MODEL', 'AI_AGENT_API_KEY',
]

const SECRET_KEYS = new Set([
  'SMTP_PASS', 'RESEND_API_KEY', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'PAYPAL_SECRET',
  'GEMINI_API_KEY', 'GEMINI_API_KEYS',
  'TAVILY_API_KEY',
  'OPENAI_API_KEY', 'OPENAI_API_KEYS',
  'ANTHROPIC_API_KEY', 'ANTHROPIC_API_KEYS',
  'ZAI_API_KEY', 'ZAI_API_KEYS',
  'GROQ_API_KEY', 'GROQ_API_KEYS',
  'OPENROUTER_API_KEY', 'OPENROUTER_API_KEYS',
  'DEEPINFRA_API_KEY', 'DEEPINFRA_API_KEYS',
  'TOGETHER_API_KEY', 'TOGETHER_API_KEYS',
  'UNOROUTER_API_KEY', 'UNOROUTER_API_KEYS',
  'RELAYROUTER_API_KEY', 'RELAYROUTER_API_KEYS',
  'TOPTOOLS_API_KEY', 'TOPTOOLS_API_KEYS',
  'ALBORIHI_API_KEY', 'ALBORIHI_API_KEYS',
  'MISTRAL_API_KEY', 'MISTRAL_API_KEYS',
  'CLOUDFLARE_API_KEY', 'CLOUDFLARE_API_KEYS',
  'APINEX_API_KEY', 'APINEX_API_KEYS',
  'OXION_API_KEY', 'OXION_API_KEYS',
  'OPENAI_COMPAT_API_KEY', 'OPENAI_COMPAT_API_KEYS',
  'AI_AGENT_API_KEY',
])

function mask(v: string): string {
  if (!v) return ''
  if (v.length <= 6) return '••••••'
  return `${v.slice(0, 3)}••••••${v.slice(-3)}`
}

function settingSecretMeta(key: string, value: string | undefined, envValue = '') {
  const stored = String(value || '')
  const encrypted = isEncryptedSecret(stored)
  const source = stored ? 'settings' : envValue ? 'env' : 'none'
  let last4 = secretLast4(envValue)
  if (stored) {
    try { last4 = secretLast4(encrypted ? decryptSecret(stored) : stored) } catch { last4 = '' }
  }
  return { hasValue: !!(stored || envValue), last4, encrypted, source }
}

function shouldEncryptSystemKey(key: string) {
  return SECRET_KEYS.has(key) || isSecretKeyName(key)
}

const TEXT_AI_MODEL_SETTING_PROVIDERS = new Set(['GEMINI', 'UNOROUTER', 'OPENROUTER', 'TOPTOOLS', 'ALBORIHI', 'OPENAI', 'ANTHROPIC', 'ZAI', 'GROQ', 'RELAYROUTER', 'DEEPINFRA', 'TOGETHER', 'OPENAI_COMPAT'])

function isValidTextAiProviderModelSettingItem(item: string, addedIds: string[] = []): boolean {
  const [provider, model] = item.split(/:(.+)/).filter(Boolean)
  return !!(provider && model && (TEXT_AI_MODEL_SETTING_PROVIDERS.has(provider.toUpperCase()) || addedIds.includes(provider.toUpperCase())) && /^[A-Z0-9_]+:[a-z0-9][a-z0-9_.\/:\-]{1,180}$/i.test(item) && !/(^|:)auto$/i.test(item))
}

function sanitizeTextAiProviderTiers(value: string, addedIds: string[] = []): string | null {
  const items = value.split(',').map((item) => item.trim()).filter(Boolean)
  for (const item of items) {
    const parts = item.split(':')
    const provider = (parts[0] || '').trim().toUpperCase()
    const tier = (parts[1] || '').trim().toUpperCase()
    if (parts.length !== 2 || !(TEXT_AI_MODEL_SETTING_PROVIDERS.has(provider) || addedIds.includes(provider)) || (tier !== 'PAID' && tier !== 'FREE')) return null
  }
  return items.map((item) => {
    const [provider, tier] = item.split(':')
    return `${provider.trim().toUpperCase()}:${tier.trim().toUpperCase()}`
  }).join(',')
}

function sanitizeFamilyOrder(value: string): string {
  const allowed = new Set(['claude', 'gpt', 'gemini', 'deepseek', 'qwen', 'kimi', 'glm', 'grok', 'gpt-oss', 'llama', 'other'])
  const seen = new Set<string>()
  const items: string[] = []
  for (const raw of value.split(',')) {
    const item = raw.trim().toLowerCase()
    if (!item || !allowed.has(item) || seen.has(item)) continue
    seen.add(item)
    items.push(item)
  }
  return items.join(',')
}

// «ترتيب المزودات الاحتياطية» (2026-10-30): قائمة يدوية بترتيب المزودين كما
// رتّبها الأدمن؛ تُحفظ كما هي بعد إسقاط الأسماء غير المعروفة والمكررات.
function sanitizeProviderOrder(value: string, addedIds: string[] = []): string {
  const allowed = new Set(['GEMINI', 'OPENAI', 'ANTHROPIC', 'ZAI', 'GROQ', 'OPENROUTER', 'DEEPINFRA', 'TOGETHER', 'UNOROUTER', 'RELAYROUTER', 'TOPTOOLS', 'OPENAI_COMPAT', 'ALBORIHI', 'MISTRAL', 'CLOUDFLARE', 'APINEX', 'OXION', ...addedIds])
  const seen = new Set<string>()
  const items: string[] = []
  for (const raw of value.split(',')) {
    const item = raw.trim().toUpperCase()
    if (!item || !allowed.has(item) || seen.has(item)) continue
    seen.add(item)
    items.push(item)
  }
  return items.join(',')
}

// Read and write the registry together so simultaneous admin requests cannot
// silently replace each other's provider changes.
async function mutateCustomTextAiProviders<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await db.$transaction(work, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
    } catch (error: any) {
      if (!['P2034', 'P2002'].includes(String(error?.code || '')) || attempt === 3) throw error
      await new Promise((resolve) => setTimeout(resolve, 20 * (attempt + 1)))
    }
  }
  throw new Error('CUSTOM_PROVIDER_RETRY_EXHAUSTED')
}

async function adminCustomTextAiProviders() {
  const row = await db.setting.findUnique({ where: { key: CUSTOM_AI_PROVIDERS_SETTING } })
  const providers = parseCustomTextAiProviders(row?.value || '')
  const secrets = providers.length
    ? await db.setting.findMany({ where: { key: { in: providers.map((item) => customTextAiKeySetting(item.id)) } }, select: { key: true } })
    : []
  const secretKeys = new Set(secrets.map((item) => item.key))
  return providers.map((item) => ({ ...item, hasKey: secretKeys.has(customTextAiKeySetting(item.id)) }))
}

// GET /api/admin/system — إعدادات النظام: البريد + الدفع + TURN (الأسرار مقنعة) + سجل البريد
export async function GET() {
  try {
    await requireAdmin()
    const rows = await db.setting.findMany({ where: { key: { in: SYSTEM_KEYS } } })
    const values: Record<string, string> = {}
    for (const k of SYSTEM_KEYS) values[k] = ''
    const rowMap = Object.fromEntries(rows.map((row) => [row.key, row.value] as const))
    for (const r of rows) values[r.key] = shouldEncryptSystemKey(r.key) ? mask(r.value) : r.value
    const secretMeta = Object.fromEntries(SYSTEM_KEYS.filter(shouldEncryptSystemKey).map((key) => [key, settingSecretMeta(key, rowMap[key], process.env[key] || '')]))
    const unencryptedSecretKeys = SYSTEM_KEYS.filter((key) => shouldEncryptSystemKey(key) && rowMap[key] && !isEncryptedSecret(rowMap[key]))
    const customProviders = await adminCustomTextAiProviders()
    const smtp = await getSmtpConfig()
    const emails = await db.emailLog.findMany({ orderBy: { createdAt: 'desc' }, take: 50 })
    const gemini = await geminiKeyDiagnostics()
    const textAi = await textAiDiagnostics()
    textAi.message = redactSecrets(textAi.message)
    const agent = await localAgentDiagnostics()
    const payment = paymentDiagnostics(await getGatewayConfig())
    const resendKeyRow = await db.setting.findUnique({ where: { key: 'RESEND_API_KEY' } }).catch(() => null)
    const mailFromRow = await db.setting.findUnique({ where: { key: 'MAIL_FROM' } }).catch(() => null)
    const resendFromRow = await db.setting.findUnique({ where: { key: 'RESEND_FROM' } }).catch(() => null)
    const resendConfigured = !!((resendKeyRow?.value || process.env.RESEND_API_KEY) && (mailFromRow?.value || resendFromRow?.value || process.env.MAIL_FROM || process.env.RESEND_FROM))
    const appUrlConfigured = !!(process.env.NEXT_PUBLIC_APP_URL || process.env.NEXTAUTH_URL)
    const objectStorageConfigured = !!(
      process.env.AACT_S3_ENDPOINT &&
      process.env.AACT_S3_BUCKET &&
      process.env.AACT_S3_ACCESS_KEY_ID &&
      process.env.AACT_S3_SECRET_ACCESS_KEY
    )
    const launchReadiness = [
      { id: 'database', label: 'قاعدة البيانات', status: 'ok', detail: 'الاتصال بقاعدة البيانات يعمل وتم تحميل الإعدادات.' },
      { id: 'storage', label: 'التخزين الخارجي R2/S3', status: objectStorageConfigured ? 'ok' : 'warn', detail: objectStorageConfigured ? 'التخزين الخارجي مضبوط لحفظ مرفقات الطلبات والمخرجات خارج قاعدة البيانات.' : 'التخزين الخارجي غير مكتمل؛ اضبط AACT_S3_ENDPOINT و AACT_S3_BUCKET و AACT_S3_ACCESS_KEY_ID و AACT_S3_SECRET_ACCESS_KEY.' },
      { id: 'mail', label: 'Resend / البريد', status: resendConfigured || smtp.enabled ? 'ok' : 'warn', detail: resendConfigured ? 'Resend مضبوط لإرسال الإشعارات.' : smtp.enabled ? 'SMTP مضبوط كبديل لإرسال الإشعارات.' : 'الإشعارات البريدية غير مفعلة بعد؛ اضبط RESEND_API_KEY و MAIL_FROM أو SMTP.' },
      { id: 'payment', label: 'الدفع الإلكتروني واليدوي', status: payment.trueGatewayCount > 0 ? 'ok' : payment.usdtConfigured ? 'warn' : payment.errors.length > 0 ? 'error' : 'warn', detail: payment.trueGatewayCount > 0 ? `بوابات الدفع الحقيقية المفعلة: ${payment.trueGatewayCount}.` : payment.usdtConfigured ? `لا توجد بوابة إلكترونية live، لكن دفع USDT اليدوي مضبوط على شبكة ${payment.usdtNetwork || 'TRC20'} وينتظر تأكيد الإدارة.` : payment.errors[0] || 'لا توجد بوابة دفع حقيقية مفعلة حالياً؛ Stripe/PayPal بحاجة لإعداد live أو فعّل USDT/الدفع المباشر يدوياً.' },
      { id: 'gemini', label: 'Gemini / الذكاء الاصطناعي', status: gemini.source === 'none' && !textAi.externalConfigured ? 'warn' : 'ok', detail: textAi.externalConfigured ? `${textAi.message} — Gemini يبقى للصوت/Live أو كاحتياط.` : gemini.source === 'none' ? 'مفتاح Gemini غير موجود؛ وظائف الذكاء الاصطناعي ستكون محدودة.' : `مفتاح Gemini مستخدم من ${gemini.source === 'db' ? 'لوحة الإدارة' : 'Vercel'}.` },
      { id: 'turn', label: 'TURN للفيديو', status: !!(values.TURN_URL && (values.TURN_USERNAME || process.env.TURN_USERNAME)) ? 'ok' : 'warn', detail: values.TURN_URL ? 'TURN مضبوط جزئياً؛ تأكد من اسم المستخدم وكلمة المرور.' : 'TURN غير مضبوط؛ الفيديو يعتمد على STUN/P2P فقط.' },
      { id: 'app-url', label: 'رابط التطبيق', status: appUrlConfigured ? 'ok' : 'warn', detail: appUrlConfigured ? 'رابط التطبيق مضبوط في البيئة.' : 'اضبط NEXT_PUBLIC_APP_URL في Vercel قبل الإطلاق.' },
    ]
    return NextResponse.json({
      values,
      secretMeta,
      secretsEncryption: { configured: hasSecretEncryptionKey(), unencryptedKeys: unencryptedSecretKeys },
      secretsSet: {
        SMTP_PASS: !!(await db.setting.findUnique({ where: { key: 'SMTP_PASS' } }))?.value,
        RESEND_API_KEY: !!(await db.setting.findUnique({ where: { key: 'RESEND_API_KEY' } }))?.value,
        STRIPE_SECRET_KEY: !!(await db.setting.findUnique({ where: { key: 'STRIPE_SECRET_KEY' } }))?.value,
        STRIPE_WEBHOOK_SECRET: !!(await db.setting.findUnique({ where: { key: 'STRIPE_WEBHOOK_SECRET' } }))?.value,
        PAYPAL_SECRET: !!(await db.setting.findUnique({ where: { key: 'PAYPAL_SECRET' } }))?.value,
        TURN_CREDENTIAL: !!(await db.setting.findUnique({ where: { key: 'TURN_CREDENTIAL' } }))?.value,
        GEMINI_API_KEY: !!(await db.setting.findUnique({ where: { key: 'GEMINI_API_KEY' } }))?.value,
        GEMINI_API_KEYS: !!(await db.setting.findUnique({ where: { key: 'GEMINI_API_KEYS' } }))?.value,
        TAVILY_API_KEY: !!(await db.setting.findUnique({ where: { key: 'TAVILY_API_KEY' } }))?.value,
        OPENAI_API_KEY: !!(await db.setting.findUnique({ where: { key: 'OPENAI_API_KEY' } }))?.value,
        OPENAI_API_KEYS: !!(await db.setting.findUnique({ where: { key: 'OPENAI_API_KEYS' } }))?.value,
        ANTHROPIC_API_KEY: !!(await db.setting.findUnique({ where: { key: 'ANTHROPIC_API_KEY' } }))?.value,
        ANTHROPIC_API_KEYS: !!(await db.setting.findUnique({ where: { key: 'ANTHROPIC_API_KEYS' } }))?.value,
        ZAI_API_KEY: !!(await db.setting.findUnique({ where: { key: 'ZAI_API_KEY' } }))?.value,
        ZAI_API_KEYS: !!(await db.setting.findUnique({ where: { key: 'ZAI_API_KEYS' } }))?.value,
        GROQ_API_KEY: !!(await db.setting.findUnique({ where: { key: 'GROQ_API_KEY' } }))?.value,
        GROQ_API_KEYS: !!(await db.setting.findUnique({ where: { key: 'GROQ_API_KEYS' } }))?.value,
        OPENROUTER_API_KEY: !!(await db.setting.findUnique({ where: { key: 'OPENROUTER_API_KEY' } }))?.value,
        OPENROUTER_API_KEYS: !!(await db.setting.findUnique({ where: { key: 'OPENROUTER_API_KEYS' } }))?.value,
        DEEPINFRA_API_KEY: !!(await db.setting.findUnique({ where: { key: 'DEEPINFRA_API_KEY' } }))?.value,
        DEEPINFRA_API_KEYS: !!(await db.setting.findUnique({ where: { key: 'DEEPINFRA_API_KEYS' } }))?.value,
        TOGETHER_API_KEY: !!(await db.setting.findUnique({ where: { key: 'TOGETHER_API_KEY' } }))?.value,
        TOGETHER_API_KEYS: !!(await db.setting.findUnique({ where: { key: 'TOGETHER_API_KEYS' } }))?.value,
        UNOROUTER_API_KEY: !!(await db.setting.findUnique({ where: { key: 'UNOROUTER_API_KEY' } }))?.value,
        UNOROUTER_API_KEYS: !!(await db.setting.findUnique({ where: { key: 'UNOROUTER_API_KEYS' } }))?.value,
        RELAYROUTER_API_KEY: !!(await db.setting.findUnique({ where: { key: 'RELAYROUTER_API_KEY' } }))?.value,
        RELAYROUTER_API_KEYS: !!(await db.setting.findUnique({ where: { key: 'RELAYROUTER_API_KEYS' } }))?.value,
        TOPTOOLS_API_KEY: !!(await db.setting.findUnique({ where: { key: 'TOPTOOLS_API_KEY' } }))?.value,
        TOPTOOLS_API_KEYS: !!(await db.setting.findUnique({ where: { key: 'TOPTOOLS_API_KEYS' } }))?.value,
        ALBORIHI_API_KEY: !!(await db.setting.findUnique({ where: { key: 'ALBORIHI_API_KEY' } }))?.value,
        ALBORIHI_API_KEYS: !!(await db.setting.findUnique({ where: { key: 'ALBORIHI_API_KEYS' } }))?.value,
        MISTRAL_API_KEY: !!(await db.setting.findUnique({ where: { key: 'MISTRAL_API_KEY' } }))?.value,
        MISTRAL_API_KEYS: !!(await db.setting.findUnique({ where: { key: 'MISTRAL_API_KEYS' } }))?.value,
        CLOUDFLARE_API_KEY: !!(await db.setting.findUnique({ where: { key: 'CLOUDFLARE_API_KEY' } }))?.value,
        CLOUDFLARE_API_KEYS: !!(await db.setting.findUnique({ where: { key: 'CLOUDFLARE_API_KEYS' } }))?.value,
        APINEX_API_KEY: !!(await db.setting.findUnique({ where: { key: 'APINEX_API_KEY' } }))?.value,
        APINEX_API_KEYS: !!(await db.setting.findUnique({ where: { key: 'APINEX_API_KEYS' } }))?.value,
        OXION_API_KEY: !!(await db.setting.findUnique({ where: { key: 'OXION_API_KEY' } }))?.value,
        OXION_API_KEYS: !!(await db.setting.findUnique({ where: { key: 'OXION_API_KEYS' } }))?.value,
        OPENAI_COMPAT_API_KEY: !!(await db.setting.findUnique({ where: { key: 'OPENAI_COMPAT_API_KEY' } }))?.value,
        OPENAI_COMPAT_API_KEYS: !!(await db.setting.findUnique({ where: { key: 'OPENAI_COMPAT_API_KEYS' } }))?.value,
        AI_AGENT_API_KEY: !!(await db.setting.findUnique({ where: { key: 'AI_AGENT_API_KEY' } }))?.value,
      },
      smtpEnabled: smtp.enabled,
      resendConfigured,
      paymentMode: payment.mode,
      payment,
      launchReadiness,
      turnConfigured: !!(values.TURN_URL && (values.TURN_USERNAME || process.env.TURN_USERNAME)),
      gemini,
      textAi,
      customProviders,
      agent,
      emails,
    })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    return NextResponse.json({ error: 'خطأ في تحميل إعدادات النظام' }, { status: 500 })
  }
}

// PATCH /api/admin/system — حفظ إعدادات النظام (الأسرار تُحفظ فقط عند تغييرها)
export async function PATCH(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const body = await req.json()
    const language = String(body.COMPREHENSIVE_EXAM_WHATSAPP_LANGUAGE ?? '').trim()
    const wabaId = String(body.COMPREHENSIVE_EXAM_WHATSAPP_WABA_ID ?? '').trim()
    if (language && !/^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(language)) return NextResponse.json({ error: 'لغة قالب واتساب غير صالحة — مثال: ar_EG' }, { status: 400 })
    if (wabaId && !/^\d{5,30}$/.test(wabaId)) return NextResponse.json({ error: 'معرّف WABA يجب أن يحتوي أرقامًا فقط' }, { status: 400 })
    const addedIds = (await adminCustomTextAiProviders()).map((entry) => entry.id)
    // Independent model choice for knowledge repair. Never alter global routing
    // for students, books, exams or other AI consumers.
    const repairProviderNames = new Set(['AUTO', 'GEMINI', 'OPENAI', 'ANTHROPIC', 'ZAI', 'GROQ', 'OPENROUTER', 'DEEPINFRA', 'TOGETHER', 'UNOROUTER', 'RELAYROUTER', 'TOPTOOLS', 'OPENAI_COMPAT', 'ALBORIHI', 'MISTRAL', 'CLOUDFLARE', 'APINEX', 'OXION', ...addedIds])
    const repairProvider = String(body.AI_KNOWLEDGE_REPAIR_PROVIDER || 'AUTO').trim().toUpperCase()
    const repairModel = String(body.AI_KNOWLEDGE_REPAIR_MODEL || '').trim()
    if (!repairProviderNames.has(repairProvider)) return NextResponse.json({ error: 'مزوّد التصحيح غير معروف' }, { status: 400 })
    if (repairModel && !/^[a-zA-Z0-9@][a-zA-Z0-9@_.\/:\-]{0,179}$/.test(repairModel)) return NextResponse.json({ error: 'اسم نموذج التصحيح غير صالح' }, { status: 400 })
    if ((repairProvider === 'AUTO' && repairModel) || (repairProvider !== 'AUTO' && !repairModel)) {
      return NextResponse.json({ error: 'اختر نموذجاً محدداً مع المزوّد، أو اختر AUTO لاستخدام الراوتر العام' }, { status: 400 })
    }
    const intervalRaw = String(body.AI_KNOWLEDGE_REPAIR_INTERVAL_SECONDS ?? '0').trim() || '0'
    const interval = Number(intervalRaw)
    if (!Number.isInteger(interval) || interval < 0 || interval > 3600) {
      return NextResponse.json({ error: 'الفاصل بين طلبات التصحيح يجب أن يكون بين 0 و3600 ثانية' }, { status: 400 })
    }
    const callsRaw = String(body.AI_KNOWLEDGE_REPAIR_CALLS_PER_RUN ?? '1').trim() || '1'
    const callsPerRun = Number(callsRaw)
    if (!Number.isInteger(callsPerRun) || callsPerRun < 1 || callsPerRun > 10) {
      return NextResponse.json({ error: 'عدد محاولات التصحيح في تشغيل واحد يجب أن يكون من 1 إلى 10' }, { status: 400 })
    }
    // An enabled campus provider is an explicit attestation about the exact
    // encrypted key being saved. A changed key cannot inherit an older approval.
    for (const key of ['CAMPUS_GEMINI_LIVE_SESSION_MINUTES','CAMPUS_GEMINI_LIVE_ADMIN_SESSION_MINUTES']) {
      if (!(key in body) || String(body[key] ?? '').trim()==='') continue
      const minutes=Number(body[key])
      if (!Number.isInteger(minutes)||minutes<1||minutes>30) return NextResponse.json({error:'مدة جلسة صوت المقر بين دقيقة واحدة و30 دقيقة.'},{status:400})
    }
    if (body.CAMPUS_GEMINI_LIVE_ENABLED === 'true' && isMaskedSecret(String(body.CAMPUS_GEMINI_LIVE_PAID_API_KEY ?? ''))) {
      const existing=await db.setting.findUnique({where:{key:'CAMPUS_GEMINI_LIVE_PAID_API_KEY'}})
      if (!existing?.value||!isEncryptedSecret(existing.value))return NextResponse.json({error:'اضبط مفتاح مشروع Gemini المدفوع للمقر أولًا.'},{status:400})
    }
    const updates: string[] = []
    // Step 8 — transitions log: the toggle value BEFORE this save, so a
    // real auto<->manual switch can be recorded afterwards. A missing
    // row reads as manual (the default is OFF).
    const beforeModeRow = await db.setting.findUnique({ where: { key: 'AI_AUTO_MODE_ENABLED' } }).catch(() => null)
    const beforeAutoMode = isAutoModeEnabled(beforeModeRow?.value || '')
    let nextAutoModeValue: string | null = null
    for (const key of SYSTEM_KEYS) {
      if (!(key in body)) continue
      let value = String(body[key] ?? '').trim()
      // الحقول السرية: القيمة المقنعة أو الفارغة = لا تغيير حتى لا نمسح مفاتيح محفوظة بالخطأ.
      const isSecret = shouldEncryptSystemKey(key)
      if (isSecret && isMaskedSecret(value)) continue
      if (isSecret && !isEncryptedSecret(value)) {
        if (!hasSecretEncryptionKey()) return NextResponse.json({ error: 'أضف AACT_SECRETS_KEY في Vercel أولاً' }, { status: 400 })
        const last4 = secretLast4(value)
        value = encryptSecret(value)
        await audit(admin, 'AI_KEY_UPDATED', 'Setting', key, `${key}:${last4}`)
      }
      if (key === 'CAMPUS_GEMINI_LIVE_ENABLED') value = value === 'true' ? 'true' : 'false'
      if (key === 'AI_ROUTER_POLICY_SOURCE') {
        value = value === 'admin' ? 'admin' : 'legacy'
      }
      if (key === 'AI_POLICY_RANK_BY') {
        value = value === 'family' ? 'family' : 'provider'
      }
      if (key === 'AI_ACADEMIC_ALLOWLIST_STRICT' || key === 'AI_VERIFIER_STRICT' || key === 'AI_STICKY_ON_SUCCESS' || key === 'AI_PAID_FIRST' || key === 'AI_PROVIDER_FALLBACK_ORDER_ENABLED') {
        value = ['1', 'true', 'yes', 'on'].includes(String(value || '').trim().toLowerCase()) ? 'true' : 'false'
      }
      if (key === 'AI_AUTO_MODE_ENABLED') {
        // Auto-mode toggle: stored as '1'/'0' (default '0' = manual behaviour).
        value = ['1', 'true', 'yes', 'on'].includes(String(value || '').trim().toLowerCase()) ? '1' : '0'
        nextAutoModeValue = value
      }
      if (key === 'AI_AUTO_MODE_CONFIG') {
        // JSON config object; a malformed value is rejected rather than
        // stored, so a bad row can never break routing (the reader also
        // falls back to defaults per field).
        if (value) {
          try {
            const parsed = JSON.parse(value)
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('AI_AUTO_MODE_CONFIG_MUST_BE_OBJECT')
            value = JSON.stringify(parsed)
          } catch {
            return NextResponse.json({ error: 'إعدادات الوضع التلقائي يجب أن تكون JSON صحيحاً بصيغة كائن' }, { status: 400 })
          }
        }
      }
      if (key === 'AI_FAMILY_QUALITY_ORDER' || key === 'AI_FAMILY_COST_ORDER') {
        value = sanitizeFamilyOrder(value)
      }
      if (key === 'AI_PROVIDER_FALLBACK_ORDER') {
        value = sanitizeProviderOrder(value, addedIds)
      }
      if (key === 'AI_PROVIDER_TIERS') {
        const cleaned = sanitizeTextAiProviderTiers(value, addedIds)
        if (cleaned == null) return NextResponse.json({ error: 'مستويات المزودين يجب أن تكون بصيغة PROVIDER:PAID أو PROVIDER:FREE مثل ALBORIHI:PAID,GROQ:FREE' }, { status: 400 })
        value = cleaned
      }
      if (key === 'AI_ROUTER_COOLDOWN_MINUTES') {
        const minutes = Number(value)
        value = Number.isFinite(minutes) && Math.floor(minutes) >= 1 && Math.floor(minutes) <= 120 ? String(Math.floor(minutes)) : '15'
      }
      if (key === 'AI_ACADEMIC_ALLOWLIST' || key === 'AI_VERIFIER_PREFERRED') {
        const items = value.split(',').map((item) => item.trim()).filter(Boolean)
        const ok = items.every((item) => isValidTextAiProviderModelSettingItem(item, addedIds))
        if (!ok) return NextResponse.json({ error: key === 'AI_ACADEMIC_ALLOWLIST' ? 'قائمة المهام الحساسة يجب أن تحتوي provider:model فقط وبدون auto' : 'نماذج مدقق الأسئلة يجب أن تحتوي provider:model فقط وبدون auto' }, { status: 400 })
        value = items.join(',')
      }
      if (['GEMINI_TEXT_MODEL', 'GEMINI_TTS_MODEL', 'GEMINI_LIVE_MODEL', 'GEMINI_SUPERVISOR_LIVE_MODEL', 'GEMINI_DISCUSSION_LIVE_MODEL'].includes(key)) {
        value = normalizeGeminiModelName(value)
        if (['GEMINI_LIVE_MODEL', 'GEMINI_SUPERVISOR_LIVE_MODEL', 'GEMINI_DISCUSSION_LIVE_MODEL'].includes(key) && value && !isValidGeminiLiveModel(value)) value = key === 'GEMINI_DISCUSSION_LIVE_MODEL' ? 'gemini-3.8-live-extended-thinking' : 'gemini-3.8-live'
      }
      await db.setting.upsert({
        where: { key },
        create: { key, value },
        update: { value },
      })
      updates.push(key)
    }
    // Step 8 — transitions log: record a REAL auto<->manual switch in
    // AI_AUTO_MODE_TRANSITIONS (JSON array, newest first, capped at 20).
    // Only a value CHANGE is recorded; a save that repeats the current
    // value, or a save without the toggle, writes nothing. This runs
    // after every upsert above succeeded, so a rejected save never logs
    // a switch that did not happen.
    if (nextAutoModeValue !== null && (nextAutoModeValue === '1') !== beforeAutoMode) {
      const transitionsRow = await db.setting.findUnique({ where: { key: AI_AUTO_MODE_TRANSITIONS_KEY } }).catch(() => null)
      const nextTransitions = recordAutoModeTransition(
        parseAutoModeTransitions(transitionsRow?.value || ''),
        beforeAutoMode ? 'auto' : 'manual',
        nextAutoModeValue === '1' ? 'auto' : 'manual',
      )
      await db.setting.upsert({
        where: { key: AI_AUTO_MODE_TRANSITIONS_KEY },
        create: { key: AI_AUTO_MODE_TRANSITIONS_KEY, value: JSON.stringify(nextTransitions) },
        update: { value: JSON.stringify(nextTransitions) },
      })
    }
    if ('CAMPUS_GEMINI_LIVE_ENABLED' in body || updates.includes('CAMPUS_GEMINI_LIVE_PAID_API_KEY')) {
      const { CAMPUS_LIVE_PAID_ATTESTATION, campusPaidKeyFingerprint } = await import('@/lib/campus-gemini-live-access')
      const key=await db.setting.findUnique({where:{key:'CAMPUS_GEMINI_LIVE_PAID_API_KEY'}})
      const attested=body.CAMPUS_GEMINI_LIVE_ENABLED==='true' && !!key?.value && isEncryptedSecret(key.value)
      const value=attested ? campusPaidKeyFingerprint(key!.value) : ''
      await db.setting.upsert({where:{key:CAMPUS_LIVE_PAID_ATTESTATION},create:{key:CAMPUS_LIVE_PAID_ATTESTATION,value},update:{value}})
    }
    clearSecretCache()
    if (updates.some((k) => k.startsWith('GEMINI_'))) invalidateGeminiKeyCache()
    await audit(admin, 'UPDATE_SETTINGS', 'Setting', null, `إعدادات النظام: ${updates.join(', ')}`)
    const rows = await db.setting.findMany({ where: { key: { in: SYSTEM_KEYS } } })
    const values: Record<string, string> = {}
    for (const k of SYSTEM_KEYS) values[k] = ''
    for (const r of rows) values[r.key] = shouldEncryptSystemKey(r.key) ? mask(r.value) : r.value
    const gemini = await geminiKeyDiagnostics()
    const textAi = await textAiDiagnostics()
    textAi.message = redactSecrets(textAi.message)
    const agent = await localAgentDiagnostics()
    return NextResponse.json({ ok: true, values, gemini, textAi, agent })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    return NextResponse.json({ error: 'تعذر حفظ الإعدادات' }, { status: 500 })
  }
}

// POST /api/admin/system — اختبار البريد (إرسال رسالة تجريبية إلى بريد الإدارة)
export async function POST(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const body = await req.json()
    const { action, model: selectedLiveModel, purpose: livePurpose, provider: modelProvider, allowlistItem } = body || {}
    if (action === 'check-comprehensive-whatsapp-template') {
      const { checkOfficialWhatsAppTemplate } = await import('@/lib/whatsapp-cloud')
      const result = await checkOfficialWhatsAppTemplate(
        String(body?.templateName || ''),
        String(body?.languageCode || 'ar'),
        String(body?.wabaId || process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || ''),
        { bodyParameterCount: 4, verifyHeaderImageUrl: 'https://www.aactacademy.com/logo.png' },
      )
      return NextResponse.json(result)
    }
    if (action === 'save-custom-ai-provider') {
      const incomingId = String(body?.id || '').trim()
      const name = String(body?.name || '').trim()
      const key = String(body?.apiKey || '').trim()
      const enabled = body?.enabled !== false
      // allowPaid is explicit admin consent to bill the provider subscription.
      // An edit that omits the flag keeps the saved value, so an older form
      // can never silently switch a paid provider back to free-only.
      const allowPaid = typeof body?.allowPaid === 'boolean' ? body.allowPaid : undefined
      if (name.length < 2 || name.length > 80 || /[<>\r\n]/.test(name)) {
        return NextResponse.json({ error: 'اسم المزوّد يجب أن يكون من 2 إلى 80 حرفًا' }, { status: 400 })
      }
      let baseUrl: string
      try {
        baseUrl = await assertPublicCustomTextAiUrl(String(body?.baseUrl || ''))
      } catch {
        return NextResponse.json({ error: 'رابط API يجب أن يكون HTTPS عامًا وقابلًا للوصول، وليس عنوانًا داخليًا' }, { status: 400 })
      }
      const hasNewKey = !!key && !isMaskedSecret(key)
      if (incomingId && !isCustomTextAiProviderId(incomingId)) {
        return NextResponse.json({ error: 'المزوّد المطلوب تعديله غير موجود' }, { status: 404 })
      }
      if (!incomingId && !hasNewKey) return NextResponse.json({ error: 'مفتاح API مطلوب لإضافة مزوّد جديد' }, { status: 400 })
      if (hasNewKey && (key.length > 2048 || /[\r\n]/.test(key))) {
        return NextResponse.json({ error: 'تنسيق مفتاح API غير صالح' }, { status: 400 })
      }
      if (hasNewKey && !hasSecretEncryptionKey()) {
        return NextResponse.json({ error: 'مفتاح تشفير إعدادات النظام غير متوفر' }, { status: 400 })
      }
      const saved = await mutateCustomTextAiProviders(async (tx) => {
        const row = await tx.setting.findUnique({ where: { key: CUSTOM_AI_PROVIDERS_SETTING } })
        const providers = parseCustomTextAiProviders(row?.value || '')
        const existing = incomingId ? providers.find((entry) => entry.id === incomingId) : null
        if (incomingId && !existing) return { error: 'NOT_FOUND' } as const
        if (!incomingId && providers.length >= 32) return { error: 'LIMIT' } as const
        const id = existing?.id || (`CUSTOM_${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}` as `CUSTOM_${string}`)
        const updated = { id, name, baseUrl, enabled, selectedModel: existing?.selectedModel || '', allowPaid: allowPaid ?? existing?.allowPaid ?? false }
        const registry = existing ? providers.map((item) => item.id === id ? updated : item) : [...providers, updated]
        await tx.setting.upsert({
          where: { key: CUSTOM_AI_PROVIDERS_SETTING },
          create: { key: CUSTOM_AI_PROVIDERS_SETTING, value: JSON.stringify(registry) },
          update: { value: JSON.stringify(registry) },
        })
        if (hasNewKey) {
          const secretName = customTextAiKeySetting(id)
          const value = encryptSecret(key)
          await tx.setting.upsert({
            where: { key: secretName },
            create: { key: secretName, value },
            update: { value },
          })
        }
        return { id, updatedExisting: !!existing } as const
      })
      if ('error' in saved) {
        return saved.error === 'LIMIT'
          ? NextResponse.json({ error: 'الحد الأقصى 32 مزوّدًا إضافيًا' }, { status: 400 })
          : NextResponse.json({ error: 'المزوّد المطلوب تعديله غير موجود' }, { status: 404 })
      }
      clearSecretCache()
      await audit(admin, saved.updatedExisting ? 'AI_CUSTOM_PROVIDER_UPDATED' : 'AI_CUSTOM_PROVIDER_CREATED', 'Setting', saved.id, `Custom AI provider: ${saved.id}${allowPaid === true ? ' · allowPaid=true' : ''}`)
      return NextResponse.json({ ok: true, id: saved.id, customProviders: await adminCustomTextAiProviders() })
    }
    if (action === 'delete-custom-ai-provider') {
      const id = String(body?.id || '').trim()
      if (!isCustomTextAiProviderId(id)) {
        return NextResponse.json({ error: 'يمكن حذف المزوّدين الذين أُضيفوا من الإدارة فقط' }, { status: 400 })
      }
      // Delete the custom registration, its encrypted credential and any saved
      // router selections in one transaction. Built-in providers are untouched.
      // Audit is in the same transaction so a failed write rolls everything back.
      const cleanedSettings = await mutateCustomTextAiProviders(async (tx) => {
        const row = await tx.setting.findUnique({ where: { key: CUSTOM_AI_PROVIDERS_SETTING } })
        const providers = parseCustomTextAiProviders(row?.value || '')
        if (!providers.some((entry) => entry.id === id)) return null
        const savedRows = await tx.setting.findMany({
          where: { key: { in: [...CUSTOM_AI_PROVIDER_REFERENCE_KEYS] } },
          select: { key: true, value: true },
        })
        const before = Object.fromEntries(savedRows.map((entry) => [entry.key, entry.value]))
        const after = settingsAfterCustomTextAiProviderDeletion(id, before)
        for (const entry of savedRows) {
          if (after[entry.key] !== entry.value) {
            await tx.setting.update({
              where: { key: entry.key },
              data: { value: after[entry.key] },
            })
          }
        }
        await tx.setting.update({
          where: { key: CUSTOM_AI_PROVIDERS_SETTING },
          data: { value: JSON.stringify(providers.filter((entry) => entry.id !== id)) },
        })
        await tx.setting.deleteMany({ where: { key: customTextAiKeySetting(id) } })
        // Discovery results are transient cache, not historical AI usage data.
        // Remove transient model discovery, health and cooldown records.
        // Historical model usage stats and audit trails are preserved.
        await tx.setting.deleteMany({
          where: {
            OR: [
              { key: { startsWith: `AI_MODELS_AVAILABLE:${id}:` } },
              { key: { startsWith: `AI_TEXT_INVENTORY:${id}:` } },
              { key: { startsWith: `AI_COOLDOWN:${id}:` } },
              { key: { startsWith: `AI_NO_BALANCE:${id}:` } },
              { key: { startsWith: `AI_MODEL_DEAD:${id}:` } },
              { key: { startsWith: `AI_MODEL_HEALTH:${id}:` } },
              { key: `AI_KEY_LIMIT:${id}` },
            ],
          },
        })
        await tx.auditLog.create({
          data: {
            actorId: admin.id,
            actorName: admin.name,
            action: 'AI_CUSTOM_PROVIDER_DELETED',
            entity: 'Setting',
            entityId: id,
            details: JSON.stringify({ providerId: id, removedCredential: true, affectedSettings: Object.keys(after).filter((key) => after[key] !== before[key]) }),
          },
        })
        return Object.fromEntries(
          Object.entries(after).filter(([key, value]) => value !== before[key]),
        )
      })
      if (!cleanedSettings) return NextResponse.json({ error: 'المزوّد المطلوب حذفه غير موجود' }, { status: 404 })
      forgetCustomTextAiProviderRuntimeState(id)
      clearSecretCache()
      return NextResponse.json({
        ok: true,
        deletedProvider: id,
        clearedSettings: cleanedSettings,
        customProviders: await adminCustomTextAiProviders(),
      })
    }
    if (action === 'toggle-custom-ai-provider') {
      const id = String(body?.id || '')
      const found = await mutateCustomTextAiProviders(async (tx) => {
        const row = await tx.setting.findUnique({ where: { key: CUSTOM_AI_PROVIDERS_SETTING } })
        const providers = parseCustomTextAiProviders(row?.value || '')
        if (!isCustomTextAiProviderId(id) || !providers.some((entry) => entry.id === id)) return false
        const updated = providers.map((entry) => entry.id === id ? { ...entry, enabled: body?.enabled === true } : entry)
        await tx.setting.update({ where: { key: CUSTOM_AI_PROVIDERS_SETTING }, data: { value: JSON.stringify(updated) } })
        return true
      })
      if (!found) return NextResponse.json({ error: 'المزوّد غير موجود' }, { status: 404 })
      await audit(admin, 'AI_CUSTOM_PROVIDER_TOGGLED', 'Setting', id, `enabled=${body?.enabled === true}`)
      return NextResponse.json({ ok: true, customProviders: await adminCustomTextAiProviders() })
    }
    if (action === 'refresh-custom-ai-models') {
      const id = String(body?.id || '')
      if (!isCustomTextAiProviderId(id)) return NextResponse.json({ error: 'المزوّد غير صالح' }, { status: 400 })
      try {
        const catalog = await refreshCustomTextAiFreeModels(id, false, true)
        return NextResponse.json({ ok: true, ...catalog })
      } catch {
        return NextResponse.json({ error: 'تعذر تحديث نماذج المزوّد. راجع الرابط والمفتاح وتفعيل المزوّد.' }, { status: 400 })
      }
    }
    // Manual "refresh now" for a BUILT-IN provider's discovery catalog
    // (step 3): same path as the auto-refresh cron, one provider at a
    // time. Custom providers keep their own action above. A failed
    // refresh keeps the last good catalog (transient rule) and reports
    // discoveryOk:false — it never empties the candidate pool.
    if (action === 'refresh-built-in-ai-models') {
      const id = String(body?.id || '').trim().toUpperCase()
      if (!id || id === 'AUTO' || isCustomTextAiProviderId(id)) return NextResponse.json({ error: 'المزوّد غير صالح' }, { status: 400 })
      try {
        const catalog = await refreshDiscoveryForProvider(id, false, false, true, true)
        return NextResponse.json({ ok: true, ...catalog })
      } catch {
        return NextResponse.json({ error: 'تعذر تحديث نماذج المزوّد. راجع الرابط والمفتاح.' }, { status: 400 })
      }
    }
    if (action === 'select-custom-ai-model') {
      const id = String(body?.id || '')
      const model = String(body?.model || '').trim()
      if (!isCustomTextAiProviderId(id) || !model || model.length > 180) {
        return NextResponse.json({ error: 'المزوّد أو النموذج غير صالح' }, { status: 400 })
      }
      const catalog = await textAiFreeModelsForProvider(id)
      if (!catalog.models.includes(model)) return NextResponse.json({ error: 'النموذج غير مثبت كمجاني في كتالوج المزوّد' }, { status: 400 })
      const found = await mutateCustomTextAiProviders(async (tx) => {
        const row = await tx.setting.findUnique({ where: { key: CUSTOM_AI_PROVIDERS_SETTING } })
        const providers = parseCustomTextAiProviders(row?.value || '')
        if (!providers.some((entry) => entry.id === id && entry.enabled)) return false
        const updated = providers.map((entry) => entry.id === id ? { ...entry, selectedModel: model } : entry)
        await tx.setting.update({ where: { key: CUSTOM_AI_PROVIDERS_SETTING }, data: { value: JSON.stringify(updated) } })
        return true
      })
      if (!found) return NextResponse.json({ error: 'المزوّد غير مفعّل أو غير موجود' }, { status: 400 })
      await audit(admin, 'AI_CUSTOM_MODEL_SELECTED', 'Setting', id, `model=${model}`)
      return NextResponse.json({ ok: true, customProviders: await adminCustomTextAiProviders() })
    }
    if (action === 'encrypt-legacy-secrets') {
      if (!hasSecretEncryptionKey()) return NextResponse.json({ ok: false, error: 'أضف AACT_SECRETS_KEY في Vercel أولاً' }, { status: 400 })
      const rows = await db.setting.findMany({ where: { key: { in: SYSTEM_KEYS.filter(shouldEncryptSystemKey) } } })
      let encryptedCount = 0
      for (const row of rows) {
        if (!row.value || isEncryptedSecret(row.value)) continue
        const encrypted = encryptSecret(row.value)
        await db.setting.update({ where: { key: row.key }, data: { value: encrypted } })
        encryptedCount += 1
        await audit(admin, 'AI_KEY_UPDATED', 'Setting', row.key, `${row.key}:${secretLast4(row.value)}`)
      }
      clearSecretCache()
      invalidateGeminiKeyCache()
      return NextResponse.json({ ok: true, encryptedCount })
    }
    if (action === 'add-academic-allowlist') {
      const item = String(allowlistItem || '').trim()
      if (!isValidTextAiProviderModelSettingItem(item, (await adminCustomTextAiProviders()).map((entry) => entry.id))) return NextResponse.json({ error: 'صيغة النموذج غير صالحة' }, { status: 400 })
      const row = await db.setting.findUnique({ where: { key: 'AI_ACADEMIC_ALLOWLIST' } })
      const current = String(row?.value || 'GEMINI:gemini-3.5-flash,GEMINI:gemini-3.8-flash').split(',').map((x) => x.trim()).filter(Boolean)
      if (!current.includes(item)) current.push(item)
      await db.setting.upsert({ where: { key: 'AI_ACADEMIC_ALLOWLIST' }, create: { key: 'AI_ACADEMIC_ALLOWLIST', value: current.join(',') }, update: { value: current.join(',') } })
      await audit(admin, 'UPDATE_SETTINGS', 'Setting', 'AI_ACADEMIC_ALLOWLIST', `إضافة نموذج حساس: ${item}`)
      return NextResponse.json({ ok: true, allowlist: current.join(',') })
    }
    if (action === 'router-state') {
      const state = await textAiRouterStateSnapshot()
      return NextResponse.json({ ok: true, state })
    }
    if (action === 'clear-router-state') {
      const clearProvider = body?.clearProvider === true || body?.type === 'clear-provider'
      const result = await clearTextAiRouterState({
        type: String(body?.type || ''),
        provider: String(body?.provider || ''),
        keyIndex: body?.keyIndex === null || body?.keyIndex === undefined ? null : Number(body.keyIndex),
        model: body?.model === null || body?.model === undefined ? null : String(body.model),
        clearProvider,
      })
      await audit(
        admin,
        clearProvider ? 'AI_ROUTER_PROVIDER_STATE_CLEARED' : 'AI_ROUTER_STATE_CLEARED',
        'Setting',
        null,
        clearProvider
          ? `مسح تبريدات ونقص رصيد المزود: ${String(body?.provider || '').toUpperCase()}`
          : `مسح حالة الراوتر: ${String(body?.type || '')}:${String(body?.provider || '').toUpperCase()}:${body?.keyIndex ?? ''}:${String(body?.model || '')}`
      )
      return NextResponse.json({ ok: true, ...result })
    }
    if (action === 'test-email') {
      const ok = await sendEmail({
        to: admin.email,
        event: 'TEST_EMAIL',
        subject: 'رسالة تجريبية من منصة الأكاديمية — البريد يعمل ✅',
        html: emailTemplate(
          'تهانينا — الإشعارات البريدية تعمل',
          `<p>هذه رسالة تجريبية أرسلتها الإدارة للتحقق من إعدادات Resend أو SMTP في المنصة.</p>
           <p>إذا وصلتك هذه الرسالة فإن كل الإشعارات الآلية (طلبات الالتحاق، الإيصالات، الامتحانات، مواعيد المناقشات، الشهادات) ستصلك وستصل الطلاب بنجاح.</p>`
        ),
      })
      return NextResponse.json({ ok, message: ok ? 'أُرسلت رسالة الاختبار إلى بريدك — افحص صندوق الوارد' : 'لم يُرسل البريد — راجع الإعدادات وسجل البريد أدناه' })
    }
    if (action === 'test-local-agent') {
      const diag = await localAgentDiagnostics()
      const test = await testLocalAgentConnection()
      return NextResponse.json({
        ok: test.ok,
        title: test.ok ? 'الوكيل المحلي يعمل' : 'فشل اختبار الوكيل المحلي',
        message: test.ok
          ? `تم الاتصال بالنموذج المفتوح المصدر بنجاح: ${test.model || diag.model}`
          : `${test.message}${test.error ? ` — ${test.error}` : ''}`,
        agent: diag,
      })
    }
    if (action === 'test-gemini-text') {
      await ensureGeminiKey()
      const diag = await geminiKeyDiagnostics()
      if (!hasGemini()) {
        return NextResponse.json({ ok: false, title: 'مفتاح Gemini غير موجود', message: 'لا يوجد مفتاح Gemini فعّال في لوحة الإدارة أو Vercel.', gemini: diag })
      }
      const test = await geminiTestConnection()
      if (test.ok) {
        return NextResponse.json({ ok: true, title: 'Gemini يعمل', message: `تم اختبار نموذج النصوص بنجاح: ${test.model || 'تلقائي'} — المفتاح المستخدم: ${diag.source === 'db' ? 'لوحة الإدارة' : 'Vercel'} ${diag.activeMask}`, gemini: diag, model: test.model })
      }
      if (test.quotaExhausted) {
        return NextResponse.json({ ok: false, title: 'انتهت حصة Gemini', message: `المفتاح المستخدم الآن: ${diag.source === 'db' ? 'لوحة الإدارة' : diag.source === 'env' ? 'Vercel' : 'لا يوجد'} ${diag.activeMask}. الخطأ من الحصة/429 وليس من حفظ الإعدادات.`, gemini: diag })
      }
      return NextResponse.json({ ok: false, title: 'فشل اختبار Gemini', message: String(test.error || 'تعذر الاتصال بـ Gemini').slice(0, 300), gemini: diag })
    }
    if (action === 'text-ai-models') {
      const result = await textAiFreeModelsForProvider(modelProvider, { awaitInventory: true })
      return NextResponse.json({ ok: true, ...result })
    }
    if (action === 'text-ai-model-health') {
      const provider = String(modelProvider || '').trim().toUpperCase()
      const catalog = provider ? await textAiFreeModelsForProvider(provider, { awaitInventory: true }) : { models: [], provider: '', message: '', discoveredCount: 0, staticCount: 0 }
      const rows = await db.setting.findMany({
        where: {
          OR: [
            { key: { startsWith: provider ? `AI_MODEL_DEAD:${provider}:` : 'AI_MODEL_DEAD:' } },
            { key: { startsWith: provider ? `AI_NO_BALANCE:${provider}:` : 'AI_NO_BALANCE:' } },
            { key: { startsWith: provider ? `AI_MODEL_STATS:${provider}:` : 'AI_MODEL_STATS:' } },
          ],
        },
        take: 500,
      })
      const now = Date.now()
      type ExcludedModelRow = { key: string; kind: string; reason: string; status: number | null; until: string }
      type TopModelRow = { provider: string; model: string; score: number; success: number; failCount: number; avgMs: number }
      const excluded = rows
        .filter((row) => row.key.startsWith('AI_MODEL_DEAD:') || row.key.startsWith('AI_NO_BALANCE:'))
        .map((row): ExcludedModelRow | null => {
          try {
            const parsed = JSON.parse(row.value || '{}')
            const untilMs = Date.parse(String(parsed.until || '')) || Number(parsed.until || 0)
            if (!untilMs || untilMs <= now) return null
            return {
              key: row.key,
              reason: String(parsed.reason || 'cooldown'),
              status: Number(parsed.status || 0) || null,
              until: new Date(untilMs).toISOString(),
              kind: row.key.startsWith('AI_MODEL_DEAD:') ? 'DEAD_MODEL' : 'NO_BALANCE',
            }
          } catch {
            return null
          }
        })
        .filter((row): row is ExcludedModelRow => Boolean(row))
      const top = rows
        .filter((row) => row.key.startsWith('AI_MODEL_STATS:'))
        .map((row): TopModelRow | null => {
          try {
            const parsed = JSON.parse(row.value || '{}')
            const fail = parsed.fail && typeof parsed.fail === 'object' ? parsed.fail as Record<string, unknown> : {}
            const failCount = Object.values(fail).reduce<number>((sum, n) => sum + (Number(n) || 0), 0)
            const success = Number(parsed.success || 0) || 0
            const total = success + failCount
            const jsonRate = parsed.jsonTotal ? (Number(parsed.jsonOk || 0) / Number(parsed.jsonTotal || 1)) : 0.5
            const evidenceRate = parsed.evidenceTotal ? (Number(parsed.evidenceOk || 0) / Number(parsed.evidenceTotal || 1)) : 0.5
            const latencyPenalty = parsed.avgMs ? Math.min(0.25, Number(parsed.avgMs) / 120000) : 0.05
            const score = total ? (success / total) * 0.55 + jsonRate * 0.2 + evidenceRate * 0.2 - latencyPenalty : 0.35
            const parts = row.key.split(':')
            return { provider: parts[1], model: parts.slice(2).join(':'), score, success, failCount, avgMs: Number(parsed.avgMs || 0) || 0 }
          } catch {
            return null
          }
        })
        .filter((row): row is TopModelRow => Boolean(row))
        .sort((a, b) => b.score - a.score)
        .slice(0, 5)
      const health = await textAiModelHealthSnapshot()
      return NextResponse.json({ ok: true, provider, inventory: await textAiInventorySnapshot(provider), available: catalog.models || [], excluded, top, health })
    }
    if (action === 'text-ai-check-ranking-batch') {
      // A bounded CHAT-ranking sweep, never an arbitrary model/key request.
      // Each batch is authorized against the current roster and same actor.
      const provider = body?.provider
      const models = body?.models
      if (body?.actorId !== admin.id) return NextResponse.json({ error: 'تغيرت جلسة الإدارة؛ توقف الفحص' }, { status: 403 })
      if (typeof provider !== 'string' || !Array.isArray(models) || models.length < 1 || models.length > 3
        || models.some(model => typeof model !== 'string' || !model || model.length > 200)
        || new Set(models).size !== models.length) {
        return NextResponse.json({ error: 'دفعة نماذج غير صالحة' }, { status: 400 })
      }
      const [mode, stored] = await Promise.all([
        db.setting.findUnique({ where: { key: 'AI_AUTO_MODE_ENABLED' } }),
        db.setting.findUnique({ where: { key: autoRankingKey('CHAT') } }),
      ])
      if (!isAutoModeEnabled(mode?.value)) return NextResponse.json({ error: 'الوضع التلقائي غير مفعل' }, { status: 409 })
      const roster = parseAutoRanking(stored?.value)
      if (!models.every(model => roster.some(candidate => candidate.provider === provider && candidate.model === model))) {
        return NextResponse.json({ error: 'تغيرت قائمة نماذج المحادثة؛ توقف الفحص' }, { status: 409 })
      }
      // Let the shared health path apply current paid, readiness and capability
      // rules. No generative fallback or second request is made by this action.
      const result = await textAiCheckAllModelHealth({ provider, models, maxMs: 110_000 })
      const seen = new Set<string>()
      const results = result.results.flatMap(row => {
        if (row.provider !== provider || !models.includes(row.model) || seen.has(row.model)) return []
        seen.add(row.model)
        const status = row.status
        const outcome = row.skipped === 'PAID_BLOCKED' || status === 402 ? 'paid'
          : row.skipped === 'UNSUPPORTED_TEXT_MODEL' ? 'nontext'
          : status === 429 ? 'cooldown'
          : row.skipped === 'DEADLINE' ? 'unattempted'
          : row.skipped ? 'unavailable'
          : row.ok && row.chatChallengePassed === true ? 'success'
          : row.ok ? 'invalid'
          : 'unavailable'
        return [{ provider, model: row.model, outcome, skipped: row.skipped, status }]
      })
      return NextResponse.json({ ok: true, complete: seen.size === models.length && !results.some(row => row.outcome === 'unattempted' || row.skipped === 'KEY_CHANGED' || row.skipped === 'READINESS_UNAVAILABLE'), results })
    }
    if (action === 'text-ai-check-all') {
      return NextResponse.json({ ok: true, ...(await textAiCheckAllModelHealth({ maxMs: 40_000 })) })
    }
    if (action === 'text-ai-check-selected') {
      const provider = String(modelProvider || '').trim().toUpperCase()
      const model = String(selectedLiveModel || '').trim()
      if (!provider || !model) return NextResponse.json({ error: 'اختر المزود والنموذج أولاً' }, { status: 400 })
      try {
        return NextResponse.json({ ok: true, ...(await textAiCheckAllModelHealth({ maxMs: 35_000, provider, model })) })
      } catch (error: any) {
        return NextResponse.json({ error: String(error?.message || 'تعذر فحص النموذج') }, { status: 400 })
      }
    }
    if (action === 'text-ai-check-provider') {
      const provider = String(modelProvider || '').trim().toUpperCase()
      if (!provider || provider === 'AUTO') return NextResponse.json({ error: 'اختر مزوداً محدداً أولاً' }, { status: 400 })
      try {
        const catalog = await textAiFreeModelsForProvider(provider)
        let models = catalog.models || []
        let source: 'free' | 'discovered' = 'free'
        if (!models.length) {
          // The free catalog can be empty while the provider still lists
          // models (no free marking, or a stale cache + a failed live
          // discovery). A health check must probe what the provider
          // actually offers, so fall back to the full discovered catalog
          // before refusing. Routing is untouched: it still uses only the
          // free catalog.
          const discovered = await textAiDiscoveredModelsForProvider(provider)
          models = discovered.models || []
          source = 'discovered'
        }
        if (!models.length) return NextResponse.json({ error: 'تعذّر الوصول إلى قائمة نماذج المزود — تحقق من المفتاح أو من أن المزود يستجيب حالياً' }, { status: 400 })
        const result = await textAiCheckAllModelHealth({ maxMs: 110_000, provider, models })
        return NextResponse.json({ ok: true, total: models.length, source, complete: result.checked === new Set(models).size, ...result })
      } catch (error: any) {
        return NextResponse.json({ error: String(error?.message || 'تعذر فحص المزود') }, { status: 400 })
      }
    }
    if (action === 'toggle-ai-model-dead') {
      const provider = String(modelProvider || '').trim().toUpperCase()
      const model = String(selectedLiveModel || body?.modelName || '').trim()
      if (!provider || !model) return NextResponse.json({ error: 'المزود والنموذج مطلوبان' }, { status: 400 })
      const key = `AI_MODEL_DEAD:${provider}:${model}`
      const existing = await db.setting.findUnique({ where: { key } })
      if (existing) await db.setting.delete({ where: { key } })
      else await db.setting.create({ data: { key, value: JSON.stringify({ until: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(), reason: 'manual_admin_toggle', status: null }) } })
      await audit(admin, existing ? 'AI_MODEL_ENABLED' : 'AI_MODEL_DISABLED', 'Setting', key, `${provider}:${model}`)
      return NextResponse.json({ ok: true, disabled: !existing })
    }
    if (action === 'test-text-ai') {
      const diag = await textAiDiagnostics()
      const test = await textAiTestConnection()
      return NextResponse.json({
        ok: test.ok,
        title: test.ok ? 'مزود النصوص الخارجي يعمل' : 'فشل اختبار مزود النصوص الخارجي',
        message: test.ok
          ? `تم الاتصال بنجاح: ${test.provider}/${test.model} — ${test.reply || 'جاهز'}`
          : `${diag.message}${test.error ? ` — ${test.error}` : ''}`,
        textAi: await textAiDiagnostics(),
      })
    }
    if (action === 'test-gemini-live') {
      await ensureGeminiKey()
      if (!hasGemini()) {
        return NextResponse.json({ ok: false, title: 'مفتاح Gemini غير موجود', message: 'مفتاح Gemini غير موجود أو غير صالح.' })
      }
      const purpose = livePurpose === 'DISCUSSION' ? 'DISCUSSION' : 'SUPERVISOR'
      const selected = normalizeGeminiModelName(selectedLiveModel)
      const model = selected || await geminiActiveLiveModel(purpose)
      if (!isValidGeminiLiveModel(model)) {
        return NextResponse.json({ ok: false, title: 'اسم نموذج Gemini Live غير صحيح', message: 'اسم نموذج Gemini Live غير صحيح، اختر نموذجاً من القائمة ثم احفظ/اختبر.' })
      }
      try {
        const apiKey = await geminiApiKey()
        const now = Date.now()
        const r = await fetch('https://generativelanguage.googleapis.com/v1beta/auth_tokens', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            uses: 1,
            expireTime: new Date(now + 30 * 60 * 1000).toISOString(),
            newSessionExpireTime: new Date(now + 60 * 1000).toISOString(),
          }),
        })
        const d: any = await r.json().catch(() => ({}))
        if (!r.ok) {
          const msg = d?.error?.message || d?.message || `Gemini Live HTTP ${r.status}`
          const err: any = new Error(msg)
          err.status = r.status
          if (isQuotaError(err)) return NextResponse.json({ ok: false, title: 'انتهت حصة Gemini', message: 'انتهت حصة Gemini مؤقتاً، فعّل Billing أو انتظر إعادة ضبط الحصة.', model })
          if (isAuthError(err)) return NextResponse.json({ ok: false, title: 'مفتاح Gemini غير صالح', message: 'مفتاح Gemini غير موجود أو غير صالح.', model })
          if (isModelUnavailableError(err) || isInvalidArgumentError(err)) return NextResponse.json({ ok: false, title: 'إعدادات Gemini Live غير مقبولة', message: purpose === 'DISCUSSION' ? 'اسم نموذج المناقشة غير مقبول. جرّب gemini-3.8-live-extended-thinking أو gemini-3.8-live.' : 'اسم نموذج المشرف غير مقبول. جرّب gemini-3.8-live أو احتياطي 3.1.', model })
          return NextResponse.json({ ok: false, title: 'فشل اختبار Gemini Live', message: msg.slice(0, 300), model })
        }
        return NextResponse.json({ ok: true, title: 'Gemini Live يعمل', message: `تم إنشاء رمز مؤقت بنجاح للنموذج ${model}`, model })
      } catch (e: any) {
        const msg = String(e?.message || e || '').slice(0, 300)
        return NextResponse.json({ ok: false, title: 'فشل اختبار Gemini Live', message: msg || 'تعذر اختبار Gemini Live', model })
      }
    }
    return NextResponse.json({ error: 'إجراء غير معروف' }, { status: 400 })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    return NextResponse.json({ error: 'تعذر تنفيذ الإجراء' }, { status: 500 })
  }
}

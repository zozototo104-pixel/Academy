export const PRIVATE_STORAGE_PREFIXES = [
  'representatives-private/',
  // Course files are entitlement-controlled, never public catalog assets.
  'books/',
  'private/academic-research/',
  'admissions/',
  'payment-proofs/',
  'assignments/',
  'theses/',
  // الرفع الفعلي للأطروحات يستعمل «thesis/» (لا «theses/») وتسجيلات
  // المناقشة «defense-recordings/» — غيابهما كان يخزّن ملفات الطلاب
  // بفئة التخزين العامة بروابط مباشرة دائمة (فحص 2026-10-30).
  'thesis/',
  'defense-recordings/',
  'backups/',
  'service-deliverables/',
  // وثائق الوكالة والاعتماد (هوية/ترخيص/سيرة ذاتية) — كانت تُخزَّن
  // برابط عام مباشر لأن البادئة «agent-documents/» لم تكن في القائمة
  // (فحص 2026-11-18): لا رابط عام، والقراءة عبر /api/files بفحص ملكية.
  'agent-documents/',
  // وثائق مرشحي الامتحان الشامل (الشهادة الخارجية + الهوية) — هوية
  // شخصية لا يجوز أن تُخزَّن برابط عام مباشر أبداً.
  'comprehensive-exam-candidates/',
  // ملفات الخريج العادي الأصلية والمختومة ومعاينات الرفع المؤقتة؛
  // يُسمح بعرض الشهادة عبر مسار PDF المحمي فقط.
  'certificates/regular-originals/',
  'certificates/regular-stamped/',
  'certificates/regular-pending/',
  'certificates/regular-previews/',
] as const

export function normalizeStorageKeyForPolicy(value: unknown): string {
  return String(value || '')
    .trim()
    .replace(/\\+/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^\/+|\/+$/g, '')
}

export function isPrivateStorageKey(value: unknown): boolean {
  const key = normalizeStorageKeyForPolicy(value).toLowerCase()
  if (!key) return false
  return PRIVATE_STORAGE_PREFIXES.some((prefix) => key === prefix.slice(0, -1) || key.startsWith(prefix))
}

export function isAactTestEmail(value: unknown): boolean {
  const raw = String(value || '').trim().toLowerCase()
  const bracketMatch = raw.match(/<\s*([^<>\s]+@[^<>\s]+)\s*>/)
  const email = bracketMatch?.[1] || raw
  return email.endsWith('@aact.test')
}

export function hasAactTestRecipient(value: unknown): boolean {
  return String(value || '')
    .split(/[;,\s]+/)
    .map((item) => item.trim())
    .filter(Boolean)
    .some(isAactTestEmail)
}

export function qaProdFixturesAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.VERCEL_ENV !== 'production' || String(env.QA_ALLOW_PROD_FIXTURES || '').toLowerCase() === 'true'
}

export function unsignedWebhookTestsAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.VERCEL_ENV !== 'production' && env.NODE_ENV !== 'production' && env.WHATSAPP_ALLOW_UNSIGNED_WEBHOOK_TESTS === '1'
}

export function deadlineFromNow(ms: number): number {
  return Date.now() + Math.max(0, Math.floor(ms))
}

export function remainingDeadlineMs(deadlineMs: number | undefined, fallbackMs: number, minUsefulMs = 1_000): number {
  if (!deadlineMs) return Math.max(0, Math.floor(fallbackMs))
  const remaining = Math.floor(deadlineMs - Date.now())
  if (remaining <= 0) return 0
  return remaining >= minUsefulMs ? remaining : Math.max(0, remaining)
}

export function assertWithinDeadline(deadlineMs: number | undefined, label = 'DEADLINE_EXCEEDED') {
  if (deadlineMs && Date.now() >= deadlineMs) throw new Error(label)
}

import { db } from '@/lib/db'
import { ensureGeminiKey, geminiCompleteJson } from '@/lib/gemini'
import { makeBasicEmailHtml, sendMail } from '@/lib/mail'
import { getOfficialContact } from '@/lib/settings'
import { decryptSecret, encryptSecret, hasSecretEncryptionKey, isEncryptedSecret } from '@/lib/secret-crypto'
import { maskWhatsAppPhone, whatsappWaIdHash } from '@/lib/whatsapp-privacy'

function normalizeArabic(text: string): string {
  return text
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[\u064B-\u065F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizedTokens(value: string) {
  return normalizeArabic(value)
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
}

function includesPhraseByWholeTokens(textTokens: string[], phrase: string) {
  const phraseTokens = normalizedTokens(phrase)
  if (!phraseTokens.length) return false
  for (let index = 0; index <= textTokens.length - phraseTokens.length; index++) {
    if (phraseTokens.every((token, offset) => textTokens[index + offset] === token)) return true
  }
  return false
}

function includesAny(n: string, words: string[]) {
  const textTokens = normalizedTokens(n)
  return words.some((w) => includesPhraseByWholeTokens(textTokens, w))
}

function hasHandoffAction(n: string) {
  return includesAny(n, [
    'اريد',
    'بدي',
    'ابي',
    'ابغي',
    'ابغى',
    'احتاج',
    'محتاج',
    'ممكن',
    'لو سمحت',
    'حولني',
    'حوّلني',
    'وجهني',
    'وجّهني',
    'وصلني',
    'اكلم',
    'احكي',
    'اتواصل',
    'كلم',
    'راسل',
    'مراسله',
    'مراسلة',
    'رقم',
    'واتساب',
  ])
}

function hasHumanSupportTarget(n: string) {
  return includesAny(n, [
    'موظف حقيقي',
    'موظف بشري',
    'الموظف',
    'موظف',
    'شخص حقيقي',
    'انسان حقيقي',
    'الدعم البشري',
    'دعم بشري',
    'الدعم الانساني',
    'دعم انساني',
    'الاداره',
    'اداره',
    'الادمن',
    'ادمن',
    'فريق الدعم',
    'الدعم',
  ])
}

function looksLikeEmployeeLearningContext(n: string) {
  const learningContext = includesAny(n, [
    'حقوق الموظف',
    'واجبات الموظف',
    'مهام الموظف',
    'تدريب الموظف',
    'تدريب الموظفين',
    'اداره الموظفين',
    'ادارة الموظفين',
    'موارد بشريه',
    'موارد بشرية',
    'دوره للموظفين',
    'دورة للموظفين',
    'حقيبه تدريبيه للموظفين',
    'حقيبة تدريبية للموظفين',
  ])
  const explicitHandoff = includesAny(n, ['حولني', 'وجهني', 'اكلم', 'احكي', 'اتواصل', 'رقم', 'واتساب', 'الدعم البشري', 'دعم بشري'])
  return learningContext && !explicitHandoff
}

export function wantsHumanSupport(message: string) {
  const n = normalizeArabic(message)
  if (!n) return false
  if (looksLikeEmployeeLearningContext(n)) return false

  const explicitHumanPhrase = includesAny(n, [
    'موظف حقيقي',
    'موظف بشري',
    'شخص حقيقي',
    'انسان حقيقي',
    'الدعم البشري',
    'دعم بشري',
    'الدعم الانساني',
    'دعم انساني',
    'تواصل بشري',
  ])
  if (explicitHumanPhrase && hasHandoffAction(n)) return true

  return hasHandoffAction(n) && hasHumanSupportTarget(n)
}

function looksLikeQuestion(message: string) {
  const n = normalizeArabic(message)
  return /[؟?]/.test(message) || includesAny(n, [
    'كم',
    'متي',
    'متى',
    'كيف',
    'هل',
    'شو',
    'ما هو',
    'ما هي',
    'اين',
    'وين',
    'ليش',
    'لماذا',
    'ما الذي',
  ])
}

export function looksLikeHumanHandoffDetails(message: string) {
  const raw = String(message || '').trim()
  const n = normalizeArabic(raw)
  if (raw.length < 8) return false
  if (looksLikeQuestion(raw)) return false
  if (wantsHumanSupport(raw) && raw.length >= 24) return true
  if (includesAny(n, ['اسمي', 'انا اسمي', 'الاسم', 'اسمي هو', 'انا اسمي هو'])) return true
  if (includesAny(n, ['موضوعي', 'الموضوع', 'بخصوص', 'بشان', 'بشأن', 'خصوص التسجيل', 'خصوص الدفع', 'خصوص الرسوم'])) return true
  return raw.length >= 28
}

type HumanHandoffIntentDecision = {
  wantsHumanSupport: boolean
  isHandoffDetails: boolean
  isAcademicOrServiceQuestion: boolean
  confidence: number
  reason?: string
}

function parseJsonObject(text: string): any | null {
  const raw = String(text || '').trim()
  if (!raw) return null
  try { return JSON.parse(raw) } catch (error) { console.warn('Failed to parse human handoff JSON directly; trying extracted object.', error) }
  const match = raw.match(/\{[\s\S]*\}/)
  if (!match) return null
  try { return JSON.parse(match[0]) } catch (error) { console.warn('Failed to parse extracted human handoff JSON object.', error); return null }
}

function normalizeConfidence(value: unknown) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(1, n))
}

function fallbackHumanHandoffIntent(message: string, context?: { promptActive?: boolean }): HumanHandoffIntentDecision {
  const wants = wantsHumanSupport(message)
  const question = looksLikeQuestion(message)
  return {
    wantsHumanSupport: wants,
    isHandoffDetails: Boolean(context?.promptActive && !question && looksLikeHumanHandoffDetails(message)),
    isAcademicOrServiceQuestion: question,
    confidence: wants ? 0.72 : 0.35,
    reason: 'fallback-rule',
  }
}

export async function analyzeHumanHandoffIntent(message: string, context?: {
  promptActive?: boolean
  handoffOpen?: boolean
  recentMessages?: Array<{ role: string; content: string }>
}) {
  const raw = String(message || '').trim()
  const fallback = fallbackHumanHandoffIntent(raw, context)
  if (!raw) return fallback
  const ready = await ensureGeminiKey().catch(() => false)
  if (!ready) return fallback
  try {
    const recent = (context?.recentMessages || []).slice(-8).map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: String(m.content || '').slice(0, 700),
    }))
    const result = await geminiCompleteJson({
      system: [
        'أنت مصنّف نية دلالي لمحادثة واتساب في منصة أكاديمية. لا تكتب رداً للمستخدم؛ أرجع JSON فقط.',
        'حلل الرسالة الأخيرة ضمن سياق المحادثة، ولا تعتمد على كلمة منفردة مثل بخصوص أو دعم أو موظف دون فهم الجملة.',
        'wantsHumanSupport=true فقط إذا كان المستخدم يريد بوضوح نقله إلى إنسان/خدمة عملاء/دعم فني/إدارة/موظف يتابع معه.',
        'isHandoffDetails=true فقط إذا كان المستخدم يكتب اسمه وموضوعه/بياناته بعد أن طُلب منه ذلك، وليس إذا كان يسأل سؤالاً معرفياً أو أكاديمياً.',
        'إذا كانت الرسالة سؤالاً عن البرامج أو التخصصات أو الرسوم أو التسجيل أو الشهادات، اجعل isAcademicOrServiceQuestion=true و isHandoffDetails=false حتى لو احتوت كلمة مثل بخصوص.',
        'إذا قال المستخدم إن لديه شركة تدريب أو يريد تعاوناً/شراكة/اعتماداً/وكالة مع الأكاديمية، فهذا طلب تعاون مؤسسي أو وكالة واعتماد وليس طلب موظف بشري؛ لا تجعل wantsHumanSupport=true إلا إذا طلب صراحة موظفاً أو تحويلاً لإنسان.',
        'قرّر من معنى الرسالة وسياقها فقط، ولا تستخدم قائمة أمثلة أو عبارات محفوظة كقواعد قرار.',
        'أرجع JSON بالشكل: {"wantsHumanSupport":boolean,"isHandoffDetails":boolean,"isAcademicOrServiceQuestion":boolean,"confidence":0.0,"reason":"..."}',
      ].join('\n'),
      history: [{
        role: 'user',
        text: JSON.stringify({
          promptActive: Boolean(context?.promptActive),
          handoffOpen: Boolean(context?.handoffOpen),
          recentMessages: recent,
          lastMessage: raw,
        }, null, 2),
      }],
      temperature: 0,
      maxOutputTokens: 400,
      // Step 7i: explicit purpose so the auto ranking for ANALYSIS
      // applies to the handoff classifier (governed shim).
      purpose: 'ANALYSIS',
      taskType: 'HANDOFF_INTENT',
    })
    const parsed = parseJsonObject(result)
    if (!parsed) return fallback
    const decision: HumanHandoffIntentDecision = {
      wantsHumanSupport: Boolean(parsed.wantsHumanSupport),
      isHandoffDetails: Boolean(parsed.isHandoffDetails),
      isAcademicOrServiceQuestion: Boolean(parsed.isAcademicOrServiceQuestion),
      confidence: normalizeConfidence(parsed.confidence),
      reason: String(parsed.reason || '').slice(0, 220) || undefined,
    }
    if (decision.isAcademicOrServiceQuestion) decision.isHandoffDetails = false
    return decision
  } catch (error: any) {
    console.warn('human handoff intent analysis failed:', String(error?.message || error).slice(0, 220))
    return fallback
  }
}

export async function hasOpenHumanHandoffRequest(args: {
  userId?: string | null
  sourceRef?: string | null
  email?: string | null
  phone?: string | null
  days?: number
}) {
  const days = args.days ?? 7
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
  const refs = Array.from(new Set([args.sourceRef, args.userId].filter((v): v is string => Boolean(v))))
  const or: any[] = []
  if (args.userId) or.push({ requesterId: args.userId })
  for (const ref of refs) or.push({ sourceRef: ref })
  if (args.email) or.push({ email: args.email })
  if (args.phone) or.push({ phone: args.phone })
  if (!or.length) return false

  const open = await db.humanHandoffRequest.findFirst({
    where: {
      // Academic waiting tickets share the inbox, but are not requests to contact support.
      source: { in: ['CHAT', 'WHATSAPP'] },
      status: { in: ['NEW', 'IN_PROGRESS'] },
      createdAt: { gte: since },
      OR: or,
    },
    select: { id: true },
    orderBy: { createdAt: 'desc' },
  }).catch(() => null)
  if (open) return true

  // احتياط مؤقت إذا لم يكن جدول HumanHandoffRequest موجوداً في قاعدة الإنتاج بعد.
  const fallbackOr: any[] = []
  for (const ref of refs) fallbackOr.push({ message: { contains: `مرجع المحادثة: ${ref}` } })
  if (args.email) fallbackOr.push({ email: args.email })
  if (args.phone) fallbackOr.push({ phone: args.phone })
  if (!fallbackOr.length) return false
  const fallback = await db.contactMessage.findFirst({
    where: {
      subject: 'طلب تواصل بشري من الوكيل الذكي',
      handled: false,
      createdAt: { gte: since },
      OR: fallbackOr,
    },
    select: { id: true },
    orderBy: { createdAt: 'desc' },
  }).catch(() => null)
  return !!fallback
}

export async function hasRecentHumanHandoffRequest(userId: string, days = 7) {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { email: true, phone: true },
  }).catch(() => null)
  return hasOpenHumanHandoffRequest({
    userId,
    sourceRef: userId,
    email: user?.email || null,
    phone: user?.phone || null,
    days,
  })
}

export function hadRecentHumanSupportPrompt(messages: Array<{ role: string; content: string }>) {
  const recent = messages.slice(-8)
  return recent.some((m) => m.role === 'user' && wantsHumanSupport(m.content))
}

// The in-platform student chat may file an administrative request. Its
// action must be explicit: «أريد شرح إدارة الموارد البشرية» contains both
// «أريد» and «إدارة» but is NOT a request to speak with administration.
// Keep the existing shared/WhatsApp intent functions unchanged.
export function wantsPlatformChatHumanSupport(message: string): boolean {
  const n = normalizeArabic(message)
  if (!wantsHumanSupport(message)) return false
  const actualContactAction = includesAny(n, [
    'حولني', 'وجهني', 'وصلني', 'اكلم', 'احكي مع', 'اتواصل',
    'تواصل مع', 'التواصل مع', 'التحدث مع', 'تكلم مع',
    'راسل', 'مراسله', 'رقم', 'واتساب',
  ])
  const directStaffRequest = includesAny(n, [
    'اريد موظف', 'بدي موظف', 'احتاج موظف', 'ابي موظف',
    'اريد الاداره', 'بدي الاداره', 'احتاج الاداره',
    'اريد الدعم', 'بدي الدعم', 'اريد شخص حقيقي',
  ])
  return actualContactAction || directStaffRequest
}

// Only an ASSISTANT message actually asking for name and topic opens a
// pending details step. An old USER request or the confirmation «وصلنا
// اسمك وموضوعك» must not turn subsequent academic questions into handoffs.
export function hasPendingPlatformChatHandoffDetailsPrompt(messages: Array<{ role: string; content: string }>): boolean {
  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant')
  if (!lastAssistant) return false
  const n = normalizeArabic(lastAssistant.content)
  if (includesAny(n, ['تم استلام طلبك', 'وصلنا اسمك', 'طلبك السابق'])) return false
  const requestedDetails = includesAny(n, [
    'اذكر', 'اكتب', 'ارسل', 'زودني', 'اعطني',
    'ما اسمك', 'شو اسمك', 'نحتاج منك',
  ])
  return requestedDetails && includesAny(n, ['اسمك', 'الاسم']) &&
    includesAny(n, ['موضوعك', 'وموضوعك', 'موضوع الطلب', 'وموضوع الطلب', 'سبب التواصل', 'سبب الطلب', 'الموضوع'])
}

export function looksLikePlatformChatHandoffDetails(message: string): boolean {
  const n = normalizeArabic(message)
  if (n.length < 5 || looksLikeQuestion(message)) return false
  // An answer request (even WITHOUT a question mark) remains an AI task.
  if (includesAny(n, [
    'ملخص', 'لخص', 'تلخيص', 'شرح', 'اشرح', 'فسر', 'تفسير',
    'نبذه', 'معلومات عن', 'وضح', 'توضيح', 'اهداف البرنامج',
    'مسار البرنامج',
  ])) return false
  // Do not accept arbitrary text length or «بخصوص» alone as evidence.
  return includesAny(n, [
    'اسمي', 'انا اسمي', 'الاسم', 'موضوعي', 'موضوع الطلب',
    'سبب التواصل', 'سبب الطلب',
  ])
}

export const HUMAN_HANDOFF_ACTIVE_NOTE = '\n\nملاحظة: طلبك السابق للتواصل مع الإدارة ما زال مسجلاً لدى الفريق، ويمكنك متابعة أسئلتك هنا إلى حين تواصل الموظف المختص معك.'

async function officialContactLines() {
  const contact = await getOfficialContact().catch(() => ({ phones: [], whatsapps: [], phone: '', whatsapp: '' } as any))
  const numbers = Array.from(new Set([contact.whatsapp, ...(contact.whatsapps || []), contact.phone, ...(contact.phones || [])].map((v: unknown) => String(v || '').trim()).filter(Boolean)))
  return numbers.length ? numbers.map((n) => `📞 ${n}`).join('\n') : 'هاي المعلومة مش متوفرة عندي هلأ، تواصل مع الإدارة'
}

export async function getHumanHandoffConfirmationReply() {
  const lines = await officialContactLines()
  return [
    'تم استلام طلبك وتحويله لفريق الإدارة 🌟',
    '',
    'وصلنا اسمك وموضوعك، وسيقوم موظف مختص بمراجعة الطلب والتواصل معك عبر الأرقام الرسمية أو من خلال بيانات التواصل المسجلة لديك.',
    '',
    'للاستعجال يمكنك أيضًا مراسلة الإدارة مباشرة على:',
    lines,
  ].join('\n')
}

export function withHumanHandoffActiveNote(reply: string) {
  if (!reply.trim()) return reply
  if (reply.includes('طلبك السابق للتواصل مع الإدارة')) return reply
  return `${reply.trim()}${HUMAN_HANDOFF_ACTIVE_NOTE}`
}

export function shouldCreateHumanHandoffForOpenConversation(existingOpenRequest: unknown): boolean {
  return !existingOpenRequest
}

export function prepareEncryptedVisitorPhone(rawPhone?: string | null) {
  const raw = String(rawPhone || '').trim()
  if (!raw) return { phoneMasked: '', phoneHash: '', phoneEncrypted: '' }
  const phoneMasked = maskWhatsAppPhone(raw)
  const phoneHash = whatsappWaIdHash(raw)
  let phoneEncrypted = ''
  if (hasSecretEncryptionKey()) {
    try { phoneEncrypted = encryptSecret(raw) } catch { phoneEncrypted = '' }
  }
  return { phoneMasked, phoneHash, phoneEncrypted }
}

export function decryptHumanHandoffPhoneForAdmin(record: { phoneEncrypted?: string | null; phoneMasked?: string | null; phone?: string | null }) {
  const encrypted = String(record.phoneEncrypted || '').trim()
  if (encrypted && isEncryptedSecret(encrypted)) {
    try { return decryptSecret(encrypted) } catch { return record.phoneMasked || record.phone || '' }
  }
  return record.phoneMasked || record.phone || ''
}

type HandoffArgs = {
  user: { id?: string | null; name?: string | null; email?: string | null; phone?: string | null; rawPhone?: string | null; role?: string | null }
  message: string
  source: 'CHAT' | 'WHATSAPP' | 'CAMPUS'
  sourceRef?: string | null
  // Campus desks carry their own subject/link; the creation, dedupe, admin
  // notification, contact inbox and audit trail stay this one service.
  subject?: string
  title?: string
  link?: string
  event?: string
  excludeAdminId?: string | null
}

// Serialize the lookup and write across instances, even when there is no ticket yet.
// Mail is dispatched only after commit and never while holding the requester lock.
export async function createHumanHandoffRequest(args: HandoffArgs) {
  const requester = args.user.id
  if (args.source !== 'CAMPUS' || !requester) return saveHandoff(args, db, notifyHandoffAdmins)
  const alerts: Parameters<typeof notifyHandoffAdmins>[] = []
  const result = await db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${requester} FOR UPDATE`
    return saveHandoff(args, tx, async (...alert) => { alerts.push(alert) })
  })
  if (result.ok) for (const alert of alerts) await notifyHandoffAdmins(...alert)
  return result
}

async function saveHandoff(args: HandoffArgs,
  store: Pick<typeof db, 'humanHandoffRequest' | 'contactMessage' | 'user' | 'auditLog'>,
  notify: typeof notifyHandoffAdmins) {
  // The campus inbox, ticket and audit must commit together. Preserve legacy channel handling.
  function optional(error: unknown) {
    if (args.source === 'CAMPUS') throw error
    return null
  }
  const subject = String(args.message || '').trim().slice(0, 1500)
  if (!subject) return { ok: false, created: false }
  const requestSubject = (args.subject || 'طلب تواصل بشري من الوكيل الذكي').slice(0, 300)
  const title = args.title || 'طلب تواصل بشري من الوكيل الذكي'

  const existing = await store.humanHandoffRequest.findFirst({
    where: {
      source: args.source,
      sourceRef: args.sourceRef || args.user.id || null,
      // A campus desk is shared by everyone: dedupe is per requester there,
      // never across accounts asking at the same desk.
      ...(args.source === 'CAMPUS' && args.user.id ? { requesterId: args.user.id } : {}),
      status: { in: ['NEW', 'IN_PROGRESS'] },
    },
    select: { id: true, message: true, contactMessageId: true },
    orderBy: { createdAt: 'desc' },
  }).catch(optional)
  if (existing && !shouldCreateHumanHandoffForOpenConversation(existing)) {
    // A follow-up on an open campus ticket is appended and re-notified,
    // never swallowed by dedupe (Haris: «كتبت ولم يصل شيء»).
    if (args.source === 'CAMPUS' && !existing.message.split('\n\nمتابعة من صاحب الطلب:\n').includes(subject)) {
      const appended = (existing.message + '\n\nمتابعة من صاحب الطلب:\n' + subject)
      if (appended.length > 6000) return { ok: false, created: false, id: existing.id, full: true }
      await store.humanHandoffRequest.update({ where: { id: existing.id }, data: { message: appended } }).catch(optional)
      if (existing.contactMessageId) await store.contactMessage.update({ where: { id: existing.contactMessageId },
        data: { message: appended.slice(0, 3000) } }).catch(optional)
      const admins = (await store.user.findMany({ where: { role: 'ADMIN', status: 'ACTIVE' },
        select: { id: true, email: true } }).catch(error => { optional(error); return [] })).filter((a) => a.id !== args.excludeAdminId)
      const link = args.link || '/admin?tab=campus'
      const appUrl = (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || process.env.NEXTAUTH_URL || '').replace(/\/$/, '')
      await notify(admins,
        ['متابعة على طلب مراجعة مفتوح بالمقر', requestSubject, '', subject].join('\n'),
        link, appUrl ? appUrl + link : link, title, args.event || 'HUMAN_HANDOFF_REQUEST')
      await store.auditLog.create({ data: { actorId: args.user.id || null, actorName: args.user.name || 'مستخدم المقر',
        action: 'HUMAN_HANDOFF_FOLLOW_UP', entity: 'HumanHandoff', entityId: existing.id,
        details: JSON.stringify({ source: args.source, sourceRef: args.sourceRef || null, subject }).slice(0, 3000) } }).catch(optional)
      return { ok: true, created: false, appended: true, id: existing.id }
    }
    return { ok: true, created: false, id: existing.id }
  }

  const admins = (await store.user.findMany({
    where: { role: 'ADMIN', ...(args.source === 'CAMPUS' ? { status: 'ACTIVE' } : {}) },
    select: { id: true, email: true },
  }).catch(error => { optional(error); return [] })).filter((admin) => admin.id !== args.excludeAdminId)
  const displayName = args.user.name || (args.source === 'WHATSAPP' ? 'زائر واتساب' : 'مستخدم غير محدد الاسم')
  const phonePrivacy = prepareEncryptedVisitorPhone(args.user.rawPhone || args.user.phone)
  const safePhoneForDisplay = phonePrivacy.phoneMasked || args.user.phone || ''
  const contact = [args.user.email, safePhoneForDisplay].filter(Boolean).join(' / ') || 'لا توجد بيانات تواصل مسجلة'
  const link = args.link || (args.source === 'CHAT' && args.user.id ? `/admin?userId=${encodeURIComponent(args.user.id)}` : '/admin?tab=messages')
  const appUrl = (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || process.env.NEXTAUTH_URL || '').replace(/\/$/, '')
  const absoluteLink = appUrl ? `${appUrl}${link}` : link
  const body = [
    `طلب المستخدم ${displayName} التواصل مع موظف بشري.`,
    `المصدر: ${args.source === 'CHAT' ? 'محادثة الوكيل داخل المنصة' : args.source === 'CAMPUS' ? 'مقر الأكاديمية الافتراضي' : 'واتساب الرسمي'}.`,
    args.subject ? `الموضوع: ${requestSubject}.` : '',
    `بيانات التواصل: ${contact}.`,
    args.sourceRef ? `مرجع المحادثة: ${args.sourceRef}.` : '',
    '',
    `موضوع المستخدم: ${subject}`,
  ].filter(Boolean).join('\n')

  const contactMessage = await store.contactMessage.create({
    data: {
      name: displayName.slice(0, 120),
      email: (args.user.email || 'human-handoff@aactacademy.local').slice(0, 180),
      phone: safePhoneForDisplay || null,
      subject: requestSubject,
      message: body.slice(0, 3000),
    },
    select: { id: true },
  }).catch(optional)

  const handoffRequest = await store.humanHandoffRequest.create({
    data: {
      requesterId: args.user.id || null,
      source: args.source,
      sourceRef: args.sourceRef || args.user.id || null,
      name: displayName.slice(0, 120),
      email: args.user.email || null,
      phone: safePhoneForDisplay || null,
      phoneMasked: phonePrivacy.phoneMasked || null,
      phoneHash: phonePrivacy.phoneHash || null,
      phoneEncrypted: phonePrivacy.phoneEncrypted || null,
      subject: requestSubject,
      message: subject,
      status: 'NEW',
      contactMessageId: contactMessage?.id || null,
    },
    select: { id: true },
  }).catch(optional)

  await notify(admins, body, link, absoluteLink, title, args.event || 'HUMAN_HANDOFF_REQUEST')

  await store.auditLog.create({
    data: {
      actorId: args.user.id || null,
      actorName: displayName,
      action: 'HUMAN_HANDOFF_REQUEST_SUBMITTED',
      entity: 'HumanHandoff',
      entityId: handoffRequest?.id || args.sourceRef || args.user.id || null,
      details: JSON.stringify({ source: args.source, sourceRef: args.sourceRef || null, contact, subject }).slice(0, 3000),
    },
  }).catch(optional)

  return { ok: true, created: true, id: handoffRequest?.id || null }
}

export async function notifyHandoffAdmins(admins: { id: string; email: string }[], body: string,
  link: string, absoluteLink: string, title: string, event: string) {
  if (admins.length) {
    await db.notification.createMany({
      data: admins.map((admin) => ({
        userId: admin.id,
        type: 'AGENT',
        title: title,
        body: body.slice(0, 1800),
        link,
      })),
    }).catch(() => {})
  }

  const adminEmails = Array.from(new Set(admins.map((admin) => admin.email).filter((email): email is string => Boolean(email))))
  if (adminEmails.length) {
    // Keep campus ticket details in the authenticated admin view, not in email.
    const campusTicket = event === 'CAMPUS_TICKET_REQUEST'
    const mailSubject = campusTicket ? 'تنبيه مراجعة من المقر' : title
    const mailBody = campusTicket ? 'يوجد طلب مراجعة أو متابعة في مقر الأكاديمية. افتح لوحة الإدارة للاطّلاع على التفاصيل.' : body
    const html = makeBasicEmailHtml(mailSubject, mailBody, absoluteLink)
    const result: any = await sendMail({ to: adminEmails, subject: mailSubject, html, text: mailBody }).catch((e: any) => ({ ok: false, error: e?.message || 'mail failed' }))
    await db.emailLog.create({
      data: {
        to: adminEmails.join(','),
        subject: mailSubject,
        event,
        status: result?.ok ? (result?.skipped ? 'SKIPPED' : 'SENT') : 'FAILED',
        error: result?.ok ? null : (result?.error || 'mail failed'),
      },
    }).catch(() => {})
  }
}

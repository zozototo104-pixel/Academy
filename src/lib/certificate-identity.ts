import { createHash, randomBytes } from 'crypto'
import { Prisma } from '@prisma/client'

type Tx = Prisma.TransactionClient

function pad(n: number, width = 5) {
  return String(n).padStart(width, '0')
}

export async function nextCertificateSerial(tx: Tx) {
  const rows = await tx.$queryRaw<Array<{ value: bigint | number }>>`SELECT nextval('"Certificate_serial_seq"') AS value`
  const next = Number(rows[0]?.value || 0)
  if (!Number.isFinite(next) || next <= 0) throw new Error('CERTIFICATE_SERIAL_SEQUENCE_UNAVAILABLE')
  return `AACT-C-${new Date().getFullYear()}-${pad(next, 5)}`
}

export function createCertificateQrToken() {
  return randomBytes(16).toString('hex')
}

// Shared structural gate for admin list actions and server-side restoration.
// Academic, financial and relationship checks still run transactionally on restore.
export function certificateRestorationBlockReason(cert: {
  valid?: boolean | null; revokedAt?: Date | string | null; revokedById?: string | null;
  revokedReason?: string | null; agentId?: string | null; type?: string | null;
  legacy?: boolean | null; admissionId?: string | null;
  comprehensiveExamId?: string | null; userId?: string | null;
}): string | null {
  if (cert.valid && !cert.revokedAt) return 'الشهادة سارية بالفعل'
  if (!cert.revokedAt || !cert.revokedById || !cert.revokedReason?.trim() || cert.agentId ||
      !['PROGRAM_COMPLETION', 'COMPREHENSIVE_EXAM'].includes(cert.type || '')) {
    return 'هذه الشهادة لا تقبل إعادة الاعتماد من هذا المسار؛ راجع سبب الإيقاف الأصلي'
  }
  if (!cert.legacy && cert.type === 'PROGRAM_COMPLETION' && !cert.admissionId) {
    return 'تعذر تحديد طلب الالتحاق الأصلي للشهادة؛ يلزم التحقق الإداري من الربط قبل إعادة الاعتماد'
  }
  if (cert.type === 'COMPREHENSIVE_EXAM' && (!cert.comprehensiveExamId || !cert.userId)) {
    return 'تعذر ربط الشهادة بالامتحان والطالب'
  }
  return null
}

// Durable, per-certificate/channel delivery claims. An uncertain provider
// response must not cause a second delivery on a browser retry.
export type NoticeChannel = 'email' | 'whatsapp'
export type NoticeStatus = 'READY' | 'BLOCKED' | 'SENDING' | 'SENT' | 'RETRYABLE' | 'UNKNOWN'
export type NoticeDeliveryStatus = 'SENT' | 'DELIVERED' | 'READ' | 'FAILED'
export type NoticeView = { status: NoticeStatus; at?: string; message?: string; deliveryStatus?: NoticeDeliveryStatus }
export type NoticeOutcome = { status: 'SENT' | 'RETRYABLE' | 'UNKNOWN'; message?: string; providerMessageId?: string }
type StoredNotice = {
  status: 'SENDING' | NoticeOutcome['status']; claimId?: string; at: string; version: 1
  message?: string; providerMessageId?: string; deliveryStatus?: NoticeDeliveryStatus
}
export interface NoticeLedger {
  read(key: string): Promise<string | null>
  insert(key: string, value: string): Promise<boolean>
  compareAndSet(key: string, previous: string, value: string): Promise<boolean>
}
export function createCertificateNoticeLedger(client: Pick<Tx, 'setting'>): NoticeLedger {
  return {
    async read(key) {
      return (await client.setting.findUnique({ where: { key }, select: { value: true } }))?.value ?? null
    },
    async insert(key, value) {
      return (await client.setting.createMany({ data: [{ key, value }], skipDuplicates: true })).count === 1
    },
    async compareAndSet(key, previous, value) {
      return (await client.setting.updateMany({ where: { key, value: previous }, data: { value } })).count === 1
    },
  }
}
const NOTICE_IN_FLIGHT_MS = 10 * 60_000
const NOTICE_UNKNOWN_MESSAGE = 'نتيجة الإرسال غير مؤكدة. راجع سجل المزوّد قبل أي إعادة إرسال.'
const NOTICE_DELIVERY_FAILED = 'أكدت Meta فشل تسليم الرسالة. صحّح السبب ثم أعد إرسال واتساب فقط.'

export function certificateNoticeKey(id: string, channel: NoticeChannel) {
  return 'CERTIFICATE_STUDENT_NOTICE_V1:' + id + ':' + channel
}
export function certificateNoticeCallback(id: string, claimId: string) {
  return 'aact-cert-notice-v1:' + id + ':' + claimId
}
function parseNotice(raw: string | null): StoredNotice | null {
  if (raw === null) return null
  try {
    const v = JSON.parse(raw) as StoredNotice
    if (v.version !== 1 || !Number.isFinite(Date.parse(v.at)) ||
        !['SENT', 'RETRYABLE', 'UNKNOWN', 'SENDING'].includes(v.status) ||
        (v.status === 'SENDING' && !v.claimId)) return null
    return v
  } catch { return null }
}
export function noticeView(raw: string | null, now = Date.now()): NoticeView {
  if (raw === null) return { status: 'READY' }
  const v = parseNotice(raw)
  if (!v) return { status: 'UNKNOWN', message: 'سجل الإشعار غير صالح؛ يحتاج مراجعة الإدارة.' }
  switch (v.status) {
    case 'SENT': return { status: 'SENT', at: v.at, deliveryStatus: v.deliveryStatus }
    case 'RETRYABLE': return { status: 'RETRYABLE', at: v.at, message: v.message, deliveryStatus: v.deliveryStatus }
    case 'UNKNOWN': return { status: 'UNKNOWN', at: v.at, message: v.message || NOTICE_UNKNOWN_MESSAGE }
    case 'SENDING':
      return now - Date.parse(v.at) >= NOTICE_IN_FLIGHT_MS
        ? { status: 'UNKNOWN', at: v.at, message: NOTICE_UNKNOWN_MESSAGE }
        : { status: 'SENDING', at: v.at, message: 'يوجد طلب إرسال قيد التنفيذ.' }
  }
}
export function noticeCanSend(v: NoticeView) {
  return v.status === 'READY' || v.status === 'RETRYABLE'
}
export function isNoticeDeliveryStatus(value: string): value is NoticeDeliveryStatus {
  return ['SENT', 'DELIVERED', 'READ', 'FAILED'].includes(value)
}
// A delivered/read message cannot become a failed retry just because an
// older status event arrives later. A confirmed failed attempt is terminal.
export function advanceNoticeDelivery(current: NoticeDeliveryStatus | undefined, incoming: NoticeDeliveryStatus): NoticeDeliveryStatus {
  if (current === 'FAILED' || current === 'READ') return current
  if (current === 'DELIVERED') return incoming === 'READ' ? 'READ' : current
  return incoming
}
// Only Meta's verified webhook can supply this correlation. The random
// claim survives the HTTP result and prevents callbacks for older attempts
// from unlocking a newer send, even when a callback beats the HTTP response.
export async function applyCertificateNoticeDelivery(
  ledger: NoticeLedger, callback: unknown, providerMessageId: string, incoming: string,
): Promise<boolean> {
  const match = typeof callback === 'string' && /^aact-cert-notice-v1:([A-Za-z0-9_-]{1,128}):([a-f0-9]{32})$/.exec(callback)
  if (!match || !providerMessageId || !isNoticeDeliveryStatus(incoming)) return false
  const key = certificateNoticeKey(match[1], 'whatsapp')
  for (let i = 0; i < 8; i++) {
    const raw = await ledger.read(key)
    const v = parseNotice(raw)
    if (!raw || !v || v.claimId !== match[2] || (v.providerMessageId && v.providerMessageId !== providerMessageId)) return false
    const deliveryStatus = advanceNoticeDelivery(v.deliveryStatus, incoming)
    if (v.deliveryStatus === deliveryStatus && v.providerMessageId === providerMessageId) return true
    const next: StoredNotice = { ...v, status: deliveryStatus === 'FAILED' ? 'RETRYABLE' : 'SENT',
      providerMessageId, deliveryStatus, message: deliveryStatus === 'FAILED' ? NOTICE_DELIVERY_FAILED : undefined, at: new Date().toISOString() }
    if (await ledger.compareAndSet(key, raw, JSON.stringify(next))) return true
  }
  throw new Error('CERTIFICATE_NOTICE_DELIVERY_CONTENTION')
}
// Status receipts cover a webhook without opaque callback data (including
// a FAILED event that arrives before the outbound conversation is archived).
export const CERTIFICATE_NOTICE_RECEIPT_PREFIX = 'CERTIFICATE_NOTICE_RECEIPT_V1:'
// The provider ID is opaque; no phone, student data or certificate token is stored.
export function certificateNoticeReceiptKey(messageId: string) {
  return CERTIFICATE_NOTICE_RECEIPT_PREFIX + createHash('sha256').update(messageId).digest('hex')
}
export async function recordCertificateNoticeReceipt(ledger: NoticeLedger, key: string, incoming: NoticeDeliveryStatus) {
  for (let i = 0; i < 8; i++) {
    const raw = await ledger.read(key)
    const previous = raw !== null && isNoticeDeliveryStatus(raw) ? raw : undefined
    const next = advanceNoticeDelivery(previous, incoming)
    if (raw === next) return
    if (raw === null ? await ledger.insert(key, next) : await ledger.compareAndSet(key, raw, next)) return
  }
  throw new Error('CERTIFICATE_NOTICE_RECEIPT_CONTENTION')
}
export async function reconcileCertificateNoticeReceipt(
  ledger: NoticeLedger, id: string, readReceipt: (messageId: string) => Promise<string | null>,
): Promise<string | null> {
  const key = certificateNoticeKey(id, 'whatsapp')
  const raw = await ledger.read(key)
  const v = parseNotice(raw)
  if (!v?.providerMessageId || !v.claimId) return raw
  const receipt = await readReceipt(v.providerMessageId)
  if (receipt && isNoticeDeliveryStatus(receipt)) {
    await applyCertificateNoticeDelivery(ledger, certificateNoticeCallback(id, v.claimId), v.providerMessageId, receipt)
    return ledger.read(key)
  }
  return raw
}
export function isDefinitiveWhatsAppRejection(httpStatus: number, errorCode: unknown, hasMessageId: boolean) {
  // A structured Meta 4xx error without a message ID is a rejection;
  // transport failures, gateway timeouts and 5xx remain ambiguous.
  return httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 &&
    typeof errorCode === 'number' && Number.isInteger(errorCode) && errorCode > 0 && !hasMessageId
}
export async function dispatchCertificateNotice(
  ledger: NoticeLedger,
  key: string,
  prepare: () => Promise<string | null>,
  send: (claimId: string) => Promise<NoticeOutcome>,
): Promise<{ view: NoticeView; newlySent: boolean; providerMessageId?: string }> {
  const previous = await ledger.read(key)
  const initial = noticeView(previous)
  if (!noticeCanSend(initial)) return { view: initial, newlySent: false }
  const blocked = await prepare()
  if (blocked) return { view: { status: 'BLOCKED', message: blocked }, newlySent: false }
  const claimId = randomBytes(16).toString('hex')
  const claim = JSON.stringify({ version: 1, status: 'SENDING', claimId, at: new Date().toISOString() })
  const won = previous === null ? await ledger.insert(key, claim) : await ledger.compareAndSet(key, previous, claim)
  if (!won) return { view: noticeView(await ledger.read(key)), newlySent: false }
  let outcome: NoticeOutcome
  try { outcome = await send(claimId) }
  catch { outcome = { status: 'UNKNOWN', message: NOTICE_UNKNOWN_MESSAGE } }
  const result = JSON.stringify({ ...outcome, claimId, version: 1, at: new Date().toISOString() })
  try {
    if (await ledger.compareAndSet(key, claim, result)) {
      return { view: noticeView(result), newlySent: outcome.status === 'SENT', providerMessageId: outcome.providerMessageId }
    }
    // A verified webhook may already have resolved this claim. Never
    // overwrite it with the later HTTP outcome.
    return { view: noticeView(await ledger.read(key)), newlySent: outcome.status === 'SENT', providerMessageId: outcome.providerMessageId }
  } catch {
    return { view: { status: 'UNKNOWN', message: NOTICE_UNKNOWN_MESSAGE }, newlySent: false }
  }
}

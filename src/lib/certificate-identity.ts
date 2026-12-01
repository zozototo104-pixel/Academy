import { randomBytes } from 'crypto'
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

// Durable, per-certificate/channel delivery claims. An uncertain provider
// response must not cause a second delivery on a browser retry.
export type NoticeChannel = 'email' | 'whatsapp'
export type NoticeStatus = 'READY' | 'BLOCKED' | 'SENDING' | 'SENT' | 'RETRYABLE' | 'UNKNOWN'
export type NoticeView = { status: NoticeStatus; at?: string; message?: string }
export type NoticeOutcome = { status: 'SENT' | 'RETRYABLE' | 'UNKNOWN'; message?: string; providerMessageId?: string }
type StoredNotice = (NoticeOutcome | { status: 'SENDING'; claimId: string }) & { at: string; version: 1 }
export interface NoticeLedger {
  read(key: string): Promise<string | null>
  insert(key: string, value: string): Promise<boolean>
  compareAndSet(key: string, previous: string, value: string): Promise<boolean>
}
const NOTICE_IN_FLIGHT_MS = 10 * 60_000
const NOTICE_UNKNOWN_MESSAGE = 'نتيجة الإرسال غير مؤكدة. راجع سجل المزوّد قبل أي إعادة إرسال.'

export function certificateNoticeKey(id: string, channel: NoticeChannel) {
  return 'CERTIFICATE_STUDENT_NOTICE_V1:' + id + ':' + channel
}
export function noticeView(raw: string | null, now = Date.now()): NoticeView {
  if (raw === null) return { status: 'READY' }
  try {
    const v = JSON.parse(raw) as StoredNotice
    if (v.version !== 1 || !Number.isFinite(Date.parse(v.at))) throw new Error('INVALID_NOTICE')
    switch (v.status) {
      case 'SENT': return { status: 'SENT', at: v.at }
      case 'RETRYABLE': return { status: 'RETRYABLE', at: v.at, message: v.message }
      case 'UNKNOWN': return { status: 'UNKNOWN', at: v.at, message: v.message || NOTICE_UNKNOWN_MESSAGE }
      case 'SENDING':
        if (!v.claimId) throw new Error('INVALID_CLAIM')
        return now - Date.parse(v.at) >= NOTICE_IN_FLIGHT_MS
          ? { status: 'UNKNOWN', at: v.at, message: NOTICE_UNKNOWN_MESSAGE }
          : { status: 'SENDING', at: v.at, message: 'يوجد طلب إرسال قيد التنفيذ.' }
      default: throw new Error('INVALID_NOTICE_STATUS')
    }
  } catch {
    return { status: 'UNKNOWN', message: 'سجل الإشعار غير صالح؛ يحتاج مراجعة الإدارة.' }
  }
}
export function noticeCanSend(v: NoticeView) {
  return v.status === 'READY' || v.status === 'RETRYABLE'
}
export async function dispatchCertificateNotice(
  ledger: NoticeLedger,
  key: string,
  prepare: () => Promise<string | null>,
  send: () => Promise<NoticeOutcome>,
): Promise<{ view: NoticeView; newlySent: boolean; providerMessageId?: string }> {
  const previous = await ledger.read(key)
  const initial = noticeView(previous)
  if (!noticeCanSend(initial)) return { view: initial, newlySent: false }
  const blocked = await prepare()
  if (blocked) return { view: { status: 'BLOCKED', message: blocked }, newlySent: false }
  const claim = JSON.stringify({ version: 1, status: 'SENDING', claimId: randomBytes(16).toString('hex'), at: new Date().toISOString() })
  const won = previous === null ? await ledger.insert(key, claim) : await ledger.compareAndSet(key, previous, claim)
  if (!won) return { view: noticeView(await ledger.read(key)), newlySent: false }
  let outcome: NoticeOutcome
  try { outcome = await send() }
  catch { outcome = { status: 'UNKNOWN', message: NOTICE_UNKNOWN_MESSAGE } }
  const result = JSON.stringify({ ...outcome, version: 1, at: new Date().toISOString() })
  try {
    if (await ledger.compareAndSet(key, claim, result)) {
      return { view: noticeView(result), newlySent: outcome.status === 'SENT', providerMessageId: outcome.providerMessageId }
    }
    return { view: noticeView(await ledger.read(key)), newlySent: false }
  } catch {
    return { view: { status: 'UNKNOWN', message: NOTICE_UNKNOWN_MESSAGE }, newlySent: false }
  }
}

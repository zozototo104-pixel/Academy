export const modes = {
  available: 'متاح الآن',
  busy: 'مشغول',
  grading: 'يصحح الواجبات',
  teaching: 'يقدّم محاضرة',
  quiet: 'عدم الإزعاج',
  hidden: 'مخفي',
  offline: 'غير متصل',
  meeting: 'في لقاء خاص',
}
export const places = {
  lobby: 'الاستقبال',
  admissions: 'القبول',
  finance: 'المالية والمنح',
  library: 'المكتبة',
  'study-hall': 'المذاكرة',
  'lecture-hall': 'المحاضرات',
  meetings: 'اللقاءات',
  supervisor: 'الإشراف',
  admin: 'الإدارة',
  ground: 'الأرضي',
  first: 'الأول',
  second: 'الثاني',
}
export type Mode = keyof typeof modes
export type Place = keyof typeof places
export function visibleMode(
  mode: string | undefined,
  online: boolean,
  occupied: boolean,
  lecturing: boolean,
): Mode {
  if (!online || mode === 'hidden') return 'offline'
  if (mode === 'quiet') return 'quiet'
  if (occupied) return 'meeting'
  if (lecturing) return 'teaching'
  return mode && Object.hasOwn(modes, mode) ? (mode as Mode) : 'available'
}
export function mayAccept(mode: Mode, first: string | undefined, id: string) {
  return mode === 'available' && first === id
}
export function validClip(value: string) {
  return value.length <= 62000 && /^data:audio\/(webm|ogg|mp4);base64,[a-zA-Z0-9+/]+=*$/.test(value)
}
export function officePlace(role: string, view: string): Place {
  if (role === 'ADMIN') return 'admin'
  if (role === 'SUPERVISOR') return 'supervisor'
  if (view === 'apply') return 'admissions'
  if (['payments', 'scholarships', 'grants'].includes(view)) return 'finance'
  if (view === 'library') return 'library'
  return 'lobby'
}
export type Card = {
  id: string
  name: string
  title: string
  scope: string
  incoming: boolean
  mode: Mode
  state: string
  position: number
  booking: string | null
  appointment: string | null
  changed: string
  program?: string | null
}
export type OfficeDecisionAction = 'approve' | 'cancelBooking'
export type OfficeVerifiedDecision = {
  key: string
  action: OfficeDecisionAction
  time: string
  recordId: string
}
export type PendingOfficeDecision = {
  lineId: string
  action: OfficeDecisionAction
  appointment: string
  requestKey: string
  expectedChanged: string
}
export type PendingOfficeVerification = PendingOfficeDecision & { actorId: string }
export const officeVerificationIdentity = (actorId: string, lineId: string) => JSON.stringify([actorId, lineId])
export function matchesOfficeVerificationPoll(
  requested: PendingOfficeVerification | undefined,
  active: PendingOfficeVerification | undefined,
  responseActor: string,
  responseLine: string,
): boolean {
  return !!requested && !!active &&
    requested.actorId === active.actorId && active.actorId === responseActor &&
    requested.lineId === active.lineId && active.lineId === responseLine &&
    requested.requestKey === active.requestKey && requested.action === active.action &&
    requested.appointment === active.appointment && requested.expectedChanged === active.expectedChanged
}
export type OfficeDecisionReconciliation = {
  outcome: 'confirmed_own' | 'confirmed_own_state_changed' | 'changed_unattributed' | 'replaced_unattributed' | 'unchanged_unverified'
  clearError: boolean
  message: string
}
export function validOfficeRequestKey(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{16,64}$/.test(value)
}
export type Snapshot = {
  me: string
  staff: boolean
  mode: Mode
  cards: Card[]
  counts: Partial<Record<Place, number>>
  detail?: {
    id: string
    token: string | null
    description?: { type: 'offer' | 'answer'; sdp: string }
    ice?: RTCConfiguration
    posts: { id: string; mine: boolean; content: string; clip: string | null; time: string }[]
    verifiedDecision?: OfficeVerifiedDecision | null
  }
}

// Send one immutable description. A negative acknowledgement from the server
// is terminal unless it specifically indicates a temporary failure.
export async function deliverOfficeSignal(
  attempt: (signal: AbortSignal) => Promise<boolean>,
  signal: AbortSignal,
  pause: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  timeoutMs = 3000,
) {
  for (const delay of [0, 400, 1200]) {
    if (signal.aborted) return false
    if (delay) await pause(delay)
    if (signal.aborted) return false
    const request = new AbortController()
    let stop!: () => void
    const deadline = new Promise<never>((_, reject) => {
      stop = () => {
        reject(new TemporaryOfficeFailure('انتهت مهلة تهيئة الاتصال.'))
        request.abort()
      }
    })
    const timer = setTimeout(stop, timeoutMs)
    signal.addEventListener('abort', stop, { once: true })
    try {
      return (await Promise.race([attempt(request.signal), deadline])) && !signal.aborted
    } catch (e) {
      if (signal.aborted || !(e instanceof TypeError || e instanceof TemporaryOfficeFailure)) return false
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
    }
  }
  return false
}
// Distinguish official route decisions from intermediary/proxy responses.
export const OFFICE_RESPONSE_MARKER = 'x-campus-office-response'
export function isOfficeDefiniteRejection(status: number, marker: string | null): boolean {
  return marker === '1' && [401, 403, 409, 413].includes(status)
}
export class TemporaryOfficeFailure extends Error {
  constructor(message?: string, readonly status?: number) {
    super(message)
  }
}
export class OfficeRejectionError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}
export function consentMatches(grant: string | null, token: string | null) {
  return !!token && grant === token
}

export function reconcileOfficeDecision(
  pending: PendingOfficeDecision,
  card: Pick<Card, 'id' | 'scope' | 'booking' | 'appointment' | 'changed'>,
  verifiedDecision?: OfficeVerifiedDecision | null,
): OfficeDecisionReconciliation {
  if (card.id !== pending.lineId) {
    return {
      outcome: 'changed_unattributed',
      clearError: true,
      message:
        'تغيّرت حالة الموعد في السجل الرسمي دون إثبات أن طلبك السابق هو الذي حُفظ؛ راجع الحالة الحالية وسجل الإشراف قبل اتخاذ أي إجراء.',
    }
  }

  const ownProof =
    !!verifiedDecision &&
    verifiedDecision.key === pending.requestKey &&
    verifiedDecision.action === pending.action &&
    verifiedDecision.time === pending.appointment &&
    !!verifiedDecision.recordId
  // A same-time re-request has a different official version. The server now rejects the
  // old decision for that version, so the user can review the replacement rather than wait forever.
  const versionChanged = typeof card.changed === 'string' && card.changed !== pending.expectedChanged
  const changedVersionResult: OfficeDecisionReconciliation = {
    outcome: 'changed_unattributed',
    clearError: true,
    message: 'تغيّر سجل الموعد في السجل الرسمي دون إثبات أن طلبك السابق هو الذي حُفظ؛ راجع الطلب الحالي قبل اتخاذ قرار جديد.',
  }

  if (pending.action === 'approve') {
    const stateApproved =
      (card.booking === 'confirmed' || card.booking === 'current') && card.appointment === pending.appointment
    if (ownProof && stateApproved) {
      return {
        outcome: 'confirmed_own',
        clearError: true,
        message: 'تأكّد حفظ قرارك (تأكيد الموعد) في السجل الرسمي بعد التحقق من سجل الإشراف؛ لم يُكرَّر الإجراء.',
      }
    }
    if (ownProof) {
      return {
        outcome: 'confirmed_own_state_changed',
        clearError: true,
        message: 'ثبت حفظ قرارك السابق في سجل الإشراف، لكن الحالة الظاهرة للموعد لا تطابق ذلك القرار؛ راجع الحالة الحالية قبل اتخاذ إجراء جديد.',
      }
    }
    if (card.appointment && card.appointment !== pending.appointment) {
      return {
        outcome: 'replaced_unattributed',
        clearError: true,
        message:
          'تغيّر الموعد في السجل الرسمي إلى وقت مختلف دون إثبات أن طلبك السابق هو الذي حُفظ؛ راجع الموعد الحالي وسجل الإشراف قبل اتخاذ أي إجراء.',
      }
    }
    if (card.booking !== 'requested' || card.appointment !== pending.appointment) {
      return {
        outcome: 'changed_unattributed',
        clearError: true,
        message:
          'تغيّرت حالة الموعد في السجل الرسمي دون إثبات أن طلبك السابق هو الذي حُفظ؛ راجع الحالة الحالية وسجل الإشراف قبل اتخاذ أي إجراء.',
      }
    }
    if (versionChanged) return changedVersionResult
    return {
      outcome: 'unchanged_unverified',
      clearError: false,
      message: 'لم يظهر بعد دليل حفظ القرار في السجل الرسمي، وحالة الموعد لم تتغيّر. لا يمكن الجزم بأن الطلب لم يصل؛ جارٍ التحقق دون إعادة إرساله.',
    }
  }

  const slotReplaced = !!card.appointment && card.appointment !== pending.appointment
  const stateCancelled = !card.booking || slotReplaced
  if (ownProof && stateCancelled) {
    return {
      outcome: 'confirmed_own',
      clearError: true,
      message: slotReplaced
        ? 'تأكّد حفظ إلغاء الموعد السابق في السجل الرسمي بعد التحقق، ويظهر الآن موعد جديد يحتاج مراجعتك.'
        : 'تأكّد حفظ قرارك (إلغاء الموعد) في السجل الرسمي بعد التحقق من سجل الإشراف؛ لم يُكرَّر الإجراء.',
    }
  }
  if (ownProof) {
    return {
      outcome: 'confirmed_own_state_changed',
      clearError: true,
      message: 'ثبت حفظ إلغاء الموعد السابق في سجل الإشراف، لكن الحالة الظاهرة للموعد لا تطابق ذلك القرار؛ راجع الحالة الحالية قبل اتخاذ إجراء جديد.',
    }
  }
  if (slotReplaced) {
    return {
      outcome: 'replaced_unattributed',
      clearError: true,
      message:
        'تغيّر الموعد في السجل الرسمي إلى وقت مختلف دون إثبات أن طلبك السابق هو الذي حُفظ؛ راجع الموعد الحالي وسجل الإشراف قبل اتخاذ أي إجراء.',
    }
  }
  if (!card.booking) {
    return {
      outcome: 'changed_unattributed',
      clearError: true,
      message:
        'تغيّرت حالة الموعد في السجل الرسمي دون إثبات أن طلبك السابق هو الذي حُفظ؛ راجع الحالة الحالية وسجل الإشراف قبل اتخاذ أي إجراء.',
    }
  }
  if (versionChanged) return changedVersionResult
  return {
    outcome: 'unchanged_unverified',
    clearError: false,
    message: 'لم يظهر بعد دليل حفظ القرار في السجل الرسمي، وحالة الموعد لم تتغيّر. لا يمكن الجزم بأن الطلب لم يصل؛ جارٍ التحقق دون إعادة إرساله.',
  }
}

export function privateMapParticipants(viewer: string, lines: { visitor: string; host: string }[]) {
  return new Set(
    lines.filter((l) => l.visitor === viewer || l.host === viewer).flatMap((l) => [l.host, l.visitor]),
  )
}

export const officeSlotMs = 15 * 60 * 1000
type Slot = { booking: string | null; appointment: Date | null }
export function bookingStatus(row: Slot | undefined, now: Date) {
  if (!row?.appointment || !row.booking) return null
  const start = +row.appointment
  if (row.booking === 'requested') return +now < start ? 'requested' : 'expired'
  if (row.booking !== 'confirmed') return null
  if (+now < start) return 'confirmed'
  return +now < start + officeSlotMs ? 'current' : 'expired'
}
// The database orders by knock time then id. Preserve FIFO within each group.
// A booking alone never grants entry or displaces someone already inside.
export function officeQueue<T extends Slot & { state: string }>(rows: T[], now: Date) {
  const priority: T[] = [],
    regular: T[] = []
  for (const row of rows) {
    if (row.state !== 'waiting') continue
    if (bookingStatus(row, now) === 'current') priority.push(row)
    else regular.push(row)
  }
  return priority.concat(regular)
}

export function bookingLabel(state: string | null) {
  if (state === 'expired') return 'انتهى الموعد'
  if (state === 'current') return 'موعدك الآن · أولوية في الدور'
  return state === 'confirmed' ? 'موعد مؤكد' : 'طلب موعد'
}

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
export class TemporaryOfficeFailure extends Error {}
export function consentMatches(grant: string | null, token: string | null) {
  return !!token && grant === token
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

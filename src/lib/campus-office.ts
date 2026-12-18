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
    ice?: { urls: string; username: string; credential: string }
    posts: { id: string; mine: boolean; content: string; clip: string | null; time: string }[]
  }
}

import { createHash } from 'node:crypto'
import { db } from '@/lib/db'
import { enrollmentArchiveMode, OPEN_ENROLLMENT_STATUSES, studyPeriodFields } from './enrollment-status'
import { getCurrentUser } from '@/lib/auth'

export const plans = { library: 'CAMPUS_LIBRARY', voice: 'CAMPUS_VOICE' } as const
export type Plan = keyof typeof plans
export const hash = (s: string) => createHash('sha256').update(s).digest('hex')
export const voiceKey = (id: string) => 'CAMPUS_CALL_' + hash(id)
export const bookKey = (id: string) => 'CAMPUS_READ_' + hash(id)
export const sourceSelect = { storageKey:true, storageProvider:true, fileUrl:true, link:true, data:true, fileName:true, mimeType:true } as const
export function edition(b: Record<keyof typeof sourceSelect,string|null>) {
  return hash(JSON.stringify([b.storageProvider,b.storageKey,b.fileUrl,b.link,b.fileName,b.mimeType,b.data ? hash(b.data) : null]))
}
export const value = async (key:string) => (await db.setting.findUnique({where:{key}}))?.value
export async function save(key:string, value:string) {
  await db.setting.upsert({where:{key},create:{key,value},update:{value}})
}
export async function price(plan:Plan,annual=false) {
  const [cents,days] = (await value(plans[plan] + (annual?'_ANNUAL_PRICE':'_PRICE')) || '').split(':').map(Number)
  return Number.isInteger(cents) && cents > 0 && cents <= 10000000 && Number.isInteger(days) && days > 0 && days <= 366
    ? {cents,days} : null
}
export const accessUser = getCurrentUser
export function invoicePrefix(id:string, plan:Plan) {
  return 'AACT-' + (plan === 'library' ? 'LIB' : 'MIC') + '-' + hash(id).slice(0,20) + '-'
}
export async function entitlement(id:string, plan:Plan) {
  const prefix = invoicePrefix(id,plan)
  const [paid, permission] = await Promise.all([
    db.payment.findFirst({ where:{userId:id, purpose:plans[plan], invoiceNo:{startsWith:prefix}, status:'PAID',
      paidAt:{not:null}, amountCents:{gt:0}, currency:'USD', OR:[{provider:null},{provider:{not:'SANDBOX'}}]},
      orderBy:{paidAt:'desc'}, select:{invoiceNo:true,paidAt:true,method:true} }),
    plan === 'voice' ? value(voiceKey(id)) : undefined,
  ])
  const days = Number(paid?.invoiceNo.slice(prefix.length).split('-')[0])
  const receipt = paid?.paidAt && paid.method !== 'SANDBOX' && Number.isInteger(days) && days > 0 && days <= 366 ? paid : null
  const [reference,start,paused] = (permission || '').split(':')
  const approved = plan === 'voice' && !!receipt && reference === hash(receipt.invoiceNo)
  const since = plan === 'library' ? receipt?.paidAt?.getTime() : approved ? Number(start) : undefined
  const until = since ? since + days * 86400000 : null
  const manual = plan === 'voice' && permission === 'manual'
  const suspended = paused === 'paused' && approved && !!until && until > Date.now()
  return {enabled:manual || (!suspended && !!until && until > Date.now()), until, manual, suspended,
    waiting: suspended || !!receipt && plan === 'voice' && !approved && !manual, receipt:receipt?.invoiceNo }
}
export function automaticVoice(user?:{role:string;status:string}|null) {
  return user?.role==='ADMIN' && user.status==='ACTIVE'
}
// Eligibility is checked again on every purchase, download and voice call.
// A paid receipt does not override the state of a student's registration.
export async function planRestriction(user: {id:string; role:string; status:string; emailVerifiedAt?:Date|null}, plan:Plan) {
  if (user.status !== 'ACTIVE') return 'الحساب موقوف. تواصل مع الإدارة.'
  if (user.role === 'ADMIN' || user.role === 'SUPERVISOR') return null
  if (user.role !== 'STUDENT' || !user.emailVerifiedAt) return 'أكّد بريد الحساب أولًا.'
  const rows = await db.enrollment.findMany({
    where:{userId:user.id,status:{in:[...OPEN_ENROLLMENT_STATUSES,'EXPIRED']}},
    select:{status:true,certificateNo:true,createdAt:true,renewedUntil:true,extensionDays:true,program:{select:studyPeriodFields}},
  })
  if (rows.some(row=>enrollmentArchiveMode(row)!=='EXPIRED')) return null
  if (rows.length) return 'انتهت مدة الدراسة. راجع التجديد من لوحة البرنامج.'
  return plan==='voice' ? 'يتاح الصوت بعد قبولك وتفعيل البرنامج.' : null
}
export async function voicePermission() {
  const user=await getCurrentUser()
  if(automaticVoice(user))return 'admin'
  return user && !(await planRestriction(user,'voice')) && (await entitlement(user.id,'voice')).enabled ? 'member' : null
}
export async function allowed(plan:Plan) {
  if(plan==='voice')return !!await voicePermission()
  const user = await getCurrentUser()
  return !!user && !(await planRestriction(user,plan)) && (await entitlement(user.id,plan)).enabled
}

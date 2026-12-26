import { db } from '@/lib/db'
import { createHash, randomUUID } from 'node:crypto'
import { isEncryptedSecret, unsealSettingSecret } from '@/lib/secret-crypto'
import { campusLiveEntitlement, type CampusLiveActor, type CampusLiveEntitlement } from '@/lib/campus-gemini-live-policy'

export const CAMPUS_LIVE_ENABLED = 'CAMPUS_GEMINI_LIVE_ENABLED'
export const CAMPUS_LIVE_PAID_KEY = 'CAMPUS_GEMINI_LIVE_PAID_API_KEY'
export const CAMPUS_LIVE_PAID_ATTESTATION = 'CAMPUS_GEMINI_LIVE_PAID_KEY_ATTESTATION'
export function campusPaidKeyFingerprint(encrypted: string) { return createHash('sha256').update(encrypted).digest('hex') }
export const CAMPUS_LIVE_SESSION_MINUTES = 'CAMPUS_GEMINI_LIVE_SESSION_MINUTES'
export const CAMPUS_LIVE_ADMIN_SESSION_MINUTES = 'CAMPUS_GEMINI_LIVE_ADMIN_SESSION_MINUTES'
const keys = [CAMPUS_LIVE_ENABLED, CAMPUS_LIVE_PAID_KEY, CAMPUS_LIVE_PAID_ATTESTATION, CAMPUS_LIVE_SESSION_MINUTES, CAMPUS_LIVE_ADMIN_SESSION_MINUTES]

export type CampusLiveConfiguration = { key: string; subscriberMinutes: number; adminMinutes: number }
export type CampusLiveAccess = { config: CampusLiveConfiguration; entitlement: CampusLiveEntitlement }

function sessionMinutes(value: string | undefined, fallback: number): number | null {
  if (value == null || value === '') return fallback
  const minutes = Number(value)
  return Number.isInteger(minutes) && minutes >= 1 && minutes <= 30 ? minutes : null
}

// An administrator must explicitly enable the dedicated paid project. Never
// fall through to shared Gemini/free keys, even on provider failure. We only
// accept a key stored by the encrypted admin settings path, not plaintext.
export async function campusLiveConfiguration(): Promise<CampusLiveConfiguration | null> {
  const rows = await db.setting.findMany({ where: { key: { in: keys } }, select: { key: true, value: true } })
  const values = new Map(rows.map(row => [row.key, row.value]))
  if (values.get(CAMPUS_LIVE_ENABLED) !== 'true') return null
  const encrypted = values.get(CAMPUS_LIVE_PAID_KEY)
  if (!encrypted || !isEncryptedSecret(encrypted) || values.get(CAMPUS_LIVE_PAID_ATTESTATION) !== campusPaidKeyFingerprint(encrypted)) return null
  const key = unsealSettingSecret(encrypted).trim()
  const subscriberMinutes = sessionMinutes(values.get(CAMPUS_LIVE_SESSION_MINUTES), 10)
  const adminMinutes = sessionMinutes(values.get(CAMPUS_LIVE_ADMIN_SESSION_MINUTES), 30)
  if (!key || subscriberMinutes === null || adminMinutes === null) return null
  return { key, subscriberMinutes, adminMinutes }
}

export async function campusLiveAccessForUser(user: CampusLiveActor | null | undefined): Promise<CampusLiveAccess | null> {
  if (!user?.id || user.status !== 'ACTIVE') return null
  const config = await campusLiveConfiguration()
  if (!config) return null
  if (user.role === 'ADMIN') {
    const decision = campusLiveEntitlement(user, null, null, Date.now())
    return decision ? { config, entitlement: decision } : null
  }
  const { entitlement, planRestriction } = await import('@/lib/campus-access')
  const restriction = await planRestriction(user, 'voice')
  if (restriction) return null
  const subscription = await entitlement(user.id, 'voice')
  const decision = campusLiveEntitlement(user, restriction, subscription, Date.now())
  return decision ? { config, entitlement: decision } : null
}

export async function reserveCampusLiveSession(user: CampusLiveActor, expiresAt: number) {
  const now = new Date()
  if (expiresAt <= now.getTime()) return null
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${user.id} FOR UPDATE`
    const current = await tx.user.findUnique({where:{id:user.id},select:{role:true,status:true}})
    if (!current || current.status !== 'ACTIVE' || current.role !== user.role) return null
    // Campus subscriptions have their own price and term. This row is a
    // session lease, not a debit to a student's academic voice credit pool.
    const active = await tx.aiLiveSession.findFirst({where:{userId:user.id,purpose:'CAMPUS',status:'RESERVED',expiresAt:{gt:now}}})
    if (active) return null
    return tx.aiLiveSession.create({data:{
      userId:user.id, sessionId:'campus_'+randomUUID(), purpose:'CAMPUS', month:now.toISOString().slice(0,7),
      status:'RESERVED', reservedMinutes:0, freeReserved:0, paidReserved:0, startedAt:now, expiresAt:new Date(expiresAt),
    },select:{sessionId:true}})
  })
}

// A token that never reached the client does not consume the subscription or
// prevent a new attempt. Never refund or modify an academic voice session here.
export async function releaseUnissuedCampusLiveSession(userId:string,sessionId:string) {
  await db.aiLiveSession.updateMany({where:{userId,sessionId,purpose:'CAMPUS',status:'RESERVED'},data:{status:'SETTLED',actualMinutes:0,settledAt:new Date()}})
}

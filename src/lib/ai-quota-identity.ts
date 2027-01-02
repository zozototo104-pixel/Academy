// Explicit administrator-declared quota membership; never infer shared accounts
// from provider/model names or key prefixes. Credentials are bound to the exact
// provider endpoint and key bytes via an opaque digest; rotation invalidates it.
import { createHash, createHmac } from 'node:crypto'

export const AI_QUOTA_IDENTITY_SETTING = 'AI_AUTO_QUOTA_IDENTITY_V1'
export const QUOTA_SCOPES = ['organization', 'project', 'account', 'workspace', 'key', 'model'] as const
export type QuotaScope = typeof QUOTA_SCOPES[number]
export const QUOTA_LOCAL_DIMENSIONS = ['RPM','RPD','TPM','TPD','CONCURRENCY'] as const
export type QuotaLocalDimension = typeof QUOTA_LOCAL_DIMENSIONS[number]
export type QuotaLocalLimits = Partial<Record<QuotaLocalDimension,number>>
export type QuotaCredential = { id: string; provider: string; endpointId: string; keyIndex: number }
export type QuotaGroup = {
  id: string; provider: string; scope: QuotaScope; label: string; credentialIds: string[]; model?: string
  // Admin declaration is not an upstream verification claim.
  provenance: 'declared'
  // Optional Academy-local admission caps, not upstream usage or pricing.
  limits?: QuotaLocalLimits
}
export type QuotaRegistry = { version: 1; groups: QuotaGroup[] }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const DIGEST = /^[0-9a-f]{64}$/
const digest = (...fields: string[]) => createHash('sha256').update(JSON.stringify(fields)).digest('hex')
export const quotaRegistryRevision = (text: string) => digest('quota-registry-v1', text)
// Reuse an existing server-only secret with a separate HMAC domain. No
// low-entropy custom credential can be checked offline from an admin ID.
// Missing/rotated server secret disables previous bindings; never invent IDs.
export function quotaIdentitySecret(): string | Buffer | null {
  const auth = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET || ''
  if (auth.length >= 32) return auth
  const raw = process.env.AACT_SECRETS_KEY || ''
  const encryptedKey = Buffer.from(raw,'base64')
  return encryptedKey.length===32 ? encryptedKey : null
}
export function quotaCredential(provider: string, base: string, key: string, keyIndex: number, secret = quotaIdentitySecret()): QuotaCredential {
  if (!secret) throw Error('QUOTA_IDENTITY_SECRET_UNAVAILABLE')
  const endpointId = digest('endpoint-v1', provider, base)
  const id = createHmac('sha256',secret).update(JSON.stringify(['credential-v1',endpointId,key])).digest('hex')
  return { id, provider, endpointId, keyIndex }
}
export function quotaRegistryMalformed(raw:string):boolean {if(!raw.trim())return false;try{validateQuotaRegistry(JSON.parse(raw));return false}catch{return true}}
export function parseQuotaRegistry(raw: string): QuotaRegistry {
  try { return validateQuotaRegistry(JSON.parse(raw)) } catch { return { version: 1, groups: [] } }
}
export function validateQuotaRegistry(value: unknown, current?: readonly QuotaCredential[]): QuotaRegistry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('INVALID_QUOTA_REGISTRY')
  const row = value as { version?: unknown; groups?: unknown }
  if (row.version !== 1 || !Array.isArray(row.groups) || row.groups.length > 300) throw Error('INVALID_QUOTA_REGISTRY')
  const ids = new Set<string>(), members = new Set<string>()
  const credentials = current ? new Map(current.map(c => [c.id,c])) : undefined
  const groups: QuotaGroup[] = row.groups.map(input => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('INVALID_QUOTA_GROUP')
    const { id, provider, scope, label, credentialIds, model, provenance, limits } = input as Partial<QuotaGroup>
    if (typeof id !== 'string' || !UUID.test(id) || ids.has(id) || typeof provider !== 'string' || !/^[A-Z][A-Z0-9_]{1,63}$/.test(provider) || !scope || !QUOTA_SCOPES.includes(scope) || typeof label !== 'string' || !label.trim() || label.length > 100 || /[\x00-\x1f\x7f]/.test(label) || provenance !== 'declared' || !Array.isArray(credentialIds) || !credentialIds.length || credentialIds.length > 100) throw Error('INVALID_QUOTA_GROUP')
    if (scope === 'key' && credentialIds.length !== 1) throw Error('INVALID_QUOTA_KEY_GROUP')
    if (scope === 'model' ? (typeof model !== 'string' || !/^[a-zA-Z0-9@][a-zA-Z0-9@_.\/:\-]{0,179}$/.test(model)) : model !== undefined) throw Error('INVALID_QUOTA_MODEL_GROUP')
    ids.add(id)
    const endpointIds = new Set<string>()
    for (const credentialId of credentialIds) {
      if (typeof credentialId !== 'string' || !DIGEST.test(credentialId)) throw Error('INVALID_QUOTA_CREDENTIAL')
      const member = JSON.stringify([credentialId,scope,model??''])
      if (members.has(member)) throw Error('DUPLICATE_QUOTA_CREDENTIAL_SCOPE')
      members.add(member)
      const c = credentials?.get(credentialId)
      if (credentials && (!c || c.provider !== provider)) throw Error('STALE_QUOTA_CREDENTIAL')
      if (c) endpointIds.add(c.endpointId)
    }
    if (endpointIds.size > 1) throw Error('CROSS_ENDPOINT_QUOTA_GROUP')
    const cleanLimits:QuotaLocalLimits={}
    if(limits!==undefined) {
      if(!limits||typeof limits!=='object'||Array.isArray(limits))throw Error('INVALID_QUOTA_LIMITS')
      for(const [dimension,limit] of Object.entries(limits)) {
        if(!QUOTA_LOCAL_DIMENSIONS.includes(dimension as QuotaLocalDimension)||!Number.isSafeInteger(limit)||limit<=0||limit>(dimension==='CONCURRENCY'?1000:1_000_000_000))throw Error('INVALID_QUOTA_LIMITS')
        cleanLimits[dimension as QuotaLocalDimension]=limit
      }
    }
    return { id, provider, scope, label: label.trim(), credentialIds: [...credentialIds].sort(), ...(scope==='model'?{model}:{}), provenance: 'declared',...(Object.keys(cleanLimits).length?{limits:cleanLimits}:{}) }
  })
  // Explicit child scopes cannot contradict known organization membership.
  // Missing ancestry is not evidence of a separate organization.
  const parentByCredential = new Map<string,string>()
  for (const g of groups.filter(g=>g.scope==='organization')) for(const id of g.credentialIds) parentByCredential.set(id,g.id)
  for (const g of groups.filter(g=>g.scope==='project'||g.scope==='workspace')) {
    const parents = new Set(g.credentialIds.flatMap(id=>parentByCredential.has(id)?[parentByCredential.get(id)!]:[]))
    if (parents.size>1) throw Error('CONTRADICTORY_QUOTA_HIERARCHY')
  }
  return { version: 1, groups }
}
export function activeQuotaGroups(registry: QuotaRegistry, credential: QuotaCredential, model?: string): QuotaGroup[] {
  return registry.groups.filter(g => g.provider === credential.provider && g.credentialIds.includes(credential.id) && (g.scope !== 'model' || g.model === model))
}
// Only explicit native OpenAI scope codes prove an account/project-level cap.
// Other gateway codes and unknown scope remain B1's request-local stop.
export function scopedQuotaFailure(code: string, credential: QuotaCredential, base: string, registry: QuotaRegistry): QuotaGroup | undefined {
  if (credential.provider !== 'OPENAI' || !/^https:\/\/api\.openai\.com(?:\/|$)/i.test(base)) return undefined
  const scope: QuotaScope | undefined = code === 'PROJECT_SPEND_LIMIT_EXCEEDED' ? 'project' : ['ORGANIZATION_SPEND_LIMIT_EXCEEDED','ORGANIZATION_USAGE_LIMIT_EXCEEDED'].includes(code) ? 'organization' : undefined
  return scope ? activeQuotaGroups(registry, credential).find(g=>g.scope===scope) : undefined
}
export const quotaPoolCooldownKey = (g: QuotaGroup) => `AI_AUTO_QUOTA_COOLDOWN:${g.id}`
export function parseQuotaPoolCooldown(raw: string, now: number): number {
  try { const o = JSON.parse(raw); return Number.isSafeInteger(o?.until) && o.until > now ? o.until : 0 } catch { return 0 }
}
// Different declared groups of the same *explicit* scope can continue;
// unknown (no declaration) is not treated as independent. Other existing
// hierarchy levels continue to gate independently.
export function stoppedByQuotaPool(registry: QuotaRegistry, credential: QuotaCredential, blocked: readonly QuotaGroup[], model?: string, requireSeparateAccount = false): boolean {
  const groups = activeQuotaGroups(registry,credential,model)
  return blocked.some(failed=> {
    if (failed.provider !== credential.provider || (failed.scope==='model' && failed.model!==model)) return false
    // Different organization declarations do not erase an explicit shared
    // account. For bounded CHAT, do not treat that overlap as an independent
    // fallback. This is not an assertion of hierarchy (a model pool may
    // legitimately span organizations), nor a new cooldown on the account.
    if (requireSeparateAccount && failed.scope==='organization' && groups.some(g=>g.scope==='account' && g.credentialIds.some(id=>failed.credentialIds.includes(id)))) return true
    return !groups.some(g=>g.scope===failed.scope && (g.scope !== 'model' || g.model===failed.model) && g.id!==failed.id)
  })
}

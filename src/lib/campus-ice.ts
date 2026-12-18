import { createHmac } from 'node:crypto'
import { unsealSettingSecret } from './secret-crypto'

const keys = ['TURN_URL', 'TURN_TCP_URL', 'TURN_REST_SECRET', 'TURN_SHARED_SECRET', 'TURN_TTL_SECONDS']
type Settings = Record<string, string | undefined>

// This allowlist is a separate release decision after testing the actual provider.
// An admin setting alone cannot enable voice or redirect an existing credential.
function approved(env: Settings) {
  return (env.CAMPUS_APPROVED_TURN_URLS || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^turns?:(?:\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::\d{1,5})?(?:\?transport=(?:udp|tcp))?$/i.test(s))
}

export function campusIceConfig(
  alias: string,
  call: string,
  settings: Settings,
  env: Settings,
): RTCConfiguration | undefined {
  const permitted = approved(env)
  if (!permitted.length || !alias || !call) return
  const isolated = env.CAMPUS_TURN_URL?.trim()
  const provider: Settings = isolated
    ? { TURN_URL: isolated, TURN_REST_SECRET: env.CAMPUS_TURN_SECRET }
    : settings.TURN_URL?.trim() || settings.TURN_TCP_URL?.trim()
      ? settings
      : env
  const urls = [
    ...new Set(
      [provider.TURN_URL, provider.TURN_TCP_URL]
        .join(',')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => permitted.includes(s)),
    ),
  ]
  if (!urls.length) return
  const secret = unsealSettingSecret(provider.TURN_REST_SECRET) || unsealSettingSecret(provider.TURN_SHARED_SECRET)
  if (!secret?.trim()) return
  const ttl = Number.parseInt(provider.TURN_TTL_SECONDS || '', 10)
  const expires = Math.floor(Date.now() / 1000) + (Number.isFinite(ttl) ? Math.min(900, Math.max(60, ttl)) : 300)
  const tag = createHmac('sha256', secret)
    .update(JSON.stringify(['campus-call', alias, call]))
    .digest('hex')
  const username = expires + ':' + tag
  const credential = createHmac('sha1', secret).update(username).digest('base64')
  return { iceServers: [{ urls, username, credential }], iceTransportPolicy: 'relay' }
}

export async function campusIce(alias: string, call: string) {
  if (!approved(process.env).length) return
  try {
    const { db } = await import('@/lib/db')
    const rows = await db.setting.findMany({ where: { key: { in: keys } }, select: { key: true, value: true } })
    const settings: Settings = {}
    for (const row of rows) settings[row.key] = row.value
    return campusIceConfig(alias, call, settings, process.env)
  } catch {
    // Fail closed without taking down messages or appointments.
    return undefined
  }
}

export function relayAudio(sdp: string) {
  const candidates = sdp.split(/\r?\n/).filter((line) => /^a=candidate:/i.test(line))
  return (
    /^m=audio /m.test(sdp) &&
    !/^m=(?!audio )/m.test(sdp) &&
    candidates.length > 0 &&
    candidates.every((line) => /^a=candidate:\S+ \d+ \S+ \d+ \S+ \d+ typ relay(?: |$)/i.test(line))
  )
}

import { createHmac } from 'node:crypto'
import { unsealSettingSecret } from './secret-crypto'

const keys = [
  'STUN_URLS',
  'TURN_URL',
  'TURN_TCP_URL',
  'TURN_USERNAME',
  'TURN_CREDENTIAL',
  'TURN_REST_SECRET',
  'TURN_SHARED_SECRET',
  'TURN_TTL_SECONDS',
]
const defaults = ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302']

function urls(source: string, turn = false) {
  const values = source
    .split(',')
    .map((s) => s.trim())
    .filter((value) => {
      const parts =
        /^(stuns?|turns?):(\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?(\?transport=(?:udp|tcp))?$/i.exec(value)
      return (
        parts &&
        parts[1].toLowerCase().startsWith(turn ? 'turn' : 'stun') &&
        (turn || !parts[4]) &&
        (!parts[3] || (+parts[3] > 0 && +parts[3] <= 65535))
      )
    })
  return [...new Set(values)]
}

export function campusIceConfig(
  alias: string,
  settings: Record<string, string>,
  env: Record<string, string | undefined>,
): RTCConfiguration {
  const get = (key: string) => settings[key]?.trim() || env[key]?.trim() || ''
  const stun = urls(get('STUN_URLS') || env.NEXT_PUBLIC_CAMPUS_STUN_URL || '')
  const iceServers: RTCIceServer[] = [{ urls: stun.length ? stun : defaults }]
  const temporary = (servers: string[], secret: string, seconds: number) => {
    const username = Math.ceil(Date.now() / 1000 + seconds) + ':' + alias
    return { urls: servers, username, credential: createHmac('sha1', secret).update(username).digest('base64') }
  }
  // Keep an explicitly isolated campus relay paired only with its own secret.
  const isolated = urls(env.CAMPUS_TURN_URL || '', true)
  if (isolated.length && env.CAMPUS_TURN_SECRET)
    return { iceServers: [temporary(isolated, env.CAMPUS_TURN_SECRET, 3600)], iceTransportPolicy: 'relay' }

  // Never combine a database-supplied endpoint with credentials from another provider.
  const provider = settings.TURN_URL?.trim() || settings.TURN_TCP_URL?.trim() ? settings : env
  const servers = urls([provider.TURN_URL, provider.TURN_TCP_URL].join(','), true)
  if (servers.length) {
    const secret =
      unsealSettingSecret(provider.TURN_REST_SECRET) || unsealSettingSecret(provider.TURN_SHARED_SECRET)
    if (secret) {
      const ttl = parseInt(get('TURN_TTL_SECONDS'), 10)
      iceServers.push(temporary(servers, secret, Number.isFinite(ttl) ? Math.min(3600, Math.max(60, ttl)) : 900))
    } else {
      const username = provider.TURN_USERNAME?.trim()
      const credential = unsealSettingSecret(provider.TURN_CREDENTIAL)
      if (username && credential) iceServers.push({ urls: servers, username, credential })
    }
  }
  return { iceServers, iceTransportPolicy: 'all' }
}

// Invoke only after verifying both participants and their consent to this call.
export async function campusIce(alias: string) {
  const { db } = await import('@/lib/db')
  const rows = await db.setting.findMany({ where: { key: { in: keys } }, select: { key: true, value: true } })
  const settings: Record<string, string> = {}
  for (const row of rows) settings[row.key] = row.value
  return campusIceConfig(alias, settings, process.env)
}

import { createHash, createHmac, randomUUID, timingSafeEqual } from 'crypto'
import { promises as dns } from 'dns'
import { promises as fs } from 'fs'
import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import net from 'net'
import path from 'path'
import { isPrivateStorageKey } from '@/lib/prod-safety'

export type StoredFileProvider = 's3' | 'local' | 'external-url'

export interface StoredFileResult {
  provider: StoredFileProvider
  key: string
  url: string
  size: number
  mimeType: string
}

export interface StoreFileInput {
  buffer: Buffer
  fileName: string
  mimeType?: string | null
  namespace: string
  beforeWrite?: (storageKey: string) => Promise<void>
}

export interface StoreFileAtKeyInput {
  buffer: Buffer
  fileName: string
  mimeType?: string | null
  key: string
}

interface ReadStoredFileInput {
  provider?: string | null
  key?: string | null
  url?: string | null
  data?: string | null
  mimeType?: string | null
  allowedHosts?: Iterable<string> | null
  maxBytes?: number | null
  timeoutMs?: number | null
}

function cleanSegment(value: string, fallback: string): string {
  const cleaned = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9/_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-/]+|[-/]+$/g, '')
  return cleaned || fallback
}

function cleanFileName(value: string): string {
  const cleaned = String(value || 'file')
    .trim()
    .replace(/[\\/\u0000-\u001f\u007f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/-+/g, '-')
    .slice(0, 120)
  return cleaned || 'file'
}

function isoDateFolder(date = new Date()): string {
  return date.toISOString().slice(0, 10)
}

function sha256Hex(input: Buffer | string): string {
  return createHash('sha256').update(input).digest('hex')
}

function hmac(key: Buffer | string, value: string): Buffer {
  return createHmac('sha256', key).update(value).digest()
}

function encodeS3PathPart(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
}

function encodeS3Key(key: string): string {
  return key.split('/').map(encodeS3PathPart).join('/')
}

function cleanStorageKey(value: string): string {
  const key = String(value || '')
    .trim()
    .replace(/\\+/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^\/+|\/+$/g, '')
  if (!key || key.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new Error('INVALID_STORAGE_KEY')
  }
  return key
}

export function isPrivateIp(address: string) {
  const family = net.isIP(address)
  if (!family) return true
  if (family === 4) {
    const [a, b, c] = address.split('.').map(Number)
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 192 && b === 0) || (a === 192 && b === 0 && c === 2) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)
  }
  const lower = address.toLowerCase()
  if (lower.startsWith('::ffff:')) {
    const mapped = lower.slice(7)
    if (net.isIP(mapped) === 4) return isPrivateIp(mapped)
    const parts = mapped.split(':')
    if (parts.length === 2 && parts.every((p) => /^[0-9a-f]{1,4}$/.test(p))) {
      const v = parts.map((p) => parseInt(p, 16))
      return isPrivateIp(`${v[0] >> 8}.${v[0] & 255}.${v[1] >> 8}.${v[1] & 255}`)
    }
    return true
  }
  // Only globally routable unicast IPv6 is eligible for remote fetches.
  return !(/^[23][0-9a-f]{3}:/.test(lower)) || lower.startsWith('2001:db8:') || lower.startsWith('2001:')
}

export function configuredAllowedStorageHosts() {
  const values = [
    process.env.AACT_STORAGE_ALLOWED_HOSTS,
    process.env.AACT_STORAGE_PUBLIC_BASE_URL,
    process.env.AACT_S3_ENDPOINT,
  ].flatMap((raw) => String(raw || '').split(/[;,\s]+/)).map((raw) => raw.trim()).filter(Boolean)
  const hosts = new Set<string>()
  for (const value of values) {
    try {
      hosts.add(new URL(value.includes('://') ? value : `https://${value}`).hostname.toLowerCase())
    } catch {
      continue
    }
  }
  return hosts
}

function normalizeAllowedHosts(values?: Iterable<string> | null) {
  const hosts = new Set<string>()
  for (const value of values || []) {
    const raw = String(value || '').trim()
    if (!raw) continue
    try {
      hosts.add(new URL(raw.includes('://') ? raw : `https://${raw}`).hostname.toLowerCase())
    } catch {
      continue
    }
  }
  return hosts
}

async function assertSafeStorageFetchUrl(rawUrl: string, allowedHosts?: Iterable<string> | null) {
  let parsed: URL
  try { parsed = new URL(rawUrl) } catch { throw new Error('UNSAFE_STORAGE_URL') }
  if (!['https:', 'http:'].includes(parsed.protocol)) throw new Error('UNSAFE_STORAGE_URL')
  const host = parsed.hostname.toLowerCase()
  const hosts = allowedHosts ? normalizeAllowedHosts(allowedHosts) : configuredAllowedStorageHosts()
  if (!hosts.has(host)) throw new Error('STORAGE_HOST_NOT_ALLOWED')
  const literal = net.isIP(host)
  const addresses = literal ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => [])
  if (!addresses.length || addresses.some((entry) => isPrivateIp(entry.address))) throw new Error('STORAGE_PRIVATE_HOST_REJECTED')
}

async function readResponseBufferWithLimit(res: Response, maxBytes?: number | null) {
  const limit = Number(maxBytes || 0)
  const contentLength = Number(res.headers.get('content-length') || 0)
  if (limit > 0 && Number.isFinite(contentLength) && contentLength > limit) throw new Error('STORAGE_FILE_TOO_LARGE')
  if (!res.body) {
    const buffer = Buffer.from(await res.arrayBuffer())
    if (limit > 0 && buffer.byteLength > limit) throw new Error('STORAGE_FILE_TOO_LARGE')
    return buffer
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      total += value.byteLength
      if (limit > 0 && total > limit) {
        await reader.cancel().catch(() => null)
        throw new Error('STORAGE_FILE_TOO_LARGE')
      }
      chunks.push(value)
    }
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), total)
}

async function safeFetchStoredUrl(rawUrl: string, options: { allowedHosts?: Iterable<string> | null; maxBytes?: number | null; timeoutMs?: number | null } = {}) {
  await assertSafeStorageFetchUrl(rawUrl, options.allowedHosts)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), Math.max(1, Number(options.timeoutMs || 15_000)))
  try {
    const res = await fetch(rawUrl, { cache: 'no-store', redirect: 'manual', signal: controller.signal })
    if (res.status >= 300 && res.status < 400) throw new Error('STORAGE_REDIRECT_REJECTED')
    return res
  } finally {
    clearTimeout(timeout)
  }
}

function getS3Config() {
  const endpoint = process.env.AACT_S3_ENDPOINT?.trim()
  const bucket = process.env.AACT_S3_BUCKET?.trim()
  const accessKeyId = process.env.AACT_S3_ACCESS_KEY_ID?.trim()
  const secretAccessKey = process.env.AACT_S3_SECRET_ACCESS_KEY?.trim()
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null
  return {
    endpoint: endpoint.replace(/\/+$/, ''),
    bucket,
    accessKeyId,
    secretAccessKey,
    region: process.env.AACT_S3_REGION?.trim() || 'auto',
    privateRepresentativeBucket: process.env.AACT_REPRESENTATIVE_PRIVATE_S3_BUCKET?.trim() || null,
    publicBaseUrl: process.env.AACT_STORAGE_PUBLIC_BASE_URL?.trim().replace(/\/+$/, '') || null,
  }
}

function signS3Request(args: {
  method: 'GET' | 'PUT' | 'DELETE' | 'HEAD'
  key: string
  payloadHash: string
  extraHeaders?: Record<string, string>
  privateRepresentative?: boolean
}) {
  const cfg = getS3Config()
  if (!cfg) return null

  const endpoint = new URL(cfg.endpoint)
  const privateRepresentative = args.privateRepresentative || args.key.startsWith('representatives-private/')
  const bucket = privateRepresentative ? cfg.privateRepresentativeBucket : cfg.bucket
  if (!bucket || (privateRepresentative && bucket === cfg.bucket)) {
    throw new Error('PRIVATE_FILE_STORAGE_NOT_CONFIGURED')
  }
  const encodedKey = encodeS3Key(args.key)
  const canonicalUri = `/${encodeS3PathPart(bucket)}/${encodedKey}`
  const url = `${endpoint.origin}${canonicalUri}`
  const now = new Date()
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const dateStamp = amzDate.slice(0, 8)
  const headers: Record<string, string> = {
    host: endpoint.host,
    'x-amz-content-sha256': args.payloadHash,
    'x-amz-date': amzDate,
    ...(args.extraHeaders || {}),
  }

  const signedHeaders = Object.keys(headers)
    .map((h) => h.toLowerCase())
    .sort()
    .join(';')
  const canonicalHeaders = signedHeaders
    .split(';')
    .map((h) => `${h}:${headers[h]}\n`)
    .join('')
  const canonicalRequest = [
    args.method,
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    args.payloadHash,
  ].join('\n')
  const scope = `${dateStamp}/${cfg.region}/s3/aws4_request`
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    scope,
    sha256Hex(canonicalRequest),
  ].join('\n')
  const kDate = hmac(`AWS4${cfg.secretAccessKey}`, dateStamp)
  const kRegion = hmac(kDate, cfg.region)
  const kService = hmac(kRegion, 's3')
  const kSigning = hmac(kService, 'aws4_request')
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex')
  const authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
  const requestHeaders = Object.fromEntries(Object.entries(headers).filter(([key]) => key !== 'host'))

  return {
    url,
    publicUrl: privateRepresentative || isPrivateStorageKey(args.key) ? '' : cfg.publicBaseUrl ? `${cfg.publicBaseUrl}/${encodedKey}` : url,
    headers: { ...requestHeaders, authorization },
  }
}

export function getStorageDownloadPathForKey(key: string): string {
  return `/api/files/${encodeS3Key(cleanStorageKey(key))}`
}

function signedDownloadSecret() {
  const secret = process.env.AACT_FILE_SIGNING_SECRET || process.env.NEXTAUTH_SECRET || process.env.JWT_SECRET || process.env.SESSION_SECRET || process.env.AUTH_SECRET || ''
  if (!secret && process.env.NODE_ENV === 'production') throw new Error('FILE_SIGNING_SECRET_NOT_CONFIGURED')
  return secret || 'aact-local-file-signing-secret'
}

export function signLocalStorageDownloadPath(key: string, expiresAtMs: number): string {
  const cleanKey = cleanStorageKey(key)
  const expires = String(Math.floor(expiresAtMs))
  const signature = createHmac('sha256', signedDownloadSecret()).update(`${cleanKey}.${expires}`).digest('hex')
  return `${getStorageDownloadPathForKey(cleanKey)}?download=1&expires=${encodeURIComponent(expires)}&signature=${signature}`
}

export function verifyLocalStorageDownloadSignature(key: string, expires: string | null, signature: string | null): boolean {
  const cleanKey = cleanStorageKey(key)
  const expiresMs = Number(expires || 0)
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now() || !signature) return false
  const expected = createHmac('sha256', signedDownloadSecret()).update(`${cleanKey}.${Math.floor(expiresMs)}`).digest('hex')
  const a = createHash('sha256').update(signature).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}

export function createSignedStorageUrlForKey(key: string, expiresSeconds = 300, method: 'GET' | 'PUT' = 'GET'): string | null {
  const cleanKey = cleanStorageKey(key)
  if (cleanKey.toLowerCase().startsWith('books/')) return null
  if (method === 'PUT' && !cleanKey.startsWith('announcements/media/')) throw new Error('STORAGE_UPLOAD_KEY_FORBIDDEN')
  // Public announcement videos can outlast a five-minute media URL. Keep the
  // existing five-minute limit for private files and upload URLs unchanged.
  const maxTtlSeconds = method === 'GET' && cleanKey.startsWith('announcements/media/') ? 3600 : 300
  const ttlSeconds = Math.max(1, Math.min(maxTtlSeconds, Math.floor(expiresSeconds)))
  const cfg = getS3Config()
  if (!cfg) return method === 'PUT' ? null : signLocalStorageDownloadPath(cleanKey, Date.now() + ttlSeconds * 1000)

  const endpoint = new URL(cfg.endpoint)
  const privateRepresentative = cleanKey.startsWith('representatives-private/')
  const bucket = privateRepresentative ? cfg.privateRepresentativeBucket : cfg.bucket
  if (!bucket || (privateRepresentative && bucket === cfg.bucket)) throw new Error('PRIVATE_FILE_STORAGE_NOT_CONFIGURED')
  const encodedKey = encodeS3Key(cleanKey)
  const canonicalUri = `/${encodeS3PathPart(bucket)}/${encodedKey}`
  const now = new Date()
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const dateStamp = amzDate.slice(0, 8)
  const scope = `${dateStamp}/${cfg.region}/s3/aws4_request`
  const signedHeaders = 'host'
  const query: Array<[string, string]> = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${cfg.accessKeyId}/${scope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(ttlSeconds)],
    ['X-Amz-SignedHeaders', signedHeaders],
  ]
  const canonicalQuery = query.map(([k, v]) => `${encodeS3PathPart(k)}=${encodeS3PathPart(v)}`).sort().join('&')
  const canonicalRequest = [method, canonicalUri, canonicalQuery, `host:${endpoint.host}\n`, signedHeaders, 'UNSIGNED-PAYLOAD'].join('\n')
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n')
  const kDate = hmac(`AWS4${cfg.secretAccessKey}`, dateStamp)
  const kRegion = hmac(kDate, cfg.region)
  const kService = hmac(kRegion, 's3')
  const kSigning = hmac(kService, 'aws4_request')
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex')
  return `${endpoint.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`
}

// Public announcements use short-lived signed redirects, not a public bucket.
export function createAnnouncementMediaStorageKey(fileName: string): string {
  const safeName = cleanFileName(fileName).slice(-100)
  if (!/\.(mp4|mov|webm|jpg|jpeg|png|webp)$/i.test(safeName)) throw new Error('INVALID_ANNOUNCEMENT_MEDIA_NAME')
  return `announcements/media/${isoDateFolder()}/${randomUUID()}-${safeName}`
}

export async function inspectUploadedAnnouncementMedia(keyInput: string): Promise<{ size: number; mimeType: string; signatureBytes: Buffer } | null> {
  const key = cleanStorageKey(keyInput)
  if (!key.startsWith('announcements/media/')) throw new Error('INVALID_ANNOUNCEMENT_MEDIA_KEY')
  const signedHead = signS3Request({ method: 'HEAD', key, payloadHash: 'UNSIGNED-PAYLOAD' })
  const signedGet = signS3Request({ method: 'GET', key, payloadHash: 'UNSIGNED-PAYLOAD' })
  if (!signedHead || !signedGet) throw new Error('FILE_STORAGE_NOT_CONFIGURED')
  const head = await fetch(signedHead.url, { method: 'HEAD', headers: signedHead.headers, cache: 'no-store' })
  if (head.status === 404) return null
  if (!head.ok) throw new Error(`S3_MEDIA_HEAD_FAILED:${head.status}`)
  const size = Number(head.headers.get('content-length'))
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error('INVALID_ANNOUNCEMENT_MEDIA_SIZE')
  const mimeType = String(head.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
  const range = await fetch(signedGet.url, {
    method: 'GET',
    headers: { ...signedGet.headers, range: 'bytes=0-63' },
    cache: 'no-store',
  })
  // A storage backend ignoring Range must not cause us to read a 500 MB object into memory.
  if (range.status !== 206 && !(range.status === 200 && size <= 64)) {
    await range.body?.cancel().catch(() => {})
    throw new Error('S3_MEDIA_RANGE_NOT_SUPPORTED')
  }
  const signatureBytes = Buffer.from(await range.arrayBuffer())
  return { size, mimeType, signatureBytes }
}

async function putToS3CompatibleStorage(input: { buffer: Buffer }, key: string, mimeType: string): Promise<StoredFileResult | null> {
  const signed = signS3Request({
    method: 'PUT',
    key,
    payloadHash: sha256Hex(input.buffer),
    extraHeaders: { 'content-type': mimeType },
  })
  if (!signed) return null

  const res = await fetch(signed.url, {
    method: 'PUT',
    headers: signed.headers,
    body: new Uint8Array(input.buffer),
  })

  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new Error(`S3_UPLOAD_FAILED:${res.status}:${detail.slice(0, 180)}`)
  }

  return {
    provider: 's3',
    key,
    url: signed.publicUrl || (isPrivateStorageKey(key) ? getStorageDownloadPathForKey(key) : ''),
    size: input.buffer.byteLength,
    mimeType,
  }
}

async function getFromS3CompatibleStorage(key: string, mimeType: string): Promise<{ buffer: Buffer; mimeType: string } | null> {
  const signed = signS3Request({ method: 'GET', key, payloadHash: 'UNSIGNED-PAYLOAD' })
  if (!signed) return null

  const res = await fetch(signed.url, {
    method: 'GET',
    headers: signed.headers,
    cache: 'no-store',
  })
  if (!res.ok) return null
  return {
    buffer: Buffer.from(await res.arrayBuffer()),
    mimeType: res.headers.get('content-type') || mimeType,
  }
}

async function putToLocalStorage(input: { buffer: Buffer }, key: string, mimeType: string): Promise<StoredFileResult> {
  if (process.env.NODE_ENV === 'production' && process.env.AACT_ALLOW_LOCAL_UPLOADS !== 'true') {
    throw new Error('FILE_STORAGE_NOT_CONFIGURED')
  }
  const privateKey = isPrivateStorageKey(key)
  const root = privateKey ? path.join(process.cwd(), '.data', 'private-uploads') : path.join(process.cwd(), 'public', 'uploads')
  const absolutePath = path.join(root, key)
  await fs.mkdir(path.dirname(absolutePath), { recursive: true })
  await fs.writeFile(absolutePath, input.buffer)
  return {
    provider: 'local',
    key,
    url: privateKey ? getStorageDownloadPathForKey(key) : `/uploads/${key}`,
    size: input.buffer.byteLength,
    mimeType,
  }
}

/** حذف ملف مخزّن بأفضل جهد، بلا رمي أبدًا: يرجع true إذا حُذف أو لم يكن موجودًا أصلًا.
 *  S3: طلب DELETE موقّع (حذف ملف غير موجود يرجع 404 ويُعامل كنجاح).
 *  محلي: حذف من مجلدي الرفع الخاص والعام، مع تجاهل عدم الوجود. */
export async function deleteStoredFile(keyInput: string, confirmAbsent = false): Promise<boolean> {
  let key: string
  try {
    key = cleanStorageKey(keyInput)
  } catch {
    return false
  }
  try {
    const signed = signS3Request({ method: 'DELETE', key, payloadHash: sha256Hex(Buffer.alloc(0)) })
    if (signed) {
      const res = await fetch(signed.url, { method: 'DELETE', headers: signed.headers })
      return res.ok || res.status === 404
    }
  } catch {
    if (confirmAbsent) return false
    // سقوط للمسار المحلي أدناه.
  }
  try {
    const roots = [path.join(process.cwd(), '.data', 'private-uploads'), path.join(process.cwd(), 'public', 'uploads')]
    let deleted = false
    for (const root of roots) {
      try {
        await fs.unlink(path.join(root, key))
        deleted = true
      } catch (e: any) {
        if (e?.code !== 'ENOENT') throw e
      }
    }
    return deleted || (confirmAbsent && process.env.NODE_ENV !== 'production')
  } catch {
    return false
  }
}

export function storageErrorMessage(error: unknown): string {
  const raw = String((error as any)?.message || error || '')
  if (raw.includes('FILE_STORAGE_NOT_CONFIGURED')) {
    return 'لم يتم ضبط تخزين الملفات الخارجي. يرجى إضافة إعدادات AACT_S3_ENDPOINT وAACT_S3_BUCKET وAACT_S3_ACCESS_KEY_ID وAACT_S3_SECRET_ACCESS_KEY، أو تفعيل AACT_ALLOW_LOCAL_UPLOADS=true للتجارب فقط.'
  }
  if (raw.includes('S3_UPLOAD_FAILED')) {
    return 'تعذر رفع الملف إلى التخزين الخارجي. تحقق من مفاتيح التخزين والصلاحيات واسم الحاوية.'
  }
  if (raw.includes('EMPTY_FILE')) return 'الملف فارغ أو غير صالح للرفع.'
  return 'تعذر حفظ الملف خارج قاعدة البيانات. حاول مرة أخرى أو راجع إعدادات التخزين.'
}

export function getPublicStorageUrlForKey(key: string): string | null {
  const cleanKey = cleanStorageKey(key)
  if (isPrivateStorageKey(cleanKey)) return null
  const cfg = getS3Config()
  if (!cfg?.publicBaseUrl) return null
  return `${cfg.publicBaseUrl}/${encodeS3Key(cleanKey)}`
}

export async function storeFileBuffer(input: StoreFileInput): Promise<StoredFileResult> {
  if (!Buffer.isBuffer(input.buffer) || input.buffer.byteLength === 0) throw new Error('EMPTY_FILE')

  const mimeType = String(input.mimeType || 'application/octet-stream').slice(0, 160)
  const digest = sha256Hex(input.buffer).slice(0, 16)
  const namespace = cleanSegment(input.namespace, 'uploads')
  const key = `${namespace}/${isoDateFolder()}/${randomUUID()}-${digest}-${cleanFileName(input.fileName)}`

  await input.beforeWrite?.(key)

  if (isPrivateStorageKey(key)) {
    // Private platform files must never be written to a public webroot or public S3 endpoint.
    const cfg = getS3Config()
    if (namespace.startsWith('representatives-private/') && cfg && (!cfg.privateRepresentativeBucket || cfg.privateRepresentativeBucket === cfg.bucket)) {
      throw new Error('PRIVATE_FILE_STORAGE_NOT_CONFIGURED')
    }
    const s3 = await putToS3CompatibleStorage(input, key, mimeType)
    if (s3) return { ...s3, url: namespace.startsWith('representatives-private/') ? '' : getStorageDownloadPathForKey(key) }
    // Private namespaces refuse local storage in production — unless the
    // explicit experiment-only flag is on (isolated browser journey runs on
    // a disposable database with no S3). Mirrors putToLocalStorage's guard.
    if (process.env.NODE_ENV === 'production' && process.env.AACT_ALLOW_LOCAL_UPLOADS !== 'true') throw new Error('PRIVATE_FILE_STORAGE_NOT_CONFIGURED')
    return putToLocalStorage(input, key, mimeType)
  }
  const s3 = await putToS3CompatibleStorage(input, key, mimeType)
  if (s3) return s3

  return putToLocalStorage(input, key, mimeType)
}

export async function storeFileBufferAtKey(input: StoreFileAtKeyInput): Promise<StoredFileResult> {
  if (!Buffer.isBuffer(input.buffer) || input.buffer.byteLength === 0) throw new Error('EMPTY_FILE')

  const mimeType = String(input.mimeType || 'application/octet-stream').slice(0, 160)
  const key = cleanStorageKey(input.key)

  const s3 = await putToS3CompatibleStorage(input, key, mimeType)
  if (s3) return s3

  return putToLocalStorage(input, key, mimeType)
}

export function externalStoredFile(url: string, fileName: string, mimeType?: string | null, size?: number | null): StoredFileResult {
  return {
    provider: 'external-url',
    key: url,
    url,
    size: Number(size || 0),
    mimeType: String(mimeType || 'application/octet-stream'),
  }
}

export async function readStoredFile(input: ReadStoredFileInput): Promise<{ buffer: Buffer; mimeType: string } | null> {
  const mimeType = String(input.mimeType || 'application/octet-stream')
  const provider = String(input.provider || '')
  const key = String(input.key || '').trim()
  const url = String(input.url || '').trim()

  if (provider === 's3' && key) {
    const stored = await getFromS3CompatibleStorage(key, mimeType)
    if (stored) return stored
  }

  if (provider === 'local' && key) {
    let safeKey: string
    try { safeKey = cleanStorageKey(key) } catch { return null }
    const roots = isPrivateStorageKey(safeKey)
      ? [path.join(process.cwd(), '.data', 'private-uploads'), path.join(process.cwd(), 'public', 'uploads')]
      : [path.join(process.cwd(), 'public', 'uploads')]
    for (const root of roots) {
      const resolvedRoot = path.resolve(root)
      const absolutePath = path.resolve(resolvedRoot, safeKey)
      if (!absolutePath.startsWith(`${resolvedRoot}${path.sep}`)) return null
      try {
        const stat = await fs.stat(absolutePath)
        if (Number(input.maxBytes || 0) > 0 && stat.size > Number(input.maxBytes)) throw new Error('STORAGE_FILE_TOO_LARGE')
        return { buffer: await fs.readFile(absolutePath), mimeType }
      } catch (error: any) {
        if (String(error?.message || error) === 'STORAGE_FILE_TOO_LARGE') throw error
        // Try next legacy location.
      }
    }
    return null
  }

  if (url && /^https?:\/\//i.test(url)) {
    const res = await safeFetchStoredUrl(url, { allowedHosts: input.allowedHosts, maxBytes: input.maxBytes, timeoutMs: input.timeoutMs })
    if (!res.ok) return null
    return {
      buffer: await readResponseBufferWithLimit(res, input.maxBytes),
      mimeType: res.headers.get('content-type') || mimeType,
    }
  }

  return null
}

export async function getFileBufferFromStorageOrBase64(input: ReadStoredFileInput): Promise<{ buffer: Buffer; mimeType: string } | null> {
  const stored = await readStoredFile(input)
  if (stored) return stored
  if (input.data) {
    return { buffer: Buffer.from(input.data, 'base64'), mimeType: String(input.mimeType || 'application/octet-stream') }
  }
  return null
}

export interface StoredFileStream {
  stream: ReadableStream<Uint8Array>
  mimeType: string
  // Byte size when known without reading the body; null means chunked (no Content-Length).
  size: number | null
}

function nodeReadableToWebStream(nodeStream: NodeJS.ReadableStream): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      nodeStream.on('data', (chunk: Buffer) => controller.enqueue(new Uint8Array(chunk)))
      nodeStream.on('end', () => controller.close())
      nodeStream.on('error', (error) => controller.error(error))
    },
    cancel() {
      const destroyable = nodeStream as unknown as { destroy?: () => void }
      if (typeof destroyable.destroy === 'function') destroyable.destroy()
    },
  })
}

function contentLengthSize(res: Response): number | null {
  const length = Number(res.headers.get('content-length') || 0)
  return Number.isFinite(length) && length > 0 ? length : null
}

// Streaming counterpart of getFileBufferFromStorageOrBase64, with the same
// backend order and fallthrough: bytes start flowing immediately instead of
// waiting for the whole file to be buffered first. maxBytes is only enforced
// for local files (cheap stat check); streaming backends do not buffer, so
// no byte limit applies there.
export async function getFileStreamFromStorageOrBase64(input: ReadStoredFileInput): Promise<StoredFileStream | null> {
  const mimeType = String(input.mimeType || 'application/octet-stream')
  const provider = String(input.provider || '')
  const key = String(input.key || '').trim()
  const url = String(input.url || '').trim()

  if (provider === 's3' && key) {
    const signed = signS3Request({ method: 'GET', key, payloadHash: 'UNSIGNED-PAYLOAD' })
    if (signed) {
      const res = await fetch(signed.url, {
        method: 'GET',
        headers: signed.headers,
        cache: 'no-store',
      })
      if (res.ok && res.body) {
        return { stream: res.body, mimeType: res.headers.get('content-type') || mimeType, size: contentLengthSize(res) }
      }
      // Fall through to the other backends, mirroring readStoredFile.
    }
  }

  if (provider === 'local' && key) {
    let safeKey: string
    try { safeKey = cleanStorageKey(key) } catch { return null }
    const roots = isPrivateStorageKey(safeKey)
      ? [path.join(process.cwd(), '.data', 'private-uploads'), path.join(process.cwd(), 'public', 'uploads')]
      : [path.join(process.cwd(), 'public', 'uploads')]
    for (const root of roots) {
      const resolvedRoot = path.resolve(root)
      const absolutePath = path.resolve(resolvedRoot, safeKey)
      if (!absolutePath.startsWith(`${resolvedRoot}${path.sep}`)) return null
      try {
        const stat = await fs.stat(absolutePath)
        if (Number(input.maxBytes || 0) > 0 && stat.size > Number(input.maxBytes)) throw new Error('STORAGE_FILE_TOO_LARGE')
        return { stream: nodeReadableToWebStream(createReadStream(absolutePath)), mimeType, size: stat.size }
      } catch (error: any) {
        if (String(error?.message || error) === 'STORAGE_FILE_TOO_LARGE') throw error
        // Try next legacy location.
      }
    }
    return null
  }

  if (url && /^https?:\/\//i.test(url)) {
    // Streamed directly: the abort timer in safeFetchStoredUrl exists to bound
    // buffering, but a streamed download must live as long as the transfer
    // takes, so the SSRF check runs without the timer here.
    await assertSafeStorageFetchUrl(url, input.allowedHosts)
    const res = await fetch(url, { cache: 'no-store', redirect: 'manual' })
    if (res.status >= 300 && res.status < 400) throw new Error('STORAGE_REDIRECT_REJECTED')
    if (!res.ok || !res.body) return null
    return { stream: res.body, mimeType: res.headers.get('content-type') || mimeType, size: contentLengthSize(res) }
  }

  if (input.data) {
    const buffer = Buffer.from(input.data, 'base64')
    return { stream: nodeReadableToWebStream(Readable.from([buffer])), mimeType, size: buffer.byteLength }
  }

  return null
}

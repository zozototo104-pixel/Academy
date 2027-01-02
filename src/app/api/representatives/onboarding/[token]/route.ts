import { NextRequest, NextResponse } from 'next/server'
import { promises as dns } from 'dns'
import net from 'net'
import { inflateRawSync } from 'zlib'
import { createHash } from 'crypto'
import { db } from '@/lib/db'
import { extractDocumentText } from '@/lib/document-extract'
import { storeFileBuffer, storageErrorMessage } from '@/lib/storage'
import { textAiCompleteJson } from '@/lib/text-ai'
import { hashRepresentativeOnboardingToken, serializeRepresentative } from '@/lib/academy-representatives'
import { emailAdminRepresentativeProfileSubmitted } from '@/lib/mailer'
import { clientIpFromHeaders } from '@/lib/rate-limit'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

function originFrom(req: NextRequest) {
  return req.headers.get('origin') || `${req.nextUrl.protocol}//${req.nextUrl.host}`
}

function compact(value?: string | null, max = 5000) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function text(value: unknown, max = 5000) {
  return String(value ?? '').trim().slice(0, max) || null
}

const IMAGE_MAX_BYTES = 5 * 1024 * 1024
const DOCUMENT_MAX_BYTES = 15 * 1024 * 1024
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000
const ONBOARDING_RATE_LIMITS = { GET: 30, PATCH: 10, POST: 10 } as const

type OnboardingMethod = keyof typeof ONBOARDING_RATE_LIMITS

function sha256(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

function hourWindowStart(now = Date.now()) {
  return new Date(Math.floor(now / RATE_LIMIT_WINDOW_MS) * RATE_LIMIT_WINDOW_MS)
}

async function enforceOnboardingRateLimit(req: NextRequest, token: string, method: OnboardingMethod) {
  const tokenHash = hashRepresentativeOnboardingToken(token)
  const ipHash = sha256(clientIpFromHeaders(req.headers))
  const windowStart = hourWindowStart()
  const limit = ONBOARDING_RATE_LIMITS[method]
  const keyHash = sha256(`representative-onboarding:${method}:${tokenHash}:${ipHash}`)
  try {
    const bucket = await db.keyRateWindow.upsert({
      where: { keyHash_window_windowStart: { keyHash, window: `REPRESENTATIVE_ONBOARDING_${method}`, windowStart } },
      create: { keyHash, window: `REPRESENTATIVE_ONBOARDING_${method}`, windowStart, count: 1 },
      update: { count: { increment: 1 } },
      select: { count: true },
    })
    if (bucket.count > limit) {
      return NextResponse.json(
        { error: 'RATE_LIMITED', message: 'تم تجاوز الحد المسموح لطلبات رابط الاستكمال، حاول مرة أخرى بعد ساعة.' },
        { status: 429, headers: { 'Retry-After': String(Math.max(1, Math.ceil((windowStart.getTime() + RATE_LIMIT_WINDOW_MS - Date.now()) / 1000))) } }
      )
    }
    return null
  } catch (error) {
    console.warn('Representative onboarding rate limit counter failed closed.', error)
    return NextResponse.json(
      { error: 'RATE_LIMIT_UNAVAILABLE', message: 'تعذر التحقق من حد الطلبات حالياً، حاول مرة أخرى لاحقاً.' },
      { status: 503 }
    )
  }
}

function isPrivateHostAddress(address: string) {
  const family = net.isIP(address)
  if (!family) return true
  if (family === 4) {
    const [a, b] = address.split('.').map((x) => Number(x))
    return a === 10 || a === 127 || a === 0 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51) || (a === 203 && b === 0)
  }
  const lower = address.toLowerCase().split('%')[0]
  const mapped = lower.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/)
  if (mapped) return isPrivateHostAddress(mapped[1])
  const hex = lower.replace(/:/g, '')
  return lower === '::1' || lower === '::' || lower.startsWith('fc') || lower.startsWith('fd') || /^fe[89ab]/.test(hex) || lower.startsWith('2001:db8:') || lower.startsWith('2001:') || lower.startsWith('ff')
}

async function validatePublicHttpsUrl(raw: string) {
  let parsed: URL
  try { parsed = new URL(raw) } catch { throw new Error('INVALID_URL') }
  if (parsed.protocol !== 'https:') throw new Error('URL_REQUIRES_HTTPS')
  const host = parsed.hostname.toLowerCase()
  const literal = net.isIP(host)
  const addresses = literal ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => [])
  if (!addresses.length || addresses.some((entry) => isPrivateHostAddress(entry.address))) throw new Error('URL_PRIVATE_HOST_REJECTED')
  return parsed.toString()
}

function validOfficeArchive(buffer: Buffer, extension: string) {
  // Validate the ZIP central directory and required OOXML members without extracting untrusted data.
  const end = buffer.length - 22
  let footer = -1
  for (let i = end; i >= Math.max(0, end - 65535); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50 && i + 22 + buffer.readUInt16LE(i + 20) === buffer.length) { footer = i; break }
  }
  if (footer < 0 || buffer.readUInt16LE(footer + 4) !== 0 || buffer.readUInt16LE(footer + 6) !== 0) return false
  const count = buffer.readUInt16LE(footer + 10)
  const directorySize = buffer.readUInt32LE(footer + 12)
  const directoryOffset = buffer.readUInt32LE(footer + 16)
  if (count < 2 || count > 2000 || directoryOffset + directorySize !== footer) return false
  const names = new Set<string>()
  let totalUncompressed = 0
  let cursor = directoryOffset
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > footer || buffer.readUInt32LE(cursor) !== 0x02014b50) return false
    const nameSize = buffer.readUInt16LE(cursor + 28)
    const extraSize = buffer.readUInt16LE(cursor + 30)
    const commentSize = buffer.readUInt16LE(cursor + 32)
    const next = cursor + 46 + nameSize + extraSize + commentSize
    if (next > footer) return false
    const compressed = buffer.readUInt32LE(cursor + 20)
    const uncompressed = buffer.readUInt32LE(cursor + 24)
    const localOffset = buffer.readUInt32LE(cursor + 42)
    const method = buffer.readUInt16LE(cursor + 10)
    if (![0, 8].includes(method) || compressed === 0xffffffff || uncompressed === 0xffffffff) return false
    totalUncompressed += uncompressed
    if (totalUncompressed > 100 * 1024 * 1024 || (compressed > 0 && uncompressed > compressed * 200)) return false
    if (localOffset + 30 > directoryOffset || buffer.readUInt32LE(localOffset) !== 0x04034b50) return false
    const localNameSize = buffer.readUInt16LE(localOffset + 26)
    const localExtraSize = buffer.readUInt16LE(localOffset + 28)
    if (localOffset + 30 + localNameSize + localExtraSize + compressed > directoryOffset) return false
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameSize).toString('utf8')
    if (!name || name.startsWith('/') || name.includes('..') || name.includes('\\') || buffer.subarray(localOffset + 30, localOffset + 30 + localNameSize).toString('utf8') !== name) return false
    if (name === '[Content_Types].xml' || name === '_rels/.rels' || name === (extension === '.docx' ? 'word/document.xml' : extension === '.xlsx' ? 'xl/workbook.xml' : 'ppt/presentation.xml')) {
      if (uncompressed === 0 || uncompressed > 2 * 1024 * 1024 || compressed === 0) return false
      const payloadOffset = localOffset + 30 + localNameSize + localExtraSize
      const payload = buffer.subarray(payloadOffset, payloadOffset + compressed)
      let xml: string
      try {
        const decoded = method === 0 ? payload : inflateRawSync(payload, { maxOutputLength: 2 * 1024 * 1024 })
        if (decoded.length !== uncompressed) return false
        xml = new TextDecoder('utf-8', { fatal: true }).decode(decoded)
      } catch { return false }
      const root = name === '[Content_Types].xml' ? 'Types' : name === '_rels/.rels' ? 'Relationships' : extension === '.docx' ? 'document' : extension === '.xlsx' ? 'workbook' : 'presentation'
      if (!new RegExp(`<\\s*(?:[A-Za-z][\\w.-]*:)?${root}(?:\\s|>)`).test(xml) || !xml.includes('</')) return false
    }
    names.add(name)
    cursor = next
  }
  const documentPart = extension === '.docx' ? 'word/document.xml' : extension === '.xlsx' ? 'xl/workbook.xml' : 'ppt/presentation.xml'
  return cursor === footer && names.has('[Content_Types].xml') && names.has('_rels/.rels') && names.has(documentPart)
}

function detectAllowedUpload(buffer: Buffer, fileName: string, declaredMime: string, assetType: string) {
  const lower = String(fileName || '').toLowerCase()
  const header = buffer.subarray(0, 16)
  const isPdf = header.subarray(0, 4).toString('ascii') === '%PDF'
  const isPng = header.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  const isJpg = header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff
  const isZip = header.subarray(0, 2).toString('ascii') === 'PK'
  const image = assetType === 'profilePhoto'
  const maxBytes = image ? IMAGE_MAX_BYTES : DOCUMENT_MAX_BYTES
  if (buffer.byteLength > maxBytes) throw new Error('FILE_TOO_LARGE')
  if (image) {
    if (isPng) return { mimeType: 'image/png' }
    if (isJpg) return { mimeType: 'image/jpeg' }
    throw new Error('UNSUPPORTED_IMAGE_TYPE')
  }
  if (isPdf) return { mimeType: 'application/pdf' }
  if (isPng) return { mimeType: 'image/png' }
  if (isJpg) return { mimeType: 'image/jpeg' }
  if (isZip) {
    const extension = ['.docx', '.xlsx', '.pptx'].find((ext) => lower.endsWith(ext))
    if (extension && validOfficeArchive(buffer, extension)) {
      return { mimeType: extension === '.docx' ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : extension === '.xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }
    }
  }
  throw new Error('UNSUPPORTED_FILE_TYPE')
}

function uploadErrorResponse(error: unknown) {
  const raw = String((error as any)?.message || error || '')
  if (raw === 'FILE_TOO_LARGE') return NextResponse.json({ error: 'FILE_TOO_LARGE' }, { status: 413 })
  if (raw.includes('URL_') || raw.includes('INVALID_URL')) return NextResponse.json({ error: raw }, { status: 400 })
  if (raw.includes('UNSUPPORTED_')) return NextResponse.json({ error: raw }, { status: 400 })
  return NextResponse.json({ error: 'UPLOAD_FAILED', message: storageErrorMessage(error) }, { status: 500 })
}

async function loadRepresentative(token: string) {
  const tokenHash = hashRepresentativeOnboardingToken(token)
  const rep = await db.academyRepresentative.findFirst({
    where: { onboardingTokenHash: tokenHash, deletedAt: null, status: { notIn: ['SUSPENDED', 'REVOKED'] } },
    include: { files: { orderBy: [{ displayOrder: 'asc' }, { createdAt: 'desc' }] } },
  }).catch(() => null)
  if (!rep) return { representative: null, expired: false }
  if (rep.onboardingExpiresAt && rep.onboardingExpiresAt.getTime() < Date.now()) {
    return { representative: null, expired: true }
  }
  return { representative: rep, expired: false }
}

function onboardingNotFound(expired = false) {
  return NextResponse.json(
    { error: expired ? 'LINK_EXPIRED' : 'NOT_FOUND', message: expired ? 'انتهت صلاحية الرابط، اطلب رابط جديد من الإدارة' : 'رابط الاستكمال غير صالح' },
    { status: expired ? 410 : 404 }
  )
}

function parseJson(raw: string) {
  const match = raw.match(/\{[\s\S]*\}/)
  if (!match) throw new Error('NO_JSON')
  return JSON.parse(match[0])
}

async function rewriteRepresentativeProfile(rep: any) {
  const fileEvidence = Array.isArray(rep.files)
    ? rep.files
        .filter((f: any) => f.extractedText || f.description || f.externalUrl)
        .slice(0, 12)
        .map((f: any) => `ملف: ${f.title} [${f.kind}]\nوصف: ${compact(f.description, 700)}\nنص مستخرج: ${compact(f.extractedText, 2400)}\nرابط: ${f.externalUrl || f.fileUrl || ''}`)
        .join('\n\n---\n\n')
    : ''

  const system = `أنت محرر سيرة مهنية رسمي للأكاديمية الأمريكية للاستشارات والتدريب.
أعد صياغة ملف ممثل أكاديمي للعرض داخل منصة رسمية.
القواعد:
- لا تخترع شهادات أو ألقاباً أو مناصب غير موجودة في المدخلات.
- لا تغيّر نطاق التمثيل أو الدولة.
- اكتب بلغة عربية مهنية هادئة.
- أعد JSON فقط.`

  const prompt = `بيانات الممثل:
الاسم: ${rep.fullName}
الصفة: ${rep.displayTitle || ''}
الدرجة: ${rep.degreeTitle || ''}
الرتبة: ${rep.academicRank || ''}
الدولة: ${rep.country}
المنطقة: ${rep.region}
النطاق: ${rep.territory || ''}
التخصص: ${rep.specialization || ''}
السيرة الخام: ${compact(rep.rawBio, 9000)}
الأعمال: ${compact(rep.worksSummary, 5000)}
الإنجازات: ${compact(rep.achievements, 5000)}
الملفات:
${fileEvidence || 'لا توجد ملفات مقروءة.'}

أعد JSON بهذا الشكل:
{
  "shortBio": "ملخص عام في 35-55 كلمة",
  "professionalBio": "سيرة مهنية رسمية من 3 إلى 5 فقرات قصيرة",
  "worksSummary": "ملخص أعمال وخبرات منظم",
  "achievements": "إنجازات ومجالات تميز بصياغة حذرة",
  "publicContactNote": "جملة رسمية قصيرة للتواصل ونطاق التمثيل"
}`

  const raw = await textAiCompleteJson({ system, history: [{ role: 'user', text: prompt }], temperature: 0.25, maxOutputTokens: 2200 })
  return parseJson(raw)
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const limited = await enforceOnboardingRateLimit(req, token, 'GET')
  if (limited) return limited
  const loaded = await loadRepresentative(token)
  if (!loaded.representative) return onboardingNotFound(loaded.expired)
  const rep = loaded.representative
  const visible = serializeRepresentative(rep, originFrom(req), false)
  return NextResponse.json({ representative: { ...visible, files: rep.files.map((file) => ({ id: file.id, title: file.title, kind: file.kind, description: file.description, reviewStatus: file.reviewStatus || 'APPROVED', reviewNote: file.reviewNote, externalUrl: file.externalUrl, fileUrl: file.reviewStatus === 'APPROVED' ? visible.files?.find((item) => item.id === file.id)?.fileUrl || null : null })), rawBio: rep.rawBio, onboardingStatus: rep.onboardingStatus, aiRewriteStatus: rep.aiRewriteStatus, aiRewriteNote: rep.aiRewriteNote } })
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const limited = await enforceOnboardingRateLimit(req, token, 'PATCH')
  if (limited) return limited
  const loaded = await loadRepresentative(token)
  if (!loaded.representative) return onboardingNotFound(loaded.expired)
  const rep = loaded.representative
  const body = await req.json().catch(() => ({}))
  const submit = body.submit === true
  const pendingSensitiveChanges: Record<string, string> = {}
  const sensitiveFields = [
    ['fullName', 'الاسم الكامل بالعربي', rep.fullName],
    ['fullNameEn', 'الاسم الكامل بالإنجليزي', null],
    ['email', 'البريد الإلكتروني', rep.email],
    ['phone', 'الهاتف', rep.phone],
    ['whatsapp', 'واتساب', rep.whatsapp],
  ] as const
  for (const [key, label, current] of sensitiveFields) {
    const next = text(body[key], key === 'fullNameEn' ? 220 : 320)
    if (next && next !== String(current || '')) pendingSensitiveChanges[label] = next
  }
  if (Object.keys(pendingSensitiveChanges).length > 0) {
    await db.academyRepresentativeFile.create({
      data: {
        representativeId: rep.id,
        kind: 'PROFILE_CHANGE',
        title: 'تعديل بيانات حساسة بانتظار مراجعة الإدارة',
        description: JSON.stringify(pendingSensitiveChanges, null, 2),
        reviewStatus: 'PENDING_REVIEW',
      },
    }).catch(() => null)
  }
  let safeWebsite = rep.website
  if (body.website) {
    try { safeWebsite = await validatePublicHttpsUrl(String(body.website)) }
    catch (error) { return uploadErrorResponse(error) }
  }
  const publicLocked = String(rep.status || '').toUpperCase() === 'ACTIVE'
  if (publicLocked) {
    const pendingProfileChanges: Record<string, string> = {}
    const profileFields = [
      ['degreeTitle', 'الدرجة العلمية', rep.degreeTitle, 220],
      ['academicRank', 'الرتبة العلمية', rep.academicRank, 160],
      ['country', 'الدولة', rep.country, 120],
      ['city', 'المدينة', rep.city, 120],
      ['specialization', 'التخصص', rep.specialization, 260],
      ['rawBio', 'السيرة الخام', rep.rawBio, 12000],
      ['worksSummary', 'الأعمال والخبرات', rep.worksSummary, 6000],
      ['achievements', 'الإنجازات', rep.achievements, 6000],
      ['publicContactNote', 'ملاحظة التواصل العامة', rep.publicContactNote, 1200],
    ] as const
    for (const [key, label, current, max] of profileFields) {
      const next = text(body[key], max)
      if (next && next !== String(current || '')) pendingProfileChanges[label] = next
    }
    if (safeWebsite && safeWebsite !== rep.website) pendingProfileChanges['الموقع الإلكتروني'] = safeWebsite
    if (Object.keys(pendingProfileChanges).length > 0) {
      await db.academyRepresentativeFile.create({
        data: { representativeId: rep.id, kind: 'PROFILE_UPDATE', title: 'تعديلات ملف الممثل بانتظار اعتماد الإدارة', description: JSON.stringify(pendingProfileChanges, null, 2), reviewStatus: 'PENDING_REVIEW' },
      }).catch(() => null)
    }
  }

  let updated = await db.academyRepresentative.update({
    where: { id: rep.id },
    data: {
      ...(publicLocked ? {} : {
        degreeTitle: text(body.degreeTitle, 220) ?? rep.degreeTitle,
        academicRank: text(body.academicRank, 160) ?? rep.academicRank,
        country: text(body.country, 120) ?? rep.country,
        city: text(body.city, 120) ?? rep.city,
        specialization: text(body.specialization, 260) ?? rep.specialization,
        rawBio: text(body.rawBio, 12000) ?? rep.rawBio,
        worksSummary: text(body.worksSummary, 6000) ?? rep.worksSummary,
        achievements: text(body.achievements, 6000) ?? rep.achievements,
        website: safeWebsite,
        publicContactNote: text(body.publicContactNote, 1200) ?? rep.publicContactNote,
      }),
      onboardingStatus: submit || rep.onboardingStatus === 'SUBMITTED_REVIEW' ? 'SUBMITTED_REVIEW' : 'WAITING_PROFILE',
      onboardingSubmittedAt: submit ? new Date() : rep.onboardingSubmittedAt,
    },
    include: { files: { orderBy: [{ displayOrder: 'asc' }, { createdAt: 'desc' }] } },
  })

  if (submit && !publicLocked) {
    try {
      const rewritten = await rewriteRepresentativeProfile(updated)
      updated = await db.academyRepresentative.update({
        where: { id: rep.id },
        data: {
          shortBio: compact(rewritten.shortBio, 900) || updated.shortBio,
          professionalBio: compact(rewritten.professionalBio, 12000) || updated.professionalBio,
          worksSummary: compact(rewritten.worksSummary, 6000) || updated.worksSummary,
          achievements: compact(rewritten.achievements, 6000) || updated.achievements,
          publicContactNote: compact(rewritten.publicContactNote, 1200) || updated.publicContactNote,
          aiRewriteStatus: 'UPDATED',
          aiRewriteNote: 'تمت إعادة صياغة ملف الممثل بعد رفع البيانات من رابط الاستكمال.',
        },
        include: { files: { orderBy: [{ displayOrder: 'asc' }, { createdAt: 'desc' }] } },
      })
    } catch (error: any) {
      updated = await db.academyRepresentative.update({
        where: { id: rep.id },
        data: { aiRewriteStatus: 'FAILED', aiRewriteNote: String(error?.message || error).slice(0, 500) },
        include: { files: { orderBy: [{ displayOrder: 'asc' }, { createdAt: 'desc' }] } },
      })
    }
  }

  await db.auditLog.create({
    data: { actorName: updated.fullName, action: submit ? 'REPRESENTATIVE_ONBOARDING_SUBMITTED' : 'REPRESENTATIVE_ONBOARDING_UPDATED', entity: 'AcademyRepresentative', entityId: updated.id, details: `${updated.fullName} — ${updated.country}` },
  }).catch(() => {})

  if (submit && rep.onboardingStatus !== 'SUBMITTED_REVIEW') {
    const admins = await db.user.findMany({ where: { role: 'ADMIN', status: 'ACTIVE' }, select: { email: true } }).catch(() => [])
    await Promise.all(admins.map((admin) => emailAdminRepresentativeProfileSubmitted(admin.email, {
      name: updated.fullName,
      country: updated.country,
      region: updated.region,
      email: updated.email,
    }).catch(() => false)))
  }

  return NextResponse.json({ representative: { ...serializeRepresentative(updated, originFrom(req), false), rawBio: updated.rawBio, onboardingStatus: updated.onboardingStatus, aiRewriteStatus: updated.aiRewriteStatus, aiRewriteNote: updated.aiRewriteNote } })
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const limited = await enforceOnboardingRateLimit(req, token, 'POST')
  if (limited) return limited
  const loaded = await loadRepresentative(token)
  if (!loaded.representative) return onboardingNotFound(loaded.expired)
  const rep = loaded.representative
  const maxRequestBytes = DOCUMENT_MAX_BYTES + 256 * 1024
  const declaredLength = req.headers.get('content-length')
  if (declaredLength && (!/^\d+$/.test(declaredLength) || Number(declaredLength) > maxRequestBytes)) {
    return NextResponse.json({ error: 'FILE_TOO_LARGE' }, { status: 413 })
  }
  // Enforce the bound while streaming, including chunked requests without Content-Length.
  if (req.body) {
    const reader = req.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > maxRequestBytes) {
          await reader.cancel().catch(() => {})
          return NextResponse.json({ error: 'FILE_TOO_LARGE' }, { status: 413 })
        }
        chunks.push(value)
      }
    } finally { reader.releaseLock() }
    const boundedBody = new ArrayBuffer(size)
    const bytes = new Uint8Array(boundedBody)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    req = new NextRequest(req.url, { method: 'POST', headers: req.headers, body: boundedBody })
  }
  const form = await req.formData()
  const file = form.get('file')
  const externalUrl = text(form.get('externalUrl'), 800)
  const assetType = String(form.get('assetType') || 'file')
  const kind = String(form.get('kind') || 'OTHER').slice(0, 40)
  const title = text(form.get('title'), 220) || 'ملف ممثل الأكاديمية'
  const description = text(form.get('description'), 1200)

  const safeOnboardingFile = (row: {
    id: string; kind: string; title: string; description: string | null; externalUrl: string | null; fileName: string | null; mimeType: string | null; size: number | null; fileUrl: string | null; reviewStatus: string; createdAt: Date
  }) => ({
    id: row.id,
    kind: row.kind,
    title: row.title,
    description: row.description,
    externalUrl: row.externalUrl,
    fileName: row.fileName,
    mimeType: row.mimeType,
    size: row.size,
    fileUrl: row.fileUrl,
    reviewStatus: row.reviewStatus,
    createdAt: row.createdAt,
  })

  if (externalUrl && assetType === 'file') {
    try {
      const safeExternalUrl = await validatePublicHttpsUrl(externalUrl)
      const created = await db.academyRepresentativeFile.create({ data: { representativeId: rep.id, kind: kind || 'LINK', title, description, externalUrl: safeExternalUrl, fileUrl: safeExternalUrl, storageProvider: 'external-url', storageKey: safeExternalUrl, reviewStatus: 'PENDING_REVIEW' } })
      return NextResponse.json({ file: safeOnboardingFile(created) })
    } catch (error) {
      return uploadErrorResponse(error)
    }
  }

  if (!(file instanceof File)) return NextResponse.json({ error: 'NO_FILE' }, { status: 400 })
  if (file.size > (assetType === 'profilePhoto' ? IMAGE_MAX_BYTES : DOCUMENT_MAX_BYTES)) {
    return NextResponse.json({ error: 'FILE_TOO_LARGE' }, { status: 413 })
  }
  try {
    const buffer = Buffer.from(await file.arrayBuffer())
    const detected = detectAllowedUpload(buffer, file.name || 'file', file.type || 'application/octet-stream', assetType)
    const stored = await storeFileBuffer({ buffer, fileName: file.name || 'file', mimeType: detected.mimeType, namespace: `representatives-private/${rep.id}` })
    if (assetType === 'profilePhoto') {
      if (String(rep.status || '').toUpperCase() === 'ACTIVE') {
        const created = await db.academyRepresentativeFile.create({ data: { representativeId: rep.id, kind: 'PROFILE_PHOTO', title: 'صورة شخصية بانتظار اعتماد الإدارة', fileName: file.name, mimeType: stored.mimeType, size: stored.size, storageProvider: stored.provider, storageKey: stored.key, fileUrl: stored.url, reviewStatus: 'PENDING_REVIEW' } })
        await db.academyRepresentative.update({ where: { id: rep.id }, data: { onboardingStatus: rep.onboardingStatus === 'SUBMITTED_REVIEW' ? 'SUBMITTED_REVIEW' : 'WAITING_PROFILE' } })
        return NextResponse.json({ file: safeOnboardingFile(created) })
      }
      const updated = await db.academyRepresentative.update({
        where: { id: rep.id },
        data: { profilePhotoUrl: stored.url, profilePhotoName: file.name, profilePhotoMime: stored.mimeType, profilePhotoSize: stored.size, profilePhotoStorageProvider: stored.provider, profilePhotoStorageKey: stored.key, onboardingStatus: rep.onboardingStatus === 'SUBMITTED_REVIEW' ? 'SUBMITTED_REVIEW' : 'WAITING_PROFILE' },
        include: { files: true },
      })
      return NextResponse.json({ representative: serializeRepresentative(updated, originFrom(req), false) })
    }
    if (assetType === 'officialCard') {
      if (String(rep.status || '').toUpperCase() === 'ACTIVE') {
        const created = await db.academyRepresentativeFile.create({ data: { representativeId: rep.id, kind: 'OFFICIAL_CARD', title: 'بطاقة رسمية بانتظار اعتماد الإدارة', fileName: file.name, mimeType: stored.mimeType, size: stored.size, storageProvider: stored.provider, storageKey: stored.key, fileUrl: stored.url, reviewStatus: 'PENDING_REVIEW' } })
        await db.academyRepresentative.update({ where: { id: rep.id }, data: { onboardingStatus: rep.onboardingStatus === 'SUBMITTED_REVIEW' ? 'SUBMITTED_REVIEW' : 'WAITING_PROFILE' } })
        return NextResponse.json({ file: safeOnboardingFile(created) })
      }
      const updated = await db.academyRepresentative.update({
        where: { id: rep.id },
        data: { officialCardUrl: stored.url, officialCardName: file.name, officialCardMime: stored.mimeType, officialCardSize: stored.size, officialCardStorageProvider: stored.provider, officialCardStorageKey: stored.key, onboardingStatus: rep.onboardingStatus === 'SUBMITTED_REVIEW' ? 'SUBMITTED_REVIEW' : 'WAITING_PROFILE' },
        include: { files: true },
      })
      return NextResponse.json({ representative: serializeRepresentative(updated, originFrom(req), false) })
    }
    const extracted = await extractDocumentText(buffer, detected.mimeType, file.name || 'file', 50000).catch(() => null)
    const created = await db.academyRepresentativeFile.create({
      data: { representativeId: rep.id, kind, title, description, fileName: file.name, mimeType: stored.mimeType, size: stored.size, storageProvider: stored.provider, storageKey: stored.key, fileUrl: stored.url, extractedText: extracted?.readable ? extracted.text : null, reviewStatus: 'PENDING_REVIEW' },
    })
    return NextResponse.json({ file: safeOnboardingFile(created), extraction: extracted ? { readable: extracted.readable, reader: extracted.reader, note: extracted.note } : null })
  } catch (error) {
    return uploadErrorResponse(error)
  }
}

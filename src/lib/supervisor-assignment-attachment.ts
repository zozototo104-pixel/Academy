const MAX_BYTES = 6 * 1024 * 1024
const RESPONSE_HEADERS = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }

type AttachmentRow = {
  userId: string
  assignment: { programId: string }
  submittedAt: Date
  fileName: string | null
  fileStorageKey: string | null
  fileStorageProvider: string | null
  size: number | null
}
type Actor = { id: string; role: string }
type AttachmentDeps = {
  load: (id: string) => Promise<AttachmentRow | null>
  assertScope: (actor: Actor, row: AttachmentRow) => Promise<unknown>
  read: (input: { key: string; provider: 'local' | 's3'; maxBytes: number }) => Promise<{ buffer: Uint8Array } | null>
}
function error(message: string, status: number) {
  return Response.json({ error: message }, { status, headers: RESPONSE_HEADERS })
}
function identity(row: AttachmentRow) {
  return JSON.stringify([row.userId, row.assignment.programId, row.fileStorageProvider, row.fileStorageKey, row.submittedAt.toISOString()])
}

export async function respondWithSupervisorAssignmentAttachment(id: string, actor: Actor, deps: AttachmentDeps) {
  if (actor.role !== 'ADMIN' && actor.role !== 'SUPERVISOR')
    return error('غير مصرح لك بتنزيل هذا الملف', 403)
  const row = await deps.load(id)
  if (!row) return error('التسليم غير موجود', 404)
  await deps.assertScope(actor, row)
  const key = row.fileStorageKey
  const provider = row.fileStorageProvider
  if (!key || !key.startsWith(`assignments/${row.userId}/`) ||
      key.split('/').some(part => part === '' || part === '.' || part === '..') ||
      key.includes('\\') || (provider !== 'local' && provider !== 's3'))
    return error('الملف غير موجود', 404)
  if (row.size != null && row.size > MAX_BYTES)
    return error('حجم الملف يتجاوز حد التحميل', 413)

  // Return bytes directly, never a transferable storage credential.
  const file = await deps.read({ key, provider, maxBytes: MAX_BYTES })
  if (!file) return error('الملف غير موجود', 404)
  if (file.buffer.byteLength > MAX_BYTES) return error('حجم الملف يتجاوز حد التحميل', 413)
  // Assignment and submission may change while storage is returning bytes.
  const current = await deps.load(id)
  if (!current || identity(current) !== identity(row))
    return error('تغيّر التسليم. حدّث الصفحة قبل مراجعة الملف.', 409)
  await deps.assertScope(actor, current)

  const safeName = Array.from(current.fileName || 'attachment').slice(0, 180)
    .map(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 || c === '/' || c === '\\' ? '_' : c)
    .join('')
  let encoded = 'attachment'
  try {
    encoded = encodeURIComponent(safeName).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16))
  } catch { /* Keep the safe fallback if an old filename contains malformed Unicode. */ }
  return new Response(new Uint8Array(file.buffer), {
    headers: {
      ...RESPONSE_HEADERS,
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="attachment"; filename*=UTF-8''${encoded}`,
    },
  })
}

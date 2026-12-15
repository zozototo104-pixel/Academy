// حارس عرض وثيقة الوكالة والاعتماد (فحص 2026-11-18): الملكية بـ userId
// أولاً، وبالبريد للطلبات التاريخية بلا userId — والبريد لا يُقبل إلا إذا
// كان userId فارغاً: طلب جديد بـ userId مختلف لا يفتحه البريد وحده (شرط 2026-11-18).
import { describe, expect, test, mock } from 'bun:test'
import { NextRequest } from 'next/server'
import { loadAgentDocumentBlob } from '@/lib/agent-document-preview'

let currentUser: any = null
let currentDoc: any = null
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/dloAAAAASUVORK5CYII=', 'base64')
let storedBytes = png
let storedMime: string = 'image/png'
let storageReads = 0

mock.module('@/lib/auth', () => ({
  getCurrentUser: async () => currentUser,
}))

mock.module('@/lib/db', () => ({
  db: {
    agentDocument: { findUnique: async () => currentDoc },
  },
}))

mock.module('@/lib/storage', () => ({
  getFileBufferFromStorageOrBase64: async () => { storageReads++; return { buffer: storedBytes, mimeType: storedMime } },
}))

async function getDoc() {
  const { GET } = await import('@/app/api/agent-docs/[id]/route')
  return GET(new NextRequest('http://localhost/api/agent-docs/doc1'), { params: Promise.resolve({ id: 'doc1' }) })
}

describe('عرض وثيقة الوكالة والاعتماد', () => {
  test('زائر بلا دخول يُرفض 401', async () => {
    currentUser = null
    currentDoc = { id: 'doc1', fileName: 'id.png', mimeType: 'image/png', agent: { userId: 'u1', email: 'rep@test.com' } }
    expect((await getDoc()).status).toBe(401)
  })

  test('صاحب الطلب بـ userId يفتح وثيقته ولو اختلف البريد', async () => {
    currentUser = { id: 'u1', email: 'new@test.com', role: 'STUDENT' }
    currentDoc = { id: 'doc1', fileName: 'id.png', mimeType: 'image/png', agent: { userId: 'u1', email: 'rep@test.com' } }
    const res = await getDoc()
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('image/png')
  })

  test('صاحب الطلب بالبريد يفتح وثيقته (طلب تاريخي بلا userId)', async () => {
    currentUser = { id: 'u2', email: 'rep@test.com', role: 'VISITOR' }
    currentDoc = { id: 'doc1', fileName: 'id.png', mimeType: 'image/png', agent: { userId: null, email: 'rep@test.com' } }
    expect((await getDoc()).status).toBe(200)
  })

  test('شخص غريب يُرفض 403', async () => {
    currentUser = { id: 'u9', email: 'stranger@test.com', role: 'STUDENT' }
    currentDoc = { id: 'doc1', fileName: 'id.png', mimeType: 'image/png', agent: { userId: 'u1', email: 'rep@test.com' } }
    const readsBefore = storageReads
    expect((await getDoc()).status).toBe(403)
    expect(storageReads).toBe(readsBefore)
  })

  test('نفس البريد مع userId مختلف يُرفض 403 (البريد للطلبات التاريخية بلا userId فقط)', async () => {
    currentUser = { id: 'u9', email: 'rep@test.com', role: 'STUDENT' }
    currentDoc = { id: 'doc1', fileName: 'id.png', mimeType: 'image/png', agent: { userId: 'u1', email: 'rep@test.com' } }
    expect((await getDoc()).status).toBe(403)
  })

  test('الإدارة تفتح أي وثيقة', async () => {
    currentUser = { id: 'admin1', email: 'admin@aact.academy', role: 'ADMIN' }
    currentDoc = { id: 'doc1', fileName: 'id.png', mimeType: 'image/png', agent: { userId: 'u1', email: 'rep@test.com' } }
    expect((await getDoc()).status).toBe(200)
  })

  test('وثيقة غير موجودة 404', async () => {
    currentUser = { id: 'admin1', email: 'admin@aact.academy', role: 'ADMIN' }
    currentDoc = null
    expect((await getDoc()).status).toBe(404)
  })
})


test('يبعث الملف الكبير كاملاً في أجزاء مع طول صحيح واسم عربي خاص', async () => {
  currentUser = { id: 'admin1', role: 'ADMIN' }
  currentDoc = { id: 'doc1', fileName: 'صورة المدرّب.png', mimeType: 'image/png', agent: { userId: 'u1' } }
  storedBytes = Buffer.concat([png, Buffer.alloc(5 * 1024 * 1024, 7)])
  storedMime = 'application/octet-stream'
  try {
    const res = await getDoc()
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('image/png')
    expect(res.headers.get('Cache-Control')).toContain('private, no-store')
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Content-Disposition')).toContain(encodeURIComponent(currentDoc.fileName))
    expect(Number(res.headers.get('Content-Length'))).toBe(storedBytes.length)
    const reader = res.body!.getReader()
    let pieces = 0
    const received: Buffer[] = []
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      expect(value.byteLength).toBeLessThanOrEqual(64 * 1024)
      pieces++
      received.push(Buffer.from(value))
    }
    expect(pieces).toBeGreaterThan(1)
    expect(Buffer.concat(received).equals(storedBytes)).toBe(true)
  } finally {
    storedBytes = png
    storedMime = 'image/png'
  }
})

test('PDF آمن للمعاينة، والملف غير المعروف يُرفض ولا يُعرض كصورة', async () => {
  currentUser = { id: 'admin1', role: 'ADMIN' }
  currentDoc = { id: 'doc1', fileName: 'السيرة.pdf', mimeType: 'application/pdf', agent: { userId: 'u1' } }
  try {
    storedBytes = Buffer.from('%PDF-1.7\n')
    const pdf = await loadAgentDocumentBlob(await getDoc())
    expect(pdf.mime).toBe('application/pdf')
    expect(pdf.blob.size).toBe(storedBytes.length)
    storedBytes = Buffer.from('not a document')
    expect((await getDoc()).status).toBe(415)
  } finally {
    storedBytes = png
  }
})

test('المعاينة لا تعرض ملفاً وصل ناقصاً وتكشف رفض الجلسة', async () => {
  const partial = new Response(png.subarray(0, 12), { headers: { 'Content-Type': 'image/png', 'X-Document-Bytes': String(png.length) } })
  await expect(loadAgentDocumentBlob(partial)).rejects.toThrow('انقطع تحميل المستند')
  currentUser = null
  await expect(loadAgentDocumentBlob(await getDoc())).rejects.toThrow('يجب تسجيل الدخول')
})

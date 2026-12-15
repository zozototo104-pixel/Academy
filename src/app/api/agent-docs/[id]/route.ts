import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { sameFileAccessEmail } from '@/lib/file-access-policy'
import { getFileBufferFromStorageOrBase64 } from '@/lib/storage'
import { agentDocumentFilename, agentDocumentMime } from '@/lib/agent-document-preview'

export const runtime = 'nodejs'

// GET /api/agent-docs/[id] — عرض مستند طلب وكالة/اعتماد (للإدارة أو صاحب الطلب فقط)
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const user = await getCurrentUser()
    if (!user) return NextResponse.json({ error: 'يجب تسجيل الدخول' }, { status: 401 })

    const doc = await db.agentDocument.findUnique({
      where: { id },
      include: { agent: { select: { userId: true, email: true, orgName: true } } },
    })
    if (!doc) return NextResponse.json({ error: 'المستند غير موجود' }, { status: 404 })

    // الملكية بـ userId أولاً (الطلبات الجديدة)، وبالبريد للطلبات
    // التاريخية بلا userId فقط — البريد لا يُقبل إلا إذا كان userId
    // فارغاً: طلب جديد بـ userId مختلف لا يفتحه البريد وحده
    // (شرط 2026-11-18). وهي نفس قاعدة سياسة الوصول للملفات الخاصة.
    const isOwner = doc.agent.userId === user.id || (doc.agent.userId == null && sameFileAccessEmail(doc.agent.email, user.email))
    const isAdmin = user.role === 'ADMIN'
    if (!isAdmin && !isOwner) {
      return NextResponse.json({ error: 'غير مصرح لك بعرض هذا المستند' }, { status: 403 })
    }

    const stored = await getFileBufferFromStorageOrBase64({
      provider: doc.storageProvider,
      key: doc.storageKey,
      url: doc.fileUrl,
      data: doc.data,
      mimeType: doc.mimeType,
    })
    if (!stored) return NextResponse.json({ error: 'تعذر العثور على ملف المستند في التخزين' }, { status: 404 })

    const mime = agentDocumentMime(stored.buffer)
    if (!mime) return NextResponse.json({ error: 'ملف المستند غير صالح للمعاينة كصورة أو PDF' }, { status: 415 })
    const filename = encodeURIComponent(agentDocumentFilename(doc.fileName)).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
    const buffer = stored.buffer
    let offset = 0
    // Stream the verified bytes, rather than enqueue a single buffered response.
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= buffer.byteLength) {
          controller.close()
          return
        }
        const end = Math.min(offset + 64 * 1024, buffer.byteLength)
        controller.enqueue(new Uint8Array(buffer.subarray(offset, end)))
        offset = end
      },
    })
    return new NextResponse(body, {
      headers: {
        'Content-Type': mime,
        'Content-Disposition': `inline; filename*=UTF-8''${filename}`,
        'Content-Length': String(buffer.byteLength),
        'X-Document-Bytes': String(buffer.byteLength),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store, no-transform',
      },
    })
  } catch (e) {
    console.error('agent doc GET error:', e)
    return NextResponse.json({ error: 'تعذر تحميل المستند' }, { status: 500 })
  }
}

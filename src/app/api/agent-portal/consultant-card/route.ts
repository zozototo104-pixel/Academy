import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { trainerApplicationWhere } from '@/lib/trainer-portal-scope'
import {
  readLegacyCertificateStoredFile,
  sniffLegacyCertificateMime,
} from '@/lib/legacy-certificate-files'

// GET /api/agent-portal/consultant-card?certificateId=<id>
// معاينة/تنزيل كارنيه المستشار لصاحبه فقط: حساب مسجل، طلب اعتماد
// معتمد مطابق لبريد الحساب، وشهادة سارية (غير ملغية) تابعة لذلك
// الطلب نفسه وفيها كارنيه مرفوع. إلغاء الشهادة يسكّر الكارنيه عن
// صاحبه أيضاً. أي حالة أخرى 404 حتى لا تتسرب معلومات عن شهادات
// غيره. مفتاح التخزين لا يظهر في الرابط ولا في الرد أبداً.
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function notFound() {
  return NextResponse.json({ error: 'الكارنيه غير موجود' }, { status: 404 })
}

export async function GET(req: NextRequest) {
  try {
    const user = await getCurrentUser()
    if (!user) return NextResponse.json({ error: 'تسجيل الدخول مطلوب' }, { status: 401 })
    if (['ADMIN', 'SUPERVISOR'].includes(user.role)) {
      return NextResponse.json(
        { error: 'بوابة المعتمد مخصصة لصاحب الطلب فقط، وليست لحساب الإدارة أو المشرف.' },
        { status: 403 },
      )
    }

    const certificateId = req.nextUrl.searchParams.get('certificateId')?.trim()
    if (!certificateId) return notFound()

    const trainer = req.nextUrl.searchParams.get('trainer') === '1'
    const app = await db.agentApplication.findFirst({
      where: trainer
        ? { ...trainerApplicationWhere(user), status: 'APPROVED', certificates: { some: { id: certificateId } } }
        : { email: user.email, status: 'APPROVED' },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    })
    if (!app) return notFound()

    const cert = await db.certificate.findFirst({
      where: { id: certificateId, agentId: app.id },
    })
    if (!cert || cert.legacy || cert.comprehensiveExamId || cert.type !== 'ACCREDITATION' ||
        !cert.valid || cert.revokedAt) {
      return notFound()
    }
    if (!cert.consultantCardFileKey) return notFound()

    const stored = await readLegacyCertificateStoredFile(
      cert.consultantCardFileKey,
      cert.consultantCardMime,
    )
    if (!stored) return notFound()
    const mime = sniffLegacyCertificateMime(stored.buffer)
    if (!mime) return NextResponse.json({ error: 'الكارنيه المخزن غير مدعوم' }, { status: 400 })

    const download = req.nextUrl.searchParams.get('download') === '1'
    const ext = mime === 'application/pdf' ? 'pdf' : mime === 'image/png' ? 'png' : 'jpg'
    // Serve the validated bytes in chunks; buffered function responses can
    // reject a card above 4.5 MB even though uploads support up to 10 MiB.
    let offset = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= stored.buffer.byteLength) {
          controller.close()
          return
        }
        const end = Math.min(offset + 64 * 1024, stored.buffer.byteLength)
        controller.enqueue(new Uint8Array(stored.buffer.subarray(offset, end)))
        offset = end
      },
    })
    return new NextResponse(stream, {
      headers: {
        'Content-Type': mime,
        'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="consultant-card-${cert.serial}.${ext}"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (error) {
    console.error('agent portal consultant card error:', error)
    return NextResponse.json({ error: 'تعذر عرض الكارنيه' }, { status: 500 })
  }
}

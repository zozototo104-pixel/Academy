import { NextRequest, NextResponse } from 'next/server'
import { readCampusContext } from '@/lib/campus-context'
import { answerCampusQuestion, parseCampusQuestion } from '@/lib/campus-talk'
import { checkRateLimit, clientIpFromHeaders, rateLimitHeaders } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' }

export async function POST(request: NextRequest) {
  const limit = checkRateLimit('campus-talk:' + clientIpFromHeaders(request.headers), 60, 60_000)
  if (!limit.ok) {
    return NextResponse.json({ error: 'انتظر قليلًا قبل إعادة السؤال.' }, {
      status: 429, headers: { ...headers, ...rateLimitHeaders(limit) },
    })
  }
  if (request.headers.get('sec-fetch-site') === 'cross-site' ||
      !/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) {
    return NextResponse.json({ error: 'افتح الحوار من المقر.' }, { status: 400, headers })
  }
  const query = parseCampusQuestion(await request.json().catch(() => null))
  if (!query) {
    return NextResponse.json({ error: 'اختر مكتبًا واكتب سؤالًا لا يتجاوز ٥٠٠ حرف.' }, { status: 400, headers })
  }

  try {
    // Re-read only what the current cookie can see. Never accept client-supplied
    // context, transcripts, identity, supervisor, balances or links as evidence.
    const reply = answerCampusQuestion(query, await readCampusContext())
    if (!reply) {
      return NextResponse.json({ error: 'هذا البرنامج غير متاح في جلستك. حدّث المقر واختر برنامجًا من القائمة.' }, { status: 403, headers })
    }
    return NextResponse.json(reply, { headers })
  } catch {
    return NextResponse.json({ error: 'تعذّر قراءة بيانات المقر حاليًا. أعد المحاولة أو افتح الخدمة مباشرة.' }, { status: 503, headers })
  }
}

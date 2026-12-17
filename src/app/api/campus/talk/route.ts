import { explainCampusReply } from '@/lib/campus-agent'
import { NextRequest, NextResponse } from 'next/server'
import { readCampusContext } from '@/lib/campus-context'
import { answerCampusQuestion, parseCampusQuestion } from '@/lib/campus-talk'
import { campusRateLimitResponse } from '@/lib/campus-rate-limit'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' }

export async function POST(request: NextRequest) {
  if (request.headers.get('sec-fetch-site') === 'cross-site' ||
      !/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) {
    return NextResponse.json({ error: 'افتح الحوار من المقر.' }, { status: 400, headers })
  }
  const body = await request.json().catch(() => null)
  const query = parseCampusQuestion(body)
  if (!query) {
    return NextResponse.json({ error: 'اختر مكتبًا واكتب سؤالًا لا يتجاوز ٥٠٠ حرف.' }, { status: 400, headers })
  }

  const limited = await campusRateLimitResponse(request, 'talk', headers)
  if (limited) return limited

  try {
    if (body.voice === true) {
      const {allowed} = await import('@/lib/campus-access')
      if (!await allowed('voice')) return NextResponse.json({error:'الصوت الحي غير مفعّل لحسابك.'},{status:403,headers})
    }
    // Re-read only what the current cookie can see. Never accept client-supplied
    // context, transcripts, identity, supervisor, balances or links as evidence.
    const previous = typeof body.previous === 'string' && body.previous.length <= 500 ? body.previous : undefined
    const reply = answerCampusQuestion(query, await readCampusContext(query.programId), previous)
    if (!reply) {
      return NextResponse.json({ error: 'هذا البرنامج غير متاح في جلستك. حدّث المقر واختر برنامجًا من القائمة.' }, { status: 403, headers })
    }
    // Provider selection follows the platform settings. Account records stay here.
    const result = await explainCampusReply(query, reply, previous)
    return NextResponse.json(result, { headers })
  } catch {
    return NextResponse.json({ error: 'تعذّر قراءة بيانات المقر حاليًا. أعد المحاولة أو افتح الخدمة مباشرة.' }, { status: 503, headers })
  }
}

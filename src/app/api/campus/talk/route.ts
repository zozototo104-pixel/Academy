import { countCampus, deskProfile } from '@/lib/campus-hub'
import { answerCampusEmployee, parseCampusHistory } from '@/lib/campus-employee'
import { NextRequest, NextResponse } from 'next/server'
import { readCampusContext } from '@/lib/campus-context'
import { parseCampusQuestion } from '@/lib/campus-talk'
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
    return NextResponse.json({ error: 'اختر مكتبًا واكتب سؤالك.' }, { status: 400, headers })
  }

  const limited = await campusRateLimitResponse(request, 'talk', headers)
  if (limited) return limited

  try {
    const voice = body.voice === true ? await import('@/lib/campus-access').then(m => m.voicePermission()) : null
    if (body.voice === true && !voice) {
      return NextResponse.json({ error: 'الصوت الحي غير مفعّل لحسابك.' }, { status: 403, headers })
    }
    // Identity, account, services and records come from the platform session
    // itself. The employee is the platform AI model: it receives the whole
    // conversation and this account's official platform data, decides what
    // it needs, and replies. No keyword routing thinks on its behalf.
    const context = await readCampusContext(query.programId)
    if (query.programId && !context.admin && !context.supervisor &&
        !context.programs.some(p => p.id === query.programId) &&
        !context.cards.some(c => c.programId === query.programId)) {
      return NextResponse.json({ error: 'هذا البرنامج غير متاح في جلستك. حدّث المقر واختر برنامجًا من القائمة.' }, { status: 403, headers })
    }
    const office = body.desk === 'faculty-exams' ? 'faculty-exams' : query.desk
    const restricted = () => ({ voice: false, ai: false, faq: [], instructions: '' })
    const profile = await deskProfile(office).catch(restricted)
    if (voice === 'member' && profile?.voice === false) {
      return NextResponse.json({ error: 'الصوت متوقف لهذا المكتب.' }, { status: 403, headers })
    }
    if (profile?.ai === false) {
      return NextResponse.json({ error: 'ذكاء هذا المكتب متوقف من إعدادات الإدارة.' }, { status: 503, headers })
    }
    const history = parseCampusHistory(body.history)
    const reply = await answerCampusEmployee({
      query, history, context,
      instructions: profile?.instructions || undefined,
      faq: profile?.faq,
    })
    await countCampus(office, 'ai').catch(() => null)
    return NextResponse.json(reply, { headers })
  } catch {
    // Explicit failure: never a canned or invented reply.
    return NextResponse.json({ error: 'تعذّر صياغة الذكاء الآن. جرّب مرة ثانية بعد لحظة.' }, { status: 503, headers })
  }
}

import { countCampus, deskProfile } from '@/lib/campus-hub'
import { composeCampusReply, examFactsToTypedFacts, typedFactsFromAuthorizedReply } from '@/lib/campus-agent'
import { CAMPUS_REPLY_COMPOSE_TIMEOUT_MS } from '@/lib/campus-reply-timeout'
import { NextRequest, NextResponse } from 'next/server'
import { supervisorRecords } from '@/lib/supervisor-records'
import { parseCampusQuestion } from '@/lib/campus-talk'
import { campusRateLimitResponse } from '@/lib/campus-rate-limit'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' }

export async function POST(request: NextRequest) {
  const deadlineMs = Date.now() + CAMPUS_REPLY_COMPOSE_TIMEOUT_MS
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
    const voice=body.voice===true?await import('@/lib/campus-access').then(m=>m.voicePermission()):null
    if (body.voice === true) {
      if (!voice) return NextResponse.json({error:'الصوت الحي غير مفعّل لحسابك.'},{status:403,headers})
    }
    // Re-read only what the current cookie can see. Never accept client-supplied
    // context, transcripts, identity, supervisor, balances or links as evidence.
    const previous = typeof body.previous === 'string' && body.previous.length <= 500 ? body.previous : undefined
    const history = Array.isArray(body.history)
      ? body.history.filter((h: unknown): h is string => typeof h === 'string' && !!h.trim() && h.length <= 500).slice(-10)
      : undefined
    const { context, reply } = await supervisorRecords(request,query,previous)
    if (!reply) {
      return NextResponse.json({ error: 'هذا البرنامج غير متاح في جلستك. حدّث المقر واختر برنامجًا من القائمة.' }, { status: 403, headers })
    }
    // Provider selection follows the platform settings. Account records stay here.
    const office=body.desk==='faculty-exams'?'faculty-exams':query.desk
    const restricted=()=>({voice:false,ai:false,faq:[],instructions:''})
    const profile=await deskProfile(office).catch(restricted)
    const target=query.desk===reply.desk?profile:await deskProfile(reply.desk).catch(restricted)
    if(voice==="member" && (profile?.voice===false||target?.voice===false)) return NextResponse.json({error:'الصوت متوقف لهذا المكتب.'},{status:403,headers})
    // No ready-answer shortcuts (Haris 2026-12-21): even the voice
    // question is phrased by the AI from the record facts below.
    // Single reply owner: AI phrasing is the only visible answer, bound to
    // this asker's question and record facts (masked before any provider
    // call). An approved FAQ is a fact source for the composer, never
    // appended. Fallback is a short records answer, never stacked.
    const approved=profile?.faq?.find(pair=>pair.q===query.question)
    const displayHeadings=[context.name,...(context.programs ?? []).map(p=>p.title)]
    const privateValues=[...displayHeadings,...Object.values(context.staffFacts ?? {})]
    const result = profile?.ai!==false && target?.ai!==false
      ? await composeCampusReply(query, reply, previous, {privateValues, displayHeadings, approvedFact: approved?.a,
          history, deadlineMs,
          // الملك's official exam tool reads after the plan, from the
          // session only; other domains still use his authorized reply
          // adapter until their typed tools land. No source is invented.
          toolExecutor: async plan => {
            const adapter = typedFactsFromAuthorizedReply(reply, plan)
            const nonExam = adapter.filter(fact => !/^(exam_|appeal_)/.test(fact.type))
            if (!query.programId || plan.excluded.includes('exams') ||
                !plan.tools.some(tool => tool.name.startsWith('exams.'))) return adapter
            const read = await import('@/lib/campus-context')
              .then(m => m.readCampusExamFacts(query.programId!))
            if (read.status === 'unavailable') throw new Error('CAMPUS_EXAM_FACTS_UNAVAILABLE')
            if (read.status !== 'ok') return nonExam
            return [...examFactsToTypedFacts(read.facts, plan), ...nonExam]
          }})
      : {...reply,source:'records',answer:'تعذّر رد ذكاء المقر لأن ذكاء هذا المكتب متوقف في إعدادات الإدارة، فما راح أعطيك ردًا جاهزًا بدل جوابك. فعّل ذكاء المكتب من إعدادات المقر ثم أعد السؤال.'}
    await countCampus(office,result.source==='ai'?'ai':'records').catch(()=>null)
    // Safe failure class only (no question/facts/provider/model/key), and
    // only for the admin who owns the panel settings — it names where the
    // phrasing stopped instead of leaving a bare «تعذّر».
    const { failureReason, ...visible } = result as typeof result & { failureReason?: string }
    return NextResponse.json(context.admin && failureReason ? { ...visible, failureReason } : visible, { headers })
  } catch {
    return NextResponse.json({ error: 'تعذّر قراءة بيانات المقر حاليًا. أعد المحاولة أو افتح الخدمة مباشرة.' }, { status: 503, headers })
  }
}

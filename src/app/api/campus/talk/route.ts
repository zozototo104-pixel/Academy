import { gradeReviewLines } from '@/components/campus/campus-academic'
import { asksExamRecord, asksGradeReview } from '@/lib/campus-intents'
import { countCampus, deskProfile } from '@/lib/campus-hub'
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
    const voice=body.voice===true?await import('@/lib/campus-access').then(m=>m.voicePermission()):null
    if (body.voice === true) {
      if (!voice) return NextResponse.json({error:'الصوت الحي غير مفعّل لحسابك.'},{status:403,headers})
    }
    // Re-read only what the current cookie can see. Never accept client-supplied
    // context, transcripts, identity, supervisor, balances or links as evidence.
    const previous = typeof body.previous === 'string' && body.previous.length <= 500 ? body.previous : undefined
    const context = await readCampusContext(query.programId, asksExamRecord(query.question), /واجب|تكليف/.test(query.question), query.question)
    if (context.role==='STUDENT' && asksGradeReview(query.question)) {
      const selected = query.programId ? context.programs.find(p=>p.id===query.programId)
        : context.programs.length===1 ? context.programs[0] : undefined
      if (selected?.state==='active' && !selected.applicantOnly) {
        // Invoke the official read handler in this request's session. No outbound fetch.
        const { GET } = await import('@/app/api/program-exam/appeal/route')
        const url = new URL('/api/program-exam/appeal', request.url)
        url.searchParams.set('programId',selected.id)
        const response = await GET(new NextRequest(url))
        const result = response.ok ? await response.json() : undefined
        const lines = gradeReviewLines(Array.isArray(result?.attempts) ? result.attempts : undefined)
        context.cards.push({ programId:selected.id, desk:'exams-appeals', title:selected.title,
          label:'مراجعة درجات الامتحانات', href:'/dashboard/program/'+encodeURIComponent(selected.id)+'?section=appeals',
          detail:lines.length ? lines.join('\n') : 'لم تظهر نتيجة امتحان قابلة للعرض في هذا البرنامج. راجع النتائج بعد تسليم الامتحان أو اطلب مساعدة المكتب.' })
      }
    }
    const reply = answerCampusQuestion(query, context, previous)
    if (!reply) {
      return NextResponse.json({ error: 'هذا البرنامج غير متاح في جلستك. حدّث المقر واختر برنامجًا من القائمة.' }, { status: 403, headers })
    }
    // Provider selection follows the platform settings. Account records stay here.
    const office=body.desk==='faculty-exams'?'faculty-exams':query.desk
    const restricted=()=>({voice:false,ai:false,faq:[],instructions:''})
    const profile=await deskProfile(office).catch(restricted)
    const target=query.desk===reply.desk?profile:await deskProfile(reply.desk).catch(restricted)
    if(voice==="member" && (profile?.voice===false||target?.voice===false)) return NextResponse.json({error:'الصوت متوقف لهذا المكتب.'},{status:403,headers})
    if(reply.intent==='voice' && (voice==='admin'||(!voice&&await import('@/lib/campus-access').then(async m=>m.automaticVoice(await m.accessUser()))))){
      return NextResponse.json({...reply,source:'records',answer:'الصوت مجاني ومفعّل تلقائيًا لحساب الإدارة مع جميع الموظفين. وافق على استخدام الصوت، اضغط «بدء المحادثة الصوتية» واسمح للمتصفح باستخدام الميكروفون.'},{headers})
    }
    // Only a public question can be explained externally. A personal question
    // starts with the live answer, even when a similar FAQ exists.
    const publicQuestion = !context.role || context.role==='GUEST' ||
      (context.role==='STUDENT' && !context.programs.some(p=>p.applicantOnly) &&
        /^(?:ما الفرق بين|ما المقصود ب|ما معنى|اشرح لي|كيف أختار التخصص)/.test(query.question) &&
        !/محاولاتي|درجتي|حسابي|فاتورتي|شهادتي|طلبي|برنامجي|مشرفي|سجلي|معدلي|نتيجتي/.test(query.question) &&
        !['choose-program','exam-records','staff','status','payment-history','support','lesson'].includes(reply.intent ?? ''))
    const approved=publicQuestion ? profile?.faq.find(pair=>pair.q===query.question) : undefined
    const selectedProgram = query.programId ? context.programs?.find(p=>p.id===query.programId)
      : context.programs?.length===1 ? context.programs[0] : undefined
    const accountState = context.admin ? 'إدارة مسجلة الدخول'
      : context.role==='SUPERVISOR' ? 'مشرف مسجل الدخول'
      : context.role==='STUDENT' ? 'طالب مسجل الدخول' + (selectedProgram?.state ? '، حالة برنامجه ' + selectedProgram.state : '')
      : context.role==='VISITOR' ? 'حساب زائر مسجل' : 'زائر غير مسجل الدخول'
    const response = publicQuestion && profile?.ai!==false && target?.ai!==false
      ? await explainCampusReply(query, reply, previous,target?.instructions,accountState)
      : {...reply,source:'records'}
    const result = approved && !response.answer.includes(approved.a)
      ? {...response,answer:response.answer+'\n\nمن إدارة المكتب\n'+approved.a}
      : response
    await countCampus(office,result.source==='ai'?'ai':'records').catch(()=>null)
    return NextResponse.json(result, { headers })
  } catch {
    return NextResponse.json({ error: 'تعذّر قراءة بيانات المقر حاليًا. أعد المحاولة أو افتح الخدمة مباشرة.' }, { status: 503, headers })
  }
}

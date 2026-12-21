import { countCampus, deskProfile } from '@/lib/campus-hub'
import { explainCampusReply } from '@/lib/campus-agent'
import { NextRequest, NextResponse } from 'next/server'
import { supervisorRecords } from '@/lib/supervisor-records'
import { parseCampusQuestion } from '@/lib/campus-talk'
import { campusRateLimitResponse } from '@/lib/campus-rate-limit'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' }

function normalizePublicText(value: string) {
  return value.normalize('NFKC').toLowerCase()
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/[ً-ْـٰ]/g, '')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim()
}

const RECORDS_ONLY_INTENTS = new Set([
  'verify-email', 'disabled', 'researcher', 'choose-program', 'exam-records', 'raise-result',
  'staff', 'status', 'payment-history', 'support', 'clarify',
  'monitor', 'switch-study', 'admin-payments', 'personal-meetings',
])
const PUBLIC_STUDENT_QUESTION = /^(?:ما الفرق|شو الفرق|الفرق بين|ما المقصود|ما معني|شو معني|اشرح ?لي|اشرح |فهمني|وضح ?لي|كيف اختار التخصص|كيف تعمل|ما شروط|كيف اكتب خطه البحث)/
const PERSONAL_RECORD_TERM = /محاولاتي|درجتي|علامتي|حسابي|فاتورتي|فواتيري|شهادتي|شهاداتي|طلبي|برنامجي|مشرفي|سجلي|معدلي|نتيجتي|امتحاناتي|امتحاني|محاضراتي|محاضرتي|واجباتي|تقدمي|مواعيدي|رسالتي|دفعتي/

function isCampusPublicExplainable(
  role: string | undefined,
  question: string,
  intent: string | undefined,
) {
  if (role === 'DISABLED' || role === 'ADMIN' || role === 'SUPERVISOR') return false
  if (intent && RECORDS_ONLY_INTENTS.has(intent)) return false
  if (!role || role === 'GUEST' || role === 'VISITOR' || role === 'UNVERIFIED') return true
  if (role !== 'STUDENT') return false
  if (intent === 'lesson') return true
  const normalized = normalizePublicText(question)
  return PUBLIC_STUDENT_QUESTION.test(normalized) && !PERSONAL_RECORD_TERM.test(normalized)
}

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
    if(reply.intent==='voice' && (voice==='admin'||(!voice&&await import('@/lib/campus-access').then(async m=>m.automaticVoice(await m.accessUser()))))){
      return NextResponse.json({...reply,source:'records',answer:'الصوت مجاني ومفعّل تلقائيًا لحساب الإدارة مع جميع الموظفين. وافق على استخدام الصوت، اضغط «بدء المحادثة الصوتية» واسمح للمتصفح باستخدام الميكروفون.'},{headers})
    }
    // Only a public question can be explained externally. A personal question
    // starts with the live answer, even when a similar FAQ exists.
    const publicQuestion = isCampusPublicExplainable(context.role, query.question, reply.intent)
    const approved=publicQuestion ? profile?.faq.find(pair=>pair.q===query.question) : undefined
    // The account-specific answer is already assembled locally.
    const response = publicQuestion && profile?.ai!==false && target?.ai!==false
      ? await explainCampusReply(query, reply, previous)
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

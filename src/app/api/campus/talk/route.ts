import { countCampus, deskProfile } from '@/lib/campus-hub'
import { composeCampusReply } from '@/lib/campus-agent'
import { NextRequest, NextResponse } from 'next/server'
import { supervisorRecords } from '@/lib/supervisor-records'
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
    // Single reply owner: AI phrasing is the only visible answer, bound to
    // this asker's question and record facts (masked before any provider
    // call). An approved FAQ is a fact source for the composer, never
    // appended. Fallback is a short records answer, never stacked.
    const approved=profile?.faq?.find(pair=>pair.q===query.question)
    const displayHeadings=[context.name,...(context.programs ?? []).map(p=>p.title)]
    const privateValues=[...displayHeadings,...Object.values(context.staffFacts ?? {})]
    const result = profile?.ai!==false && target?.ai!==false
      ? await composeCampusReply(query, reply, previous, {privateValues, displayHeadings, approvedFact: approved?.a})
      : {...reply,source:'records'}
    await countCampus(office,result.source==='ai'?'ai':'records').catch(()=>null)
    return NextResponse.json(result, { headers })
  } catch {
    return NextResponse.json({ error: 'تعذّر قراءة بيانات المقر حاليًا. أعد المحاولة أو افتح الخدمة مباشرة.' }, { status: 503, headers })
  }
}

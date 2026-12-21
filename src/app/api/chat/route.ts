import { isSupervisorRecordQuestion } from '@/lib/supervisor-record-question'
import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { enforceDatabaseApiRateLimit } from '@/lib/rate-limit'
import { platformAgentComplete, platformAgentStream } from '@/lib/platform-agent'
import {
  createHumanHandoffRequest,
  hasPendingPlatformChatHandoffDetailsPrompt,
  hasRecentHumanHandoffRequest,
  getHumanHandoffConfirmationReply,
  looksLikePlatformChatHandoffDetails,
  wantsPlatformChatHumanSupport,
  withHumanHandoffActiveNote,
} from '@/lib/human-handoff'
import { requireStudentAiSupervisorAccess } from '@/lib/student-ai-access'
import { enforceAiUserDailyCostCap, recordAiUsage } from '@/lib/ai-usage-accounting'
import { updateStudentAcademicMemory } from '@/lib/supervisor-ai'
import { wrapUntrustedUiContext } from '@/lib/untrusted-context'
import { deadlineFromNow } from '@/lib/prod-safety'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

// GET /api/chat — سجل المحادثة (نصي وصوتي مع النسخ المفرّغ)
export async function GET(req: NextRequest) {
  try {
    const user = await requireUser()
    await requireStudentAiSupervisorAccess(user, req.nextUrl.searchParams.get('programId'))
    const messages = await db.chatMessage.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: 'asc' },
      take: 150,
    })
    return NextResponse.json({ messages })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 })
    }
    if (String(e?.message || '').includes('AI_SUPERVISOR_LOCKED')) {
      return NextResponse.json({ error: e?.reason || 'المشرف الذكي غير مفعل لهذا الطالب بعد.' }, { status: e?.status || 403 })
    }
    return NextResponse.json({ error: 'خطأ في تحميل المحادثة' }, { status: 500 })
  }
}

// POST /api/chat — محادثة مع المشرف الذكي (نصية أو صوتية مع نسخة مفرّغة)
export async function POST(req: NextRequest) {
  try {
    const user = await requireUser()
    const { message, context, mode, stream, programId } = await req.json()
    await requireStudentAiSupervisorAccess(user, typeof programId === 'string' ? programId : null)
    const limited = await enforceDatabaseApiRateLimit(req, 'chat', 12, 60 * 1000, user.id)
    if (limited) return limited
    const deadlineMs = deadlineFromNow(55_000)
    const safeUiContext = wrapUntrustedUiContext(context)
    if (!message?.trim()) {
      return NextResponse.json({ error: 'الرسالة فارغة' }, { status: 400 })
    }
    await enforceAiUserDailyCostCap({ userId: user.id, role: user.role, estimatedCostCents: 1 })

    // وكيل المنصة المتكامل: يختار الشخصية المناسبة، ويجعل المشرف الذكي جزءاً من العقل العام.
    const chatMode = mode === 'VOICE' ? 'VOICE' : 'TEXT'

    // Keep local academic facts out of future provider prompts and memory.
    const history = await db.chatMessage.findMany({
      where: { userId: user.id, OR: [{kind:null},{kind:{not:'STUDY_RECORD'}}] },
      orderBy: { createdAt: 'desc' },
      take: 20,
    })
    const ordered = history.reverse()
    const orderedMessages = ordered.map((m) => ({ role: m.role, content: m.content }))
    const userText = message.trim()
    const handoffPromptActive = hasPendingPlatformChatHandoffDetailsPrompt(orderedMessages)

    if (user.role==='STUDENT' && !handoffPromptActive && isSupervisorRecordQuestion(userText)) {
      const {supervisorRecords}=await import('@/lib/supervisor-records')
      const {reply:record}=await supervisorRecords(req,{desk:'academic-supervisor',question:userText,
        programId:typeof programId==='string'?programId:undefined})
      if(!record)return NextResponse.json({error:'حدّث قائمة برامجك واختر البرنامج المتاح.'},{status:403})
      const headers={'Cache-Control':'private, no-store'}
      const { composeStudyRecord } = await import('@/lib/study-record-reply')
      const answer = await composeStudyRecord(userText, record)
      if (!answer) return NextResponse.json({
        error: 'تعذّر إعداد رد المشرف الذكي من سجلك الآن. أعد المحاولة.',
        code: 'STUDY_RECORD_AI_UNAVAILABLE',
        // Separate, opt-in record view. Never persist this as an assistant turn.
        record: record.answer,
      }, {status:503,headers})
      await recordAiUsage({userId:user.id,provider:'MODEL_ROUTER_OR_FALLBACK',model:'ACADEMIC_SUPERVISOR',
        taskType:'CHAT',inputText:userText,outputText:answer})
      const base={userId:user.id,mode:chatMode,kind:'STUDY_RECORD'}
      const [,saved]=await db.$transaction([
        db.chatMessage.create({data:{...base,role:'user',content:userText}}),
        db.chatMessage.create({data:{...base,role:'assistant',content:answer}}),
      ])
      const meta={messageId:saved.id,agent:'ACADEMIC_SUPERVISOR',engine:'MODEL_ROUTER_OR_FALLBACK',source:'ai',kind:'STUDY_RECORD'}
      if(stream===true && chatMode==='TEXT'){
        return new Response([JSON.stringify({type:'chunk',text:answer,kind:meta.kind}),JSON.stringify({type:'done',...meta}),''].join('\n'),
          {headers:{...headers,'Content-Type':'application/x-ndjson; charset=utf-8'}})
      }
      return NextResponse.json({reply:answer,...meta},{headers})
    }
    await db.chatMessage.create({data:{userId:user.id,role:'user',content:userText.slice(0,4000),mode:chatMode}})

    if (stream === true && chatMode === 'TEXT') {
      const encoder = new TextEncoder()
      const writeEvent = (controller: ReadableStreamDefaultController<Uint8Array>, event: Record<string, any>) => {
        controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`))
      }

      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          let reply = ''
          let streamedReply = ''
          let savedDone = false
          let agentResult: { agent: any; engine: any } = { agent: 'SUPPORT', engine: 'LOCAL_RULE' }
          const emitChunk = async (chunk: string) => {
            if (!chunk) return
            writeEvent(controller, { type: 'chunk', text: chunk })
            streamedReply += chunk
          }

          try {
            if (handoffPromptActive && looksLikePlatformChatHandoffDetails(userText)) {
              await createHumanHandoffRequest({
                user: { id: user.id, name: user.name, email: user.email, phone: user.phone, role: user.role },
                message: userText,
                source: 'CHAT',
                sourceRef: user.id,
              })
              reply = await getHumanHandoffConfirmationReply()
              await emitChunk(reply)
            } else if (wantsPlatformChatHumanSupport(userText)) {
              await createHumanHandoffRequest({
                user: { id: user.id, name: user.name, email: user.email, phone: user.phone, role: user.role },
                message: userText,
                source: 'CHAT',
                sourceRef: user.id,
              })
              reply = await getHumanHandoffConfirmationReply()
              await emitChunk(reply)
            } else {
              const result = await platformAgentStream({
                userId: user.id,
                messages: [...orderedMessages, { role: 'user', content: userText }],
                uiContext: safeUiContext,
                mode: chatMode,
                deadlineMs,
              }, emitChunk)
              const hasSubmittedHandoff = await hasRecentHumanHandoffRequest(user.id)
              agentResult = result
              reply = (handoffPromptActive || hasSubmittedHandoff) ? withHumanHandoffActiveNote(result.reply) : result.reply
              if (reply !== result.reply) {
                const suffix = reply.startsWith(result.reply) ? reply.slice(result.reply.length) : `\n\n${reply}`
                await emitChunk(suffix)
              }
            }

            const saved = await db.chatMessage.create({
              data: { userId: user.id, role: 'assistant', content: reply, mode: chatMode },
            })
            savedDone = true
            await recordAiUsage({ userId: user.id, provider: String(agentResult.engine || 'CHAT'), model: String(agentResult.agent || 'platform-agent'), taskType: 'CHAT', inputText: userText, outputText: reply })

            await updateStudentAcademicMemory(user.id, {
              kind: 'CHAT',
              persona: agentResult.agent === 'EXAMS' ? 'EXAM' : agentResult.agent === 'THESIS_DEFENSE' ? 'DEFENSE' : 'CHAT',
              mode: chatMode,
              userMessage: message.trim(),
              assistantReply: reply,
            }).catch(() => {})

            writeEvent(controller, { type: 'done', messageId: saved.id, agent: agentResult.agent, engine: agentResult.engine })
          } catch (e: any) {
            console.error('Chat stream error:', e)
            const msg = String(e?.message || '')
            const error = msg.includes('EMPTY_AI_RESPONSE') || msg.includes('AI_PROVIDER_UNAVAILABLE')
              ? 'تعذر توليد إجابة أكاديمية الآن بسبب فشل مزوّد الذكاء. أعد المحاولة بعد قليل.'
              : 'خطأ في المحادثة — أعد المحاولة'
            // A cut reply is kept, not lost: save what already reached the
            // student so "continue" can resume from it. Best-effort only;
            // a save failure must not mask the error event, and nothing is
            // saved twice when the success save already ran.
            let partialMessageId: string | null = null
            if (!savedDone && streamedReply.trim()) {
              try {
                const savedPartial = await db.chatMessage.create({
                  data: { userId: user.id, role: 'assistant', content: streamedReply, mode: chatMode },
                })
                partialMessageId = savedPartial.id
              } catch {
                partialMessageId = null
              }
            }
            writeEvent(controller, { type: 'error', error, ...(partialMessageId ? { partialMessageId } : {}) })
          } finally {
            controller.close()
          }
        },
      })

      return new Response(body, {
        headers: {
          'Content-Type': 'application/x-ndjson; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'X-Accel-Buffering': 'no',
        },
      })
    }

    let reply = ''
    let agentResult: { agent: any; engine: any } = { agent: 'SUPPORT', engine: 'LOCAL_RULE' }

    if (handoffPromptActive && looksLikePlatformChatHandoffDetails(userText)) {
      await createHumanHandoffRequest({
        user: { id: user.id, name: user.name, email: user.email, phone: user.phone, role: user.role },
        message: userText,
        source: 'CHAT',
        sourceRef: user.id,
      })
      reply = await getHumanHandoffConfirmationReply()
    } else if (wantsPlatformChatHumanSupport(userText)) {
      await createHumanHandoffRequest({
        user: { id: user.id, name: user.name, email: user.email, phone: user.phone, role: user.role },
        message: userText,
        source: 'CHAT',
        sourceRef: user.id,
      })
      reply = await getHumanHandoffConfirmationReply()
    } else {
      const result = await platformAgentComplete({
        userId: user.id,
        messages: [...orderedMessages, { role: 'user', content: userText }],
        uiContext: safeUiContext,
        mode: chatMode,
        deadlineMs,
      })
      const hasSubmittedHandoff = await hasRecentHumanHandoffRequest(user.id)
      agentResult = result
      reply = (handoffPromptActive || hasSubmittedHandoff) ? withHumanHandoffActiveNote(result.reply) : result.reply
    }

    // حفظ رد الوكيل/المشرف
    const saved = await db.chatMessage.create({
      data: { userId: user.id, role: 'assistant', content: reply, mode: chatMode },
    })
    await recordAiUsage({ userId: user.id, provider: String(agentResult.engine || 'CHAT'), model: String(agentResult.agent || 'platform-agent'), taskType: 'CHAT', inputText: userText, outputText: reply })

    await updateStudentAcademicMemory(user.id, {
      kind: 'CHAT',
      persona: agentResult.agent === 'EXAMS' ? 'EXAM' : agentResult.agent === 'THESIS_DEFENSE' ? 'DEFENSE' : 'CHAT',
      mode: chatMode,
      userMessage: message.trim(),
      assistantReply: reply,
    }).catch(() => {})

    return NextResponse.json({ reply, messageId: saved.id, agent: agentResult.agent, engine: agentResult.engine })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 })
    }
    console.error('Chat error:', e)
    const message = String(e?.message || '')
    if (message.includes('AI_SUPERVISOR_LOCKED')) {
      return NextResponse.json({ error: e?.reason || 'المشرف الذكي غير مفعل لهذا الطالب بعد.' }, { status: e?.status || 403 })
    }
    if (e?.status === 429 || e?.code === 'AI_USER_DAILY_COST_CAP_EXCEEDED') {
      return NextResponse.json({ error: e?.message || 'تجاوزت سقف استخدام الذكاء الاصطناعي اليومي.' }, { status: 429 })
    }
    if (message.includes('EMPTY_AI_RESPONSE') || message.includes('AI_PROVIDER_UNAVAILABLE')) {
      return NextResponse.json({ error: 'تعذر توليد إجابة أكاديمية الآن بسبب فشل مزوّد الذكاء. أعد المحاولة بعد قليل.' }, { status: 502 })
    }
    return NextResponse.json({ error: 'خطأ في المحادثة — أعد المحاولة' }, { status: 500 })
  }
}

// DELETE /api/chat — مسح المحادثة
export async function DELETE() {
  try {
    const user = await requireUser()
    await db.chatMessage.deleteMany({ where: { userId: user.id } })
    return NextResponse.json({ ok: true })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 })
    }
    return NextResponse.json({ error: 'خطأ في المسح' }, { status: 500 })
  }
}

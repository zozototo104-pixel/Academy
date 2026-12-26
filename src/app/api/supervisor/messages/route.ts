import { after, NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { notify, notifyAdmins } from '@/lib/notify'
import { generateSupervisorThreadReply } from '@/lib/supervisor-thread-ai'

import {
  ADMIN_MESSAGE_ACTION,
  humanRecipientAvailable,
  MEETING_REQUEST_ACTION,
  SUPERVISION_MESSAGE_ACTION,
} from '@/lib/campus-meeting'
import { channelMessageRequestId, normalizeMeetingRequestKey } from '@/lib/meeting-request-id'
import { supervisionMessagePage } from '@/lib/supervision-message-page'

const SCOPES = ['SUPERVISION', 'ADMIN'] as const
const AUDIENCES = ['AI', 'HUMAN', 'ALL'] as const

function isUniqueConstraintError(err: any): boolean {
  return err?.code === 'P2002' || err?.code === '23505'
}

function matchesMeetingReplay(
  existing: {
    admissionId?: string | null
    studentId?: string
    supervisorId?: string | null
    senderId?: string | null
    scope?: string
    audience?: string
    mode?: string
    content?: string
    audioData?: string | null
    audioMime?: string | null
  },
  expected: {
    admissionId: string
    studentId: string
    supervisorId: string | null
    senderId: string
    scope: string
    audience: string
    mode: string
    content: string
    audioData: string | null
    audioMime: string | null
  },
): boolean {
  return (
    existing.admissionId === expected.admissionId &&
    existing.studentId === expected.studentId &&
    // ADMIN is a separate conversation; changing the academic supervisor
    // does not change the sender, recipient scope or identity of this message.
    (expected.scope === 'ADMIN' || (existing.supervisorId ?? null) === (expected.supervisorId ?? null)) &&
    (existing.senderId ?? null) === expected.senderId &&
    existing.scope === expected.scope &&
    existing.audience === expected.audience &&
    existing.mode === expected.mode &&
    existing.content === expected.content &&
    (existing.audioData ?? null) === (expected.audioData ?? null) &&
    (existing.audioMime ?? null) === (expected.audioMime ?? null)
  )
}

async function getAccessibleAdmission(admissionId: string, user: any) {
  const app = await db.admissionApplication.findUnique({
    where: { id: admissionId },
    include: { supervisor: { select: { id: true, name: true, status: true, role: true } } },
  })
  if (!app) return null
  // A contact email is not an academic-account grant. Unlinked historical
  // applications remain intact for verified administrative reconciliation.
  const isStudentOwner = user.role === 'STUDENT' && !!app.userId && app.userId === user.id
  const isSupervisor = user.role === 'SUPERVISOR' && !!app.userId && app.supervisorId === user.id
  const isAdmin = user.role === 'ADMIN'
  if (!isStudentOwner && !isSupervisor && !isAdmin) return null
  return app
}

function senderRole(user: any) {
  if (user.role === 'SUPERVISOR') return 'SUPERVISOR'
  if (user.role === 'ADMIN') return 'ADMIN'
  return 'STUDENT'
}

export async function GET(req: NextRequest) {
  try {
    const user = await requireUser()
    const admissionId = req.nextUrl.searchParams.get('admissionId') || ''
    if (!admissionId) return NextResponse.json({ error: 'معرّف الطالب/الطلب مطلوب' }, { status: 400 })
    const scope = req.nextUrl.searchParams.get('scope') || 'SUPERVISION'
    if (!(SCOPES as readonly string[]).includes(scope)) return NextResponse.json({ error: 'نطاق المحادثة غير صالح' }, { status: 400 })
    const app = await getAccessibleAdmission(admissionId, user)
    if (!app) return NextResponse.json({ error: 'لا تملك صلاحية قراءة هذه المحادثة' }, { status: 403 })
    // Role rules: admin never reads supervision threads, supervisor never reads admin threads.
    if (user.role === 'ADMIN' && scope === 'SUPERVISION') return NextResponse.json({ error: 'الإدارة لا تدخل محادثات الإشراف' }, { status: 403 })
    if (user.role === 'SUPERVISOR' && scope === 'ADMIN') return NextResponse.json({ error: 'المشرف لا يدخل رسائل الإدارة' }, { status: 403 })

    const rawRequestKey = req.nextUrl.searchParams.get('requestKey')
    const meetingSupervisorId = req.nextUrl.searchParams.get('meetingSupervisorId')
    let verification: { verifiedMessageId: string; matchedMessage: any } | null = null
    if (rawRequestKey !== null) {
      const requestKey = normalizeMeetingRequestKey(rawRequestKey)
      if (!requestKey) return NextResponse.json({ error: 'مفتاح إعادة المحاولة غير صالح' }, { status: 400 })
      if (meetingSupervisorId && scope !== 'SUPERVISION') {
        return NextResponse.json({ error: 'معرّف مشرف اللقاء غير صالح لهذا النطاق' }, { status: 400 })
      }
      const action = meetingSupervisorId
        ? MEETING_REQUEST_ACTION
        : scope === 'ADMIN'
          ? ADMIN_MESSAGE_ACTION
          : SUPERVISION_MESSAGE_ACTION
      const verifiedMessageId = channelMessageRequestId({
        action,
        senderId: user.id,
        admissionId,
        scope: scope as 'SUPERVISION' | 'ADMIN',
        supervisorId: meetingSupervisorId || undefined,
        requestKey,
      })
      const found = typeof db.supervisorChannelMessage?.findUnique === 'function'
        ? await db.supervisorChannelMessage.findUnique({ where: { id: verifiedMessageId } })
        : null
      const matchedMessage = found &&
        found.id === verifiedMessageId &&
        found.admissionId === admissionId &&
        found.scope === scope &&
        found.senderId === user.id &&
        (!meetingSupervisorId || found.supervisorId === meetingSupervisorId)
        ? found
        : null
      verification = { verifiedMessageId, matchedMessage }
    }

    const before = req.nextUrl.searchParams.get('before')
    if (scope === 'SUPERVISION') {
      const page = await supervisionMessagePage(admissionId, before ?? undefined)
      if (!page) return NextResponse.json({ error: 'تعذر العثور على هذه الصفحة من المحادثة' }, { status: 404 })
      return NextResponse.json(verification ? { ...page, ...verification } : page, { headers: { 'Cache-Control': 'private, no-store' } })
    }
    const messages = await db.supervisorChannelMessage.findMany({
      where: { admissionId, scope },
      orderBy: { createdAt: 'asc' },
      take: 250,
    })
    return NextResponse.json(verification ? { messages, ...verification } : { messages }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'يجب تسجيل الدخول' }, { status: 401 })
    console.error('supervisor messages GET error:', e)
    return NextResponse.json({ error: 'تعذر تحميل المحادثة' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await requireUser()
    const body = await req.json()
    const admissionId = String(body.admissionId || '')
    const content = String(body.content || '').trim()
    const mode = String(body.mode || 'TEXT').toUpperCase() === 'VOICE' ? 'VOICE' : 'TEXT'
    const audioData = String(body.audioData || '').trim()
    const audioMime = String(body.audioMime || '').trim()
    const scope = String(body.scope || 'SUPERVISION').toUpperCase()
    if (!admissionId) return NextResponse.json({ error: 'معرّف الطالب/الطلب مطلوب' }, { status: 400 })
    if (!(SCOPES as readonly string[]).includes(scope)) return NextResponse.json({ error: 'نطاق المحادثة غير صالح' }, { status: 400 })
    if (!content && !audioData) return NextResponse.json({ error: 'اكتب رسالة أو أرسل ملاحظة صوتية' }, { status: 400 })
    if (audioData && audioData.length > 2_000_000) return NextResponse.json({ error: 'الملاحظة الصوتية كبيرة جداً. أرسل تسجيلاً أقصر.' }, { status: 400 })
    let requestKey: string | undefined
    if (body.requestKey !== undefined) {
      const normalized = normalizeMeetingRequestKey(body.requestKey)
      if (!normalized) return NextResponse.json({ error: 'مفتاح إعادة المحاولة غير صالح' }, { status: 400 })
      requestKey = normalized
    }
    const app = await getAccessibleAdmission(admissionId, user)
    if (!app) return NextResponse.json({ error: 'لا تملك صلاحية إرسال رسالة لهذا الطالب' }, { status: 403 })
    // Role rules: admin stays out of supervision entirely; supervisor never sends admin-scope.
    if (user.role === 'ADMIN' && scope === 'SUPERVISION') return NextResponse.json({ error: 'الإدارة لا تراسل داخل محادثات الإشراف' }, { status: 403 })
    if (user.role === 'SUPERVISOR' && scope === 'ADMIN') return NextResponse.json({ error: 'المشرف لا يراسل داخل رسائل الإدارة' }, { status: 403 })
    if (user.role === 'ADMIN' && scope === 'ADMIN' && !app.userId) return NextResponse.json({ error: 'لا يمكن مراسلة طلب بلا حساب مرتبط' }, { status: 403 })
    // Audience is a property of student-sent supervision messages only; everyone else defaults to ALL.
    const rawAudience = String(body.audience || 'ALL').toUpperCase()
    const audience = user.role === 'STUDENT' && (AUDIENCES as readonly string[]).includes(rawAudience) ? rawAudience : 'ALL'
    if (user.role === 'STUDENT' && scope === 'SUPERVISION' && (audience === 'HUMAN' || body.meetingSupervisorId !== undefined)) {
      if (audience !== 'HUMAN' || !humanRecipientAvailable(app, body.meetingSupervisorId)) {
        return NextResponse.json({ error: 'تغيّر المشرف أو لم يعد الإشراف البشري متاحًا. حدّث صفحة الإشراف قبل الإرسال.' }, { status: 409 })
      }
    }
    const payload = {
      data: {
        admissionId,
        studentId: app.userId || user.id,
        supervisorId: app.supervisorId || null,
        senderId: user.id,
        senderRole: senderRole(user),
        scope,
        audience,
        mode,
        content: content || 'ملاحظة صوتية',
        audioData: audioData || null,
        audioMime: audioMime || null,
      },
    }
    const isMeetingRequest = body.meetingSupervisorId !== undefined && user.role === 'STUDENT' && scope === 'SUPERVISION'
    const deterministicId = requestKey
      ? isMeetingRequest && app.supervisorId
        ? channelMessageRequestId({
          action: MEETING_REQUEST_ACTION,
          senderId: user.id,
          admissionId,
          scope: 'SUPERVISION',
          supervisorId: app.supervisorId,
          requestKey,
        })
        : !isMeetingRequest
          ? channelMessageRequestId({
            action: scope === 'ADMIN' ? ADMIN_MESSAGE_ACTION : SUPERVISION_MESSAGE_ACTION,
            senderId: user.id,
            admissionId,
            scope: scope as 'SUPERVISION' | 'ADMIN',
            requestKey,
          })
          : undefined
      : undefined
    const checkAssignment = async (tx: any) => {
      // Serialize the final assignment check with changes to either party.
      const rows = await tx.$queryRaw<{ id: string }[]>`SELECT a.id FROM "AdmissionApplication" a
        JOIN "User" s ON s.id = a."supervisorId"
        WHERE a.id = ${admissionId} AND a."userId" = ${user.id} AND s.id = ${app.supervisorId}
        AND a."supervisionMode" IN ('HUMAN','HYBRID')
        AND a.status IN ('SUPERVISOR_ASSIGNED','THESIS','SCHEDULED','RESULT_APPROVED')
        AND s.role = 'SUPERVISOR' AND s.status = 'ACTIVE' FOR SHARE OF a,s`
      return rows.length > 0
    }
    let msg: any = null
    let duplicate = false
    let keyConflict = false
    if (isMeetingRequest) {
      try {
        msg = await db.$transaction(async tx => {
          if (!(await checkAssignment(tx))) return null
          if (deterministicId && typeof tx.supervisorChannelMessage?.findUnique === 'function') {
            const existing = await tx.supervisorChannelMessage.findUnique({ where: { id: deterministicId } })
            if (existing) {
              if (!matchesMeetingReplay(existing, payload.data)) {
                keyConflict = true
                return null
              }
              duplicate = true
              return existing
            }
          }
          return tx.supervisorChannelMessage.create({
            data: deterministicId ? { ...payload.data, id: deterministicId } : { ...payload.data },
          })
        })
      } catch (err: any) {
        if (deterministicId && isUniqueConstraintError(err)) {
          // Concurrent retry hit the atomic PRIMARY KEY constraint: re-verify
          // supervisor assignment and return the committed record without duplicating.
          msg = await db.$transaction(async tx => {
            if (!(await checkAssignment(tx))) return null
            const existing = await tx.supervisorChannelMessage.findUnique({ where: { id: deterministicId } })
            if (!existing) throw err
            if (!matchesMeetingReplay(existing, payload.data)) {
              keyConflict = true
              return null
            }
            duplicate = true
            return existing
          })
        } else {
          throw err
        }
      }
    } else if (deterministicId) {
      try {
        if (typeof db.supervisorChannelMessage?.findUnique === 'function') {
          const existing = await db.supervisorChannelMessage.findUnique({ where: { id: deterministicId } })
          if (existing) {
            if (!matchesMeetingReplay(existing, payload.data)) {
              keyConflict = true
            } else {
              duplicate = true
              msg = existing
            }
          }
        }
        if (!msg && !keyConflict) {
          msg = await db.supervisorChannelMessage.create({
            data: { ...payload.data, id: deterministicId },
          })
        }
      } catch (err: any) {
        if (isUniqueConstraintError(err)) {
          const existing = await db.supervisorChannelMessage.findUnique({ where: { id: deterministicId } })
          if (!existing) throw err
          if (!matchesMeetingReplay(existing, payload.data)) {
            keyConflict = true
          } else {
            duplicate = true
            msg = existing
          }
        } else {
          throw err
        }
      }
    } else {
      msg = await db.supervisorChannelMessage.create(payload)
    }
    if (keyConflict) return NextResponse.json({ error: 'مفتاح إعادة المحاولة مستخدم لطلب مختلف. أعد المحاولة بطلب جديد.' }, { status: 409 })
    if (!msg) return NextResponse.json({ error: 'تغيّر تكليف الإشراف. حدّث الصفحة قبل إرسال طلب اللقاء.' }, { status: 409 })
    if (duplicate) return NextResponse.json({ ok: true, message: msg, duplicate: true })
    if (user.role === 'STUDENT' && scope === 'SUPERVISION') {
      // Audience routing: HUMAN/ALL notify the human supervisor; AI does not.
      if (audience !== 'AI') {
        await notify(app.supervisorId || null, 'SUPERVISION', 'رسالة جديدة من طالب', `${app.fullName}: ${content || 'أرسل ملاحظة صوتية'}`, 'supervisor')
      }
      // Instant in-thread AI reply: audience AI/ALL only, text messages only (voice notes
      // carry no transcript to answer). Async via after() so the student's message is saved
      // and POST returns fast regardless of AI success; on failure nothing is posted and
      // the student message is untouched (safer than a confusing fallback notice).
      if ((audience === 'AI' || audience === 'ALL') && mode === 'TEXT' && content) {
        const studentId = app.userId || user.id
        const studentText = content
        const runAiReply = async () => {
          try {
            const reply = (await generateSupervisorThreadReply({ userId: studentId, content: studentText }) || '').trim()
            if (!reply) return
            await db.supervisorChannelMessage.create({
              data: {
                admissionId,
                studentId,
                supervisorId: app.supervisorId || null,
                senderId: null,
                senderRole: 'AI',
                scope: 'SUPERVISION',
                audience: 'ALL',
                mode: 'TEXT',
                content: reply,
              },
            })
          } catch (e) {
            console.error('supervision thread AI reply failed (student message kept):', e)
          }
        }
        try {
          after(() => runAiReply())
        } catch {
          // Outside a request scope (e.g. unit tests) after() is unavailable; fall back to
          // a fire-and-forget task with the same failure semantics.
          void runAiReply()
        }
      }
    } else if (user.role === 'STUDENT' && scope === 'ADMIN') {
      await notifyAdmins('ADMIN_MESSAGE', 'رد جديد من طالب برسائل الإدارة', `${app.fullName}: ${content || 'أرسل ملاحظة صوتية'}`, `admin-messages:${admissionId}`)
    } else if (user.role === 'ADMIN' && scope === 'ADMIN') {
      await notify(app.userId || null, 'ADMIN_MESSAGE', 'رسالة جديدة من الإدارة', content || 'أرسل مشرفك ملاحظة صوتية', `admin-messages:${admissionId}`)
    } else if (user.role === 'SUPERVISOR' && scope === 'SUPERVISION') {
      await notify(app.userId || null, 'SUPERVISION', 'رسالة من مشرفك الأكاديمي', content || 'أرسل مشرفك ملاحظة صوتية', 'dashboard')
    }
    return NextResponse.json({ ok: true, message: msg })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'يجب تسجيل الدخول' }, { status: 401 })
    console.error('supervisor messages POST error:', e)
    return NextResponse.json({ error: e?.message || 'تعذر إرسال الرسالة' }, { status: 500 })
  }
}

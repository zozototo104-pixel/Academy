import { campusMembership, meetingAllowed } from '@/lib/campus-membership'
import { campusIce } from '@/lib/campus-ice'
import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'node:crypto'
import type { CampusOfficeLine, Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { cutoff, digest, validTab } from '@/lib/campus-presence'
import { campusRateLimitResponse } from '@/lib/campus-rate-limit'
import { entitlement } from '@/lib/campus-access'
import { isVerifiedStudent } from '@/lib/student-record-ownership'
import { studentLectureAudience } from '@/lib/lectures/cohort-audience'
import { getActiveLectureProgramIds } from '@/lib/lectures/access'
import { isLecturesEnabled, isLecturesEnabledForProgram } from '@/lib/lectures/config'
import { campusLectureWindow, lectureOpen } from '@/lib/campus-lecture-gate'
import {
  bookingStatus,
  officeQueue,
  officeSlotMs,
  OFFICE_RESPONSE_MARKER,
  privateMapParticipants,
  mayAccept,
  officePlace,
  places,
  validClip,
  validOfficeRequestKey,
  visibleMode,
  type OfficeDecisionAction,
  type Place,
} from '@/lib/campus-office'

const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization', [OFFICE_RESPONSE_MARKER]: '1' }
const send = (body: unknown, status = 200) => NextResponse.json(body, { status, headers })
class Conflict extends Error {}
function refuse(reason = 'تغيّرت صلاحيات المكتب. أعد فتحه.'): never {
  throw new Conflict(reason)
}
type Tx = Prisma.TransactionClient
type Link = Pick<CampusOfficeLine, 'visitor' | 'host' | 'scope' | 'reference'>
const identity = (l: Link) => digest(JSON.stringify([l.visitor, l.host, l.scope, l.reference]))
const decisionRecordId = (
  lineKey: string,
  actorId: string,
  action: OfficeDecisionAction,
  appointmentIso: string,
  requestKey: string,
) => 'ofc_' + digest(JSON.stringify(['office-decision', lineKey, actorId, action, appointmentIso, requestKey])).slice(0, 32)
const person = { id: true, name: true, role: true, status: true, emailVerifiedAt: true }
const assigned = ['SUPERVISOR_ASSIGNED', 'THESIS', 'SCHEDULED', 'RESULT_APPROVED']
const active = (l: Pick<CampusOfficeLine, 'expires' | 'state'>, now: Date) =>
  l.expires && l.expires > now ? l.state : 'idle'
const rowFields = {
  id: true,
  visitor: true,
  host: true,
  scope: true,
  reference: true,
  changed: true,
  state: true,
  queued: true,
  expires: true,
  appointment: true,
  booking: true,
} as const

// Rebuild rights from current account relationships, never from cached invitations.
async function targets(id: string, student: boolean) {
  const list = new Map<string, Link & { name: string; title: string; program?: string | null }>()
  function add(
    host: string,
    name: string,
    scope: string,
    reference: string,
    title: string,
    program?: string | null,
  ) {
    const link = { visitor: id, host, scope, reference }
    list.set(identity(link), { ...link, name, title, program })
  }
  const apps = student
    ? await db.admissionApplication.findMany({
        where: { userId: id },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          program: true,
          programId: true,
          status: true,
          supervisionMode: true,
          supervisor: { select: person },
        },
      })
    : []
  const admins = await db.user.findMany({
    where: { role: 'ADMIN', status: 'ACTIVE' },
    select: { id: true, name: true },
  })
  for (const a of admins) if (a.id !== id) add(a.id, a.name, 'admin', apps[0]?.id || '', 'الإدارة')
  const membership = student && apps.length ? await campusMembership(id) : null
  const seen = new Set<string>()
  for (const a of apps) {
    const key = a.programId || a.id
    if (seen.has(key)) continue
    seen.add(key)
    const s = a.supervisor
    if (
      a.programId && membership && (membership.current.includes(a.programId) || membership.waiting.includes(a.programId)) &&
      s?.role === 'SUPERVISOR' &&
      s.status === 'ACTIVE' &&
      assigned.includes(a.status) &&
      ['HUMAN', 'HYBRID'].includes(a.supervisionMode)
    )
      add(s.id, s.name, 'advisor', a.id, 'المشرف · ' + a.program, a.programId)
  }
  if (student && isLecturesEnabled()) {
    const sessions = await db.lectureSession.findMany({
      where: {
        series: studentLectureAudience(id, await getActiveLectureProgramIds(id, false, true)),
        ...campusLectureWindow(new Date()),
      },
      select: {
        id: true,
        title: true,
        lecturer: { select: person },
        series: { select: { supervisor: { select: person }, programId: true, unitId: true } },
      },
    })
    for (const s of sessions) {
      const host = s.lecturer ?? s.series.supervisor
      if (
        host.status === 'ACTIVE' &&
        ['SUPERVISOR', 'ADMIN'].includes(host.role) &&
        isLecturesEnabledForProgram(s.series.programId) &&
        (await lectureOpen(id, s.series))
      )
        add(host.id, host.name, 'lecturer', s.id, 'المحاضر · ' + s.title, s.series.programId)
    }
  }
  return list
}
async function authorize(l: Link) {
  const visitor = await db.user.findFirst({ where: { id: l.visitor, status: 'ACTIVE' }, select: person })
  if (!visitor || !(visitor.role === 'SUPERVISOR' || (visitor.role === 'STUDENT' && visitor.emailVerifiedAt)))
    return
  return (await targets(visitor.id, visitor.role === 'STUDENT')).get(identity(l))
}
const openStates = ['inside', 'call']
async function notify(tx: Tx, userId: string, body: string) {
  await tx.notification.create({
    data: { userId, type: 'GENERAL', title: 'المكتب المباشر', body, link: 'campus-office' },
  })
}
async function apply(id: string, role: string, l: Link, b: Record<string, string>) {
  const key = identity(l),
    host = id === l.host,
    other = host ? l.visitor : l.host
  if (!host && id !== l.visitor) refuse()
  const action = b.action
  if (l.scope === 'advisor' && ['book','approve'].includes(action)) {
    const app=await db.admissionApplication.findUnique({where:{id:l.reference},select:{programId:true}})
    if (!await meetingAllowed({userId:l.visitor,programId:app?.programId ?? null,supervisorId:l.host}))
      refuse('اللقاء يتطلب برنامجًا جاريًا مع المشرف المعيّن.')
  }
  if (['call', 'answer', 'signal'].includes(action)) {
    const visitor = await db.user.findUnique({ where: { id: l.visitor }, select: { role: true } })
    if (visitor?.role === 'STUDENT' && !(await entitlement(l.visitor, 'voice')).enabled)
      refuse('الاتصال الحي يحتاج تفعيل الإدارة للطالب. يمكنك الكتابة أو إرسال تسجيل.')
  }
  return db.$transaction(async (tx) => {
    // All competing admissions, appointments and releases for one office serialize here.
    const hostLock = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM "User" WHERE id=${l.host} AND status='ACTIVE' FOR UPDATE`
    if (!hostLock.length) refuse()
    if (l.reference && l.scope !== 'lecturer') {
      const rows = await tx.$queryRaw<
        { supervisorId: string; status: string; supervisionMode: string }[]
      >`SELECT "supervisorId",status,"supervisionMode" FROM "AdmissionApplication" WHERE id=${l.reference} AND "userId"=${l.visitor} FOR SHARE`
      const a = rows[0]
      if (
        !a ||
        (l.scope === 'advisor' &&
          (a.supervisorId !== l.host ||
            !assigned.includes(a.status) ||
            !['HUMAN', 'HYBRID'].includes(a.supervisionMode)))
      )
        refuse()
    }
    const now = new Date(),
      where = { id: key }
    const row = await tx.campusOfficeLine.upsert({
      where,
      create: { id: key, host: l.host, visitor: l.visitor, scope: l.scope, reference: l.reference },
      update: {},
    })
    const state = active(row, now)
    const status = await tx.campusOfficeStatus.findUnique({ where: { userId: l.host } })
    const others = await tx.campusOfficeLine.findMany({
      where: { host: l.host, expires: { gt: now } },
      orderBy: [{ queued: 'asc' }, { id: 'asc' }],
      select: { id: true, state: true, visitor: true, appointment: true, booking: true },
    })
    const waiting = officeQueue(others, now)
    const lecture = await tx.campusPresence.findFirst({
      where: { actor: digest('space:' + l.host), place: 'lecture-hall', updatedAt: { gte: cutoff() } },
    })
    const mode = visibleMode(
      status?.mode === 'available' && status.place === 'grading' ? 'grading' : status?.mode,
      !!status && status.seen > cutoff(),
      status?.place === 'meetings' || others.some((r) => openStates.includes(r.state)),
      !!lecture,
    )
    const reset = { token: null, offer: null, answer: null }
    const update = (data: Prisma.CampusOfficeLineUpdateInput) =>
      // The host lock serializes office mutations. Make the token strictly monotonic even
      // when two mutations occur in the same millisecond or an instance clock regresses.
      tx.campusOfficeLine.update({ where, data: { ...data, changed: new Date(Math.max(+now, +row.changed + 1)) } })
    const ping = (text: string) => notify(tx, other, text)
    const lease = new Date(+now + 60000)
    // A booking transition and its supervision record must succeed together.
    async function recordMeeting(label:string,appointment:Date,recordId?:string){
      if(l.scope!=='advisor')return
      await tx.supervisorChannelMessage.create({data:{
        ...(recordId?{id:recordId}:{}),
        admissionId:l.reference,studentId:l.visitor,supervisorId:l.host,senderId:id,senderRole:role,
        scope:'SUPERVISION',audience:'HUMAN',mode:'TEXT',
        content:label+' · '+appointment.toLocaleString('ar',{timeZone:'Asia/Gaza',dateStyle:'medium',timeStyle:'short'})+' بتوقيت غزة',
      }})
    }
    if (['approve','cancelBooking'].includes(action) && row.appointment?.toISOString()!==b.time)
      refuse('تغيّر الموعد. راجع الوقت الحالي قبل اتخاذ القرار.')
    // A re-request at the same ISO time is a new state, not the appointment that was confirmed in
    // the earlier UI. New receipt-bearing advisor decisions bind to the version the actor saw.
    // Legacy clients without request keys retain their existing contract.
    if (l.scope === 'advisor' && ['approve', 'cancelBooking'].includes(action) && b.requestKey !== undefined &&
        (!validOfficeRequestKey(b.requestKey) || row.changed.toISOString() !== b.expectedChanged))
      refuse('تغيّر سجل الموعد أو انتهت صلاحية القرار. أعد مراجعة الطلب الحالي قبل اتخاذ القرار.')
    if (action === 'message') {
      const content = String(b.text || '').trim(),
        clip = String(b.clip || '')
      if (content.length > 1000 || (!content && !clip) || (clip && !validClip(clip)))
        refuse('راجع نص الرسالة أو التسجيل.')
      if (l.reference && l.scope !== 'lecturer') {
        await tx.supervisorChannelMessage.create({
          data: {
            admissionId: l.reference,
            studentId: l.visitor,
            supervisorId: l.scope === 'advisor' ? l.host : null,
            senderId: id,
            senderRole: role,
            scope: l.scope === 'advisor' ? 'SUPERVISION' : 'ADMIN',
            audience: 'HUMAN',
            mode: clip ? 'VOICE' : 'TEXT',
            content: content || 'رسالة صوتية',
            audioData: clip || null,
            audioMime: clip ? clip.slice(5, clip.indexOf(';')) : null,
          },
        })
      } else await tx.campusOfficePost.create({ data: { lineId: key, sender: id, content, clip: clip || null } })
      await update({})
      await ping('وصلتك رسالة بشرية جديدة في المكتب.')
    } else if (action === 'book' && !host && l.scope !== 'lecturer') {
      const appointment = new Date(b.time)
      if (row.booking==='requested' && row.appointment && row.appointment>now) {
        if(+appointment===+row.appointment)return
        refuse('لديك طلب موعد بانتظار التأكيد. ألغِه قبل طلب موعد آخر.')
      }
      if (
        !Number.isFinite(+appointment) ||
        +appointment < +now + 60000 ||
        +appointment > +now + 90 * 86400000 ||
        (row.booking === 'confirmed' && bookingStatus(row, now) !== 'expired')
      )
        refuse('اختر موعدًا مستقبليًا خلال ٩٠ يومًا وألغِ الموعد السابق أولًا.')
      await update({ appointment, booking: 'requested' })
      await recordMeeting('طلب موعد إشراف بانتظار التأكيد',appointment)
      await ping('طلب موعد جديد بانتظار قرارك.')
    } else if (
      action === 'approve' &&
      host &&
      row.booking === 'requested' &&
      row.appointment &&
      row.appointment > now
    ) {
      const conflict = await tx.campusOfficeLine.count({
        where: {
          host: id,
          booking: 'confirmed',
          appointment: {
            gt: new Date(+row.appointment - officeSlotMs),
            lt: new Date(+row.appointment + officeSlotMs),
          },
        },
      })
      if (conflict) refuse('الموعد يتداخل مع لقاء مؤكد.')
      const recId = validOfficeRequestKey(b.requestKey)
        ? decisionRecordId(key, id, 'approve', row.appointment.toISOString(), b.requestKey)
        : undefined
      await update({ booking: 'confirmed' })
      await recordMeeting('تأكيد موعد الإشراف',row.appointment,recId)
      await ping(
        'تأكد موعدك. اطرق الباب خلال الـ١٥ دقيقة المخصصة لك لتأخذ أولوية الدور، ثم انتظر موافقة صاحب المكتب.',
      )
    } else if (action === 'cancelBooking' && row.booking && bookingStatus(row, now) !== 'expired') {
      const recId =
        row.appointment && validOfficeRequestKey(b.requestKey)
          ? decisionRecordId(key, id, 'cancelBooking', row.appointment.toISOString(), b.requestKey)
          : undefined
      await update({ appointment: null, booking: null })
      if(row.appointment)await recordMeeting('إلغاء موعد الإشراف',row.appointment,recId)
      await ping('أُلغي موعد المكتب.')
    } else if (action === 'knock' && !host && state === 'idle') {
      if (['offline', 'quiet'].includes(mode) || others.some((w) => w.visitor === id))
        refuse('لا يمكن الانضمام الآن. اترك رسالة أو اطلب موعدًا.')
      await update({ ...reset, state: 'waiting', queued: now, expires: new Date(+now + 120000) })
      const applicant = await tx.user.findUnique({ where: { id, role, status: 'ACTIVE' }, select: { name: true } })
      if (!applicant) refuse()
      const program =
        l.scope === 'advisor'
          ? await tx.admissionApplication.findUnique({ where: { id: l.reference }, select: { program: true } })
          : null
      await ping('طلب دخول من ' + applicant.name + (program ? ' · ' + program.program : ''))
    } else if (action === 'admit' && host && state === 'waiting') {
      if (!mayAccept(mode, waiting[0]?.id, key)) refuse('تأكد من تفرّغك واختر أول المنتظرين.')
      await update({ ...reset, state: 'inside', expires: lease })
      await ping('حان دورك. افتح المكتب المباشر للقاء.')
    } else if (action === 'end' && state !== 'idle') {
      await update({ ...reset, state: 'idle', expires: null, queued: null })
      await ping('انتهت جلسة المكتب أو طلب الانتظار.')
      const next = waiting.find((w) => w.id !== key)
      if (next && (openStates.includes(state) || waiting[0]?.id === key))
        await notify(tx, next.visitor, 'أنت أول المنتظرين. انتظر قبول المكتب.')
    } else if (action === 'call' && !host && state === 'inside' && !row.token) {
      const token = randomUUID()
      await update({ ...reset, token })
      await ping('طلب اتصال صوتي مباشر. افتح المكتب للرد.')
      return token
    } else if (action === 'answer' && host && state === 'inside' && row.token && b.token === row.token) {
      await update({ state: 'call', expires: lease })
    } else if (action === 'hang' && openStates.includes(state) && row.token && b.token === row.token) {
      await update({ ...reset, state: 'inside' })
    } else if (action === 'signal' && state === 'call' && row.token && b.token === row.token) {
      if (
        typeof b.sdp !== 'string' ||
        b.sdp.length > 24000 ||
        !b.sdp.startsWith('v=0') ||
        !/^m=audio /m.test(b.sdp) ||
        /^m=(?!audio )/m.test(b.sdp)
      )
        refuse()
      // A response can be lost after commit. Only acknowledge an identical replay
      // from the original sender for this active token, never replace its SDP.
      const saved = host ? row.answer : row.offer
      if (saved === b.sdp) return
      if (saved || (host && !row.offer)) refuse()
      await update(host ? { answer: b.sdp } : { offer: b.sdp })
    } else refuse('الطلب لم يعد متاحًا. حدّث المكتب.')
  })
}

async function counts(viewer: string) {
  const [online, activity, privateVisits] = await Promise.all([
    db.campusOfficeStatus.findMany({
      where: { seen: { gte: cutoff() }, mode: { not: 'hidden' } },
      select: { userId: true, place: true },
    }),
    db.campusPresence.findMany({
      where: { updatedAt: { gte: cutoff() } },
      select: { actor: true, place: true, role: true, room: true },
    }),
    db.campusOfficeLine.findMany({
      where: {
        expires: { gt: new Date() },
        state: { in: openStates },
        OR: [{ visitor: viewer }, { host: viewer }],
      },
      select: { visitor: true, host: true },
    }),
  ])
  const result: Partial<Record<Place, number>> = {}
  function add(p: string) {
    const place = Object.hasOwn(places, p) ? (p as Place) : 'lobby'
    result[place] = (result[place] || 0) + 1
  }
  const current = new Map(activity.map((a) => [a.actor, a.place]))
  const meetings = privateMapParticipants(viewer, privateVisits)
  for (const a of online) {
    const id = a.userId
    add(
      meetings.has(id)
        ? 'meetings'
        : current.get(digest('space:' + id)) ||
            current.get(digest('study:' + id)) ||
            current.get(digest('visit:' + id)) ||
            (a.place === 'grading' ? 'supervisor' : a.place),
    )
  }
  for (const a of activity) if (a.role === 'GUEST' && a.room === 'visit') add(a.place)
  return result
}

async function history(l: Link, id: string) {
  const key = identity(l)
  if (l.reference && l.scope !== 'lecturer') {
    const rows = await db.supervisorChannelMessage.findMany({
      where: {
        admissionId: l.reference,
        studentId: l.visitor,
        scope: l.scope === 'advisor' ? 'SUPERVISION' : 'ADMIN',
        ...(l.scope === 'advisor' ? { supervisorId: l.host } : {}),
        senderId: { in: [l.visitor, l.host] },
        audience: { not: 'AI' },
      },
      orderBy: { createdAt: 'desc' },
      take: 15,
      select: { id: true, senderId: true, content: true, audioData: true, createdAt: true },
    })
    return rows.reverse().map((p) => ({
      id: p.id,
      mine: p.senderId === id,
      content: p.content,
      clip: p.audioData && validClip(p.audioData) ? p.audioData : null,
      time: p.createdAt,
    }))
  }
  const rows = await db.campusOfficePost.findMany({
    where: { lineId: key },
    orderBy: { createdAt: 'desc' },
    take: 15,
  })
  return rows
    .reverse()
    .map((p) => ({ id: p.id, mine: p.sender === id, content: p.content, clip: p.clip, time: p.createdAt }))
}
export async function POST(req: NextRequest) {
  try {
    if (
      req.headers.get('sec-fetch-site') !== 'same-origin' ||
      !req.headers.get('content-type')?.startsWith('application/json')
    )
      return send({}, 403)
    const user = await getCurrentUser()
    if (!user || user.status !== 'ACTIVE') return send({}, 401)
    const { id, role } = user
    const staff = role === 'SUPERVISOR' || role === 'ADMIN'
    const student = isVerifiedStudent(user)
    if (!staff && !student && role !== 'VISITOR') return send({}, 403)
    const limited = await campusRateLimitResponse(req, 'office', headers, id)
    if (limited) return limited
    const raw = await req.text()
    if (raw.length > 68000) return send({}, 413)
    const b = JSON.parse(raw)
    if (!b || !validTab(b.tab) || typeof b.action !== 'string' || (b.me && b.me !== id)) return send({}, 403)
    const now = new Date(),
      tab = b.tab
    if (Math.random() < 0.02)
      await db.campusOfficeLine.updateMany({
        where: { expires: { lte: now }, state: { not: 'idle' } },
        data: { state: 'idle', offer: null, answer: null, token: null, expires: null, queued: null },
      })
    if (b.action === 'leave') {
      await db.campusOfficeStatus.updateMany({ where: { userId: id, tab }, data: { seen: new Date(0) } })
      return send({})
    }
    if (b.action === 'meeting') {
      const attended = await db.adminMeetingAttendance.findFirst({
        where: {
          userId: id,
          status: { in: ['JOINED', 'PRESENT'] },
          meeting: { status: 'SCHEDULED', startsAt: { lte: new Date(+now + 900000) }, endsAt: { gt: now } },
        },
        select: { id: true },
      })
      if (!attended) return send({}, 403)
      const stamp = { tab, seen: now, place: 'meetings' }
      await db.campusOfficeStatus.upsert({
        where: { userId: id },
        create: { userId: id, ...stamp },
        update: stamp,
      })
      return send({ ok: true })
    }
    if (role === 'VISITOR' && b.action === 'badge') {
      const stamp = { tab, seen: now, place: 'lobby' }
      await db.campusOfficeStatus.upsert({
        where: { userId: id },
        create: { userId: id, ...stamp },
        update: stamp,
      })
      return send({ me: id, pending: 0 })
    }
    if (!staff && !student) return send({}, 403)
    const mode =
      b.action === 'mode' &&
      staff &&
      ['available', 'grading', 'busy', 'teaching', 'hidden', 'quiet'].includes(b.mode)
        ? String(b.mode)
        : undefined
    const pulse = {
      seen: now,
      tab,
      place: role === 'SUPERVISOR' && b.view === 'grading' ? 'grading' : officePlace(role, String(b.view)),
      mode,
    }
    const status = await db.campusOfficeStatus.upsert({
      where: { userId: id },
      create: { userId: id, ...pulse },
      update: pulse,
    })
    if (b.action === 'mode' && !mode) refuse()
    if (b.action === 'badge') {
      const pending = await db.campusOfficeLine.count({
        where: {
          OR: [
            { host: id, state: 'waiting', expires: { gt: now } },
            { visitor: id, state: { in: openStates }, expires: { gt: now } },
            { host: id, booking: 'requested', appointment: { gt: now } },
          ],
        },
      })
      return send({ me: id, pending })
    }
    const links =
      role === 'ADMIN'
        ? new Map<string, Link & { name: string; title: string; program?: string | null }>()
        : await targets(id, student)
    const mine = await db.campusOfficeLine.findMany({
      where: { OR: [{ host: id }, { visitor: id }] },
      select: rowFields,
      orderBy: { changed: 'desc' },
    })
    const incoming = mine.filter((r) => r.host === id)
    if (staff && incoming.length) {
      const people = await db.user.findMany({
        where: { id: { in: incoming.map((r) => r.visitor) }, status: 'ACTIVE' },
        select: person,
      })
      const apps = await db.admissionApplication.findMany({
        where: {
          id: { in: incoming.filter((r) => r.scope !== 'lecturer' && r.reference).map((r) => r.reference) },
        },
        select: { id: true, userId: true, supervisorId: true, status: true, supervisionMode: true, program: true },
      })
      const sessions = await db.lectureSession.findMany({
        where: {
          id: { in: incoming.filter((r) => r.scope === 'lecturer').map((r) => r.reference) },
          ...campusLectureWindow(now),
        },
        select: { id: true, lecturerId: true, title: true, series: { select: { supervisorId: true } } },
      })
      for (const r of incoming) {
        const p = people.find((p) => p.id === r.visitor)
        if (!p || !(p.role === 'SUPERVISOR' || (p.role === 'STUDENT' && p.emailVerifiedAt))) continue
        const a = apps.find((a) => a.id === r.reference && a.userId === p.id)
        const s = sessions.find((s) => s.id === r.reference && (s.lecturerId ?? s.series.supervisorId) === id)
        if (
          r.scope === 'admin'
            ? role !== 'ADMIN' || (r.reference && !a)
            : r.scope === 'advisor'
              ? role !== 'SUPERVISOR' ||
                !a ||
                a.supervisorId !== id ||
                !assigned.includes(a.status) ||
                !['HUMAN', 'HYBRID'].includes(a.supervisionMode)
              : !s
        )
          continue
        links.set(r.id, { ...r, name: p.name, title: s?.title || a?.program || 'طلب للإدارة' })
      }
    }
    const key = String(b.id || '')
    const selected = links.get(key)
    if (key && (!selected || (selected.host === id && !(await authorize(selected))))) refuse()
    if (!['poll', 'mode'].includes(b.action)) {
      if (!selected) refuse()
      const token = await apply(id, role, selected, b)
      return send({ ok: true, token })
    }
    const hosts = [...new Set([...links.values()].map((l) => l.host))]
    const [presence, seats, queue, map] = await Promise.all([
      db.campusOfficeStatus.findMany({ where: { userId: { in: hosts }, seen: { gte: cutoff() } } }),
      db.campusPresence.findMany({
        where: {
          actor: { in: hosts.map((h) => digest('space:' + h)) },
          place: 'lecture-hall',
          updatedAt: { gte: cutoff() },
        },
        select: { actor: true },
      }),
      db.campusOfficeLine.findMany({
        where: { host: { in: hosts }, expires: { gt: now } },
        orderBy: [{ queued: 'asc' }, { id: 'asc' }],
        select: { host: true, id: true, state: true, appointment: true, booking: true },
      }),
      b.map ? counts(id) : Promise.resolve({}),
    ])
    const cards = Array.from(links, ([k, l]) => {
      const info = presence.find((p) => p.userId === l.host)
      const q = queue.filter((r) => r.host === l.host)
      const mode = visibleMode(
        info?.mode === 'available' && info.place === 'grading' ? 'grading' : info?.mode,
        !!info,
        info?.place === 'meetings' || q.some((r) => openStates.includes(r.state)),
        seats.some((r) => r.actor === digest('space:' + l.host)),
      )
      const r = mine.find((r) => r.id === k)
      return {
        id: k,
        scope: l.scope,
        program: l.program,
        name: l.name,
        title: l.title,
        incoming: l.host === id,
        mode:
          mode === 'meeting' &&
          l.host !== id &&
          !q.some((entry) => entry.id === k && openStates.includes(entry.state))
            ? 'busy'
            : mode,
        state: q.find((r) => r.id === k)?.state || 'idle',
        position: officeQueue(q, now).findIndex((r) => r.id === k) + 1,
        appointment: r?.appointment,
        booking: bookingStatus(r, now),
        changed: r?.changed || null,
      }
    })
    let detail
    if (selected) {
      const host = id === selected.host
      const row = await db.campusOfficeLine.findUnique({ where: { id: key } })
      const state = row ? active(row, now) : 'idle'
      const call = state === 'call'
      const live = openStates.includes(state)
      if (row && (live || (state === 'waiting' && !host))) {
        const peer = await db.campusOfficeStatus.findFirst({
          where: { userId: host ? selected.visitor : selected.host, seen: { gte: cutoff() } },
        })
        if (!live || peer)
          await db.campusOfficeLine.updateMany({
            where: { id: key, state, expires: { gt: now }, token: row.token },
            data: { expires: new Date(+now + (live ? 60000 : 120000)) },
          })
      }
      if (call) {
        const visitor = await db.user.findUnique({ where: { id: selected.visitor }, select: { role: true } })
        if (visitor?.role === 'STUDENT' && !(await entitlement(selected.visitor, 'voice')).enabled) {
          await db.campusOfficeLine.updateMany({
            where: { id: key, token: row?.token, state: 'call' },
            data: { state: 'inside', token: null, offer: null, answer: null },
          })
          refuse('انتهت صلاحية الاتصال الصوتي.')
        }
      }
      const sdp = host ? row?.offer : row?.answer
      let verifiedDecision: { key: string; action: OfficeDecisionAction; time: string; recordId: string } | null = null
      if (
        selected.scope === 'advisor' &&
        validOfficeRequestKey(b.verifyKey) &&
        (b.verifyAction === 'approve' || b.verifyAction === 'cancelBooking') &&
        typeof b.verifyTime === 'string' &&
        b.verifyTime.length <= 64
      ) {
        const expectedId = decisionRecordId(key, id, b.verifyAction, b.verifyTime, b.verifyKey)
        const found = await db.supervisorChannelMessage.findFirst({
          where: {
            id: expectedId,
            admissionId: selected.reference,
            studentId: selected.visitor,
            supervisorId: selected.host,
            senderId: id,
            scope: 'SUPERVISION',
          },
          select: { id: true },
        })
        if (found) {
          verifiedDecision = {
            key: b.verifyKey,
            action: b.verifyAction,
            time: b.verifyTime,
            recordId: found.id,
          }
        }
      }
      detail = {
        id: key,
        token: live ? row?.token : null,
        description: call && sdp ? { type: host ? 'offer' : 'answer', sdp } : undefined,
        ice: call ? await campusIce(digest(id)) : undefined,
        posts: await history(selected, id),
        verifiedDecision,
      }
    }
    return send({ me: id, staff, mode: status.mode, cards, counts: map, detail })
  } catch (e) {
    if (e instanceof Conflict) return send({ error: e.message }, 409)
    return send({ error: 'تعذّر تحديث المكتب. حاول مجددًا.' }, 503)
  }
}

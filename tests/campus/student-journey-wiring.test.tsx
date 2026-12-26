import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { Hall } from '../../src/components/campus/CampusHall'
import { CampusExam } from '../../src/components/campus/CampusExam'
import { zoomConnectionNotice } from '../../src/components/campus/CampusJoin'
import type { CampusContext } from '../../src/lib/campus-context'
import type { Snapshot } from '../../src/lib/campus-office'

const read = (path: string) => readFileSync(path, 'utf8')
const noop = () => {}

describe('Journey 1 — Human Lectures inside Campus', () => {
  test('zoomConnectionNotice separates join failure, reconnect, and disconnect from attendance', () => {
    expect(zoomConnectionNotice(true, 'connected')).toContain('اعتماد الحضور بيد المحاضر')
    const failed = zoomConnectionNotice(false, 'failed')
    expect(failed).toContain('فشل الدخول لا يسجّل حضورًا رسميًا')
    const reconnecting = zoomConnectionNotice(false, 'reconnecting')
    expect(reconnecting).toContain('إعادة الاتصال لا تسجّل حضورًا')
    expect(reconnecting).toContain('اعتماد الحضور بيد المحاضر')
    const disconnected = zoomConnectionNotice(false, 'disconnected')
    expect(disconnected).toContain('انتهى اتصال Zoom')
    expect(disconnected).toContain('اعتماد الحضور بيد المحاضر')
  })

  test('lecture-room-client notifies campus frame on join failure and Zoom reconnect status', () => {
    const client = read('public/lecture-room-client.js')
    expect(client).toContain("campusStatus(false, 'failed')")
    expect(client).toContain("if (event?.status === 2) { sdkVisible(attempt); campusStatus(true, 'connected') }")
    expect(client).toContain("if (event?.status === 3) campusStatus(false, 'disconnected')")
    expect(client).toContain("if (event?.status === 4) campusStatus(false, 'reconnecting')")
  })

  test('Hall wires CampusSchedule join & office handlers and opens unique advisor office line', () => {
    const prog = {
      id: 'prog-human',
      title: 'برنامج بشري',
      supervisor: 'د. أحمد',
      state: 'active' as const,
      lectures: true,
      humanSupervisor: true,
      studyMode: 'HUMAN_LECTURER' as const,
      officeAppointment: {
        kind: 'موعد إشراف' as const,
        startsAt: '2027-01-10T10:00:00Z',
        detail: 'موعد مؤكد مع د. أحمد',
        href: '/dashboard/program/prog-human?tab=supervision&campusMeeting=1',
        label: 'فتح الإشراف',
      },
    }
    const office: Snapshot = {
      me: 'stu-1',
      staff: false,
      mode: 'available',
      counts: {},
      cards: [{
        id: 'a'.repeat(64),
        scope: 'advisor',
        program: 'prog-human',
        name: 'د. أحمد',
        title: 'المشرف · برنامج بشري',
        incoming: false,
        mode: 'available',
        state: 'idle',
        position: 0,
        booking: 'confirmed',
        appointment: '2027-01-10T10:00:00Z',
        changed: '',
      }],
    }
    const account: CampusContext = {
      role: 'STUDENT',
      name: 'طالب بشري',
      programs: [prog],
      cards: [],
    }
    const html = renderToStaticMarkup(
      <Hall id="meetings" data={account} office={office} choose={noop} interest={noop} openService={noop} close={noop} library={noop} />
    )
    expect(html).toContain('فتح مكتب الاجتماعات')
    expect(html).toContain('طلب لقاء مع المشرف بالمراسلة')

    const hallSrc = read('src/components/campus/CampusHall.tsx')
    expect(hallSrc).toContain('<CampusSchedule rows={studentSchedule(data,selected)} join={joinFromSchedule} office={openAdvisorOffice}/>')
    expect(hallSrc).toContain('selectedSession={activeSession} onSessionChange={setActiveSession}')
  })

  test('Attendance component prevents duplicate PATCH and reconciles official roster on lost response', () => {
    const joinSrc = read('src/components/campus/CampusJoin.tsx')
    expect(joinSrc).toContain('const inFlight=useRef(false);')
    expect(joinSrc).toContain('تبيّن بعد التحقق من السجل الرسمي أن الحالة محفوظة بالفعل؛ لم يُكرَّر الإرسال.')
    expect(joinSrc).toContain('تعذّر حفظ التحديث في السجل الرسمي. راجع الحالة الظاهرة قبل إعادة المحاولة.')
  })

  test('CampusPreview LectureDoor supports multi-program students safely via campusDoor', () => {
    const preview = read('src/components/campus/CampusPreview.tsx')
    expect(preview).toContain('data.programs.some(p=>campusDoor(hall,data,p).access==="enter")')
    expect(preview).toContain('enter={(id,matchedProgramId)=>{')
  })
})

describe('Journey 2 — Self-Study Student inside Campus', () => {
  test('StudyBook reconciles lost POST /api/progress responses and emits onProgressSaved', () => {
    const book = read('src/components/campus/StudyBook.tsx')
    expect(book).toContain('onProgressSaved?:()=>void')
    expect(book).toContain('تبيّن بعد التحقق من السجل الرسمي أن إكمال الوحدة محفوظ بالفعل.')
    expect(book).toContain('onProgressSaved?.();')
  })

  test('StudyTasks exposes program books inside Study Hall and propagates onActivitySaved to CampusPreview', () => {
    const tasks = read('src/components/campus/StudyTasks.tsx')
    expect(tasks).toContain('onActivitySaved?:()=>void')
    expect(tasks).toContain('?section=books')
    expect(tasks).toContain('كتب البرنامج')
    expect(tasks).toContain('onProgressSaved={()=>{onActivitySaved?.()}}')
    const room = read('src/components/campus/CampusStudyHall.tsx')
    expect(room).toContain('onActivitySaved={onActivitySaved}')
    const preview = read('src/components/campus/CampusPreview.tsx')
    expect(preview).toContain('onActivitySaved={()=>{refreshToday();retryAfterService();}}')
  })

  test('CampusExam renders official extension banner for active and EXPIRED enrollments, never GRADUATED', () => {
    const activeHtml = renderToStaticMarkup(
      <CampusExam refresh={noop} data={{
        program: { id: 'p-self', titleAr: 'برنامج ذاتي' },
        enrollmentId: 'enr-active',
        decisionActive: true,
        semesterExams: [],
        units: [],
      }} />
    )
    expect(activeHtml).toContain('جاري التحقق من حالة الدراسة والالتماسات')

    const expiredHtml = renderToStaticMarkup(
      <CampusExam refresh={noop} data={{
        program: { id: 'p-self', titleAr: 'برنامج ذاتي' },
        enrollmentId: 'enr-expired',
        decisionActive: false,
        archiveMode: 'EXPIRED',
        semesterExams: [{ id: 'f1', title: 'امتحان', semester: 1, readiness: { readyMarked: true }, activityWindow: { open: true }, tuitionGate: { allowed: true } }],
        units: [],
      }} />
    )
    expect(expiredHtml).toContain('البرنامج مؤرشف')
    expect(expiredHtml).toContain('جاري التحقق من حالة الدراسة والالتماسات')
    expect(expiredHtml).not.toContain('section=exams')
    expect(expiredHtml).not.toContain('/exam/f1')

    const gradHtml = renderToStaticMarkup(
      <CampusExam refresh={noop} data={{
        program: { id: 'p-self', titleAr: 'برنامج ذاتي' },
        enrollmentId: 'enr-grad',
        decisionActive: false,
        archiveMode: 'GRADUATED',
        semesterExams: [],
        units: [],
      }} />
    )
    expect(gradHtml).not.toContain('جاري التحقق من حالة الدراسة والالتماسات')
  })

  test('ExamView guards final exam start against duplicate submissions while preserving review gate', () => {
    const exam = read('src/components/aact/ExamView.tsx')
    expect(exam).toContain('const finalStartLock = useRef(false)')
    expect(exam).toContain('if (!data || examStarted || finalStartLock.current) return')
    expect(exam).toContain('disabled={finalStartBusy}')
  })
})

describe('Journey 3 — Requests, Appeals, Extensions & Supervisor Messaging inside Campus', () => {
  test('meetingRequestAttempt and meetingRequestMessageId bind retry keys to student, admission, supervisor, and action', async () => {
    const { meetingRequestAttempt, MEETING_REQUEST_ACTION } = await import('@/lib/campus-meeting')
    const { meetingRequestMessageId, normalizeMeetingRequestKey } = await import('@/lib/meeting-request-id')

    let seq = 0
    const nextKey = () => `retry-key-0000000${++seq}`
    const first = meetingRequestAttempt(null, { admissionId: 'adm-1', supervisorId: 'sup-1', content: 'طلب لقاء' }, nextKey)
    const retrySame = meetingRequestAttempt(first, { admissionId: 'adm-1', supervisorId: 'sup-1', content: '  طلب لقاء  ' }, nextKey)
    expect(retrySame.key).toBe(first.key)

    const reassigned = meetingRequestAttempt(first, { admissionId: 'adm-1', supervisorId: 'sup-2', content: 'طلب لقاء' }, nextKey)
    expect(reassigned.key).not.toBe(first.key)

    const intentionalRepeatAfterClear = meetingRequestAttempt(null, { admissionId: 'adm-1', supervisorId: 'sup-1', content: 'طلب لقاء' }, nextKey)
    expect(intentionalRepeatAfterClear.key).not.toBe(first.key)

    const baseId = meetingRequestMessageId({ action: MEETING_REQUEST_ACTION, studentId: 'stu-1', admissionId: 'adm-1', supervisorId: 'sup-1', requestKey: first.key })
    expect(baseId).toMatch(/^mtg_[a-f0-9]{40}$/)
    expect(meetingRequestMessageId({ studentId: 'stu-1', admissionId: 'adm-1', supervisorId: 'sup-1', requestKey: first.key })).toBe(baseId)
    expect(meetingRequestMessageId({ studentId: 'stu-2', admissionId: 'adm-1', supervisorId: 'sup-1', requestKey: first.key })).not.toBe(baseId)
    expect(meetingRequestMessageId({ studentId: 'stu-1', admissionId: 'adm-2', supervisorId: 'sup-1', requestKey: first.key })).not.toBe(baseId)
    expect(meetingRequestMessageId({ studentId: 'stu-1', admissionId: 'adm-1', supervisorId: 'sup-2', requestKey: first.key })).not.toBe(baseId)
    expect(meetingRequestMessageId({ studentId: 'stu-1', admissionId: 'adm-1', supervisorId: 'sup-1', requestKey: intentionalRepeatAfterClear.key })).not.toBe(baseId)

    expect(normalizeMeetingRequestKey('short')).toBeNull()
    expect(normalizeMeetingRequestKey('bad key with spaces')).toBeNull()
    expect(normalizeMeetingRequestKey('  ' + first.key + '  ')).toBe(first.key)
  })

  test('retained voice retry keeps the original key across unrelated text and rejects changed destination or MIME', async () => {
    const { channelMessageAttempt, retryChannelMessageAttempt, SUPERVISION_MESSAGE_ACTION, MEETING_REQUEST_ACTION } = await import('@/lib/campus-meeting')
    const voice = { action: SUPERVISION_MESSAGE_ACTION, admissionId: 'adm-1', scope: 'SUPERVISION' as const,
      supervisorId: 'sup-1', audience: 'HUMAN', mode: 'VOICE', content: 'ملاحظة صوتية', audioData: 'VOICE_BYTES', audioMime: 'audio/webm' }
    let seq=0
    const newKey=()=>`retry-key-${++seq}`
    const retained=channelMessageAttempt(null,voice,newKey)
    // Other text is intentionally independent, and can be sent while the
    // recording's first HTTP response and verification are both missing.
    let textAttempt=channelMessageAttempt(null,{...voice,mode:'TEXT',content:'رسالة ثانية',audioData:null,audioMime:null},newKey)
    expect(textAttempt.key).not.toBe(retained.key)
    const otherKey=textAttempt.key
    textAttempt=channelMessageAttempt(textAttempt,{...voice,mode:'TEXT',content:'رسالة ثانية',audioData:null,audioMime:null},newKey)
    expect(textAttempt.key).toBe(otherKey)
    expect(retryChannelMessageAttempt(retained,{...voice})).toBe(retained)
    for(const changed of [
      {...voice,admissionId:'adm-2'}, {...voice,supervisorId:'sup-2'},
      {...voice,audience:'AI'}, {...voice,audioMime:'audio/ogg'},
      {...voice,audioData:'DIFFERENT'}, {...voice,action:MEETING_REQUEST_ACTION},
    ]) expect(retryChannelMessageAttempt(retained,changed)).toBeNull()
    expect(channelMessageAttempt(null,voice,newKey).key).not.toBe(retained.key)
    expect(seq).toBe(3)
  })

  test('supervisor meeting request API enforces atomic PK retry key, allows intentional duplicate with new key, and re-verifies assignment', () => {
    const result = Bun.spawnSync([process.execPath, '-e', `
      import { mock } from 'bun:test'
      import assert from 'node:assert/strict'
      import { NextRequest } from 'next/server'
      const saved = new Map()
      let alerts = 0
      let activeSupervisorId = 'sup-1'
      let forceConcurrentP2002Once = false
      let dropAssignmentAfterConflict = false
      const supervisorChannelMessage = {
        findUnique: async ({ where }) => {
          if (forceConcurrentP2002Once) return null
          return saved.get(where.id) ?? null
        },
        create: async ({ data }) => {
          const id = data.id || ('msg-' + (saved.size + 1))
          if (saved.has(id)) {
            forceConcurrentP2002Once = false
            const err = new Error('Unique constraint failed on the fields: (id)')
            err.code = 'P2002'
            throw err
          }
          const row = { id, createdAt: new Date(), ...data }
          saved.set(id, row)
          return row
        },
      }
      mock.module('@/lib/auth', () => ({ requireUser: async () => ({ id: 'stu-1', role: 'STUDENT' }) }))
      mock.module('@/lib/notify', () => ({ notify: async () => { alerts++ }, notifyAdmins: async () => { alerts++ } }))
      mock.module('@/lib/supervisor-thread-ai', () => ({ generateSupervisorThreadReply: async () => null }))
      mock.module('@/lib/db', () => ({ db: {
        admissionApplication: { findUnique: async () => ({
          id: 'adm-1', userId: 'stu-1', fullName: 'طالب', supervisorId: activeSupervisorId,
          status: 'SUPERVISOR_ASSIGNED', supervisionMode: 'HUMAN',
          supervisor: { id: activeSupervisorId, name: 'د. أحمد', role: 'SUPERVISOR', status: 'ACTIVE' },
        }) },
        supervisorChannelMessage,
        $transaction: async (fn) => fn({
          supervisorChannelMessage,
          $queryRaw: async (_parts, _adm, _stu, supId) => {
            if (dropAssignmentAfterConflict) return []
            return supId === activeSupervisorId ? [{ id: 'adm-1' }] : []
          },
        }),
      } }))
      const { POST } = await import('./src/app/api/supervisor/messages/route')
      const send = (body) => POST(new NextRequest('https://academy.test/api/supervisor/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }))

      // Invalid key rejected with 400
      const badKey = await send({ admissionId: 'adm-1', meetingSupervisorId: 'sup-1', requestKey: 'bad', audience: 'HUMAN', mode: 'TEXT', content: 'مرحبا' })
      assert.equal(badKey.status, 400)

      // First send succeeds and notifies once
      const content = 'طلب لقاء إشرافي · أرغب بمراجعة خطة الفصل'
      const first = await send({ admissionId: 'adm-1', meetingSupervisorId: 'sup-1', requestKey: 'req-key-0001', audience: 'HUMAN', mode: 'TEXT', content })
      const firstBody = await first.json()
      assert.equal(first.status, 200)
      assert.equal(firstBody.ok, true)
      assert.equal(firstBody.duplicate, undefined)
      assert.equal(saved.size, 1)
      assert.equal(alerts, 1)

      // Lost-response replay with SAME key returns duplicate:true, same ID, 0 extra writes/alerts
      const replay = await send({ admissionId: 'adm-1', meetingSupervisorId: 'sup-1', requestKey: 'req-key-0001', audience: 'HUMAN', mode: 'TEXT', content })
      const replayBody = await replay.json()
      assert.equal(replay.status, 200)
      assert.equal(replayBody.duplicate, true)
      assert.equal(replayBody.message.id, firstBody.message.id)
      assert.equal(saved.size, 1)
      assert.equal(alerts, 1)

      // Concurrent PK race (P2002 on create) recovers committed row without duplicating or re-notifying
      forceConcurrentP2002Once = true
      const raced = await send({ admissionId: 'adm-1', meetingSupervisorId: 'sup-1', requestKey: 'req-key-0001', audience: 'HUMAN', mode: 'TEXT', content })
      const racedBody = await raced.json()
      assert.equal(raced.status, 200)
      assert.equal(racedBody.duplicate, true)
      assert.equal(racedBody.message.id, firstBody.message.id)
      assert.equal(saved.size, 1)
      assert.equal(alerts, 1)

      // Reusing SAME key with DIFFERENT content rejected with 409
      const mismatch = await send({ admissionId: 'adm-1', meetingSupervisorId: 'sup-1', requestKey: 'req-key-0001', audience: 'HUMAN', mode: 'TEXT', content: 'طلب لقاء مختلف' })
      assert.equal(mismatch.status, 409)
      assert.equal(saved.size, 1)
      assert.equal(alerts, 1)

      // Intentional identical content with a NEW key is NEVER blocked
      const intentional = await send({ admissionId: 'adm-1', meetingSupervisorId: 'sup-1', requestKey: 'req-key-0002', audience: 'HUMAN', mode: 'TEXT', content })
      const intentionalBody = await intentional.json()
      assert.equal(intentional.status, 200)
      assert.equal(intentionalBody.duplicate, undefined)
      assert.notEqual(intentionalBody.message.id, firstBody.message.id)
      assert.equal(saved.size, 2)
      assert.equal(alerts, 2)

      // Supervisor reassignment during P2002 recovery fails with 409 (re-verified inside recovery tx)
      forceConcurrentP2002Once = true
      dropAssignmentAfterConflict = true
      const reassignedRace = await send({ admissionId: 'adm-1', meetingSupervisorId: 'sup-1', requestKey: 'req-key-0001', audience: 'HUMAN', mode: 'TEXT', content })
      assert.equal(reassignedRace.status, 409)
      dropAssignmentAfterConflict = false
      assert.equal(saved.size, 2)
      assert.equal(alerts, 2)

      // Supervisor changed to sup-2: old supervisorId rejected with 409; new supervisorId gets distinct bound PK
      activeSupervisorId = 'sup-2'
      const staleSup = await send({ admissionId: 'adm-1', meetingSupervisorId: 'sup-1', requestKey: 'req-key-0001', audience: 'HUMAN', mode: 'TEXT', content })
      assert.equal(staleSup.status, 409)
      const newSup = await send({ admissionId: 'adm-1', meetingSupervisorId: 'sup-2', requestKey: 'req-key-0001', audience: 'HUMAN', mode: 'TEXT', content })
      const newSupBody = await newSup.json()
      assert.equal(newSup.status, 200)
      assert.notEqual(newSupBody.message.id, firstBody.message.id)
      assert.equal(saved.size, 3)
      assert.equal(alerts, 3)
    `], { cwd: process.cwd(), stderr: 'pipe' })
    if (result.exitCode !== 0) throw new Error(result.stderr.toString())
    expect(result.exitCode).toBe(0)
  })

  test('two windows with identical text, pre-save failure, post-save lost response, voice notes, and supervisor change recover strictly by requestKey-derived ID', () => {
    const result = Bun.spawnSync([process.execPath, '-e', `
      import { mock } from 'bun:test'
      import assert from 'node:assert/strict'
      import { NextRequest } from 'next/server'
      const saved = new Map()
      let alerts = 0
      let activeSupervisorId = 'sup-1'
      const supervisorChannelMessage = {
        findUnique: async ({ where }) => saved.get(where.id) ?? null,
        findMany: async ({ where }) => [...saved.values()].filter(m => m.admissionId === where.admissionId && m.scope === where.scope),
        create: async ({ data }) => {
          const id = data.id || ('msg-' + (saved.size + 1))
          if (saved.has(id)) {
            const err = new Error('Unique constraint failed on the fields: (id)')
            err.code = 'P2002'
            throw err
          }
          const row = { id, createdAt: new Date(), ...data }
          saved.set(id, row)
          return row
        },
      }
      mock.module('@/lib/auth', () => ({ requireUser: async () => ({ id: 'stu-1', role: 'STUDENT' }) }))
      mock.module('@/lib/notify', () => ({ notify: async () => { alerts++ }, notifyAdmins: async () => { alerts++ } }))
      mock.module('@/lib/supervisor-thread-ai', () => ({ generateSupervisorThreadReply: async () => null }))
      mock.module('@/lib/db', () => ({ db: {
        admissionApplication: { findUnique: async () => ({
          id: 'adm-1', userId: 'stu-1', fullName: 'طالب', supervisorId: activeSupervisorId,
          status: 'SUPERVISOR_ASSIGNED', supervisionMode: 'HUMAN',
          supervisor: { id: activeSupervisorId, name: 'د. أحمد', role: 'SUPERVISOR', status: 'ACTIVE' },
        }) },
        supervisorChannelMessage,
        $transaction: async (fn) => fn({
          supervisorChannelMessage,
          $queryRaw: async (_parts, _adm, _stu, supId) => (supId === activeSupervisorId ? [{ id: 'adm-1' }] : []),
        }),
      } }))
      const { GET, POST } = await import('./src/app/api/supervisor/messages/route')
      const post = (body) => POST(new NextRequest('https://academy.test/api/supervisor/messages', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      }))
      const get = (qs) => GET(new NextRequest('https://academy.test/api/supervisor/messages?' + qs))

      // 1) Two windows with identical ADMIN text: Window B succeeds (key-win-b); Window A failed before save (key-win-a)
      const adminText = 'أرجو مراجعة ملفي اليوم'
      const winB = await post({ admissionId: 'adm-1', scope: 'ADMIN', content: adminText, requestKey: 'adm-key-win-b' })
      const winBBody = await winB.json()
      assert.equal(winB.status, 200)

      // Window A recovery MUST return matchedMessage: null even though identical text exists from Window B
      const winACheck = await (await get('admissionId=adm-1&scope=ADMIN&requestKey=adm-key-win-a')).json()
      assert.ok(winACheck.verifiedMessageId.startsWith('adm_'))
      assert.equal(winACheck.matchedMessage, null)
      assert.equal(winACheck.messages.length, 1)

      // Window B lost-response recovery matches exact verifiedMessageId
      const winBCheck = await (await get('admissionId=adm-1&scope=ADMIN&requestKey=adm-key-win-b')).json()
      assert.equal(winBCheck.matchedMessage?.id, winBCheck.verifiedMessageId)
      assert.equal(winBCheck.matchedMessage?.id, winBBody.message.id)

      // Intentional identical ADMIN text with new key creates a second independent message
      const winAIntentional = await post({ admissionId: 'adm-1', scope: 'ADMIN', content: adminText, requestKey: 'adm-key-win-a' })
      const winAIntentionalBody = await winAIntentional.json()
      assert.equal(winAIntentional.status, 200)
      assert.notEqual(winAIntentionalBody.message.id, winBBody.message.id)
      assert.equal(winAIntentionalBody.message.id, winACheck.verifiedMessageId)

      // 2) VOICE message in SUPERVISION: atomic replay, audio mismatch 409, distinct key allowed, exact ID recovery
      const voice1 = await post({
        admissionId: 'adm-1', scope: 'SUPERVISION', audience: 'HUMAN', mode: 'VOICE',
        content: 'ملاحظة صوتية من الطالب', audioData: 'AAAA_AUDIO_1', audioMime: 'audio/webm',
        requestKey: 'voice-key-0001',
      })
      const voice1Body = await voice1.json()
      assert.equal(voice1.status, 200)
      const alertsBeforeVoiceReplay = alerts

      const voiceReplay = await post({
        admissionId: 'adm-1', scope: 'SUPERVISION', audience: 'HUMAN', mode: 'VOICE',
        content: 'ملاحظة صوتية من الطالب', audioData: 'AAAA_AUDIO_1', audioMime: 'audio/webm',
        requestKey: 'voice-key-0001',
      })
      const voiceReplayBody = await voiceReplay.json()
      assert.equal(voiceReplay.status, 200)
      assert.equal(voiceReplayBody.duplicate, true)
      assert.equal(voiceReplayBody.message.id, voice1Body.message.id)
      assert.equal(alerts, alertsBeforeVoiceReplay)

      const voiceMismatch = await post({
        admissionId: 'adm-1', scope: 'SUPERVISION', audience: 'HUMAN', mode: 'VOICE',
        content: 'ملاحظة صوتية من الطالب', audioData: 'BBBB_DIFFERENT_AUDIO', audioMime: 'audio/webm',
        requestKey: 'voice-key-0001',
      })
      assert.equal(voiceMismatch.status, 409)

      const voiceUnsavedCheck = await (await get('admissionId=adm-1&scope=SUPERVISION&requestKey=voice-key-unsaved')).json()
      assert.equal(voiceUnsavedCheck.matchedMessage, null)
      const voiceSavedCheck = await (await get('admissionId=adm-1&scope=SUPERVISION&requestKey=voice-key-0001')).json()
      assert.equal(voiceSavedCheck.matchedMessage?.id, voice1Body.message.id)
      assert.equal(voiceSavedCheck.matchedMessage?.mode, 'VOICE')

      // 3) Meeting recovery after supervisor change: old supervisor's saved message never matches new supervisor lookup
      const mtg = await post({
        admissionId: 'adm-1', scope: 'SUPERVISION', audience: 'HUMAN', mode: 'TEXT',
        meetingSupervisorId: 'sup-1', content: 'طلب لقاء', requestKey: 'mtg-key-0001',
      })
      const mtgBody = await mtg.json()
      assert.equal(mtg.status, 200)
      activeSupervisorId = 'sup-2'
      // An administration message does not change recipients when a
      // supervisor is reassigned. The exact prior save remains replayable.
      const alertsBeforeAdminReplay = alerts
      const adminReplay = await post({ admissionId: 'adm-1', scope: 'ADMIN', content: adminText, requestKey: 'adm-key-win-b' })
      assert.equal(adminReplay.status, 200)
      const adminReplayBody = await adminReplay.json()
      assert.equal(adminReplayBody.duplicate, true)
      assert.equal(adminReplayBody.message.id, winBBody.message.id)
      assert.equal(alerts, alertsBeforeAdminReplay)
      assert.equal((await post({ admissionId: 'adm-1', scope: 'ADMIN', content: adminText + ' آخر', requestKey: 'adm-key-win-b' })).status, 409)
      const wrongSupRecovery = await (await get('admissionId=adm-1&scope=SUPERVISION&requestKey=mtg-key-0001&meetingSupervisorId=sup-2')).json()
      assert.equal(wrongSupRecovery.matchedMessage, null)
      const exactSupRecovery = await (await get('admissionId=adm-1&scope=SUPERVISION&requestKey=mtg-key-0001&meetingSupervisorId=sup-1')).json()
      assert.equal(exactSupRecovery.matchedMessage?.id, mtgBody.message.id)
    `], { cwd: process.cwd(), stderr: 'pipe' })
    if (result.exitCode !== 0) throw new Error(result.stderr.toString())
    expect(result.exitCode).toBe(0)
  })

  test('CampusHall, StudentSupervisionTab, and StudentAdminMessages recover strictly by requestKey official ID (never text/beforeIds/timestamp)', () => {
    const hall = read('src/components/campus/CampusHall.tsx')
    const appointmentBlock = hall.slice(hall.indexOf('function Appointment('), hall.indexOf('const destinations:'))
    expect(appointmentBlock).toContain('&requestKey=')
    expect(appointmentBlock).toContain('&meetingSupervisorId=')
    expect(appointmentBlock).toContain('page.matchedMessage.id===page.verifiedMessageId')
    expect(appointmentBlock).not.toContain('beforeIds')
    expect(appointmentBlock).not.toContain('startedAt')

    const supTab = read('src/components/aact/StudentSupervisionTab.tsx')
    expect(supTab).toContain('const sendingRef = useRef(false)')
    expect(supTab).toContain('check.matchedMessage.id === check.verifiedMessageId')
    expect(supTab).toContain('pendingVoice')
    expect(supTab).toContain('retryChannelMessageAttempt(payload.retryAttempt, attemptInput)')
    expect(supTab).toContain('retryAttempt: attempt')
    expect(supTab).toContain('if (!isVoice) attemptRef.current = attempt')
    expect(supTab).toContain('if (!isVoice) attemptRef.current = null')
    expect(supTab).toContain('onClick={() => setPendingVoice(null)}')
    expect(supTab).toContain('إعادة إرسال الصوت')
    expect(supTab).toContain('window.confirm(`بدء التقييم')
    expect(supTab).not.toContain('beforeIds')
    expect(supTab).not.toContain('startedAt')

    const adminMsg = read('src/components/aact/StudentAdminMessages.tsx')
    expect(adminMsg).toContain('const sendingRef = useRef(false)')
    expect(adminMsg).toContain('&requestKey=')
    expect(adminMsg).toContain('check.matchedMessage.id === check.verifiedMessageId')
    expect(adminMsg).not.toContain('beforeIds')
    expect(adminMsg).not.toContain('startedAt')

    const hub = read('src/components/campus/CampusHub.tsx')
    expect(hub).toContain('window.confirm("تأكيد إرسال الطلب إلى الإدارة؟")')
    expect(hub).toContain('تبيّن بعد التحقق من السجل الرسمي أن طلبك محفوظ برقم')

    const office = read('src/components/campus/Office.tsx')
    expect(office).toContain('pendingVerify')
    expect(office).toContain('وصلت رسالتك وحُفظت في السجل الرسمي بعد التحقق؛ لم يُكرَّر الإرسال.')

    const exam = read('src/components/campus/CampusExam.tsx')
    expect(exam).toContain('تبيّن بعد التحقق من السجل الرسمي أن نتيجة الفصل مرفوعة للإدارة بالفعل')
  })
})

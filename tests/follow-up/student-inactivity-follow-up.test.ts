import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

// Guard: Inactivity follow-up engine (student follow-up service, phase 1).
// Locked rules: 3 consecutive days with ZERO activity -> one follow-up per
// day on platform + email + WhatsApp; after 3 messages sending stops and
// the derived status is needs-intervention; any activity resets the counter.
// WhatsApp outside the 24h window goes out as the approved template, inside
// the window as free-form text — the same fork as the verification button.

const NOW = new Date('2026-10-29T06:00:00Z')
const DAY = 24 * 60 * 60 * 1000
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY)

let fixtures: any[] = []
let conversation: any = null
let notifyCalls: any[] = []
let emailCalls: any[] = []
let waTextCalls: any[] = []
let waTemplateCalls: any[] = []
let outboundRecords: any[] = []
let logRows: any[] = []
let enrollmentUpdates: any[] = []
let findManyArgs: any = null
let platformOutcome = true
let whatsappAccepted = true
let logWhatsApp = true
const stageRecords = new Map<string, string>()


mock.module('@/lib/db', () => ({
  db: {
    enrollment: {
      findMany: async (args: any) => {
        findManyArgs = args
        return fixtures
      },
      update: async (args: any) => {
        enrollmentUpdates.push(args)
        return {}
      },
    },
    studentFollowUpLog: {
      create: async ({ data }: any) => {
        logRows.push(data)
        return { id: 'log-1' }
      },
    },
    whatsAppConversation: {
      findUnique: async () => conversation,
    },
    setting: {
      createMany: async ({ data }: { data: { key: string; value: string }[] }) => {
        for (const { key, value } of data) if (!stageRecords.has(key)) stageRecords.set(key, value)
      },
      findUnique: async ({ where }: { where: { key: string } }) => stageRecords.has(where.key)
        ? { value: stageRecords.get(where.key) } : null,
      updateMany: async ({ where, data }: { where: { key: string; value: string }; data: { value: string } }) => {
        if (stageRecords.get(where.key) !== where.value) return { count: 0 }
        stageRecords.set(where.key, data.value)
        return { count: 1 }
      },
    },
  },
}))

mock.module('@/lib/notify', () => ({
  notify: async (...args: any[]) => {
    notifyCalls.push(args)
    return platformOutcome
  },
}))

let emailOutcome: 'SENT' | 'FAILED' | 'SKIPPED' = 'SENT'

mock.module('@/lib/mailer', () => ({
  sendEmail: async (args: any) => {
    emailCalls.push(args)
    return emailOutcome === 'SENT'
  },
  sendEmailDetailed: async (args: any) => {
    emailCalls.push(args)
    return emailOutcome
  },
  emailTemplate: (title: string, body: string) => `<html>${title}${body}</html>`,
}))

mock.module('@/lib/whatsapp-cloud', () => ({
  officialWhatsAppConfigured: () => true,
  sendOfficialWhatsAppText: async (to: string, text: string) => {
    waTextCalls.push({ to, text })
    return { messages: whatsappAccepted ? [{ id: 'wamid.text' }] : [] }
  },
  sendOfficialWhatsAppHumanFollowup: async (to: string, name: string) => {
    waTemplateCalls.push({ to, name })
    return { messages: whatsappAccepted ? [{ id: 'wamid.template' }] : [] }
  },
}))

mock.module('@/lib/whatsapp-conversations', () => ({
  hashWhatsAppId: (digits: string) => `hash:${digits}`,
  recordWhatsAppOutboundMessage: async (args: any) => {
    outboundRecords.push(args)
    if (!logWhatsApp) throw Error('local receipt failed')
    return { conversation: null, message: null }
  },
}))

mock.module('@/lib/student-reminders', () => ({ processDailyReminders: async () => ({ checked: 0, errors: 0 }) }))
const { processInactivityFollowUps, computeFollowUpStatus } = await import('@/lib/student-follow-up')
const { GET: runStudentReminderCron } = await import('../../src/app/api/cron/student-reminders/route')

function enrollment(overrides: Record<string, any> = {}) {
  return {
    id: 'enr-1',
    status: 'ACTIVE',
    createdAt: daysAgo(30),
    followUpCount: 0,
    lastFollowUpAt: null,
    program: { id: 'prog-1', titleAr: 'برنامج تجريبي' },
    user: {
      id: 'user-1',
      name: 'طالب تجريبي',
      email: 'student@example.com',
      phone: '970599000000',
      lastActivityAt: daysAgo(1),
    },
    ...overrides,
  }
}

beforeEach(() => {
  fixtures = []
  stageRecords.clear()
  conversation = null
  emailOutcome = 'SENT'
  platformOutcome = true
  whatsappAccepted = true
  logWhatsApp = true
  notifyCalls = []
  emailCalls = []
  waTextCalls = []
  waTemplateCalls = []
  outboundRecords = []
  logRows = []
  enrollmentUpdates = []
  findManyArgs = null
})

describe('processInactivityFollowUps', () => {
  test('queries only study-phase enrollments (ACTIVE / SUPERVISOR_ASSIGNED)', async () => {
    await processInactivityFollowUps(NOW)
    expect(findManyArgs.where.status.in).toEqual(['ACTIVE', 'SUPERVISOR_ASSIGNED'])
  })

  test('absent 2 days: nothing is sent and nothing is logged', async () => {
    fixtures = [enrollment({ user: { ...enrollment().user, lastActivityAt: daysAgo(2) } })]
    const stats = await processInactivityFollowUps(NOW)
    expect(stats.sent).toBe(0)
    expect(notifyCalls).toHaveLength(0)
    expect(emailCalls).toHaveLength(0)
    expect(waTextCalls).toHaveLength(0)
    expect(waTemplateCalls).toHaveLength(0)
    expect(logRows).toHaveLength(0)
    expect(enrollmentUpdates).toHaveLength(0)
  })

  test('absent 3 days, WhatsApp window closed: platform + email + approved template, log + counter', async () => {
    conversation = { lastInboundAt: daysAgo(5) }
    fixtures = [enrollment({ user: { ...enrollment().user, lastActivityAt: daysAgo(3) } })]
    const stats = await processInactivityFollowUps(NOW)
    expect(stats.sent).toBe(1)
    expect(notifyCalls).toHaveLength(1)
    expect(notifyCalls[0][1]).toBe('FOLLOW_UP')
    expect(emailCalls).toHaveLength(1)
    expect(emailCalls[0].event).toBe('STUDENT_FOLLOW_UP')
    expect(waTextCalls).toHaveLength(0)
    expect(waTemplateCalls).toHaveLength(1)
    expect(outboundRecords).toHaveLength(1)
    expect(outboundRecords[0].sender).toBe('SYSTEM')
    expect(logRows).toHaveLength(1)
    expect(logRows[0].kind).toBe('INACTIVITY_MESSAGE')
    expect(logRows[0].messageIndex).toBe(1)
    expect(logRows[0].daysAbsent).toBe(3)
    expect(logRows[0].whatsappStatus).toBe('TEMPLATE')
    expect(logRows[0].emailSent).toBe(true)
    expect(enrollmentUpdates).toHaveLength(1)
    expect(enrollmentUpdates[0].data.followUpCount).toBe(1)
    expect(enrollmentUpdates[0].data.lastFollowUpAt).toEqual(NOW)
  })

  test('absent 4 days, WhatsApp window open: free-form text instead of the template', async () => {
    conversation = { lastInboundAt: new Date(NOW.getTime() - 60 * 60 * 1000) }
    fixtures = [enrollment({ followUpCount: 1, lastFollowUpAt: daysAgo(1), user: { ...enrollment().user, lastActivityAt: daysAgo(4) } })]
    const stats = await processInactivityFollowUps(NOW)
    expect(stats.sent).toBe(1)
    expect(waTextCalls).toHaveLength(1)
    expect(waTemplateCalls).toHaveLength(0)
    expect(logRows[0].whatsappStatus).toBe('TEXT')
    expect(logRows[0].messageIndex).toBe(2)
  })

  test('three messages already sent: sending stops and the student counts as needs-intervention', async () => {
    fixtures = [enrollment({ followUpCount: 3, lastFollowUpAt: daysAgo(1), user: { ...enrollment().user, lastActivityAt: daysAgo(9) } })]
    const stats = await processInactivityFollowUps(NOW)
    expect(stats.sent).toBe(0)
    expect(stats.needsIntervention).toBe(1)
    expect(notifyCalls).toHaveLength(0)
    expect(logRows).toHaveLength(0)
  })

  test('all channels fail: no third message counted, and retry can send the third message', async () => {
    const absent = enrollment({ followUpCount: 2, lastFollowUpAt: daysAgo(1), user: { ...enrollment().user, lastActivityAt: daysAgo(10) } })
    fixtures = [absent]
    platformOutcome = false
    emailOutcome = 'FAILED'
    whatsappAccepted = false
    expect((await processInactivityFollowUps(NOW)).sent).toBe(0)
    expect(enrollmentUpdates).toHaveLength(0)
    expect(logRows[0]).toMatchObject({ kind:'INACTIVITY_FAILED', messageIndex:3, platformSent:false, emailSent:false, whatsappStatus:'FAILED' })
    expect(outboundRecords).toHaveLength(0)
    emailOutcome = 'SENT'
    expect((await processInactivityFollowUps(NOW)).sent).toBe(1)
    expect(enrollmentUpdates[0].data.followUpCount).toBe(3)
    expect(logRows[1]).toMatchObject({ kind:'INACTIVITY_MESSAGE', messageIndex:3, platformSent:false, emailSent:true })
    fixtures = [{ ...absent, ...enrollmentUpdates[0].data }]
    expect((await processInactivityFollowUps(NOW)).needsIntervention).toBe(1)
    expect(logRows).toHaveLength(2)
  })

  test('cron reports complete delivery failure without counting it, and recovers on the same follow-up', async () => {
    const before = process.env.CRON_SECRET
    process.env.CRON_SECRET = 'synthetic-local-fixture'
    try {
      const now = Date.now()
      const absent = enrollment({
        createdAt: new Date(now - 15 * DAY),
        followUpCount: 2,
        lastFollowUpAt: new Date(now - 2 * DAY),
        user: { ...enrollment().user, lastActivityAt: new Date(now - 7 * DAY) },
      })
      const demo = { ...absent, id: 'qa-enrollment', user: { ...absent.user, id: 'qa-user', email: 'sample@aact.test' } }
      fixtures = [absent]
      platformOutcome = false
      emailOutcome = 'FAILED'
      whatsappAccepted = false
      const run = () => runStudentReminderCron(new NextRequest('http://localhost/api/cron/student-reminders', {
        headers: { authorization: 'Bearer synthetic-local-fixture' },
      }))
      const failed = await run()
      expect(failed.status).toBe(503)
      expect(await failed.json()).toMatchObject({
        ok: false, status: 'PARTIAL_FAILURE', errors: 1,
        stages: { reminders: { ok: true, errors: 0 }, followUp: { ok: false, errors: 1, lastSuccessAt: null } },
        followUp: { sent: 0, failed: 1, needsIntervention: 0 },
      })
      expect(enrollmentUpdates).toHaveLength(0)
      expect(logRows).toHaveLength(1)
      expect(logRows[0]).toMatchObject({ kind: 'INACTIVITY_FAILED', messageIndex: 3 })
      const stateAfterFailure = JSON.parse(stageRecords.get('CRON_STATUS:student-reminders:follow-up')!)
      expect(stateAfterFailure).toMatchObject({ ok: false, errors: 1, lastSuccessAt: null })

      fixtures = [absent, demo]
      emailOutcome = 'SENT'
      const recovered = await run()
      expect(recovered.status).toBe(200)
      expect(await recovered.json()).toMatchObject({
        ok: true, status: 'OK', errors: 0, followUp: { sent: 1, failed: 0 },
        stages: { followUp: { ok: true, errors: 0 } },
      })
      expect(enrollmentUpdates).toHaveLength(1)
      expect(enrollmentUpdates[0].data.followUpCount).toBe(3)
      expect(logRows).toHaveLength(2)
      expect(logRows[1]).toMatchObject({ kind: 'INACTIVITY_MESSAGE', messageIndex: 3, emailSent: true })
      expect(emailCalls).toHaveLength(2)
      expect(notifyCalls).toHaveLength(2)
      expect(waTemplateCalls).toHaveLength(2)
      const stateAfterRecovery = JSON.parse(stageRecords.get('CRON_STATUS:student-reminders:follow-up')!)
      expect(stateAfterRecovery).toMatchObject({ ok: true, errors: 0, lastSuccessAt: expect.any(String) })
    } finally {
      if (before === undefined) delete process.env.CRON_SECRET
      else process.env.CRON_SECRET = before
    }
  })

  test('accepted WhatsApp counts even when its local conversation receipt cannot be stored', async () => {
    fixtures = [enrollment({ user: { ...enrollment().user, lastActivityAt: daysAgo(3) } })]
    platformOutcome = false
    emailOutcome = 'SKIPPED'
    logWhatsApp = false
    expect((await processInactivityFollowUps(NOW)).sent).toBe(1)
    expect(logRows[0]).toMatchObject({ platformSent:false, emailSent:false, whatsappStatus:'TEMPLATE' })
    expect(enrollmentUpdates[0].data.followUpCount).toBe(1)
  })

  test('already sent today: no duplicate message the same day', async () => {
    fixtures = [enrollment({ followUpCount: 1, lastFollowUpAt: NOW, user: { ...enrollment().user, lastActivityAt: daysAgo(5) } })]
    const stats = await processInactivityFollowUps(NOW)
    expect(stats.sent).toBe(0)
    expect(notifyCalls).toHaveLength(0)
  })

  test('student returned (absent 1 day with an open counter): counter resets and the return is logged', async () => {
    fixtures = [enrollment({ followUpCount: 2, lastFollowUpAt: daysAgo(1), user: { ...enrollment().user, lastActivityAt: daysAgo(1) } })]
    const stats = await processInactivityFollowUps(NOW)
    expect(stats.sent).toBe(0)
    expect(stats.returned).toBe(1)
    expect(enrollmentUpdates).toHaveLength(1)
    expect(enrollmentUpdates[0].data.followUpCount).toBe(0)
    expect(enrollmentUpdates[0].data.lastFollowUpAt).toBeNull()
    expect(logRows).toHaveLength(1)
    expect(logRows[0].kind).toBe('RETURNED')
  })

  test('email delivery FAILED is logged honestly as not sent', async () => {
    emailOutcome = 'FAILED'
    fixtures = [enrollment({ user: { ...enrollment().user, lastActivityAt: daysAgo(3) } })]
    const stats = await processInactivityFollowUps(NOW)
    expect(stats.sent).toBe(1)
    expect(emailCalls).toHaveLength(1)
    expect(logRows).toHaveLength(1)
    expect(logRows[0].emailSent).toBe(false)
  })

  test('email SKIPPED (provider unconfigured) is logged honestly as not sent', async () => {
    emailOutcome = 'SKIPPED'
    fixtures = [enrollment({ user: { ...enrollment().user, lastActivityAt: daysAgo(3) } })]
    const stats = await processInactivityFollowUps(NOW)
    expect(stats.sent).toBe(1)
    expect(emailCalls).toHaveLength(1)
    expect(logRows).toHaveLength(1)
    expect(logRows[0].emailSent).toBe(false)
  })

  test('no valid phone: WhatsApp is skipped but platform + email still go out', async () => {
    fixtures = [enrollment({ user: { ...enrollment().user, phone: null, lastActivityAt: daysAgo(3) } })]
    const stats = await processInactivityFollowUps(NOW)
    expect(stats.sent).toBe(1)
    expect(notifyCalls).toHaveLength(1)
    expect(emailCalls).toHaveLength(1)
    expect(waTextCalls).toHaveLength(0)
    expect(waTemplateCalls).toHaveLength(0)
    expect(logRows[0].whatsappStatus).toBe('SKIPPED')
  })
})

describe('deferred cohort absence', () => {
  const activated = (date:Date)=>({programId:'prog-1',createdAt:date,cohortMemberships:[{cohort:{programId:'prog-1',activatedAt:date}}]})
  test('no notification before activation or on launch day despite older account activity',async()=>{
    const oldUser={...enrollment().user,lastActivityAt:daysAgo(19)}
    fixtures=[enrollment({...activated(new Date(NOW.getTime()+DAY)),user:oldUser})]
    expect((await processInactivityFollowUps(NOW)).sent).toBe(0)
    fixtures=[enrollment({...activated(NOW),user:oldUser})]
    expect((await processInactivityFollowUps(NOW)).sent).toBe(0)
    expect(notifyCalls).toHaveLength(0)
    expect(emailCalls).toHaveLength(0)
    expect(waTemplateCalls).toHaveLength(0)
    expect(logRows).toHaveLength(0)
    expect(enrollmentUpdates).toHaveLength(0)
  })
  test('measures absence from launch then from newer activity; legacy rule unchanged',async()=>{
    const oldUser={...enrollment().user,lastActivityAt:daysAgo(19)}
    fixtures=[enrollment({...activated(daysAgo(3)),user:oldUser})]
    expect((await processInactivityFollowUps(NOW)).sent).toBe(1)
    expect(logRows[0].daysAbsent).toBe(3)
    fixtures=[enrollment({...activated(daysAgo(10)),user:{...oldUser,lastActivityAt:daysAgo(1)}})]
    expect((await processInactivityFollowUps(NOW)).sent).toBe(0)
    fixtures=[enrollment({createdAt:NOW,user:oldUser,cohortMemberships:[{cohort:{programId:'prog-1',activatedAt:null}}]})]
    expect((await processInactivityFollowUps(NOW)).sent).toBe(1)
    expect(logRows[1].daysAbsent).toBe(19)
  })
})

describe('computeFollowUpStatus', () => {
  test('falls back to the enrollment baseline when no activity stamp exists yet', () => {
    const status = computeFollowUpStatus({ lastActivityAt: null, baselineAt: daysAgo(2), followUpCount: 0 }, NOW)
    expect(status.daysAbsent).toBe(2)
    expect(status.needsIntervention).toBe(false)
  })

  test('needs-intervention is derived: 3+ days absent AND 3 messages sent', () => {
    const status = computeFollowUpStatus({ lastActivityAt: daysAgo(6), baselineAt: daysAgo(30), followUpCount: 3 }, NOW)
    expect(status.daysAbsent).toBe(6)
    expect(status.needsIntervention).toBe(true)
  })

  test('a returned student is never needs-intervention even with 3 old messages', () => {
    const status = computeFollowUpStatus({ lastActivityAt: daysAgo(1), baselineAt: daysAgo(30), followUpCount: 3 }, NOW)
    expect(status.needsIntervention).toBe(false)
  })
})

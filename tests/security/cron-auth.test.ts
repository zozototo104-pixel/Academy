// حارس كرون ai-retention (فحص 2026-10-30، بند الكرون): المسار كان
// «يفشل مفتوحاً» — بلا أي سر مضبوط كان أول زائر بلا دخول يشغّل حذف
// محادثات الذكاء القديمة. كل مسارات الكرون الأخرى تفشل مُغلقة.
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { settingStore } from '../helpers/setting-store'

let cleanupCalls = 0
let referenceCleanupCalls = 0
let referenceCleanupFails = false
let thesisMaintenanceFailure = ''
let monitorLoadFails = false
const thesisJobs: string[] = []
const healthDb = {
  setting: settingStore(),
  programLearningPlan: {
    findMany: async ({ where }: { where: unknown }) => {
      healthCalls.push('learningMonitorReports')
      expect(where).toMatchObject({ status: 'APPROVED', program: { active: true } })
      if (monitorLoadFails) throw Error('synthetic monitor query outage')
      return []
    },
  },
  lectureSession: { findMany: async () => [] },
  defenseRecordingUploadChunk: {
    findMany: async () => [],
    deleteMany: async () => ({ count: 0 }),
  },
  thesisDraftChunk: {
    findMany: async () => {
      if (thesisMaintenanceFailure === 'find') throw Error('fixture lookup failure')
      return [{ id: 'expired-fixture' }]
    },
    deleteMany: async () => {
      if (thesisMaintenanceFailure === 'delete') throw Error('fixture delete failure')
      return { count: 1 }
    },
  },
  $executeRaw: async () => {
    if (thesisMaintenanceFailure === 'lease') throw Error('fixture lease cleanup failure')
    return 0
  },
  thesisSubmission: { findMany: async () => [{ id: 'pending-fixture' }, { id: 'next-fixture' }] },
}
mock.module('@/lib/thesis-processor', () => ({
  pendingExtraction: ['UPLOADED', 'EXTRACTING', 'ANALYZING'],
  processThesisStep: async (id: string) => {
    thesisJobs.push(id)
    return { phase: 'ANALYZING' }
  },
}))
const healthCalls: string[] = []
let followUpFails = false
mock.module('@/lib/db', () => ({ db: healthDb }))
mock.module('@/lib/student-reminders', () => ({ processDailyReminders: async () => {
  healthCalls.push('reminders')
  return { checked: 0, reminded: 0, closed: 0, warned: 0, gradeErrors: 0, errors: 0, progress: null }
} }))
mock.module('@/lib/student-follow-up', () => ({ processInactivityFollowUps: async () => {
  healthCalls.push('follow-up')
  if (followUpFails) throw new Error('synthetic follow-up outage')
  return { checked: 0, sent: 0, failed: 0, needsIntervention: 0, returned: 0 }
} }))
mock.module('@/lib/outbox', () => ({ dispatchOutboxBatch: async () => {
  healthCalls.push('dispatch')
  return { errors: 0, emailsFailed: 0 }
} }))
mock.module('@/lib/reopen-appeals', () => ({ escalateOverdueReopenAppeals: async () => {
  healthCalls.push('escalated'); return 0
} }))
mock.module('@/lib/mercy', () => ({ lapseOverdueMercy: async () => {
  healthCalls.push('lapsed'); return 0
} }))
mock.module('@/lib/semester-decision', () => ({
  materializeDeadlineRaises: async () => { healthCalls.push('deadlineRaises'); return 0 },
  reconcileReadyGraduationNotices: async () => { healthCalls.push('readyGraduationNotices'); return 0 },
}))
mock.module('@/lib/lifecycle-scans', () => ({ scanDeadlineWarnings: async () => {
  healthCalls.push('warnings'); return { warned: 0, errors: 0, busy: false }
} }))
mock.module('@/lib/learning-material-alerts', () => ({ scanOverdueLearningMaterials: async () => {
  return { notified: 0, errors: 0, busy: false }
} }))
const assignmentCutoffAges: number[] = []
let gradingNoticeLoadFails = false
let unitExamGradingLoadFails = false
let programExamGradingLoadFails = false
mock.module('@/lib/learning-assignment-grading-notices', () => ({
  assignmentGradingCutoff: (setting: string | undefined, now: Date) => setting === '2' ? new Date(now.getTime() - 172_800_000) : setting === '7' ? new Date(now.getTime() - 604_800_000) : null,
  scanAssignmentGradingNotices: async (_db: unknown, now: Date, cutoff: Date) => {
    healthCalls.push('assignmentGradingNotices')
    assignmentCutoffAges.push(now.getTime() - cutoff.getTime())
    if (gradingNoticeLoadFails) throw Error('synthetic assignment scan outage')
    return { notified: 0, errors: 0, busy: false }
  },
}))
mock.module('@/lib/learning-exam-grading-notices', () => ({
  scanUnitExamGradingNotices: async () => {
    healthCalls.push('unitExamGradingNotices')
    if (unitExamGradingLoadFails) throw Error('synthetic unit exam grading scan outage')
    return { notified: 0, errors: 0, busy: false }
  },
  scanProgramExamGradingNotices: async () => {
    healthCalls.push('programExamGradingNotices')
    if (programExamGradingLoadFails) throw Error('synthetic program exam grading scan outage')
    return { notified: 0, errors: 0, busy: false }
  },
}))
let lateNoticeLoadFails = false
mock.module('@/lib/learning-late-assignment-notices', () => ({
  scanLateAssignmentNotices: async () => {
    healthCalls.push('lateAssignmentNotices')
    if (lateNoticeLoadFails) throw Error('synthetic late-assignment scan outage')
    return { notified: 0, errors: 0, busy: false }
  },
}))

test('the authorized lifecycle defaults unconfigured assignment and exam grading alerts to 7 days and reports failures', async () => {
  const prior = process.env.AACT_ASSIGNMENT_GRADING_ALERT_DAYS
  process.env.CRON_SECRET = 'fixture-secret'
  const url = 'http://x/api/cron/academic-lifecycle'
  const authorized = () => new NextRequest(url, { headers: { authorization: 'Bearer fixture-secret' } })
  const countCalls = (name: string) => healthCalls.filter(call => call === name).length
  try {
    delete process.env.AACT_ASSIGNMENT_GRADING_ALERT_DAYS
    const beforeAssignment = countCalls('assignmentGradingNotices')
    const beforeUnit = countCalls('unitExamGradingNotices')
    const beforeProgram = countCalls('programExamGradingNotices')
    const defaulted = await lifecycleRoute.GET(authorized())
    expect(defaulted.status).toBe(200)
    expect(await defaulted.json()).toMatchObject({
      assignmentGradingNotices: { notified: 0 },
      unitExamGradingNotices: { notified: 0 },
      programExamGradingNotices: { notified: 0 },
    })
    expect(countCalls('assignmentGradingNotices')).toBe(beforeAssignment + 1)
    expect(countCalls('unitExamGradingNotices')).toBe(beforeUnit + 1)
    expect(countCalls('programExamGradingNotices')).toBe(beforeProgram + 1)
    expect(healthDb.setting.values.has('CRON_STATUS:academic-lifecycle:assignmentGradingNotices')).toBe(true)
    expect(healthDb.setting.values.has('CRON_STATUS:academic-lifecycle:unitExamGradingNotices')).toBe(true)
    expect(healthDb.setting.values.has('CRON_STATUS:academic-lifecycle:programExamGradingNotices')).toBe(true)

    process.env.AACT_ASSIGNMENT_GRADING_ALERT_DAYS = '0'
    const disabled = await lifecycleRoute.GET(authorized())
    expect(disabled.status).toBe(200)
    expect(await disabled.json()).toMatchObject({
      assignmentGradingNotices: null,
      unitExamGradingNotices: null,
      programExamGradingNotices: null,
    })
    expect(countCalls('assignmentGradingNotices')).toBe(beforeAssignment + 1)
    expect(countCalls('unitExamGradingNotices')).toBe(beforeUnit + 1)
    expect(countCalls('programExamGradingNotices')).toBe(beforeProgram + 1)

    process.env.AACT_ASSIGNMENT_GRADING_ALERT_DAYS = '2'
    expect((await lifecycleRoute.GET(new NextRequest(url))).status).toBe(401)
    expect(countCalls('assignmentGradingNotices')).toBe(beforeAssignment + 1)
    gradingNoticeLoadFails = true
    unitExamGradingLoadFails = true
    programExamGradingLoadFails = true
    const failed = await lifecycleRoute.GET(authorized())
    expect(failed.status).toBe(503)
    expect(countCalls('assignmentGradingNotices')).toBe(beforeAssignment + 2)
    expect(countCalls('unitExamGradingNotices')).toBe(beforeUnit + 2)
    expect(countCalls('programExamGradingNotices')).toBe(beforeProgram + 2)
    expect(await failed.json()).toMatchObject({
      stages: {
        assignmentGradingNotices: { ok: false, errors: 1 },
        unitExamGradingNotices: { ok: false, errors: 1 },
        programExamGradingNotices: { ok: false, errors: 1 },
      },
    })
  } finally {
    gradingNoticeLoadFails = false
    unitExamGradingLoadFails = false
    programExamGradingLoadFails = false
    if (prior === undefined) delete process.env.AACT_ASSIGNMENT_GRADING_ALERT_DAYS
    else process.env.AACT_ASSIGNMENT_GRADING_ALERT_DAYS = prior
  }
})

let resultNoticeLoadFails = false
const recommendationCutoffAges: number[] = []
mock.module('@/lib/learning-result-recommendation-notices', () => ({
  scanUnnotifiedResultRecommendations: async () => {
    healthCalls.push('resultRecommendationNotices')
    if (resultNoticeLoadFails) throw Error('synthetic recommendation scan outage')
    return { notices: 0, errors: 0, busy: false }
  },
  scanOverdueResultRecommendations: async (_db: unknown, now: Date, cutoff: Date) => {
    recommendationCutoffAges.push(now.getTime() - cutoff.getTime())
    return { notices: 0, errors: 0, busy: false }
  },
}))

test('overdue recommendation follow-up stays off without its own setting and leaves the grading cutoff unchanged', async () => {
  const grading = process.env.AACT_ASSIGNMENT_GRADING_ALERT_DAYS
  const followUp = process.env.AACT_RESULT_RECOMMENDATION_FOLLOWUP_DAYS
  const secret = process.env.CRON_SECRET
  process.env.CRON_SECRET = 'fixture-secret'
  const url = 'http://x/api/cron/academic-lifecycle'
  const request = () => new NextRequest(url, { headers: { authorization: 'Bearer fixture-secret' } })
  const before = recommendationCutoffAges.length
  const beforeGrading = assignmentCutoffAges.length
  try {
    delete process.env.AACT_ASSIGNMENT_GRADING_ALERT_DAYS
    delete process.env.AACT_RESULT_RECOMMENDATION_FOLLOWUP_DAYS
    const unconfigured = await lifecycleRoute.GET(request())
    expect(unconfigured.status).toBe(200)
    expect(await unconfigured.json()).toMatchObject({ overdueResultRecommendationNotices: null })
    expect(recommendationCutoffAges).toHaveLength(before)
    expect(healthDb.setting.values.has('CRON_STATUS:academic-lifecycle:overdueResultRecommendationNotices')).toBe(false)

    process.env.AACT_RESULT_RECOMMENDATION_FOLLOWUP_DAYS = '2'
    expect((await lifecycleRoute.GET(new NextRequest(url))).status).toBe(401)
    expect(recommendationCutoffAges).toHaveLength(before)
    const configured = await lifecycleRoute.GET(request())
    expect(configured.status).toBe(200)
    expect(await configured.json()).toMatchObject({ overdueResultRecommendationNotices: { notices: 0 } })
    expect(recommendationCutoffAges.slice(before)).toEqual([172_800_000])
    expect(assignmentCutoffAges.slice(beforeGrading)).toEqual([604_800_000, 604_800_000])
  } finally {
    if (grading === undefined) delete process.env.AACT_ASSIGNMENT_GRADING_ALERT_DAYS
    else process.env.AACT_ASSIGNMENT_GRADING_ALERT_DAYS = grading
    if (followUp === undefined) delete process.env.AACT_RESULT_RECOMMENDATION_FOLLOWUP_DAYS
    else process.env.AACT_RESULT_RECOMMENDATION_FOLLOWUP_DAYS = followUp
    if (secret === undefined) delete process.env.CRON_SECRET
    else process.env.CRON_SECRET = secret
  }
})

test('an authorized lifecycle reports recommendation scan failures without weakening cron auth', async () => {
  process.env.CRON_SECRET = 'fixture-secret'
  resultNoticeLoadFails = true
  const url = 'http://x/api/cron/academic-lifecycle'
  const before = healthCalls.filter(call => call === 'resultRecommendationNotices').length
  try {
    expect((await lifecycleRoute.GET(new NextRequest(url))).status).toBe(401)
    expect(healthCalls.filter(call => call === 'resultRecommendationNotices')).toHaveLength(before)
    const response = await lifecycleRoute.GET(new NextRequest(url, { headers: { authorization: 'Bearer fixture-secret' } }))
    expect(response.status).toBe(503)
    expect(healthCalls.filter(call => call === 'resultRecommendationNotices')).toHaveLength(before + 1)
    expect(await response.json()).toMatchObject({ stages: { resultRecommendationNotices: { ok: false, errors: 1 } } })
  } finally {
    resultNoticeLoadFails = false
  }
})

test('an authorized lifecycle reports late-assignment scan failures without weakening cron auth', async () => {
  process.env.CRON_SECRET = 'fixture-secret'
  lateNoticeLoadFails = true
  const url = 'http://x/api/cron/academic-lifecycle'
  const before = healthCalls.filter(call => call === 'lateAssignmentNotices').length
  try {
    expect((await lifecycleRoute.GET(new NextRequest(url))).status).toBe(401)
    expect(healthCalls.filter(call => call === 'lateAssignmentNotices')).toHaveLength(before)
    const response = await lifecycleRoute.GET(new NextRequest(url, { headers: { authorization: 'Bearer fixture-secret' } }))
    expect(response.status).toBe(503)
    expect(healthCalls.filter(call => call === 'lateAssignmentNotices')).toHaveLength(before + 1)
    expect(await response.json()).toMatchObject({ stages: { lateAssignmentNotices: { ok: false, errors: 1 } } })
  } finally {
    lateNoticeLoadFails = false
  }
})

mock.module('@/lib/defense-reminders', () => ({ scanDefenseCommitteeReminders: async () => {
  healthCalls.push('defenseReminders'); return { added: 0, errors: 0, busy: false }
} }))
mock.module('@/lib/ai-retention', () => ({
  cleanupOldAiConversations: async () => { cleanupCalls++; return { deletedConversations: 0, deletedMessages: 0 } },
}))

mock.module('@/lib/agent-upload-token', () => ({ cleanupExpiredAgentUploads: async () => ({ failed: 0 }) }))
mock.module('@/lib/payment-proof-write', () => ({ reconcileProofUploads: async () => ({ checked: 0, failed: 0 }) }))
mock.module('@/lib/campus-exam-reference-store', () => ({ pruneCampusExamReferences: async () => {
  referenceCleanupCalls++
  if (referenceCleanupFails) throw Error('synthetic stored reference cleanup failure')
  return 2
} }))

const thesisProcessingRoute = await import('@/app/api/cron/thesis-processing/route')
const route = await import('@/app/api/cron/ai-retention/route')
const remindersRoute = await import('@/app/api/cron/student-reminders/route')
const lifecycleRoute = await import('@/app/api/cron/academic-lifecycle/route')

const SAVED = { cron: process.env.CRON_SECRET, backup: process.env.BACKUP_CRON_SECRET }

beforeEach(() => {
  cleanupCalls = 0
  referenceCleanupCalls = 0
  referenceCleanupFails = false
  thesisMaintenanceFailure = ''
  thesisJobs.length = 0
  healthDb.setting.values.clear()
  healthCalls.splice(0)
  followUpFails = false
  monitorLoadFails = false
  delete process.env.CRON_SECRET
  delete process.env.BACKUP_CRON_SECRET
})

const lastHealthyRun = '2026-01-01T00:00:00.000Z'
function holdStage(name: string, errors: number) {
  const key = `CRON_STATUS:${name}`
  const raw = JSON.stringify({
    ok: errors === 0, errors, lastRunAt: lastHealthyRun, lastSuccessAt: lastHealthyRun,
    lease: 'fixture-owner', leaseUntil: Date.now() + 120_000,
  })
  healthDb.setting.values.set(key, raw)
  return { key, raw }
}

const cronRoutes = [
  { name: 'reminders', path: 'student-reminders?kind=reminders', get: remindersRoute.GET, stage: 'student-reminders:daily', work: 'reminders' },
  { name: 'academic lifecycle', path: 'academic-lifecycle', get: lifecycleRoute.GET, stage: 'academic-lifecycle:lapsed', work: 'lapsed' },
]

for (const cron of cronRoutes) {
  describe(`${cron.name} preserves cron health semantics`, () => {
    test('unauthorized requests do not execute stage work', async () => {
      process.env.CRON_SECRET = 'fixture-secret'
      const response = await cron.get(new NextRequest(`http://x/api/cron/${cron.path}`))
      expect(response.status).toBe(401)
      expect(healthCalls).toEqual([])
      expect(healthDb.setting.values.size).toBe(0)
    })

    for (const errors of [0, 2]) {
      test(`an overlapping invocation reports ${errors ? 'retained failure' : 'busy'} without refreshing success`, async () => {
        process.env.CRON_SECRET = 'fixture-secret'
        const held = holdStage(cron.stage, errors)
        const response = await cron.get(new NextRequest(`http://x/api/cron/${cron.path}`, {
          headers: { authorization: 'Bearer fixture-secret' },
        }))
        expect(response.status).toBe(errors ? 503 : 202)
        expect(await response.json()).toMatchObject({ ok: false, busy: true, errors, status: errors ? 'PARTIAL_FAILURE' : 'BUSY' })
        expect(healthCalls).not.toContain(cron.work)
        expect(healthDb.setting.values.get(held.key)).toBe(held.raw)
      })
    }

    test('an owned empty pass is a completed success', async () => {
      process.env.CRON_SECRET = 'fixture-secret'
      const response = await cron.get(new NextRequest(`http://x/api/cron/${cron.path}`, {
        headers: { authorization: 'Bearer fixture-secret' },
      }))
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ ok: true, busy: false, errors: 0, status: 'OK' })
      expect(healthCalls).toContain(cron.work)
      expect(JSON.parse(healthDb.setting.values.get(`CRON_STATUS:${cron.stage}`)!))
        .toMatchObject({ ok: true, errors: 0, lease: null })
    })
  })
}

test('monitor reporting respects cron authorization and includes lookup failures in lifecycle health', async () => {
  process.env.CRON_SECRET = 'fixture-secret'
  monitorLoadFails = true
  const response = await lifecycleRoute.GET(new NextRequest('http://x/api/cron/academic-lifecycle', {
    headers: { authorization: 'Bearer fixture-secret' },
  }))
  expect(healthCalls).toContain('learningMonitorReports')
  expect(response.status).toBe(503)
  expect(await response.json()).toMatchObject({
    ok: false, errors: 1, status: 'PARTIAL_FAILURE',
    stages: { learningMonitorReports: { ok: false, errors: 1 } },
  })
})

test('follow-up failure is included in the reminder route aggregate after daily stats', async () => {
  process.env.CRON_SECRET = 'fixture-secret'
  followUpFails = true
  const response = await remindersRoute.GET(new NextRequest('http://x/api/cron/student-reminders', {
    headers: { authorization: 'Bearer fixture-secret' },
  }))
  expect(response.status).toBe(503)
  expect(await response.json()).toMatchObject({ ok: false, busy: false, errors: 1, status: 'PARTIAL_FAILURE' })
})

afterEach(() => {
  if (SAVED.cron === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = SAVED.cron
  if (SAVED.backup === undefined) delete process.env.BACKUP_CRON_SECRET; else process.env.BACKUP_CRON_SECRET = SAVED.backup
})

function get(headers: Record<string, string> = {}) {
  return route.GET(new NextRequest('http://x/api/cron/ai-retention', { headers }))
}

test('retention reports reference cleanup independently after an authorized run', async () => {
  process.env.CRON_SECRET = 'fixture-secret'
  const healthy = await route.GET(new NextRequest('http://x/api/cron/ai-retention', { headers: { authorization: 'Bearer fixture-secret' } }))
  expect(healthy.status).toBe(200)
  expect(await healthy.json()).toMatchObject({ examReferences: { removed: 2, failed: false } })

  referenceCleanupFails = true
  const errored = await route.GET(new NextRequest('http://x/api/cron/ai-retention', { headers: { authorization: 'Bearer fixture-secret' } }))
  expect(errored.status).toBe(503)
  expect(await errored.json()).toMatchObject({ examReferences: { removed: 0, failed: true } })
  expect(cleanupCalls).toBe(2)
})

describe('كرون ai-retention يفشل مُغلقاً', () => {
  test('بلا أي سر مضبوط: زائر بلا ترويسة يُرفض ولا يعمل الحذف', async () => {
    const res = await get()
    expect(res.status).toBe(401)
    expect(cleanupCalls).toBe(0)
    expect(referenceCleanupCalls).toBe(0)
  })

  test('سر مضبوط وبلا ترويسة: يُرفض', async () => {
    process.env.CRON_SECRET = 's3cret'
    const res = await get()
    expect(res.status).toBe(401)
    expect(cleanupCalls).toBe(0)
    expect(referenceCleanupCalls).toBe(0)
  })

  test('سر مضبوط وترويسة خاطئة: يُرفض', async () => {
    process.env.CRON_SECRET = 's3cret'
    const res = await get({ authorization: 'Bearer wrong' })
    expect(res.status).toBe(401)
    expect(cleanupCalls).toBe(0)
    expect(referenceCleanupCalls).toBe(0)
  })

  test('السر الصحيح Bearer: يعمل', async () => {
    process.env.CRON_SECRET = 's3cret'
    const res = await get({ authorization: 'Bearer s3cret' })
    expect(res.status).toBe(200)
    expect(cleanupCalls).toBe(1)
    expect(referenceCleanupCalls).toBe(1)
  })

  test('سر النسخ الاحتياطي عبر x-cron-secret: يعمل (سلوك قائم محفوظ)', async () => {
    process.env.BACKUP_CRON_SECRET = 'bkp'
    const res = await get({ 'x-cron-secret': 'bkp' })
    expect(res.status).toBe(200)
    expect(cleanupCalls).toBe(1)
    expect(referenceCleanupCalls).toBe(1)
  })
})

describe('thesis scheduler continues after independent housekeeping failures', () => {
  const invoke = (authorized = true) => thesisProcessingRoute.GET(new NextRequest('http://x/api/cron/thesis-processing', {
    headers: authorized ? { authorization: 'Bearer fixture-secret' } : {},
  }))
  test('unauthorized scheduler request executes no research work', async () => {
    process.env.CRON_SECRET = 'fixture-secret'
    expect((await invoke(false)).status).toBe(401)
    expect(thesisJobs).toEqual([])
  })
  for (const [failure, code] of [['find', 'EXPIRED_DRAFT_CHUNKS'], ['delete', 'EXPIRED_DRAFT_CHUNKS'], ['lease', 'ABANDONED_ANALYSIS_LEASES']]) {
    test('scheduler processes pending research despite ' + failure + ' maintenance outage', async () => {
      process.env.CRON_SECRET = 'fixture-secret'
      thesisMaintenanceFailure = failure
      const response = await invoke()
      expect(response.status).toBe(500)
      expect(await response.json()).toMatchObject({ processed: 2, failed: 0, maintenanceFailures: [code] })
      expect(thesisJobs).toEqual(['pending-fixture', 'next-fixture'])
    })
  }
})

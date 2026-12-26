import { expect, test } from 'bun:test'
import { answerCampusQuestion } from '../../src/lib/campus-talk'
import type { CampusContext } from '../../src/lib/campus-context'
import type { ScheduleEntry } from '../../src/lib/campus-schedule'

const invitation: ScheduleEntry = {
  kind: 'دعوة شخصية', startsAt: '2032-10-01T09:00:00Z', detail: 'لقاء تجريبي',
  label: 'تفاصيل اللقاء', href: '/campus/meeting/claimed/fixture',
}
const visitor: CampusContext = {
  name: 'QA', role: 'VISITOR', programs: [], cards: [], personalMeetings: [invitation],
}
const ask = (question: string, context = visitor) =>
  answerCampusQuestion({ desk: 'lecturer', question }, context)

test('a visitor asking about their lecture calendar gets a separately labelled personal invitation', () => {
  for (const question of ['شو عندي محاضرات؟', 'متى محاضرتي؟', 'وين محاضراتي؟', 'هل عندي لقاء مباشر مع الدكتور؟']) {
    const reply = ask(question)
    expect(reply?.schedule).toEqual([invitation])
    expect(reply?.answer).toContain(invitation.kind)
    expect(reply?.answer).toContain(invitation.detail)
    expect(reply?.actions?.[0].href).toBe(invitation.href)
  }
})

test('visitor calendar preserves unavailable vs empty and cannot expose non-personal rows', () => {
  const question = 'شو عندي محاضرات؟'
  expect(ask(question, { ...visitor, personalMeetings: null })?.answer).toContain('تعذّر')
  expect(ask(question, { ...visitor, personalMeetings: [] })?.answer).toContain('لا تظهر دعوة')
  const stale: ScheduleEntry = { ...invitation, kind: 'محاضرة البرنامج' }
  expect(ask('هل عندي لقاء؟', { ...visitor, personalMeetings: [stale] })?.schedule).toBeUndefined()
  for (const role of ['GUEST', 'UNVERIFIED', 'DISABLED']) {
    expect(JSON.stringify(ask(question, { ...visitor, role }) ?? {})).not.toContain(invitation.detail)
  }
})

test('general, excluded or unrelated questions do not attach personal invitations', () => {
  for (const question of ['كيف أحضر محاضرتي؟', 'كيف تعمل المحاضرات؟', 'كيف أسجل في المحاضرات؟', 'ما بدي محاضراتي، شو علي امتحانات؟', 'محاضراتي بدون دعوات شخصية', 'وين تسجيل محاضرتي؟']) {
    expect(ask(question)?.schedule).toBeUndefined()
  }
})

import { expect, test } from 'bun:test'
import { answerCampusQuestion } from '../../src/lib/campus-talk'
import { campusReplyActionScopeUnchanged } from '../../src/components/campus/campus-reply-action-scope'
import type { CampusContext } from '../../src/lib/campus-context'

// The fallback service door must follow the official destination/role guard:
// a role that cannot open a destination is never handed that button.

const contexts: Record<string, CampusContext> = {
  STUDENT: { role: 'STUDENT', name: 'QA', programs: [{ id: 'p-a', title: 'برنامج', state: 'active', study: true, lectures: true, supervisor: 'مشرف' }], cards: [] } as never,
  SUPERVISOR: { role: 'SUPERVISOR', name: 'QA', programs: [], cards: [], supervisorDirectorAccess: false } as never,
  ADMIN: { role: 'ADMIN', name: 'QA', programs: [], cards: [] } as never,
  VISITOR: { role: 'VISITOR', name: 'QA', programs: [], cards: [] } as never,
}

const questions = ['شهادتي', 'وين أدفع فاتورتي؟', 'محاضراتي', 'موعد مع مشرفي', 'شو صار بطلب الدعم؟']

function offered(role: string, question: string, desk: 'reception' | 'research' | 'support' = 'reception') {
  return (answerCampusQuestion({ desk, question }, contexts[role])?.actions ?? []).map(action => action.href)
}

test('staff are never handed a student-only service door', () => {
  for (const role of ['ADMIN', 'SUPERVISOR'] as const) {
    for (const question of questions) {
      for (const desk of ['reception', 'research', 'support'] as const) {
        for (const href of offered(role, question, desk)) {
          expect(href).not.toBe('/dashboard?tab=certs')
          expect(href).not.toBe('/dashboard?tab=payments')
          expect(href).not.toBe('/dashboard?tab=lectures')
          expect(href).not.toBe('/dashboard?tab=supervision')
        }
      }
    }
  }
})

test('every door offered to any of the four accounts survives the same-role click guard', () => {
  for (const role of ['STUDENT', 'SUPERVISOR', 'ADMIN', 'VISITOR'] as const) {
    for (const question of questions) {
      for (const desk of ['reception', 'research', 'support'] as const) {
        for (const href of offered(role, question, desk)) {
          expect({ role, question, href, ok: campusReplyActionScopeUnchanged(href, contexts[role], contexts[role]) })
            .toEqual({ role, question, href, ok: true })
        }
      }
    }
  }
})

test('a student keeps the ordinary student doors', () => {
  expect(offered('STUDENT', 'شهادتي')).toContain('/dashboard?tab=certs')
  expect(offered('STUDENT', 'وين أدفع فاتورتي؟')).toContain('/dashboard?tab=payments')
})

test('a visitor is never handed a staff or student destination', () => {
  for (const question of questions) {
    for (const href of offered('VISITOR', question)) {
      expect(href.startsWith('/dashboard')).toBe(false)
      expect(href.startsWith('/admin')).toBe(false)
      expect(href.startsWith('/supervisor')).toBe(false)
    }
  }
})

test('a role change between offer and click is still refused', () => {
  const student = contexts.STUDENT
  const afterRoleChange: CampusContext = { ...student, role: 'ADMIN' } as never
  expect(campusReplyActionScopeUnchanged('/dashboard?tab=certs', student, afterRoleChange)).toBe(false)
})

test('the certificates wording follows the door instead of promising it', () => {
  const research = (role: string) => ({
    ...contexts[role],
    cards: [{ desk: 'research', programId: 'p-a', title: 'الحقوق', label: 'مراجعة استحقاق الشهادة',
      href: '/dashboard?tab=certs', detail: 'بانتظار التحقق من الاستحقاق.' }],
  }) as never
  for (const role of ['ADMIN', 'SUPERVISOR'] as const) {
    const reply = answerCampusQuestion({ desk: 'research', question: 'بدي شهادتي بدون حفل', programId: 'p-a' }, research(role))
    expect(reply?.answer ?? '').not.toContain('افتح «شهاداتي»')
    expect(reply?.actions ?? []).toEqual([])
  }
  const student = answerCampusQuestion({ desk: 'research', question: 'بدي شهادتي بدون حفل', programId: 'p-a' }, research('STUDENT'))
  expect(student?.answer ?? '').toContain('افتح «شهاداتي»')
  expect((student?.actions ?? []).map(a => a.href)).toContain('/dashboard?tab=certs')
})

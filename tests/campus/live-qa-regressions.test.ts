import { expect, test } from 'bun:test'
import { suggest } from '@/lib/campus-intents'
import { answerCampusQuestion } from '@/lib/campus-talk'
import type { CampusContext } from '@/lib/campus-context'

test('شو علي only triggers pay intent for explicit financial wording', () => {
  for (const academic of ['شو علي امتحانات؟', 'شو علي واجبات؟', 'شو علي اليوم؟', 'شو علي قراءة؟', 'شو علي محاضرات؟']) {
    expect(suggest(academic).map(v => v.id)).not.toContain('pay')
  }
  for (const finance of ['شو علي دفع؟', 'شو علي فواتير؟', 'شو علي رسوم؟', 'شو علي مصاري؟', 'شو عليا فواتير؟']) {
    expect(suggest(finance).map(v => v.id)).toContain('pay')
  }
})

test('admin pending transactions questions route to staff instead of unknown fallback', () => {
  const adminContext: CampusContext = {
    name: 'المدير التجريبي',
    role: 'ADMIN',
    admin: true,
    programs: [],
    cards: [],
    staffSummary: 'ملخص إداري تجريبي',
    staffFacts: {
      requests: 'بانتظار الإدارة: 1 طلب التحاق، 1 إثبات دفع، 1 التماس إعادة فتح.',
      issues: 'ما في بلاغات أو طلبات مراجعة مفتوحة بالمقر حاليًا.',
      presence: 'الحاضرون خلال آخر ٣٥ ثانية 1 · منهم في التدريب 0',
    },
  }
  for (const question of ['شو المعاملات المعلقة عندي؟', 'شو المعاملات اللي لازم أخلصها اليوم؟', 'شو مهام اليوم؟']) {
    const reply = answerCampusQuestion({ desk: 'administration', question }, adminContext)
    expect(reply).not.toBeNull()
    expect(reply?.intent).toBe('staff')
    expect(reply?.desk).toBe('administration')
    expect(reply?.answer).not.toContain('ما طابقت سؤالك')
    expect(reply?.answer).toContain('بانتظار الإدارة')
  }
})

test('compound student replies never leave orphan numbered heading lines', () => {
  const studentContext: CampusContext = {
    name: 'طالبة تجريبية',
    role: 'STUDENT',
    programs: [{
      id: 'prog-1',
      title: 'برنامج الإدارة',
      state: 'active',
      lectures: true,
      studyMode: 'HUMAN_LECTURER',
      supervisor: null,
    }],
    cards: [
      {
        programId: 'prog-1',
        desk: 'academic-supervisor',
        title: 'برنامج الإدارة',
        label: 'تقدّمي في الوحدات',
        href: '/dashboard/program/prog-1',
        detail: 'أكملت 0 من 2 وحدة',
      },
      {
        programId: 'prog-1',
        desk: 'academic-supervisor',
        title: 'برنامج الإدارة',
        label: 'واجبات البرنامج',
        href: '/dashboard/program/prog-1?tab=assignments',
        detail: 'واجب 1 بانتظار التصحيح',
      },
    ],
  }
  const reply = answerCampusQuestion({ desk: 'reception', programId: 'prog-1', question: 'شو علي قراءة وواجبات وامتحانات؟' }, studentContext)
  expect(reply).not.toBeNull()
  const lines = reply!.answer.split('\n')
  const orphanHeading = /^[0-9٠-٩]+[)\.]\s*[^:]{1,40}:\s*$/
  for (const line of lines) {
    expect(orphanHeading.test(line)).toBe(false)
  }
})

import { expect, test } from 'bun:test'
import { answerCampusQuestion } from '../../src/lib/campus-talk'
import { suggest, visits } from '../../src/lib/campus-intents'
import type { CampusContext } from '../../src/lib/campus-context'

const context: CampusContext = {
  name: 'طالب تجريبي',
  programs: ['a', 'b'].map(id => ({ id, title: id, supervisor: null })),
  cards: [
    ...['a', 'b', undefined].map(programId => ({
      desk: 'finance-scholarships', label: 'مراجعة المنحة', programId,
      title: 'Grant ' + (programId ?? 'general'), detail: 'Review',
      href: programId ? '/apply?program=' + programId : '/apply',
    })),
    { desk: 'research', programId: 'researcher', title: 'Researcher', detail: 'Apply', label: 'فتح طلب الالتحاق', href: '/apply?program=researcher' },
    { desk: 'research', programId: 'a', title: 'Thesis A', detail: 'Draft', label: 'بحث التخرج', href: '/dashboard/program/a?tab=thesis' },
  ],
}

function ask(question: string, programId = 'a') {
  return answerCampusQuestion({ question, programId, desk: 'reception' }, context)!
}

test('a grant for a different programme is never an action or a fact for the selected one', () => {
  for (const id of ['a', 'b']) {
    const reply = ask('هل توجد منحة؟', id)
    expect(reply.answer).toContain('Grant general')
    expect(reply.answer).toContain('Grant ' + id)
    expect(reply.answer).not.toContain('Grant ' + (id === 'a' ? 'b' : 'a'))
    expect(reply.actions?.map(a => a.href)).toEqual(['/apply?program=' + id, '/apply'])
  }
})

test('researcher intake and a student thesis are separate actions', () => {
  expect(ask('بحث التخرج').actions?.map(a => a.href)).toEqual(['/dashboard/program/a?tab=thesis'])
  expect(ask('بحث التخرج', 'b').actions).toEqual([])
  expect(ask('اعتماد باحث').actions?.map(a => a.href)).toEqual(['/apply?program=researcher'])
})

test('spoken menu labels use the same destinations', () => {
  for (const visit of visits) expect(suggest(visit.label)[0]?.id).toBe(visit.id)
  expect(suggest('معادلة شهادتي')[0]?.id).toBe('register')
})

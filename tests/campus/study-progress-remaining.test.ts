import { expect, test } from 'bun:test'
import { studyFactsToTypedFacts, type CampusSemanticPlan, type CampusStudyRead } from '@/lib/campus-agent'

const progress: CampusSemanticPlan = { tools: [{ name: 'program.progress' }], excluded: [], strictSource: true }

test('official progress fact contains completed, total, percentage and remaining against the same full curriculum', () => {
  const read: CampusStudyRead = {
    status: 'ok', scope: 'program', truncated: false,
    programs: [{
      programTitle: 'برنامج أ', studyState: 'CURRENT',
      progress: { completed: 1, total: 7, percent: 14 },
      visibleUnits: { truncated: true, rows: [{ title: 'عنوان واحد ظاهر', semester: 1, complete: false }] },
    }],
  }
  const facts = studyFactsToTypedFacts(read, progress)
  expect(facts).toHaveLength(1)
  expect(facts[0].type).toBe('program_progress')
  expect(facts[0].source).toBe('official-study-record')
  expect(facts[0].value).toContain('أكملت 1 من 7 وحدة (14٪)')
  expect(facts[0].value).toContain('عدد الوحدات المتبقية في المنهج نفسه: 6')
  expect(facts[0].value).not.toContain('عنوان واحد ظاهر')
})

test('remaining is computed independently for each program and zero-length curricula', () => {
  const read: CampusStudyRead = {
    status: 'ok', scope: 'account', truncated: true,
    programs: [
      { programTitle: 'برنامج أ', studyState: 'CURRENT', progress: { completed: 2, total: 5, percent: 40 } },
      { programTitle: 'برنامج ب', studyState: 'GRADUATED', progress: { completed: 3, total: 3, percent: 100 } },
      { programTitle: 'برنامج ج', studyState: 'CURRENT', progress: { completed: 0, total: 0, percent: 0 } },
    ],
  }
  const facts = studyFactsToTypedFacts(read, progress)
  expect(facts[0].value).toContain('«برنامج أ»')
  expect(facts[0].value).toContain('عدد الوحدات المتبقية في المنهج نفسه: 3')
  expect(facts[1].value).toContain('«برنامج ب»')
  expect(facts[1].value).toContain('عدد الوحدات المتبقية في المنهج نفسه: 0')
  expect(facts[2].value).toContain('«برنامج ج»')
  expect(facts[2].value).toContain('عدد الوحدات المتبقية في المنهج نفسه: 0')
  expect(facts[3].value).toContain('هذه البرامج الظاهرة فقط')
})

test('remaining does not expand units listing, denied source or excluded progress', () => {
  const read: CampusStudyRead = {
    status: 'ok', scope: 'program', truncated: false,
    programs: [{ programTitle: 'برنامج أ', studyState: 'CURRENT',
      progress: { completed: 1, total: 7, percent: 14 }, visibleUnits: { truncated: false, rows: [] } }],
  }
  const units: CampusSemanticPlan = { tools: [{ name: 'program.units' }], excluded: [], strictSource: true }
  expect(studyFactsToTypedFacts(read, units).some(fact => fact.value.includes('عدد الوحدات المتبقية'))).toBe(false)
  expect(studyFactsToTypedFacts(read, { ...progress, excluded: ['program.progress'] })).toEqual([])
  const denied = studyFactsToTypedFacts({ status: 'not_accessible' }, progress)
  expect(denied[0].outcome).toBe('denied')
  expect(denied[0].value).not.toContain('عدد الوحدات المتبقية')
})

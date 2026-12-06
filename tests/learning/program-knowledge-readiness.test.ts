import { expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

const createdAt = new Date('2026-12-06T09:00:00Z')
const program = {
  id: 'readiness-fixture', titleAr: 'برنامج تجريبي', slug: 'readiness-fixture', category: 'DIPLOMA',
  semestersCount: 1, _count: { enrollments: 0, admissions: 0 }, units: [], assignments: [], programExams: [],
  books: [1, 2, 3].map(number => ({ id: 'book-' + number, title: 'QA Book ' + number, textContent: null, linkReadStatus: 'FAILED' })),
}
const legacyRow = (id: number, summary: string) => ({
  id: 'knowledge-' + id, bookId: 'book-1', book: { title: 'QA Book 1' }, semester: 1,
  title: 'تخطيط الموارد وتقدير الطاقة المتاحة', summary, kbVersion: 1, category: 'CONCEPT',
  importance: 1, keywords: '[]', createdAt, updatedAt: createdAt,
})
let bank = Array.from({ length: 10 }, (_, i) => legacyRow(i, ''))
const db = {
  program: { findUnique: async () => program },
  bookKnowledgeItem: {
    count: async () => bank.length,
    findMany: async (query: { where: { kbVersion: number | { not: number } } }) => typeof query.where.kbVersion === 'number' ? [] : bank,
  },
}
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({ requireAdmin: async () => ({ id: 'fixture', name: 'Fixture' }) }))
// The real diagnostics only reads settings. No provider operation is invoked.
const { GET } = await import('../../src/app/api/admin/program-readiness/route')
const read = async () => {
  const res = await GET(new NextRequest('http://localhost/api/admin/program-readiness?programId=' + program.id))
  expect(res.status).toBe(200)
  return (await res.json()).item
}

test('readiness distinguishes stored legacy entries from usable reader results', async () => {
  const damaged = await read()
  expect(damaged.counts).toMatchObject({ storedKnowledgeItems: 10, knowledgeItems: 0, booksWithKnowledge: 0, analyzedBooks: 0 })
  expect(damaged.checks).toMatchObject({ sourcesReady: false, knowledge: false })
  expect(damaged.sourceReadiness.books[0].knowledgeItems).toBe(0)
  bank = Array.from({ length: 3 }, (_, i) => legacyRow(i, 'يقارن تخطيط الموارد بين حجم الطلب والطاقة المتاحة قبل جدولة العمل. تتيح هذه المقارنة إعادة توزيع الأفراد والمعدات حسب الأولوية وتوضح أسباب الاختيار للفرق المعنية.'))
  const usable = await read()
  expect(usable.counts).toMatchObject({ storedKnowledgeItems: 3, knowledgeItems: 3, booksWithKnowledge: 1, analyzedBooks: 0 })
  expect(usable.checks).toMatchObject({ sourcesReady: true, knowledge: true })
  expect(usable.sourceReadiness.books[0].knowledgeItems).toBe(3)
})

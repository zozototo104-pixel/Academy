import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url && (new URL(url).hostname !== '127.0.0.1' || new URL(url).pathname !== '/flexible_ci')) {
  throw new Error('Dedicated local flexible_ci database required')
}
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const id = 'catalog-guard-' + crypto.randomUUID()
const safe = id + '-scoped'
const legacy = id + '-traditional'
const qaAdmin = { id: id + '-admin', role: 'ADMIN', name: 'QA Catalogue Administrator' }
let audits = 0
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({ requireAdmin: async () => qaAdmin }))
mock.module('@/lib/notify', () => ({ audit: async () => { audits++ } }))
const { GET, POST } = await import('@/app/api/admin/program-catalog/route')
const href = 'http://localhost/api/admin/program-catalog'
const pg = url ? test : test.skip
async function catalogue() {
  const r = await GET(new NextRequest(href))
  expect(r.status).toBe(200)
  const snapshot = await r.json()
  snapshot.programs = snapshot.programs.filter((p: { id: string }) => [safe, legacy].includes(p.id))
  return snapshot
}
const send = (catalog: unknown) => POST(new NextRequest(href, {
  method: 'POST', body: JSON.stringify({ confirmRestore: 'YES', catalog }),
}))

beforeAll(async () => {
  if (!url) return
  await db.user.create({ data: { ...qaAdmin, email: id + '@example.test', password: 'unusable-fixture' } })
  for (const programId of [safe, legacy]) {
    await db.program.create({ data: {
      id: programId, titleAr: 'عنوان للاختبار', slug: programId, description: 'Fixture', category: 'DIPLOMA', semestersCount: 1,
    } })
    await db.book.create({ data: {
      id: programId + '-book', programId, title: 'كتاب اختبار ورقم نسخة', data: 'UUE=',
      link: 'https://example.test/current', storageProvider: 'local', storageKey: 'qa/active',
      mimeType: 'application/pdf', fileName: 'book.pdf', textContent: 'نص الاستخراج الموافق للنسخة الحالية.',
      ...(programId === safe ? { progressiveSourceRevision: 'qa-source-revision', progressiveSourceKind: 'FILE' } : {}),
    } })
    await db.bookKnowledgeItem.create({ data: {
      id: programId + '-item', programId, bookId: programId + '-book', title: 'عنوان معرفة مرتبط بالمصدر',
      summary: 'ملخص محفوظ لمسار الاختبار.', excerpt: 'مقتطف ثابت للتدقيق.', sourceNote: 'QA source record',
    } })
  }
  await db.programLearningPlan.create({ data: { programId: safe, supervisorId: qaAdmin.id, progressiveMaterialsEnabled: true } })
  await db.learningMaterialMilestone.create({ data: {
    programId: safe, bookId: safe + '-book', title: 'مادة تجريبية مرتبطة', semester: 1, dueAt: new Date(), status: 'CONFIRMED', revision: 3,
  } })
})
afterAll(async () => {
  if (url) {
    await db.program.deleteMany({ where: { id: { in: [safe, legacy] } } })
    await db.user.deleteMany({ where: { id: qaAdmin.id } })
  }
  await db.$disconnect()
})

pg('catalogue replay preserves omitted bytes and extracts, but a scoped source or derivation cannot be replaced in bulk', async () => {
  const liveBook = () => db.book.findUniqueOrThrow({ where: { id: safe + '-book' } })
  const liveItem = () => db.bookKnowledgeItem.findUniqueOrThrow({ where: { id: safe + '-item' } })
  const original = await liveBook()
  const originalKnowledge = await liveItem()
  const originalLegacy = await db.book.findUniqueOrThrow({ where: { id: legacy + '-book' } })
  const light = await catalogue()
  const scoped = light.programs.find((p: { id: string }) => p.id === safe)
  expect(light.options).toMatchObject({ includeLargeText: false, includeLegacyData: false })
  expect(scoped.books[0]).toMatchObject({ data: null, textContent: null })
  scoped.books[0].description = 'نص وصفي جديد لا يغيّر المصدر'
  const replay = await send(light)
  expect(replay.status).toBe(200)
  expect(await liveBook()).toMatchObject({
    textContent: original.textContent, data: original.data, link: original.link,
    progressiveSourceRevision: original.progressiveSourceRevision, description: scoped.books[0].description,
  })
  expect(await liveItem()).toEqual(originalKnowledge)
  expect(audits).toBe(1)
  for (const target of ['book', 'item', 'move'] as const) {
    const draft = await catalogue()
    const scoped = draft.programs.find((p: { id: string }) => p.id === safe)
    const ordinary = draft.programs.find((p: { id: string }) => p.id === legacy)
    scoped.titleAr = 'عنوان لا يجوز تثبيته إذا تعذر الاستيراد'
    if (target === 'book') scoped.books[0].link = 'https://example.test/previous'
    if (target === 'item') scoped.knowledgeItems[0].summary = 'مقتطف يفترض أن يمر عبر مسار التحليل الصحيح فقط.'
    if (target === 'move') scoped.knowledgeItems[0].bookId = null
    ordinary.books[0].storageKey = 'qa/uncommitted'
    draft.programs = [ordinary, scoped]
    const result = await send(draft)
    expect(result.status).toBe(409)
    expect((await result.json()).error).toContain('تحديث مصدر الكتاب')
    expect((await db.program.findUniqueOrThrow({ where: { id: safe } })).titleAr).toBe('عنوان للاختبار')
    expect(await liveBook()).toMatchObject({ link: original.link, textContent: original.textContent, progressiveSourceRevision: original.progressiveSourceRevision })
    expect(await liveItem()).toEqual(originalKnowledge)
    expect((await db.book.findUniqueOrThrow({ where: { id: legacy + '-book' } })).storageKey).toBe(originalLegacy.storageKey)
    expect(await db.learningMaterialMilestone.findFirstOrThrow({ where: { bookId: safe + '-book' } })).toMatchObject({ revision: 3, status: 'CONFIRMED' })
  }
  expect(audits).toBe(1)
  const ordinary = await catalogue()
  ordinary.programs = ordinary.programs.filter((p: { id: string }) => p.id === legacy)
  ordinary.programs[0].books[0].link = 'https://example.test/traditional-update'
  ordinary.programs[0].knowledgeItems[0].summary = 'تعديل عادي يحافظ على مسار البرامج التقليدية.'
  expect((await send(ordinary)).status).toBe(200)
  expect((await db.book.findUniqueOrThrow({ where: { id: legacy + '-book' } })).link).toBe('https://example.test/traditional-update')
  expect((await db.bookKnowledgeItem.findUniqueOrThrow({ where: { id: legacy + '-item' } })).summary).toBe('تعديل عادي يحافظ على مسار البرامج التقليدية.')
  expect(audits).toBe(2)
})

pg('a source replacement committed while import waits cannot be overwritten by a stale catalogue', async () => {
  const draft = await catalogue()
  draft.programs = draft.programs.filter((p: { id: string }) => p.id === safe)
  const bookId = safe + '-book'
  const nextRevision = id + '-after-replacement'
  let release!: () => void, acquired!: () => void
  const acquiredLock = new Promise<void>(resolve => { acquired = resolve })
  const allowCommit = new Promise<void>(resolve => { release = resolve })
  const writer = db.$transaction(async tx => {
    await tx.book.update({ where: { id: bookId }, data: {
      storageKey: 'qa/new-source', textContent: 'نص مؤكد تم حفظه أثناء انتظار الاستيراد.',
      progressiveSourceRevision: nextRevision,
    } })
    acquired()
    await allowCommit
  })
  const savedAudits = audits
  await Promise.race([acquiredLock, writer])
  const stale = send(draft)
  try {
    await Promise.race([stale, new Promise(resolve => setTimeout(resolve, 25))])
  } finally {
    release()
    await writer
  }
  expect((await stale).status).toBe(409)
  expect(await db.book.findUniqueOrThrow({ where: { id: bookId } })).toMatchObject({
    storageKey: 'qa/new-source', textContent: 'نص مؤكد تم حفظه أثناء انتظار الاستيراد.',
    progressiveSourceRevision: nextRevision,
  })
  expect(audits).toBe(savedAudits)
})

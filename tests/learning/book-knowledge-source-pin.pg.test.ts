import { afterAll, afterEach, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import type { RawBookForHydration } from '@/lib/book-content'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url && (new URL(url).hostname !== '127.0.0.1' || new URL(url).pathname !== '/flexible_ci')) {
  throw new Error('Dedicated local flexible_ci database required')
}
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const pgTest = url ? test : test.skip
const tag = 'knowledge-pin-' + crypto.randomUUID()
const supervisorId = tag + '-supervisor'
const content = [
  'الفصل الأول: معايرة مقاييس الرصد البيئي',
  'تقاس نسبة الرطوبة اعتمادا على كتلة العينة قبل التجفيف وبعده. وتحدد المعايرة الدورية مقدار الانحراف الناتج عن دقة الميزان واختيار درجة الحرارة. تسجل القراءة بجوار الموضـع ووقت جمع العينة.',
  'يحدد مسار القياس على خريطة الموقع وتوضع المحطات على مسافات معلومة من المجرى. ويتيح هذا التوزيع مقارنة الفروق بين نقاط الرصد عند تغير خصائص التربة والغطاء النباتي.',
  'يحسب متوسط القراءات المستقلة بعد التحقق من التجانس. وتحتفظ سجلات الفريق بالقيم الأصلية حتى يستطيع مراجع آخر تتبع الخطوات ومعرفة أسباب استبعاد أي قيمة شاذة دون فقد البيانات.',
  'تحدد حدود عدم اليقين وفق حساسية الجهاز وعدد مرات القياس. وتفسر الفروق بربطها بنوع التربة والسياق المكاني بدلا من تعميم نتيجة نقطة رصد واحدة على المشروع بأكمله.',
  'تستخدم العينة الشاهدة لمراجعة سلامة إجراءات القياس. ويكتب الفريق بياناتها في دفتر منفصل عن العينات المدروسة حتى يظل التقييم قابلا للإعادة في دراسة مستقلة لاحقة.',
  'توضع خطة للتحقق من القراءات الميدانية بمقارنتها مع أجهزة المعمل. وتضمن المقارنة تحديد الطرف الذي يحتاج إلى إعادة المعايرة قبل بناء توصية على تغير لم تؤكده القياسات.',
  'تفرق إجراءات مراقبة الجودة بين أخطاء أخذ العينة وأخطاء إدخال السجل. وفي الحالة الثانية تقارن البيانات الرقمية بنسخة دفتر الميدان الموقعة دون حذف القراءة أو تعديل ترتيبها.',
].join('\n\n')
const output = JSON.stringify([{
  category: 'METHOD', title: 'حساب الانحراف ومعايرة أجهزة قياس الرطوبة',
  summary: 'تقارن قراءة الجهاز بعينة شاهدة معلومة، ثم يوثق التفاوت ويحفظ سجل الظروف المتزامنة كي يمكن إعادة القياس بصورة مستقلة.',
  excerpt: 'تحدد المعايرة الدورية مقدار الانحراف الناتج عن دقة الميزان واختيار درجة الحرارة.',
  keywords: ['معايرة', 'رطوبة', 'عينة شاهدة'], importance: 80,
}])
let onHydrate: (() => Promise<void>) | undefined
let onProvider: (() => Promise<void>) | undefined
let providerCalls = 0
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/book-content', () => ({
  hydrateBookContentForExam: async (book: RawBookForHydration) => {
    await onHydrate?.()
    return { ...book, textContent: content, shouldPersistText: true, contentQuality: 'FILE_EXTRACTED', sourceNote: 'QA document' }
  },
}))
mock.module('@/lib/storage', () => ({
  deleteStoredFile: async () => true,
  getFileBufferFromStorageOrBase64: async () => { throw Error('Unexpected file provider in isolated test') },
}))
mock.module('@/lib/ai-stage-runner', () => ({
  prepareStageRun: async () => { throw Error('Unexpected rescue provider in isolated test') },
}))
mock.module('@/lib/gemini', () => ({
  geminiCompleteJson: async () => { throw Error('Unexpected secondary provider in isolated test') },
  geminiVisionJson: async () => { throw Error('Unexpected vision provider in isolated test') },
}))
mock.module('@/lib/text-ai', () => ({
  isTextAiAutoModeEnabled: async () => false,
  textAiCompleteJson: async () => { providerCalls++; await onProvider?.(); return output },
}))

const { rebuildKnowledgeForBook } = await import('@/lib/knowledge-bank')
const { BookKnowledgeSourceChanged } = await import('@/lib/book-knowledge-source-pin')
const { prepareBookSourceUpdate } = await import('@/lib/book-source-revision')
const { assertCurrentBookKnowledgeSources, currentBookChunkSource, currentBookKnowledgeForStudy, currentScopedUnitKnowledgeIds } = await import('@/lib/book-knowledge-source-scope')
async function makeBook(label: string, progressive = true) {
  const id = tag + '-' + label
  const programId = id + '-p'
  await db.program.create({ data: { id: programId, slug: programId, titleAr: 'برنامج تجريبي', description: 'QA', category: 'DIPLOMA', price: 1, semestersCount: 1 } })
  if (progressive) await db.programLearningPlan.create({ data: { programId, supervisorId, progressiveMaterialsEnabled: true } })
  const book = await db.book.create({ data: { id, programId, title: 'كتاب القياس البيئي', storageKey: 'qa/' + label, mimeType: 'application/pdf', fileName: 'qa.pdf' } })
  return book
}

beforeAll(async () => {
  if (url) await db.user.create({ data: { id: supervisorId, email: supervisorId + '@example.test', name: 'QA Supervisor', role: 'SUPERVISOR', password: 'unusable-test-password' } })
})
afterEach(() => { onHydrate = undefined; onProvider = undefined; providerCalls = 0 })
afterAll(async () => {
  if (url) {
    await db.program.deleteMany({ where: { id: { startsWith: tag } } })
    await db.user.deleteMany({ where: { id: supervisorId } })
  }
  await db.$disconnect()
})

pgTest('rebuilding a progressive book cannot replace current text with an extraction from the previous file', async () => {
  const old = await makeBook('hydrate')
  onHydrate = async () => {
    await db.book.update({ where: { id: old.id }, data: { storageKey: 'qa/new', textContent: 'النص المسجل للملف الجديد' } })
  }
  await expect(rebuildKnowledgeForBook(old.id, { strictFullRead: true })).rejects.toBeInstanceOf(BookKnowledgeSourceChanged)
  expect(providerCalls).toBe(0)
  expect((await db.book.findUniqueOrThrow({ where: { id: old.id } })).textContent).toBe('النص المسجل للملف الجديد')
  expect(await db.bookKnowledgeItem.count({ where: { bookId: old.id } })).toBe(0)
})

pgTest('delayed knowledge from a progressive book is not saved after its link changes', async () => {
  const link = await makeBook('analyze')
  await db.book.update({ where: { id: link.id }, data: { link: 'https://example.test/qa-one' } })
  onProvider = async () => {
    await db.book.update({ where: { id: link.id }, data: { link: 'https://example.test/qa-two', textContent: 'النص المسجل للرابط الجديد' } })
  }
  await expect(rebuildKnowledgeForBook(link.id, { strictFullRead: true })).rejects.toBeInstanceOf(BookKnowledgeSourceChanged)
  expect(providerCalls).toBe(1)
  expect((await db.book.findUniqueOrThrow({ where: { id: link.id } })).textContent).toBe('النص المسجل للرابط الجديد')
  expect(await db.bookKnowledgeItem.count({ where: { bookId: link.id } })).toBe(0)
})

pgTest('unchanged progressive and traditional books still persist and build normally', async () => {
  for (const progressive of [true, false]) {
    const original = await makeBook(progressive ? 'current' : 'traditional', progressive)
    const result = await rebuildKnowledgeForBook(original.id, { strictFullRead: true })
    expect(result.inserted).toBe(1)
    expect(await db.bookKnowledgeItem.count({ where: { bookId: original.id } })).toBe(1)
    expect((await db.book.findUniqueOrThrow({ where: { id: original.id } })).textContent).toContain('تقاس نسبة الرطوبة')
  }
  expect(providerCalls).toBe(2)
})

pgTest('completed old-source units neither skip nor overwrite a rebuild for the new source', async () => {
  const seed = await makeBook('two-revisions')
  const first = 'qa-first-' + seed.id
  await db.book.update({ where: { id: seed.id }, data: { progressiveSourceRevision: first, progressiveSourceKind: 'FILE' } })
  expect((await rebuildKnowledgeForBook(seed.id, { strictFullRead: true })).inserted).toBe(1)
  const prior = await db.bookKnowledgeItem.findFirstOrThrow({ where: { bookId: seed.id } })
  expect(prior.progressiveSourceRevision).toBe(first)
  expect(prior.kbVersion).toBe(1)
  expect(prior.sourceNote).toContain('[unitKey:')

  // A different source can contain the same lesson and therefore share the
  // unit's content fingerprint. Only the exact active source may resume it.
  const chunk = await db.bookChunk.create({ data: {
    bookId: seed.id, programId: seed.programId, index: 0, pageStart: 1, pageEnd: 1,
    text: 'نص اصطناعي من الملف السابق', charCount: 23, textProvenance: 'NATIVE_TEXT', contentHash: 'qa-hash',
  } })
  const v2 = await db.bookKnowledgeItem.create({ data: {
    bookId: seed.id, programId: seed.programId, title: 'عينة معرفة من الملف السابق',
    summary: 'اختبار النص السابق فقط', kbVersion: 2, chunkId: chunk.id,
  } })
  const historicalQuestion = await db.questionBankItem.create({ data: {
    programId: seed.programId, bookId: seed.id, knowledgeItemId: v2.id, type: 'TF',
    text: 'سؤال تجريبي محفوظ قبل تبديل المصدر', status: 'APPROVED',
  } })
  const saveCandidate = (knowledgeItemId: string) => db.$transaction(async tx => {
    const ref = { knowledgeItemId, bookId: seed.id }
    await assertCurrentBookKnowledgeSources(tx, seed.programId, [ref])
    return tx.questionBankItem.create({data:{...ref,programId:seed.programId,type:'TF',text:'سؤال تجريبي جديد'}})
  })
  const outlineUnit = await db.unit.create({ data: {
    programId: seed.programId, sourceBookId: seed.id, chunkStartIndex: 0, chunkEndIndex: 0, order: 1,
    title: 'وحدة لاختبار بنك الأسئلة', content: '[]',
  } })
  const untracked = await makeBook('traditional-bank-project', false)
  const legacyUnit = await db.unit.create({data:{
    programId:untracked.programId,sourceBookId:untracked.id,chunkStartIndex:0,chunkEndIndex:0,order:1,
    title:'وحدة تقليدية للاختبار',content:'[]',
  }})
  expect(await currentScopedUnitKnowledgeIds(db, untracked.programId, legacyUnit.id)).toBeNull()
  expect(await currentScopedUnitKnowledgeIds(db, seed.programId, outlineUnit.id)).toEqual([v2.id])
  const visible = () => db.bookKnowledgeItem.findMany({ where: { bookId: seed.id, AND: [currentBookKnowledgeForStudy] } })
  const visibleChunks = () => db.bookChunk.count({ where: { bookId: seed.id, book: currentBookChunkSource } })
  expect((await visible()).map(x => x.id).sort()).toEqual([prior.id, v2.id].sort())
  expect(await visibleChunks()).toBe(1)
  const latest = await db.book.findUniqueOrThrow({ where: { id: seed.id } })
  const changed = await db.$transaction(async tx => {
    const data = await prepareBookSourceUpdate(tx, latest, { id: supervisorId, name: 'QA Supervisor' }, {
      changed: true, replacingFile: false, kind: 'LINK', extractedText: null,
    })
    return tx.book.update({ where: { id: seed.id }, data: { ...data, link: 'https://example.test/qa-current-link' } })
  })
  const second = changed.progressiveSourceRevision
  if (!second) throw new Error('Missing second scoped source revision')
  expect(await visible()).toHaveLength(0)
  expect(await visibleChunks()).toBe(0)
  expect(await db.$transaction(tx => currentScopedUnitKnowledgeIds(tx, seed.programId, outlineUnit.id, true))).toEqual([])
  for (const source of [prior, v2]) await expect(saveCandidate(source.id)).rejects.toBeInstanceOf(BookKnowledgeSourceChanged)
  expect(await db.questionBankItem.count({where:{programId:seed.programId}})).toBe(1)

  expect((await rebuildKnowledgeForBook(seed.id, { strictFullRead: true })).inserted).toBe(1)
  const current = await db.bookKnowledgeItem.findFirstOrThrow({ where: { bookId: seed.id, progressiveSourceRevision: second } })
  expect(current.id).not.toBe(prior.id)
  expect(current.sourceNote).toBe(prior.sourceNote)
  const historic = await db.bookKnowledgeItem.findUniqueOrThrow({ where: { id: prior.id } })
  expect(historic.updatedAt.getTime()).toBeGreaterThanOrEqual(prior.updatedAt.getTime())
  expect({ ...historic, updatedAt: prior.updatedAt }).toEqual({ ...prior, progressiveArchivedByRevision: second })
  expect((await visible()).map(x => x.id)).toEqual([current.id])
  expect(await saveCandidate(current.id)).toMatchObject({knowledgeItemId:current.id,status:'PENDING_REVIEW'})
  expect(await db.questionBankItem.findUnique({where:{id:historicalQuestion.id}})).toEqual(historicalQuestion)

  expect((await rebuildKnowledgeForBook(seed.id, { strictFullRead: true })).inserted).toBe(0)
  expect(await db.bookKnowledgeItem.count({ where: { bookId: seed.id } })).toBe(3)
  expect(await db.bookKnowledgeItem.findUnique({ where: { id: v2.id } })).toEqual(v2)
  expect(await db.bookChunk.findUnique({ where: { id: chunk.id } })).toEqual(chunk)
  expect(providerCalls).toBe(2)
})

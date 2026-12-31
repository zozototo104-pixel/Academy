import { describe, expect, test } from 'bun:test'
import { selectCampusSharedUnderstanding } from '@/lib/campus-shared-understanding'

// مفتاح خارج العقد لا يعني أن المعنى الصحيح للبنود الأخرى يُرفض: يُعزل البند
// غير القابل للتحويل كما هو (بلا إسقاط حقوله ولا تخمين) وتبقى البنود المستقلة.
const completeWith = (decisions: unknown) => async () =>
  JSON.stringify({ mode: 'tools', decisions })
const pool = [
  { index: 1, operationText: 'شو الواجبات اللي عليّ؟' },
  { index: 2, operationText: 'شو وضع فاتورتي؟' },
]
const valid = { index: 2, polarity: 'positive', owner: 'self', scope: 'account', service: 'finance.invoices', confidence: 0.9, parameters: { field: 'current_invoice' } }
const withUnknownKey = { index: 1, polarity: 'positive', owner: 'self', scope: 'account', service: 'assignments.list', confidence: 0.9, student: 'S-1' }

describe('عزل بند غير قابل للتحويل دون إهدار البنود الصحيحة', () => {
  test('بند بمفتاح خارج العقد يُعزل وتبقى القراءة الصحيحة المستقلة', async () => {
    const result = await selectCampusSharedUnderstanding(pool, 'STUDENT', completeWith([withUnknownKey, valid]))
    expect(result.selections.get(2)).toBe('finance.invoices')
    expect(result.selections.has(1)).toBe(false)
    // الشرط ٤: أثر مرئي — المعزول يبقى بندًا محظور استيضاحًا بنصه وفهرسه وبلا حمولة تنفيذ
    const isolated = result.clauseDecisions.find(c => c.index === 1)
    expect(isolated?.blocked).toBe('clarify')
    expect(isolated?.action).toBeUndefined()
    expect(isolated?.service).toBeUndefined()
    expect(isolated?.text).toBe(pool[0].operationText)
  })
  test('بند وحيد بمفتاح خارج العقد يبقى مرفوضًا (لا إسقاط ولا تخمين)', async () => {
    const result = await selectCampusSharedUnderstanding([pool[0]], 'STUDENT', completeWith([{ ...withUnknownKey, index: 1 }]))
    expect(result.selections.size).toBe(0)
  })
  test('كل البنود بمفاتيح خارج العقد تبقى مرفوضة كاملة', async () => {
    const result = await selectCampusSharedUnderstanding(pool, 'STUDENT', completeWith([withUnknownKey, { ...valid, reason: 'note' }]))
    expect(result.selections.size).toBe(0)
  })
  test('بند سليم لا يتأثر بجاره غير القابل للتحويل ولا يُنسب إليه', async () => {
    const result = await selectCampusSharedUnderstanding(pool, 'STUDENT', completeWith([valid, { ...withUnknownKey }]))
    expect(result.selections.get(2)).toBe('finance.invoices')
    expect(result.selections.has(1)).toBe(false)
    expect(result.clauseDecisions.find(c => c.index === 1)?.blocked).toBe('clarify')
    expect(result.clauseDecisions.find(c => c.index === 1)?.action).toBeUndefined()
  })
})

test('تعارض عائلة alias بجانب معطوب مجهول مرسّى يرفض الدور كله ولا يُعزل', async () => {
  // ثلاثة بنود مرسّية مستقلة: نظيف، وتعارض alias، ومجهول. لو مرّ التعارض إلى
  // منطق العزل لقرأ النظيف؛ الحارس يرفض الدور كله لأن تعارض العائلة دلالي.
  const t1 = pool[0].operationText, t2 = pool[1].operationText
  const q3 = 'شو وضع مكتبتي؟'
  const pool3 = [...pool, { index: 3, operationText: q3 }]
  const question = `${t1} ${t2} ${q3}`
  const aliasConflict = { index: 1, text: t1, polarity: 'positive', owner: 'self', scope: 'account', service: 'assignments.list', confidence: 0.9, fields: 'x', counterScopes: { a: 'b' } }
  const unknown = { index: 3, text: q3, polarity: 'positive', owner: 'self', scope: 'account', service: 'library.search', confidence: 0.9, student: 'S-1' }
  const result = await selectCampusSharedUnderstanding(pool3, 'STUDENT', completeWith([{ ...valid, text: t2 }, aliasConflict, unknown]), Date.now() + 5000, undefined, { question })
  expect(result.failureReason).toBe('understanding_invalid')
  expect(result.selections.size).toBe(0)
  expect(result.clauseDecisions.length).toBe(0)
})

test('بند غير كائني يُرفض قبل تفتيش المفاتيح ولا يُعزل', async () => {
  const result = await selectCampusSharedUnderstanding(pool, 'STUDENT', completeWith([valid, 'بند نصي']))
  expect(result.failureReason).toBe('understanding_invalid')
  expect(result.selections.size).toBe(0)
})

// النفي/الشرط الحاكم عبر بند معطوب: البادئة الحاكمة لا تظهر في بادئة البند
// النظيف لأنها تنتهي قبل بدايته، فيجب فحص المقطع الحاكم كاملًا.
const negPool = [
  { index: 1, operationText: 'ما بدي تعرض واجباتي' },
  { index: 2, operationText: 'فاتورتي' },
]
const negQuestion = 'ما بدي تعرض واجباتي وفاتورتي'
const negClean = { index: 2, text: 'فاتورتي', owner: 'self', scope: 'account', polarity: 'positive', service: 'finance.invoices', confidence: 0.9, parameters: { field: 'current_invoice' } }
const negBad = { index: 1, text: 'ما بدي تعرض واجباتي', owner: 'self', scope: 'account', polarity: 'positive', service: 'assignments.list', confidence: 0.9, student: 'S-1' }

const runOn = (pool: typeof negPool, question: string, decisions: unknown[]) =>
  selectCampusSharedUnderstanding(pool, 'STUDENT', completeWith(decisions), Date.now() + 5000, undefined, { question })

test('نفي حاكم عبر بند معطوب: صفر قراءة نظيفة ورفض كلي', async () => {
  const r = await runOn(negPool, negQuestion, [negBad, negClean])
  expect(r.selections.size).toBe(0)
  expect(r.failureReason).toBe('understanding_invalid')
})

test('شرط حاكم عبر بند معطوب: صفر قراءة نظيفة ورفض كلي', async () => {
  const condPool = [
    { index: 1, operationText: 'إذا كان عندي واجبات' },
    { index: 2, operationText: 'فاتورتي' },
  ]
  const condQuestion = 'إذا كان عندي واجبات وفاتورتي'
  const condBad = { index: 1, text: 'إذا كان عندي واجبات', owner: 'self', scope: 'account', polarity: 'positive', service: 'assignments.list', confidence: 0.9, student: 'S-1' }
  const r = await runOn(condPool, condQuestion, [condBad, negClean])
  expect(r.selections.size).toBe(0)
  expect(r.failureReason).toBe('understanding_invalid')
})

test('ضابط إيجابي مستقل: مركّب سليم بلا نفي يقرأ النظيف', async () => {
  const plainPool = [
    { index: 1, operationText: 'كم واجب عليّ' },
    { index: 2, operationText: 'فاتورتي' },
  ]
  const plainQuestion = 'كم واجب عليّ وفاتورتي'
  const plainBad = { index: 1, text: 'كم واجب عليّ', owner: 'self', scope: 'account', polarity: 'positive', service: 'assignments.list', confidence: 0.9, student: 'S-1' }
  const r = await runOn(plainPool, plainQuestion, [plainBad, negClean])
  expect(r.selections.get(2)).toBe('finance.invoices')
  expect(r.clauseDecisions.find(c => c.index === 1)?.blocked).toBe('clarify')
})

test('نفي مقصوص قبل البند المعطوب يبقى حاكمًا على النظيف', async () => {
  // المعطوب نصه «تعرض واجباتي» فقط، والنفي «ما بدي» قبله: المقطع الحاكم يجب
  // أن يبدأ من حد الجملة لا من بداية امتداد المعطوب.
  const pool = [
    { index: 1, operationText: 'تعرض واجباتي' },
    { index: 2, operationText: 'فاتورتي' },
  ]
  const question = 'ما بدي تعرض واجباتي وفاتورتي'
  const bad = { index: 1, text: 'تعرض واجباتي', owner: 'self', scope: 'account', polarity: 'positive', service: 'assignments.list', confidence: 0.9, student: 'S-1' }
  const r = await selectCampusSharedUnderstanding(pool, 'STUDENT', completeWith([bad, negClean]), Date.now() + 5000, undefined, { question })
  expect(r.selections.size).toBe(0)
  expect(r.failureReason).toBe('understanding_invalid')
})

test('شرط حاكم على خدمة نظيفة عبر بند معطوب يُرفض ولو كان الشرط لفعل', async () => {
  const pool = [
    { index: 1, operationText: 'اعرض محاضراتي' },
    { index: 2, operationText: 'فاتورتي' },
  ]
  const question = 'إذا صار عندك خبر اعرض محاضراتي وفاتورتي'
  const bad = { index: 1, text: 'اعرض محاضراتي', owner: 'self', scope: 'account', polarity: 'positive', service: 'lectures.schedule', confidence: 0.9, student: 'S-1' }
  const r = await selectCampusSharedUnderstanding(pool, 'STUDENT', completeWith([bad, negClean]), Date.now() + 5000, undefined, { question })
  expect(r.selections.size).toBe(0)
  expect(r.failureReason).toBe('understanding_invalid')
})

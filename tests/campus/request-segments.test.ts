import { expect, test } from 'bun:test'
import { campusRequestPlan, campusRequestSegments } from '../../src/lib/campus-request-plan'

const shape = (q: string, previous?: string) =>
  campusRequestSegments(q, previous).segments.map(s =>
    [s.index, s.state, s.operation ?? s.exclusions?.map(x => x.operation ?? x.topic).join('+') ?? '-'])

test('nominal second requests resolve in either order with positions and evidence', () => {
  for (const q of ['بدي كشف درجاتي وخطة تدريبي', 'خطة تدريبي وكشف درجاتي']) {
    const { segments, complete } = campusRequestSegments(q)
    expect(complete, q).toBeTrue()
    expect(segments.map(s => s.operation), q).toEqual(
      q.startsWith('بدي') ? ['transcript', 'plan'] : ['plan', 'transcript'])
    expect(segments[0].start, q).toBe(0)
    expect(segments[1].start, q).toBeGreaterThan(segments[0].end)
    expect(segments.every(s => s.evidence.length > 0), q).toBeTrue()
  }
  expect(shape('كشف درجاتي وخطة دراستي')).toEqual(
    [[0, 'resolved', 'transcript'], [1, 'resolved', 'progress']])
})

test('an attached ambiguous clause clarifies at its own position, never vanishes', () => {
  expect(shape('كم قيمة فاتورتي والموضوع الثاني؟')).toEqual(
    [[0, 'resolved', 'invoice'], [1, 'clarify', '-']])
  expect(shape('الموضوع الثاني وفاتورتي كم')).toEqual(
    [[0, 'clarify', '-'], [1, 'resolved', 'invoice']])
  expect(campusRequestSegments('كم قيمة فاتورتي والموضوع الثاني؟').complete).toBeFalse()
})

test('two ambiguous clauses each clarify; no whole-desk fallback segment', () => {
  expect(shape('شو الموضوع الثاني؟ وشو الموضوع الثالث؟')).toEqual(
    [[0, 'clarify', '-'], [1, 'clarify', '-']])
  expect(shape('الموضوع الثاني والموضوع الثالث')).toEqual(
    [[0, 'clarify', '-'], [1, 'clarify', '-']])
})

test('negation excludes the operation, not the domain, and stays out of reading', () => {
  expect(shape('بدي إعفائي بلا عروض المنح')).toEqual(
    [[0, 'resolved', 'status'], [1, 'excluded', 'offers']])
  expect(shape('كم فاتورتي بلا اقساط')).toEqual(
    [[0, 'resolved', 'invoice'], [1, 'excluded', 'installments']])
  expect(campusRequestSegments('كم فاتورتي بلا اقساط').complete).toBeTrue()
})

test('repeated identical requests keep both positions; partial match clarifies', () => {
  expect(shape('فاتورتي كم وفاتورتي كم')).toEqual(
    [[0, 'resolved', 'invoice'], [1, 'resolved', 'invoice']])
  const partial = campusRequestSegments('فاتورة امتحاني كم')
  expect(partial.segments.map(s => s.state)).toEqual(['clarify'])
  expect(partial.segments[0].evidence).toContain('unsupported-domain')
  expect(partial.complete).toBeFalse()
})

test('a bare follow-up inherits only a unique previous topic', () => {
  const inherited = campusRequestSegments('شو صار فيها؟',
    'التذكرة اللي فتحتها مبارح شو صار فيها؟')
  expect(inherited.complete).toBeTrue()
  expect(inherited.segments[0]).toMatchObject(
    { state: 'resolved', operation: 'status', relation: 'previous-topic' })
  const ambiguous = campusRequestSegments('شو صار فيها؟',
    'فاتورتي كم ووثائقي ناقصة؟')
  expect(ambiguous.segments.every(s => s.state === 'clarify')).toBeTrue()
})

test('official program names are protected from splitting', () => {
  const q = 'شو فاتورتي في برنامج إدارة المشاريع والقيادة'
  const { segments, complete } = campusRequestSegments(q, undefined,
    { protectedNames: ['برنامج إدارة المشاريع والقيادة'] })
  expect(complete).toBeTrue()
  expect(segments).toHaveLength(1)
  expect(segments[0]).toMatchObject({ state: 'resolved', operation: 'invoice' })
  expect(segments[0].evidence).toContain('protected-name')
  // Same protection by explicit normalized span.
  const bySpan = campusRequestSegments(q, undefined,
    { protectedSpans: [{ start: 13, end: 44 }] })
  expect(bySpan.segments).toHaveLength(1)
})

test('negation scope continues until a clear positive transition', () => {
  expect(shape('ما بدي القسط والفاتورة')).toEqual(
    [[0, 'excluded', 'installments'], [1, 'excluded', 'invoice']])
  expect(shape('ما بدي تقسيط بدي فاتورتي')).toEqual(
    [[0, 'excluded', 'installments'], [1, 'resolved', 'invoice']])
  expect(shape('ما بدي القسط والفاتورة، كم إعفائي؟')).toEqual(
    [[0, 'excluded', 'installments'], [1, 'excluded', 'invoice'],
     [2, 'resolved', 'status']])
  expect(campusRequestSegments('ما بدي القسط والفاتورة').complete).toBeTrue()
})

test('unresolved compound is its own state; server resolver splits it', () => {
  const bare = campusRequestSegments('شو امتحاناتي وواجباتي')
  expect(bare.complete).toBeFalse()
  expect(bare.segments.map(s => s.state)).toEqual(['compound-clarify'])
  expect(bare.segments[0].evidence).toContain('compound-unresolved')
  // Operations come from the server's current official tools, injected
  // here — the planner grows no per-question dictionary.
  const resolveOperation = (clause: string) =>
    /امتحاناتي/.test(clause) ? { topic: 'exams', operation: 'exams.status' }
    : /واجباتي/.test(clause) ? { topic: 'assignments', operation: 'assignments.status' }
    : /مكتبتي/.test(clause) ? { topic: 'library', operation: 'library.status' }
    : /شهادتي/.test(clause) ? { topic: 'certificates', operation: 'certificates.status' }
    : undefined
  const resolved = campusRequestSegments('شو امتحاناتي وواجباتي', undefined,
    { resolveOperation })
  expect(resolved.complete).toBeTrue()
  expect(resolved.segments.map(s => [s.state, s.operation])).toEqual(
    [['resolved', 'exams.status'], ['resolved', 'assignments.status']])
  const other = campusRequestSegments('مكتبتي وشهادتي', undefined,
    { resolveOperation })
  expect(other.segments.map(s => s.operation)).toEqual(
    ['library.status', 'certificates.status'])
})

const serverResolver = (clause: string) =>
  /امتحان/.test(clause) ? { topic: 'exams', operation: 'exams.status' }
  : /واجب/.test(clause) ? { topic: 'assignments', operation: 'assignments.status' }
  : /شهاد/.test(clause) ? { topic: 'certificates', operation: 'certificates.status' }
  : undefined

test('protected name span is stripped from operation text, kept for target', () => {
  // A domain word inside the official name creates no intent.
  const named = campusRequestSegments(
    'فاتورتي في برنامج التدريب والقيادة', undefined,
    { protectedNames: ['برنامج التدريب والقيادة'], resolveOperation: serverResolver })
  expect(named.segments).toHaveLength(1)
  expect(named.segments[0]).toMatchObject({ state: 'resolved', operation: 'invoice' })
  // The resolver's operation text has the name removed whole; the
  // target text is the true normalized clause, name literal, no mask.
  const calls: [string, string][] = []
  const resolved = campusRequestSegments(
    'امتحاناتي في برنامج التدريب والقيادة', undefined,
    { protectedNames: ['برنامج التدريب والقيادة'],
      resolveOperation: (clause, target) => {
        calls.push([clause, target]); return serverResolver(clause) } })
  expect(resolved.segments[0]).toMatchObject(
    { state: 'resolved', operation: 'exams.status' })
  expect(calls.length).toBeGreaterThan(0)
  for (const [clause, target] of calls) {
    expect(clause).not.toContain('التدريب')
    expect(target).toContain('برنامج التدريب والقياده')
    expect(target).not.toContain('\uE000')
  }
})

test('expanded negation and unresolved refusal delegate zero reads', () => {
  for (const q of ['ما بدي امتحاناتي وواجباتي', 'بدون امتحانات وواجبات']) {
    const { segments, complete } = campusRequestSegments(q, undefined,
      { resolveOperation: serverResolver })
    expect(complete, q).toBeTrue()
    expect(segments.map(s => s.state), q).toEqual(['excluded', 'excluded'])
    expect(segments.every(s => s.operation === undefined), q).toBeTrue()
  }
  // refusal-unresolved keeps the negation scope open over its bare
  // continuation; a clear interrogative after it is positive again.
  expect(shape('ما بدي هالشي وفاتورتي')).toEqual(
    [[0, 'clarify', '-'], [1, 'excluded', 'invoice']])
  expect(shape('ما بدي هالشي، كم فاتورتي؟')).toEqual(
    [[0, 'clarify', '-'], [1, 'resolved', 'invoice']])
})

test('external resolver gets the partial-match guard and closed codes', () => {
  const partial = campusRequestSegments('امتحاناتي مع شهادتي', undefined,
    { resolveOperation: serverResolver })
  expect(partial.segments.map(s => s.state)).toEqual(['clarify'])
  expect(partial.segments[0].evidence)
    .toContain('unsupported-domain:certificates')
  expect(partial.complete).toBeFalse()
  // Free-text operation/evidence codes fail closed, never resolve.
  for (const bad of [
    { topic: 'exams', operation: 'exams.status', evidence: 'نص حر' },
    { operation: 'exams status now' },
  ]) {
    const r = campusRequestSegments('امتحاناتي', undefined,
      { resolveOperation: () => bad })
    expect(r.segments[0].state).toBe('clarify')
    expect(r.segments[0].evidence).toContain('invalid-operation-code')
  }
})

test('nominal hints never change the established request plan', () => {
  const fees = campusRequestPlan('شو رسوم البرنامج التدريبي؟')
  expect(fees.clauses).toEqual([])
  expect(fees.complete).toBeFalse()
  expect(campusRequestSegments('شو رسوم البرنامج التدريبي؟')
    .segments[0].state).toBe('clarify')
  // The nominal hint is segment-only: the old plan sees no clause.
  expect(campusRequestPlan('خطة تدريبي').clauses).toEqual([])
})

test('style-only modifiers do not invent another semantic request or swallow real follow-ups',()=>{
  for(const question of ['كم مبلغ فاتورتي','شو منحتي','شو صار بوثائقي']){
    const baseline=campusRequestSegments(question)
    for(const suffix of ['بدون تفاصيل ثانية','من دون تفاصيل زيادة','بلا تفاصيل أخرى','بالضبط','بالتحديد','بدقة','وباختصار','بالمختصر','ببساطة','لو سمحت','إذا سمحت','من فضلك']){
      const plan=campusRequestSegments(question+'، '+suffix+'؟')
      expect(plan.segments.map(s=>[s.state,s.operation]),question+' '+suffix).toEqual(baseline.segments.map(s=>[s.state,s.operation]))
      expect(plan.complete).toBe(baseline.complete)
      expect(plan.segments[0].evidence).toContain('style-suffix')
    }
  }
  expect(campusRequestSegments('كم فاتورتي، بدون تفاصيل ثانية، والموضوع الثاني؟').segments.map(s=>s.state)).toEqual(['resolved','clarify'])
  expect(campusRequestSegments('لو سمحت').segments.map(s=>s.state)).toEqual(['clarify'])
  expect(campusRequestSegments('كم فاتورتي، لو سمحت، كم قيمة إعفائي؟').segments.map(s=>s.state)).toEqual(['resolved','resolved'])
})

test('negation scope spans a disjunction while compound politeness does not become a request',()=>{
  for(const [negative,positive] of [
    ['من دون فاتورة أو قسط، مش طالب الكشف المالي','شو صار بقبولي'],
    ['بلا منح أو فواتير','شو وضع وثائقي'],
    ['لا أريد القسط أو فاتورتي','كم قيمة منحتي'],
  ]){
    const neg=campusRequestSegments(negative)
    expect(neg.complete,negative).toBeTrue()
    expect(neg.segments.every(s=>s.state==='excluded'),negative).toBeTrue()
    const mixed=campusRequestSegments(negative+'، بس '+positive)
    expect(mixed.segments.slice(0,-1).every(s=>s.state==='excluded'),negative).toBeTrue()
    expect(mixed.segments.at(-1)?.state,positive).toBe('resolved')
  }
  for(const q of ['كم قيمة فاتورتي','شو وضع وثائقي','شو منحتي']){
    const baseline=campusRequestSegments(q)
    for(const adjunct of ['بشكل مختصر لو تكرمت','لو تكرمت بشكل مبسط','بدقة من فضلك','باختصار إذا سمحت']){
      const actual=campusRequestSegments(q+'، '+adjunct+'؟')
      expect(actual.segments.map(s=>[s.state,s.operation]),q+' '+adjunct).toEqual(baseline.segments.map(s=>[s.state,s.operation]))
      expect(actual.complete).toBe(baseline.complete)
    }
  }
  expect(campusRequestSegments('بشكل مختصر لو تكرمت').segments[0].state).toBe('clarify')
  expect(campusRequestSegments('كم فاتورتي، لو تكرمت بشكل مختصر، والموضوع الثاني؟').segments.map(s=>s.state)).toEqual(['resolved','clarify'])
})

test('contrast permits an independently resolved nominal or imperative and style can attach to exclusions',()=>{
  for(const q of ['بدون أقساط، بس فاتورتي','بلا منح، لكن تقدمي','بلا فاتورة، لكن أعرض كشف درجاتي']){
    const r=campusRequestSegments(q)
    expect(r.segments.map(s=>s.state),q).toEqual(['excluded','resolved'])
  }
  for(const q of ['لا أريد قسط، باختصار لو تكرمت','كم فاتورتي، بلا قسط، باختصار لو تكرمت']){
    const r=campusRequestSegments(q)
    expect(r.complete,q).toBeTrue()
    expect(r.segments.at(-1)?.state).toBe('excluded')
    expect(r.segments.at(-1)?.evidence).toContain('style-suffix')
  }
})

test('desire with negated complement cannot authorize any named source',()=>{
 for(const q of ['بدي ما اقدم طلب التحاق','حابب ما افتح نموذج التسجيل','اريد عدم تقديم طلب','بدي ما اعرض طلباتي','بدي ما اعرف مواعيد محاضراتي','اريد عدم عرض فاتورتي','حابب ما اعرض علاماتي','انا بدي ما اقدم طلب','لو سمحت انا بدي ما افتح نموذج التسجيل','انا اريد ان لا تقدم الطلب','واحنا حابين ما نعرض الفاتورة']){
  const result=campusRequestSegments(q)
  expect(result.segments.every(s=>s.state==='excluded'||s.state==='clarify')).toBe(true)
 }
 const mixed=campusRequestSegments('بدي ما اعرض فاتورتي لكن بدي اعرف محاضراتي')
 expect(mixed.segments).toHaveLength(2)
 expect(mixed.segments[0].state).toBe('excluded')
 expect(mixed.segments[1].state).not.toBe('excluded')
})

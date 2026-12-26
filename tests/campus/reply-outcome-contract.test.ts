import assert from 'node:assert/strict'
import {expect, test} from 'bun:test'
import {campusReplyParts, campusLegacyActionArea, campusPartPresentation, campusPresentationParts, campusTurnDisposition as classify} from '../../src/components/campus/campus-reply-outcome'
const shows = (status: number, turn: Parameters<typeof classify>[1], outcome: string, retry: boolean, antecedent: boolean) =>
  assert.deepEqual(classify(status, turn), {outcome,retry,keepDraft:retry,useAsAntecedent:antecedent})
test('the six outcomes render exactly rather than interpreting the answer text', () => {
  for (const [outcome,retry,antecedent] of [['answer',false,true],['clarify',false,false],
    ['denied',false,false],['empty',false,false],['unavailable',true,false],
    ['confirmation_required',false,false]] as const) shows(200,{source:'records',outcome},outcome,retry,antecedent)
})
test('does not guess success for old failure replies whose reason is not shared', () => {
  shows(200,{source:'records'},'unavailable',true,false)
  shows(200,{source:'ai'},'answer',false,true)
  shows(200,{source:'records',outcome:'unknown-tag'},'unavailable',true,false)
  shows(200,{source:'ai',parts:[{outcome:'unknown',answer:'invalid'}]},'unavailable',true,false)
  shows(200,{source:'records',outcome:'answer',failureReason:'provider_timeout'},'unavailable',true,false)
})
test('access denial remains terminal and transport failures remain retryable', () => {
  for (const status of [401,403]) shows(status,{source:'ai',outcome:'answer'},'denied',false,false)
  for (const status of [503,500,429]) shows(status,undefined,'unavailable',true,false)
})
test('one unavailable part cannot erase a grounded answer or force a whole-turn retry', () => {
  const parts = [{outcome:'answer',answer:'مبلغ مثبت'}, {outcome:'unavailable',answer:'تعذرت قراءة الدعم'}]
  shows(200,{source:'records',outcome:'unavailable',parts},'answer',false,false)
  shows(200,{source:'records',outcome:'unavailable',parts:[...parts].reverse()},'answer',false,false)
  shows(200,{source:'records',parts:[parts[1],parts[1]]},'unavailable',true,false)
  shows(200,{source:'records',parts:[parts[0],{outcome:'unknown',answer:'not trusted'}]},'unavailable',true,false)
  shows(200,{source:'records',parts:[parts[0],{outcome:'confirmation_required',answer:'افتح الخدمة'}]},'confirmation_required',false,false)
})
test('a compound turn blocks stale antecedents until one new explicit topic resolves', async () => {
  const {campusFollowUpFields: fields, nextCampusFollowUp: next} = await import('../../src/components/campus/campus-reply-outcome')
  const simple = {source:'records' as const,outcome:'answer'}
  const mixed = {source:'records' as const,parts:[{outcome:'answer',answer:'مبلغ مثبت'}, {outcome:'unavailable',answer:'تعذّر الدعم'}]}
  const one = next({topics:[],ambiguous:false},200,simple,'ما فاتورتي؟')
  assert.equal(fields(one).previous,'ما فاتورتي؟')
  // Even a legacy composer that returns one prose block can identify
  // a multi-part turn via the server's explicit context marker.
  assert.deepEqual(fields(next(one,200,{...simple,contextAmbiguous:true},'موضوعان مستقلان')),{followUpContext:'ambiguous'})
  const compound = next(one,200,mixed,'كم فاتورتي وشو صار مع الدعم؟')
  assert.deepEqual(fields(compound),{followUpContext:'ambiguous'})
  assert.deepEqual(fields(next(compound,503,undefined,'قديش؟')),{followUpContext:'ambiguous'})
  assert.deepEqual(fields(next(compound,200,{source:'records',outcome:'clarify'},'قديش؟')),{followUpContext:'ambiguous'})
  const resolved = next(compound,200,simple,'متى موعد المحاضرة؟')
  assert.deepEqual(fields(resolved),{previous:'متى موعد المحاضرة؟',history:['متى موعد المحاضرة؟']})
  assert.deepEqual(fields(next(resolved,403,undefined,'طلب خارج النطاق')),{followUpContext:'ambiguous'})
})

test('only current indexed parts retain their own official action candidates', () => {
  const action = { href: '/dashboard?tab=transcript&programId=p', label: 'السجل الرسمي' }
  const parts = [
    { index: 1, outcome: 'clarify', answer: 'أي برنامج؟', actions: [action] },
    { index: 2, outcome: 'unavailable', answer: 'تعذّرت الصياغة فقط', actions: [action, action] },
    { index: 3, outcome: 'denied', answer: 'غير متاح', actions: [action] },
    { index: 4, outcome: 'empty', answer: 'لا يوجد سجل', actions: [action] },
    { index: 5, outcome: 'unavailable', answer: 'المصدر نفسه تعذّر' },
    { index: 6, outcome: 'confirmation_required', answer: 'بانتظار تأكيدك', actions: [action] },
  ]
  const live = campusPartPresentation(parts, true)
  expect(live.map(({index}) => index)).toEqual([1, 2, 3, 4, 5, 6])
  expect(live.map(({actions}) => actions)).toEqual([[], [action], [], [], [], [action]])
  expect(campusPartPresentation(parts, false).every(p => !p.actions.length)).toBe(true)
  for (const unstable of [
    [parts[1], parts[0]], [parts[1], {...parts[0], index: 2}],
    [parts[1], {...parts[0], index: '3'}], [parts[1], {...parts[0], index: undefined}],
    [{...parts[1], index: 0}, parts[2]], [{...parts[1], index: -1}, parts[2]],
    [parts[1], {...parts[2], index: 13}],
  ]) {
    const result = campusPartPresentation(unstable, true)
    expect(result.map(({answer}) => answer)).toEqual(unstable.map(({answer}) => answer))
    expect(result.map(({index}) => index)).toEqual([1, 2])
    expect(result.every(p => !p.actions.length)).toBe(true)
  }
})

test('only unindexed legacy parts retain the old general action area', () => {
  const legacy = [
    {outcome:'answer',answer:'السجل موجود'},
    {outcome:'unavailable',answer:'تعذّر المصدر الآخر'},
  ]
  expect(campusLegacyActionArea(undefined)).toBe(true)
  expect(campusLegacyActionArea(legacy)).toBe(true)
  for (const mixed of [
    [], null, [legacy[0]], [{...legacy[0],index:1},legacy[1]],
    [{...legacy[0],index:0},legacy[1]], [{...legacy[0],actions:[]},legacy[1]],
  ]) expect(campusLegacyActionArea(mixed)).toBe(false)
})

test('only a verified single indexed answer can carry a stable follow-up topic', async () => {
  const {campusFollowUpFields: fields, nextCampusFollowUp: next} = await import('../../src/components/campus/campus-reply-outcome')
  const question = 'قديش مبلغ فاتورتي، لو تكرمت؟'
  const one = {source:'records' as const,outcome:'answer',contextAmbiguous:false,
    parts:[{index:1,outcome:'answer',answer:'مبلغ اصطناعي مثبت'}]}
  const resolved = next({topics:[],ambiguous:false},200,one,question)
  const explicit = {previous:question,history:[question]}
  assert.deepEqual(fields(resolved),explicit)
  shows(200,one,'answer',false,true)
  assert.deepEqual(fields(next(resolved,200,one,'طيب قديش؟')),explicit)
  assert.deepEqual(fields(next(resolved,200,one,'طيب كم بقي؟')),explicit)
  for(const wire of [
    {...one,contextAmbiguous:undefined}, {...one,contextAmbiguous:true},
    {...one,parts:[{...one.parts[0],index:0}]}, {...one,parts:[{...one.parts[0],index:13}]},
    {...one,parts:[{...one.parts[0],index:undefined}]},
    {...one,parts:[{...one.parts[0],outcome:'denied'}]},
    {...one,parts:[one.parts[0],{...one.parts[0],index:2}]},
    {...one,outcome:'clarify'},
  ]) assert.deepEqual(fields(next(resolved,200,wire,'آخر سؤال')),{followUpContext:'ambiguous'})
  assert.deepEqual(fields(next(resolved,403,undefined,'طلب خارج النطاق')),{followUpContext:'ambiguous'})
})

test('a legacy clarification clears an older topic, but a transport error does not', async () => {
  const {campusFollowUpFields: fields, nextCampusFollowUp: next} = await import('../../src/components/campus/campus-reply-outcome')
  const subject = 'متى محاضرتي؟'
  const answer = {source:'records' as const,outcome:'answer'}
  const opened = next({topics:[],ambiguous:false},200,answer,subject)
  assert.deepEqual(fields(next(opened,503,undefined,'طلب مستقل')),{previous:subject,history:[subject]})
  const clarification = next(opened,200,{source:'records',outcome:'clarify'},'طلب مستقل')
  assert.deepEqual(fields(clarification),{followUpContext:'ambiguous'})
  assert.deepEqual(fields(next(clarification,503,undefined,'طيب قديش؟')),{followUpContext:'ambiguous'})
  assert.deepEqual(fields(next(clarification,200,answer,'قديش فاتورتي؟')),{previous:'قديش فاتورتي؟',history:['قديش فاتورتي؟']})
})

test('wire reply rejects hidden execution and nonlocal action URLs before presentation',()=>{
  const part={index:1,outcome:'answer',answer:'راجع الخدمة'}
  for(const href of ['javascript:alert(1)','https://evil.invalid','//evil.invalid','/\\evil.invalid','/\n/evil.invalid']){
    expect(campusReplyParts([{...part,actions:[{href,label:'فتح'}]}])).toEqual([])
  }
  expect(campusReplyParts([{...part,execute:{tool:'admin.execute'}}])).toEqual([])
  expect(campusReplyParts([{...part,actions:[{href:'/dashboard?tab=payments',label:'فتح',execute:true}]}])).toEqual([])
  expect(campusReplyParts([{...part,actions:[{href:'/dashboard?tab=payments',label:'فتح'}]}])).toHaveLength(1)
})

test('an unsafe URL removes only that action from current compound presentation', async () => {
  const {nextCampusFollowUp} = await import('../../src/components/campus/campus-reply-outcome')
  const official = {href:'/dashboard?tab=transcript&programId=qa-a',label:'السجل الرسمي'}
  const parts = [
    {index:1,outcome:'clarify',answer:'أي موعد؟',actions:[{href:'/contact',label:'غير مسموح للاستفسار'}]},
    {index:2,outcome:'unavailable',answer:'تعذّر القارئ'},
    {index:4,outcome:'unavailable',answer:'تعذّرت الصياغة؛ السجل متاح',actions:[official,{href:'https://external.invalid',label:'خارجي'}]},
  ]
  const before = JSON.stringify(parts)
  expect(campusReplyParts(parts)).toEqual([])
  const visible = campusPartPresentation(parts,true)
  expect(visible.map(p=>p.index)).toEqual([1,2,4])
  expect(visible.map(p=>p.answer)).toEqual(parts.map(p=>p.answer))
  expect(visible.map(p=>p.actions)).toEqual([[],[],[official]])
  expect(campusPartPresentation(parts,false).every(p=>!p.actions.length)).toBe(true)
  expect(campusLegacyActionArea(parts)).toBe(false)
  expect(JSON.stringify(parts)).toBe(before)
  const turn = {source:'records' as const,outcome:'answer',contextAmbiguous:false,parts}
  shows(200,turn,'clarify',false,false)
  expect(nextCampusFollowUp({topics:['برنامج سابق'],ambiguous:false},200,turn,'سؤال مركب')).toEqual({topics:[],ambiguous:true})
  const single = {...turn,parts:[{...parts[2],outcome:'answer'}]}
  shows(200,single,'answer',false,false) // Sanitized presentation is never a stable antecedent.
})

test('presentation recovery never excuses malformed actions, execution metadata or malformed parts',()=>{
  const safe={href:'/dashboard?tab=payments',label:'المالية'}
  const external={href:'https://external.invalid',label:'خارجي'}
  const p={index:1,outcome:'answer',answer:'سجل رسمي',actions:[safe,external]}
  const other={index:2,outcome:'answer',answer:'شق آخر'}
  for(const malformed of [
    {...p,execute:true}, {...p,outcome:'unknown'}, {...p,answer:''},
    {...p,actions:[safe,{...external,execute:true}]},
    {...p,actions:[safe,{href:17,label:'خارجي'}]},
    {...p,actions:[safe,{...external,label:''}]},
    {...p,actions:[...Array(9).fill(external)]},
    {...p,actions:{href:external.href,label:external.label}},
  ]) {
    expect(campusPresentationParts([malformed,other])).toEqual([])
    expect(campusPartPresentation([malformed,other],true)).toEqual([])
    expect(campusLegacyActionArea([malformed,other])).toBe(false)
  }
  for(const index of [0,13,undefined,'1']) {
    const projected=campusPartPresentation([{...p,index},other],true)
    expect(projected.map(part=>part.answer)).toEqual([p.answer,other.answer])
    expect(projected.every(part=>!part.actions.length)).toBe(true)
  }
})

test('only closed public failure reasons are accepted by the strict parts contract',()=>{
  const blocked = { index: 1, outcome: 'unavailable', answer: 'تعذر التحقق من السجل', reason: 'source_unavailable' } as const
  const sibling = { index: 2, outcome: 'answer', answer: 'جواب موثّق' } as const
  expect(campusReplyParts([blocked,sibling])).toEqual([blocked,sibling])
  expect(campusPartPresentation([blocked,sibling],true).map(p=>p.answer)).toEqual([blocked.answer,sibling.answer])
  for (const reason of ['provider-key-or-private-message','unrecognized',42,{secret:'value'}]) {
    expect(campusReplyParts([{...blocked,reason},sibling])).toEqual([])
    expect(campusPresentationParts([{...blocked,reason},sibling])).toEqual([])
  }
})

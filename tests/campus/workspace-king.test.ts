import {test,expect} from 'bun:test'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {CampusDesk} from '../../src/components/campus/CampusDesk'
import {answerCampusQuestion,parseCampusQuestion} from '../../src/lib/campus-talk'
import {campusGrantPublicDetails} from '../../src/lib/campus-grants'

const desk = 'finance-scholarships' as const
const programs = [{id:'alpha',title:'الحقوق',supervisor:'أمين'},{id:'beta',title:'الإدارة',supervisor:'رامي'}]
function grant(programId:string,title:string,open:boolean) {
  return {desk,programId,title,detail:programId+(open?' متاحة':' ممتلئة'),label:open?'مراجعة المنحة':'منحة ممتلئة',href:'/apply?program='+programId}
}
const cards = [grant('alpha','منحة الأمل',true),grant('beta','منحة التميّز',true),grant('beta','منحة الغد',false)]
const data = {name:'طالب', programs, cards, grantStatus:'verified' as const}
const ask = (question:string,programId?:string,ctx:Parameters<typeof answerCampusQuestion>[1]=data)=>answerCampusQuestion({desk,question,programId},ctx)
test('selected desk excludes unrelated open AND full grant cards and application URLs',()=>{
  const html = renderToStaticMarkup(createElement(CampusDesk,{desk,data,program:programs[0],canWalk:false,move:()=>{}}))
  expect(html).toContain('منحة الأمل')
  expect(html).not.toContain('منحة التميّز')
  expect(html).not.toContain('منحة الغد')
  expect(html).not.toContain('/apply?program=beta')
})
test('one campaign across nine programs keeps open ninth seat visible by name',()=>{
  const rows = Array.from({length:9},(_,i)=>grant('p'+i,'منحة الأمل',i===8))
  const reply = ask('هل منحة الأمل متاحة؟',undefined,{...data,cards:rows})
  expect(reply?.answer).toContain('p8 متاحة')
  expect(reply?.actions?.some(a=>a.href==='/apply?program=p8')).toBe(true)
})
test('different campaign with prefix cannot imply availability of full campaign',()=>{
  const rows = [grant('alpha','منحة الأمل',true),grant('alpha','منحة الأمل الجديدة',false)]
  const reply = ask('هل منحة الأمل الجديدة متاحة؟','alpha',{...data,cards:rows})
  expect(reply?.answer).toContain('ممتلئة')
  expect(reply?.answer).not.toContain('alpha متاحة')
})
test('two programs, forged user and impossible selection',()=>{
  for(const p of programs) {
    const q = parseCampusQuestion({desk,question:'هل توجد منح؟',programId:p.id,userId:'other',cards:[]})!
    const r = answerCampusQuestion(q,data)!
    expect(r.intent).toBe('scholarship')
    expect(r.actions?.length).toBeGreaterThan(0)
    for(const a of r.actions!) expect(a.href).toBe('/apply?program='+p.id)
    expect(ask('من مشرفي؟',p.id)?.answer).toContain(p.supervisor)
  }
  expect(ask('من مشرفي؟')?.answer).toContain('اختر البرنامج')
  expect(ask('هل توجد منح؟','third')).toBeNull()
})
test('public vs unavailable, partial failure and no grant promise',()=>{
  const none = ask('هل توجد منح؟',undefined,{...data,cards:[]})
  expect(none?.answer).toContain('لا تظهر منح عامة')
  const partial = answerCampusQuestion({desk,question:'هل توجد منح؟'},{...data,grantStatus:'unverified'})
  expect(partial?.answer).toContain('تعذّر التحقق')
  expect(partial?.answer).not.toContain('لا تظهر منح')
  expect(partial?.answer).toContain('لا يحجز')
})
test('discount, registration only, full seats and invalid value',()=>{
  const snapshot = {price:200,seats:3,remaining:0}
  const g = {valueMode:'PERCENT',coverage:'TUITION',value:2500}
  const result = campusGrantPublicDetails(g,snapshot)
  expect(result).toContain('150.00')
  expect(result).toContain('ممتلئة')
  expect(campusGrantPublicDetails({...g,coverage:'REGISTRATION'},snapshot)).not.toContain('150.00')
  expect(campusGrantPublicDetails({...g,value:10001},snapshot)).toBeNull()
})
test('an explicit comparison keeps both names, no unrelated program records',()=>{
  const rows = [grant('alpha','منحة الأمل',true),grant('alpha','منحة الأمل الجديدة',false),grant('beta','منحة الأمل',false)]
  const r = ask('الفرق بين منحة الأمل ومنحة الأمل الجديدة؟','alpha',{...data,cards:rows})
  expect(r?.answer).toContain('alpha ممتلئة')
  expect(r?.answer).toContain('alpha متاحة')
  expect(r?.answer).not.toContain('beta')
})
test('asking by name about another program never substitutes a shorter offer',()=>{
  const rows = [grant('alpha','منحة الأمل',true),grant('beta','منحة الأمل الجديدة',true)]
  const reply = ask('هل منحة الأمل الجديدة متاحة؟','alpha',{...data,cards:rows})
  expect(reply?.answer).toContain('لا تظهر المنحة المذكورة للبرنامج المحدد')
  expect(reply?.answer).not.toContain('alpha متاحة')
  expect(reply?.answer).not.toContain('beta')
  expect(reply?.actions).toEqual([])
})

test('full grants are informational only, never an available desk service or application action',()=>{
  const html=renderToStaticMarkup(createElement(CampusDesk,{desk,data,program:programs[1],canWalk:false,move:()=>{}}))
  expect(html).toContain('منحة التميّز')
  expect(html).not.toContain('منحة الغد')
  const response=ask('هل منحة الغد متاحة؟','beta')
  expect(response?.answer).toContain('ممتلئة')
  expect(response?.actions).toEqual([])
})
test('dashboard payment count including zero is restricted to admins and distinct from failed reads',()=>{
  const query={desk,question:'كم عدد عمليات الدفع في المنصة؟'}
  for (const paidTransactions of [0,13]) {
    const reply=answerCampusQuestion(query,{...data,admin:true,paidTransactions})
    expect(reply?.answer).toContain('هو '+paidTransactions+'.')
    expect(reply?.actions?.[0].href).toBe('/admin')
    expect(answerCampusQuestion(query,{...data,paidTransactions})?.intent).not.toBe('admin-payments')
  }
  expect(answerCampusQuestion(query,{...data,admin:true})?.answer).toContain('تعذّر')
})
test('personal certificate question explains the actual hold without promising delivery',()=>{
  const ctx={...data,cards:[{desk:'research',programId:'alpha',title:'الحقوق',label:'مراجعة استحقاق الشهادة',
    href:'/dashboard?tab=certs',detail:'بانتظار التحقق من الاستحقاق. فاتورة رسوم دراسية غير موثقة.'}]}
  const reply=ask('أين شهاداتي؟','alpha',ctx)
  expect(reply?.answer).toContain('فاتورة رسوم دراسية غير موثقة')
  expect(reply?.answer).toContain('لا تدفع مرة ثانية')
  expect(reply?.actions?.map(a=>a.href)).toEqual(['/dashboard?tab=certs','/dashboard?tab=payments'])
  expect(ask('أين شهاداتي؟','beta',ctx)?.answer).not.toContain('غير موثقة')
})
test('free switch is limited to study mode before launch without promising a different programme',()=>{
  const reply=ask('هل التحويل إلى برنامج آخر مجاني؟')
  expect(reply?.answer).toContain('في نفس البرنامج فقط')
  expect(reply?.answer).toContain('قبل إطلاق الدفعة')
  expect(reply?.actions).toBeUndefined()
})

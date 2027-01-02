import { expect, test } from 'bun:test'
import { alternateHall, campusDoor } from '../../src/lib/campus-door'
import { answerCampusQuestion } from '../../src/lib/campus-talk'
import { directory } from '../../src/components/campus/campus-data'
import { unitProgress, visibleProgressUnits } from '../../src/lib/unit-progress'
import type { CampusProgram, CampusContext } from '../../src/lib/campus-context'

const rooms = ['lecture-hall','study-hall','practice','research-centre','meetings','graduation','alumni','career','international','lounge']
const program = (state: CampusProgram['state']): CampusProgram => ({
  state, id:'p', title:'برنامج تجريبي', supervisor:null, studyMode:'HUMAN_LECTURER',
  lectures:state==='active', humanSupervisor:state==='active', study:state==='active', applicantOnly:['pending','unpaid','waiting'].includes(state ?? ''),
})
const student = (state: CampusProgram['state']): CampusContext => ({
  role:'STUDENT', name:'طالب', programs:[program(state)],
  cards:[{desk:'lecturer',programId:'p',title:'المحاضرة',label:'جدول الدراسة',href:'/dashboard',detail:'الدفعة الأولى'}],
})
const guest:CampusContext = {role:'GUEST',name:null,programs:[],cards:[]}
const supervisor = {...guest,name:'مشرف',role:'SUPERVISOR',staffSummary:'الطلاب المعيّنون 7'}
const admin = {...guest,name:'إدارة',admin:true,role:'ADMIN',staffSummary:'طلبات المقر 8'}
// E = enter, D = explanation with destination, H = hidden
const cases:[CampusContext,string][] = [
  [guest,'DHDDHDDDDD'], [student('pending'),'DDDDHDDDDD'], [student('unpaid'),'DDDDHDDDDD'],
  [student('waiting'),'DDDDDDDEEE'], [student('active'),'EEEEEDDEEE'],
  [student('GRADUATED'),'DDDEDEEEEE'], [student('EXPIRED'),'DDDDDDDDDD'],
  [supervisor,'EEDEEDDEEE'], [admin,'EEDED'+'EEEEE'],
]
for (const [account,expected] of cases) {
  const p = account.programs[0]
  test('hall decisions for '+(p?.state ?? account.role),()=>{
    rooms.forEach((id,i)=>{
      const gate = campusDoor(id,account,p)
      expect(gate.access).toEqual(({E:'enter',D:'door',H:'hidden'} as Record<string,typeof gate.access>)[expected[i]])
      if(gate.access==='door') {
        expect(gate.message.length).toBeGreaterThan(5)
        expect(gate.href.startsWith('/')).toBeTrue()
        expect(gate.label.length).toBeGreaterThan(0)
      }
    })
  })
  test('shortcuts for '+(p?.state ?? account.role),()=>{
    for(const {topics} of directory) for(const {question} of topics){
      const reply = answerCampusQuestion({desk:'reception',question},account)
      expect(reply?.answer.trim()).toBeTruthy()
      if(account.staffSummary) {
        // Root logic: staff scope facts only when the question asks for
        // them; the full summary is never stacked onto a ready question.
        expect(reply?.answer).not.toContain(account.staffSummary)
        expect(reply?.answer).not.toMatch(/فاتورتك|مشرفك|سجّل الدخول/)
      }
      if(account===guest) expect(reply?.answer).not.toContain('برنامج تجريبي')
    }
  })
}
test('each enrollment has its own door and reading answer',()=>{
  const context = student('active')
  const graduate = {...program('GRADUATED'),id:'old'}
  context.programs.push(graduate)
  context.cards.push({desk:'academic-supervisor',label:'تقدّمي في الوحدات',detail:'50٪ · الوحدة التالية: مبادئ البحث',href:'/dashboard',title:'التقدم',programId:'p'})
  const denied = campusDoor('study-hall',context,graduate)
  expect(denied.access==='door'&&denied.href).toBe('/campus/graduation')
  expect(campusDoor('study-hall',context,context.programs[0]).access).toBe('enter')
  const query = {desk:'lecturer' as const,question:'شو برنامجي وشو عليا قراءة'}
  expect(answerCampusQuestion(query,context)?.intent).toBe('choose-program')
  const answer = answerCampusQuestion({...query,programId:'p'},context)?.answer
  expect(answer).toContain('مبادئ البحث')
  expect(answer).not.toContain('فاتورة')
})
test('progress counts the academic curriculum and only names visible reading',()=>{
  const rows = ['a','b','c'].map(id=>({id,sourceBookId:id,cohortCurriculumVersionId:id==='c'?'other':null}))
  const progress = unitProgress(rows,null,['a','a','c'])
  expect(progress.progress).toBe(50)
  expect(visibleProgressUnits(progress.remaining,null,true,new Set(['a']))).toEqual([])
})
test('the exam desk only answers for the selected program, even from another office',()=>{
  const context=student('active')
  context.programs.push({...program('active'),id:'other',title:'برنامج ثانٍ'})
  for(const p of context.programs) context.cards.push({
    desk:'exams-appeals', title:p.title, programId:p.id,label:'امتحانات البرنامج',
    detail:p.id==='p'?'المتبقي 2':'المتبقي 5',href:'/dashboard/program/'+p.id,
  })
  const query = {desk:'exams-appeals' as const,question:'كم محاولة بقيت لي؟'}
  expect(answerCampusQuestion(query,context)?.answer).toContain('اختر البرنامج')
  for(const desk of ['exams-appeals','reception','lecturer'] as const) {
    const reply = answerCampusQuestion({...query,desk,programId:'p'},context)
    expect(reply?.answer).toContain('المتبقي 2')
    expect(reply?.answer).not.toContain('المتبقي 5')
    expect(reply?.actions?.map(a=>a.href)).toEqual(['/dashboard/program/p'])
  }
  expect(answerCampusQuestion({...query,programId:'unauthorized'},context)).toBeNull()
})
test('registration without an application and appointments respect enrollment state',()=>{
  for (const state of ['active','GRADUATED','EXPIRED'] as const) {
    const account = student(state)
    const status = answerCampusQuestion({desk:'admissions-officer', question:'ما حالة طلب الالتحاق الخاص بي؟'},account)
    expect(status?.answer).toContain('برنامج تجريبي')
    expect(status?.answer).toContain('لا يظهر طلب قبول منفصل')
    expect(status?.answer).toContain(state==='active'?'مسجّل':state==='GRADUATED'?'تخرّجت':'انتهت مدة')
    const schedule = answerCampusQuestion({desk:'advisor',question:'أين أجد مواعيدي؟'},account)
    expect(schedule?.answer).not.toContain('ابدأ بأول')
    if (state==='GRADUATED') expect(schedule?.actions?.[0].href).toBe('/campus/graduation')
  }
})
test('visitor receives a public offer, no student billing instructions or hidden room in the tour',()=>{
  const account:CampusContext={...guest,grantStatus:'unverified',cards:[
    {desk:'admissions-officer',programId:'pub',label:'فتح طلب الالتحاق',title:'برنامج علني',detail:'الرسوم 123',href:'/apply?program=pub'},
  ]}
  const ask=(question:string)=>answerCampusQuestion({desk:'reception',question},account)
  const payment=ask('كيف أدفع، وبكل التفاصيل؟')
  expect(payment?.answer).toContain('الرسوم 123')
  expect(payment?.actions?.[0].href).toBe('/apply?program=pub')
  expect(ask('ما أقسام المقر؟')?.answer).not.toContain('قاعة المذاكرة')
  expect(ask('أنا زائر، ماذا يظهر لي؟')?.answer).not.toContain('0 منحة')
  expect(ask('مشكلتي لم تُحل عند المكتب')?.actions?.[0].href).toBe('/contact')
})
test('staff composite shows all three service results from the supplied scope',()=>{
  for(const actor of [admin,supervisor]){
    const scope=actor.admin?'3':'1'
    const staffFacts={schedule:'محاضرات 2',research:'الرسائل 0',certificates:'الشهادات '+scope}
    const response=answerCampusQuestion({desk:'academic-supervisor',question:'ماذا عن المحاضرات والرسالة والشهادة؟'},{...actor,staffFacts})
    for(const [index,value] of Object.values(staffFacts).entries())
      expect(response?.answer).toContain((index+1)+') '+value)
  }
})
test('verification is public and expired records offer renewal without active guidance',()=>{
  const question={desk:'research' as const,question:'أين أجد شهاداتي؟'}
  expect(answerCampusQuestion(question,guest)?.actions?.[0].href).toBe('/verify')
  const expired=student('EXPIRED')
  for(const text of [question.question,'ماذا عن المحاضرات والرسالة والشهادة؟','أين أجد مواعيدي؟']){
    const result=answerCampusQuestion({...question,question:text},expired)
    expect(result?.answer).toContain('انتهت مدة الدراسة')
    expect(result?.answer).not.toContain('إن كنت منتظرًا')
    expect(result?.actions?.[0].href).toBe('/dashboard/program/p')
  }
})

test('personal exam questions in the student’s wording never start with the login walkthrough',async()=>{
  const {asksExamRecord}=await import('../../src/lib/campus-intents')
  const {studyPlan}=await import('../../src/lib/campus-study-plan')
  const account=student('active')
  const exam={desk:'exams-appeals',programId:'p',label:'امتحانات البرنامج',href:'/dashboard/program/p?section=exams',title:'امتحان التخطيط',detail:'المتبقي من الحدّ 1'}
  account.cards.push(exam,{...exam,passed:true,title:'تم اجتيازه'},{...exam,programId:'other',title:'خاص بغيره'})
  for (const question of ['شو عليا امتحانات','شو عليّ امتحانات','ما هي امتحاناتي المتبقية؟']){
    expect(asksExamRecord(question)).toBeTrue()
    const reply=answerCampusQuestion({desk:'exams-appeals',question},account)
    expect(reply?.answer).toContain('امتحان التخطيط')
    expect(reply?.answer).toContain('المتبقي من الحدّ 1')
    expect(reply?.answer).not.toMatch(/الدخول|تم اجتيازه|خاص بغيره|فاتورة/)
  }
  expect(studyPlan(account,'p')?.exams).toEqual(['امتحان التخطيط · المتبقي من الحدّ 1'])
  expect(studyPlan(account,'other')).toBeNull()
  for (const state of ['pending','unpaid','waiting','GRADUATED','EXPIRED'] as const)
    expect(studyPlan(student(state),'p')).toBeNull()
  for(const other of [guest,supervisor,admin]) expect(studyPlan(other,'p')).toBeNull()
})

test('lecture access follows program eligibility even without an upcoming session',()=>{
  const account=student('active')
  const p=account.programs[0]
  expect(campusDoor('lecture-hall',{...account,cards:[]},p).access).toBe('enter')
  expect(campusDoor('lecture-hall',account,{...p,lectures:false}).access).toBe('door')
  expect(campusDoor('lecture-hall',account,{...p,studyMode:'AI_SELF_STUDY'}).access).toBe('door')
})

test('plural invoice questions do not give checkout or login steps without an open bill',()=>{
  const account=student('active')
  const query={desk:'lecturer' as const,question:'شو وضع فواتيري المعفاة؟',programId:'p'}
  const missing=answerCampusQuestion(query,account)!
  expect(missing.answer).toContain('برنامج تجريبي')
  expect(missing.answer).toContain('لم تظهر فاتورة')
  expect(missing.answer).not.toMatch(/سجّل الدخول|اختر وسيلة|ارفع صورة/)
  expect(missing.actions?.[0].href).toBe('/dashboard?tab=payments')
  account.cards.push({desk:'finance-scholarships',programId:'p',title:'QA-INV-001',detail:'مُعفاة',label:'سجل المدفوعات',href:'/dashboard?tab=payments&invoice=QA-INV-001'})
  const waived=answerCampusQuestion(query,account)!
  expect(waived.answer).toContain('QA-INV-001')
  expect(waived.answer).toContain('مُعفاة')
  expect(waived.answer).not.toMatch(/لم تظهر فاتورة مرتبطة|سجّل الدخول|اختر وسيلة/)
  expect(waived.actions?.[0].href).toEndWith('invoice=QA-INV-001')
})

test('a pending receipt changes advice without granting access or settling other invoices',()=>{
  const c=student('unpaid')
  const bill={desk:'finance-scholarships',programId:'p',title:'فاتورة 1',label:'مراجعة الفاتورة',
    href:'/dashboard?tab=payments&invoice=1',proofPending:true,detail:'إثبات الدفع قيد مراجعة الإدارة. لا تكرر التحويل.'}
  c.cards=[bill]
  const ask=()=>answerCampusQuestion({desk:'finance-scholarships',question:'كيف أدفع فاتورتي؟',programId:'p'},c)
  const door=campusDoor('study-hall',c,c.programs[0])
  expect(door.access).toBe('door')
  expect('message' in door && door.message).toContain('قيد مراجعة الإدارة')
  expect(ask()?.answer.match(/لا تكرر التحويل/g)).toHaveLength(1)
  c.cards.push({...bill,programId:'other',title:'خاص ببرنامج آخر',proofPending:false})
  expect(ask()?.answer).not.toContain('خاص ببرنامج آخر')
  c.cards.push({...bill,title:'فاتورة 2',href:'/dashboard?tab=payments&invoice=2',proofPending:false,detail:'غير مدفوعة'})
  expect(ask()?.answer).toContain('فواتير أخرى مفتوحة')
})

test('restricted accounts get account guidance instead of guest offers and classroom access', () => {
  for (const [role, intent, href, fragment] of [
    ['UNVERIFIED','verify-email','/dashboard','أكّد بريد حسابك'],
    ['DISABLED','disabled','/contact','حسابك موقوف'],
  ] as const) {
    const account = {...guest, role, name:'طالب اختبار'}
    for (const id of rooms) {
      const gate = campusDoor(id,account)
      expect(gate.access).not.toBe('enter')
      if (gate.access === 'door') {
        expect(gate.href).toBe(href)
        expect(gate.message).toContain(fragment)
      }
    }
    // A stale selected program must not turn the restricted account into a guest.
    const reply = answerCampusQuestion({desk:'reception',question:'كيف أسجل؟',programId:'stale-program'},account)
    expect(reply?.intent).toBe(intent)
    expect(reply?.answer).toContain(fragment)
    expect(reply?.actions?.map(a=>a.href)).toEqual([href])
  }
  const fallback = campusDoor('lecture-hall',guest)
  expect(fallback.access==='door' && fallback.href).toBe('/apply')
})

test('the certificate document can be opened without joining a graduation ceremony', () => {
  const account = student('active')
  account.programs.push({...program('GRADUATED'),id:'done',title:'البرنامج المكتمل'})
  account.cards.push(
    {desk:'research',programId:'done',title:'شهادة البرنامج المكتمل',label:'فتح الشهادات',href:'/dashboard?tab=certs',detail:'رقم الوثيقة التجريبية OLD-CERT'},
    {desk:'research',programId:'p',title:'استحقاق البرنامج النشط',label:'مراجعة استحقاق الشهادة',href:'/dashboard?tab=certs',detail:'النتيجة غير معتمدة'},
  )
  for (const question of ['ما بدي حفل تخرج، بدي الشهادة بس','بدي أنزّل شهادتي بدون حفل التخرج']) {
    const ask = {desk:'reception',question} as const
    expect(answerCampusQuestion(ask,account)?.intent).toBe('choose-program')
    const chosen = answerCampusQuestion({...ask,programId:'done'},account)
    expect(chosen?.answer).toContain('OLD-CERT')
    expect(chosen?.answer).not.toContain('النتيجة غير معتمدة')
    expect(chosen?.actions?.map(a=>a.href)).toEqual(['/dashboard?tab=certs'])
    const held = answerCampusQuestion({...ask,programId:'p'},account)
    expect(held?.answer).toContain('النتيجة غير معتمدة')
    expect(held?.answer).not.toContain('OLD-CERT')
    expect(held?.actions?.some(a=>a.href==='/campus/graduation')).toBe(false)
    expect(answerCampusQuestion(ask,guest)?.actions?.map(a=>a.href)).toEqual(['/verify'])
  }
  expect(answerCampusQuestion({desk:'reception',question:'كيف أدخل حفل تخرجي؟',programId:'done'},account)?.actions?.some(a=>a.href==='/campus/graduation')).toBe(true)
})

test('staff answers stay on the requested queues and distinguish outstanding invoices from payments',()=>{
  const staffFacts={unpaid:'الفواتير غير المسددة 4',finance:'إيراد 30',requests:'طلبات المقر المفتوحة 2',
    schedule:'الجلسات 5',research:'تسليمات الرسائل 7',academic:'تسجيلات جارية 9',exams:'مراجعات درجات 6'}
  const ask=(question:string,actor:CampusContext=admin)=>answerCampusQuestion(
    {desk:'administration',question},{...actor,paidTransactions:11,staffFacts})?.answer
  for(const question of ['كم عدد الفواتير غير المدفوعة؟','كم فاتورة لم تسدد؟','كم عدد الفواتير غير المسدّدة؟']){
    expect(ask(question)).toContain(staffFacts.unpaid)
    expect(ask(question)).not.toMatch(/11|إيراد|تسجيلات/)
  }
  expect(ask('كم عدد عمليات الدفع؟')).toContain('هو 11.')
  expect(ask('طلبات المراجعة في المقر')).toContain(staffFacts.requests)
  expect(ask('طلبات المراجعة في المقر')).not.toContain(staffFacts.exams)
  for(const actor of [admin,supervisor]){
    const answer=ask('كم عدد الفواتير غير المدفوعة وما مواعيد المحاضرات والرسالة؟',actor)
    expect(answer).toContain('1) '+staffFacts.unpaid)
    expect(answer).toContain('2) '+staffFacts.schedule)
    expect(answer).toContain('3) '+staffFacts.research)
    expect(answer).not.toContain(staffFacts.academic)
  }
})

test('a verified visitor has a public identity without a student login prompt',()=>{
  const signed={...guest,name:'زائر تجريبي',role:'VISITOR'}
  const ask=(question:string)=>answerCampusQuestion({desk:'reception',question},signed)
  expect(ask('أنا زائر؟')?.answer).toContain(signed.name)
  expect(ask('كيف أحضر محاضرتي؟')?.actions?.map(a=>a.href)).toEqual(['/apply'])
  expect(ask('حسابي موقوف')?.actions?.[0].href).toBe('/contact')
  expect(ask('شو عليا امتحانات؟')?.answer).not.toMatch(/سجّل الدخول|أكّد بريد|محاولاتك/)
})

test('no scheduled meeting still allows the active human student to check recordings',()=>{
  const ctx=student('active')
  ctx.cards=[]
  const answer=answerCampusQuestion({desk:'lecturer',question:'ماذا عن المحاضرات والرسالة والشهادة؟'},ctx)
  expect(answer?.answer).toContain('لا لقاءات جارية أو قادمة')
  expect(answer?.answer).not.toContain('إن كان نمطك')
  expect(answer?.actions?.[0].href).toBe('/campus/lectures/p?view=recordings')
})

test('alternate halls stay on the selected enrollment and respect disabled accounts',()=>{
  const account=student('active')
  const active=account.programs[0]
  const done={...program('GRADUATED'),id:'done'}
  account.programs.push(done)
  expect(alternateHall('graduation',account,active)?.id).toBe('study-hall')
  expect(alternateHall('study-hall',account,done)?.id).toBe('graduation')
  expect(alternateHall('lecture-hall',account,{...active,studyMode:'AI_SELF_STUDY'})?.id).toBe('study-hall')
  expect(alternateHall('lecture-hall',account,active)).toBeUndefined()
  expect(alternateHall('alumni',{...account,role:'DISABLED'},active)).toBeUndefined()
  expect(alternateHall('graduation',account,program('pending'))).toBeUndefined()
})

test('lecture desk separates meetings and recordings even when the cohort has no scheduled session',()=>{
  const ctx=student('active')
  ctx.cards=[{programId:'p',desk:'lecturer',label:'جدول الدراسة',title:'البرنامج',detail:'دفعة الاختبار',href:'/dashboard/program/p?section=schedule'}]
  const ask=()=>answerCampusQuestion({desk:'lecturer',question:'كيف أحضر محاضرتي؟'},ctx)
  const empty=ask()
  expect(empty?.answer).toContain('لا لقاءات جارية أو قادمة')
  expect(empty?.actions?.map(a=>a.href)).toEqual(['/campus/lectures/p?view=recordings','/campus/lectures/p?view=meetings'])
  ctx.cards.push({programId:'p',desk:'lecturer',label:'فتح المحاضرات',title:'اللقاء الأول',detail:'موعد رسمي',href:'/dashboard/program/p?tab=lectures'})
  const scheduled=ask()
  expect(scheduled?.answer).toContain('اللقاء الأول')
  expect(scheduled?.answer).not.toContain('لا لقاءات')
  expect(scheduled?.actions?.[0].href).toBe('/campus/lectures/p?view=meetings')
})


test('waiting, rejected and thesis-phase doors speak their own state',()=>{
  const account=student('waiting')
  const waitingDoor=campusDoor('study-hall',account,account.programs[0])
  expect(waitingDoor.access).toBe('door')
  if(waitingDoor.access==='door'){
    expect(waitingDoor.message).toContain('بانتظار التجهيز أو إطلاق الدفعة')
    expect(waitingDoor.message).not.toContain('استكمل الدفع')
  }
  const rejected={...program('pending'),state:'rejected' as const,applicantOnly:true}
  const rejectedDoor=campusDoor('study-hall',account,rejected)
  expect(rejectedDoor.access).toBe('door')
  if(rejectedDoor.access==='door') expect(rejectedDoor.message).toContain('غير مقبول')
  const thesis={...program('active'),study:false,note:'أنت في مرحلة إعداد بحث التخرج؛ متابعة الرسالة والمناقشة من قسم البحث، ولا وحدات دراسة جديدة الآن.'}
  const thesisDoor=campusDoor('study-hall',account,thesis)
  expect(thesisDoor.access).toBe('door')
  if(thesisDoor.access==='door') expect(thesisDoor.message).toContain('إعداد بحث التخرج')
})

test('public questions use the relevant office without requesting a private record',()=>{
  for(const [question,desk] of [['ما طرق الدفع؟','finance-scholarships'],['كيف تعمل المحاضرات؟','lecturer'],['كيف أتواصل مع الدعم؟','support']] as const){
    const result=answerCampusQuestion({desk:'reception',question},guest)
    expect(result?.desk).toBe(desk)
    expect(result?.answer).not.toMatch(/سجلًا شخصيًا|سجّل الدخول/)
    expect(result?.actions?.length).toBeGreaterThan(0)
  }
  expect(answerCampusQuestion({desk:'reception',question:'كيف أتواصل مع الإدارة؟'},student('pending'))?.actions?.[0].href).toBe('/contact')
})

test('private record dispatch leaves teaching and complaints to the supervisor',async()=>{
  const {isSupervisorRecordQuestion}=await import('../../src/lib/supervisor-record-question')
  for(const q of ['شو عليا امتحانات','كم محاولة بقيت لي؟','شو عليّ قراءة؟','ما واجباتي وامتحاناتي؟','ماذا عن المحاضرات والرسالة والشهادة؟'])expect(isSupervisorRecordQuestion(q)).toBeTrue()
  for(const q of ['اشرح لي دراستي','شو حل امتحاني','كيف أرفع شكوى عن امتحاناتي؟','ما شروط الامتحان؟'])expect(isSupervisorRecordQuestion(q)).toBeFalse()
})

test('signed-in grant and application instructions never ask for a second login',()=>{
  for (const context of [student('active'),student('GRADUATED'),{...guest,name:'QA',role:'UNVERIFIED'}]) {
    for(const question of ['ما المنح المتاحة؟','ما البرامج والمنح المتاحة؟','كيف أقدم طلب التحاق ببرنامج آخر؟']){
      const reply=answerCampusQuestion({desk:'admissions-officer',question},{...context,grantStatus:'unverified'})
      expect(reply?.answer).toBeTruthy()
      expect(reply?.answer).not.toMatch(/سجّل الدخول|سجل الدخول|أنشئ حساب طالب/)
    }
  }
})

test('additional accounts and both selections in one session cover every hall and suggested desk question',async()=>{
  const {campusSuggestions}=await import('../../src/lib/campus-suggestions')
  const self:CampusProgram={...program('active'),studyMode:'AI_SELF_STUDY',humanSupervisor:false,lectures:false}
  const graduate={...program('GRADUATED'),id:'old',title:'تخصص سابق'}
  const mixed={...student('active'),programs:[self,graduate]}
  const paths:[CampusContext,CampusProgram|undefined,string][]=[
    ...cases.map(([account,expected]):[CampusContext,CampusProgram|undefined,string]=>[account,account.programs[0],expected]),
    [{...guest,name:'QA',role:'DISABLED'},undefined,'DDDDDDDHHH'],
    [{...guest,name:'QA',role:'UNVERIFIED'},undefined,'DDDDDDDDDD'],
    [mixed,self,'DEEEDDDEEE'],[mixed,graduate,'DDDEDEEEEE'],
    [{...mixed,programs:[self]},self,'DEEEDDDEEE'],
  ]
  const rejected={...program('rejected'),applicantOnly:true}
  paths.push([{...mixed,programs:[rejected]},rejected,'DDDDHDDDDD'])
  for(const [account,selected,expected] of paths){
    const doors=rooms.map(id=>campusDoor(id,account,selected))
    expect(doors.map(d=>d.access[0].toUpperCase()).join('')).toBe(expected)
    for(const d of doors)if(d.access==='door'){
      expect(d.label.trim()).toBeTruthy()
      expect(d.message.trim()).toBeTruthy()
      expect(d.href).toMatch(/^\//)
    }
    const {parseCampusQuestion}=await import('../../src/lib/campus-talk')
    for(const desk of directory)for(const question of campusSuggestions(desk.id,account,selected,desk.topics.map(t=>t.question))){
      const parsed=parseCampusQuestion({desk:desk.id,question,programId:selected?.id})
      expect(parsed).toBeTruthy()
      const reply=answerCampusQuestion(parsed!,account)
      expect(reply?.desk).toBeTruthy()
      expect(reply?.answer.trim()).toBeTruthy()
      if(account.name)expect(reply?.answer).not.toMatch(/سجّل الدخول|سجل الدخول/)
      if(account.staffSummary)expect(reply?.answer).not.toMatch(/فاتورتك|سجلك|مشرفك/)
    }
  }
})

test('an application uses the named public offer even if its title contains an exam term',()=>{
  const cards=['المحاسبة','اختبار المنهج'].map((title,i)=>({title,detail:'برنامج مفتوح',label:'فتح طلب الالتحاق',href:'/apply?program=p'+i,desk:'admissions-officer',programId:'p'+i}))
  const apply=(title:string)=>answerCampusQuestion({desk:'lecturer',question:'بدي أقدم طلب التحاق ببرنامج '+title},{...guest,cards})
  expect(apply('اختبار المنهج')?.desk).toBe('admissions-officer')
  expect(apply('اختبار المنهج')?.actions?.map(a=>a.href)).toEqual(['/apply?program=p1'])
  expect(apply('اختبار غير متاح')?.actions?.map(a=>a.href)).toEqual(['/apply'])
})

test('a mixed graduate can ask about missing grants without borrowing an active program offer',()=>{
  const grad={...program('GRADUATED'),id:'old',title:'برنامج سابق'}
  const context:CampusContext={...student('active'),programs:[program('active'),grad],grantStatus:'verified',
    cards:[{desk:'finance-scholarships',programId:'p',title:'منحة للبرنامج النشط',label:'مراجعة المنحة',href:'/apply?program=p',detail:'خصم 25٪'}]}
  const reply=answerCampusQuestion({desk:'finance-scholarships',programId:'old',question:'ما المنح المتاحة؟'},context)
  expect(reply?.answer).toContain('لا تظهر منح متاحة حاليًا لبرنامج «برنامج سابق»')
  expect(reply?.answer).not.toMatch(/منحة للبرنامج النشط|كود المنحة/)
  expect(reply?.actions?.map(a=>a.href)).toEqual(['/contact'])
})

test('unnamed admission inquiry offers real programs and keeps unknown names distinct',()=>{
  const offer={title:'برنامج تجريبي',detail:'رسم تجريبي',label:'فتح طلب الالتحاق',href:'/apply?program=p',desk:'admissions-officer',programId:'p'}
  const reply=answerCampusQuestion({desk:'reception',question:'كيف أقدم طلب التحاق؟'},{...guest,cards:[offer]})
  expect(reply?.answer).toContain(offer.title)
  expect(reply?.actions?.[0].href).toBe(offer.href)
  expect(reply?.answer).not.toContain('بهذا الاسم')
})

test('specific thesis and finance questions do not fall back to a general queue',()=>{
  for(const actor of [admin,supervisor]) {
    const question=actor.admin?'ما تسليمات الرسائل؟':'ما حالة رسائل طلابي؟'
    const reply=answerCampusQuestion({desk:'research',question},{...actor,staffFacts:{academic:'ملخص',research:'تسليمات الرسائل 17'}})
    expect(reply?.desk).toBe('research')
    expect(reply?.answer).toContain('تسليمات الرسائل 17')
    expect(reply?.answer).not.toContain('ملخص')
  }
  for(const state of ['unpaid','pending','waiting'] as const){
    for(const question of ['ما حالة فواتيري؟','كيف أسدد فاتورتي؟','هل يمكنني التقسيط؟']){
      const reply=answerCampusQuestion({desk:'reception',question,programId:'p'},student(state))
      expect(reply?.desk).toBe('finance-scholarships')
      expect(reply?.answer).toContain('لم تظهر فاتورة')
      expect(reply?.actions?.some(a=>a.href==='/dashboard?tab=payments')).toBe(true)
    }
  }
})

test('completed ceremony uses the selected award and never repeats instructions to receive it',()=>{
  const account=student('GRADUATED')
  account.cards.push({desk:'research',programId:'p',label:'فتح الشهادات',title:'شهادة',href:'/dashboard?tab=certs',
    detail:'QA123 · اكتمل الحفل وتم الاستلام',completionId:'cert',ceremonyReceived:true})
  const reply=answerCampusQuestion({desk:'research',question:'كيف أحضر حفل التخرج؟',programId:'p'},account)
  expect(reply?.answer).toContain('QA123')
  expect(reply?.answer).toContain('استعادة صورة الحفل')
  expect(reply?.answer).not.toContain('ادخل القاعة')
})

test('rejected application does not turn a tuition estimate into a payment instruction',()=>{
  const data=student('rejected')
  data.programs[0].applicantOnly=true
  data.cards.push({desk:'finance-scholarships',programId:'p',title:'برنامج تجريبي',label:'خطة الرسوم والتقسيط',
    detail:'المتبقي 400 دولار · بعد سداد رسوم التقديم',href:'/dashboard?tab=payments'})
  const reply=answerCampusQuestion({desk:'finance-scholarships',question:'هل يمكنني التقسيط؟',programId:'p'},data)
  expect(reply?.answer).toContain('غير مقبول')
  expect(reply?.answer).not.toContain('400')
  expect(reply?.actions?.[0].href).toBe('/apply?tab=track')
})

test('office actions lead to the selected task and not a fresh admission or the student list',()=>{
  const escalation=answerCampusQuestion({desk:'support',question:'كيف أصعّد مشكلة للإدارة؟'},supervisor)
  expect(escalation?.actions?.[0].href).toBe('/campus#review')
  const ask=(question:string,state:CampusProgram['state']='active')=>answerCampusQuestion(
    {desk:'reception',programId:'p',question},student(state))
  const mode=ask('ما برنامجي ونمط دراستي؟')
  expect(mode?.answer).toContain('المحاضر البشري')
  expect(mode?.actions?.[0].href).toBe('/dashboard/program/p')
  expect(ask('كيف أرفع نتيجتي للاعتماد؟')?.intent).toBe('raise-result')
  expect(ask('أين وصلت في دراستي؟','EXPIRED')?.actions?.[0].label).toContain('التجديد')
})

test('lecture door respects official legacy eligibility and separates look-alike enrolments',async()=>{
  const {campusProgramLabel}=await import('../../src/lib/campus-door')
  const {allowsLiveLectures}=await import('../../src/lib/lectures/live-mode')
  const account=student('active')
  const legacy={...account.programs[0],studyMode:undefined,lectures:true}
  expect(allowsLiveLectures(legacy)).toBe(true)
  expect(campusDoor('lecture-hall',account,legacy).access).toBe('enter')
  for (const p of [{...legacy,lectures:false},{...legacy,studyMode:'AI_SELF_STUDY'},
    {...legacy,state:'waiting' as const,applicantOnly:true},{...legacy,state:'GRADUATED' as const},
    {...legacy,state:'EXPIRED' as const},{...legacy,studyMode:'unknown'}]) {
    expect(campusDoor('lecture-hall',account,p).access).not.toBe('enter')
  }
  const labels=[{...legacy,studyMode:'AI_SELF_STUDY'}, {...legacy,state:'waiting' as const},
    {...legacy,state:'GRADUATED' as const}].map(campusProgramLabel)
  expect(new Set(labels).size).toBe(3)
})

test('walking keeps the exact registration only at its own still-authorized hall',async()=>{
  const {guidedHallProgram}=await import('../../src/lib/campus-door')
  const self={...program('active'),studyMode:'AI_SELF_STUDY',lectures:false}
  const other={...program('active'),id:'other'}
  const account={...student('active'),programs:[other,program('waiting'),program('GRADUATED'),self]
    .map((p,i)=>i===1||i===2?{...p,id:String(i)}:p)}
  const walk={id:'study-hall',guidedProgram:self.id}
  expect(guidedHallProgram(account,walk,'study-hall')).toBe(self)
  expect(guidedHallProgram(account,walk,'lecture-hall')).toBeUndefined()
  expect(guidedHallProgram({...account,programs:[other]},walk,'study-hall')).toBeUndefined()
  expect(guidedHallProgram({...account,programs:[other,{...self,study:false}]},walk,'study-hall')).toBeUndefined()
  for(const guidedProgram of ['1','2'])
    expect(guidedHallProgram(account,{...walk,guidedProgram},'study-hall')).toBeUndefined()
})

test('a staged admission labels document upload accurately without opening any study door',async()=>{
  const {campusProgramLabel}=await import('../../src/lib/campus-door')
  const account=student('pending')
  account.cards.push({desk:'admissions-officer',programId:'p',title:'برنامج تجريبي',label:'تتبّع الطلب',href:'/apply?tab=track',detail:'رفع المستندات · الوثائق الناقصة: الهوية'})
  const reviewing=account.programs[0]
  const uploading={...reviewing,uploadingDocuments:true,note:'لم يكتمل تقديم طلب القبول. راجع المستندات وأكمل تقديم الطلب نفسه.'}
  expect(campusProgramLabel(reviewing)).toContain('قيد المراجعة')
  expect(campusProgramLabel(uploading)).toContain('رفع المستندات')
  expect(campusProgramLabel(uploading)).not.toContain('قيد المراجعة')
  for(const id of ['study-hall','lecture-hall','practice','research-centre']){
    expect(campusDoor(id,{...account,programs:[uploading]},uploading).access).not.toBe('enter')
  }
  expect(campusDoor('study-hall',{...account,programs:[uploading]},uploading)).toMatchObject({access:'door',message:expect.stringContaining('لم يكتمل'),href:'/apply?tab=track'})
})

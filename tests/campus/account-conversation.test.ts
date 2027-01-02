import { describe, expect, test } from 'bun:test'
import type { CampusContext } from '../../src/lib/campus-context'
import { answerCampusQuestion } from '../../src/lib/campus-talk'
import { isSupervisorRecordQuestion } from '../../src/lib/supervisor-record-question'

const active:CampusContext={role:'STUDENT',name:'QA',programs:[
  {id:'p1',title:'برنامج أول',state:'active',supervisor:null}
],cards:[{programId:'p1',desk:'academic-supervisor',label:'تقدّمي في الوحدات',
  title:'برنامج أول',detail:'60٪ · المتبقي التخطيط',href:'/dashboard/program/p1'}]}
const waiting:CampusContext={...active,programs:[{...active.programs[0],state:'waiting',applicantOnly:true,studyMode:'HUMAN_LECTURER'}],
  cards:[{programId:'p1',desk:'admissions-officer',title:'برنامج أول',detail:'بانتظار إطلاق الدفعة',label:'تتبّع الطلب',href:'/apply?tab=track'}]}
const multi:CampusContext={...active,programs:[...active.programs,{id:'p2',title:'برنامج سابق',state:'GRADUATED',supervisor:null}]}
describe('انتقال حقيقي بين أسئلة الاستقبال',()=>{
  test('السؤال الصريح عن التسجيل يلغي سياق الامتحان أو الفاتورة أو المنحة',()=>{
    const query={desk:'admissions-officer' as const,question:'كيف أسجل في برنامج؟',programId:'p1'}
    const standalone=answerCampusQuestion(query,waiting)!
    expect(standalone.answer).toContain('انتظار')
    for(const prior of ['طيب متى بتفتح الامتحانات؟','كم محاولة بقيت؟','وين فاتورتي؟','متى إطلاق الدفعة؟','شو المنح؟'])
      expect(answerCampusQuestion(query,waiting,prior)?.answer).toBe(standalone.answer)
  })
  test('سؤال موعد الامتحان بعد المحاولات',()=>{
    const reply=answerCampusQuestion({desk:'exams-appeals',question:'طيب متى بتفتح الامتحانات؟',programId:'p1'},waiting,'كم محاولة بقيت شو اخبار الامتحانات؟')!
    expect(reply.answer).toContain('لا يظهر عندي موعد مؤكد')
    expect(reply.answer).toContain('موعد')
  })
  test('تعطل عرض المنح لا يعني وجود كود',()=>{
    const reply=answerCampusQuestion({desk:'finance-scholarships',question:'ما المنح المتاحة؟',programId:'p1'},{...active,grantStatus:'disabled',cards:active.cards.filter(c=>c.label!=='مراجعة المنحة')})!
    expect(reply.answer).toContain('غير مفعّلة')
    expect(reply.answer).not.toContain('كود المنحة')
  })
  test('الموظف بلا رصيد محاولات شخصي',()=>{
    for(const role of ['SUPERVISOR','ADMIN'] as const){
      const reply=answerCampusQuestion({desk:'exams-appeals',question:'كم محاولة بقيت شو اخبار الامتحانات؟'}, {role,name:'QA',admin:role==='ADMIN',staffSummary:'مؤشرات الحساب',programs:[],cards:[]})!
      expect(reply.answer).toContain('محاولات شخصية')
    }
  })
})

test('مسار محادثة المنصة يقرأ الرصيد لصياغات السؤال الشخصي ولا يعترض طلب الشرح',()=>{
  for(const question of ['كم محاولة بقيت شو اخبار الامتحانات؟','كم محاولة بقيت شو اخبار امتحاناتي؟','شو اخبار اللمتحاناتلي؟','كم محاولة ضايل عندي؟','كم محاولة بقيت؟','كم محاولة متبقية لي؟'])
    expect(isSupervisorRecordQuestion(question)).toBeTrue()
  for(const question of ['كم محاولة مسموحة عادة؟','كم محاولة بقيت لزميلي؟','كيف أحل امتحاني؟','اشرح لي شروط الامتحان'])
    expect(isSupervisorRecordQuestion(question)).toBeFalse()
})
test('السؤال الأول في محادثة الطالب يرجع الإنجاز والخطوة التالية بدل كلفة التقديم',()=>{
  const question='ما الذي أنجزته حتى الآن في برنامجي وما الخطوة التالية؟'
  expect(isSupervisorRecordQuestion(question)).toBeTrue()
  const answer=answerCampusQuestion({desk:'academic-supervisor',programId:'p1',question},active)!.answer
  expect(answer).toContain('60٪')
  expect(answer).toContain('التخطيط')
  expect(answer).not.toContain('1200')
})
test('يعرض الحساب المختلط برامجه وحدها قبل اختيار أحدها',()=>{
  const reply=answerCampusQuestion({desk:'reception',question:'ما برامجي؟'},multi)!
  expect(reply.intent).toBe('choose-program')
  for(const p of multi.programs)expect(reply.answer).toContain(p.title)
  expect(reply.answer).not.toContain('التقديم مفتوح')
})

test('الدعم يميز بين مشكلة الدخول وعطل الزر وتصعيد سؤال بلا جواب',()=>{
  const ask=(question:string)=>answerCampusQuestion({desk:'support',question},active)!
  expect(ask('لا أستطيع الدخول إلى حسابي').answer).toContain('استعادتها')
  expect(ask('زر أو صفحة لا تعمل').answer).toContain('اسم الصفحة والزر')
  expect(ask('ماذا لو لم يعرف المكتب الجواب؟').answer).toContain('السؤال')
  expect(ask('مشكلتي لم تُحل عند المكتب').answer).toContain('متابعة طلباتي')
  expect(ask('أحتاج دعمًا').actions?.[0].href).toBe('/campus#review')
})
test('بعد اختيار البرنامج، سؤال الهوية لا يتحول إلى عروض عامة ولا يكشف البرنامج الآخر',()=>{
  for(const question of ['شو برنامجي؟','ما برامجي؟']){
    const answer=answerCampusQuestion({desk:'reception',question,programId:'p1'},multi)!.answer
    expect(answer).toContain('برنامج أول')
    expect(answer).not.toMatch(/برنامج سابق|التقديم مفتوح|طلب قبول منفصل/)
  }
})

test('مسؤولة الإدارة تجيب عن المشاكل من طلبات المقر دون ملخص مالي أو ادعاء سلامة الموقع',()=>{
  for(const requests of [0,3]){
    const ctx:CampusContext={role:'ADMIN',name:'QA',admin:true,staffSummary:'العمليات المدفوعة 91 · الحاضرون 6',programs:[],cards:[],
      staffFacts:{requests:'طلبات المقر المفتوحة '+requests,unpaid:'الفواتير غير المسددة 14'}}
    for(const question of ['هل في مشاكل','هل في مشاكل؟','فيه مشاكل بالمقر؟','في شكاوى؟','هل يوجد بلاغ؟','في مشكلات تقنية؟','هل في أعطال؟']){
      const reply=answerCampusQuestion({desk:'administration',question},ctx)!
      expect(reply.answer).toContain(ctx.staffFacts!.requests)
      expect(reply.answer).not.toMatch(/عمليات|الحاضرون|الفواتير|الموقع سليم/)
      expect(reply.actions?.[0].href).toBe('/admin?tab=campus&section=requests')
    }
    expect(answerCampusQuestion({desk:'administration',question:'هل في مشاكل وكم فاتورة غير مسددة؟'},ctx)?.answer).toContain('14')
  }
})
test('حالات قبول حارس: وضع المقر اليوم والمشاكل والمحاولات بلا تكديس',()=>{
  const admin:CampusContext={role:'ADMIN',name:'QA',admin:true,programs:[],cards:[],
    staffSummary:'طلبات الالتحاق المعلقة 3 · طلبات المقر المفتوحة 2 · الفواتير غير المسددة 14 · الحاضرون خلال آخر ٣٥ ثانية 6 · منهم في التدريب 1 · التماسات إعادة الفتح المعلقة 4 · العمليات المدفوعة 91',
    staffFacts:{admissions:'طلبات الالتحاق المعلقة 3',requests:'طلبات المقر المفتوحة 2',
      issues:'في المقر 2 من البلاغات وطلبات المراجعة المفتوحة.',
      presence:'الحاضرون خلال آخر ٣٥ ثانية 6 · منهم في التدريب 1',
      unpaid:'الفواتير غير المسددة 14',appeals:'التماسات إعادة الفتح المعلقة 4',
      finance:'المبالغ المدفوعة 500',exams:'طلبات مراجعة الدرجات المعلقة 1'}}
  const today=answerCampusQuestion({desk:'reception',question:'شو وضع المقر اليوم'},admin)!
  expect(today.answer).toContain('الحاضرون')
  expect(today.answer).toContain('البلاغات')
  expect(today.answer).not.toMatch(/الالتحاق|الفواتير|التماسات إعادة الفتح|العمليات|المبالغ|مراجعة الدرجات/)
  const problems=answerCampusQuestion({desk:'administration',question:'هل في مشاكل'},admin)!
  expect(problems.answer).toContain('البلاغات')
  expect(problems.answer).not.toMatch(/الالتحاق|الفواتير|الحاضرون|العمليات/)
  // غير المخول لا يرى أرقام الإدارة، ويُجاب من حسابه هو
  const own=answerCampusQuestion({desk:'reception',question:'شو وضع المقر اليوم',programId:'p1'},waiting)!
  expect(own.answer).toContain('انتظار')
  expect(own.answer).not.toMatch(/طلبات الالتحاق المعلقة|الفواتير غير المسددة|الحاضرون|العمليات المدفوعة/)
  const guest=answerCampusQuestion({desk:'reception',question:'شو وضع المقر اليوم'},
    {role:'GUEST',name:null,programs:[],cards:[]})!
  expect(guest.answer).not.toMatch(/طلبات الالتحاق المعلقة|الفواتير غير المسددة|الحاضرون|العمليات المدفوعة/)
  const exams=answerCampusQuestion({desk:'exams-appeals',question:'كم محاولة بقيت شو اخبار الامتحاناتلي؟',programId:'p1'},waiting)!
  expect(exams.answer).toContain('لا يظهر سجل محاولات')
  expect(exams.answer).not.toMatch(/تحويل|الدراسة الذاتية|رسوم|فاتورة|1200/)
})
test('موعد الدفعة لا يحدد موعد امتحان المنتظر',()=>{
  const ctx:CampusContext={...waiting,cards:[...waiting.cards,{desk:'admissions-officer',label:'أنماط الدراسة والدفعة',detail:'موعد الدفعة 12 يناير 2027',title:'برنامج أول',programId:'p1',href:'/apply'}]}
  for(const question of ['طيب متى بتفتح الامتحانات؟','متى موعد الامتحان؟','طيب متى بيفتح؟']){
    const reply=answerCampusQuestion({desk:'exams-appeals',question,programId:'p1'},ctx,'كم محاولة بقيت لي؟')!
    expect(reply.answer).toContain('موعد مؤكد للامتحان')
    expect(reply.answer).not.toContain('12 يناير')
  }
})

test('مقارنة النمطين لا تتحول إلى جدول محاضرات أو تقرير تقدم',()=>{
  const contexts:CampusContext[]=[
    {...active,programs:[{...active.programs[0],studyMode:'AI_SELF_STUDY'}]},
    {...multi,programs:[{...multi.programs[1],studyMode:'HUMAN_LECTURER'}]},
    {...active,role:'ADMIN',programs:[],staffSummary:'ملخص',staffFacts:{schedule:'موعد جلسة'}},
    {...active,role:'SUPERVISOR',programs:[],staffSummary:'ملخص'},
    {...active,role:'UNVERIFIED',programs:[],cards:[]}
  ]
  for(const ctx of contexts) for(const desk of ['reception','lecturer','administration','exams-appeals'] as const){
    const reply=answerCampusQuestion({desk,question:'ما الفرق بين الدراسة الذاتية والمحاضر البشري؟',programId:ctx.programs[0]?.id},ctx)!
    expect(reply.intent).toBe('mode')
    expect(reply.answer).toContain('إطلاق الدفعة')
    expect(reply.answer).toContain('الرسوم')
    expect(reply.answer).not.toMatch(/موعد جلسة|المتبقي التخطيط/)
    if(ctx.programs.length)expect(reply.answer).toContain(ctx.programs[0].title)
  }
})

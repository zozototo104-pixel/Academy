import { describe, expect, test } from 'bun:test'
import { gradeReviewLines } from '../../src/components/campus/campus-academic'
import { answerCampusQuestion, parseCampusQuestion } from '../../src/lib/campus-talk'
import type { CampusContext } from '../../src/lib/campus-context'

const offer = {
  programId: 'offer', desk: 'admissions-officer', title: 'الإدارة العامة', detail: 'دبلوم',
  href: '/apply?program=offer', label: 'فتح طلب الالتحاق',
}
const guest: CampusContext = { name: null, programs: [], cards: [offer] }
const student: CampusContext = {
  name: 'طالب',
  programs: [
    { id: 'p1', title: 'البرنامج الأول', supervisor: 'المشرف الأول' },
    { id: 'p2', title: 'البرنامج الثاني', supervisor: 'المشرف الثاني' },
  ],
  cards: [
    offer,
    ...['p1', 'p2'].map(programId => ({
      programId, desk: 'finance-scholarships', title: 'فاتورة ' + programId,
      detail: 'قيد المراجعة', href: '/dashboard?tab=payments', label: 'مراجعة الفاتورة',
    })),
    { programId: 'p1', desk: 'lecturer', title: 'لقاء خاص', detail: 'غدًا', href: '/dashboard?tab=lectures', label: 'فتح المحاضرات' },
    { programId: 'p1', desk: 'admissions-officer', title: 'طلب قائم', detail: 'بانتظار وثيقة', href: '/apply?tab=track', label: 'تتبّع الطلب' },
  ],
}

function ask(question: string, programId?: string, context = student) {
  return answerCampusQuestion({ desk: 'reception', question, programId }, context)
}

describe('campus service dialogue', () => {
  test('a combined exam question explains taking the exam before requesting approval', () => {
    const answer = ask('كيف أقدم امتحان الفصل وأرفع الدرجة للاعتماد؟', 'p1')?.answer || ''
    expect(answer).toContain('ابدأ امتحان الفصل')
    expect(answer).toContain('تسليم وتصحيح آلي')
    expect(answer).toContain('ارفع نتيجة فصلي للاعتماد')
    expect(ask('انتهى موعد الامتحان كيف أعيده؟', 'p1')?.answer).toContain('التماس')
  })

  test('rejects malformed input and ignores forged identity, context and actions', () => {
    for (const value of [null, [], {}, { desk: 'admin', question: 'طلب' }, { desk: 'advisor', question: ' ' },
      { desk: 'advisor', question: 'x'.repeat(501) }, { desk: 'advisor', question: 'طلب', programId: 1 }]) {
      expect(parseCampusQuestion(value)).toBeNull()
    }
    const query = parseCampusQuestion({ desk: 'advisor', question: ' من مشرفي؟ ', userId: 'p1', cards: student.cards, action: 'send' })
    expect(query).toEqual({ desk: 'advisor', question: 'من مشرفي؟', programId: undefined })
    expect(answerCampusQuestion(query!, guest)?.answer).not.toContain('المشرف الأول')
  })

  test('a visitor asking about their supervisor or lecture is guided to public admissions', () => {
    for (const role of ['GUEST', 'VISITOR'] as const) {
      const context = { ...guest, role }
      for (const [question, desk, guidance] of [
        ['كيف أسأل مشرفي؟', 'advisor', 'يظهر اسم المشرف بعد القبول والتعيين'],
        ['كيف أحضر محاضرتي؟', 'lecturer', 'تظهر محاضرات الدفعة بعد تفعيل الدراسة بمحاضر بشري'],
      ] as const) {
        const reply = ask(question, undefined, context)
        expect(reply?.desk).toBe(desk)
        expect(reply?.answer).toContain(guidance)
        expect(reply?.actions).toEqual([{ href: '/apply', label: 'البرامج والتقديم' }])
      }
    }
  })

  test('public catalogue is never evidence of enrolment or supervisor assignment', () => {
    expect(ask('كيف أسجل في برنامج الإدارة العامة؟', 'p1')?.answer).toContain('الإدارة العامة')
    expect(ask('كيف أسجّل؟', 'offer', guest)?.answer).toContain('الإدارة العامة')
    expect(ask('من مشرفي؟', 'offer', guest)?.answer).toContain('كزائر')
    expect(ask('هل دفعت؟', 'p1', guest)).toBeNull()
    expect(ask('من مشرفي؟', 'foreign')).toBeNull()
    expect(ask('من مشرفي؟', 'offer', { ...student, programs: student.programs.slice(0, 1) })?.answer).not.toContain('المشرف الأول')
  })

  test('requires disambiguation and excludes other programs and other desks', () => {
    expect(ask('ما حالة فاتورتي؟')?.answer).toContain('اختر البرنامج')
    const bill = ask('هل دَفَعْتُ؟', 'p1')
    expect(bill?.desk).toBe('finance-scholarships')
    expect(bill?.answer).toContain('فاتورة p1')
    expect(bill?.answer).not.toContain('p2')
    expect(bill?.answer).not.toContain('لقاء خاص')
    expect(ask('من مشرفي؟', 'p2')?.answer).toContain('المشرف الثاني')
    expect(ask('موعد محاضرة الدفعة؟', 'p1')?.answer).toContain('لقاء خاص')
    expect(ask('ما حالة طلبي؟', 'p1')?.answer).toContain('بانتظار وثيقة')
    expect(ask('كيف أسجل؟', 'p1')?.answer).not.toContain('بانتظار وثيقة')
  })

  test('does not approve refunds or report unrelated invoices as grants', () => {
    expect(ask('استرداد فاتورة', 'p1')?.answer).toContain('فاتورة p1')
    expect(ask('استرداد فاتورة', 'p1')?.answer).toContain('لا يُعتمد')
    expect(ask('منحة', 'p1')?.answer).not.toContain('فاتورة p1')
    expect(ask('تقديم التماس', 'p1')?.desk).toBe('exams-appeals')
    expect(ask('أريد شهادة التخرج', 'p1')?.desk).toBe('research')
    expect(ask('أبحث عن مشرفي', 'p2')?.desk).toBe('advisor')
    expect(ask('حالة رسالة الماجستير')?.desk).toBe('research')
    expect(parseCampusQuestion({ desk: 'faculty-exams', question: 'تقييم' })?.desk).toBe('exams-appeals')
    expect(ask('تسجيل الدخول')?.desk).toBe('support')
    expect(ask('سؤال غامض')?.answer).not.toContain('من سجلك')
    expect(ask('سؤال غامض')?.answer).toContain('مراجعة بشرية')
  })
})

test('scholarship availability is computed before the display cap and preserves named grants', () => {
  const full = Array.from({ length: 8 }, (_, i) => ({
    desk: 'finance-scholarships', title: 'حملة مغلقة ' + i, detail: 'المقاعد ممتلئة',
    href: '/apply?program=p1', label: 'منحة ممتلئة', programId: 'p1',
  }))
  const open = { ...full[0], title: 'منحة رسالة', detail: 'مقعد متبقٍ', label: 'مراجعة المنحة' }
  const ctx: CampusContext = { ...guest, grantStatus: 'verified', cards: [...full, open] }
  const ask = (question: string, context: CampusContext = ctx) =>
    answerCampusQuestion({ desk: 'finance-scholarships', question }, context)
  const broad = ask('شو في منح متاحة؟')
  expect(broad?.answer).toContain('منحة رسالة')
  expect(broad?.answer).not.toContain('لا تظهر منح متاحة')
  const named = ask('شو وضع المنحة حملة مغلقة 3')
  expect(named?.answer).toContain('حملة مغلقة 3')
  expect(named?.answer).toContain('المقاعد ممتلئة')
  expect(named?.answer).not.toContain('منحة رسالة')
  expect(ask('شو في منح متاحة؟', { ...ctx, cards: [] })?.answer).toContain('لا تظهر منح عامة متاحة حاليًا في الأكاديمية')
  const failed = ask('شو في منح متاحة؟', { ...ctx, cards: [], grantStatus: 'unverified' })
  expect(failed?.answer).toContain('تعذّر التحقق')
  expect(failed?.answer).not.toContain('لا تظهر منح عامة متاحة')
  const selected = answerCampusQuestion({ desk: 'finance-scholarships', question: 'شو في منح متاحة؟', programId: 'p2' }, { ...student, grantStatus: 'verified', cards: [] })
  expect(selected?.answer).toContain('لا تظهر منح متاحة حاليًا لبرنامج «البرنامج الثاني»')
})

test('same-name campaigns prioritize open places and distinct overlap never substitutes an offer', () => {
  const desk = 'finance-scholarships' as const
  const rule = (programId: string, title: string, open: boolean) => ({
    programId, desk, title, label: open ? 'مراجعة المنحة' : 'منحة ممتلئة',
    href: '/apply?program=' + programId, detail: programId + (open ? ' مفتوحة' : ' مغلقة'),
  })
  const context = (cards: CampusContext['cards']): CampusContext => ({ ...student, cards, grantStatus: 'verified' })
  const key = 'منحة الأمل'
  const long = 'منحة الأمل الجديدة'
  const ask = (question: string, cards: CampusContext['cards'], programId?: string) =>
    answerCampusQuestion({ desk, question, programId }, context(cards))
  const nine = Array.from({ length: 9 }, (_, i) => rule('program-' + i, key, i === 8))
  expect(ask('هل منحة الأمل متاحة؟', nine)?.answer).toContain('program-8 مفتوحة')
  const split = [rule('p1', key, true), rule('p2', long, true)]
  const unavailable = ask('هل منحة الأمل الجديدة متاحة؟', split, 'p1')
  expect(unavailable?.answer).toContain('لا تظهر المنحة المذكورة للبرنامج المحدد')
  expect(unavailable?.actions).toEqual([])
  const same = [rule('p1', key, true), rule('p1', long, false), rule('p2', long, true)]
  expect(ask('هل منحة الأمل الجديدة متاحة؟', same, 'p1')?.answer).not.toContain('p1 مفتوحة')
  const comparison = ask('الفرق بين منحة الأمل ومنحة الأمل الجديدة؟', same, 'p1')
  expect(comparison?.answer).toContain('p1 مفتوحة')
  expect(comparison?.answer).toContain('p1 مغلقة')
  expect(comparison?.answer).not.toContain('p2')
})

test('desk replies provide the actual room and distinguish books, lectures and practice',()=>{
  expect(ask('وين المحاضرات؟')?.hallId).toBe('lecture-hall')
  expect(ask('وديني على قاعه المحاضرات')?.hallId).toBe('lecture-hall')
  expect(ask('وين قاعة التخرج؟')?.hallId).toBe('graduation')
  expect(ask('بدي اختبار تجريبي')?.hallId).toBe('practice')
  expect(ask('بدي امتحن')?.intent).toBe('appeal')
  expect(ask('بدي ارفع درجتي')?.intent).toBe('appeal')
  expect(ask('بدي كتاب',undefined,guest)?.intent).toBe('library')
  expect(ask('بدي المحاضرات الورقية')?.intent).toBe('library')
  expect(ask('موعد المحاضرة')?.intent).toBe('lecture')
  expect(ask('وين مكتب الدعم؟')?.desk).toBe('support')
})
test('every office can explain the lift and lightweight alternative',()=>{
  for(const desk of ['reception','lecturer','advisor','support'] as const){
    const reply=answerCampusQuestion({desk,question:'كيف أطلع للطابق الثاني بالمصعد؟'},guest)
    expect(reply?.answer).toContain('المصعد ↕')
    expect(reply?.answer).toContain('أنت هنا')
    expect(reply?.answer).toContain('العرض الخفيف')
  }
})

test('desk answers include scoped actions for supervision, waiting and paid invoices',()=>{
  const view:CampusContext={name:'QA',programs:[{id:'p',title:'دبلوم',supervisor:'مشرف تجريبي'}],cards:[
    {desk:'finance-scholarships',programId:'p',title:'فاتورة QA-247',detail:'مدفوعة · 20 USD · إيصال RC-24',href:'/dashboard?tab=payments',label:'سجل المدفوعات'},
    {desk:'admissions-officer',programId:'p',title:'دبلوم',detail:'تحويل مجاني قبل الإطلاق',href:'/dashboard',label:'التحويل مجانًا إلى الدراسة بالذكاء الاصطناعي'},
  ]}
  const ask=(question:string)=>answerCampusQuestion({desk:'finance-scholarships',question},view)
  expect(ask('كيف أتواصل مع مشرفي؟')?.answer).toContain('مشرف تجريبي')
  expect(ask('كيف أتواصل مع مشرفي؟')?.actions?.[0].href).toContain('tab=supervision')
  expect(ask('كيف أحول من البشري إلى الذاتي؟')?.actions?.[0].href).toBe('/dashboard')
  expect(ask('كيف أدفع؟')?.answer).toContain('RC-24')
  expect(answerCampusQuestion({desk:'reception',question:'كيف أراقب الطلاب؟'},{...guest,admin:true,name:'QA'})?.hallId).toBe('study-hall')
})

test('visitor questions distinguish publication, graduation and lecture attendance', () => {
  const publication = ask('كيف أنشر بحث علمي وأتابع التحكيم؟', undefined, guest)
  expect(publication?.researcher).toBe(true)
  expect(publication?.answer).toContain('بوابة الباحث')
  expect(publication?.answer).not.toContain('بحث التخرج')
  const graduation = ask('أنا تخرجت كيف أستلم شهادتي وأحضر حفل التخرج؟', undefined, guest)
  expect(graduation?.answer).toContain('استعادة الصورة')
  expect(graduation?.actions?.[0].href).toBe('/campus/graduation')
  expect(ask('كيف أدخل محاضرة مباشرة على زوم وهل يُحسب حضوري؟', undefined, guest)?.answer).toContain('المشرف يؤكد')
})

test('tuition appeal reads only the selected plan and does not open an exam appeal', () => {
  const context = { ...student, role: 'STUDENT' as const, cards: [
    ...student.cards,
    ...['p1','p2'].map(programId => ({ programId, title: programId, label: 'خطة الرسوم والتقسيط',
      detail: 'المتبقي '+(programId==='p1' ? '800' : '450'), desk: 'finance-scholarships', href: '/dashboard?tab=payments' })),
    { programId:'p1', title:'طلب', label:'حالة التقسيط', detail:'قيد المراجعة', desk:'finance-scholarships', href:'/dashboard?tab=payments' },
  ] }
  for (const question of ['شو صار في التماس التقسيط؟','أقساط','التماس تقسيط']) {
    const reply = ask(question,'p1',context)
    expect(reply?.answer).toContain('المتبقي 800')
    expect(reply?.answer).toContain('قيد المراجعة')
    expect(reply?.answer).not.toContain('450')
    expect(reply?.actions?.map(a=>a.href)).toEqual(['/dashboard?tab=payments'])
  }
})

test('tuition decisions use the admission queue only for administration', () => {
  const staff = { ...guest, name:'موظف', staffSummary:'ملخص', staffFacts:{
    installments:'طلبات التقسيط 7', appeals:'إعادة فتح 4', finance:'فواتير المعيّنين 2',
  } }
  const admin = ask('كم التماس تقسيط؟', undefined, {...staff, role:'ADMIN', admin:true})
  expect(admin?.answer).toContain('طلبات التقسيط 7')
  expect(admin?.answer).not.toContain('إعادة فتح')
  expect(admin?.actions?.[0].href).toBe('/admin?tab=admissions')
  const supervisor = ask('كم التماس تقسيط؟', undefined, {...staff, role:'SUPERVISOR'})
  expect(supervisor?.answer).toContain('فواتير المعيّنين 2')
  expect(supervisor?.answer).not.toContain('طلبات التقسيط 7')
  expect(supervisor?.actions?.[0].href).toStartWith('/supervisor')
})

test('grade review follows the selected attempt, separate from a reopening', () => {
  const question = 'بدي أقدم التماس مراجعة درجة امتحان الوحدة'
  const href = '/dashboard/program/p1?section=appeals'
  const programs = student.programs.map(p=>({...p,state:'active' as const}))
  const review = { title:'القراءة', canAppeal:false, status:'PENDING', response:'قرار خاص' }
  for (const [status, expected] of [['PENDING','قيد الدراسة'],['REVIEWED','قرار خاص']]) {
    const detail = gradeReviewLines([{...review,status}]).join('\n')
    const context = { ...student, programs, role:'STUDENT', cards:[
      { title:'الفصل', label:'حالة الفصل والالتماس', programId:'p1', href, detail:'لا التماس إعادة فتح', desk:'exams-appeals' },
      { title:'النتائج', label:'مراجعة درجات الامتحانات', programId:'p1', href, detail, desk:'exams-appeals' },
    ] }
    const result = ask(question,'p1',context)
    expect(result?.answer).toContain(expected)
    expect(result?.answer).not.toContain('إعادة فتح')
    expect(result?.actions?.[0].href).toBe(href)
    if (status==='PENDING') expect(result?.answer).not.toContain('قرار خاص')
    expect(ask(question,'p2',context)?.answer).not.toContain('قرار خاص')
    expect(ask(question,undefined,context)?.answer).toContain('اختر البرنامج')
  }
  expect(gradeReviewLines(undefined).join()).toContain('تعذّر')
  expect(gradeReviewLines([])).toEqual([])
})

test('publication goes to the account researcher portal and never borrows a programme thesis',()=>{
  const result=ask('كيف أنشر بحث علمي وأتابع التحكيم؟',undefined,{ ...student,role:'STUDENT' })
  expect(result?.intent).toBe('researcher')
  expect(result?.actions?.map(a=>a.href)).toEqual(['/dashboard?tab=researcher'])
  expect(result?.answer).not.toContain('التخرج')
  expect(ask('كيف أنشر بحث علمي؟', undefined, {...guest,role:'GUEST'})?.actions?.some(a=>a.href.includes('tab=researcher'))).not.toBe(true)
})

test('grade review count opens the exam queue, separate from campus requests',()=>{
  const context:CampusContext={admin:true,role:'ADMIN',name:'QA',programs:[],cards:[],
    staffSummary:'ملخص',staffFacts:{requests:'بلاغات 91',exams:'مراجعات درجات 17'}}
  const ask=(question:string)=>answerCampusQuestion({desk:'administration',question},context)
  const exam=ask('كم طلب مراجعة درجة؟')
  expect(exam?.answer).toContain('درجات 17')
  expect(exam?.answer).not.toContain('بلاغات')
  expect(exam?.actions?.[0].href).toBe('/admin?tab=attempts')
  expect(ask('كم طلب مراجعة مفتوح؟')?.answer).toContain('بلاغات 91')
})

test('a newer accreditation never displaces the earlier completion in replies',()=>{
  const card={desk:'research',programId:'p',title:'QA',href:'/dashboard?tab=certs'}
  const context:CampusContext={name:'QA',role:'STUDENT',
    programs:[{id:'p',state:'GRADUATED',title:'QA',supervisor:null}],cards:[
      {...card,label:'فتح الشهادات',detail:'ACC-2'},
      {...card,label:'شهادة إتمام البرنامج',completionId:'c',detail:'CERT-7 ممتاز'},
      {...card,programId:'other',label:'شهادة إتمام البرنامج',completionId:'d',detail:'PRIVATE'},
    ]}
  for(const question of ['ماذا عن المحاضرات والرسالة والشهادة؟','شهاداتي؟','كيف أنزل شهادتي؟','بدي الشهادة فقط']){
    const reply=answerCampusQuestion({question,desk:'research',programId:'p'},context)
    expect(reply?.answer).toContain('CERT-7 ممتاز')
    expect(reply?.answer).not.toContain('PRIVATE')
    expect(reply?.answer.indexOf('CERT-7')).toBeLessThan(reply!.answer.indexOf('ACC-2'))
  }
})

test('a catalogue card alone cannot answer a personal thesis question',()=>{
  const context:CampusContext={...student,role:'STUDENT',cards:[...student.cards,offer]}
  expect(answerCampusQuestion({desk:'research',programId:'offer',question:'شو وضع رسالتي؟'},context)).toBeNull()
})

test('a public keyword never turns an unverified personal request into guest advice',()=>{
  const context:CampusContext={...guest,role:'UNVERIFIED',name:'ليلى'}
  for(const question of ['شو برنامجي وشو عليا قراءة','شو محاولاتي في البرنامج؟','وين محاضراتي بعد التسجيل؟','شو فواتيري وطرق الدفع؟']){
    const reply=answerCampusQuestion({desk:'lecturer',question},context)
    expect(reply?.intent).toBe('verify-email')
    expect(reply?.answer).toContain('ليلى')
    expect(reply?.answer).not.toContain('كزائر')
  }
  expect(answerCampusQuestion({desk:'lecturer',question:'ما البرامج والمنح المتاحة؟'},context)?.intent).not.toBe('verify-email')
})
test('when study is closed, the office uses the same phase explanation as the door',()=>{
  const note='تم تعيين المشرف بانتظار التفعيل'
  const context:CampusContext={role:'STUDENT',name:'QA',cards:[],programs:[{title:'QA',id:'p',state:'active',note,study:false,supervisor:null}]}
  for(const question of ['شو برنامجي وشو عليا قراءة','شو عليا امتحانات','كم محاولة بقيت لي؟']){
    expect(answerCampusQuestion({desk:'lecturer',question,programId:'p'},context)?.answer).toContain(note)
  }
})

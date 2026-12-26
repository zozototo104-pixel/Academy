import {campusStaffUnsupportedNegation} from './campus-admin-fields'
export const supervisorCountLabels={
  currentStudents:'طالب بتسجيل جارٍ',currentEnrollments:'تسجيل جارٍ',graduatedEnrollments:'تسجيل مكتمل',expiredEnrollments:'تسجيل منتهٍ',
  pendingAssignments:'واجب بانتظار التصحيح',pendingUnitGradeReviews:'مراجعة درجة وحدة معلقة',pendingFinalGradeReviews:'مراجعة نتيجة فصل معلقة',
  pendingReopenAppeals:'التماس إعادة فتح معلق',pendingOfficeRequests:'طلب مكتب معلق',assignedTheses:'إجمالي ملفات بحث التخرج المعيّنة (بكل الحالات)',
  submittedTheses:'بحث تخرج مسلّم بانتظار المتابعة',scheduledTheses:'بحث تخرج مجدول للمناقشة',approvedTheses:'بحث تخرج اعتُمدت نتيجته',revisionTheses:'بحث تخرج يحتاج تعديل الخطة أو البحث أو النسخة النهائية',
  upcomingLectures:'محاضرة جارية أو قادمة',unpaidInvoices:'فاتورة غير مسددة مرتبطة بنطاق إشرافك',
} as const
export type CampusSupervisorField=keyof typeof supervisorCountLabels
const normalize=(q:string)=>q.normalize('NFKC').replace(/[أإآٱ]/g,'ا').replace(/[ً-ْـ]/g,'').replace(/ة/g,'ه').replace(/ى/g,'ي')
export function campusSupervisorCountFields(question:string):CampusSupervisorField[]{
  const q=normalize(question),out:CampusSupervisorField[]=[]
  if(campusStaffUnsupportedNegation(q))return out
  if(!/كم|قديش|عدد|اجمالي|مجموع|احص|شو (?:عندي|علي)|تقرير/.test(q))return out
  const pending=/بانتظار|معلق|قيد|مطلوب|ضايل|باقي|للتصحيح/
  const active=/حالي|جاري|نشط|فعال/
  const add=(field:CampusSupervisorField,subject:RegExp,state:RegExp)=>{if(subject.test(q)&&state.test(q))out.push(field)}
  add('currentStudents',/طلاب|طلابي|طالب|طلبه/,active)
  add('currentEnrollments',/تسجيل/,active)
  add('graduatedEnrollments',/تسجيل/,/تخرج|مكتمل/)
  add('expiredEnrollments',/تسجيل/,/منتهي|انتهي|منقضي/)
  add('pendingAssignments',/واجب|تكليف/,pending)
  if(pending.test(q))add('pendingUnitGradeReviews',/مراجع|اعتراض|التماس/,/درجه وحد|نتيجه وحد/)
  if(pending.test(q))add('pendingFinalGradeReviews',/مراجع|اعتراض|التماس/,/درجه فصل|نتيجه فصل/)
  if(pending.test(q))add('pendingReopenAppeals',/اعتراض|التماس/,/اعاده فتح/)
  add('pendingOfficeRequests',/طلب مكتب|طلبات المكتب|طلبات موعد/,pending)
  const thesisSubject=/بحث|بحوث|رساله|رسائل|اطروحه/
  add('submittedTheses',thesisSubject,/(?:تم )?تسليم|مسلم/)
  add('scheduledTheses',thesisSubject,/مجدول|موعد المناقشه/)
  add('approvedTheses',thesisSubject,/اعتمدت? النتيج|نتيج.*معتمد|مكتمل|(?:تم )?اعتماد.*نتيج/)
  add('revisionTheses',thesisSubject,/يحتاج.*تعديل|مطلوب.*تعديل|بانتظار.*تعديل/)
  if(!out.some(field=>['submittedTheses','scheduledTheses','approvedTheses','revisionTheses'].includes(field)))add('assignedTheses',/بحث تخرج|بحوث تخرج|رسائل تخرج/,/معين|مكلف|عندي/)
  add('upcomingLectures',/محاضر/,/قادمه|جاريه|مجدوله/)
  add('unpaidInvoices',/فاتور|فواتير/,/غير (?:مدفوع|مسدد)|(?:ما|لم) (?:اندفع|تندفع|تسدد|تندفع)|غير محصل/)
  return [...new Set(out)]
}

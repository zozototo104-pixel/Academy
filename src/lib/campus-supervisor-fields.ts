import {campusStaffUnsupportedNegation} from './campus-admin-fields'
export const supervisorCountLabels={
  currentStudents:'طالب بتسجيل جارٍ',currentEnrollments:'تسجيل جارٍ',graduatedEnrollments:'تسجيل مكتمل',expiredEnrollments:'تسجيل منتهٍ',
  pendingAssignments:'واجب بانتظار التصحيح',pendingUnitGradeReviews:'مراجعة درجة وحدة معلقة',pendingFinalGradeReviews:'مراجعة نتيجة فصل معلقة',
  pendingReopenAppeals:'التماس إعادة فتح معلق',pendingOfficeRequests:'طلب مكتب معلق',assignedTheses:'بحث تخرج معيّن',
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
  add('assignedTheses',/بحث تخرج|بحوث تخرج|رسائل تخرج/,/معين|مكلف|عندي/)
  add('upcomingLectures',/محاضر/,/قادمه|جاريه|مجدوله/)
  add('unpaidInvoices',/فاتور|فواتير/,/غير (?:مدفوع|مسدد)|(?:ما|لم) (?:اندفع|تندفع|تسدد|تندفع)|غير محصل/)
  return [...new Set(out)]
}

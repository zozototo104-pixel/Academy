import type {DirectorAcademicReviewStatus} from '@/lib/campus-director-brief-academic'

const academicKind={UNIT:'مراجعة درجة الوحدة',SEMESTER:'مراجعة درجة الفصل',EXCEPTIONAL:'مراجعة استثنائية'}
const academicState={PENDING:'معلّقة',REVIEWED:'تمت المراجعة',OPEN:'مفتوحة',DECIDED:'سُجّل قرار نصي'}
export type Brief={date:string;title:string;subject:string;request:string;decision:string|null;academicStatuses?:DirectorAcademicReviewStatus[]|null}
export function DirectorBrief({brief}:{brief:Brief|null}){
  if(!brief)return <p>تعذّر مطابقة ملف الرفض الأصلي. تحقّق من السجل قبل المتابعة.</p>
  return <details className="space-y-2 rounded-xl border p-3 text-sm [overflow-wrap:anywhere]">
    <summary className="min-h-11 cursor-pointer font-bold">{brief.title} · {brief.subject}</summary>
    <p>الطلب الأصلي · {brief.request||'لا يوجد شرح محفوظ'}</p>
    <p>الرفض بتاريخ {new Date(brief.date).toLocaleString('ar',{timeZone:'Asia/Gaza'})} بتوقيت غزة</p>
    <p>السبب · {brief.decision||'لم يُسجّل سبب في القرار الأصلي'}</p>
    {brief.academicStatuses===null&&<p>تعذّر التحقق من حالات المراجعة الأكاديمية ذات الصلة.</p>}
    {!!brief.academicStatuses?.length&&<section aria-label="حالات المراجعة الأكاديمية">
      <h3 className="font-bold">حالات المراجعة من السجل الأكاديمي</h3>
      <ul>{brief.academicStatuses.map(row=><li key={row.source}>{academicKind[row.source]} · {academicState[row.state]}</li>)}</ul>
      <p>هذه الحالات للقراءة فقط، ولا تثبت تغيير درجة أو تنفيذ التوصية.</p>
    </section>}
  </details>
}

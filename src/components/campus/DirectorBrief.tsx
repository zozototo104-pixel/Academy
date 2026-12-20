export type Brief={date:string;title:string;subject:string;request:string;decision:string|null}
export function DirectorBrief({brief}:{brief:Brief|null}){
  if(!brief)return <p>تعذّر مطابقة ملف الرفض الأصلي. تحقّق من السجل قبل المتابعة.</p>
  return <details className="space-y-2 rounded-xl border p-3 text-sm [overflow-wrap:anywhere]">
    <summary className="min-h-11 cursor-pointer font-bold">{brief.title} · {brief.subject}</summary>
    <p>الطلب الأصلي · {brief.request||'لا يوجد شرح محفوظ'}</p>
    <p>الرفض بتاريخ {new Date(brief.date).toLocaleString('ar',{timeZone:'Asia/Gaza'})} بتوقيت غزة</p>
    <p>السبب · {brief.decision||'لم يُسجّل سبب في القرار الأصلي'}</p>
  </details>
}

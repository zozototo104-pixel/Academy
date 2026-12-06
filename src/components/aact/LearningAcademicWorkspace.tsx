'use client'

import {useCallback,useEffect,useState} from 'react'
import {api} from '@/lib/store'
import {Button} from '@/components/ui/button'
import {Card,CardContent} from '@/components/ui/card'
import {Badge} from '@/components/ui/badge'
import type {academicSemesterReport} from '@/lib/learning-academic-monitor'

type Semester=ReturnType<typeof academicSemesterReport>
type Report={snapshot?:{capturedAt:string;planRevision:number;summary:string}|null;questionGeneration?:Record<string,number>;rechecks?:Record<string,number>;planStatus:string;revision:number;assessmentPlan:string;officialApproval:boolean;officialStatus:string;semestersDeclared:number|null;semesters:Semester[];generatedAt:string}
const issues:Record<string,string>={missingBooks:'لا توجد كتب مسجلة للفصل',partialBookPages:'قراءة صفحات غير مكتملة. راجع سجل القراءة وأعد معالجة الصفحات المتبقية أو المتعذرة.',sourceAnalysis:'بعض الكتب لا تحتوي نصًا مخزنًا وعناصر معرفة',unitReview:'وحدات ناقصة أو غير معتمدة أو أهداف غير مكتملة',unitExams:'اختبارات وحدات تحتاج إعدادًا أو أسئلة',semesterExams:'راجع حالة الامتحان والأسئلة المعلقة واكتمال معايير النشر',assignmentRubric:'واجب منشور يحتاج مراجعة معايير التصحيح',materialReceipt:'مواد تجاوزت موعد التسليم أو سُجل استلامها دون مصدر'}
const states:Record<string,string>={APPROVED:'معتمد',DRAFT:'مسودة',NEEDS_REVISION:'يحتاج تعديلًا',READY:'جاهز',REVIEW:'قيد المراجعة',GENERATING:'قيد التوليد',FAILED:'فشل',PUBLISHED:'منشور',ARCHIVED:'مؤرشف',SUBMITTED:'مرفوع للاعتماد',NEEDS_PREPARATION:'يحتاج تجهيزًا',IN_PREPARATION:'قيد التجهيز',READY_FOR_REVIEW:'جاهز للمراجعة'}
const state=(s:string)=>states[s]||s
function Count({label,done,total}:{label:string;done:number;total:number}){
  return <div className="space-y-1"><div className="flex justify-between gap-2 text-xs"><span>{label}</span><span dir="ltr" className="tabular-nums">{done} / {total}</span></div><progress className="block h-2 w-full" aria-label={label} value={Math.min(done,total)} max={Math.max(1,total)}/></div>
}
function SemesterCard({item}:{item:Semester}){
  const c=item.counts
  return <article className="min-w-0 space-y-3 rounded-xl border p-3">
    <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="font-black">الفصل {item.semester}</h4><Badge variant="outline">{item.issues.length?'نقاط متابعة: '+item.issues.length:'لا نقص ظاهر في مؤشرات المتابعة'}</Badge></div>
    <div className="grid gap-3 sm:grid-cols-2">
      <Count label="كتب لها نص مخزن وبنك معرفة" done={c.analyzedBooks} total={c.books}/>
      <Count label="وحدات معتمدة ذات أهداف" done={c.approvedUnitsWithObjectives} total={c.units}/>
      <Count label="اختبارات الوحدات الجاهزة" done={c.readyUnitExams} total={c.unitExams}/>
      <Count label="امتحانات الفصل المعنية الجاهزة" done={c.readySemesterExams} total={c.semesterExams}/>
      <Count label="الواجبات المنشورة" done={c.publishedAssignments} total={c.assignments}/>
      <Count label="المواد المؤكدة ذات المصدر المسجل" done={c.confirmedMaterials} total={c.materials}/>
    </div>
    {c.scheduledMaterials>0&&<p className="text-xs">مواد مجدولة لم يحن موعدها: {c.scheduledMaterials}</p>}
    {c.pendingConfirmation>0&&<p className="text-xs">مواد مستلمة تنتظر التأكيد: {c.pendingConfirmation}</p>}
    {c.overdueMaterials>0&&<p className="text-xs font-bold text-red-700">مواد متأخرة: {c.overdueMaterials}</p>}
    {item.issues.length>0&&<ul className="space-y-1 rounded-lg bg-amber-50 p-3 text-xs leading-6 text-amber-950">{item.issues.map(i=><li key={i}>• {issues[i]||i}</li>)}</ul>}
    <details className="rounded-lg bg-slate-50 p-3">
      <summary className="cursor-pointer text-sm font-bold">تفاصيل المواد والتقييمات</summary>
      <div className="mt-3 space-y-3 text-xs">
        <div><h5 className="font-black">الكتب ({c.books})</h5>{item.books.length===0?<p>لا يوجد.</p>:item.books.map(b=><p key={b.id} className="break-words border-b py-2">{b.title} — {b.hasStoredText?'نص مخزن':'بلا نص مخزن'}، عناصر المعرفة: {b.knowledgeItems} ({b.linkReadStatus||'لم تسجل القراءة'}) · {b.pages?`صفحات مرّ عليها القارئ: ${b.pages.processed}/${b.pages.total}، جزئية أو متعذرة: ${b.pages.failedOrPartial}`:'لا يوجد سجل صفحات مثبت للمهمة الحالية'}</p>)}</div>
        <div><h5 className="font-black">الوحدات ({c.units})</h5>{item.units.length===0?<p>لا يوجد.</p>:item.units.map(u=><p key={u.id} className="break-words border-b py-2">{u.title} — {state(u.status)}، {u.hasObjectives?'أهداف مسجلة':'أهداف ناقصة'}{u.exam?' · اختبار '+state(u.exam.status)+' ('+u.exam.questionCount+' أسئلة بنقاط)':''}{u.exam?.needsReview?' · يوجد سؤال يحمل علامة المراجعة':''}</p>)}</div>
        <div><h5 className="font-black">امتحانات الفصل</h5>{item.exams.length===0?<p>لا يوجد.</p>:item.exams.map(e=><p key={e.id} className="break-words border-b py-2">{e.title} — {state(e.status)}، أسئلة منشورة بنقاط {e.publishedQuestions} / {e.questionCount}{e.pendingQuestions>0?` · بانتظار المراجعة: ${e.pendingQuestions}`:''}{e.designated?' · معني بالتقييم الحالي':' · مسودة قديمة غير معنية'}</p>)}</div>
        <div><h5 className="font-black">الواجبات</h5>{item.assignments.length===0?<p>لا يوجد.</p>:item.assignments.map(a=><p key={a.id} className="break-words border-b py-2">{a.title} — {state(a.status)}، النقاط {a.points}، الوزن المسجل {a.weight}، {a.hasRubric?'معايير تصحيح مسجلة':'معايير غير مسجلة'}</p>)}</div>
      </div>
    </details>
  </article>
}
export function LearningAcademicWorkspace({programId}:{programId:string}){
  const [report,setReport]=useState<Report|null>(null)
  const [error,setError]=useState('')
  const [loading,setLoading]=useState(true)
  const load=useCallback(async()=>{
    setLoading(true)
    try{setReport(await api<Report>('/api/learning-academic-monitor?programId='+encodeURIComponent(programId)));setError('')}
    catch(e){setReport(null);setError(e instanceof Error?e.message:'تعذر تحميل مؤشرات الرقابة')}
    finally{setLoading(false)}
  },[programId])
  useEffect(()=>{
    const timer=window.setTimeout(()=>{void load()},0)
    return ()=>window.clearTimeout(timer)
  },[load])
  return <Card><CardContent className="min-w-0 space-y-4 p-4">
    <div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="font-black">الرقابة الأكاديمية والتقييمات</h3><p className="text-xs leading-6 text-slate-600">متابعة فعلية للفصول من السجلات الحالية، دون توليد جديد أو تغيير درجات أو صلاحيات الطالب.</p></div><Button type="button" variant="outline" disabled={loading} onClick={load}>تحديث المؤشرات</Button></div>
    {error&&<p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
    {loading?<p role="status" className="text-xs">جارٍ تحميل مؤشرات الرقابة…</p>:report&&<>
      <div className="space-y-2 rounded-xl border p-3"><p className="text-sm font-bold">اعتماد المنهج الرسمي: {report.officialApproval?'معتمد':state(report.officialStatus)}</p><p className="text-xs">الخطة التنظيمية: {state(report.planStatus)} — إصدار {report.revision}</p>{!report.semestersDeclared&&<p className="text-xs text-amber-800">عدد الفصول غير محدد رسميًا؛ يعرض التقرير نطاقًا تقديريًا من السجلات الحالية.</p>}<p className="whitespace-pre-wrap break-words text-xs leading-6">{report.assessmentPlan||'لم تُسجل خطة تقييم بعد.'}</p></div>
      {report.questionGeneration&&<div className="rounded-xl border p-3 text-xs"><h4 className="font-bold">مهام توليد بنك الأسئلة المسجلة للبرنامج</h4><p>بانتظار التنفيذ: {report.questionGeneration.QUEUED??0}، جارية: {report.questionGeneration.RUNNING??0}، متوقفة مؤقتًا: {report.questionGeneration.PAUSED??0}، مكتملة: {report.questionGeneration.COMPLETED??0}، فاشلة: {report.questionGeneration.FAILED??0}. لا تعني هذه الأعداد أن الأسئلة معتمدة.</p></div>}
      {report.rechecks&&<div className="rounded-xl border p-3 text-xs"><h4 className="font-bold">مهام إعادة التحقق من بنك أسئلة البرنامج</h4><p>بانتظار التحقق: {report.rechecks.PENDING??0}، جارية: {report.rechecks.RUNNING??0}، مكتملة: {report.rechecks.DONE??0}، فاشلة: {report.rechecks.FAILED??0}، متخطاة: {report.rechecks.SKIPPED??0}. اكتمال مهمة تحقق ليس اعتمادًا للسؤال، ولا يثبت توفر المزود الآن.</p></div>}
      <div className="rounded-xl border p-3 text-xs leading-6">
        <h4 className="font-bold">آخر تقرير دوري للمتابعة</h4>
        {report.snapshot ? <>
          <p>{report.snapshot.summary}</p>
          <p className="text-slate-600">إصدار {report.snapshot.planRevision} · {new Date(report.snapshot.capturedAt).toLocaleString('ar-EG')}</p>
        </> : <p className="text-slate-600">لم يُسجَّل تقرير دوري لإصدار الخطة الحالي بعد. المؤشرات الحالية معروضة أدناه.</p>}
      </div>
      {report.semesters.map(s=><SemesterCard key={s.semester} item={s}/>)}
      <p className="text-xs leading-6 text-slate-500">المؤشرات للتنسيق وليست اعتمادًا أكاديميًا أو شهادة باكتمال قراءة الكتب أو صحة الأسئلة. الأنشطة والامتحانات وأوزانها تُدار من مساراتها الحالية. آخر تحديث: {new Date(report.generatedAt).toLocaleString('ar-EG')}</p>
    </>}
  </CardContent></Card>
}

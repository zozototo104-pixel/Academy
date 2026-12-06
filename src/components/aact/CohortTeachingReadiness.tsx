'use client'
import {useCallback,useEffect,useState} from 'react'
import {api} from '@/lib/store'
import {Button} from '@/components/ui/button'
import {Textarea} from '@/components/ui/textarea'
import {Badge} from '@/components/ui/badge'
type Readiness={cohortId:string;cohortRevision:number;revision:number;status:'NOT_RECOMMENDED'|'RECOMMENDED'|'APPROVED'|'STALE';issues:string[];note:string;firstLecture:{id:string;title:string;startsAt:string;endsAt:string;provider:string;lecturer:string|null}|null;officialCurriculumApproved:boolean}
const issueLabels:Record<string,string>={cohortState:'الدفعة ليست في مرحلة الإطلاق المعتمدة',progressivePlan:'الخطة غير مؤهلة للتدريس التدريجي أو تغير إصدارها',lecturesDisabled:'ميزة المحاضرات غير مفعّلة لهذا البرنامج',firstLectureMissing:'جدول اللقاء الأول من تبويب المحاضرات، واختر هذه الدفعة',lectureScope:'نطاق اللقاء غير مطابق للدفعة',firstLectureSemester:'اربط اللقاء الأول بوحدة من الفصل الأول في هذا البرنامج أو اتركه دون وحدة',lectureTime:'موعد اللقاء غير صالح أو انتهى',lecturerInactive:'المحاضر غير نشط أو غير مؤهل',lectureLink:'رابط لقاء مباشر صالح مطلوب؛ في Zoom استخدم رابط الانضمام الرقمي، وليس صفحة الأسعار أو رابط الغرفة المختصر',lectureZoomUnavailable:'إعدادات قاعة Zoom المدمجة غير مكتملة. اطلب من الإدارة ضبطها أو اختر لقاءً بمزوّد آخر.',lecturePasscode:'أدخل رمز اجتماع Zoom الأصلي في حقل رمز الدخول ثم أعد التوصية والاعتماد'}
const labels={NOT_RECOMMENDED:'لم يرفع المشرف توصيته',RECOMMENDED:'بانتظار اعتماد الإدارة',APPROVED:'جاهزية التدريس معتمدة',STALE:'التوصية قديمة — يلزم تحديثها'}
function msg(e:unknown){return e instanceof Error?e.message:'تعذر حفظ جاهزية التدريس'}
export function CohortTeachingReadiness({cohortId,cohortRevision,admin}:{cohortId:string;cohortRevision:number;admin:boolean}){
  const [data,setData]=useState<Readiness|null>(null)
  const [note,setNote]=useState('')
  const [error,setError]=useState('')
  const [loading,setLoading]=useState(true)
  const [busy,setBusy]=useState(false)
  const load=useCallback(async()=>{
    setLoading(true);setError('')
    try{const r=await api<Readiness>('/api/learning-cohorts/teaching-readiness?cohortId='+encodeURIComponent(cohortId));setData(r);setNote(r.note)}
    catch(e){setData(null);setError(msg(e))}
    finally{setLoading(false)}
  },[cohortId])
  useEffect(()=>{
    const timer=window.setTimeout(()=>{void load()},0)
    return ()=>window.clearTimeout(timer)
  },[load])
  async function act(action:'recommend'|'approve'|'revoke'){
    if(!data)return
    setBusy(true);setError('')
    try{
      const result=await api<Readiness>('/api/learning-cohorts/teaching-readiness',{method:'PATCH',body:JSON.stringify({cohortId,cohortRevision,revision:data.revision,action,...(action==='recommend'?{sessionId:data.firstLecture?.id,note:note.trim()}: {})})})
      setData(result);setNote(result.note)
    }catch(e){setError(msg(e))}
    finally{setBusy(false)}
  }
  return <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-3">
    <div className="flex flex-wrap justify-between gap-2"><div><h5 className="text-sm font-black">جاهزية التدريس واللقاء الأول</h5><p className="text-xs leading-6 text-slate-600">رتّب اللقاء الأول في تبويب المحاضرات قبل الإطلاق، ثم يرفع المشرف التوصية وتعتمدها الإدارة. لا يغيّر هذا الإجراء اعتماد المنهج.</p></div><Button type="button" size="sm" variant="outline" disabled={busy||loading} onClick={load}>تحديث الجاهزية</Button></div>
    {error&&<p role="alert" className="text-xs text-red-700">{error}</p>}
    {loading?<p role="status" className="text-xs">جارٍ التحقق…</p>:data&&<>
      <Badge variant="outline">{labels[data.status]}</Badge>
      {data.firstLecture&&<div className="space-y-1 rounded-lg bg-slate-50 p-2 text-xs"><p className="font-bold break-words">{data.firstLecture.title}</p><p>الموعد: {new Date(data.firstLecture.startsAt).toLocaleString('ar-EG')}</p><p>المحاضر: {data.firstLecture.lecturer||'غير محدد'} · {data.firstLecture.provider}</p></div>}
      {data.issues.length>0&&<ul className="space-y-1 text-xs text-amber-900">{data.issues.map(i=><li key={i}>• {issueLabels[i]||i}</li>)}</ul>}
      {!admin&&<label className="block space-y-1 text-xs font-bold">توصية المشرف وجاهزية خطة اللقاءات<Textarea rows={3} maxLength={1000} value={note} disabled={busy||data.issues.length>0} onChange={e=>setNote(e.target.value)} placeholder="تحقق من توافر المحاضر وجدول تقديم المحتوى والتقييمات"/></label>}
      {!admin&&<Button type="button" disabled={busy||data.issues.length>0||!data.firstLecture||note.trim().length<10||data.cohortRevision!==cohortRevision} onClick={()=>act('recommend')}>رفع توصية الجاهزية</Button>}
      {admin&&data.note&&<p className="whitespace-pre-wrap break-words text-xs">توصية المشرف: {data.note}</p>}
      {admin&&<div className="flex flex-wrap gap-2">{data.status==='RECOMMENDED'&&<Button type="button" disabled={busy||data.issues.length>0||data.cohortRevision!==cohortRevision} onClick={()=>act('approve')}>اعتماد جاهزية اللقاء الأول</Button>}{data.status==='APPROVED'&&<Button type="button" variant="outline" disabled={busy} onClick={()=>act('revoke')}>إلغاء الاعتماد</Button>}</div>}
      {!data.officialCurriculumApproved&&<p className="text-xs leading-6 text-slate-600">اعتماد الجاهزية هنا تنظيمي. إطلاق التسجيل الدراسي قبل اعتماد المنهج يحتاج ضوابط أكاديمية إضافية؛ لا يتجاوز هذا الإجراء شروط الامتحانات أو التخرج.</p>}
    </>}
  </section>
}

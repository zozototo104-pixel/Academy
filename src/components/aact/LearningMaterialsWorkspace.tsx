'use client'

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import {MaterialIntakeAssignment,type IntakeCandidate} from './CohortMaterialIntake'
import { api } from '@/lib/store'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import type { MaterialStatus } from '@/lib/learning-material-policy'

type Book={id:string;title:string;semester:number|null;linkReadStatus:string|null}
type Cohort={id:string;title:string}
type Material={intake?:{active:boolean;sourceBookId:string|null;cohortId:string;lecturerId:string;assignmentRevision:number}|null;releasedAt:string|null;releaseCohortId:string|null;id:string;title:string;semester:number;dueAt:string;status:MaterialStatus;revision:number;book:Book|null;sourcePresent:boolean;overdue:boolean}
type Lecture={id:string;title:string;startsAt:string;provider:string;status:string}
type Data={intakeCandidates?:IntakeCandidate[];cohorts:Cohort[];releaseEnabled:boolean;materials:Material[];books:Book[];lectures:Lecture[];semestersCount:number|null;canPlan:boolean}
const labels:Record<MaterialStatus,string>={EXPECTED:'بانتظار التسليم',RECEIVED:'مستلمة للمراجعة',CONFIRMED:'تم تأكيد الاستلام'}
const readLabels:Record<string,string>={NOT_ATTEMPTED:'لم تبدأ القراءة',SEARCH_LINK_ONLY:'رابط مرجعي فقط',TEXT_EXTRACTED:'تم استخراج النص',FILE_EXTRACTED:'تم استخراج الملف',FAILED:'تعذرت القراءة',UNSUPPORTED:'مصدر غير مدعوم'}
function formatDate(value:string){return new Date(value).toLocaleString('ar-EG')}

function MaterialRow({row,books,admin,canPlan,busy,save,cohorts,releaseEnabled,intakeCandidates}:{intakeCandidates:IntakeCandidate[];cohorts:Cohort[];releaseEnabled:boolean;row:Material;books:Book[];admin:boolean;canPlan:boolean;busy:boolean;save:(body:Record<string,unknown>)=>Promise<boolean>}){
  const [cohortId,setCohortId]=useState('')
  const [bookId,setBookId]=useState('')
  const [newDate,setNewDate]=useState('')
  const [reschedule,setReschedule]=useState(false)
  const act=(action:string,data:Record<string,unknown>={})=>save({materialId:row.id,revision:row.revision,action,...data})
  return <article className="min-w-0 space-y-2 rounded-xl border p-3">
    <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="break-words text-sm font-black">{row.title}</h4><Badge variant="outline">{labels[row.status]}</Badge></div>
    <p className="text-xs text-slate-600">الفصل {row.semester} · موعد التسليم: {formatDate(row.dueAt)}</p>
    {row.overdue&&<p className="text-xs font-bold text-red-700">متأخرة عن موعد التسليم</p>}
    {row.status!=='EXPECTED'&&!row.sourcePresent&&<p className="text-xs font-bold text-red-700">المصدر مفقود أو لم يعد مطابقًا؛ أعد طلب المادة.</p>}
    {row.book&&<p className="break-words text-xs">الكتاب المرتبط: {row.book.title} · حالة القراءة: {readLabels[row.book.linkReadStatus||'NOT_ATTEMPTED']||'تحتاج مراجعة'}</p>}
    {row.status==='EXPECTED'&&<div className="space-y-2">
      <form className="flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();if(bookId)void act('receive',{bookId})}}>
        <label className="min-w-0 flex-1 space-y-1 text-xs font-bold">ربط كتاب مرفوع<select className="h-10 w-full min-w-0 rounded-md border bg-white px-2" value={bookId} required disabled={busy} onChange={e=>setBookId(e.target.value)}><option value="">اختر الكتاب</option>{books.filter(b=>b.semester===null||b.semester===row.semester).map(b=><option key={b.id} value={b.id}>{b.title}</option>)}</select></label>
        <Button type="submit" disabled={busy||!bookId}>تسجيل الاستلام</Button>
      </form>
      {admin&&(intakeCandidates.length>0||row.intake?.active)&&<MaterialIntakeAssignment row={row} books={books} candidates={intakeCandidates} busy={busy} save={act}/>}
      {canPlan&&<Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>setReschedule(v=>!v)}>{reschedule?'إغلاق':'تغيير موعد التسليم'}</Button>}
      {canPlan&&reschedule&&<form className="flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();const d=new Date(newDate);if(Number.isFinite(d.getTime()))void act('reschedule',{dueAt:d.toISOString()})}}><label className="min-w-0 flex-1 text-xs">موعد جديد (توقيت جهازك)<Input required type="datetime-local" value={newDate} onChange={e=>setNewDate(e.target.value)} disabled={busy}/></label><Button type="submit" disabled={busy||!newDate}>حفظ الموعد</Button></form>}
    </div>}
    {(releaseEnabled || Boolean(row.releasedAt)) && row.status==='CONFIRMED' && <div className="space-y-2">
      <p className="text-xs font-bold">{row.releasedAt && !row.sourcePresent ? 'الإتاحة مسجّلة، لكن المصدر مفقود أو غير مطابق' : row.releasedAt ? 'متاحة للطلاب · '+(row.releaseCohortId ? cohorts.find(c=>c.id===row.releaseCohortId)?.title ?? 'الدفعة المحددة' : 'جميع دفعات البرنامج') : 'غير متاحة للطلاب'}</p>
      {admin && (row.releasedAt
        ? <Button type="button" variant="outline" disabled={busy} onClick={()=>act('withdraw')}>سحب الإتاحة</Button>
        : <form className="flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();if(cohortId)void act('release',{cohortId:cohortId==='*'?null:cohortId})}}>
          <label className="min-w-0 flex-1 text-xs font-bold">نطاق الإتاحة<select className="h-10 w-full rounded-md border bg-white px-2" value={cohortId} required onChange={e=>setCohortId(e.target.value)} disabled={busy}><option disabled value="">اختر نطاق الإتاحة</option><option value="*">جميع دفعات البرنامج</option>{cohorts.map(c=><option key={c.id} value={c.id}>{c.title}</option>)}</select></label>
          <Button type="submit" disabled={busy||!row.sourcePresent||!cohortId}>إتاحة للطلاب</Button>
        </form>)}
    </div>}
    {admin&&row.status!=='EXPECTED'&&<div className="flex flex-wrap gap-2">{row.status==='RECEIVED'&&<Button type="button" disabled={busy||!row.sourcePresent} onClick={()=>act('confirm')}>تأكيد الاستلام</Button>}<Button type="button" variant="outline" disabled={busy} onClick={()=>act('reopen')}>إعادة الطلب</Button></div>}
  </article>
}
export function LearningMaterialsWorkspace({programId,admin}:{programId:string;admin:boolean}){
  const [data,setData]=useState<Data>({materials:[],books:[],lectures:[],cohorts:[],releaseEnabled:false,semestersCount:null,canPlan:false})
  const [title,setTitle]=useState('')
  const [semester,setSemester]=useState('1')
  const [due,setDue]=useState('')
  const [busy,setBusy]=useState(false)
  const [loading,setLoading]=useState(true)
  const [error,setError]=useState('')
  const load=useCallback(async()=>{
    setLoading(true)
    try{setData(await api<Data>('/api/learning-materials?programId='+encodeURIComponent(programId)));setError('')}
    catch(e){setData({materials:[],books:[],lectures:[],cohorts:[],releaseEnabled:false,semestersCount:null,canPlan:false});setError(e instanceof Error?e.message:'تعذر تحميل المواد')}
    finally{setLoading(false)}
  },[programId])
  useEffect(()=>{
    const timer=window.setTimeout(()=>{void load()},0)
    return ()=>window.clearTimeout(timer)
  },[load])
  async function save(method:'POST'|'PATCH',body:Record<string,unknown>){
    setBusy(true);setError('')
    try{await api('/api/learning-materials',{method,body:JSON.stringify(body)});await load();return true}
    catch(e){setError(e instanceof Error?e.message:'تعذر الحفظ');return false}
    finally{setBusy(false)}
  }
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();const d=new Date(due)
    if(!title.trim()||!Number.isFinite(d.getTime()))return
    if(await save('POST',{programId,title:title.trim(),semester:Number(semester),dueAt:d.toISOString()})){setTitle('');setDue('')}
  }
  return <Card><CardContent className="min-w-0 space-y-4 p-4">
    <div className="flex flex-wrap justify-between gap-2"><div><h3 className="font-black">جدول تسليم المواد والمحاضرات</h3><p className="text-xs leading-6 text-slate-600">تابع تسليم الكتب من المحاضر ثم اربطها بالكتب المضافة بالطريقة المعتادة. تأكيد الاستلام لا يعني اعتماد المنهج أو اكتمال تحليل الذكاء.</p></div><Button type="button" variant="outline" disabled={busy||loading} onClick={load}>تحديث</Button></div>
    {error&&<p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
    {data.canPlan&&<form className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3" onSubmit={submit}>
      <label className="min-w-0 max-w-full space-y-1 text-xs font-bold">المادة المطلوبة<Input required maxLength={180} value={title} onChange={e=>setTitle(e.target.value)} disabled={busy||loading}/></label>
      <label className="min-w-0 max-w-full space-y-1 text-xs font-bold">الفصل<Input required type="number" min={1} max={Math.min(data.semestersCount??12,12)} value={semester} onChange={e=>setSemester(e.target.value)} disabled={busy||loading}/></label>
      <label className="min-w-0 max-w-full space-y-1 text-xs font-bold">موعد التسليم (توقيت جهازك)<Input required type="datetime-local" value={due} onChange={e=>setDue(e.target.value)} disabled={busy||loading}/></label>
      <div className="sm:col-span-3"><Button type="submit" disabled={busy||loading||!title.trim()||!due}>إضافة مادة مطلوبة</Button></div>
    </form>}
    {loading?<p role="status" className="text-xs">جارٍ التحميل…</p>:<>
      <p className="text-xs font-bold">مؤكد الاستلام: {data.materials.filter(m=>m.status==='CONFIRMED'&&m.sourcePresent).length} / {data.materials.length} · متأخرة: {data.materials.filter(m=>m.overdue).length}</p>
      {data.materials.map(m=><MaterialRow key={m.id+':'+m.revision} row={m} intakeCandidates={data.intakeCandidates??[]} books={data.books} cohorts={data.cohorts} releaseEnabled={data.releaseEnabled} admin={admin} canPlan={data.canPlan} busy={busy} save={body=>save('PATCH',body)}/>)}
      <div className="space-y-2 border-t pt-3"><h4 className="font-black text-sm">المحاضرات القادمة من النظام الحالي</h4><p className="text-xs text-slate-600">عرض متابعة فقط؛ أضف أو عدّل اللقاءات من تبويب المحاضرات المعتاد.</p>
        {data.lectures.length===0&&<p className="text-xs text-slate-500">لا توجد محاضرات قادمة ضمن نطاقك.</p>}
        {data.lectures.map(l=><div key={l.id} className="flex flex-wrap justify-between gap-2 rounded-lg bg-slate-50 p-2 text-xs"><span className="break-words font-bold">{l.title}</span><span>{formatDate(l.startsAt)} · {l.provider}</span></div>)}
      </div>
    </>}
  </CardContent></Card>
}

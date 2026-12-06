'use client'

import { useEffect, useRef, useState } from 'react'
import { api } from '@/lib/store'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { CohortFinanceStatus } from './CohortFinanceStatus'

const endpoint='/api/learning-cohorts/supervision'
const select='block w-full min-w-0 rounded border p-2'
type Option={id:string;name:string}
type Group={id:string;title:string;status:string;academicSupervision:null|{revision:number;supervisorId:string|null;supervisor:{name:string}|null}}
type Own={id:string;title:string;plan:{program:{titleAr:string}}}
type Page={rows:Option[];next:string|null}

// Never render a cached result for a previous cohort/tab/page or after an explicit refresh.
function useData<T>(url:string,version:number){
  const key=url+':'+version
  const [state,setState]=useState<{key:string;data?:T;error?:string}|null>(null)
  useEffect(()=>{
    let current=true
    api<T>(url).then(data=>{if(current)setState({key,data})},()=>{if(current)setState({key,error:'تعذر تحميل البيانات. حدّث القائمة.'})})
    return ()=>{current=false}
  },[url,key])
  return state?.key===key?state:undefined
}
function AssignmentEditor({group,programId,options,refresh}:{group:Group;programId:string;options:Option[];refresh:()=>void}){
  const prior=group.academicSupervision
  const [next,setNext]=useState(prior?.supervisorId??''),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const pending=useRef(false)
  const choices=group.status==='CANCELLED'?[]:options
  async function save(){
    if(pending.current||!reason.trim()||next===(prior?.supervisorId??''))return
    pending.current=true;setBusy(true);setError('')
    try{
      await api(endpoint,{method:'PATCH',body:JSON.stringify({programId,cohortId:group.id,supervisorId:next||null,revision:prior?.revision??0,reason:reason.trim()})})
      refresh()
    }catch(e){setError(e instanceof Error?e.message:'تعذّر حفظ التكليف')}
    finally{pending.current=false;setBusy(false)}
  }
  return <form className="space-y-2" onSubmit={e=>{e.preventDefault();void save()}}>
    <p className="break-words text-sm">مشرف الدفعة الحالي: {prior?.supervisor?.name??'غير معيّن'}</p>
    <label className="block text-sm">مشرف الدفعة<select aria-label="مشرف الدفعة" className={select} disabled={busy} value={next} onChange={e=>setNext(e.target.value)}>
      <option value="">دون تكليف مستقل</option>
      {prior?.supervisorId&&!choices.some(o=>o.id===prior.supervisorId)&&<option value={prior.supervisorId} disabled>{prior.supervisor?.name} (التكليف الحالي)</option>}
      {choices.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}
    </select></label>
    <label className="block text-sm">سبب تغيير التكليف<Textarea maxLength={500} required value={reason} onChange={e=>setReason(e.target.value)} disabled={busy}/></label>
    <Button type="submit" disabled={busy||!reason.trim()||next===(prior?.supervisorId??'')}>{busy?'جارٍ الحفظ…':next?'حفظ تكليف مشرف الدفعة':'إلغاء تكليف مشرف الدفعة'}</Button>
    {error&&<p role="alert">{error}</p>}
  </form>
}
export function ManageCohortSupervision(props:{programId:string;options:Option[]}){
  const [open,setOpen]=useState(false)
  return <div className="min-w-0 space-y-2"><Button type="button" variant="outline" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?'إغلاق تكليفات المشرفين':'إدارة مشرفي الدفعات'}</Button>{open&&<Management {...props}/>}</div>
}
function Management({programId,options}:{programId:string;options:Option[]}){
  const [version,setVersion]=useState(0),[id,setId]=useState(''),[notice,setNotice]=useState('')
  const s=useData<{cohorts:Group[]}>(endpoint+'?'+new URLSearchParams({programId}),version)
  const row=s?.data?.cohorts.find(c=>c.id===id)
  return <section className="min-w-0 space-y-2 rounded-xl border p-3">
    <h3 className="font-bold">تكليف مشرف أكاديمي لدفعة</h3><p className="text-xs">يتيح متابعة طلاب هذه الدفعة وحالتهم المالية، والاطلاع على مواعيد لقاءاتها وملخص حضورها. لا يغيّر مشرف الخطة أو تكليف المحاضرين.</p>
    <Button type="button" variant="outline" onClick={()=>{setNotice('');setVersion(v=>v+1)}}>تحديث قائمة التكليفات</Button>
    {notice&&<p role="status">{notice}</p>}
    {!s?<p role="status">جارٍ التحميل…</p>:s.error?<p role="alert">{s.error}</p>:<label className="block text-sm">دفعة للتكليف<select className={select} value={row?.id??''} onChange={e=>{setId(e.target.value);setNotice('')}}><option value="">اختر دفعة</option>{s.data?.cohorts.map(c=><option key={c.id} value={c.id}>{c.title}</option>)}</select></label>}
    {row&&<AssignmentEditor key={row.id+':'+(row.academicSupervision?.revision??0)} group={row} programId={programId} options={options} refresh={()=>{setNotice('تم حفظ التكليف وتوثيقه.');setVersion(v=>v+1)}}/>}
  </section>
}
function Roster({cohortId,roster}:{cohortId:string;roster:'members'|'waiting'}){
  const [pages,setPages]=useState(['']),[version,setVersion]=useState(0)
  const after=pages[pages.length-1]
  const s=useData<Page>(endpoint+'?'+new URLSearchParams({cohortId,roster,...(after?{after}:{})}),version)
  return <div className="min-w-0 space-y-2">
    <Button type="button" size="sm" variant="outline" onClick={()=>{setPages(['']);setVersion(v=>v+1)}}>تحديث الطلاب</Button>
    {!s?<p role="status">جارٍ تحميل الطلاب…</p>:s.error?<p role="alert">{s.error}</p>:<>
      {!s.data?.rows.length&&<p>لا توجد سجلات في هذه الصفحة.</p>}
      {s.data?.rows.map(row=><div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded bg-slate-50 p-2" key={row.id}><span className="break-words">{row.name}</span>
        <CohortFinanceStatus cohortId={cohortId} {...(roster==='members'?{enrollmentId:row.id}:{admissionId:row.id})}/></div>)}
    </>}
    <div className="flex flex-wrap gap-2">{pages.length>1&&<Button type="button" variant="outline" onClick={()=>setPages(p=>p.slice(0,-1))}>السابق</Button>}{s?.data?.next&&<Button type="button" variant="outline" onClick={()=>setPages([...pages,s.data!.next!])}>التالي</Button>}</div>
  </div>
}
type LectureRow={id:string;title:string;startsAt:string;endsAt:string;status:string;attendance:{eligible:number;present:number;absent:number;joined:number}|null}
const lectureStatuses:Record<string,string>={SCHEDULED:'مجدول',LIVE:'جارٍ',ENDED:'منتهٍ',CANCELLED:'ملغى',RESCHEDULED:'أُعيدت جدولته'}
function LectureOverview({cohortId}:{cohortId:string}){
  const [pages,setPages]=useState(['']),[version,setVersion]=useState(0)
  const cursor=pages[pages.length-1]
  const s=useData<{rows:LectureRow[];next:string|null}>(endpoint+'?'+new URLSearchParams({cohortId,view:'lectures',...(cursor?{cursor}:{})}),version)
  const date= (value:string)=>new Date(value).toLocaleString('ar-EG',{dateStyle:'medium',timeStyle:'short'})
  return <div className="min-w-0 space-y-2">
    <p className="text-xs text-slate-600">الأوقات بتوقيت جهازك. الحضور والغياب المؤكدان يخصان الطلاب المؤهلين حاليًا في هذه الدفعة. محاولة الدخول أو غياب السجل لا تُحتسب غيابًا.</p>
    <Button type="button" size="sm" variant="outline" onClick={()=>{setPages(['']);setVersion(v=>v+1)}}>تحديث اللقاءات</Button>
    {!s?<p role="status">جارٍ تحميل اللقاءات…</p>:s.error?<p role="alert">{s.error}</p>:<>
      {!s.data?.rows.length&&<p>لا توجد لقاءات في هذه الصفحة.</p>}
      {s.data?.rows.map(row=><article className="min-w-0 space-y-1 rounded bg-slate-50 p-3" key={row.id}>
        <h4 className="break-words font-bold">{row.title}</h4><p className="text-sm">{lectureStatuses[row.status]??'غير معروف'}</p>
        <p className="text-xs">البدء: <time dateTime={row.startsAt}>{date(row.startsAt)}</time> · الانتهاء: <time dateTime={row.endsAt}>{date(row.endsAt)}</time></p>
        {row.attendance&&<dl className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
          <div><dt>المؤهلون حاليًا</dt><dd>{row.attendance.eligible}</dd></div>
          <div><dt>حضور مؤكد</dt><dd>{row.attendance.present}</dd></div>
          <div><dt>غياب مؤكد</dt><dd>{row.attendance.absent}</dd></div>
          <div><dt>محاولة دخول فقط</dt><dd>{row.attendance.joined}</dd></div>
        </dl>}
      </article>)}
    </>}
    <div className="flex flex-wrap gap-2">{pages.length>1&&<Button type="button" variant="outline" onClick={()=>setPages(p=>p.slice(0,-1))}>لقاءات أحدث</Button>}{s?.data?.next&&<Button type="button" variant="outline" onClick={()=>setPages([...pages,s.data!.next!])}>لقاءات أقدم</Button>}</div>
  </div>
}
export function OwnCohortSupervision(){
  const [open,setOpen]=useState(false)
  return <div className="min-w-0 space-y-2"><Button type="button" variant="outline" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?'إغلاق متابعة دفعاتي':'عرض دفعاتي بصفة مشرف'}</Button>{open&&<OwnOverview/>}</div>
}
function OwnOverview(){
  const [version,setVersion]=useState(0),[id,setId]=useState(''),[roster,setRoster]=useState<'members'|'waiting'|'lectures'>('members')
  const s=useData<{cohorts:Own[]}>(endpoint,version)
  const row=s?.data?.cohorts.find(c=>c.id===id)
  return <section className="min-w-0 space-y-2 rounded-xl border p-3">
    <h3 className="font-bold">دفعاتي بصفة مشرف أكاديمي</h3><Button type="button" size="sm" variant="outline" onClick={()=>setVersion(v=>v+1)}>تحديث دفعاتي</Button>
    {!s?<p role="status">جارٍ تحميل الدفعات…</p>:s.error?<p role="alert">{s.error}</p>:!s.data?.cohorts.length?<p>لا يوجد تكليف مستقل لدفعة.</p>:<label className="block text-sm">دفعة للمتابعة<select className={select} value={row?.id??''} onChange={e=>{setId(e.target.value);setRoster('members')}}><option value="">اختر دفعة</option>{s.data.cohorts.map(c=><option key={c.id} value={c.id}>{c.plan.program.titleAr} · {c.title}</option>)}</select></label>}
    {row&&<><label className="block text-sm">عرض الدفعة<select className={select} value={roster} onChange={e=>setRoster(e.target.value==='lectures'?'lectures':e.target.value==='waiting'?'waiting':'members')}><option value="members">المسجّلون</option><option value="waiting">بانتظار بدء الدراسة</option><option value="lectures">اللقاءات والحضور</option></select></label>
      {roster==='lectures'?<LectureOverview key={row.id} cohortId={row.id}/>:<Roster key={row.id+':'+roster} cohortId={row.id} roster={roster}/>}</>}
  </section>
}

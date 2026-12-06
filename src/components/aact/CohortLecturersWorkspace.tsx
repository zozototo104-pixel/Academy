'use client'

import { useState } from 'react'
import { api } from '@/lib/store'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
const endpoint='/api/learning-lecturers/cohorts'
const selector='min-w-0 w-full rounded border bg-white p-2'
type Candidate={id:string;name:string}
type Assignment={lecturerId:string;active:boolean;revision:number;lecturer:{name:string;role:string;status:string}}
type Decision='APPROVED'|'RETURNED'|'REJECTED'
type Proposal={id:string;lecturerName:string;reason:string;proposedByName:string;status:'PENDING'|Decision;decidedByName:string|null;decisionReason:string|null;baseCohortRevision:number;basePlanRevision:number}
type Cohort={id:string;title:string;status:string;revision:number;planRevision:number;pendingAmendment?:boolean;lecturerProposals?:Proposal[];lecturerAssignments:Assignment[]}
const outcomes={PENDING:'بانتظار الإدارة',APPROVED:'معتمد',RETURNED:'مُعاد للتعديل',REJECTED:'مرفوض'}

type Management={cohorts:Cohort[];candidates:Candidate[];planRevision:number;approvedPlan:boolean}
type Own={id:string;title:string;program:string}
type Session={id:string;title:string;startsAt:string;endsAt:string;status:string}
type Roster={session:{id:string;title:string};students:{name:string;status:string}[]}
const attendance:Record<string,string>={JOINED:'محاولة دخول',PRESENT:'حاضر',ABSENT:'غائب',UNRECORDED:'غير مسجل'}
const schedule:Record<string,string>={SCHEDULED:'مجدول',CANCELLED:'ملغى',COMPLETED:'مكتمل',LIVE:'مباشر'}

export function CohortLecturerAssignments({programId,admin}:{programId:string;admin:boolean}) {
  const [data,setData]=useState<Management|null>(null),[id,setId]=useState(''),[candidate,setCandidate]=useState(''),[reason,setReason]=useState('')
  const [busy,setBusy]=useState(false),[error,setError]=useState('')
  const current=data?.cohorts.find(c=>c.id===id)
  async function load(){
    setBusy(true);setError('')
    try{setData(await api<Management>(endpoint+'?'+new URLSearchParams({programId})))}catch(e){setData(null);setError(e instanceof Error?e.message:'تعذر تحميل التكليفات')}
    finally{setBusy(false)}
  }
  async function change(lecturerId:string,active:boolean,revision:number){
    if(!current||!reason.trim())return
    setBusy(true);setError('')
    try{
      await api(endpoint,{method:'PATCH',body:JSON.stringify({programId,cohortId:current.id,lecturerId,active,revision,reason:reason.trim()})})
      setCandidate('');setReason('');await load()
    }catch(e){setError(e instanceof Error?e.message:'تعذر حفظ التكليف')}
    finally{setBusy(false)}
  }
  const usable=!!current&&!!data?.approvedPlan&&current.planRevision===data.planRevision&&current.status!=='CANCELLED'
  async function submitProposal(action:{action:'propose';lecturerId:string}|{action:'decide';proposalId:string;decision:Decision}){
    if(!current||!data||busy||!reason.trim())return
    setBusy(true);setError('')
    try{
      await api(endpoint,{method:'POST',body:JSON.stringify({...action,programId,cohortId:current.id,planRevision:data.planRevision,cohortRevision:current.revision,reason:reason.trim()})})
      setCandidate('');setReason('');await load()
    }catch(e){setError(e instanceof Error?e.message:'تعذر حفظ اقتراح المحاضر')}
    finally{setBusy(false)}
  }
  return <section className="min-w-0 space-y-2 rounded border p-2 text-sm">
    <h4 className="font-bold">محاضرو الدفعات</h4>
    <p>تكليف مستقل لكل دفعة؛ يتيح الاطلاع على لقاءاتها والحضور دون تعديل الحضور أو صلاحيات البرنامج.</p>
    <Button type="button" variant="outline" disabled={busy} onClick={()=>void load()}>{data?'تحديث تكليفات الدفعات':'عرض تكليفات الدفعات'}</Button>
    {error&&<p role="alert">{error}</p>}
    {data&&<label className="block">الدفعة<select aria-label="الدفعة" className={selector} value={id} onChange={e=>{setId(e.target.value);setCandidate('');setReason('')}} disabled={busy}><option value="">اختر دفعة</option>{data.cohorts.map(c=><option key={c.id} value={c.id}>{c.title}</option>)}</select></label>}
    {current&&<>
      {!current.lecturerAssignments.length&&<p>لا يوجد محاضر مكلّف بالدفعة.</p>}
      {current.lecturerAssignments.map(a=><div key={a.lecturerId} className="flex flex-wrap items-center justify-between gap-2 break-words rounded bg-slate-50 p-2"><span>{a.lecturer.name} · {!a.active?'تكليف ملغى':a.lecturer.status==='ACTIVE'&&a.lecturer.role==='SUPERVISOR'?'مكلّف':'غير مؤهل حاليًا'}</span>{admin&&a.active&&<Button type="button" variant="outline" disabled={busy||!reason.trim()} onClick={()=>void change(a.lecturerId,false,a.revision)}>إلغاء تكليف الدفعة</Button>}</div>)}
      <div className="grid gap-2 sm:grid-cols-2">
        <label>{admin?'سبب التعيين أو الإلغاء أو القرار':'سبب اقتراح المحاضر'}<Input disabled={busy} maxLength={500} value={reason} onChange={e=>setReason(e.target.value)}/></label>
        {current.status!=='CANCELLED'&&(admin||(usable&&!current.pendingAmendment))&&<form onSubmit={e=>{e.preventDefault();if(!candidate)return;if(admin)void change(candidate,true,current.lecturerAssignments.find(a=>a.lecturerId===candidate)?.revision??0);else void submitProposal({action:'propose',lecturerId:candidate})}}>
          <label>المحاضر<select aria-label="المحاضر" required className={selector} disabled={busy} value={candidate} onChange={e=>setCandidate(e.target.value)}><option value="">اختر محاضرًا</option>{data?.candidates.filter(c=>!current.lecturerAssignments.some(a=>a.lecturerId===c.id&&a.active)).map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <Button type="submit" disabled={busy||!candidate||!reason.trim()}>{admin?'تعيين للدفعة':'اقتراح المحاضر للإدارة'}</Button>
        </form>}
      </div>
      {current.pendingAmendment&&!current.lecturerProposals?.some(p=>p.status==='PENDING')&&<p>يوجد اقتراح لتعديل بيانات الدفعة بانتظار القرار.</p>}
      {current.lecturerProposals?.map(p=><article key={p.id} className="space-y-1 break-words rounded border p-2">
        <strong>اقتراح تكليف {p.lecturerName} · {outcomes[p.status]}</strong>
        <p>اقتراح {p.proposedByName}: {p.reason}</p>
        {p.decidedByName&&<p>قرار {p.decidedByName}: {p.decisionReason}</p>}
        {admin&&p.status==='PENDING'&&<div className="flex flex-wrap gap-2">{(['APPROVED','RETURNED','REJECTED'] as const).map(d=><Button type="button" variant="outline" key={d} disabled={busy||!reason.trim()||(d==='APPROVED'&&(!usable||current.revision!==p.baseCohortRevision||data?.planRevision!==p.basePlanRevision))} onClick={()=>void submitProposal({action:'decide',proposalId:p.id,decision:d})}>{{APPROVED:'اعتماد المحاضر',RETURNED:'إعادة الاقتراح للتعديل',REJECTED:'رفض اقتراح المحاضر'}[d]}</Button>)}</div>}
      </article>)}
    </>}
  </section>
}

export function OwnCohortLectures(){
  const [rows,setRows]=useState<Own[]|null>(null),[id,setId]=useState(''),[sessions,setSessions]=useState<Session[]>([]),[roster,setRoster]=useState<Roster|null>(null)
  const [busy,setBusy]=useState(false),[error,setError]=useState('')
  async function load(cohortId='',sessionId=''){
    if(busy)return
    setBusy(true);setError('');setRoster(null)
    if(!sessionId)setSessions([])
    if(!cohortId)setId('')
    try{
      const query=new URLSearchParams({cohortId,...(sessionId?{sessionId}:{})})
      if(!cohortId){setRows((await api<{own:Own[]}>(endpoint)).own);return}
      if(!sessionId){setSessions((await api<{sessions:Session[]}>(endpoint+'?'+query)).sessions);return}
      setRoster(await api<Roster>(endpoint+'?'+query))
    }catch(e){setError(e instanceof Error?e.message:'تعذر تحميل اللقاءات')}
    finally{setBusy(false)}
  }
  return <section className="min-w-0 space-y-2 rounded border p-3 text-sm">
    <h3 className="font-black">لقاءاتي حسب تكليف الدفعة</h3>
    <Button type="button" variant="outline" disabled={busy} onClick={()=>void load()}>عرض تكليفاتي في الدفعات</Button>
    {error&&<p role="alert">{error}</p>}
    {rows?.length===0&&<p>لا توجد تكليفات دفعات نشطة.</p>}
    {!!rows?.length&&<label className="block">الدفعة المكلف بها<select className={selector} disabled={busy} value={id} onChange={e=>{setId(e.target.value);void load(e.target.value)}}><option value="">اختر دفعة</option>{rows.map(c=><option key={c.id} value={c.id}>{c.program} / {c.title}</option>)}</select></label>}
    {!!id&&!busy&&!error&&sessions.length===0&&<p>لا توجد لقاءات لهذه الدفعة.</p>}
    <ul className="space-y-2">{sessions.map(s=><li key={s.id} className="space-y-1 break-words rounded bg-slate-50 p-2"><span>{s.title} · {new Date(s.startsAt).toLocaleString('ar-EG')} · {schedule[s.status]??s.status}</span> <Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>void load(id,s.id)}>عرض الحضور</Button></li>)}</ul>
    {roster&&<div><h4 className="font-bold">حضور {roster.session.title}</h4>{roster.students.length?<ul>{roster.students.map((s,i)=><li key={i}>{s.name} · {attendance[s.status]??'غير معروف'}</li>)}</ul>:<p>لا يوجد طلاب مؤهلون حاليًا.</p>}</div>}
  </section>
}

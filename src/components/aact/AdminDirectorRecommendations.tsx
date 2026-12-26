'use client'

import {directorCaseKindLabel} from '@/lib/campus-director-case-label'
import {useCallback,useEffect,useRef,useState} from 'react'
import {DirectorBrief,type Brief} from '../campus/DirectorBrief'
import {DirectorRecommendationDecision} from '@/components/campus/DirectorRecommendationDecision'

type Filter='ALL'|'PENDING'|'APPROVED_NOT_EXECUTED'|'EXECUTED'|'REJECTED'
type Row={brief?:Brief|null;summary?:string;rejectionReason?:string;executionRef?:string;id:string;caseType:string;status:string;createdAt:string;decidedAt:string|null;programId:string|null;rationale?:string}
const filters:readonly [Filter,string][]=[
  ['ALL','الكل'],['PENDING','بانتظار القرار'],['APPROVED_NOT_EXECUTED','معتمدة ولم تُنفّذ'],
  ['EXECUTED','منفّذة'],['REJECTED','مرفوضة'],
]
const labels=new Map<string,string>(filters)
const dt=new Intl.DateTimeFormat('ar',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Gaza'})
const kind=(row:Row)=>directorCaseKindLabel(row.caseType)
const stamp=(value:string|null)=>value&&Number.isFinite(Date.parse(value))?dt.format(new Date(value)):'—'
const control='min-h-11 rounded-lg border border-slate-300 px-3 font-semibold disabled:opacity-50'

async function read(params:URLSearchParams,signal:AbortSignal) {
  const response=await fetch('/api/campus/director/recommendations?'+params.toString(),{cache:'no-store',credentials:'same-origin',signal})
  if(!response.ok)throw Error('DIRECTOR_LIST_UNAVAILABLE')
  const data=await response.json()
  if(!Array.isArray(data?.recommendations))throw Error('DIRECTOR_LIST_UNAVAILABLE')
  return {rows:data.recommendations as Row[],next:typeof data.nextCursor==='string'?data.nextCursor:null}
}

export function AdminDirectorRecommendations({role,focusedId}:{role:'author'|'approver';focusedId:string|null}){
  const [filter,pickFilter]=useState<Filter>('ALL')
  const [rows,setRows]=useState<Row[]>([])
  const [more,setMore]=useState<string|null>(null)
  const [reading,setReading]=useState(true)
  const [listError,setListError]=useState(false)
  const [chosen,pick]=useState<string|null>(focusedId)
  const [focus,setFocus]=useState<Row|null>(null)
  const [detailError,setDetailError]=useState(false)
  const [detailVersion,refreshDetail]=useState(0)
  const active=useRef<AbortController|null>(null)
  const load=useCallback((cursor:string|null=null)=>{
    active.current?.abort()
    const controller=new AbortController()
    active.current=controller
    setReading(true);setListError(false)
    const query=new URLSearchParams({status:filter})
    if(cursor)query.set('cursor',cursor)
    void read(query,controller.signal).then(page=>{
      if(controller.signal.aborted)return
      setMore(page.next)
      setRows(before=>cursor?[...new Map([...before,...page.rows].map(item=>[item.id,item])).values()]:page.rows)
    }).catch(()=>{if(!controller.signal.aborted)setListError(true)})
      .finally(()=>{if(active.current===controller){active.current=null;setReading(false)}})
  },[filter])
  useEffect(()=>{
    const start=window.setTimeout(load,0)
    return ()=>{window.clearTimeout(start);active.current?.abort()}
  },[load])
  useEffect(()=>{
    const timer=window.setTimeout(()=>pick(focusedId),0)
    return ()=>window.clearTimeout(timer)
  },[focusedId])
  useEffect(()=>{
    if(!chosen)return
    const c=new AbortController()
    void read(new URLSearchParams({id:chosen}),c.signal).then(page=>{
      if(!c.signal.aborted){setFocus(page.rows[0]??null);setDetailError(!page.rows.length)}
    }).catch(()=>{if(!c.signal.aborted){setFocus(null);setDetailError(true)}})
    return ()=>c.abort()
  },[chosen,detailVersion])

  return <section dir="rtl" className="mt-4 space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6" aria-label="التوصيات">
    <header className="space-y-2">
      <h2 className="text-xl font-black">التوصيات</h2>
      <p>سجل توصيات مكتب الدكتور محمد بحسب صلاحية حسابك، سواء قُرئ الإشعار أو حُسمت التوصية.</p>
      {role==='author'&&<a href="/campus/director/recommendations" className="font-semibold text-teal-900 underline">المقابلات وكتابة التوصية</a>}
    </header>
    <label className="block font-semibold">فلتر الحالة
      <select className="mt-2 block w-full rounded-lg border border-slate-300 p-2 sm:w-auto" value={filter}
        onChange={event=>{active.current?.abort();pickFilter(event.target.value as Filter);setRows([]);setMore(null);setReading(true);}}>
        {filters.map(([value,title])=><option key={value} value={value}>{title}</option>)}
      </select>
    </label>
    <button className={control} type="button" disabled={reading} onClick={()=>load()}>تحديث القائمة</button>
    {listError&&<p role="alert" className="text-red-900">تعذّر قراءة السجل. حاول مجددًا.</p>}
    {reading&&<p role="status">جارٍ تحميل التوصيات…</p>}
    {!listError&&!reading&&!rows.length&&<p>{filter==='EXECUTED'?'لا توجد توصيات يثبت سجل رسمي تنفيذها.':'لا توصيات بهذا الفلتر في نطاق حسابك.'}</p>}
    {!!rows.length&&<ul className="space-y-2">{rows.map(row=><li key={row.id} className="rounded-xl border border-slate-200 p-3">
      <p className="font-bold">{kind(row)} · {labels.get(row.status)??'حالة غير مؤكدة'}</p>
      <p className="text-sm">الإنشاء: {stamp(row.createdAt)} · القرار: {stamp(row.decidedAt)}</p>
      <button type="button" className={control} onClick={()=>{if(row.id!==chosen){setFocus(null);setDetailError(false);pick(row.id)}}}>افتح التوصية</button>
    </li>)}</ul>}
    {more&&<button disabled={reading} type="button" className={control} onClick={()=>load(more)}>اعرض المزيد</button>}
    {chosen&&<aside className="space-y-3 rounded-xl border border-teal-200 p-4" aria-label="التوصية المحددة">
      <button type="button" className={control} onClick={()=>{pick(null);setFocus(null);setDetailError(false)}}>إغلاق التفاصيل</button>
      {detailError?<p role="alert">التوصية غير متاحة لهذا الحساب أو تعذّر تحميلها.</p>:focus?.id===chosen?<>
        <p className="font-bold">{kind(focus)} · {stamp(focus.createdAt)}</p>
        <DirectorBrief brief={focus.brief??null}/>
        <p className="whitespace-pre-wrap break-words">شرح صاحب القضية · {focus.summary}</p>
        <p className="whitespace-pre-wrap break-words">توصية المراجع · {focus.rationale}</p>
        {focus.rejectionReason&&<p>سبب الرفض · {focus.rejectionReason}</p>}
        {focus.executionRef&&<p className="break-all">مرجع التنفيذ · {focus.executionRef}</p>}
        {role==='approver'?<DirectorRecommendationDecision key={focus.id+':'+focus.status} id={focus.id} caseType={focus.caseType} initial={focus.status} onDecision={()=>{load();refreshDetail(n=>n+1)}}/>:<p>{labels.get(focus.status)??'حالة غير مؤكدة'}</p>}
      </>:<p role="status">جارٍ تحميل التوصية المحددة…</p>}
    </aside>}
  </section>
}

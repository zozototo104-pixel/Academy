'use client'

import {useEffect,useId,useRef,useState,type ComponentProps,type ReactNode} from 'react'
import type {ManualUnitPackage} from '@/lib/manual-unit-package'
import {api,useAppStore} from '@/lib/store'
import {Button} from '@/components/ui/button'
import {Card,CardContent} from '@/components/ui/card'
import {Input} from '@/components/ui/input'
import {Textarea} from '@/components/ui/textarea'
import {Dialog,DialogContent,DialogDescription,DialogHeader,DialogTitle} from '@/components/ui/dialog'
import {useAdminActionDialog} from './AdminActionDialog'

type Program={id:string;titleAr:string;semestersCount?:number|null}
type Scope='shared'|'cohort'
type ScopeList<T>={items:T[];error?:string}
type Book={id:string;title:string;semester:number|null}
type Cohort={id:string;programId:string;title:string;planRevision:number;program:Program}
type CurriculumReceipt={id:string;revision:number;planRevision:number;createdAt:string;activatedAt:string|null}
type Data={program:Program;units:any[];books:Book[];cohortId?:string;planRevision?:number;canReview?:boolean;curriculumVersions?:CurriculumReceipt[]}
type DraftRef={id:string;revision:number}
type StageResult={ok:true;version:{id:string;revision:number;activatedAt:string|null;replayed:boolean};message:string}
type DetailResult={url:string;data?:Data;error?:string}
const stageRequestKey=(fingerprint:string)=>'aact:pending-cohort-curriculum:v1:'+JSON.stringify([useAppStore.getState().user?.id??null,fingerprint])
const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
async function readDetail(url:string):Promise<DetailResult>{
  try{return {url,data:await api<Data>(url)}}
  catch(e){return {url,error:e instanceof Error?e.message:'تعذر تحميل الوحدات'}}
}
type Keyed<T>=T & {clientKey:string}
type Draft=Omit<ManualUnitPackage,'acknowledgeShared'|'content'|'guide'|'exam'|'cohortId'|'acknowledgeCohort'> & {
  acknowledgeShared:boolean
  requestId:string
  content:Keyed<ManualUnitPackage['content'][number]>[]
  guide:Omit<ManualUnitPackage['guide'],'sections'> & {sections:Keyed<ManualUnitPackage['guide']['sections'][number]>[]}
  exam:Omit<ManualUnitPackage['exam'],'questions'> & {questions:Keyed<ManualUnitPackage['exam']['questions'][number]>[]}
}
type Q=Draft['exam']['questions'][number]
let nextKey=0
const keyed=<T extends object,>(value:T):Keyed<T>=>({...value,clientKey:'unit-row-'+(++nextKey)})
const split=(s:string)=>s.split('\n').map(v=>v.trim()).filter(Boolean)
const array=(v:unknown):any[]=>{if(Array.isArray(v))return v;if(typeof v==='string')try{const p=JSON.parse(v);return Array.isArray(p)?p:[]}catch{/* Invalid legacy JSON is displayed as an empty list. */}return []}
const emptyQ=():Q=>keyed({type:'MCQ' as const,text:'',options:['',''],correctAnswer:'0',modelAnswer:'',rubric:'',points:10})
const createDraft=(programId:string,u?:any):Draft=>{
  const g=u?.studyGuides?.find((v:any)=>v.status!=='ARCHIVED')
  const content=array(u?.content).map(v=>keyed({heading:v.heading||'',body:v.body||'',pageRefs:array(v.pageRefs)}))
  const sections=array(g?.sections).map(v=>keyed(typeof v==='string'?{title:v,summary:'',outcomes:[],pageRefs:[]}:{title:v.title||'',summary:v.summary||'',outcomes:array(v.outcomes),pageRefs:array(v.pageRefs)}))
  const qs=(u?.exam?.questions||[]).map((q:any)=>keyed({id:q.id,type:q.type,text:q.text,options:array(q.options),correctAnswer:q.correctAnswer,modelAnswer:q.modelAnswer||'',rubric:q.rubric||'',points:q.points}))
  return {programId,requestId:u?.id||crypto.randomUUID(),unitId:u?.id,expectedRevision:u?.revision,title:u?.title||'',summary:u?.summary||'',semester:u?.semester||1,sourceBookId:u?.sourceBookId||null,objectives:array(u?.objectives),
    content:content.length?content:[keyed({heading:'',body:'',pageRefs:[]})],
    guide:{title:g?.title||'',overview:g?.overview||'',objectives:array(g?.objectives),keyTerms:array(g?.keyTerms),sections:sections.length?sections:[keyed({title:'',summary:'',outcomes:[],pageRefs:[]})],activities:array(g?.activities),discussionQuestions:array(g?.discussionQuestions),sourceKnowledgeIds:array(g?.sourceKnowledgeIds)},
    exam:{title:u?.exam?.title||'',passScore:u?.exam?.passScore??60,questions:qs.length?qs:[emptyQ(),emptyQ(),emptyQ()]},
    reviewedExam:false,acknowledgeShared:false}
}
const fieldClass='block min-w-0 space-y-1 text-sm font-bold'
const selectClass='h-10 w-full min-w-0 rounded-md border bg-white px-2'
function LabeledTextarea({label,...props}:ComponentProps<typeof Textarea>&{label:string}){
  const id=useId()
  return <div className={fieldClass}><label className="block" htmlFor={id}>{label}</label><Textarea {...props} id={id}/></div>
}
function Lines({label,value,onChange}:{label:string;value:string[];onChange:(v:string[])=>void}){
  // Keep the user's unfinished newline while typing, normalizing only on blur.
  const [raw,setRaw]=useState(value.join('\n'))
  const displayed=JSON.stringify(split(raw))===JSON.stringify(value)?raw:value.join('\n')
  return <LabeledTextarea label={label} rows={3} value={displayed} onChange={e=>{setRaw(e.target.value);onChange(split(e.target.value))}} placeholder="عنصر واحد في كل سطر"/>
}
function CohortCurriculumStaging({cohortId,planRevision,units,disabled,requestIdFor,confirmRequest,submit}:{
  cohortId:string
  planRevision:number
  units:Data['units']
  disabled:boolean
  requestIdFor:(fingerprint:string)=>string
  confirmRequest:(fingerprint:string,requestId:string)=>void
  submit:(input:{cohortId:string;planRevision:number;requestId:string;drafts:DraftRef[]})=>Promise<'saved'|'conflict'|'failed'>
}){
  const [checked,setChecked]=useState<DraftRef[]>([])
  const [savedSelection,setSavedSelection]=useState('')
  const inFlight=useRef(false)
  const eligible=units.flatMap(u=>{
    const revision=typeof u.revision==='string'&&/^[1-9][0-9]{0,8}$/.test(u.revision)?Number(u.revision):0
    if(u.status!=='REVIEWED'||u.cohortId!==cohortId||u.planRevision!==planRevision||!revision)return []
    return [{id:u.id as string,revision,title:u.title as string}]
  })
  const chosen=eligible.filter(u=>checked.some(c=>c.id===u.id&&c.revision===u.revision))
  const drafts=chosen.map(({id,revision})=>({id,revision})).sort((a,b)=>a.id.localeCompare(b.id))
  const fingerprint=JSON.stringify([cohortId,planRevision,drafts])
  async function stage(){
    if(disabled||inFlight.current||!drafts.length||drafts.length>100||fingerprint===savedSelection)return
    inFlight.current=true
    try{
      const requestId=requestIdFor(fingerprint)
      const outcome=await submit({cohortId,planRevision,requestId,drafts})
      if(outcome==='saved'){
        confirmRequest(fingerprint,requestId)
        setSavedSelection(fingerprint)
      }
      if(outcome==='conflict')setChecked([])
    }finally{inFlight.current=false}
  }
  return <section aria-label="إعداد إصدار منهج الدفعة" className="min-w-0 space-y-3 rounded-lg border p-3">
    <h4 className="font-black">إعداد إصدار منهج الدفعة</h4>
    <p className="text-sm leading-6">اختر المسودات التي راجعتها الإدارة لخطة الدفعة رقم {planRevision}. يُحفظ الإصدار للمراجعة النهائية فقط؛ لا يُنشر للطلاب ولا يؤثر على الدرجات.</p>
    {eligible.length?<fieldset disabled={disabled} className="min-w-0 space-y-2">
      <legend className="text-sm font-bold">المسودات المراجعة لهذه الخطة</legend>
      {eligible.map(u=>{
        const isChecked=chosen.some(c=>c.id===u.id&&c.revision===u.revision)
        return <label key={u.id} className="flex min-w-0 items-start gap-2 p-1 text-sm">
          <input type="checkbox" checked={isChecked} className="mt-1 shrink-0" onChange={e=>{
            const next=e.target.checked
            setChecked(c=>next?[...c.filter(r=>r.id!==u.id),{id:u.id,revision:u.revision}]:c.filter(r=>r.id!==u.id))
          }}/>
          <span className="min-w-0 break-words">{u.title} (المراجعة {u.revision})</span>
        </label>
      })}
    </fieldset>:<p className="text-sm text-slate-600">لا توجد مسودات راجعتها الإدارة على هذه الخطة.</p>}
    {chosen.length>100&&<p role="alert" className="text-sm text-red-700">اختر 100 مسودة على الأكثر لكل إصدار.</p>}
    <Button type="button" className="h-auto min-h-10 max-w-full whitespace-normal" disabled={disabled||!drafts.length||drafts.length>100||fingerprint===savedSelection} onClick={()=>void stage()}>حفظ إصدار للمراجعة النهائية</Button>
  </section>
}
type CurriculumUnitIndex={id:string;revision:number;title:string;semester:number}
type CurriculumUnitContents=CurriculumUnitIndex&Pick<ManualUnitPackage,'summary'|'objectives'|'content'|'exam'>&{
  guide:Omit<ManualUnitPackage['guide'],'sourceKnowledgeIds'>
}
type ReviewLoad<T>={key:string;data?:T;error?:string}
const listText=(items:string[])=><ul className="list-inside list-disc">{items.map((text,i)=><li key={i}>{text}</li>)}</ul>

function SavedCurriculumReview({cohortId,version,onClose,publication}:{cohortId:string;version:CurriculumReceipt;onClose:()=>void;publication?:ReactNode}){
  const [index,setIndex]=useState<ReviewLoad<CurriculumUnitIndex[]>|null>(null)
  const [selected,setSelected]=useState('')
  const [detail,setDetail]=useState<ReviewLoad<CurriculumUnitContents>|null>(null)
  const [retry,setRetry]=useState(0)
  const address='/api/admin/cohort-curriculum?'+new URLSearchParams({cohortId,versionId:version.id}).toString()
  const detailAddress=selected?address+'&draftId='+encodeURIComponent(selected):''
  const indexKey=JSON.stringify([address,retry])
  const detailKey=JSON.stringify([detailAddress,retry])
  const currentIndex=index?.key===indexKey?index:null
  const currentDetail=detail?.key===detailKey?detail:null
  useEffect(()=>{
    let active=true
    api<{version:CurriculumReceipt;units:CurriculumUnitIndex[]}>(address).then(result=>{
      if(result.version?.id!==version.id||!Array.isArray(result.units))throw new Error('تعذر التحقق من قائمة الإصدار')
      if(active)setIndex({key:indexKey,data:result.units})
    }).catch(error=>{if(active)setIndex({key:indexKey,error:error instanceof Error?error.message:'تعذر تحميل الإصدار'})})
    return()=>{active=false}
  },[address,indexKey,version.id])
  useEffect(()=>{
    if(!detailAddress)return
    let active=true
    api<{version:CurriculumReceipt;unit:CurriculumUnitContents}>(detailAddress).then(result=>{
      if(result.version?.id!==version.id||result.unit?.id!==selected)throw new Error('تعذر التحقق من حزمة الوحدة')
      if(active)setDetail({key:detailKey,data:result.unit})
    }).catch(error=>{if(active)setDetail({key:detailKey,error:error instanceof Error?error.message:'تعذر تحميل الوحدة'})})
    return()=>{active=false}
  },[detailAddress,detailKey,selected,version.id])
  const unit=currentDetail?.data
  return <section aria-label="محتوى الإصدار المحفوظ" className="min-w-0 space-y-3 rounded-md border p-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2"><h5 className="font-bold">مراجعة الإصدار {version.revision}</h5>
      <Button type="button" variant="outline" onClick={onClose}>إغلاق محتوى الإصدار</Button></div>
    <p>هذه نسخة محفوظة للقراءة فقط. عرضها لا ينشر المحتوى ولا يغيّر الدرجات.</p>
    {!currentIndex&&<p role="status">جارٍ تحميل قائمة الوحدات…</p>}
    {currentIndex?.error&&<p role="alert">{currentIndex.error}</p>}
    {!!currentIndex?.data?.length&&publication}
    {currentIndex?.data&&<label className={fieldClass}>وحدة الإصدار المحفوظ
      <select className={selectClass} value={selected} onChange={event=>setSelected(event.target.value)}>
        <option value="">اختر وحدة للمراجعة</option>
        {currentIndex.data.map(row=><option key={row.id} value={row.id}>{row.title} (الفصل {row.semester})</option>)}
      </select></label>}
    {detailAddress&&!currentDetail&&<p role="status">جارٍ تحميل محتوى الوحدة…</p>}
    {detailAddress&&currentDetail?.error&&<p role="alert">{currentDetail.error}</p>}
    {(currentIndex?.error||currentDetail?.error)&&<Button type="button" variant="outline" onClick={()=>setRetry(n=>n+1)}>إعادة تحميل الإصدار</Button>}
    {unit&&<article aria-label="الوحدة المحفوظة" className="min-w-0 space-y-3 whitespace-pre-wrap break-words">
      <h6 className="font-bold">{unit.title} (مراجعة {unit.revision})</h6><p>{unit.summary}</p>
      <div><p className="font-bold">أهداف الوحدة</p>{listText(unit.objectives)}</div>
      {unit.content.map((part,i)=><div key={i} className="rounded border p-2"><p className="font-bold">{part.heading}</p>
        <p>{part.body}</p>{part.pageRefs?.length?<p>الصفحات: {part.pageRefs.join('، ')}</p>:null}</div>)}
      <details className="rounded border p-2"><summary className="cursor-pointer font-bold">دليل الدراسة المحفوظ</summary>
        <p className="font-bold">{unit.guide.title}</p><p>{unit.guide.overview}</p>
        <p className="font-bold">الأهداف</p>{listText(unit.guide.objectives)}
        <p className="font-bold">المصطلحات</p>{listText(unit.guide.keyTerms)}
        {unit.guide.sections.map((part,i)=><div key={i} className="mt-2"><p className="font-bold">{part.title}</p>
          <p>{part.summary}</p>{listText(part.outcomes)}{part.pageRefs?.length?<p>الصفحات: {part.pageRefs.join('، ')}</p>:null}</div>)}
        <p className="font-bold">الأنشطة</p>{listText(unit.guide.activities)}
        <p className="font-bold">أسئلة النقاش</p>{listText(unit.guide.discussionQuestions)}</details>
      <details className="rounded border p-2"><summary className="cursor-pointer font-bold">امتحان الوحدة المحفوظ</summary>
        <p>{unit.exam.title} · درجة النجاح {unit.exam.passScore}%</p>
        <ol className="space-y-2">{unit.exam.questions.map((question,i)=><li key={i} className="border-t pt-2">
          <p className="font-bold">{i+1}. {question.text} ({question.points} درجة)</p>
          {question.options.length>0&&listText(question.options)}
          {question.correctAnswer!=null&&<p>الإجابة الصحيحة: {question.options[Number(question.correctAnswer)]}</p>}
          {question.modelAnswer&&<p>الإجابة النموذجية: {question.modelAnswer}</p>}
          {question.rubric&&<p>معايير التصحيح: {question.rubric}</p>}
        </li>)}</ol></details>
    </article>}
  </section>
}

function PublishSavedEdition({cohortId,version,onPublished}:{cohortId:string;version:CurriculumReceipt;onPublished:(id:string,activatedAt:string)=>void}){
  const [enabled,setEnabled]=useState(false)
  const [confirmed,setConfirmed]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const endpoint='/api/admin/cohort-curriculum/publish'
  useEffect(()=>{
    let current=true
    api<{canPublish?:boolean}>(endpoint+'?'+new URLSearchParams({cohortId})).then(result=>{
      if(current)setEnabled(result.canPublish===true)
    }).catch(()=>{})
    return()=>{current=false}
  },[cohortId,version.id])
  if(!enabled)return null
  async function publish(){
    setBusy(true);setError('')
    try{
      const result=await api<{version:{id:string;activatedAt:string}}>(endpoint,{
        method:'POST',body:JSON.stringify({cohortId,versionId:version.id,planRevision:version.planRevision,versionRevision:version.revision}),
      })
      if(result.version?.id!==version.id||!result.version.activatedAt)throw new Error('تعذر تأكيد نشر الإصدار؛ أعد تحميل الحالة.')
      onPublished(version.id,result.version.activatedAt)
    }catch(e){setError(e instanceof Error?e.message:'تعذر نشر الإصدار')}
    finally{setBusy(false)}
  }
  return <div className="space-y-2">
    <label className="flex items-center gap-2"><input type="checkbox" checked={confirmed} disabled={busy} onChange={event=>setConfirmed(event.target.checked)}/> أؤكد النشر لهذه الدفعة التجريبية فقط</label>
    <Button type="button" variant="outline" disabled={busy||!confirmed} onClick={()=>void publish()}>اعتماد نشر الإصدار {version.revision} على المعاينة</Button>
    <p className="text-xs">يُحضّر هذا الإصدار لهذه الدفعة فقط. لا يبدأ تسجيل أي طالب حتى قرار الإطلاق المنفصل.</p>
    {error&&<p role="alert">{error}</p>}
  </div>
}

function CurriculumReceipts({cohortId,versions,planRevision}:{cohortId:string;versions:CurriculumReceipt[];planRevision:number}){
  const [versionId,setVersionId]=useState('')
  const [localPublications,setLocalPublications]=useState<Record<string,string>>({})
  const receipts=versions.map(version=>({...version,activatedAt:localPublications[version.id]??version.activatedAt}))
  const activeVersion=receipts.find(version=>version.id===versionId)
  return <section aria-label="إصدارات المنهج المحفوظة" className="min-w-0 space-y-2 rounded-lg border p-3">
    <h4 className="font-black">إصدارات المنهج المحفوظة</h4>
    {versions.length===0
      ?<p className="text-sm text-slate-600">لا توجد إصدارات منهج محفوظة لهذه الدفعة.</p>
      :<><p className="text-sm text-slate-600">أحدث عشرة إصدارات محفوظة لهذه الدفعة.</p>
        <ul className="space-y-1 text-sm">{receipts.map(v=><li key={v.id} className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 rounded-md border p-2">
          <strong>الإصدار {v.revision}</strong><span>الخطة {v.planRevision}{v.planRevision!==planRevision?' (خطة مختلفة عن الخطة الحالية)':''}</span>
          <span>{v.activatedAt?'سبق تفعيله':'غير منشور'}</span><time dateTime={v.createdAt}>{new Date(v.createdAt).toLocaleDateString('ar')}</time>
          <Button type="button" variant="outline" className="h-auto min-h-10 max-w-full whitespace-normal" onClick={()=>setVersionId(v.id)}>عرض محتوى الإصدار {v.revision}</Button>
        </li>)}</ul></>}
    {activeVersion&&<SavedCurriculumReview key={activeVersion.id} cohortId={cohortId} version={activeVersion} onClose={()=>setVersionId('')} publication={!activeVersion.activatedAt&&activeVersion.planRevision===planRevision
      ?<PublishSavedEdition key={activeVersion.id} cohortId={cohortId} version={activeVersion}
        onPublished={(id,activatedAt)=>setLocalPublications(previous=>({...previous,[id]:activatedAt}))}/>:null}/>}
  </section>
}
export function ManualUnitWorkspace({cohortOnly=false}:{cohortOnly?:boolean}){
  // A role change also drops a draft/selection belonging to the old scope.
  return <ManualUnitAuthoring key={cohortOnly?'cohort':'all'} cohortOnly={cohortOnly}/>
}
function ManualUnitAuthoring({cohortOnly}:{cohortOnly:boolean}){
  const {confirmAction,dialog}=useAdminActionDialog()
  const [sharedList,setSharedList]=useState<ScopeList<Program>|null>(cohortOnly?{items:[]}:null)
  const [cohortList,setCohortList]=useState<ScopeList<Cohort>|null>(null)
  const programs=sharedList?.items??[],cohorts=cohortList?.items??[]
  const [choice,setChoice]=useState<{scope:Scope;id:string}|null>(null)
  const scope=choice?.scope??(!cohortOnly&&(programs.length||!cohorts.length)?'shared':'cohort')
  const selected=choice?.id??(scope==='cohort'?cohorts:programs)[0]?.id??''
  const pinSelection=()=>setChoice({scope,id:selected})
  const endpoint=scope==='cohort'?'/api/supervisor/cohort-unit-drafts':'/api/supervisor/manual-units'
  const queryKey=scope==='cohort'?'cohortId':'programId'
  const currentId=(d:Data|null)=>scope==='cohort'?d?.cohortId:!d?.cohortId?d?.program.id:undefined
  const detailUrl=selected?endpoint+'?'+queryKey+'='+encodeURIComponent(selected):''
  const [response,setResponse]=useState<DetailResult|null>(null)
  const detail=response?.url===detailUrl?response:null
  const data=detail?.data??null
  const [draft,setDraft]=useState<Draft|null>(null)
  const [busy,setBusy]=useState(false)
  const requestIds=useRef(new Map<string,string>())
  function requestIdFor(fingerprint:string){
    const key=stageRequestKey(fingerprint)
    const existing=requestIds.current.get(key)
    if(existing)return existing
    let id:string|undefined
    // A lost acknowledgement can be retried after a reload without staging twice.
    try{
      const saved=window.sessionStorage.getItem(key)
      if(saved&&uuidPattern.test(saved))id=saved
    }catch{/* Keep retries available in memory when tab storage is unavailable. */}
    if(!id){
      id=crypto.randomUUID()
      try{window.sessionStorage.setItem(key,id)}catch{/* Storage may be blocked. */}
    }
    requestIds.current.set(key,id)
    return id
  }
  function confirmStageRequest(fingerprint:string,requestId:string){
    const key=stageRequestKey(fingerprint)
    if(requestIds.current.get(key)===requestId)requestIds.current.delete(key)
    try{
      if(window.sessionStorage.getItem(key)===requestId)window.sessionStorage.removeItem(key)
    }catch{/* A confirmed response does not depend on tab storage. */}
  }
  const loading=selected?!detail:!sharedList||!cohortList
  const [actionError,setError]=useState('')
  const error=actionError||detail?.error||''
  const [notice,setNotice]=useState('')
  async function refresh(){
    const result=await readDetail(detailUrl)
    setResponse(result)
    return result
  }
  async function retryDetail(){
    if(!detailUrl||busy)return
    pinSelection();setBusy(true);setError('')
    try{await refresh()}finally{setBusy(false)}
  }
  useEffect(()=>{let live=true
    // One unavailable service must not hide or stall the other authorized editor.
    if(!cohortOnly)api<{programs:Program[]}>('/api/supervisor/manual-units')
      .then(p=>{if(live)setSharedList({items:p.programs})})
      .catch((e:unknown)=>{if(live)setSharedList({items:[],error:'تعذر تحميل المنهج المشترك'+(e instanceof Error?': '+e.message:'.')})})
    api<{cohorts:Cohort[]}>('/api/supervisor/cohort-unit-drafts')
      .then(c=>{if(live)setCohortList({items:c.cohorts})})
      .catch((e:unknown)=>{if(live)setCohortList({items:[],error:'تعذر تحميل مسودات الدفعات'+(e instanceof Error?': '+e.message:'.')})})
    return()=>{live=false}
  },[cohortOnly])
  useEffect(()=>{if(!detailUrl)return;let live=true
    void readDetail(detailUrl).then(result=>{if(live)setResponse(result)})
    return()=>{live=false}
  },[detailUrl])
  const update=(p:Partial<Draft>)=>setDraft(d=>d?{...d,...p,reviewedExam:false}:d)
  const updateGuide=(p:Partial<Draft['guide']>)=>setDraft(d=>d?{...d,guide:{...d.guide,...p},reviewedExam:false}:d)
  const updateExam=(p:Partial<Draft['exam']>)=>setDraft(d=>d?{...d,exam:{...d.exam,...p},reviewedExam:false}:d)
  const updateQ=(i:number,p:Partial<Q>)=>{if(draft)updateExam({questions:draft.exam.questions.map((q,j)=>i===j?{...q,...p}:q)})}
  async function save(){
    if(!draft||busy||!draft.reviewedExam||!draft.acknowledgeShared)return
    setBusy(true);setError('');setNotice('')
    try{const {acknowledgeShared,requestId,...fields}=draft
      const payload=scope==='cohort'?{...fields,cohortId:data?.cohortId,planRevision:data?.planRevision,requestId,acknowledgeCohort:acknowledgeShared}:{...fields,acknowledgeShared}
      const result=await api<{message:string}>(endpoint,{method:'POST',body:JSON.stringify(payload)})
      setDraft(null);await refresh();setNotice(result.message)}
    catch(e){setError(e instanceof Error?e.message:'تعذر حفظ الوحدة')}
    finally{setBusy(false)}
  }
  async function remove(u:any){
    if(busy)return
    pinSelection()
    setBusy(true)
    try{
      if(!await confirmAction({title:'حذف الوحدة وملحقاتها',description:scope==='cohort'?'سيتم حذف مسودة الوحدة وامتحانها من هذه الدفعة فقط.':'سيُحذف محتوى الوحدة وامتحانها وأسئلتها ودليلها والواجبات المرتبطة بها. يمنع النظام حذف أي سجل له محاولات أو درجات أو تقدم محفوظ. هل تؤكد حذف هذه الوحدة من المنهج المشترك؟',confirmLabel:'حذف الوحدة'}))return
      setError('');setNotice('')
      await api(endpoint,{method:'DELETE',body:JSON.stringify({...(scope==='cohort'?{cohortId:selected}:{programId:selected}),unitId:u.id,expectedRevision:u.revision,confirmCascade:true})});await refresh();setNotice('حُذفت الوحدة وملحقاتها المرتبطة.')}
    catch(e){setError(e instanceof Error?e.message:'تعذر حذف الوحدة')}
    finally{setBusy(false)}
  }
  async function review(u:any,action:'review'|'return'){
    pinSelection()
    const note=action==='return'?window.prompt('سبب إعادة المسودة للمحاضر أو المشرف')?.trim():''
    if(busy||(action==='return'&&!note))return
    setBusy(true);setError('');setNotice('')
    try{const r=await api<{message:string}>(endpoint,{method:'PATCH',body:JSON.stringify({cohortId:selected,unitId:u.id,expectedRevision:u.revision,action,note})});await refresh();setNotice(r.message)}catch(e){setError(e instanceof Error?e.message:'تعذر مراجعة المسودة')}finally{setBusy(false)}
  }
  async function stageCurriculum(input:{cohortId:string;planRevision:number;requestId:string;drafts:DraftRef[]}):Promise<'saved'|'conflict'|'failed'>{
    if(busy||draft||scope!=='cohort'||input.cohortId!==selected||data?.cohortId!==selected
      ||data?.canReview!==true||input.planRevision!==data.planRevision)return 'failed'
    pinSelection()
    setBusy(true);setError('');setNotice('')
    try{
      const result=await api<StageResult>('/api/admin/cohort-curriculum',{method:'POST',body:JSON.stringify(input)})
      if(result.ok!==true||result.version?.id!==input.requestId||!Number.isSafeInteger(result.version.revision)
        ||result.version.revision<1||typeof result.message!=='string')throw new Error('تعذر تأكيد حفظ الإصدار؛ أعد محاولة الطلب نفسه.')
      if(data.curriculumVersions){
        const updated=await readDetail(detailUrl)
        if(updated.data)setResponse(updated)
      }
      setNotice(result.version.activatedAt
        ?'أُعيد عرض إصدار المنهج رقم '+result.version.revision+'. لم يغيّر هذا الطلب حالة النشر أو الدرجات.'
        :result.message+' رقم إصدار المنهج: '+result.version.revision+'.')
      return 'saved'
    }catch(e){
      const message=e instanceof Error?e.message:'تعذر حفظ إصدار المنهج'
      if((e as {status?:number}|null)?.status===409){
        const refreshed=await refresh()
        setError(message+(refreshed.error
          ?' لم تُحمّل بيانات الدفعة. أعد تحميل الوحدات قبل المحاولة.'
          :' أُعيد تحميل بيانات الدفعة؛ راجع المسودات واخترها من جديد.'))
        return 'conflict'
      }
      setError(message)
      return 'failed'
    }finally{setBusy(false)}
  }
  if(!loading&&!programs.length&&!cohorts.length&&!sharedList?.error&&!cohortList?.error&&!error)return null
  return <Card dir="rtl"><CardContent className="min-w-0 space-y-4 p-4">
    {dialog}
    <h3 className="font-black text-[#0f2b46]">تأليف الوحدات الدراسية يدويًا</h3>
    <p className="text-xs leading-6 text-slate-600">نفس هيكل الوحدة والدليل والامتحان الحالي دون توليد بالذكاء الاصطناعي. اختر المنهج المشترك أو دفعة ضمن تكليفك. مسودات الدفعة مستقلة ولا تظهر للطلاب أو تؤثر على الدرجات قبل استكمال اعتماد المنهج.</p>
    {sharedList?.error&&<p role="alert" className="break-words text-sm text-red-700">{sharedList.error}</p>}
    {cohortList?.error&&<p role="alert" className="break-words text-sm text-red-700">{cohortList.error}</p>}
    {error&&!draft&&<p role="alert" className="break-words text-sm text-red-700">{error}</p>}
    {notice&&<p role="status" className="text-sm text-emerald-700">{notice}</p>}
    <div className="flex flex-wrap items-end gap-2">{programs.length>0&&cohorts.length>0&&<label className={fieldClass+' flex-1'}>نطاق التأليف<select className={selectClass} disabled={busy||!!draft} value={scope} onChange={e=>{const value=e.target.value as 'shared'|'cohort';setChoice({scope:value,id:value==='shared'?programs[0].id:cohorts[0].id});setResponse(null);setError('');setNotice('')}}><option value="shared">المنهج المشترك</option><option value="cohort">مسودات دفعة محددة</option></select></label>}<label className={fieldClass+' flex-1'}>{scope==='cohort'?'الدفعة':'البرنامج'}<select className={selectClass} value={selected} disabled={busy||!!draft} onChange={e=>{setResponse(null);setError('');setNotice('');setChoice({scope,id:e.target.value})}}>{scope==='cohort'?cohorts.map(c=><option key={c.id} value={c.id}>{c.program.titleAr} — {c.title}</option>):programs.map(p=><option key={p.id} value={p.id}>{p.titleAr}</option>)}</select></label>
      <Button type="button" disabled={busy||loading||!data||currentId(data)!==selected} onClick={()=>{pinSelection();setError('');setDraft(createDraft(data!.program.id))}}>إضافة وحدة متكاملة</Button></div>
    {loading&&<p role="status">جارٍ تحميل الوحدات…</p>}
    {detail?.error&&<Button type="button" variant="outline" disabled={busy||!!draft} onClick={()=>void retryDetail()}>إعادة تحميل الوحدات</Button>}
    {data&&currentId(data)===selected&&data.units.map(u=><div key={u.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
      <div className="min-w-0 break-words"><p className="font-bold">{u.order?u.order+'. ':''}{u.title}</p><p className="text-xs text-slate-500">الفصل {u.semester} — {u.exam?.questions?.length||0} سؤال — {u.exam?._count?.attempts||0} محاولة</p>{scope==='cohort'&&<p className="text-xs">{u.status==='REVIEWED'?'راجعتها الإدارة (غير منشورة)':u.status==='RETURNED'?'معادة للمراجعة':'مسودة غير منشورة'}{u.reviewNote?' — '+u.reviewNote:''}</p>}</div>
      <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={busy||!!draft} onClick={()=>{pinSelection();setError('');setDraft(createDraft(data.program.id,u))}}>تعديل الوحدة وامتحانها</Button><Button type="button" variant="outline" disabled={busy||!!draft||!!u.exam?._count?.attempts} className="text-red-700" onClick={()=>void remove(u)}>حذف الوحدة</Button>{scope==='cohort'&&data.canReview&&<><Button type="button" variant="outline" disabled={busy||!!draft} onClick={()=>void review(u,'review')}>تأكيد المراجعة</Button><Button type="button" variant="outline" disabled={busy||!!draft} onClick={()=>void review(u,'return')}>إعادة المسودة</Button></>}</div>
    </div>)}
    {scope==='cohort'&&data?.cohortId===selected&&data.canReview===true&&data.planRevision!=null&&data.planRevision>0&&
      <CohortCurriculumStaging key={JSON.stringify([data.cohortId,data.planRevision])} cohortId={selected} planRevision={data.planRevision}
        units={data.units} disabled={busy||!!draft} requestIdFor={requestIdFor} confirmRequest={confirmStageRequest} submit={stageCurriculum}/>}
    {scope==='cohort'&&data?.cohortId===selected&&data.canReview===true&&data.planRevision!=null&&data.curriculumVersions&&
      <CurriculumReceipts key={data.cohortId} cohortId={data.cohortId} versions={data.curriculumVersions} planRevision={data.planRevision}/>}
    <Dialog open={!!draft} onOpenChange={open=>{if(!open&&!busy){setDraft(null);setError('')}}}>
      <DialogContent className="max-h-[90vh] w-[calc(100%-1rem)] max-w-3xl overflow-y-auto" dir="rtl">
        {draft&&<><DialogHeader><DialogTitle>{draft.unitId?'تعديل حزمة الوحدة':'إضافة وحدة متكاملة'}</DialogTitle><DialogDescription className="leading-6">اكتب جميع عناصر الوحدة بنفسك. راجع الامتحان وإجاباته قبل الحفظ. لا تتغير طريقة التوليد أو صلاحيات الإدارة.</DialogDescription></DialogHeader>
          {draft.unitId&&<p role="alert" className="rounded-md bg-amber-50 p-3 text-sm font-bold text-amber-900">تنبيه: عند تعديل الوحدة يجب فحص امتحانها كاملًا والتأكد من مطابقة الأسئلة والإجابات للمحتوى والأهداف بعد التعديل.</p>}
          {error&&<p role="alert" className="break-words text-sm text-red-700">{error}</p>}
          <fieldset disabled={busy} className="min-w-0 space-y-5">
            <section className="space-y-3"><h4 className="font-black">١. بيانات الوحدة والمحتوى</h4>
              <label className={fieldClass}>عنوان الوحدة<Input value={draft.title} onChange={e=>update({title:e.target.value})}/></label>
              <LabeledTextarea label="ملخص الوحدة" value={draft.summary} onChange={e=>update({summary:e.target.value})}/>
              <label className={fieldClass}>الفصل<select className={selectClass} disabled={!!draft.unitId} value={draft.semester} onChange={e=>update({semester:Number(e.target.value),sourceBookId:null})}>{Array.from({length:Math.min(12,data?.program.semestersCount||2)},(_,i)=><option key={i+1} value={i+1}>{i+1}</option>)}</select></label>
              <label className={fieldClass}>الكتاب المقرر<select className={selectClass} disabled={!!draft.unitId} value={draft.sourceBookId||''} onChange={e=>update({sourceBookId:e.target.value||null})}><option value="">دون كتاب محدد (إن سمحت الخطة)</option>{data?.books.filter(b=>b.semester==null||b.semester===draft.semester||b.id===draft.sourceBookId).map(b=><option key={b.id} value={b.id}>{b.title}</option>)}</select></label>
              <Lines label="أهداف التعلم" value={draft.objectives} onChange={objectives=>update({objectives})}/>
              {draft.content.map((s,i)=><div key={s.clientKey} className="space-y-2 rounded-lg border p-3"><label className={fieldClass}>عنوان المحور {i+1}<Input value={s.heading} onChange={e=>update({content:draft.content.map((v,j)=>i===j?{...v,heading:e.target.value}:v)})}/></label><LabeledTextarea label="الشرح والمحتوى" rows={5} value={s.body} onChange={e=>update({content:draft.content.map((v,j)=>i===j?{...v,body:e.target.value}:v)})}/><Lines label="مراجع الصفحات (اختياري)" value={s.pageRefs||[]} onChange={pageRefs=>update({content:draft.content.map((v,j)=>i===j?{...v,pageRefs}:v)})}/><Button type="button" variant="outline" disabled={draft.content.length<=1} onClick={()=>update({content:draft.content.filter((_,j)=>j!==i)})}>إزالة المحور</Button></div>)}
              <Button type="button" variant="outline" disabled={draft.content.length>=12} onClick={()=>update({content:[...draft.content,keyed({heading:'',body:'',pageRefs:[]})]})}>إضافة محور محتوى</Button>
            </section>
            <section className="space-y-3 border-t pt-4"><h4 className="font-black">٢. الدليل الدراسي</h4>
              <label className={fieldClass}>عنوان الدليل<Input value={draft.guide.title} onChange={e=>updateGuide({title:e.target.value})}/></label>
              <LabeledTextarea label="نظرة عامة" value={draft.guide.overview} onChange={e=>updateGuide({overview:e.target.value})}/>
              <Lines label="أهداف الدليل" value={draft.guide.objectives} onChange={objectives=>updateGuide({objectives})}/>
              <Lines label="المصطلحات والمفاهيم" value={draft.guide.keyTerms} onChange={keyTerms=>updateGuide({keyTerms})}/>
              {draft.guide.sections.map((s,i)=><div key={s.clientKey} className="space-y-2 rounded-lg border p-3"><label className={fieldClass}>محور الدليل {i+1}<Input value={s.title} onChange={e=>updateGuide({sections:draft.guide.sections.map((v,j)=>i===j?{...v,title:e.target.value}:v)})}/></label><LabeledTextarea label="ملخص المحور" value={s.summary} onChange={e=>updateGuide({sections:draft.guide.sections.map((v,j)=>i===j?{...v,summary:e.target.value}:v)})}/><Lines label="مخرجات المحور" value={s.outcomes} onChange={outcomes=>updateGuide({sections:draft.guide.sections.map((v,j)=>i===j?{...v,outcomes}:v)})}/><Lines label="مراجع الصفحات (اختياري)" value={s.pageRefs||[]} onChange={pageRefs=>updateGuide({sections:draft.guide.sections.map((v,j)=>i===j?{...v,pageRefs}:v)})}/><Button type="button" variant="outline" disabled={draft.guide.sections.length<=1} onClick={()=>updateGuide({sections:draft.guide.sections.filter((_,j)=>i!==j)})}>إزالة المحور</Button></div>)}
              <Button type="button" variant="outline" disabled={draft.guide.sections.length>=20} onClick={()=>updateGuide({sections:[...draft.guide.sections,keyed({title:'',summary:'',outcomes:[],pageRefs:[]})]})}>إضافة محور للدليل</Button>
              <Lines label="الأنشطة والتطبيقات" value={draft.guide.activities} onChange={activities=>updateGuide({activities})}/>
              <Lines label="أسئلة النقاش والمراجعة" value={draft.guide.discussionQuestions} onChange={discussionQuestions=>updateGuide({discussionQuestions})}/>
            </section>
            <section className="space-y-3 border-t pt-4"><h4 className="font-black">٣. امتحان الوحدة ومفتاح التصحيح</h4>
              <label className={fieldClass}>عنوان الامتحان<Input value={draft.exam.title} onChange={e=>updateExam({title:e.target.value})}/></label>
              <label className={fieldClass}>حد النجاح (%)<Input type="number" min={1} max={100} disabled={!!draft.unitId} value={draft.exam.passScore} onChange={e=>updateExam({passScore:Number(e.target.value)})}/></label>
              {draft.exam.questions.map((q,i)=><div key={q.clientKey} className="space-y-2 rounded-lg border p-3"><p className="font-black">سؤال {i+1}</p><label className={fieldClass}>نوع السؤال<select className={selectClass} value={q.type} onChange={e=>{const type=e.target.value as Q['type'];updateQ(i,{type,options:type==='TF'?['صح','خطأ']:type==='MCQ'?['','']:[],correctAnswer:type==='MCQ'||type==='TF'?'0':null})}}><option value="MCQ">اختيار من متعدد</option><option value="TF">صح أو خطأ</option><option value="SHORT">إجابة قصيرة</option><option value="ESSAY">مقالي</option></select></label>
                <LabeledTextarea label="نص السؤال" value={q.text} onChange={e=>updateQ(i,{text:e.target.value})}/>
                {(q.type==='MCQ'||q.type==='TF')?<><Lines label="خيارات الإجابة" value={q.options} onChange={options=>updateQ(i,{options})}/><label className={fieldClass}>الإجابة الصحيحة<select className={selectClass} value={q.correctAnswer??''} onChange={e=>updateQ(i,{correctAnswer:e.target.value})}><option value="">حدد الإجابة</option>{q.options.map((o,j)=><option key={j} value={String(j)}>{o||'الخيار '+(j+1)}</option>)}</select></label></>:<><LabeledTextarea label="الإجابة النموذجية" value={q.modelAnswer||''} onChange={e=>updateQ(i,{modelAnswer:e.target.value})}/><LabeledTextarea label="معايير التصحيح" value={q.rubric||''} onChange={e=>updateQ(i,{rubric:e.target.value})}/></>}
                <label className={fieldClass}>الدرجة<Input type="number" min={1} max={50} value={q.points} onChange={e=>updateQ(i,{points:Number(e.target.value)})}/></label><Button type="button" variant="outline" disabled={draft.exam.questions.length<=3} onClick={()=>updateExam({questions:draft.exam.questions.filter((_,j)=>j!==i)})}>حذف السؤال</Button></div>)}
              <Button type="button" variant="outline" disabled={draft.exam.questions.length>=20} onClick={()=>updateExam({questions:[...draft.exam.questions,emptyQ()]})}>إضافة سؤال</Button>
            </section>
            <label className="flex items-start gap-2 rounded-md bg-amber-50 p-3 text-sm"><input type="checkbox" checked={draft.reviewedExam} onChange={e=>setDraft(d=>d?{...d,reviewedExam:e.target.checked}:d)}/>راجعت امتحان الوحدة والأسئلة والإجابات النموذجية وتأكدت من مطابقتها للأهداف والمحتوى الحالي.</label>
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={draft.acknowledgeShared} onChange={e=>setDraft(d=>d?{...d,acknowledgeShared:e.target.checked}:d)}/>{scope==='cohort'?'أؤكد أن هذه الحزمة خاصة بالدفعة المختارة ولا تُنشر بمجرد حفظها.':'أؤكد أن هذا التعديل للمنهج المشترك للبرنامج، وليس لدفعة واحدة.'}</label>
            <Button type="button" className="w-full" disabled={busy||!draft.reviewedExam||!draft.acknowledgeShared} onClick={()=>void save()}>{busy?'جارٍ الحفظ…':'حفظ الوحدة وامتحانها'}</Button>
            <p className="text-xs text-slate-600">{scope==='cohort'?'حفظ مسودة الدفعة لا يفعّل وحدتها أو امتحانها للطلاب.':'يبقى دليل الدراسة في مراجعة الإدارة وفق قواعد النشر الحالية، وتحفظ المحاولات السابقة.'}</p>
          </fieldset>
        </>}
      </DialogContent>
    </Dialog>
  </CardContent></Card>
}

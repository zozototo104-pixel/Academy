'use client'
import { useEffect,useState,type ReactNode } from 'react'
import { Tabs,TabsList,TabsTrigger,TabsContent } from '@/components/ui/tabs'
import { api } from '@/lib/store'
import { LearningResultQueue } from './LearningResultQueue'
import { LearningSharedMessages } from './LearningSharedMessages'
import { decisionActions,overviewActions,type OverviewAction } from '@/lib/learning-overview-policy'
import type { readSharedOverview } from '@/lib/learning-shared-overview'
type View=NonNullable<Awaited<ReturnType<typeof readSharedOverview>>>
type Cursor={at:string;id:string}
const input='w-full min-w-0 rounded border bg-white p-2 text-sm'
const stateNames:Record<string,string>={DRAFT:'مسودة',APPROVED:'معتمدة',SUBMITTED:'بانتظار الاعتماد',COLLECTING:'تجميع الطلاب',RECOMMENDED:'تمت التوصية',SCHEDULE_APPROVED:'اعتمد الموعد',CANCELLED:'ملغاة',PUBLISHED:'منشور',ARCHIVED:'مؤرشف',GENERATING:'قيد التوليد',REVIEW:'قيد المراجعة',READY:'مسجل كجاهز',FAILED:'فشل'}
const fmt=(v:number)=>v.toLocaleString('ar')
function Metrics({rows}:{rows:[string,number|string][]}){
  return <dl className="grid min-w-0 gap-2 sm:grid-cols-2 lg:grid-cols-3">{rows.map(([name,value])=><div key={name} className="min-w-0 rounded bg-slate-50 p-2"><dt className="text-xs text-slate-700">{name}</dt><dd className="break-words font-bold">{typeof value==='number'?fmt(value):value}</dd></div>)}</dl>
}
const tabDefinitions=[['plan','الخطة'],['roster','الدفعات والطلاب والمحاضرون'],['lectures','متابعة اللقاءات'],['materials','الكتب والمواد'],['attendance','متابعة الحضور والغياب'],['academic','الاختبارات والتقييمات'],['messages','المراسلات'],['decisions','القرارات والاعتمادات'],['audit','التقارير والسجل الرقابي']] as const
const panel='min-w-0 space-y-3 data-[state=inactive]:hidden'
const recorded=(v:string[])=>v.length?v.join('، '):'غير مسجّل'
export function LearningSharedOverview({programId,planRevision,sections}:{programId:string;planRevision:number;sections:Record<'plan'|'roster'|'materials'|'academic',ReactNode>}){
  const [tab,setTab]=useState('plan')
  const [openedMessages,setOpenedMessages]=useState(false)
  const decisions=tab==='decisions'
  const [filters,setFilters]=useState({cohortId:'',action:'',from:'',until:''})
  const [pages,setPages]=useState<Cursor[]>([])
  const [refresh,setRefresh]=useState(0)
  const [result,setResult]=useState<{key:string;view?:View;error?:string}|null>(null)
  const query=new URLSearchParams({programId})
  for(const [k,v] of Object.entries(filters))if(v)query.set(k,v)
  if(decisions)query.set('kind','decisions')
  const cursor=pages[pages.length-1]
  if(cursor){query.set('beforeTime',cursor.at);query.set('beforeId',cursor.id)}
  const url='/api/learning-shared-overview?'+query.toString(),key=url+'#'+planRevision+':'+refresh
  useEffect(()=>{
    let live=true
    const controller=new AbortController()
    api<View>(url,{signal:controller.signal}).then(view=>{if(live)setResult({key,view})}).catch(e=>{if(live)setResult({key,error:e instanceof Error?e.message:'تعذر تحميل المتابعة'})})
    return ()=>{live=false;controller.abort()}
  },[url,key])
  const current=result?.key===key?result:null,view=current?.view
  const update=(k:keyof typeof filters,v:string)=>{setPages([]);setFilters(f=>({...f,[k]:v}))}
  function navigate(next:string){
    if(next==='messages')setOpenedMessages(true)
    if(decisions!==(next==='decisions')){
      setPages([])
      setFilters(f=>({...f,action:'',from:'',until:''}))
    }
    setTab(next)
  }
  const c=view?.selected,w=view?.waiting
  // Options may stay visible while paging/filtering only inside this mounted program. Never retain earlier report rows.
  const options=result?.view?.cohorts??[]
  return <section dir="rtl" aria-label="ملف المتابعة المشترك" className="min-w-0 space-y-4 rounded-lg border bg-white p-3 sm:p-4">
    <header className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-lg font-bold">ملف المتابعة المشترك</h3><button type="button" className="rounded border px-3 py-2 text-sm" onClick={()=>{setPages([]);setRefresh(n=>n+1)}}>تحديث المؤشرات والسجل</button></header>
    <label className="block text-sm">نطاق المتابعة<select className={input} value={filters.cohortId} onChange={e=>update('cohortId',e.target.value)}><option value="">البرنامج بجميع دفعاته</option>{options.map(x=><option key={x.id} value={x.id}>{x.title}</option>)}</select></label>
    {current?.error&&<p role="alert">{current.error}</p>}
    {!current&&<p role="status">جارٍ تحميل الملف…</p>}
    <p className="text-xs text-slate-600">يغيّر اختيار الدفعة نطاق مؤشرات المتابعة والسجل؛ إجراءات الإدارة والتعديل تبقى داخل قوائمها الأصلية.</p>
    {view&&w&&<Metrics rows={[
      ['حالة الخطة',(stateNames[view.plan.status]??view.plan.status)+'، الإصدار '+fmt(view.plan.revision)],
      c?['المؤهلون في الدفعة / الحد الأدنى',fmt(w.launchEligible+view.enrolled.eligible)+(c.minimumStudents!=null?' / '+fmt(c.minimumStudents):'')]:
        ['المنتظرون المستوفون لشروط الأهلية',w.launchEligible],
      ['المحاضرات المجدولة',view.sessions.SCHEDULED??0],
      ['المواد المتاحة / المطلوبة',fmt(view.material.released)+' / '+fmt(view.material.required)],
    ]}/>}
    <Tabs value={tab} onValueChange={navigate} dir="rtl" className="min-w-0">
      <TabsList aria-label="أقسام ملف المتابعة" className="h-auto w-full flex-wrap justify-start gap-1 overflow-visible">
        {tabDefinitions.map(([id,title])=><TabsTrigger key={id} value={id} className="h-auto max-w-full whitespace-normal sm:flex-none">{title}</TabsTrigger>)}
      </TabsList>
      {/* Keep editors mounted while navigating: switching tabs must not discard their unsaved drafts. */}
      <TabsContent value="plan" forceMount className={panel}>{sections.plan}</TabsContent>
      <TabsContent value="roster" forceMount className={panel}>
        {view&&w&&<>
          <h4 className="font-bold">الدفعات والطلاب</h4>
          <Metrics rows={[
            ['اعتماد المنهج',view.plan.curriculumApproved?'معتمد':'غير معتمد'],['تسجيلات الانتظار قبل التفعيل',w.waiting],
            ['المستوفون ماليًا من المنتظرين',w.financeEligible],['غير المستوفين ماليًا من المنتظرين',w.waiting-w.financeEligible],
            ['تسجيلات بدأت دراستها بالإطلاق',view.activated],['التسجيلات الدراسية المرتبطة بالدفعات',view.enrolled.count],['التسجيلات الدراسية المؤهلة حاليًا',view.enrolled.eligible],['مواعيد دفعات تنتظر اعتماد الإدارة',view.scheduleApprovalsPending],
            ...(view.launchReady!=null?([['استيفاء شروط الإطلاق الآن',view.launchReady?'مستوفاة':'لم تكتمل']] as [string,string][]):[]),
            ...(c?([['حالة الدفعة',c.activatedAt?'انطلقت':stateNames[c.status]??c.status],['الحد الأدنى / الأعلى',(c.minimumStudents==null?'غير محدد':fmt(c.minimumStudents))+' / '+(c.maximumStudents==null?'غير محدد':fmt(c.maximumStudents))]] as [string,string][]):[]),
          ]}/>
        </>}
        {sections.roster}
      </TabsContent>
      <TabsContent value="lectures" className={panel}>
        <h4 className="font-bold">ملخص المحاضرات واللقاءات</h4>
        <p className="text-xs">الأعداد حسب الموعد المجدول ولا تؤكّد انعقاد اللقاء. الجدولة والتعديل من مساحة المحاضرات الأصلية.</p>
        {c&&<p className="text-xs">هذه الأعداد للقاءات المسندة إلى هذه الدفعة، دون اللقاءات العامة للبرنامج.</p>}
        {view&&<Metrics rows={[
          ['مجدولة',view.sessions.SCHEDULED??0],['موعدها جارٍ',view.sessions.LIVE??0],['انتهى موعدها',view.sessions.ENDED??0],['مؤجلة',view.sessions.RESCHEDULED??0],['ملغاة',view.sessions.CANCELLED??0],
        ]}/>}
      </TabsContent>
      <TabsContent value="materials" forceMount className={panel}>
        {view&&<Metrics rows={[
          ['المواد المطلوبة للبرنامج',view.material.required],['مستلمة وبانتظار التأكيد',view.material.received],['مؤكدة بمصدر',view.material.confirmed],['متأخرة وفق موعد التسليم',view.material.overdue],
          [c?'مواد أُتيحت لهذه الدفعة أو للبرنامج كله':'مواد أُتيحت لدفعة أو للبرنامج',view.material.released],
        ]}/>}
        {sections.materials}
      </TabsContent>
      <TabsContent value="attendance" className={panel}>
        <h4 className="font-bold">سجل مؤشرات الحضور والغياب</h4>
        <p className="text-xs">أعداد السجلات الفعلية للقاءات غير الملغاة أو المؤجلة. عدم وجود سجل لا يعني غيابًا. إدارة حضور الأفراد من مساحة المحاضرات الأصلية.</p>
        {c&&<p className="text-xs">النطاق: اللقاءات المسندة لهذه الدفعة فقط.</p>}
        {view&&<Metrics rows={[
          ['سجلات دخول غير مؤكدة',view.attendance.JOINED??0],['سجلات حضور',view.attendance.PRESENT??0],['سجلات غياب',view.attendance.ABSENT??0],
        ]}/>}
      </TabsContent>
      <TabsContent value="academic" forceMount className={panel}>
        {view&&<Metrics rows={[
          ['الامتحانات المسجلة للبرنامج',Object.values(view.exams).reduce((a,b)=>a+b,0)],['امتحانات تنتظر المراجعة',view.exams.REVIEW??0],['الواجبات المنشورة للبرنامج',view.assignments.PUBLISHED??0],
        ]}/>}
        {sections.academic}
      </TabsContent>
      {openedMessages&&<TabsContent value="messages" forceMount className={panel}>
        <LearningSharedMessages key={filters.cohortId} programId={programId} cohortId={filters.cohortId}/>
      </TabsContent>}
      {(tab==='decisions'||tab==='audit')&&<TabsContent value={tab} className={panel}>
        <h4 className="font-bold">{decisions?'القرارات والاعتمادات':'التقارير والسجل الرقابي'}</h4>
        {decisions&&view&&<LearningResultQueue key={programId+':'+filters.cohortId+':'+key} programId={programId} cohortId={filters.cohortId}/>}
        {decisions&&view&&<Metrics rows={[['مواعيد دفعات تنتظر اعتماد الإدارة',view.scheduleApprovalsPending],['حالة الخطة',stateNames[view.plan.status]??view.plan.status]]}/>}
    <div className="grid gap-2 sm:grid-cols-3"><label className="text-sm">نوع الإجراء<select className={input} value={filters.action} onChange={e=>update('action',e.target.value)}><option value="">كل الأنواع</option>{(decisions?decisionActions:Object.keys(overviewActions) as OverviewAction[]).map(k=><option key={k} value={k}>{overviewActions[k]}</option>)}</select></label>
      <label className="text-sm">من تاريخ (UTC)<input className={input} type="date" value={filters.from} max={filters.until||undefined} onChange={e=>update('from',e.target.value)}/></label>
      <label className="text-sm">إلى تاريخ (UTC)<input className={input} type="date" value={filters.until} min={filters.from||undefined} onChange={e=>update('until',e.target.value)}/></label></div>
    {view&&<>
      {!view.audit.events.length&&<p className="text-sm">لا توجد إجراءات موثّقة ضمن هذا النطاق والتصفية.</p>}
      <ol className="space-y-2">{view.audit.events.map(e=><li key={e.id} className="min-w-0 space-y-1 break-words rounded border p-2 text-sm">
        <strong>{e.label}{e.operation?' · '+e.operation:''}</strong><p>{e.actorName} · <time dateTime={e.createdAt}>{new Date(e.createdAt).toLocaleString('ar')}</time></p>
        <p>السابق: {recorded(e.previous)}</p><p>{(e.action.startsWith('LEARNING_COHORT_AMENDMENT_')&&!e.operation||e.action.startsWith('LEARNING_PLAN_POLICY_'))?'المقترح':'التالي'}: {recorded(e.next)}</p><p>السبب: {e.reason??'غير متاح في السجل المعروض'}</p>
      </li>)}</ol>
      <div className="flex flex-wrap gap-3"><button disabled={!pages.length} type="button" onClick={()=>setPages(p=>p.slice(0,-1))}>الأحدث</button><button disabled={!view.audit.next} type="button" onClick={()=>{const n=view.audit.next;if(n)setPages(p=>[...p,n])}}>الأقدم</button></div>
    </>}
      </TabsContent>}
    </Tabs>
  </section>
}

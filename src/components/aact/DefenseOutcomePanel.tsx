'use client'
import { useEffect, useState } from 'react'
import { api } from '@/lib/store'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { defenseModes } from '@/lib/thesis-meeting'
type Decision={kind:string;fileVersion:number;defenseScore:number;writtenScore:number|null;reason:string;studentInstructions:string;createdAt:string}
type Data={committeeRevision:number;lifecycleRevision:number;fileVersion:number;originalFileVersion:number;approvedScore:number|null;decision:Decision|null;reopening:Decision|null;resolution:Decision|null;canDecide:boolean;canReopen:boolean;canConfirm:boolean;canReschedule:boolean}
const labels:Record<string,string>={CONDITIONAL_PASS:'اجتياز مشروط بإقرار التعديلات',REVISION_REQUIRED:'تعديلات جوهرية ثم إعادة المناقشة',REDEFENSE_REQUIRED:'إعادة المناقشة',PASSED:'اجتاز المناقشة',NOT_PASSED:'لم يجتز',REDEFENSE_SCHEDULED:'جُدولت محاولة جديدة'}
export function DefenseOutcomePanel({sessionId,onChanged}:{sessionId:string;onChanged?:()=>void}){
  const [open,setOpen]=useState(false)
  const [data,setData]=useState<Data|null>(null)
  const [reload,setReload]=useState(0)
  const [kind,setKind]=useState('CONDITIONAL_PASS')
  const [reason,setReason]=useState('')
  const [instructions,setInstructions]=useState('')
  const [written,setWritten]=useState('')
  const [date,setDate]=useState('')
  const [mode,setMode]=useState('ACADEMY')
  const [url,setUrl]=useState('')
  const [zoomPasscode,setZoomPasscode]=useState('')
  const [location,setLocation]=useState('')
  const [confirmed,setConfirmed]=useState(false)
  const [requestId,setRequestId]=useState('')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  useEffect(()=>{
    if(!open)return
    let cancelled=false
    api<Data>('/api/defense/outcomes?'+new URLSearchParams({sessionId})).then(value=>{if(!cancelled){setData(value);setError('')}}).catch(err=>{if(!cancelled){setData(null);setError(err instanceof Error?err.message:'تعذر تحميل القرار')}})
    return()=>{cancelled=true}
  },[open,sessionId,reload])
  const action=data?.canDecide?'DECIDE':data?.canReopen?'REOPEN_FAILED':data?.canConfirm?'CONFIRM_CONDITIONAL':data?.canReschedule?'SCHEDULE_REDEFENSE':''
  const decisionKind=action==='REOPEN_FAILED'&&kind==='CONDITIONAL_PASS'?'REVISION_REQUIRED':kind
  const ready=!!action&&confirmed&&reason.trim().length>=10&&instructions.trim().length>=10&&
    (action!=='CONFIRM_CONDITIONAL'||(written.trim()!==''&&Number.isFinite(Number(written))&&Number(written)>=0&&Number(written)<=100))&&
    (action!=='SCHEDULE_REDEFENSE'||(!!date&&Number.isFinite(new Date(date).getTime())&&(!['ZOOM','MEET','EXTERNAL'].includes(mode)||!!url.trim())&&(mode!=='ONSITE'||!!location.trim())))
  function edit(){setConfirmed(false);setRequestId('');setError('')}
  async function save(){
    if(!data||!ready||busy)return
    const key=requestId||crypto.randomUUID()
    setRequestId(key);setBusy(true);setError('')
    try{
      await api('/api/defense/outcomes',{method:'POST',body:JSON.stringify({sessionId,requestId:key,action,kind:['DECIDE','REOPEN_FAILED'].includes(action)?decisionKind:'',reason,studentInstructions:instructions,
        committeeRevision:data.committeeRevision,lifecycleRevision:data.lifecycleRevision,fileVersion:data.fileVersion,confirmed:true,
        ...(action==='CONFIRM_CONDITIONAL'?{writtenScore:Number(written),committeeConfirmedRevision:true}:{}),
        ...(action==='SCHEDULE_REDEFENSE'?{scheduledAt:new Date(date).toISOString(),mode,meetingUrl:url,location,...(mode==='ZOOM'?{zoomPasscode}:{})}:{})})})
      setData(null);setReload(v=>v+1);setReason('');setInstructions('');setZoomPasscode('');setConfirmed(false);setRequestId('');onChanged?.()
    }catch(err){setError(err instanceof Error?err.message:'تعذر حفظ القرار')}finally{setBusy(false)}
  }
  return <section className="space-y-2 rounded border p-2 text-xs" dir="rtl">
    <Button type="button" size="sm" variant="outline" aria-expanded={open} disabled={busy} onClick={()=>{setData(null);setOpen(!open)}}>قرارات اللجنة والتعديلات وإعادة المناقشة</Button>
    {open&&<>
      {!data&&!error&&<p>جارٍ التحميل...</p>}
      {data&&<>
        <p>نسخة المناقشة {data.originalFileVersion} · النسخة الحالية {data.fileVersion}</p>
        {data.approvedScore!=null&&<p>درجة المناقشة البشرية المعتمدة: {data.approvedScore}/100</p>}
        {[data.decision,data.reopening,data.resolution].filter((item):item is Decision=>!!item).map((item,i)=><div className="rounded border p-2" key={i}><p className="font-bold">{labels[item.kind]||item.kind}</p><p>نسخة {item.fileVersion} — {new Date(item.createdAt).toLocaleString('ar-EG')}</p><p className="whitespace-pre-wrap">السبب الإداري: {item.reason}</p><p className="whitespace-pre-wrap">التعليمات الموجهة للطالب: {item.studentInstructions}</p></div>)}
        {data.decision&&!data.resolution&&!action&&<p>بانتظار تسليم النسخة المطلوبة واعتماد جاهزيتها. لا تُصدر نتيجة تخرج قبل حسم القرار.</p>}
        {!!action&&<>
          {['DECIDE','REOPEN_FAILED'].includes(action)&&<><p>{action==='REOPEN_FAILED'?'إعادة فتح عدم الاجتياز بقرار صريح، مع حفظ النتيجة السابقة. لن يسمح النظام بتعديل نتيجة صدرت لها شهادة.':'النجاح النهائي أو عدم الاجتياز النهائي يُسجل من نموذج النتيجة المعتاد. اختر هنا قراراً يحتاج إجراءً لاحقاً.'}</p><select aria-label="نوع القرار الأكاديمي" value={decisionKind} disabled={busy} className="w-full rounded border p-2" onChange={e=>{edit();setKind(e.target.value)}}>
            {(action==='REOPEN_FAILED'?['REVISION_REQUIRED','REDEFENSE_REQUIRED']:['CONDITIONAL_PASS','REVISION_REQUIRED','REDEFENSE_REQUIRED']).map(value=><option key={value} value={value}>{labels[value]}</option>)}
          </select></>}
          {action==='CONFIRM_CONDITIONAL'&&<><p>إقرار اللجنة للتعديلات بعد اعتماد النسخة الجديدة. تحفظ درجة المناقشة الأصلية وتُعتمد درجة البحث المعدل.</p><label>درجة البحث المعدل / 100<Input type="number" min={0} max={100} value={written} disabled={busy} onChange={e=>{edit();setWritten(e.target.value)}}/></label></>}
          {action==='SCHEDULE_REDEFENSE'&&<><p>محاولة جديدة مع الحفاظ على المحاولة السابقة والمستحق الأصلي، وتعيين اللجنة من جديد.</p>
            <Input aria-label="موعد إعادة المناقشة" type="datetime-local" value={date} disabled={busy} onChange={e=>{edit();setDate(e.target.value)}}/>
            <select aria-label="طريقة إعادة المناقشة" value={mode} className="w-full rounded border p-2" disabled={busy} onChange={e=>{edit();setMode(e.target.value);setUrl('');setZoomPasscode('');setLocation('')}}>{Object.entries(defenseModes).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select>
            {mode==='ZOOM'&&<Input aria-label="رمز مرور Zoom لإعادة المناقشة (اختياري)" type="password" autoComplete="off" maxLength={64} value={zoomPasscode} disabled={busy} onChange={e=>{edit();setZoomPasscode(e.target.value)}}/>}
            {mode==='ONSITE'?<Input aria-label="مكان إعادة المناقشة" value={location} disabled={busy} onChange={e=>{edit();setLocation(e.target.value)}}/>:<Input aria-label="رابط إعادة المناقشة" value={url} disabled={busy} onChange={e=>{edit();setUrl(e.target.value)}}/>}
          </>}
          <Textarea aria-label="سبب القرار الإداري السري" placeholder="سبب سري لا يظهر للطالب" maxLength={2000} value={reason} disabled={busy} onChange={e=>{edit();setReason(e.target.value)}}/>
          <Textarea aria-label="تعليمات القرار الموجهة للطالب" placeholder="تعليمات ظاهرة للطالب" maxLength={4000} value={instructions} disabled={busy} onChange={e=>{edit();setInstructions(e.target.value)}}/>
          <label className="flex gap-2"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/>أؤكد القرار ومطابقته لإقرار اللجنة والنسخة المعروضة</label>
          <Button type="button" size="sm" disabled={!ready||busy} onClick={()=>void save()}>{action==='DECIDE'?'حفظ القرار غير النهائي':action==='REOPEN_FAILED'?'إعادة فتح النتيجة بقرار موثق':action==='CONFIRM_CONDITIONAL'?'إقرار التعديلات واعتماد الاجتياز':'إنشاء محاولة جديدة'}</Button>
        </>}
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>{setData(null);setReload(v=>v+1)}}>تحديث حالة القرار</Button>
      </>}
      {error&&<p role="alert" className="text-red-700">{error}</p>}
    </>}
  </section>
}

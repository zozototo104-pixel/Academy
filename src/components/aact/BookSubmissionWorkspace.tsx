'use client'

import {useCallback,useEffect,useRef,useState} from 'react'
import {api} from '@/lib/store'
import {Button} from '@/components/ui/button'
import {Card,CardContent} from '@/components/ui/card'
import {Input} from '@/components/ui/input'
import {Textarea} from '@/components/ui/textarea'
type Program={id:string;titleAr:string;semestersCount:number|null}
type Submission={id:string;mimeType?:string;title:string;author:string|null;programTitle:string;supervisorName:string|null;semester:number|null;note:string|null;fileName:string;size:number;status:'SUBMITTED'|'RECEIVED'|'RETURNED';adminNote:string|null}
type PendingUpload={id:string;title:string;fileName:string;size:number}
type Data={programs:Program[];submissions:Submission[];pendingUploads?:PendingUpload[]}
const endpoint='/api/supervisor/book-submissions'
const receiptKey='academy.book-submission.receipt.v1'
type Receipt={id:string;title:string;status:'UPLOADING'|Submission['status']}
type Recovery={id:string;receipt?:Receipt;error?:string}
function rememberReceipt(id:string){
  try{window.sessionStorage.setItem(receiptKey,id);return true}catch{return false}
}
function forgetReceipt(id:string){
  try{if(window.sessionStorage.getItem(receiptKey)===id)window.sessionStorage.removeItem(receiptKey)}catch{/* a saved receipt can be acknowledged again */}
}
function delivered(status:unknown):status is Submission['status']{
  return status==='SUBMITTED'||status==='RECEIVED'||status==='RETURNED'
}
async function recoverReceipt():Promise<Recovery|null>{
  let id:string|null
  try{id=window.sessionStorage.getItem(receiptKey)}catch{return null}
  if(!id)return null
  try{
    const {receipt}=await api<{receipt:Receipt}>(endpoint+'?receipt='+encodeURIComponent(id))
    if(receipt?.id!==id||typeof receipt.title!=='string'||(receipt.status!=='UPLOADING'&&!delivered(receipt.status)))throw new Error('Invalid receipt')
    return {id,receipt}
  }catch(e){
    if((e as {status?:number})?.status===404){forgetReceipt(id);return null}
    return {id,error:'تعذر التحقق من إيصال التسليم السابق. حدّث القائمة قبل إرسال كتاب جديد.'}
  }
}
const labels={SUBMITTED:'بانتظار استلام الإدارة',RECEIVED:'استلمته الإدارة',RETURNED:'أعيد للمراجعة'}
const chunkSize=384*1024
const maxSize=10*1024*1024
const empty={programId:'',title:'',author:'',semester:'',note:''}
function encode(bytes:Uint8Array){
  let text=''
  for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192))
  return btoa(text)
}
const write=(body:unknown)=>api<{ok:boolean;status?:string}>(endpoint,{method:'POST',body:JSON.stringify(body)})
export function BookSubmissionWorkspace({admin=false}:{admin?:boolean}){
  const [data,setData]=useState<Data>({programs:[],submissions:[]})
  const [form,setForm]=useState(empty)
  const [file,setFile]=useState<File|null>(null)
  const [loading,setLoading]=useState(true)
  const [busy,setBusy]=useState(false)
  const [percent,setPercent]=useState(0)
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')
  const [notes,setNotes]=useState<Record<string,string>>({})
  const input=useRef<HTMLInputElement>(null)
  const [resume,setResume]=useState<{id:string;file:File;metadata:string}|null>(null)
  const [recovery,setRecovery]=useState<Recovery|null>(null)
  const load=useCallback(async()=>{
    try{
      const [result,previous]=await Promise.all([api<Data>(endpoint),admin?Promise.resolve(null):recoverReceipt()])
      setData(result);setRecovery(previous);setError('')
      setForm(f=>result.programs.some(p=>p.id===f.programId)?f:{...f,programId:result.programs[0]?.id||'',semester:''})
    }catch(e){setError(e instanceof Error?e.message:'تعذر تحميل التسليمات')}
    finally{setLoading(false)}
  },[admin])
  useEffect(()=>{let live=true
    Promise.all([api<Data>(endpoint),admin?Promise.resolve(null):recoverReceipt()]).then(([result,previous])=>{
      if(live){setData(result);setRecovery(previous);setForm(f=>result.programs.some(p=>p.id===f.programId)?f:{...f,programId:result.programs[0]?.id||'',semester:''});setLoading(false)}
    }).catch(e=>{if(live){setError(e instanceof Error?e.message:'تعذر تحميل التسليمات');setLoading(false)}})
    return()=>{live=false}
  },[admin])
  const selected=data.programs.find(p=>p.id===form.programId)
  const recoveryLocked=!!recovery&&(recovery.id!==resume?.id||recovery.receipt?.status!=='UPLOADING')
  function acknowledgeReceipt(){
    if(!recovery?.receipt||!delivered(recovery.receipt.status))return
    forgetReceipt(recovery.id)
    if(resume?.id===recovery.id){setResume(null);setFile(null);if(input.current)input.current.value='';setForm({...empty,programId:form.programId})}
    setRecovery(null);setPercent(0);setError('');setNotice('')
  }
  async function submit(){
    if(loading||busy||recoveryLocked||!file||!form.title.trim()||!selected)return
    if(file.size<1||file.size>maxSize){setError('حجم الكتاب يجب ألا يتجاوز 10 ميجابايت');return}
    if(!/\.(pdf|docx?|txt)$/i.test(file.name)){setError('اختر PDF أو Word أو TXT');return}
    const metadata={...form,semester:form.semester?Number(form.semester):null,fileName:file.name,size:file.size,mimeType:file.type||'application/octet-stream'}
    const encoded=JSON.stringify(metadata)
    if(resume&&(resume.file!==file||resume.metadata!==encoded)){
      setError('هناك رفع غير مكتمل. ألغِه أولًا قبل تغيير الملف أو بياناته.');return
    }
    const id=resume?.id||crypto.randomUUID()
    // Persist only the opaque request ID before any network write. A new
    // submission is not safe if the browser cannot retain its receipt.
    if(!rememberReceipt(id)){setError('تعذر حفظ معرّف التسليم في جلسة المتصفح. فعّل تخزين الجلسة ثم أعد المحاولة.');return}
    setResume({id,file,metadata:encoded})
    setBusy(true);setError('');setNotice('');setPercent(0)
    try{
      const started=await write({action:'start',submissionId:id,...metadata})
      let status=started.status
      if(status==='UPLOADING'){
        const total=Math.ceil(file.size/chunkSize)
        for(let i=0;i<total;i++){
          const bytes=new Uint8Array(await file.slice(i*chunkSize,(i+1)*chunkSize).arrayBuffer())
          await write({action:'chunk',submissionId:id,index:i,chunk:encode(bytes)})
          setPercent(Math.floor((i+1)/total*95))
        }
        status=(await write({action:'complete',submissionId:id})).status
      }
      if(!delivered(status))throw new Error('تعذر تأكيد اكتمال التسليم. تحقق من الإيصال قبل إعادة الإرسال.')
      forgetReceipt(id);setRecovery(null)
      setResume(null);setPercent(100);setFile(null);if(input.current)input.current.value=''
      setForm({...empty,programId:form.programId})
      await load();setNotice('تم تسليم الكتاب للإدارة. لم يُنشر ولم يبدأ تحليل المحتوى.')
    }catch(e){setError(e instanceof Error?e.message:'تعذر تسليم الكتاب. يمكنك إعادة المحاولة دون إعادة إنشاء تسليم جديد.')}
    finally{setBusy(false)}
  }
  async function abort(id=resume?.id){
    if(!id||busy)return
    setBusy(true);setError('');setNotice('')
    try{
      await write({action:'abort',submissionId:id})
      forgetReceipt(id)
      if(resume?.id===id){setResume(null);setPercent(0)}
      await load();setNotice('أُلغي الرفع غير المكتمل.')
    }catch(e){
      const status=(e as {status?:number})?.status
      if(status===404){
        forgetReceipt(id)
        if(resume?.id===id){setResume(null);setPercent(0)}
        await load()
      }else if(status===409){
        await load()
        setError('تعذر إلغاء الرفع؛ تحقق من حالته الحالية قبل إعادة الإرسال.')
      }else setError(e instanceof Error?e.message:'تعذر إلغاء الرفع')
    }finally{setBusy(false)}
  }
  async function download(s:Submission){
    if(busy)return
    setBusy(true);setError('');setPercent(0);setNotice('')
    try{
      const parts:ArrayBuffer[]=[]
      const count=Math.ceil(s.size/chunkSize)
      for(let index=0;index<count;index++){
        const response=await fetch(endpoint+'?download='+encodeURIComponent(s.id)+'&index='+index,{cache:'no-store'})
        if(!response.ok)throw new Error('تعذر تنزيل جزء من الكتاب؛ أعد المحاولة.')
        const bytes=await response.arrayBuffer()
        if(bytes.byteLength!==Math.min(chunkSize,s.size-index*chunkSize))throw new Error('الملف غير مكتمل؛ أعد التنزيل.')
        parts.push(bytes);setPercent(Math.floor((index+1)/count*100))
      }
      const blob=new Blob(parts,{type:s.mimeType||'application/octet-stream'})
      if(blob.size!==s.size)throw new Error('حجم الملف النهائي غير مطابق')
      const url=URL.createObjectURL(blob)
      const link=document.createElement('a');link.href=url;link.download=s.fileName;document.body.appendChild(link);link.click();link.remove()
      window.setTimeout(()=>URL.revokeObjectURL(url),30000)
      setNotice('اكتمل تنزيل ملف الكتاب.')
    }catch(e){setError(e instanceof Error?e.message:'تعذر تنزيل الكتاب')}
    finally{setBusy(false)}
  }
  async function review(s:Submission,status:'RECEIVED'|'RETURNED'){
    if(busy)return
    const adminNote=notes[s.id]?.trim()||''
    if(status==='RETURNED'&&!adminNote){setError('اكتب سبب إعادة الكتاب للمشرف');return}
    setBusy(true);setNotice('');setError('')
    try{await write({action:'review',submissionId:s.id,status,adminNote});await load();setNotice(status==='RECEIVED'?'تم إثبات استلام الكتاب. استخدم إدارة الكتب لإضافته وتحليله بالطريقة الحالية.':'أعيد التسليم مع الملاحظة.')}
    catch(e){setError(e instanceof Error?e.message:'تعذر حفظ قرار الاستلام')}
    finally{setBusy(false)}
  }
  const pending=(data.pendingUploads??[]).filter(p=>(p.id!==resume?.id||!selected)&&(!recoveryLocked||p.id!==recovery?.id))
  if(!admin&&!loading&&!data.programs.length&&!data.submissions.length&&!pending.length&&!recovery&&!error)return null
  return <Card dir="rtl"><CardContent className="min-w-0 space-y-4 p-4">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0"><h3 className="font-black text-[#0f2b46]">{admin?'الكتب المسلّمة للإدارة':'تسليم كتاب للإدارة'}</h3><p className="text-xs leading-6 text-slate-600">{admin?'استلم الملف ونزّله ثم أضفه من إدارة الكتب. لا يؤدي الاستلام إلى نشر الكتاب أو تشغيل التوليد.':'ارفع كتابًا لبرنامج ضمن تكليفك. تتولى الإدارة إضافته واعتماده وتحليله وتوليد محتواه بالطريقة الحالية.'}</p></div>
      <Button type="button" variant="outline" disabled={loading||busy} onClick={()=>{setLoading(true);void load()}}>تحديث</Button>
    </div>
    {error&&<p role="alert" className="break-words text-sm text-red-700">{error}</p>}
    {admin&&busy&&percent>0&&<progress className="w-full" max={100} value={percent} aria-label="تقدم تنزيل الكتاب"/>}
    {notice&&<p role="status" className="break-words text-sm text-emerald-700">{notice}</p>}
    {!admin&&recoveryLocked&&recovery&&<section className="min-w-0 space-y-2 rounded-lg border p-3" aria-label="إيصال التسليم السابق">
      <h4 className="font-bold">إيصال التسليم السابق</h4>
      {recovery.error?<p role="alert" className="text-sm text-red-700">{recovery.error}</p>:recovery.receipt&&<>
        <p className="break-words text-sm">{recovery.receipt.title} — {recovery.receipt.status==='UPLOADING'?'لم يكتمل التسليم':labels[recovery.receipt.status]}</p>
        {recovery.receipt.status==='UPLOADING'?<>
          <p className="text-xs">يمكنك إلغاء الرفع غير المكتمل ثم اختيار الملف من جديد.</p>
          <Button type="button" variant="outline" disabled={busy||loading} onClick={()=>void abort(recovery.id)}>إلغاء الرفع السابق</Button>
        </>:<>
          <p role="status" className="text-sm text-emerald-700">تم العثور على تسليم الكتاب السابق؛ لا حاجة لإعادة رفعه.</p>
          <Button type="button" variant="outline" disabled={busy||loading} onClick={acknowledgeReceipt}>فهمت، تسليم كتاب آخر</Button>
        </>}
      </>}
    </section>}
    {!admin&&pending.length>0&&<section className="min-w-0 space-y-2 rounded-lg border p-3" aria-label="عمليات رفع الكتب غير المكتملة">
      <h4 className="font-bold">عمليات رفع غير مكتملة</h4>
      <p className="text-xs leading-6 text-slate-600">لم تُسلّم هذه الملفات للإدارة. يمكنك إلغاء الرفع القديم ثم اختيار الملف ورفعه من جديد.</p>
      {pending.map(p=><div key={p.id} className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 break-all text-sm">{p.title} — {p.fileName}</div>
        <Button type="button" variant="outline" disabled={busy} onClick={()=>void abort(p.id)}>إلغاء رفع {p.title}</Button>
      </div>)}
    </section>}
    {!admin&&selected&&<form className="min-w-0 space-y-3 rounded-lg border p-3" onSubmit={e=>{e.preventDefault();void submit()}}>
      <fieldset disabled={loading||busy||recoveryLocked||!!resume} className="min-w-0 space-y-3">
        <label className="block space-y-1 text-sm font-bold">البرنامج<select className="h-10 w-full rounded-md border bg-white px-2" value={form.programId} onChange={e=>setForm(f=>({...f,programId:e.target.value,semester:''}))}>{data.programs.map(p=><option key={p.id} value={p.id}>{p.titleAr}</option>)}</select></label>
        <label className="block space-y-1 text-sm font-bold">عنوان الكتاب<Input required maxLength={220} value={form.title} onChange={e=>setForm(f=>({...f,title:e.target.value}))}/></label>
        <label className="block space-y-1 text-sm font-bold">المؤلف (اختياري)<Input maxLength={180} value={form.author} onChange={e=>setForm(f=>({...f,author:e.target.value}))}/></label>
        <label className="block space-y-1 text-sm font-bold">الفصل الدراسي<select className="h-10 w-full rounded-md border bg-white px-2" value={form.semester} onChange={e=>setForm(f=>({...f,semester:e.target.value}))}><option value="">كل الفصول / غير محدد</option>{Array.from({length:Math.min(12,selected.semestersCount||12)},(_,i)=><option key={i+1} value={i+1}>{i+1}</option>)}</select></label>
        <label className="block space-y-1 text-sm font-bold">ملاحظات للإدارة<Textarea maxLength={2000} value={form.note} onChange={e=>setForm(f=>({...f,note:e.target.value}))}/></label>
        <label className="block space-y-1 text-sm font-bold">ملف الكتاب (PDF / Word / TXT، حتى 10 ميجابايت)<Input ref={input} type="file" accept=".pdf,.doc,.docx,.txt" onChange={e=>setFile(e.target.files?.[0]||null)}/></label>
      </fieldset>
      {(busy||percent>0)&&<progress className="w-full" max={100} value={percent} aria-label="تقدم رفع الكتاب"/>}
      <div className="flex flex-wrap gap-2"><Button type="submit" disabled={loading||busy||recoveryLocked||!file||!form.title.trim()}>{busy?'جارٍ التسليم…':resume?'متابعة الرفع':'رفع وتسليم الكتاب'}</Button>{resume&&!busy&&<Button type="button" variant="outline" onClick={()=>void abort()}>إلغاء الرفع</Button>}</div>
    </form>}
    {loading?<p role="status" className="text-sm">جارٍ تحميل الكتب المسلّمة…</p>:data.submissions.length===0?<p className="text-sm text-slate-500">لا توجد كتب مسلّمة بعد.</p>:data.submissions.map(s=><div key={s.id} className="min-w-0 space-y-2 rounded-lg border p-3">
      <div className="flex flex-wrap justify-between gap-2"><h4 className="min-w-0 break-words font-bold">{s.title}</h4><span className="text-xs font-bold">{labels[s.status]}</span></div>
      <p className="break-words text-xs leading-6 text-slate-600">{s.programTitle}{s.semester?' — الفصل '+s.semester:''}{s.author?' — '+s.author:''}{s.supervisorName?' — '+s.supervisorName:''}</p>
      <p className="break-all text-xs">{s.fileName} — {(s.size/1024).toFixed(1)} كيلوبايت</p>
      {s.note&&<p className="whitespace-pre-wrap break-words text-sm">{s.note}</p>}
      {s.adminNote&&<p className="whitespace-pre-wrap break-words text-sm">ملاحظة الإدارة: {s.adminNote}</p>}
      {admin&&<><Button type="button" variant="outline" disabled={busy} onClick={()=>void download(s)}>تنزيل ملف الكتاب</Button>
      {s.status==='SUBMITTED'&&<><label className="block space-y-1 text-sm">ملاحظة الاستلام / سبب الإعادة<Textarea value={notes[s.id]||''} maxLength={2000} disabled={busy} onChange={e=>setNotes(n=>({...n,[s.id]:e.target.value}))}/></label><div className="flex flex-wrap gap-2"><Button type="button" disabled={busy} onClick={()=>void review(s,'RECEIVED')}>تأكيد الاستلام</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>void review(s,'RETURNED')}>إعادة للمراجعة</Button></div></>}</>}
    </div>)}
  </CardContent></Card>
}

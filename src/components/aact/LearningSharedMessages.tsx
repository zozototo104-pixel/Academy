'use client'
import {useEffect,useRef,useState} from 'react'
import {api} from '@/lib/store'
import {Button} from '@/components/ui/button'
import {Input} from '@/components/ui/input'
import {Textarea} from '@/components/ui/textarea'

type Recipient={id:string;fullName:string;reference:string}
const recipientLabel=(r:Recipient)=>r.fullName+' (طلب '+r.reference+')'
type Directory={scope:'ADMIN'|'SUPERVISION';recipients:Recipient[];next:string|null}
type Message={id:string;senderRole:string;content:string;mode:string;createdAt:string}
function LearningMessageThread({recipient,scope}:{recipient:Recipient;scope:Directory['scope']}){
  const [messages,setMessages]=useState<Message[]|null>(null)
  const [draft,setDraft]=useState('')
  const sending=useRef(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [refresh,setRefresh]=useState(0)
  const readUrl='/api/supervisor/messages?'+new URLSearchParams({admissionId:recipient.id,scope}).toString()
  useEffect(()=>{
    const controller=new AbortController()
    api<{messages:Message[]}>(readUrl,{signal:controller.signal})
      .then(data=>{if(!controller.signal.aborted)setMessages(data.messages)})
      .catch(e=>{if(!controller.signal.aborted){setMessages(null);setError(e instanceof Error?e.message:'تعذر تحميل المحادثة')}})
    return ()=>controller.abort()
  },[readUrl,refresh])
  async function send(){
    if(!draft.trim()||sending.current||messages===null)return
    sending.current=true
    setBusy(true);setError('')
    try{
      await api('/api/supervisor/messages',{method:'POST',body:JSON.stringify({admissionId:recipient.id,content:draft.trim(),mode:'TEXT',scope})})
      setDraft('');setRefresh(n=>n+1)
    }catch(e){setError(e instanceof Error?e.message:'تعذر إرسال الرسالة')}
    finally{sending.current=false;setBusy(false)}
  }
  return <article aria-label={'محادثة '+recipientLabel(recipient)} className="min-w-0 space-y-3 rounded-md border p-3">
    <div className="flex flex-wrap items-center justify-between gap-2"><h5 className="break-words font-bold">{recipientLabel(recipient)}</h5>
      <Button type="button" variant="outline" disabled={busy} onClick={()=>{setError('');setRefresh(n=>n+1)}}>تحديث المحادثة</Button>
    </div>
    {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}
    {messages===null&&!error&&<p role="status">جارٍ تحميل المحادثة…</p>}
    {messages&&<>
      {messages.length===0&&<p className="text-sm">لا توجد رسائل في المحادثة.</p>}
      <ol className="space-y-2">{messages.map(m=><li key={m.id} className="break-words rounded bg-slate-50 p-2 text-sm">
        <span className="font-bold">{m.senderRole==='ADMIN'?'الإدارة':m.senderRole==='SUPERVISOR'?'المشرف':m.senderRole==='AI'?'المشرف الذكي':'الطالب'}</span>{' '}
        <time dateTime={m.createdAt} className="text-xs text-slate-700">{new Date(m.createdAt).toLocaleString('ar')}</time>
        <p className="whitespace-pre-wrap">{m.content||(m.mode==='VOICE'?'ملاحظة صوتية، تُشغّل من مساحة المراسلات الأصلية.':'')}</p>
      </li>)}</ol>
      <form className="space-y-2" onSubmit={e=>{e.preventDefault();void send()}}>
        <label className="block text-sm">رسالة نصية<Textarea className="mt-1 w-full" maxLength={4000} value={draft} disabled={busy} onChange={e=>setDraft(e.target.value)}/></label>
        <Button type="submit" disabled={busy||!draft.trim()}>إرسال إلى الطالب المحدد</Button>
      </form>
    </>}
  </article>
}

export function LearningSharedMessages({programId,cohortId}:{programId:string;cohortId:string}){
  const [input,setInput]=useState('')
  const [search,setSearch]=useState('')
  const [pages,setPages]=useState<string[]>([])
  const [selected,setSelected]=useState<Recipient|null>(null)
  const [result,setResult]=useState<{url:string;data?:Directory;error?:string}|null>(null)
  const q=new URLSearchParams({programId})
  if(cohortId)q.set('cohortId',cohortId)
  if(search)q.set('q',search)
  if(pages.length)q.set('after',pages[pages.length-1])
  const url='/api/learning-shared-message-recipients?'+q.toString()
  useEffect(()=>{
    const controller=new AbortController()
    api<Directory>(url,{signal:controller.signal})
      .then(data=>{if(!controller.signal.aborted)setResult({url,data})})
      .catch(e=>{if(!controller.signal.aborted)setResult({url,error:e instanceof Error?e.message:'تعذر تحميل المستلمين'})})
    return ()=>controller.abort()
  },[url])
  const current=result?.url===url?result:null
  const data=current?.data
  return <div className="min-w-0 space-y-3">
    <h4 className="font-bold">مراسلات الطلاب في النطاق المحدد</h4>
    <p className="text-xs text-slate-600">{cohortId?'تظهر طلبات الطلاب المرتبطة بهذه الدفعة مباشرة. سجلات الدفعات القديمة التي لا ترتبط بطلب محدد لا تُدرج هنا.':'تظهر طلبات الطلاب المرتبطة بهذا البرنامج.'} {data?.scope==='ADMIN'?'قناة الإدارة فقط.':data?.scope==='SUPERVISION'?'قناة الإشراف فقط، للطلاب المسندين لك شخصيًا.':''}</p>
    <form className="flex min-w-0 flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();setSelected(null);setPages([]);setSearch(input.trim())}}>
      <label className="min-w-0 text-sm">اسم الطالب<Input maxLength={100} value={input} onChange={e=>setInput(e.target.value)}/></label>
      <Button type="submit" variant="outline">بحث عن مستلم</Button>
    </form>
    {!current&&<p role="status">جارٍ تحميل المستلمين…</p>}
    {current?.error&&<p role="alert">{current.error}</p>}
    {data&&<>
      {data.recipients.length===0&&<p className="text-sm">لا يوجد مستلمون مؤهلون في هذا النطاق.</p>}
      <ul className="flex flex-wrap gap-2">{data.recipients.map(r=><li key={r.id} className="min-w-0 max-w-full"><Button type="button" variant={selected?.id===r.id?'default':'outline'} className="h-auto max-w-full whitespace-normal" onClick={()=>setSelected(r)}>{recipientLabel(r)}</Button></li>)}</ul>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={!pages.length} onClick={()=>{setSelected(null);setPages(p=>p.slice(0,-1))}}>المستلمون السابقون</Button>
        <Button type="button" variant="outline" disabled={!data.next} onClick={()=>{const next=data.next;if(next){setSelected(null);setPages(p=>[...p,next])}}}>المزيد من المستلمين</Button>
      </div>
      {selected&&data.recipients.some(r=>r.id===selected.id)&&<LearningMessageThread key={selected.id} recipient={selected} scope={data.scope}/>}
    </>}
  </div>
}

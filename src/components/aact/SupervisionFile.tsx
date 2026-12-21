'use client'
import {useRef,useState} from 'react'

const endpoint='/api/supervisor/messages/file'

export function SupervisionAttachment({message}:{message:{id:string;mode:string}}){
  const [busy,wait]=useState(false)
  const [error,report]=useState(false)
  if(message.mode!=='FILE_S3'&&message.mode!=='FILE_LOCAL')return null
  async function download(){
    wait(true);report(false)
    try{
      const response=await fetch(endpoint+'?id='+encodeURIComponent(message.id),{cache:'no-store',redirect:'error'})
      if(!response.ok||response.headers.get('content-type')!=='application/pdf')throw Error()
      const link=document.createElement('a')
      link.download='supervision.pdf'
      link.href=URL.createObjectURL(await response.blob())
      link.click()
      setTimeout(()=>URL.revokeObjectURL(link.href),30000)
    }catch{report(true)}
    finally{wait(false)}
  }
  return <>
    <button type="button" className="min-h-11 underline" onClick={download} disabled={busy}>
      {busy?'جارٍ التحقق من إتاحة الملف…':'تنزيل ملف الإشراف'}
    </button>
    {error&&<p role="alert">تعذّر تنزيل الملف. تحقق من الاتصال وتعيين المشرف ثم أعد المحاولة.</p>}
  </>
}

export function SupervisionUpload({admission,recipient,refresh}:{admission:string;recipient:string;refresh:()=>void}){
  const input=useRef<HTMLInputElement>(null)
  const request=useRef('')
  const lock=useRef(false)
  const [file,choose]=useState<File>()
  const [busy,wait]=useState(false)
  const [notice,tell]=useState('')
  async function send(){
    if(!file||lock.current)return
    lock.current=true
    wait(true)
    tell('')
    try{
      request.current ||= crypto.randomUUID()
      const response=await fetch(endpoint,{method:'POST',redirect:'error',body:file,headers:{
        'Content-Type':'application/pdf','x-admission':admission,'x-recipient':recipient,'x-request-id':request.current,
      }})
      const result=await response.json()
      if(!response.ok||!result.ok){tell(result.error||'لم يتأكد الإرسال. أعد المحاولة.');return}
      if(input.current)input.current.value=''
      choose(undefined)
      request.current=''
      tell('حُفظ الملف في المحادثة.')
      refresh()
    }catch{tell('لم يتأكد الإرسال. أعد المحاولة بنفس الملف.')}
    finally{lock.current=false;wait(false)}
  }
  return <details className="mt-2 min-w-0 rounded-lg border p-2 text-sm">
    <summary className="min-h-11 cursor-pointer py-3 font-bold">ملف خاص بين الطالب والمشرف البشري</summary>
    <label className="block">PDF حتى ٣ ميغابايت
      <input ref={input} type="file" accept=".pdf,application/pdf" className="block min-h-11 w-full max-w-full py-2"
        disabled={busy} onChange={event=>{
          request.current=''
          const selected=event.target.files?.[0]
          const bad=selected&&(!selected.size||selected.size>3*1024*1024||!selected.name.toLowerCase().endsWith('.pdf'))
          choose(bad?undefined:selected)
          tell(bad?'اختر ملف PDF غير فارغ حتى ٣ ميغابايت.':'')
        }}/>
    </label>
    {file&&<button type="button" disabled={busy} className="min-h-11 rounded-lg bg-teal-800 px-3 text-white" onClick={send}>
      {busy?'جارٍ الإرسال…':'إرسال الملف للمحادثة الخاصة'}</button>}
    <p role="status">{notice}</p>
  </details>
}

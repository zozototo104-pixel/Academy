"use client"
import {useCallback,useEffect,useRef,useState} from "react"
import type {PDFDocumentProxy, RenderTask} from "pdfjs-dist"
import {StudySave,type SavedWork} from "../aact/StudySave"
import {readingMark,readerPage} from "@/lib/reading-mark"
import {readPdfBytes} from "@/lib/campus-lecture-pdf"

const button="min-h-11 min-w-11 rounded-lg bg-teal-800 px-3 text-sm text-white disabled:opacity-50"
type Book={pdf:PDFDocumentProxy;position:SavedWork;initial:{page:number;star:boolean;note:string}}

export default function ProgramPdf({id,title,onTurn,children}:{id:string;title:string;onTurn?:(delta:number)=>void;children?:React.ReactNode}){
  const href="/api/books/"+encodeURIComponent(id)+"/download"
  const [book,setBook]=useState<Book>()
  const [attempt,retry]=useState(0)
  const [error,report]=useState("")
  const [page,turn]=useState(1)
  const [rendered,record]=useState(1)
  const [zoom,resize]=useState(1)
  const [visible,show]=useState(false)
  const ready=useCallback((n:number)=>{record(n);show(true)},[])
  useEffect(()=>{
    const controller=new AbortController()
    const {signal}=controller
    let dispose:(()=>void)|undefined
    async function load(){
      const options={signal,cache:"no-store",redirect:"error"} as const
      const response=await fetch(href+"?reader=position",options)
      if(!response.ok)throw Error()
      const position:SavedWork=await response.json()
      const initial=position.value?readingMark(position.value):{page:1,note:"",star:false}
      if(!initial||!position.scope)throw Error()
      const bytes=await readPdfBytes(await fetch(href+"?reader="+encodeURIComponent(position.scope),options))
      const task=await openPdf(bytes)
      if(signal.aborted){void task.destroy().catch(()=>{});return}
      dispose=()=>{void task.destroy().catch(()=>{})}
      const pdf=await task.promise
      if(signal.aborted)return
      initial.page=readerPage(initial.page,pdf.numPages)
      record(initial.page)
      turn(initial.page)
      setBook({pdf,position,initial})
    }
    void load().catch(e=>{if(!signal.aborted)report(e instanceof RangeError?"حجم الملف أكبر من سعة القارئ. راجع مسؤول البرنامج لنسخة أصغر.":"تعذّر عرض الكتاب. تحقق من الاتصال وإتاحة الملف لبرنامجك ثم أعد المحاولة.")})
    return ()=>{controller.abort();dispose?.()}
  },[href,attempt])

  function move(delta:number){
    show(false);turn(page+delta);onTurn?.(delta)
  }
  return <section aria-label={"قارئ "+title} className="min-w-0 space-y-2 rounded-xl bg-white p-2 text-slate-900">
    <h4 className="font-bold">{title}</h4>
    {error?<div role="alert">{error} <button type="button" className={button} onClick={()=>{setBook(undefined);report("");show(false);retry(n=>n+1)}}>إعادة المحاولة</button></div>:
      !visible&&<p role="status">جارٍ فتح الصفحة…</p>}
    {book&&!error&&<>
      <nav aria-label="صفحات الكتاب الأصلي" className="flex flex-wrap items-center gap-2">
        <button type="button" className={button} disabled={!visible||page===1} onClick={()=>move(-1)}>السابق</button>
        <span>{page} من {book.pdf.numPages}</span>
        <button type="button" className={button} disabled={!visible||page===book.pdf.numPages} onClick={()=>move(1)}>التالي</button>
        <button type="button" aria-label="تكبير الصفحة" className={button} disabled={zoom>=2||!visible} onClick={()=>resize(zoom+.5)}>+</button>
        <button type="button" aria-label="تصغير الصفحة" className={button} disabled={zoom<=1||!visible} onClick={()=>resize(zoom-.5)}>−</button>
      </nav>
      <PdfPage pdf={book.pdf} title={title} page={page} zoom={zoom} ready={ready} report={report}/>
      <StudySave key={book.position.scope} target={{url:href}} initial={{...book.position,value:book.position.value||JSON.stringify(book.initial)}}
        value={JSON.stringify({...book.initial,page:rendered})} label="موضع الكتاب"/>
      {visible&&children}
    </>}
  </section>
}

export async function openPdf(bytes:Uint8Array){
  const engine=await import("pdfjs-dist/legacy/build/pdf.min.mjs")
  engine.GlobalWorkerOptions.workerSrc=new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs",import.meta.url).toString()
  return engine.getDocument({data:bytes,isEvalSupported:false,enableXfa:false})
}

export function PdfPage({pdf,title,page,zoom=1,ready,report}:{
  pdf:PDFDocumentProxy;title:string;page:number;zoom?:number;ready:(page:number)=>void;report:(error:string)=>void
}){
  const canvas=useRef<HTMLCanvasElement>(null)
  useEffect(()=>{
    const el=canvas.current
    if(!el)return
    let cancelled=false,job:RenderTask|undefined
    async function draw(pdf:PDFDocumentProxy,target:HTMLCanvasElement){
      const sheet=await pdf.getPage(page)
      if(cancelled)return
      const {width,height}=sheet.getViewport({scale:1})
      const scale=Math.min(1650*zoom/width,3000/height,3000/width)
      const viewport=sheet.getViewport({scale})
      target.width=Math.ceil(viewport.width)
      target.height=Math.ceil(viewport.height)
      job=sheet.render({canvas:target,viewport})
      await job.promise
      if(!cancelled){ready(page)}
    }
    void draw(pdf,el).catch(()=>{if(!cancelled)report("تعذّر عرض الصفحة. أعد المحاولة لاستعادة آخر موضع محفوظ.")})
    return ()=>{cancelled=true;job?.cancel()}
  },[pdf,page,zoom,ready,report])
  return <div key={page} className="max-h-[51dvh] overflow-auto overscroll-contain">
        <canvas dir="ltr" aria-label={title+" · صفحة "+page} ref={canvas} className="block max-w-none" style={{width:zoom*100+"%"}}/>
      </div>
}

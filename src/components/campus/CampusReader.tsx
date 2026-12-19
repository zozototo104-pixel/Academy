"use client";
import {useEffect,useRef,useState} from "react";
import {StudySave,type SavedWork} from "../aact/StudySave";
import {excerpts} from "../../lib/campus-reader";
import {Slides} from "./CampusHall";
const button="rounded-lg bg-teal-800 px-3 py-2 text-white disabled:opacity-50";
const empty={page:1,note:"",star:false};
const open=(kind:string,id:string,extra:Record<string,string>,signal?:AbortSignal)=>fetch("/api/campus/library",{
  method:"POST",redirect:"error",cache:"no-store",signal,body:new URLSearchParams({kind,id,action:"read",reader:"1",...extra})
});
export function Reader({id,title,kind,close}:{id:string;title:string;kind:string;close:()=>void}){
  const modal=useRef<HTMLDialogElement>(null);
  const [doc,show]=useState<{pdf?:string;pages:string[];key:string}|null>();
  const [bookmark,restore]=useState<SavedWork>();
  const [mark,edit]=useState(empty);
  const [msg,tell]=useState("");
  const [hits,list]=useState<ReturnType<typeof excerpts>>();
  const [busy,wait]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    const element=modal.current;
    element?.showModal();
    const exit=()=>{if(document.hidden)element?.dispatchEvent(new Event("cancel"));};
    document.addEventListener("visibilitychange",exit);
    let url="";
    async function load(){
      try{
        const res=await open(kind,id,{},controller.signal);
        const type=res.headers.get("content-type")||"";
        if(!res.ok||!(type.startsWith("text/plain")||type.startsWith("application/pdf")))throw Error();
        const key=res.headers.get("x-reader-key");
        const blob=await res.blob();
        const pages=type.startsWith("text")?(await blob.text()).match(/[\s\S]{1,1500}/gu)||[]:[];
        if(controller.signal.aborted)return;
        if(!pages.length)url=URL.createObjectURL(blob);
        const local=key?"campus.reader."+key:"";
        if(local)try{
          const response=await open(kind,id,{bookmark:"get"},controller.signal)
          if(!response.ok)throw Error()
          const record:SavedWork=await response.json()
          if(controller.signal.aborted)return
          const saved=JSON.parse(record.value || localStorage.getItem(local) || "null")
          if(saved&&Number.isInteger(saved.page)&&typeof saved.note==="string")
            edit({page:Math.max(1,Math.min(saved.page,pages.length||10000)),note:saved.note,star:!!saved.star})
          restore(record)
        }catch{tell("تعذّر استعادة موضع القراءة من الحساب. أعد فتح المادة للمزامنة.")}
        if(!controller.signal.aborted)show({pdf:url,pages,key:local});
      }catch{if(!controller.signal.aborted)show(null);}
    }
    void load();
    return ()=>{controller.abort();element?.close();document.removeEventListener("visibilitychange",exit);if(url)URL.revokeObjectURL(url);};
  },[id,kind]);
  function update(next:typeof empty){
    edit(next);
    if(doc?.key)try{localStorage.setItem(doc.key,JSON.stringify(next));}catch{tell("لم تُحفظ التغييرات على الجهاز.");}
  }
  const go=(page:number)=>update({...mark,page:Math.max(1,Math.min(page,doc?.pages.length||10000))});
  async function ask(query:string){
    if(!doc||!query.trim())return;
    wait(true);tell("");list(undefined);
    try{
      if(doc.pdf){
        const r=await open(kind,id,{query,page:String(mark.page)});
        if(!r.ok)throw Error();
        list((await r.json()).hits);
      }else list(excerpts(doc.pages.map((text,i)=>({text,page:i+1})),query));
    }catch{tell("تعذّر استخراج النص. استخدم البحث داخل الملف أو افتحه مستقلًا.");}
    finally{wait(false);}
  }
  return <dialog ref={modal} onCancel={close} dir="rtl" className="m-auto max-h-[95dvh] w-[min(96vw,950px)] space-y-3 overflow-auto rounded-2xl bg-[#fffaf0] p-4 text-slate-900 backdrop:bg-black/80">
    <header className="flex justify-between gap-4"><h3 className="font-bold">{title}</h3><button className={button} onClick={close}>رجوع</button></header>
    {!doc?<p>{doc===null?"تعذّرت المعاينة. حدّث الصلاحية أو جرّب الفتح المستقل للملفات الخارجية.":"جارٍ فتح المادة…"}</p>:<>
    <div className="flex flex-wrap items-center gap-2">
      <button className={button} disabled={mark.page===1} onClick={()=>go(mark.page-1)}>السابق</button>
      <form key={mark.page} onSubmit={e=>{e.preventDefault();go(Number(new FormData(e.currentTarget).get("p")));}}><input aria-label="صفحة" type="number" required min="1" max={doc.pages.length||10000} defaultValue={mark.page} name="p" className="w-20 rounded border p-2"/><button> انتقال {doc.pages.length?"/ "+doc.pages.length:""}</button></form>
      <button className={button} disabled={mark.page===doc.pages.length} onClick={()=>go(mark.page+1)}>التالي</button>
      <button aria-pressed={mark.star} onClick={()=>update({...mark,star:!mark.star})}>{mark.star?"★":"☆"} المفضلة</button>
    </div>
    {bookmark && <StudySave key={bookmark.scope} initial={bookmark} target={{kind,id}}
      value={!bookmark.revision && mark===empty?"":JSON.stringify(mark)} label="موضع القراءة والملاحظات"/>}
    {doc.pdf?<iframe title={title} className="h-[52dvh] w-full" key={mark.page} src={doc.pdf+"#page="+mark.page}/>:<article className="whitespace-pre-wrap break-words bg-white p-5 text-lg leading-10">{doc.pages[mark.page-1]}</article>}
    <p className="text-xs">{doc.key?"تُحفظ الصفحة المحددة من أزرار القارئ والمفضلة والملاحظة على هذا الجهاز لحسابك. تجنّب الأجهزة المشتركة.":"للحفظ على الجهاز افتح المادة من حسابك."}</p>
    <textarea className="w-full rounded-xl border bg-white p-2" maxLength={2500} placeholder="ملاحظاتي على المادة" value={mark.note} onChange={e=>update({...mark,note:e.target.value})}/>
    <form className="flex gap-2" onSubmit={e=>{e.preventDefault();void ask(String(new FormData(e.currentTarget).get("query")));}}><input name="query" maxLength={160} required className="min-w-0 flex-1 rounded border p-2" placeholder="اسأل أمين المكتبة عن موضوع من النص"/><button disabled={busy} className={button}>{busy?"أبحث…":"البحث عن إجابة"}</button></form>
    <p className="text-xs">{doc.pdf?"بحث في عشر صفحات بدءًا من الصفحة المحددة لملفات PDF النصية حتى 12 ميغابايت.":"أرقام الصفحات حسب تقسيم القارئ."}</p>
    {hits&&!hits.length&&<p>ما وجدت نصًا مطابقًا. جرّب مصطلحًا آخر أو صفحة أخرى.</p>}
    {hits?.map((h,i)=><button className="block rounded-lg bg-teal-50 p-3 text-right" key={i} onClick={()=>go(h.page)}>ص {h.page} · {h.text}</button>)}
    {!doc.pdf&&<details><summary>شرائح وتدريب على الصفحة</summary><Slides key={mark.page} text={doc.pages[mark.page-1]}/></details>}
    </>}<p role="status">{msg}</p>
  </dialog>;
}

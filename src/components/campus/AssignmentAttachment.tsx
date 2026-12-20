"use client";
import {useRef,useState} from "react";

// Keep only an intent flag, never the filename, file data or a persistent handle.
export function useAssignmentAttachment(draftKey:string){
  const key=draftKey+":attachment";
  const picker=useRef<HTMLInputElement>(null);
  const [file,setFile]=useState<File>();
  const [expected,expectFile]=useState(()=>{
    try{return sessionStorage.getItem(key)==="1"}catch{return false}
  });
  function choose(next:File|undefined){
    setFile(next);
    expectFile(!!next);
    if(!next && picker.current)picker.current.value="";
    try{
      if(next)sessionStorage.setItem(key,"1");
      else sessionStorage.removeItem(key);
    }catch{/* Storage can be unavailable. The on-screen warning still applies. */}
  }
  const missing=expected&&!file;
  function field(disabled:boolean){
    return <section className="min-w-0 space-y-2 text-sm leading-6">
      <input ref={picker} type="file" aria-label="ملف الواجب" className="block min-h-11 w-full min-w-0 max-w-full" disabled={disabled}
        onChange={e=>{const next=e.target.files?.[0];if(next)choose(next);else setFile(undefined)}}/>
      <p role="status">{missing?"استعدنا الدفتر دون الملف. أعد اختيار المرفق قبل التسليم أو ألغِ إرفاقه.":
        file?"الملف مختار في هذا الدفتر فقط. أعد اختياره إذا غادرت أو حدّثت الصفحة.":
        "المسودة تحفظ النص فقط. أرفق الملف عند التسليم."}</p>
      {expected&&<button type="button" className="min-h-11 px-2 font-bold underline" disabled={disabled} onClick={()=>choose(undefined)}>إلغاء إرفاق الملف الجديد</button>}
    </section>
  }
  return {file,missing,field,clear:()=>choose(undefined)};
}

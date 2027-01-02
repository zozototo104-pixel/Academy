"use client";
import { useEffect, useState } from "react";

type Item={certificateId:string;name:string;program:string;email:string;sentAt:string|null;status:"unsent"|"sent"|"received"|"review"};
type Data={counts:{total:number;unsent:number;sent:number;received:number;review:number};sendableRecipients:number;total:number;page:number;pages:number;items:Item[]};
const btn="min-h-11 rounded-lg bg-teal-800 px-3 py-2 font-bold text-white disabled:opacity-50";
const chip="min-h-11 rounded-full border px-3 py-2 font-bold";
const labels={unsent:"لم تُرسل",sent:"أُرسلت",received:"استلم الشهادة",review:"تحقّق من الإرسال"} as const;

export default function CampusGraduationInvites(){
  const [data,setData]=useState<Data>();
  const [q,setQ]=useState("");
  const [status,setStatus]=useState("all");
  const [page,setPage]=useState(0);
  const [busy,setBusy]=useState(false);
  const [note,setNote]=useState("");
  async function load(nextPage=page,nextStatus=status,nextQ=q){
    setBusy(true);
    try{
      const r=await fetch(`/api/campus/graduation-invites?page=${nextPage}&status=${nextStatus}&q=${encodeURIComponent(nextQ)}`,{cache:"no-store"});
      const value=await r.json();
      if(!r.ok)throw Error(value.error||"تعذّر التحميل");
      setData(value);setPage(nextPage);setStatus(nextStatus);setQ(nextQ);
    }catch(e){setNote(e instanceof Error?e.message:"تعذّر التحميل");}
    finally{setBusy(false);}
  }
  useEffect(()=>{void load(0,"all","");},[]); // eslint-disable-line react-hooks/exhaustive-deps, react-hooks/set-state-in-effect
  async function send(body:object,confirmText:string){
    if(!window.confirm(confirmText))return;
    setBusy(true);setNote("");
    try{
      const r=await fetch("/api/campus/graduation-invites",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
      const value=await r.json();
      if(!r.ok)throw Error(value.error||"تعذّر الإرسال");
      setNote(`أُرسلت ${value.sent} دعوة${value.failed?` · تعذّرت ${value.failed}`:""}${value.unconfirmed?` · ${value.unconfirmed} تحتاج مراجعة قبل أي إعادة`:""}.`);
      await load(page,status,q);
    }catch(e){setNote(e instanceof Error?e.message:"تعذّر الإرسال");}
    finally{setBusy(false);}
  }
  return <div className="space-y-3">
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
      {([["كل الخريجين",data?.counts.total],["لم تُرسل",data?.counts.unsent],["أُرسلت",data?.counts.sent],["استلموا",data?.counts.received],["تحتاج مراجعة",data?.counts.review]] as const).map(([label,value])=>
        <div key={label} className="rounded-2xl border bg-white p-3 text-center shadow-sm">
          <b className="block text-2xl font-black text-teal-900">{value??"…"}</b><span className="text-xs font-bold text-slate-600">{label}</span>
        </div>)}
    </div>

    <div className="flex flex-wrap items-center gap-2 rounded-2xl border bg-white p-3 shadow-sm">
      <button type="button" disabled={busy||!data?.sendableRecipients} className={btn}
        onClick={()=>void send({all:true},`إرسال دعوة حفل التخرج بالبريد إلى ${Math.min(data?.sendableRecipients||0,100)} مستلم لم يسبق الإرسال إليه؟`)}>
        إرسال لمن لم تُرسل لهم · {data?.sendableRecipients??"…"}
      </button>
      <span className="text-slate-600">حتى 100 دعوة في الضغطة، لا يُعاد الإرسال عند تعذّر تأكيد قبول البريد؛ راجع سجل البريد أولًا.</span>
    </div>
    <p role="status" className="font-bold">{note}</p>

    <form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();void load(0,status,String(new FormData(e.currentTarget).get("q")||""));}}>
      <input name="q" defaultValue={q} placeholder="ابحث بالاسم أو البرنامج أو البريد" className="min-h-11 min-w-0 flex-1 rounded-lg border bg-white p-2"/>
      <button className={btn} disabled={busy}>بحث</button>
    </form>
    <div className="flex flex-wrap gap-2" role="group" aria-label="تصفية حالة الدعوة">
      {([["all","الكل"],["unsent","لم تُرسل"],["sent","أُرسلت"],["received","استلموا"],["review","تحتاج مراجعة"]] as const).map(([value,label])=>
        <button key={value} type="button" aria-pressed={status===value} disabled={busy}
          onClick={()=>void load(0,value,q)}
          className={chip+(status===value?" border-teal-800 bg-teal-800 text-white":" bg-white")}>{label}</button>)}
    </div>

    {!data?<p className="rounded-2xl border bg-white p-4">جارٍ تحميل الخريجين…</p>:
    !data.items.length?<p className="rounded-2xl border bg-white p-4">لا نتائج مطابقة.</p>:
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {data.items.map(item=><article key={item.certificateId} className="min-w-0 space-y-2 rounded-2xl border bg-white p-3 shadow-sm sm:p-4">
        <div className="flex items-start justify-between gap-2">
          <b className="break-words">{item.name}</b>
          <span className={"shrink-0 rounded-full px-2 py-1 text-xs font-black "+(item.status==="unsent"?"bg-amber-100 text-amber-900":item.status==="sent"?"bg-teal-50 text-teal-900":"bg-slate-100 text-slate-700")}>{labels[item.status]}</span>
        </div>
        <p className="break-words text-slate-700">{item.program}</p>
        <p className="break-all text-slate-600"><bdi>{item.email}</bdi></p>
        {item.sentAt&&<p className="text-xs text-slate-500">أُرسلت {new Date(item.sentAt).toLocaleString("ar",{timeZone:"Asia/Gaza"})}</p>}
        {item.status==="unsent"&&<button type="button" disabled={busy} className={btn+" w-full"}
          onClick={()=>void send({certificateId:item.certificateId},`إرسال دعوة حفل التخرج إلى ${item.name} على بريده؟`)}>إرسال الدعوة</button>}
      </article>)}
    </div>}

    {data&&data.pages>1&&<div className="flex flex-wrap items-center gap-2">
      <button type="button" className={btn} disabled={busy||page<=0} onClick={()=>void load(page-1)}>السابق</button>
      <span className="font-bold">صفحة {page+1} من {data.pages} · {data.total} نتيجة</span>
      <button type="button" className={btn} disabled={busy||page+1>=data.pages} onClick={()=>void load(page+1)}>التالي</button>
    </div>}
  </div>;
}

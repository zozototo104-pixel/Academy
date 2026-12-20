"use client";
import {DraftSave,type SavedWork} from "@/components/aact/StudySave"

import {useEffect,useRef,useState} from "react";
import {useAppStore,type AppUser} from "@/lib/store";
import {AssignmentReopenAppeal} from "../aact/ReopenAppeal";
import {AcademicAnswer} from "./CampusAcademic";
import StudyPulse from "./StudyPulse";

type Submission={id:string;answerText?:string;fileName?:string;submittedAt:string;status:string;score?:number;feedback?:string};
type Assignment={draft?:SavedWork;id:string;programId:string;title:string;semester:number;unitId?:string;description:string;rubric?:string;
  dueAt?:string;opensAt?:string;points:number;weight:number;submission?:Submission};
const button="min-h-11 rounded-xl bg-teal-800 px-4 py-2 font-bold text-white disabled:opacity-50";
const date=(s:string)=>new Date(s).toLocaleString("ar-PS",{timeZone:"Asia/Gaza"});
async function list(programId:string,signal?:AbortSignal):Promise<Assignment[]>{
  const res=await fetch("/api/assignments?programId="+encodeURIComponent(programId),{cache:"no-store",signal});
  const body=await res.json();
  if(!res.ok||!Array.isArray(body.assignments))throw Error(body.error||"تعذّر قراءة سجل الواجبات.");
  return body.assignments.filter((a:Assignment)=>a.programId===programId);
}

function Notebook({item,owner,back}:{item:Assignment;owner:string;back:()=>void}){
  const [row,replace]=useState(item);
  const submission=row.submission;
  const draftKey=["campus.assignment",owner,row.programId,row.id,submission?.submittedAt||"first"].join(":");
  const [text,edit]=useState(()=>{
    if(item.draft?.revision)return item.draft.value;
    try {return sessionStorage.getItem(draftKey)||""} catch {return ""}
  });
  const [file,attach]=useState<File>();
  const [saving,busy]=useState(false);
  const [message,tell]=useState("");
  const [confirmed,confirm]=useState(false);
  const [uncertain,check]=useState(false);
  const locked=useRef(false);
  const picker=useRef<HTMLInputElement>(null);
  function draft(value:string){
    edit(value);
    try {
      sessionStorage.setItem(draftKey,value);
      tell("المرفق يحتاج إعادة اختيار عند المغادرة. الحفظ التلقائي للنص فقط.");
    }catch{tell("لم تُحفظ المسودة محليًا. أبقِ الدفتر مفتوحًا.")}
  }
  function accepted(updated:Assignment){
    try {sessionStorage.removeItem(draftKey)} catch {/* storage may be disabled */}
    replace(updated);edit("");attach(undefined);check(false);confirm(true);
    if(picker.current)picker.current.value="";
    tell("ظهر التسليم في سجل الواجب.");
  }
  async function send(){
    if(locked.current)return;
    if(!uncertain&&!window.confirm("تأكيد تسليم «"+row.title+"»"+(submission?" واستبدال التسليم السابق":"")+"؟"))return;
    locked.current=true;busy(true);tell("");
    const controller=new AbortController();
    const timer=window.setTimeout(()=>controller.abort(),30000);
    let posted=false;
    try {
      const me=await fetch("/api/auth/me",{cache:"no-store",signal:controller.signal});
      if(!me.ok||(await me.json()).user?.id!==owner)throw Error("تغيّرت الجلسة. ارجع إلى الاستقبال قبل التسليم.");
      const current=(await list(row.programId,controller.signal)).find(a=>a.id===row.id);
      if(!current)throw Error("لم يعد الواجب ظاهرًا في هذا البرنامج. حدّث القائمة.");
      if(current.submission?.submittedAt!==submission?.submittedAt||current.submission?.status!==submission?.status){
        replace(current);edit("");attach(undefined);check(false);confirm(true);
        tell("تغيّر سجل التسليم. راجع النسخة المعروضة قبل إجراء تعديل جديد.");
        return;
      }
      if(uncertain){check(false);tell("لم يظهر تسليم جديد. راجع الإجابة قبل إعادة المحاولة.");return}
      const body=new FormData();
      body.append("assignmentId",row.id);body.append("answerText",text.trim());
      if(row.draft)body.append("draftScope",row.draft.scope);
      if(file)body.append("file",file);
      posted=true;
      const res=await fetch("/api/assignments",{method:"POST",body,signal:controller.signal});
      const payload=await res.json();
      if(!res.ok||!payload.submission?.id)throw Error(payload.error||"تعذّر تأكيد الحفظ.");
      accepted({...row,draft:undefined,submission:payload.submission});
      const fresh=await list(row.programId,controller.signal).catch(()=>[])
      const saved=fresh.find(a=>a.id===row.id && a.submission?.id===payload.submission.id)
      if(saved)replace(saved);
    }catch(e){
      check(posted);
      tell((posted?"لم يتأكد الحفظ. تحقّق من السجل قبل إعادة التسليم. ":"لم يتم الإرسال. ")+(e instanceof Error?e.message:"تحقّق من الاتصال."));
    }finally{window.clearTimeout(timer);locked.current=false;busy(false)}
  }
  return <article className="space-y-4 rounded-xl border-r-8 border-amber-700 bg-[#fffbef] p-4 text-slate-900 shadow-xl [overflow-wrap:anywhere]">
    <button className={button} disabled={saving} onClick={back}>قائمة الواجبات</button>
    <h2 className="text-xl font-black">{row.title}</h2>
    <p>الفصل {row.semester} · {row.points} نقاط {row.weight>0 && "· الوزن "+row.weight+"٪"}</p>
    {row.opensAt&&<p>الفتح بتوقيت غزة · {date(row.opensAt)}</p>}
    {row.dueAt&&<p>الموعد بتوقيت غزة · {date(row.dueAt)}</p>}
    <p className="whitespace-pre-wrap">{row.description}</p>
    {row.rubric&&<p>معايير التصحيح · {row.rubric}</p>}
    {submission&&<section className="rounded-xl bg-white p-3">
      <b>آخر تسليم · {date(submission.submittedAt)} بتوقيت غزة</b>
      <p>{submission.status==="GRADED"?"تم التقييم":submission.status==="NEEDS_REVISION"?"مطلوب تعديل":"تم التسليم"}</p>
      <p className="whitespace-pre-wrap">{submission.answerText}</p>
      <p>{submission.fileName}</p>
      {submission.score!=null&&<p>الدرجة · {submission.score}</p>}
      <p>{submission.feedback}</p>
    </section>}
    {submission?.status!=="GRADED" && <>
      <StudyPulse kind="assignment" id={row.id}/>
      {confirmed?<button className={button} onClick={()=>confirm(false)}>مراجعة إمكانية التعديل</button>:<>
        <textarea className="w-full rounded-xl border bg-white p-3 text-base leading-8" rows={8} aria-label="إجابة الواجب" placeholder="اكتب إجابتك هنا" maxLength={12000} value={text} disabled={saving} onChange={e=>draft(e.target.value)}/>
        <DraftSave row={row} text={text}/>
        <input ref={picker} type="file" aria-label="ملف الواجب" className="block min-h-11 w-full" disabled={saving} onChange={e=>attach(e.target.files?.[0])}/>
        <button className={button} disabled={saving||(!uncertain&&!text.trim()&&!file)} onClick={send}>{saving?"جارٍ التحقق…":uncertain?"تحقّق من السجل":submission?"إعادة تسليم الواجب":"تسليم الواجب"}</button>
      </>}
      {row.dueAt && new Date(row.dueAt).getTime()<Date.now()&&<AssignmentReopenAppeal programId={row.programId} semester={row.semester} unitId={row.unitId}/>}
    </>}
    <p role="status">{message}</p>
  </article>;
}

function Assignments({owner,programId,item}:{item?:string;owner:string;programId:string}){
  const [rows,set]=useState<Assignment[]>();
  const [selected,pick]=useState<Assignment>();
  const [revision,refresh]=useState(0);
  const [error,report]=useState("");
  useEffect(()=>{
    const controller=new AbortController();
    void list(programId,controller.signal).then(items=>{if(controller.signal.aborted)return
      set(items)
      if(item && !revision){
        const target=items.find(row=>row.id===item)
        if(target)pick(target)
        else report("تغيّرت إتاحة الواجب. حدّث السجل لرؤية الواجبات المتاحة.")
      }})
      .catch(e=>{if(!controller.signal.aborted)report(e.message)});
    return ()=>controller.abort();
  },[programId,revision,item]);
  function reload(){pick(undefined);report("");set(undefined);refresh(n=>n+1)}
  if(selected)return <Notebook item={selected} owner={owner} back={reload}/>;
  return <section className="space-y-3">
    {error?<p role="alert">{error}</p>:!rows?<p>جارٍ تحميل الواجبات…</p>:!rows.length?<p>لا تظهر واجبات منشورة لهذا البرنامج.</p>:
      rows.map(a=><button className="block min-h-14 w-full rounded-xl bg-amber-50 p-4 text-right font-bold text-slate-900" key={a.id} onClick={()=>pick(a)}>
        {a.title} · الفصل {a.semester} {a.dueAt&&" · "+date(a.dueAt)+" بتوقيت غزة"}
      </button>)}
    <button className={button} onClick={reload}>تحديث السجل</button>
  </section>;
}

export function StudyWorkspace({actor,programId,title,activity,item}:{item?:string;actor:AppUser;programId:string;title:string;activity:"exams"|"assignments"}){
  useEffect(()=>{useAppStore.setState({user:actor,authChecked:true})},[actor]);
  return <main dir="rtl" className="min-h-dvh space-y-4 bg-[#142940] p-4 text-white">
    <h1 className="text-xl font-black text-amber-100">{activity==="exams"?"ركن الامتحان":"دفتر الواجبات"} · {title}</h1>
    {activity==="assignments"?<Assignments item={item} owner={actor.id} programId={programId}/>:<AcademicAnswer programId={programId} exams question="ما امتحاناتي ومحاولاتي؟"/>}
  </main>;
}

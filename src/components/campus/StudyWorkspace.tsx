"use client";
import {useAssignmentAttachment} from "./AssignmentAttachment";
import {assignmentRecovery} from "./assignment-recovery";
import {DraftSave,type SavedWork} from "@/components/aact/StudySave"

import {useEffect,useRef,useState} from "react";
import {useAppStore,type AppUser} from "@/lib/store";
import {AssignmentReopenAppeal} from "../aact/ReopenAppeal";
import {AcademicAnswer} from "./CampusAcademic";
import StudyPulse from "./StudyPulse";
import {assignmentStatusMeta,NotebookDeskHeader} from "./StudyNotebookDecor";

type Submission={id:string;answerText?:string;fileName?:string;submittedAt:string;status:string;score?:number;feedback?:string};
type Assignment={draft?:SavedWork;id:string;programId:string;title:string;semester:number;unitId?:string;description:string;rubric?:string;
  status?:string;dueAt?:string;opensAt?:string;points:number;weight:number;submission?:Submission};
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
  const localKey=draftKey+":v2";
  const [initial]=useState(()=>{
    try{return assignmentRecovery(sessionStorage.getItem(localKey),item.draft,sessionStorage.getItem(draftKey))}
    catch{return {text:item.draft?.value??"",alternative:undefined,restored:false}}
  });
  const [text,edit]=useState<string>(initial.text);
  const [alternative,compare]=useState<string|undefined>(initial.alternative);
  const base=useRef(item.draft?.revision??0);
  function clearLocal(){
    try {sessionStorage.removeItem(localKey);sessionStorage.removeItem(draftKey)} catch {/* unavailable storage */}
  }
  function acknowledged(saved:SavedWork){
    base.current=saved.revision;
    try{
      const raw=sessionStorage.getItem(localKey);
      if(!raw)return;
      const local=JSON.parse(raw);
      if(local.scope!==saved.scope||local.base!==saved.revision-1)return;
      if(local.text===saved.value)clearLocal();
      else sessionStorage.setItem(localKey,JSON.stringify({...local,base:saved.revision}));
    }catch{/* The platform has already confirmed this revision. */}
  }
  const attachment=useAssignmentAttachment(draftKey);
  const {file}=attachment;
  const [saving,busy]=useState(false);
  const [message,tell]=useState(initial.restored?"استعدنا نص هذا الجهاز. تحقّق من حفظه بالحساب وأعد اختيار المرفق إن وُجد.":"");
  const [confirmed,confirm]=useState(false);
  const [uncertain,check]=useState(false);
  const locked=useRef(false);
  function draft(value:string){
    edit(value);
    try {
      sessionStorage.setItem(localKey,JSON.stringify({text:value,scope:row.draft?.scope??null,base:base.current}));
      sessionStorage.removeItem(draftKey);
      tell("");
    }catch{tell("لم تُحفظ المسودة محليًا. أبقِ الدفتر مفتوحًا.")}
  }
  function accepted(updated:Assignment){
    clearLocal();
    replace(updated);edit("");attachment.clear();check(false);confirm(true);
    tell("ظهر التسليم في سجل الواجب.");
  }
  async function send(){
    if(locked.current||alternative!==undefined||(!uncertain&&attachment.missing))return;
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
        // A lost POST response and a concurrent submission both require reviewing
        // the official record. Keep differing text available without resending.
        if(text.trim()!==(current.submission?.answerText??""))compare(text);
        else clearLocal();
        base.current=current.draft?.revision??0;
        replace(current);edit(current.draft?.value??"");attachment.clear();check(false);confirm(true);
        tell("تغيّر سجل التسليم. راجع النص واسم المرفق في آخر تسليم. لم نُعِد الإرسال.");
        return;
      }
      if(uncertain){check(false);tell("لم يظهر تسليم جديد. راجع الإجابة قبل إعادة المحاولة.");return}
      if(!row.draft || current.draft?.scope!==row.draft.scope)throw Error("تغيّرت إتاحة الواجب. حدّث السجل قبل التسليم.");
      const body=new FormData();
      body.append("assignmentId",row.id);body.append("answerText",text.trim());
      body.append("draftScope",row.draft.scope);
      if(file)body.append("file",file);
      posted=true;
      const res=await fetch("/api/assignments",{method:"POST",body,signal:controller.signal});
      const payload=await res.json().catch(()=>({})) as {submission?:Submission;error?:string};
      if(res.status>=400&&res.status<500&&res.status!==409)posted=false;
      if(!res.ok||!payload.submission?.id)throw Error(payload.error||"تعذّر تأكيد الحفظ.");
      accepted({...row,draft:undefined,submission:payload.submission});
      const fresh=await list(row.programId,controller.signal).catch(()=>[])
      const saved=fresh.find(a=>a.id===row.id && a.submission?.id===payload.submission!.id)
      if(saved){base.current=saved.draft?.revision??0;edit(saved.draft?.value??"");replace(saved)}
    }catch(e){
      check(posted||uncertain);
      const detail=e instanceof Error && !(e instanceof TypeError || e instanceof DOMException)?e.message:"تحقّق من الاتصال.";
      if(uncertain)tell("تعذّر التحقق من السجل. أعد التحقق عند عودة الاتصال. "+detail);
      else tell((posted?"لم يتأكد الحفظ. تحقّق من السجل قبل إعادة التسليم. ":"لم يتم الإرسال. ")+detail);
    }finally{window.clearTimeout(timer);locked.current=false;busy(false)}
  }
  const statusMeta=assignmentStatusMeta(row);
  return <article className="space-y-4 rounded-2xl border border-amber-800/30 border-r-8 border-r-amber-700 bg-gradient-to-b from-[#fffdf4] to-[#fff7e2] p-4 text-slate-900 shadow-xl [overflow-wrap:anywhere]">
    <button type="button" className={button} disabled={saving} onClick={back}>قائمة الواجبات</button>
    <NotebookDeskHeader title={row.title} semester={row.semester} points={row.points} weight={row.weight} status={statusMeta} hasDraft={!!row.draft?.value&&!submission}/>
    <div className="space-y-1 rounded-xl border border-amber-900/15 bg-white/80 p-3 text-sm">
      {row.opensAt&&<p>الفتح بتوقيت غزة · {date(row.opensAt)}</p>}
      {row.dueAt&&<p>الموعد بتوقيت غزة · {date(row.dueAt)}</p>}
      <p className="whitespace-pre-wrap pt-1">{row.description}</p>
      {row.rubric&&<p className="border-t border-amber-900/10 pt-2 text-xs font-bold text-slate-700">معايير التصحيح · {row.rubric}</p>}
    </div>
    {submission&&<section aria-label="سجل التسليم الرسمي" className="space-y-1 rounded-xl border border-teal-200 bg-white p-3 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <b>آخر تسليم · {date(submission.submittedAt)} بتوقيت غزة</b>
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-black ${statusMeta.badgeClass}`}>
          {submission.status==="GRADED"?"تم التقييم":submission.status==="NEEDS_REVISION"?"مطلوب تعديل":"تم التسليم"}
        </span>
      </div>
      <p className="whitespace-pre-wrap">{submission.answerText}</p>
      {submission.fileName&&<p className="text-xs font-bold text-teal-900">المرفق الرسمي: {submission.fileName}</p>}
      {submission.score!=null&&<p>الدرجة · {submission.score}</p>}
      <p>{submission.feedback}</p>
    </section>}
    {submission?.status!=="GRADED" && <>
      <StudyPulse kind="assignment" id={row.id}/>
      {alternative!==undefined?<section className="space-y-2 rounded-xl border bg-white p-3">
        <p>تغيّرت النسخة في الحساب. قارن النصين قبل متابعة التحرير. لم تُستبدل أي نسخة تلقائيًا.</p>
        <label>المسودة المحفوظة في الحساب<textarea className="block w-full" readOnly value={text}/></label>
        <label>مسودة هذا الجهاز<textarea className="block w-full" readOnly value={alternative}/></label>
        <button className={button} onClick={()=>{compare(undefined);clearLocal();tell("اخترت نسخة الحساب.")}}>احتفظ بنسخة الحساب</button>
        <button className={button} onClick={()=>{compare(undefined);confirm(false);draft(alternative)}}>استخدم نص الجهاز واحفظه في الحساب</button>
      </section>:confirmed?<button className={button} onClick={()=>confirm(false)}>مراجعة إمكانية التعديل</button>:<>
        <textarea className="w-full rounded-xl border border-amber-900/20 bg-white p-3 text-base leading-8" rows={8} aria-label="إجابة الواجب" placeholder="اكتب إجابتك هنا" maxLength={12000} value={text} disabled={saving||uncertain} onChange={e=>draft(e.target.value)}/>
        <DraftSave row={row} text={text} onSaved={acknowledged}/>
        {attachment.field(saving||uncertain)}
        <button type="button" className={button} disabled={saving||(!uncertain&&(attachment.missing||(!text.trim()&&!file)))} onClick={send}>{saving?(file?"جارٍ رفع الملف والتسليم…":"جارٍ التحقق…"):uncertain?"تحقّق من السجل":submission?"إعادة تسليم الواجب":"تسليم الواجب"}</button>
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
  const submittedCount=rows?.filter(a=>!!a.submission).length??0;
  const pendingCount=(rows?.length??0)-submittedCount;
  return <section className="space-y-3">
    {rows&&rows.length>0&&<div className="flex flex-wrap items-center gap-2 rounded-xl bg-white/10 px-3 py-2 text-xs font-bold text-amber-100">
      <span>إجمالي الواجبات: {rows.length}</span>
      <span>· مسلّم: {submittedCount}</span>
      <span>· معلّق: {pendingCount}</span>
    </div>}
    {error?<p role="alert">{error}</p>:!rows?<p role="status">جارٍ تحميل الواجبات…</p>:!rows.length?<p>لا تظهر واجبات منشورة لهذا البرنامج.</p>:
      rows.map(a=>{
        const meta=assignmentStatusMeta(a);
        return <button type="button" data-assignment-status={meta.code} className={`flex min-h-14 w-full flex-col gap-1.5 rounded-xl bg-amber-50 p-4 text-right font-bold text-slate-900 shadow-sm transition hover:bg-amber-100/90 ${meta.cardBorderClass}`} key={a.id} onClick={()=>pick(a)}>
          <span className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 break-words text-base font-black">{a.title}</span>
            <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-black ${meta.badgeClass}`}>{meta.label}</span>
          </span>
          <span className="text-xs font-semibold text-slate-600">
            الفصل {a.semester} · {a.points} نقاط {a.dueAt&&" · الموعد "+date(a.dueAt)+" بتوقيت غزة"}
          </span>
          {a.submission?.fileName&&<span className="text-xs font-bold text-teal-900">المرفق المسلّم: {a.submission.fileName}</span>}
          {!a.submission&&a.draft?.value?.trim()&&<span className="text-xs font-bold text-amber-900">توجد مسودة نصية غير مسلّمة</span>}
        </button>;
      })}
    <button type="button" className={button} onClick={reload}>تحديث السجل</button>
  </section>;
}

export function StudyWorkspace({actor,programId,title,activity,item}:{item?:string;actor:AppUser;programId:string;title:string;activity:"exams"|"assignments"}){
  useEffect(()=>{useAppStore.setState({user:actor,authChecked:true})},[actor]);
  return <main dir="rtl" className="min-h-dvh space-y-4 bg-[#142940] p-4 text-white">
    <h1 className="text-xl font-black text-amber-100">{activity==="exams"?"ركن الامتحان":"دفتر الواجبات"} · {title}</h1>
    {activity==="assignments"?<Assignments key={JSON.stringify([actor.id,programId,item])} item={item} owner={actor.id} programId={programId}/>:<AcademicAnswer programId={programId} exams question="ما امتحاناتي ومحاولاتي؟"/>}
  </main>;
}

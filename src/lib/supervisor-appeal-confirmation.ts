// One stable read epoch is owned by each mounted review tab. Cleanup
// invalidates every outstanding request, even if a newer reload began after
// the effect set up. A captured cleanup never dereferences a React ref.
export function createSupervisorReviewRevision() {
  let revision=0
  return {
    snapshot:()=>revision,
    advance:()=>++revision,
    invalidate:()=>{revision++},
  }
}

export type SupervisorAppealDraft = { response:string; finalScore:string }
export type SupervisorAppealRow = { type:'UNIT'|'PROGRAM'; id:string; student:{id:string;name:string}; exam:{id:string;title:string;programId?:string;programTitle:string}; score?:number|null;finalScore?:number|null;appealReason?:string|null;appealedAt?:string|null }
export function supervisorAppealKey(row: {type:string;id:string}) { return `${row.type}:${row.id}` }
export function supervisorAppealFingerprint(row: SupervisorAppealRow) {
  return JSON.stringify([row.type,row.id,row.student?.id,row.student?.name,row.exam?.id,row.exam?.programId,row.exam?.programTitle,row.exam?.title,row.score??null,row.finalScore??null,row.appealReason??null,row.appealedAt??null])
}
export function supervisorAppealDecision(row: SupervisorAppealRow, draft: SupervisorAppealDraft, action: 'APPROVE'|'REJECT') {
  const proposed = draft.finalScore.trim() === '' ? undefined : Number(draft.finalScore)
  if (!row.id || !row.student?.id || !row.exam?.programId || !row.student?.name || !row.exam?.title || !['UNIT','PROGRAM'].includes(row.type)) return null
  if (action==='APPROVE' && (proposed===undefined||!Number.isFinite(proposed)||proposed<0||proposed>100)) return null
  const finalScore=action==='APPROVE' ? Math.round(proposed!*10)/10 : undefined
  const response=draft.response.trim().slice(0,2000)
  const description = `الطالب: ${row.student.name}\nالبرنامج: ${row.exam.programTitle}\nالامتحان: ${row.exam.title}\nالنتيجة الرسمية الحالية: ${row.finalScore??row.score??'غير محددة'}%\n${action==='APPROVE'?`الأثر: قبول الالتماس واعتماد الدرجة ${finalScore}% وفق المسار الرسمي.`:'الأثر: رفض الالتماس والإبقاء على النتيجة الحالية.'}\nالرد للطالب: ${response||'دون ملاحظة إضافية'}`
  return {description, payload:{type:row.type,attemptId:row.id,action,response,finalScore}}
}
export async function sendSupervisorAppealOnce(fetcher:(url:string,init:RequestInit)=>Promise<Response>, payload:NonNullable<ReturnType<typeof supervisorAppealDecision>>['payload']) {
  const res=await fetcher('/api/supervisor/appeals',{method:'PATCH',cache:'no-store',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)})
  const body=await res.json().catch(()=>null)
  if(!res.ok)throw Object.assign(new Error(body?.error||`HTTP ${res.status}`),{status:res.status})
  if(body?.ok!==true)throw Error('لم يصل تأكيد رسمي للقرار')
  return body
}

export type SupervisorAdjustmentRow = SupervisorAppealRow & { status:string; appealStatus:string; appealResponse?:string|null; reviewedAt?:string|null; answers:{answerId:string;order:number;points:number|null;maxPoints:number}[] }
export function supervisorAdjustmentFingerprint(row: SupervisorAdjustmentRow) {
  return JSON.stringify([supervisorAppealFingerprint(row),row.status,row.appealStatus,row.appealResponse??null,row.reviewedAt??null,row.answers.map(a=>[a.answerId,a.order,a.points,a.maxPoints])])
}
export function supervisorAdjustmentDecision(row: SupervisorAdjustmentRow, edits: Record<string,string>) {
  if(!row.id||!row.student?.id||!row.student?.name||!row.exam?.programId||!row.exam?.title||!['UNIT','PROGRAM'].includes(row.type)||!['GRADED','NEEDS_REVIEW'].includes(row.status))return null
  const scores:Record<string,number>={}
  const effects:string[]=[]
  for(const [answerId,value] of Object.entries(edits)){
    if(!value.trim())continue
    const answer=row.answers.find(a=>a.answerId===answerId)
    const score=Number(value)
    if(!answer||!Number.isFinite(score)||!Number.isFinite(answer.maxPoints))return null
    // Display the exact clamping already performed by the official grading service.
    const points=Math.max(0,Math.min(Math.max(0,answer.maxPoints),score))
    scores[answerId]=points
    effects.push(`السؤال ${answer.order}: ${answer.points??'غير مصحح'} ← ${points} من ${answer.maxPoints}`)
  }
  if(!effects.length)return null
  return {description:`الطالب: ${row.student.name}\nالبرنامج: ${row.exam.programTitle}\nالامتحان: ${row.exam.title}\nالنتيجة الحالية: ${row.finalScore??row.score??'غير محددة'}%\n${effects.join('\n')}\nالأثر: إعادة احتساب النتيجة وإبلاغ الطالب وفق المسار الرسمي عند اكتمال التصحيح. إذا وُجد التماس معلّق فقد يُغلق بالمراجعة عند اكتمال التصحيح.`,payload:{type:row.type,attemptId:row.id,scores}}
}
export async function sendSupervisorAdjustmentOnce(fetcher:(url:string,init:RequestInit)=>Promise<Response>,payload:NonNullable<ReturnType<typeof supervisorAdjustmentDecision>>['payload']) {
  const res=await fetcher('/api/supervisor/grade-review',{method:'PATCH',cache:'no-store',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)})
  const body=await res.json().catch(()=>null)
  if(!res.ok)throw Object.assign(new Error(body?.error||`HTTP ${res.status}`),{status:res.status})
  if(body?.ok!==true||!Number.isFinite(body.score)||typeof body.passed!=='boolean')throw Error('لم يصل تأكيد رسمي للمراجعة')
  return {score:body.score as number,passed:body.passed as boolean}
}

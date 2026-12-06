'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import type { TeachingMode, ContentPolicy, PlanStatus } from '@/lib/learning-plan-policy'

export type PlanPolicyProposal = {
  id:string; baseRevision:number; proposedByName:string; reason:string;
  previousTeachingMode:TeachingMode; previousContentPolicy:ContentPolicy; teachingMode:TeachingMode; contentPolicy:ContentPolicy;
  status:'PENDING'|'APPROVED'|'RETURNED'|'REJECTED'; decisionReason:string|null; decidedByName:string|null
}
export const teachingModes:Record<TeachingMode,string>={SELF_STUDY:'التعليم الذاتي (الآلية الحالية)',HUMAN_LED:'محاضر بشري',HYBRID:'تعليم مدمج'}
export const contentPolicies:Record<ContentPolicy,string>={PRELOADED:'محتوى مسبق',PROGRESSIVE:'محتوى تدريجي',LECTURER_MATERIALS:'مواد المحاضر',MIXED:'محتوى مدمج'}
const stateNames={PENDING:'بانتظار القرار',APPROVED:'معتمد',RETURNED:'أعيد للتعديل',REJECTED:'مرفوض'}
const choices='block h-10 w-full min-w-0 rounded-md border bg-white px-2 text-sm'
type Props={
  admin:boolean;busy:boolean;revision:number;status:PlanStatus;teachingMode:TeachingMode;contentPolicy:ContentPolicy;
  blockedByUse:boolean; proposals:PlanPolicyProposal[]; save:(action:string, values:Record<string,unknown>)=>Promise<void>
}
export function LearningPlanPolicyProposal({admin,busy,revision,status,teachingMode,contentPolicy,blockedByUse,proposals,save}:Props) {
  const pending=proposals.find(p=>p.status==='PENDING')
  const last=proposals[0]
  const approvalBlocked=pending?.baseRevision!==revision||status==='SUBMITTED'||blockedByUse
  const [mode,setMode]=useState<TeachingMode>(!pending&&last?.status==='RETURNED'?last.teachingMode:teachingMode)
  const [policy,setPolicy]=useState<ContentPolicy>(!pending&&last?.status==='RETURNED'?last.contentPolicy:contentPolicy)
  const [reason,setReason]=useState('')
  const [decision,setDecision]=useState<'APPROVED'|'RETURNED'|'REJECTED'>('RETURNED')
  const [open,setOpen]=useState(false)
  return <section aria-label="اقتراح سياسة التدريس" className="min-w-0 space-y-3 rounded-xl border p-3">
    <h4 className="font-bold">اقتراح نمط التدريس وسياسة المواد</h4>
    <p className="text-xs text-slate-600">يبقى النمط والسياسة المعمول بهما دون تغيير حتى اعتماد الإدارة. لا يُطبّق اقتراح على الحقوق أو الدفعات القائمة بأثر رجعي.</p>
    {proposals.length>0&&<ul className="space-y-2">{proposals.map(p=><li key={p.id} className="min-w-0 space-y-1 rounded bg-slate-50 p-2 text-sm">
      <p className="font-bold">{stateNames[p.status]} · إصدار الأساس {p.baseRevision}</p>
      <p>المعمول به عند الاقتراح: {teachingModes[p.previousTeachingMode]}، {contentPolicies[p.previousContentPolicy]}</p>
      <p>المقترح: {teachingModes[p.teachingMode]}، {contentPolicies[p.contentPolicy]}</p>
      <p className="break-words">سبب الاقتراح ({p.proposedByName}): {p.reason}</p>
      {p.decisionReason&&<p className="break-words">سبب القرار ({p.decidedByName}): {p.decisionReason}</p>}
    </li>)}</ul>}
    {!admin&&!pending&&status!=='SUBMITTED'&&<>{!open?<Button type="button" variant="outline" disabled={busy} onClick={()=>setOpen(true)}>تقديم اقتراح للسياسة</Button>:
      <form className="space-y-2" onSubmit={e=>{e.preventDefault();if(!busy&&reason.trim()&&(mode!==teachingMode||policy!==contentPolicy))void save('proposePolicy',{teachingMode:mode,contentPolicy:policy,reason:reason.trim()})}}>
        <fieldset disabled={busy} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 sm:grid-cols-2">
          <label className="min-w-0 text-sm">نمط التدريس المقترح<select className={choices} value={mode} onChange={e=>setMode(e.target.value as TeachingMode)}>{Object.entries(teachingModes).map(([v,label])=><option key={v} value={v}>{label}</option>)}</select></label>
          <label className="min-w-0 text-sm">سياسة المواد المقترحة<select className={choices} value={policy} onChange={e=>setPolicy(e.target.value as ContentPolicy)}>{Object.entries(contentPolicies).map(([v,label])=><option key={v} value={v}>{label}</option>)}</select></label>
        </fieldset>
        <label className="block text-sm">سبب الاقتراح<Textarea value={reason} onChange={e=>setReason(e.target.value)} required maxLength={500} disabled={busy}/></label>
        <Button type="submit" disabled={busy||!reason.trim()||(mode===teachingMode&&policy===contentPolicy)}>إرسال اقتراح السياسة</Button>
      </form>}</>}
    {admin&&pending&&<form className="space-y-2" onSubmit={e=>{e.preventDefault();if(!busy&&reason.trim()&&(decision!=='APPROVED'||!approvalBlocked))void save('decidePolicy',{proposalId:pending.id,decision,reason:reason.trim()})}}>
      {pending.baseRevision!==revision&&<p className="text-amber-800">تغيرت الخطة؛ هذا الاقتراح قديم ولا يمكن اعتماده.</p>}
      {blockedByUse&&<p className="text-amber-800">للخطة ارتباطات دراسية أو مواد أو تسجيل مؤجل؛ لا يمكن اعتماد تغيير السياسة على الخطة القائمة، ويمكن إعادة الاقتراح أو رفضه.</p>}
      <label className="block text-sm">القرار على الاقتراح<select className={choices} disabled={busy} value={decision} onChange={e=>setDecision(e.target.value as typeof decision)}>
        <option value="RETURNED">إعادة للتعديل</option><option value="REJECTED">رفض</option><option value="APPROVED" disabled={approvalBlocked}>اعتماد المقترح</option>
      </select></label>
      <label className="block text-sm">سبب القرار على الاقتراح<Textarea value={reason} onChange={e=>setReason(e.target.value)} required maxLength={500} disabled={busy}/></label>
      <Button type="submit" disabled={busy||!reason.trim()||(decision==='APPROVED'&&approvalBlocked)}>تسجيل قرار السياسة</Button>
    </form>}
  </section>
}

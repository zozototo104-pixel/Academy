'use client'

import { useEffect,useState } from 'react'
import { api } from '@/lib/store'
import { Button } from '@/components/ui/button'
import type { QuotaCredential,QuotaGroup,QuotaRegistry,QuotaScope,QuotaLocalDimension,QuotaLocalLimits } from '@/lib/ai-quota-identity'

type Snapshot={credentials:QuotaCredential[]; registry:QuotaRegistry; revision:string}
const labels:Record<QuotaScope,string>={organization:'مؤسسة',project:'مشروع',account:'حساب',workspace:'مساحة عمل',key:'مفتاح منفرد',model:'نموذج محدد'}
const endpoint='/api/admin/system/ai-quota-identity'
const limitLabels:Record<QuotaLocalDimension,string>={RPM:'طلبات/دقيقة',RPD:'طلبات/يوم UTC',TPM:'حجز توكنات/دقيقة (تقديري)',TPD:'حجز توكنات/يوم UTC (تقديري)',CONCURRENCY:'طلبات جارية معًا'}
export function AdminAiQuotaIdentity(){
  const [snapshot,setSnapshot]=useState<Snapshot|null>(null)
  const [notice,setNotice]=useState('')
  const [busy,setBusy]=useState(false)
  const [provider,setProvider]=useState('')
  const [scope,setScope]=useState<QuotaScope>('project')
  const [label,setLabel]=useState('')
  const [model,setModel]=useState('')
  const [ids,setIds]=useState<string[]>([])
  const [editId,setEditId]=useState<string|null>(null)
  const [limits,setLimits]=useState<Record<string,string>>({})
  const reset=()=>{setLabel('');setModel('');setIds([]);setEditId(null);setLimits({})}
  const load=async()=>{setBusy(true);setNotice('');try{const data=await api<Snapshot>(endpoint,{retry:false});setSnapshot(data);reset()}catch(e){setNotice(e instanceof Error?e.message:'تعذّرت القراءة.')}finally{setBusy(false)}}
  useEffect(()=>{let alive=true;api<Snapshot>(endpoint,{retry:false}).then(data=>{if(alive)setSnapshot(data)}).catch(()=>{if(alive)setNotice('تعذّرت قراءة تعريف الحصص.')});return()=>{alive=false}},[])
  const save=async(groups:QuotaGroup[])=>{if(!snapshot||busy)return;setBusy(true);setNotice('');try{const data=await api<Snapshot>(endpoint,{method:'PUT',retry:false,body:JSON.stringify({revision:snapshot.revision,registry:{version:1,groups}})});setSnapshot(data);reset();setNotice('حُفظ تعريف الحصص.') }catch(e){setNotice(e instanceof Error?e.message:'تعذّر تأكيد الحفظ؛ حدّث القائمة.')}finally{setBusy(false)}}
  const credentialLabel=(id:string)=>{const found=snapshot?.credentials.find(c=>c.id===id);return found?`${found.provider} — مفتاح ${found.keyIndex}`:'اعتماد قديم/تغيّر المفتاح'}
  const providers=[...new Set(snapshot?.credentials.map(c=>c.provider)||[])]
  return <section className="space-y-3 rounded-xl border border-indigo-100 bg-white p-3 sm:col-span-2" dir="rtl">
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-xs font-black text-indigo-900">تعريف نطاق الحصة المشتركة (اختياري)</h3><Button type="button" size="sm" variant="outline" disabled={busy} onClick={load}>تحديث القائمة</Button></div>
    <p className="text-[11px] text-slate-600">اربط فقط المفاتيح التي تعرف أنها تابعة فعلاً لنفس الحساب أو المشروع أو المؤسسة. هذا تصريح إداري وليس تحققًا من مزود. المفتاح غير المعرّف مجهول وليس حسابًا مستقلاً مثبتًا. لا يُعرض المفتاح ولا يُستدعى المزود.</p>
    {notice&&<p role="status" className="text-xs">{notice}</p>}
    {snapshot&&<>
    <ul className="space-y-2">{snapshot.registry.groups.map(g=><li key={g.id} className="rounded-lg border p-2 text-xs"><strong>{g.label} · {labels[g.scope]}</strong> — {g.credentialIds.map(credentialLabel).join('، ')}{g.model&&<> · {g.model}</>}{g.limits&&<p>{Object.entries(g.limits).map(([k,v])=>`${limitLabels[k as QuotaLocalDimension]}: ${v}`).join('، ')}</p>}
      <div className="flex gap-2 mt-1"><Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>{setEditId(g.id);setProvider(g.provider);setScope(g.scope);setLabel(g.label);setModel(g.model||'');setLimits(Object.fromEntries(Object.entries(g.limits||{}).map(([k,v])=>[k,String(v)])));setIds(g.credentialIds.filter(id=>snapshot.credentials.some(c=>c.id===id)))}}>تعديل الربط</Button><Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>{if(window.confirm('فك هذا الربط؟ لا يُحذف المفتاح أو سجل الاستخدام.'))void save(snapshot.registry.groups.filter(x=>x.id!==g.id))}}>فك الربط</Button></div></li>)}</ul>
    <div className="grid gap-2 sm:grid-cols-2 text-xs"><label>المزوّد<select className="block w-full rounded border p-2" value={provider} disabled={!!editId||busy} onChange={e=>{setProvider(e.target.value);setIds([])}}><option value="">اختر مزودًا</option>{providers.map(p=><option key={p}>{p}</option>)}</select></label><label>نوع النطاق<select className="block w-full rounded border p-2" value={scope} disabled={!!editId||busy} onChange={e=>{setScope(e.target.value as QuotaScope);setIds([])}}>{Object.entries(labels).map(([k,v])=><option value={k} key={k}>{v}</option>)}</select></label><label>اسم المجموعة (بدون أسرار)<input className="block w-full rounded border p-2" value={label} maxLength={100} onChange={e=>setLabel(e.target.value)}/></label>{scope==='model'&&<label>معرّف النموذج الحرفي<input className="block w-full rounded border p-2" dir="ltr" value={model} disabled={!!editId} onChange={e=>setModel(e.target.value)}/></label>}</div>
    <fieldset className="flex flex-wrap gap-3 text-xs" disabled={busy}><legend>المفاتيح التابعة لهذا النطاق</legend>{snapshot.credentials.filter(c=>c.provider===provider).map(c=><label key={c.id}><input type="checkbox" checked={ids.includes(c.id)} onChange={e=>setIds(old=>e.target.checked?(scope==='key'?[c.id]:[...old,c.id]):old.filter(id=>id!==c.id))}/> مفتاح {c.keyIndex}</label>)}</fieldset>
    <fieldset className="grid gap-2 rounded border p-2 text-xs sm:grid-cols-2" disabled={busy}><legend>حدود قبول محلية اختيارية — محادثة AUTO النصية محددة المهلة</legend><p className="sm:col-span-2 text-slate-600">هذه حدود احتياط محلية نضبطها نحن، وليست قياس حصة أو فاتورة المزود. اتركها فارغة عند عدم المعرفة. عند ضبط حد لنطاق ما، يجب تعريف الاعتمادات الأخرى في ذلك النطاق صراحة حتى لا تتجاوزه. الطلب المرسل غير مؤكد النتيجة قد يحتفظ بحجز التزامن حتى يثبت مصيره.</p>{Object.entries(limitLabels).map(([k,v])=><label key={k}>{v}<input className="block w-full rounded border p-2" type="number" min="1" step="1" value={limits[k]||''} placeholder="غير محدد" onChange={e=>setLimits(old=>({...old,[k]:e.target.value}))}/></label>)}</fieldset>
    <div className="flex gap-2"><Button type="button" size="sm" disabled={busy||!provider||!label.trim()||!ids.length||(scope==='model'&&!model.trim())} onClick={()=>{const localLimits=Object.fromEntries(Object.entries(limits).filter(([,v])=>v.trim()).map(([k,v])=>[k,Number(v)])) as QuotaLocalLimits;const group:QuotaGroup={id:editId||crypto.randomUUID(),provider,scope,label,credentialIds:ids,provenance:'declared',...(scope==='model'?{model}:{}),...(Object.keys(localLimits).length?{limits:localLimits}:{})};void save([...snapshot.registry.groups.filter(g=>g.id!==group.id),group])}}>{editId?'حفظ تعديل الربط':'حفظ الربط'}</Button>{editId&&<Button type="button" size="sm" variant="outline" onClick={reset}>إلغاء التعديل</Button>}</div>
    </>}
  </section>
}

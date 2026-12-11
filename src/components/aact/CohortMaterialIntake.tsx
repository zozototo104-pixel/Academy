'use client'
import {useRef,useState} from 'react'
import {api} from '@/lib/store'
import {Button} from '@/components/ui/button'
import {Input} from '@/components/ui/input'

export type IntakeCandidate={cohortId:string;lecturerId:string;revision:number;cohort:{title:string};lecturer:{name:string}}
type Assignment={active:boolean;sourceBookId:string|null;cohortId:string;lecturerId:string;assignmentRevision:number}
export function MaterialIntakeAssignment({row,books,candidates,busy,save}:{row:{semester:number;intake?:Assignment|null};books:{id:string;title:string;semester:number|null}[];candidates:IntakeCandidate[];busy:boolean;save:(action:string,data:Record<string,unknown>)=>Promise<boolean>}){
  const [key,setKey]=useState(''),[book,setBook]=useState(''),[reason,setReason]=useState('')
  const id=(x:{cohortId:string;lecturerId:string})=>JSON.stringify([x.cohortId,x.lecturerId])
  const candidate=candidates.find(c=>id(c)===key)
  const assigned=row.intake
  const current=assigned?.active?candidates.find(c=>id(c)===id(assigned)&&c.revision===assigned.assignmentRevision):null
  return <details className="min-w-0 space-y-2 rounded border p-2"><summary className="cursor-pointer font-bold">تكليف محاضر دفعة بتسليم هذه المادة</summary>
    <p className="text-xs">التكليف يتيح تسجيل استلام المصدر المحدد فقط، ولا ينشره للطلاب.</p>
    {assigned?.active&&<p>{current?'التكليف الحالي: '+current.cohort.title+' / '+current.lecturer.name:'تغيّر تكليف المحاضر. يلزم تحديد تكليف حديث.'}</p>}
    <form className="grid min-w-0 gap-2 sm:grid-cols-2" onSubmit={async e=>{e.preventDefault();if(candidate&&book&&reason.trim())await save('assignIntake',{cohortId:candidate.cohortId,lecturerId:candidate.lecturerId,assignmentRevision:candidate.revision,bookId:book,reason:reason.trim()})}}>
      <label className="min-w-0">تكليف الدفعة النشط<select className="w-full min-w-0 rounded border p-2" value={key} required disabled={busy} onChange={e=>setKey(e.target.value)}><option value="">حدد المحاضر والدفعة</option>{candidates.map(c=><option key={id(c)} value={id(c)}>{c.cohort.title} / {c.lecturer.name}</option>)}</select></label>
      <label className="min-w-0">الكتاب المحدد للتسليم<select className="w-full min-w-0 rounded border p-2" value={book} required disabled={busy} onChange={e=>setBook(e.target.value)}><option value="">حدد المصدر</option>{books.filter(b=>b.semester===null||b.semester===row.semester).map(b=><option key={b.id} value={b.id}>{b.title}</option>)}</select></label>
      <label className="min-w-0">سبب التكليف أو سحبه<Input value={reason} required maxLength={500} disabled={busy} onChange={e=>setReason(e.target.value)}/></label>
      <div className="flex flex-wrap items-end gap-2"><Button type="submit" disabled={busy||!candidate||!book||!reason.trim()}>حفظ تكليف التسليم</Button>
      {assigned?.active&&<Button type="button" variant="outline" disabled={busy||!reason.trim()} onClick={()=>void save('clearIntake',{reason:reason.trim()})}>سحب تكليف التسليم</Button>}</div>
    </form>
  </details>
}
type Own={id:string;title:string;semester:number;dueAt:string;revision:number;cohortTitle:string;book:{id:string;title:string}}
export function OwnCohortMaterialIntake(){
  const [rows,setRows]=useState<Own[]|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[receipt,setReceipt]=useState('')
  const lock=useRef(false)
  async function run(row?:Own){
    if(lock.current)return
    lock.current=true;setBusy(true);setError('');setReceipt('')
    try{
      if(row){
        await api('/api/learning-materials',{method:'PATCH',body:JSON.stringify({action:'receive',materialId:row.id,revision:row.revision,bookId:row.book.id})})
        setReceipt('سُجل الاستلام للمراجعة. لم تُنشر المادة للطلاب.')
      }
      setRows((await api<{materials:Own[]}>('/api/learning-materials?view=assigned')).materials)
    }catch(e){setRows(null);setError(e instanceof Error?e.message:'تعذر تحميل التكليف أو تسجيل الاستلام')}
    finally{setBusy(false);lock.current=false}
  }
  return <section className="min-w-0 space-y-2 rounded border p-3"><h3 className="font-bold">تسليم المواد المكلّف بها في الدفعات</h3>
    <Button type="button" variant="outline" disabled={busy} onClick={()=>void run()}>عرض تكليفات تسليم المواد</Button>
    {error&&<p role="alert">{error}</p>}{receipt&&<p role="status">{receipt}</p>}
    {rows?.length===0&&<p>لا توجد مواد مسندة تنتظر تسليمك.</p>}
    {rows?.map(r=><article key={r.id} className="min-w-0 space-y-1 break-words rounded border p-2">
      <h4 className="font-bold">{r.title}</h4><p>{r.cohortTitle} · الفصل {r.semester} · موعد التسليم: {new Date(r.dueAt).toLocaleString('ar-EG')}</p>
      <p>المصدر المحدد: {r.book.title}</p><Button type="button" disabled={busy} onClick={()=>void run(r)}>تسليم المصدر للمراجعة</Button>
    </article>)}
  </section>
}

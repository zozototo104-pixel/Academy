'use client'
import { useRef, useState } from 'react'
import { api } from '@/lib/store'
import { Button } from '@/components/ui/button'

type Summary = {eligibility:string;applicationFee:string;tuition:string;grant:string;installment:string}
const labels:Record<string,string>={ELIGIBLE:'مؤهل ماليًا',NOT_ELIGIBLE:'غير مؤهل ماليًا',NOT_ASSESSED:'لا توجد نتيجة أهلية مالية مؤكدة لهذا المسار',NO_RECORD:'لا يوجد سجل مرتبط',WAIVED:'معفاة',SETTLED:'مسددة أو معفاة',PARTIAL:'جزئي',UNPAID:'غير مسددة',UNCONFIRMED:'غير مؤكدة',FULL:'كاملة',PENDING:'قيد المراجعة',APPROVED:'معتمد',REJECTED:'مرفوض',CANCELLED:'ملغى'}
export function CohortFinanceStatus({cohortId,enrollmentId,admissionId,disabled=false}:{cohortId:string;enrollmentId?:string;admissionId?:string;disabled?:boolean}) {
  const [summary,setSummary]=useState<Summary|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(false)
  const pending=useRef(false)
  async function open(){
    if(disabled||pending.current)return
    if(summary){setSummary(null);return}
    pending.current=true;setLoading(true);setError('')
    try {
      const params=new URLSearchParams({cohortId,...(enrollmentId?{enrollmentId}:{admissionId:admissionId!})})
      const res=await api<{summary:Summary}>('/api/learning-cohorts/finance?'+params)
      setSummary(res.summary)
    } catch { setError('تعذرت قراءة الحالة المالية لهذا التسجيل') }
    finally {pending.current=false;setLoading(false)}
  }
  return <div className="min-w-0">
    <Button type="button" variant="outline" size="sm" disabled={loading||disabled} aria-expanded={!!summary} onClick={()=>void open()}>{summary?'إخفاء الحالة المالية':loading?'جارٍ التحقق…':'عرض الحالة المالية'}</Button>
    {error&&<p role="alert" className="text-xs">{error}</p>}
    {summary&&<dl className="mt-2 grid gap-1 text-xs sm:grid-cols-2">{(Object.entries({eligibility:'الأهلية المالية',applicationFee:'رسوم الطلب',tuition:'الرسوم الدراسية',grant:'المنحة',installment:'طلب التقسيط'}) as [keyof Summary,string][]).map(([k,label])=><div key={k}><dt className="font-bold">{label}</dt><dd>{labels[summary[k]]??'غير مؤكدة'}</dd></div>)}</dl>}
  </div>
}

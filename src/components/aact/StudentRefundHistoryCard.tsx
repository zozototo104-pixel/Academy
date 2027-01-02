'use client'

import type { StudentRefundHistory } from '@/lib/student-refund-history'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'

const statusText: Record<string,string> = {
  REQUESTED: 'قيد معالجة طلب الاسترداد',
  APPROVED: 'اعتُمد وبانتظار الصرف',
  PAID: 'تم صرف الاسترداد',
  REJECTED: 'رُفض طلب الاسترداد',
}

export function StudentRefundHistoryCard({ history }: { history: StudentRefundHistory }) {
  if (!history.unavailable && !history.rows.length) return null
  return <Card className="border-[#0f2b46]/10">
    <CardContent className="space-y-3 p-4">
      <h2 className="font-black text-[#0f2b46]">طلبات استرداد الرسوم</h2>
      {history.unavailable ? <p role="alert" className="text-sm text-amber-800">تعذر تحميل سجل الاسترداد؛ حدّث الصفحة أو راجع مكتب المالية.</p> : <>
        <p className="text-xs text-slate-600">حالة الطلب منفصلة عن إجمالي الفواتير المسددة.</p>
        {history.rows.map(row=><article key={row.id} className="min-w-0 space-y-1 rounded-lg border p-3" data-refund-request={row.id}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="break-words">{row.programName??'اسم البرنامج غير متاح'}</strong>
            <Badge variant="outline">{statusText[row.status]??'حالة غير معروفة'}</Badge>
          </div>
          <p className="text-sm">المبلغ المسجّل في الطلب: <span dir="ltr">{(row.dueCents/100).toFixed(2)} {row.currency}</span></p>
          {row.admissionReference&&<p className="break-words text-xs text-slate-600">مرجع الالتحاق: {row.admissionReference}</p>}
          {row.dueBy&&<p className="text-xs text-slate-600">موعد الاستحقاق المسجّل: {new Date(row.dueBy).toLocaleDateString('ar-EG')}</p>}
          <p className="text-xs text-slate-600">آخر تحديث: {new Date(row.updatedAt).toLocaleDateString('ar-EG')}</p>
        </article>)}
        {history.truncated&&<p className="text-xs text-slate-600">يعرض السجل أحدث 50 طلبًا. راجع مكتب المالية للاطلاع على الطلبات الأقدم.</p>}
      </>}
    </CardContent>
  </Card>
}

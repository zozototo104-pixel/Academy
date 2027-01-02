import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { StudentRefundHistoryCard } from '@/components/aact/StudentRefundHistoryCard'
import type { StudentRefundHistoryRow } from '@/lib/student-refund-history'

const row=(status:string,dueCents:number,dueBy:string|null):StudentRefundHistoryRow=>({
  id:status,status,dueCents,currency:'EUR',dueBy,createdAt:'2026-12-01',updatedAt:'2026-12-26',programName:'برنامج اختبار',admissionReference:'QA',
})
test('refund display keeps official statuses and currency separate from paid invoices',()=>{
  const html=renderToStaticMarkup(<StudentRefundHistoryCard history={{ownerId:'qa',rows:[
    row('REQUESTED',0,null),row('APPROVED',2500,'2027-01-01'),row('PAID',10000,null),row('REJECTED',50000,null),row('UNKNOWN',0,null),
  ],truncated:true,unavailable:false}}/>)
  for(const text of ['قيد معالجة طلب الاسترداد','اعتُمد وبانتظار الصرف','تم صرف الاسترداد','رُفض طلب الاسترداد','حالة غير معروفة','0.00 EUR','25.00 EUR','100.00 EUR','500.00 EUR','أحدث 50 طلبًا','حالة الطلب منفصلة عن إجمالي الفواتير المسددة','المبلغ المسجّل في الطلب'])expect(html).toContain(text)
  expect(html.match(/موعد الاستحقاق المسجّل/g)).toHaveLength(1)
})
test('partial failure is explicit rather than a false empty history',()=>{
  const html=renderToStaticMarkup(<StudentRefundHistoryCard history={{ownerId:'qa',rows:[],truncated:false,unavailable:true}}/>)
  expect(html).toContain('تعذر تحميل سجل الاسترداد')
  expect(renderToStaticMarkup(<StudentRefundHistoryCard history={{ownerId:'qa',rows:[],truncated:false,unavailable:false}}/>)).toBe('')
})

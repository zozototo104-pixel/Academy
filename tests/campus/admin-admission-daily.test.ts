import { expect, test } from 'bun:test'
import { adminCountLabels, campusAdminCountFields, campusAdminOverviewFields } from '@/lib/campus-admin-fields'
import { campusGazaDayBounds } from '@/lib/campus-admin-admission-daily'

test('daily admission counts do not fall back to all-time or confuse lifecycle states', () => {
  const exact = [
    ['كم طلب وصل اليوم؟', 'submittedApplicationsToday'],
    ['كم طلب التحاق انقدم اليوم؟', 'submittedAdmissionsToday'],
    ['قديش طلب خدمة اليوم؟', 'submittedServicesToday'],
    ['كم طلب التحاق أعاد تقديم المرفقات اليوم؟', 'resubmittedDocumentsToday'],
    ['كم طلب التحاق أجدد المرفقات اليوم؟', 'resubmittedDocumentsToday'],
    ['كم طلب انرفعله مرفق بديل اليوم', 'resubmittedDocumentsToday'],
    ['كم طلب مرفقاته البديلة تم رفعها اليوم','resubmittedDocumentsToday'],
    ['كم طلب التحاق جاهز للمراجعة بعد سداد الرسم اليوم؟', 'admissionsReviewReadyAfterFeeToday'],
    ['كم طلب التحاق بانتظار المعالجة؟', 'pendingAdmissions'],
    ['كم طلبات الالتحاق عندنا؟', 'pendingAdmissions'],
    ['كم طلب التحاق؟', 'pendingAdmissions'],
  ] as const
  for (const [q, field] of exact) expect(campusAdminCountFields(q)).toEqual([field])
  for (const q of ['كم طلب التحاق رُفض اليوم؟', 'كم طلب التحاق بانتظار المعالجة اليوم؟',
    'كم طلب من أول الشهر؟', 'كم طلب تمديد اليوم؟', 'كم فاتورة غير مسددة اليوم؟',
    'كم طلب التحاق قُدم أمس؟', 'كم طلب التحاق مدفوع اليوم؟', 'كم طلب التحاق من السنة الماضية؟',
    'كم طلب التحاق وصل في 2025؟', 'كم إجمالي طلبات الالتحاق؟', 'كم طلب التحاق تم تقديمه؟', 'كم طلب التحاق رفض؟', 'كم طلب التحاق بدون رسوم؟', 'كم طلب التحاق للماجستير؟',
    'كم طلب التحاق للماجستير اليوم؟', 'كم طلب التحاق بمنحة اليوم؟', 'كم طلب التحاق بدون رسوم اليوم؟',
    'كم طلب التحاق رفضناه اليوم؟', 'كم طلب التحاق انقبل اليوم؟', 'كم طلب التحاق اتقبل اليوم؟',
    'كم طلب التحاق تم رفضه؟','كم طلب التحاق وصل اليوم من سوريا؟', 'كم طلب التحاق وصل اليوم من بلاد أخرى؟',
    'كم طلب التحاق اليوم بعد الظهر؟','كم طلب التحاق قيد المراجعة لليوم؟',
    'كم طلب التحاق معلق من سوريا؟','كم طلب التحاق لغاية اليوم؟','كم طلب التحاق وصل اليوم من مصر؟','كم طلب التحاق اليوم الصبح؟','كم طلب التحاق آخر ساعتين؟',
    'كم طلب التحاق جاهز للمراجعة قبل رسومه اليوم؟','كم طلب استبدال شهادة اليوم؟','كم طلب يحتاج مرفق بديل اليوم؟','كم طلب مرفق بديل اليوم؟','كم طلب رفع مرفق اليوم؟','كم طلب استبدال مرفق اليوم؟']) {
    expect(campusAdminCountFields(q)).toEqual([])
  }
  expect(adminCountLabels.pendingAdmissions).toContain('بانتظار المعالجة')
  expect(campusAdminOverviewFields).not.toContain('submittedApplicationsToday' as any)
})

test('Gaza civil-day bounds use the local midnight, not UTC or a rolling 24h window', () => {
  const winter = campusGazaDayBounds(new Date('2026-12-22T22:30:00.000Z'))
  expect(winter.start.toISOString()).toBe('2026-12-22T22:00:00.000Z')
  expect(winter.end.toISOString()).toBe('2026-12-23T22:00:00.000Z')
  const summer = campusGazaDayBounds(new Date('2026-07-22T21:30:00.000Z'))
  expect(summer.start.toISOString()).toBe('2026-07-22T21:00:00.000Z')
  expect(summer.end.toISOString()).toBe('2026-07-23T21:00:00.000Z')
})

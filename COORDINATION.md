
## موس — تبديل الدفعة: عارض سجل التدقيق موجود أصلًا؛ الدفعة الجديدة تنبيه الواجب المتأخر LEARNING_LATE_ASSIGNMENT (21:15 EET)

**التبديل (بأمر حارس ~21:05 EET: كمل بالتوازي دفعة وحدة):** دفعة المرحلة 3 الأصلية كانت «عارض سجل التدقيق». بعد الفحص بالكود تبيّن أنه موجود أصلًا وكامل:
- عارض الإدارة العام: `AdminAuditTab()` في `src/components/aact/AdminExtras.tsx` (بحث + فلتر عملية/كيان + اختيار يوم/كل التواريخ + حجم صفحة + ترقيم + عرض تفاصيل لكل عملية)، مدعوم بـ `GET /api/admin/audit` (إدارة فقط، بحث/عملية/كيان/نطاق تاريخ + ترقيم).
- عارض النطاق المشترك لفرق البرامج: تبويب «التقارير والسجل الرقابي» في `LearningSharedOverview.tsx` (من `ac13882`)، مدعوم بـ `auditPage()` في `src/lib/learning-shared-overview.ts`.
- أحداث التعلم المرن نفسها مسجلة في `AuditLog` (مثل `LEARNING_COHORT_ACTIVATED` و`LEARNING_COHORT_AMENDMENT_*` و`LEARNING_PLAN_CREATED`)، فالعارضان الحاليان يعرضانها أصلًا.
بناء عارض ثالث تكرار — فالدفعة تبدلت (حسب تعليمات المهمة) إلى أفضل بديل غير متعارض.

**الدفعة الجديدة — تنبيه الواجب المتأخر للطالب `LEARNING_LATE_ASSIGNMENT` (المرحلة 4):** حسب هذا الملف سطر 330 والقرار 10:20: واجب منشور تجاوز موعده وطلاب نشطين ما سلّموا؛ النوع `LEARNING_LATE_ASSIGNMENT`؛ المستلم الطالب نفسه (داخل المنصة فقط، بلا بريد). لسه ما تنفذ إطلاقًا وغير مسند لحمود (تنبيه تسليم التقارير الاستباقي هو المسند لحمود).
- الأساس: رأس فرع التنفيذ الحالي `c139f83` (21:04 EET).
- فرعي الجديد (من `c139f83` فقط): `feat/flexible-learning-late-assignment-muse` — لا تعديل ولا دفع لفرع التنفيذ ولا لـ main، لا PR، لا دمج.
- الملفات التي سألمسها فقط:
  - جديد `src/lib/learning-late-assignment-notices.ts` (مسح بمؤشر + تسجيل تنبيه لكل طالب متأخر، بمفتاح عدم تكرار).
  - `src/app/api/cron/academic-lifecycle/route.ts` (ربط مرحلة جديدة فقط).
  - جديد `tests/learning/late-assignment-notices.pg.test.ts` (اختبار PostgreSQL معزول).
  - `tests/security/cron-auth.test.ts` (محاكاة المكتبة الجديدة + اختبار مرحلة فقط).
- إعادة استخدام (بلا تكرار): `assignmentWindow` + `assignmentDueAtWithRenewal` من `src/lib/assignment-due-date.ts` (نفس موعد الواجب الفعلي اللي بشوفه الطالب والمشرف، مع التمديد)، و`runCursorScan`، و`isAactTestEmail`، و`NotificationOutbox` + `Notification`، ومسار الكرون نفسه.
- بلا تغيير لأوزان الدرجات أو حساب الحضور أو المحرك الأكاديمي، بلا هجرات، بلا بيانات إنتاج.

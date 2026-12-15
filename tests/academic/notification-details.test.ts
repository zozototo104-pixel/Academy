import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createReopenAppeal } from '@/lib/reopen-appeals'
import { requestMercy } from '@/lib/mercy'
import { openExceptionalReview } from '@/lib/exceptional-review'
import {
  normalizeNotificationText,
  resolveAdminSectionForNotification,
  resolveAdminTabForNotification,
  resolveDashboardTabForNotification,
  resolveSupervisorSectionForNotification,
} from '@/lib/notification-routing'

describe('Admin & staff notifications include student name, program, target, and concise reason', () => {
  test('reopen appeal notification names the student, program, unit/semester target, and reason', async () => {
    const outbox: Array<{ recipientRole?: string | null; recipientUserId?: string | null; title: string; body: string }> = []
    const client: any = {
      enrollment: {
        findUnique: async () => ({
          id: 'enr-1',
          userId: 'stu-1',
          programId: 'prog-1',
          createdAt: new Date(Date.now() - 10 * 86_400_000),
          extensionDays: 0,
          status: 'ACTIVE',
          certificateNo: null,
          renewedUntil: null,
          program: {
            id: 'prog-1',
            titleAr: 'الماجستير المهني في إدارة الأعمال',
            category: 'MASTERS',
            maxStudyDays: 180,
            semestersCount: 2,
          },
        }),
      },
      program: {
        findUnique: async () => ({
          id: 'prog-1',
          titleAr: 'الماجستير المهني في إدارة الأعمال',
          category: 'MASTERS',
          maxStudyDays: 180,
          semestersCount: 2,
        }),
      },
      unit: {
        findUnique: async () => ({
          id: 'unit-1',
          programId: 'prog-1',
          semester: 1,
          title: 'الإدارة الاستراتيجية الحديثة',
          order: 1,
        }),
        findMany: async () => [
          { id: 'unit-1', semester: 1, order: 1, title: 'الإدارة الاستراتيجية الحديثة' },
          { id: 'unit-2', semester: 2, order: 1, title: 'الحوكمة المؤسسية' },
        ],
      },
      user: {
        findUnique: async () => ({ id: 'stu-1', name: 'خلف صدقي محمد خلف' }),
      },
      enrollmentSemesterState: {
        findUnique: async () => ({
          enrollmentId: 'enr-1',
          semester: 1,
          status: 'OPEN',
          submissionDeadline: new Date(Date.now() + 30 * 86_400_000),
        }),
      },
      semesterResultApproval: {
        findUnique: async () => null,
      },
      reopenAppeal: {
        findFirst: async () => null,
        create: async ({ data }: any) => ({ id: 'app-1', ...data }),
      },
      admissionApplication: {
        findFirst: async () => ({ supervisorId: 'sup-1' }),
      },
      notificationOutbox: {
        upsert: async ({ create }: any) => {
          outbox.push({
            recipientRole: create.recipientRole ?? null,
            recipientUserId: create.recipientUserId ?? null,
            title: create.title,
            body: create.body,
          })
          return { id: `ob-${outbox.length}`, ...create }
        },
        findUnique: async () => null,
        create: async ({ data }: any) => {
          outbox.push({
            recipientRole: data.recipientRole ?? null,
            recipientUserId: data.recipientUserId ?? null,
            title: data.title,
            body: data.body,
          })
          return { id: `ob-${outbox.length}`, ...data }
        },
      },
    }

    const res = await createReopenAppeal(client, {
      userId: 'stu-1',
      programId: 'prog-1',
      semester: 1,
      unitId: 'unit-1',
      reason: 'تعرضت لظرف صحي طارئ حال دون تسليم واجب الوحدة في موعده.',
    })
    expect(res.ok).toBe(true)

    const adminNotice = outbox.find((n) => n.recipientRole === 'ADMINS')
    const supNotice = outbox.find((n) => n.recipientUserId === 'sup-1')
    expect(adminNotice?.title).toBe('التماس إعادة فتح جديد')
    expect(adminNotice?.body).toContain('خلف صدقي محمد خلف')
    expect(adminNotice?.body).toContain('الماجستير المهني في إدارة الأعمال')
    expect(adminNotice?.body).toContain('الإدارة الاستراتيجية الحديثة')
    expect(adminNotice?.body).toContain('الفصل 1')
    expect(adminNotice?.body).toContain('تعرضت لظرف صحي طارئ')

    expect(supNotice?.body).toContain('خلف صدقي محمد خلف')
    expect(supNotice?.body).toContain('الماجستير المهني في إدارة الأعمال')
    expect(supNotice?.body).toContain('الإدارة الاستراتيجية الحديثة')
  })

  test('mercy request notification names the student and program', async () => {
    const outbox: Array<{ recipientRole?: string | null; recipientUserId?: string | null; title: string; body: string }> = []
    const client: any = {
      enrollment: {
        findUnique: async () => ({ id: 'enr-2', userId: 'stu-2', programId: 'prog-2' }),
      },
      enrollmentSemesterState: {
        findUnique: async () => ({ status: 'CLOSED', result: 'FAILED' }),
      },
      semesterResultApproval: {
        findUnique: async () => ({ id: 'apr-1', status: 'APPROVED' }),
      },
      programExam: {
        findMany: async () => [{ id: 'pex-1' }],
      },
      programExamAttempt: {
        findFirst: async () => ({ id: 'att-1', examId: 'pex-1', status: 'GRADED' }),
        findMany: async () => [{ id: 'att-1', examId: 'pex-1', status: 'GRADED' }],
      },
      mercyRequest: {
        findUnique: async () => null,
        create: async ({ data }: any) => ({ id: 'mercy-1', ...data }),
      },
      user: {
        findUnique: async () => ({ id: 'stu-2', name: 'أحمد علي منصور' }),
      },
      program: {
        findUnique: async () => ({ id: 'prog-2', titleAr: 'الدكتوراه المهنية في القانون' }),
      },
      notificationOutbox: {
        upsert: async ({ create }: any) => {
          outbox.push({ recipientRole: create.recipientRole ?? null, recipientUserId: create.recipientUserId ?? null, title: create.title, body: create.body })
          return { id: `ob-${outbox.length}`, ...create }
        },
        findUnique: async () => null,
        create: async ({ data }: any) => {
          outbox.push({ recipientRole: data.recipientRole ?? null, recipientUserId: data.recipientUserId ?? null, title: data.title, body: data.body })
          return { id: `ob-${outbox.length}`, ...data }
        },
      },
    }

    const res = await requestMercy(client, {
      userId: 'stu-2',
      programId: 'prog-2',
      semester: 1,
      supervisorUserId: 'sup-2',
    })
    expect(res.ok).toBe(true)

    const adminNotice = outbox.find((n) => n.recipientRole === 'ADMINS')
    const supNotice = outbox.find((n) => n.recipientUserId === 'sup-2')
    expect(adminNotice?.body).toContain('أحمد علي منصور')
    expect(adminNotice?.body).toContain('الدكتوراه المهنية في القانون')
    expect(adminNotice?.body).toContain('الفصل 1')
    expect(supNotice?.body).toContain('أحمد علي منصور')
    expect(supNotice?.body).toContain('الدكتوراه المهنية في القانون')
  })

  test('exceptional review notification names the student, program, and reason', async () => {
    const outbox: Array<{ recipientRole?: string | null; title: string; body: string }> = []
    const client: any = {
      enrollment: {
        findUnique: async () => ({ id: 'enr-3', userId: 'stu-3', programId: 'prog-3' }),
      },
      enrollmentSemesterState: {
        findUnique: async () => ({ status: 'CLOSED' }),
      },
      exceptionalReview: {
        findFirst: async () => null,
        create: async ({ data }: any) => ({ id: 'ex-1', ...data }),
      },
      user: {
        findUnique: async () => ({ id: 'stu-3', name: 'سلمى يوسف حسن' }),
      },
      program: {
        findUnique: async () => ({ id: 'prog-3', titleAr: 'دبلوم القيادة التربوية' }),
      },
      notificationOutbox: {
        upsert: async ({ create }: any) => {
          outbox.push({ recipientRole: create.recipientRole ?? null, title: create.title, body: create.body })
          return { id: `ob-${outbox.length}`, ...create }
        },
        findUnique: async () => null,
        create: async ({ data }: any) => {
          outbox.push({ recipientRole: data.recipientRole ?? null, title: data.title, body: data.body })
          return { id: `ob-${outbox.length}`, ...data }
        },
      },
    }

    const res = await openExceptionalReview(client, {
      userId: 'stu-3',
      programId: 'prog-3',
      semester: 1,
      reason: 'خطأ تقني موثّق في احتساب درجة أحد الواجبات بعد الإغلاق.',
    })
    expect(res.ok).toBe(true)

    const adminNotice = outbox.find((n) => n.recipientRole === 'ADMINS')
    expect(adminNotice?.body).toContain('سلمى يوسف حسن')
    expect(adminNotice?.body).toContain('دبلوم القيادة التربوية')
    expect(adminNotice?.body).toContain('خطأ تقني موثّق')
  })

  test('Shell notification bell does not clip detailed notification bodies with line-clamp-2', () => {
    const shell = readFileSync(join(process.cwd(), 'src/components/aact/Shell.tsx'), 'utf8')
    const idx = shell.indexOf('{n.body}</p>')
    expect(idx).toBeGreaterThan(-1)
    const snippet = shell.slice(Math.max(0, idx - 180), idx + 20)
    expect(snippet).not.toContain('line-clamp-2')
  })
})

describe('Notification click routing directs Admin, Student/Researcher, and Supervisor to the exact page/tab/section', () => {
  test('normalizes Arabic hamza, ta marbuta, alif maqsura, and diacritics consistently', () => {
    expect(normalizeNotificationText('مراسلة الإدارة — مُحكَّم الجودة')).toBe('مراسله الاداره — محكم الجوده')
  })

  test('routes every Admin notification type (including historical links) to the exact tab without collisions', () => {
    // Reopen appeals, mercy, exceptional review, exam appeals, grading confirmations -> grading-review
    expect(resolveAdminTabForNotification({ type: 'REOPEN_APPEAL', title: 'التماس إعادة فتح جديد', body: 'قدّم الطالب خلف التماسًا', link: 'admin' })).toBe('grading-review')
    expect(resolveAdminSectionForNotification({ type: 'REOPEN_APPEAL', title: 'التماس إعادة فتح جديد', body: 'قدّم الطالب خلف التماسًا', link: 'admin' })).toBe('reopen-appeals')

    expect(resolveAdminTabForNotification({ type: 'MERCY', title: 'طلب استرحام جديد', body: 'قدّم الطالب أحمد طلب استرحام', link: 'admin' })).toBe('grading-review')
    expect(resolveAdminSectionForNotification({ type: 'MERCY', title: 'طلب استرحام جديد', body: 'قدّم الطالب أحمد طلب استرحام', link: 'admin' })).toBe('mercy')

    expect(resolveAdminTabForNotification({ type: 'EXCEPTIONAL_REVIEW', title: 'طلب مراجعة استثنائية (محاولة غير منتهية)', body: 'سلمى — دبلوم القيادة', link: 'admin' })).toBe('grading-review')
    expect(resolveAdminTabForNotification({ type: 'GENERAL', title: 'التماس مراجعة على امتحان وحدة', body: 'الطالب علي اعترض على التصحيح', link: 'admin' })).toBe('grading-review')
    expect(resolveAdminTabForNotification({ type: 'GENERAL', title: 'اعتراض جديد على نتيجة امتحان', body: 'اعتراض على نتيجة امتحان الفصل 1', link: 'admin' })).toBe('grading-review')
    expect(resolveAdminTabForNotification({ type: 'GENERAL', title: 'محاولة بانتظار تأكيد التصحيح', body: 'محاولة طالب في امتحان الوحدة 1', link: 'admin' })).toBe('grading-review')
    expect(resolveAdminTabForNotification({ type: 'SEMESTER_FAILED', title: 'توثيق رسوب فصل دراسي', body: 'الطالب محمد — الفصل 1', link: 'admin' })).toBe('grading-review')

    // Extension requests -> students tab + extensions section (while thesis extension stays on thesis!)
    expect(resolveAdminTabForNotification({ type: 'GENERAL', title: 'التماس تجديد جديد', body: 'قدّم الطالب خلف طلب تجديد الفصل 1 لمدة 30 يومًا', link: 'admin' })).toBe('students')
    expect(resolveAdminSectionForNotification({ type: 'GENERAL', title: 'التماس تجديد جديد', body: 'قدّم الطالب خلف طلب تجديد الفصل 1 لمدة 30 يومًا', link: 'admin' })).toBe('extensions')
    expect(resolveAdminTabForNotification({ type: 'THESIS', title: 'طلب تمديد مهلة بحث التخرج', body: 'تمديد بحث التخرج', link: '/admin' })).toBe('thesis')
    expect(resolveAdminSectionForNotification({ type: 'THESIS', title: 'طلب تمديد مهلة بحث التخرج', body: 'تمديد بحث التخرج', link: '/admin' })).toBeNull()

    // Academic research must NEVER collide with thesis or agents
    expect(resolveAdminTabForNotification({ type: 'ACADEMIC_RESEARCH', title: 'طلب نشر بحث علمي محكّم جديد', body: 'قدم الباحث بحثاً للنشر', link: 'admin' })).toBe('academic-research')
    expect(resolveAdminTabForNotification({ type: 'GENERAL', title: 'وصلت نتيجة تحكيم بحث علمي', body: 'سلّم المحكّم نتيجة التحكيم', link: 'admin' })).toBe('academic-research')
    expect(resolveAdminTabForNotification({ type: 'GENERAL', title: 'بحث علمي جاهز لتعيين المحكّمين', body: 'تمت تسوية رسوم التحكيم', link: 'admin' })).toBe('academic-research')

    // Fixed Arabic normalization bugs: admin-messages & quality
    expect(resolveAdminTabForNotification({ type: 'GENERAL', title: 'مراسلة الإدارة', body: 'رد جديد', link: 'admin' })).toBe('admin-messages')
    expect(resolveAdminTabForNotification({ type: 'GENERAL', title: 'تنبيه مراجعة الجودة', body: 'مراجعة جودة البرنامج', link: 'admin' })).toBe('quality')

    // Finance, learning-plans, supervisors, books, certs, lectures, comprehensive exams, agents, admissions
    expect(resolveAdminTabForNotification({ type: 'PAYMENT', title: 'التماس تقسيط رسوم دراسية بانتظار القرار', body: 'دفعة أولى 200$ من أصل 1000$', link: 'admin' })).toBe('finance')
    expect(resolveAdminTabForNotification({ type: 'PAYMENT', title: 'كود إعفاء بانتظار الاعتماد', body: 'أدخل الطالب كود إعفاء للفاتورة INV-1', link: 'admin' })).toBe('finance')
    expect(resolveAdminTabForNotification({ type: 'GENERAL', title: 'طلب استرداد مالي جديد', body: 'راجع الخطط والدفعات', link: 'admin' })).toBe('learning-plans')
    expect(resolveAdminTabForNotification({ type: 'GENERAL', title: 'كتاب جديد بانتظار استلام الإدارة', body: 'مبادئ الإدارة — د. أحمد', link: 'admin' })).toBe('supervisors')
    expect(resolveAdminTabForNotification({ type: 'GENERAL', title: 'اقتراح مشرف على الوحدات', body: 'إضافة وحدة جديدة', link: 'admin' })).toBe('supervisors')
    expect(resolveAdminTabForNotification({ type: 'GENERAL', title: 'تعديل مشرف على الأسئلة', body: 'أضاف سؤالاً يدوياً', link: 'admin' })).toBe('books')
    expect(resolveAdminTabForNotification({ type: 'GENERAL', title: 'طلب تخرج مستوفٍ — بانتظار المصادقة', body: 'اعتماد المعاملة', link: 'admin' })).toBe('certs')
    expect(resolveAdminTabForNotification({ type: 'LECTURE_REMINDER', title: 'تذكير محاضرة', body: 'محاضرة الأسبوع', link: 'admin' })).toBe('lectures')
    expect(resolveAdminTabForNotification({ type: 'GENERAL', title: 'تسجيل جديد في الامتحان الشامل', body: 'معادلة شهادة', link: 'admin' })).toBe('comprehensive-exams')
    expect(resolveAdminTabForNotification({ type: 'AGENT', title: 'طلب وكالة جديد', body: 'اعتماد وكيل', link: 'admin' })).toBe('agents')
    expect(resolveAdminTabForNotification({ type: 'ADMISSION', title: 'طلب قبول جديد', body: 'التحاق ببرنامج دبلوم', link: 'admin' })).toBe('admissions')

    // Explicit query param tab wins, while non-tab section param does not break tab inference
    expect(resolveAdminTabForNotification({ type: 'GENERAL', title: 'أي إشعار', body: '' }, new URLSearchParams('tab=finance'))).toBe('finance')
    expect(resolveAdminTabForNotification({ type: 'REOPEN_APPEAL', title: 'التماس إعادة فتح', body: '' }, new URLSearchParams('section=reopen-appeals'))).toBe('grading-review')
  })

  test('uses the thesis kind before incidental lecture or invoice keywords on legacy routes', () => {
    const notice = { type: 'THESIS', title: 'محاضرة عن تاريخ الفواتير', body: 'بحث يتناول رسوم الفصل' }
    expect(resolveAdminTabForNotification({ ...notice, link: '/admin' })).toBe('thesis')
    expect(resolveDashboardTabForNotification({ ...notice, link: '/dashboard' })).toBe('thesis')
    expect(resolveAdminTabForNotification(notice, new URLSearchParams('tab=finance'))).toBe('finance')
    expect(resolveDashboardTabForNotification(notice, new URLSearchParams('tab=payments'))).toBe('payments')
  })

  test('routes Student & Researcher notifications directly to their exact Dashboard tab', () => {
    expect(resolveDashboardTabForNotification({ type: 'ACADEMIC_RESEARCH', title: 'تم تفعيل اعتمادك السنوي كباحث أكاديمي', body: 'صفحة الباحث الأكاديمي', link: 'dashboard' })).toBe('researcher')
    expect(resolveDashboardTabForNotification({ type: 'ACADEMIC_RESEARCH', title: 'تمت الموافقة على طلب الباحث الأكاديمي — يرجى إتمام السداد', body: 'يرجى سداد فاتورة رسوم الاعتماد السنوي', link: 'dashboard' })).toBe('payments')
    expect(resolveDashboardTabForNotification({ type: 'PAYMENT', title: 'فاتورة جديدة', body: 'يرجى دفع الرسوم', link: 'dashboard' })).toBe('payments')
    expect(resolveDashboardTabForNotification({ type: 'CERTIFICATE', title: 'تم إصدار شهادتك', body: 'شهادة برنامج', link: 'dashboard' })).toBe('certs')
    expect(resolveDashboardTabForNotification({ type: 'THESIS', title: 'تم استلام خطة بحث التخرج', body: 'مسار بحث التخرج', link: '/dashboard' })).toBe('thesis')
    expect(resolveDashboardTabForNotification({ type: 'LECTURE_REMINDER', title: 'تذكير محاضرة', body: 'تبدأ المحاضرة بعد ساعة', link: 'dashboard' })).toBe('lectures')
    expect(resolveDashboardTabForNotification({ type: 'ADMIN_MESSAGE', title: 'رسالة من الإدارة', body: 'رد الإدارة', link: 'admin-messages:adm-1' })).toBe('messages')
    expect(resolveDashboardTabForNotification({ type: 'REOPEN_APPEAL', title: 'تمت الموافقة على التماس إعادة فتح الامتحان', body: 'توصية المشرف', link: 'dashboard' })).toBe('programs')
    expect(resolveDashboardTabForNotification({ type: 'ADMISSION', title: 'تم ضبط إشرافك الأكاديمي', body: 'المشرف الذكي', link: 'dashboard' })).toBe('supervision')
    expect(resolveDashboardTabForNotification({ type: 'GENERAL', title: 'أي إشعار', body: '' }, new URLSearchParams('tab=researcher'))).toBe('researcher')
  })

  test('routes Supervisor notifications directly to their exact SupervisorView section', () => {
    expect(resolveSupervisorSectionForNotification({ type: 'REOPEN_APPEAL', title: 'التماس إعادة فتح جديد', body: '' })).toBe('review')
    expect(resolveSupervisorSectionForNotification({ type: 'LECTURE_REMINDER', title: 'تذكير محاضرة', body: '' })).toBe('lectures')
    expect(resolveSupervisorSectionForNotification({ type: 'GENERAL', title: 'توصية على خطة تدريسية', body: '' })).toBe('learning-plans')
    expect(resolveSupervisorSectionForNotification({ type: 'GENERAL', title: 'استلمت الإدارة الكتاب', body: '' })).toBe('content')
    expect(resolveSupervisorSectionForNotification({ type: 'THESIS', title: 'تسليم بحث تخرج', body: '' })).toBe('students')
  })

  test('AdminView provides scroll anchor IDs for reopen appeals, mercy queue, and extension requests', () => {
    const adminView = readFileSync(join(process.cwd(), 'src/components/aact/AdminView.tsx'), 'utf8')
    expect(adminView).toContain('id="admin-section-reopen-appeals"')
    expect(adminView).toContain('id="admin-section-mercy"')
    expect(adminView).toContain('id="admin-section-extensions"')
  })
})


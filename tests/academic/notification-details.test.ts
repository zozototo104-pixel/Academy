import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createReopenAppeal } from '@/lib/reopen-appeals'
import { requestMercy } from '@/lib/mercy'
import { openExceptionalReview } from '@/lib/exceptional-review'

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

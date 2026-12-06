import { afterAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url && (new URL(url).hostname !== '127.0.0.1' || new URL(url).pathname !== '/flexible_ci')) throw Error('Dedicated local flexible_ci database required')
const pg = url ? test : test.skip
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const key = 'admission-supervisor-waiver-resume-' + crypto.randomUUID()
const now = new Date()
const uid = (s: string) => key + '-' + s

const admin = { id: uid('admin'), name: 'admin', email: uid('admin') + '@example.test', password: 'fixture-only', role: 'ADMIN', status: 'ACTIVE' }
const ensureAdmin = () => db.user.createMany({ data: [admin], skipDuplicates: true })

mock.module('@/lib/db', () => ({ db }))
const { approvePaymentWaiver } = await import('../../src/lib/payment-waivers')

const mkUser = (suffix: string, role: 'SUPERVISOR' | 'STUDENT', status = 'ACTIVE') => ({ id: uid(suffix), name: suffix, email: uid(suffix) + '@example.test', password: 'fixture-only', role, status })
const mkProgram = (suffix: string) => db.program.create({ data: { id: uid(suffix), slug: uid(suffix), titleAr: 'QA ' + suffix, description: 'Fixture', category: 'DIPLOMA', price: 60, active: true, semestersCount: 1 } })
const mkPlan = (programId: string, supervisorId: string) => db.programLearningPlan.create({ data: { programId, supervisorId, status: 'APPROVED', approvedAt: now, teachingMode: 'SELF_STUDY', contentPolicy: 'PRELOADED', startPolicy: 'MANUAL' } })
const mkAdmission = (suffix: string, programId: string, userId: string) => db.admissionApplication.create({ data: { id: uid(suffix), reference: uid('ref-' + suffix), fullName: 'Student ' + suffix, email: uid(suffix) + '@example.test', phone: '000', country: 'PS', education: 'BACHELOR', program: 'QA program', programId, userId, status: 'AWAITING_TUITION', approvedAt: now, supervisionMode: 'AI' } })

afterAll(async () => {
  if (url) {
    await db.notification.deleteMany({ where: { userId: { startsWith: key } } })
    await db.emailLog.deleteMany({ where: { to: { contains: key } } })
    await db.auditLog.deleteMany({ where: { entityId: { startsWith: key } } })
    await db.paymentWaiverCode.deleteMany({ where: { paymentId: { startsWith: key } } })
    const enrollments = await db.enrollment.findMany({ where: { programId: { startsWith: key } }, select: { id: true } })
    const enrollmentIds = enrollments.map((e) => e.id)
    if (enrollmentIds.length) {
      await db.enrollmentRulesSnapshot.deleteMany({ where: { enrollmentId: { in: enrollmentIds } } })
      await db.enrollmentSemesterState.deleteMany({ where: { enrollmentId: { in: enrollmentIds } } })
    }
    await db.enrollment.deleteMany({ where: { programId: { startsWith: key } } })
    await db.payment.deleteMany({ where: { admissionId: { startsWith: key } } })
    await db.programLearningPlan.deleteMany({ where: { programId: { startsWith: key } } })
    await db.admissionApplication.deleteMany({ where: { id: { startsWith: key } } })
    await db.program.deleteMany({ where: { id: { startsWith: key } } })
    await db.user.deleteMany({ where: { id: { startsWith: key } } })
  }
  await db.$disconnect()
})

pg('AUD-238-004: re-approving a committed academic waiver resumes activation without re-applying the waiver', async () => {
  await ensureAdmin()
  const planSup = mkUser('w1-plansup', 'SUPERVISOR')
  const student = mkUser('w1-student', 'STUDENT')
  await db.user.createMany({ data: [planSup, student] })
  const program = await mkProgram('w1-program')
  await mkPlan(program.id, planSup.id)
  const adm = await mkAdmission('w1-admission', program.id, student.id)
  await db.payment.create({ data: { id: uid('w1-fee'), invoiceNo: 'INV-' + uid('w1-fee'), purpose: 'APPLICATION_FEE', description: 'QA APPLICATION_FEE', amount: 30, status: 'PAID', admissionId: adm.id, userId: student.id, receiptNo: 'REC-' + uid('w1-fee'), paidAt: now } })
  const tuition = await db.payment.create({ data: { id: uid('w1-tuition'), invoiceNo: 'INV-' + uid('w1-tuition'), purpose: 'TUITION', description: 'QA TUITION', amount: 0, amountCents: 0, status: 'WAIVED', method: 'WAIVER', waiverType: 'FULL_SCHOLARSHIP', waiverStatus: 'APPROVED', waiverReason: 'QA artificial approval', waivedAmount: 60, waivedAmountCents: 6000, originalAmount: 60, originalAmountCents: 6000, admissionId: adm.id, userId: student.id, receiptNo: 'REC-' + uid('w1-tuition'), paidAt: now, waiverApprovedById: admin.id, waiverApprovedAt: now } })
  const code = await db.paymentWaiverCode.create({ data: { id: uid('w1-code'), paymentId: tuition.id, codeHash: 'qa-artificial-' + uid('w1-code'), codePreview: '••••-1234', waiverType: 'FULL_SCHOLARSHIP', reason: 'QA artificial approval', status: 'APPROVED', approvedById: admin.id, approvedAt: now, verifiedById: admin.id, verifiedAt: now, issuedById: admin.id } })
  // الاعتماد الاصطناعي: الكود معتمد والفاتورة معفاة والتفعيل لم يجرِ بعد.
  const before = await db.payment.findUniqueOrThrow({ where: { id: tuition.id } })
  expect(before.status).toBe('WAIVED')
  expect(before.waivedAmountCents).toBe(6000)
  const returned = await approvePaymentWaiver({ waiverId: code.id, actor: { id: admin.id, name: 'admin' } })
  expect(returned.id).toBe(tuition.id)
  expect(returned.status).toBe('WAIVED')
  // لا إعادة تطبيق: المال والكود كما هما حرفيًا.
  const after = await db.payment.findUniqueOrThrow({ where: { id: tuition.id } })
  expect(after.amountCents).toBe(0)
  expect(after.waivedAmountCents).toBe(6000)
  expect(after.waiverStatus).toBe('APPROVED')
  const codeAfter = await db.paymentWaiverCode.findUniqueOrThrow({ where: { id: code.id } })
  expect(codeAfter.status).toBe('APPROVED')
  expect(codeAfter.approvedAt?.getTime()).toBe(now.getTime())
  expect(await db.auditLog.count({ where: { entityId: tuition.id, action: 'PAYMENT_WAIVER_APPROVED' } })).toBe(0)
  // التفعيل اكتمل مرة واحدة من الاستئناف.
  const fresh = await db.admissionApplication.findUniqueOrThrow({ where: { id: adm.id } })
  expect(fresh.status).toBe('SUPERVISOR_ASSIGNED')
  expect(fresh.supervisorId).toBe(planSup.id)
  expect(fresh.supervisorAt).not.toBeNull()
  expect(fresh.supervisionMode).toBe('HYBRID')
  expect(await db.auditLog.count({ where: { entityId: adm.id, action: 'ADMISSION_SUPERVISOR_PLAN_DERIVED' } })).toBe(1)
  expect(await db.enrollment.count({ where: { userId: student.id, programId: program.id } })).toBe(1)
  expect(await db.auditLog.count({ where: { entityId: adm.id, action: 'FINAL_REGISTRATION_BY_WAIVER' } })).toBe(1)
  expect(await db.notification.count({ where: { userId: student.id } })).toBe(1)
  expect(await db.emailLog.count({ where: { to: student.email } })).toBe(1)
}, 30000)

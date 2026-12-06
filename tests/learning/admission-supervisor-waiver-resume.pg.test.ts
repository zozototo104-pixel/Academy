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

// عطل قابل للحقن بكتابة سجل التعيين عبر محفّز مؤقت على AuditLog
// (AUD-238-004): يرفض صف العلامة لهذا الطلب فقط؛ يُزال دائمًا قبل
// الاستئناف حتى لا يمس أي اختبار آخر.
const markerFaultTag = 'qa_mf_' + key.slice(-8).replace(/-/g, '')
const installMarkerFault = async (entityId: string, action: 'ADMISSION_SUPERVISOR_PLAN_DERIVED' | 'PAYMENT_WAIVER_APPROVED' = 'ADMISSION_SUPERVISOR_PLAN_DERIVED') => {
  const fn = markerFaultTag + '_fn'
  const trig = markerFaultTag + '_trg'
  await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${trig}" ON "AuditLog"`)
  await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${fn}"()`)
  await db.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION "${fn}"() RETURNS trigger AS $$ BEGIN IF NEW.action = '${action}' AND NEW."entityId" = '${entityId}' THEN RAISE EXCEPTION 'AUDIT_MARKER_FAULT'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`)
  await db.$executeRawUnsafe(`CREATE TRIGGER "${trig}" BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION "${fn}"()`)
  return { fn, trig }
}
const removeMarkerFault = async (names: { fn: string; trig: string }) => {
  await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${names.trig}" ON "AuditLog"`)
  await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${names.fn}"()`)
}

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

pg('AUD-238-004: a VERIFIED approval with one marker failure then resume records exactly one approval under the original approver', async () => {
  await ensureAdmin()
  const planSup = mkUser('w2-plansup', 'SUPERVISOR')
  const student = mkUser('w2-student', 'STUDENT')
  await db.user.createMany({ data: [planSup, student] })
  const program = await mkProgram('w2-program')
  await mkPlan(program.id, planSup.id)
  const adm = await mkAdmission('w2-admission', program.id, student.id)
  await db.payment.create({ data: { id: uid('w2-fee'), invoiceNo: 'INV-' + uid('w2-fee'), purpose: 'APPLICATION_FEE', description: 'QA APPLICATION_FEE', amount: 30, status: 'PAID', admissionId: adm.id, userId: student.id, receiptNo: 'REC-' + uid('w2-fee'), paidAt: now } })
  const tuition = await db.payment.create({ data: { id: uid('w2-tuition'), invoiceNo: 'INV-' + uid('w2-tuition'), purpose: 'TUITION', description: 'QA TUITION', amount: 60, amountCents: 6000, status: 'UNPAID', admissionId: adm.id, userId: student.id } })
  const code = await db.paymentWaiverCode.create({ data: { id: uid('w2-code'), paymentId: tuition.id, codeHash: 'qa-verified-' + uid('w2-code'), codePreview: '••••-5678', waiverType: 'FULL_SCHOLARSHIP', requestedAmountCents: 6000, reason: 'QA verified approval', status: 'VERIFIED', verifiedById: admin.id, verifiedAt: now, issuedById: admin.id } })
  const auditFault = await installMarkerFault(tuition.id, 'PAYMENT_WAIVER_APPROVED')
  try {
    await expect(approvePaymentWaiver({ waiverId: code.id, actor: admin })).rejects.toThrow('AUDIT_MARKER_FAULT')
    expect((await db.payment.findUniqueOrThrow({ where: { id: tuition.id } })).status).toBe('UNPAID')
    expect((await db.paymentWaiverCode.findUniqueOrThrow({ where: { id: code.id } })).status).toBe('VERIFIED')
  } finally {
    await removeMarkerFault(auditFault)
  }
  // المحاولة الأولى: الإعفاء يلتزم، والتفعيل يتعطل بعطل العلامة.
  const fault = await installMarkerFault(adm.id)
  try {
    await expect(approvePaymentWaiver({ waiverId: code.id, actor: { id: admin.id, name: 'admin' } })).rejects.toThrow('AUDIT_MARKER_FAULT')
  } finally {
    await removeMarkerFault(fault)
  }
  const afterFailure = await db.payment.findUniqueOrThrow({ where: { id: tuition.id } })
  expect(afterFailure.status).toBe('WAIVED')
  expect(afterFailure.waivedAmountCents).toBe(6000)
  const codeAfterFailure = await db.paymentWaiverCode.findUniqueOrThrow({ where: { id: code.id } })
  expect(codeAfterFailure.status).toBe('APPROVED')
  expect(codeAfterFailure.approvedAt).not.toBeNull()
  const stuck = await db.admissionApplication.findUniqueOrThrow({ where: { id: adm.id } })
  expect(stuck.status).toBe('AWAITING_TUITION')
  expect(stuck.supervisorId).toBeNull()
  expect(await db.auditLog.count({ where: { entityId: adm.id, action: 'ADMISSION_SUPERVISOR_PLAN_DERIVED' } })).toBe(0)
  expect(await db.auditLog.count({ where: { entityId: tuition.id, action: 'PAYMENT_WAIVER_APPROVED' } })).toBe(1)
  // الاستئناف: التفعيل يكتمل مرة واحدة، وسجل الاعتماد واحد باسم المعتمد الأصلي.
  const resumed = await approvePaymentWaiver({ waiverId: code.id, actor: { id: planSup.id, name: 'resume operator' } })
  expect(resumed.id).toBe(tuition.id)
  expect(resumed.status).toBe('WAIVED')
  const after = await db.payment.findUniqueOrThrow({ where: { id: tuition.id } })
  expect(after.amountCents).toBe(0)
  expect(after.waivedAmountCents).toBe(6000)
  const codeAfter = await db.paymentWaiverCode.findUniqueOrThrow({ where: { id: code.id } })
  expect(codeAfter.status).toBe('APPROVED')
  expect(codeAfter.approvedAt?.getTime()).toBe(codeAfterFailure.approvedAt?.getTime())
  const approvals = await db.auditLog.findMany({ where: { entityId: tuition.id, action: 'PAYMENT_WAIVER_APPROVED' } })
  expect(approvals.length).toBe(1)
  expect(approvals[0]).toMatchObject({ actorId: admin.id, actorName: 'admin' })
  const fresh = await db.admissionApplication.findUniqueOrThrow({ where: { id: adm.id } })
  expect(fresh.status).toBe('SUPERVISOR_ASSIGNED')
  expect(fresh.supervisorId).toBe(planSup.id)
  expect(await db.auditLog.count({ where: { entityId: adm.id, action: 'ADMISSION_SUPERVISOR_PLAN_DERIVED' } })).toBe(1)
  expect(await db.auditLog.count({ where: { entityId: adm.id, action: 'FINAL_REGISTRATION_BY_WAIVER' } })).toBe(1)
  expect(await db.enrollment.count({ where: { userId: student.id, programId: program.id } })).toBe(1)
  expect(await db.notification.count({ where: { userId: student.id, type: 'ADMISSION' } })).toBe(1)
  expect(await db.notification.count({ where: { userId: student.id, type: 'PAYMENT' } })).toBe(1)
  expect(await db.emailLog.count({ where: { to: student.email } })).toBe(1)
}, 30000)

pg('AUD-238-004: two concurrent resumes on the same waiver notify and email exactly once and preserve the explicit assignment', async () => {
  await ensureAdmin()
  const planSup = mkUser('w3-plansup', 'SUPERVISOR')
  const human = mkUser('w3-human', 'SUPERVISOR')
  const student = mkUser('w3-student', 'STUDENT')
  await db.user.createMany({ data: [planSup, human, student] })
  const program = await mkProgram('w3-program')
  await mkPlan(program.id, planSup.id)
  const assignedAt = new Date(now.getTime() - 86400000)
  const adm = await mkAdmission('w3-admission', program.id, student.id)
  await db.admissionApplication.update({ where: { id: adm.id }, data: { supervisorId: human.id, supervisorAt: assignedAt, supervisionMode: 'HYBRID' } })
  await db.payment.create({ data: { id: uid('w3-fee'), invoiceNo: 'INV-' + uid('w3-fee'), purpose: 'APPLICATION_FEE', description: 'QA APPLICATION_FEE', amount: 30, status: 'PAID', admissionId: adm.id, userId: student.id, receiptNo: 'REC-' + uid('w3-fee'), paidAt: now } })
  const tuition = await db.payment.create({ data: { id: uid('w3-tuition'), invoiceNo: 'INV-' + uid('w3-tuition'), purpose: 'TUITION', description: 'QA TUITION', amount: 60, amountCents: 6000, status: 'UNPAID', admissionId: adm.id, userId: student.id } })
  const code = await db.paymentWaiverCode.create({ data: { id: uid('w3-code'), paymentId: tuition.id, codeHash: 'qa-concurrent-' + uid('w3-code'), codePreview: '••••-9012', waiverType: 'FULL_SCHOLARSHIP', requestedAmountCents: 6000, reason: 'QA concurrent resumes', status: 'VERIFIED', verifiedById: admin.id, verifiedAt: now, issuedById: admin.id } })
  // استئنافان متزامنان على الكود نفسه: واحد يفعّل، والثاني يستأنف — الأثر مرة واحدة.
  const [first, second] = await Promise.all([
    approvePaymentWaiver({ waiverId: code.id, actor: { id: admin.id, name: 'admin' } }),
    approvePaymentWaiver({ waiverId: code.id, actor: { id: admin.id, name: 'admin' } }),
  ])
  expect(first.id).toBe(tuition.id)
  expect(second.id).toBe(tuition.id)
  expect(first.status).toBe('WAIVED')
  expect(second.status).toBe('WAIVED')
  // لا إعادة تطبيق: المبلغ المعفى مرة واحدة فقط.
  const after = await db.payment.findUniqueOrThrow({ where: { id: tuition.id } })
  expect(after.amountCents).toBe(0)
  expect(after.waivedAmountCents).toBe(6000)
  // رقم الإيصال قيمة واحدة ثابتة: الاستئناف الثاني لم يستبدله، واستئناف ثالث لا يغيره.
  expect(after.receiptNo).toBeTruthy()
  const receiptAfterTwo = after.receiptNo
  const third = await approvePaymentWaiver({ waiverId: code.id, actor: { id: admin.id, name: 'admin' } })
  expect(third.id).toBe(tuition.id)
  expect((await db.payment.findUniqueOrThrow({ where: { id: tuition.id } })).receiptNo).toBe(receiptAfterTwo)
  expect(await db.auditLog.count({ where: { entityId: tuition.id, action: 'PAYMENT_WAIVER_APPROVED' } })).toBe(1)
  // التعيين الصريح محفوظ حرفيًا، بلا علامة اشتقاق.
  const fresh = await db.admissionApplication.findUniqueOrThrow({ where: { id: adm.id } })
  expect(fresh.status).toBe('THESIS')
  expect(fresh.supervisorId).toBe(human.id)
  expect(fresh.supervisorAt?.getTime()).toBe(assignedAt.getTime())
  expect(fresh.supervisionMode).toBe('HYBRID')
  expect(await db.auditLog.count({ where: { entityId: adm.id, action: 'ADMISSION_SUPERVISOR_PLAN_DERIVED' } })).toBe(0)
  // أثر التفعيل مرة واحدة فقط: سجل واحد + تنبيه واحد + بريد واحد + التحاق واحد.
  expect(await db.auditLog.count({ where: { entityId: adm.id, action: 'FINAL_REGISTRATION_BY_WAIVER' } })).toBe(1)
  expect(await db.notification.count({ where: { userId: student.id, type: 'ADMISSION' } })).toBe(1)
  expect(await db.notification.count({ where: { userId: student.id, type: 'PAYMENT' } })).toBe(1)
  expect(await db.emailLog.count({ where: { to: student.email } })).toBe(1)
  expect(await db.enrollment.count({ where: { userId: student.id, programId: program.id } })).toBe(1)
}, 30000)

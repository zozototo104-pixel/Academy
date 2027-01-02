/// <reference types="bun-types" />
import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

type RecordMap = Map<string, Record<string, any>>

const payments: RecordMap = new Map()
const grantSettings: RecordMap = new Map()
const scholarshipDefinitions: RecordMap = new Map()
const scholarshipOperations: RecordMap = new Map()
const scholarshipLinks: RecordMap = new Map()
const waitlistEntries: RecordMap = new Map()
const admissions: RecordMap = new Map()
const users: RecordMap = new Map()
const enrollments: RecordMap = new Map()
const rulesSnapshots: RecordMap = new Map()
const semesterStates: RecordMap = new Map()
let snapshotWriteFails = false
let directActivationWriteFails = false
const waiverCodes: Record<string, any>[] = []
const waiverAttempts: Record<string, any>[] = []
const notifications: Record<string, any>[] = []
const audits: Record<string, any>[] = []
const receiptEmails: Record<string, any>[] = []
const finalRegistrationEmails: Record<string, any>[] = []
let admissionFindUniqueCalls = 0
let programLearningPlanFindUniqueCalls = 0
const programLearningPlanSelections: any[] = []
let receiptSequence = 0
let tuitionPlan: Record<string, any> | null = null
const agentApplications: RecordMap = new Map()
const certificates: Record<string, any>[] = []
const certificateEmails: Record<string, any>[] = []
let failCertificateCreateOnce = false
const examAttempts: Record<string, any>[] = []
let certificateSequence = 0
let certPhantomSerial: string | null = null
let tuitionInvoiceCollisionOnce = false
let transactionCalls = 0
// أدوات محاكاة السباقات للبنود U07/U09/U16/U17 (فحص 2026-11-07):
// - beforeTransactionHook: يُنفَّذ مرة واحدة في بداية أول $transaction
//   تالية وقبل لقطة التراجع، فيحاكي التزام عملية متزامنة بين قراءة
//   المسار قبل المعاملة وقراءته الطازجة داخلها.
// - rawQueries: نصوص $queryRaw المنفذة (الأقفال) بترتيبها.
// - enrollmentRacePhantom: إنشاء الالتحاق يزرع صف «فائز» متزامن ثم
//   يرمي P2002 كما تفعل قاعدة البيانات عند سباق الإنشاء.
// - siblingPaidRaceId: عند أول كتابة تستهدف هذه الفاتورة تُقلب أولاً
//   إلى PAID بإيصال نقدي (تحصيل متزامن هبط بين القراءة والكتابة).
let beforeTransactionHook: (() => void) | null = null
const rawQueries: string[] = []
let admissionNowaitBusy = 0
let enrollmentRacePhantom = false
let enrollmentRaceOverride: Record<string,any> = {}
let enrollmentCreateFails = false
let siblingPaidRaceId: string | null = null

function consumeSiblingPaidRace(targetId: string | undefined) {
  if (!targetId || siblingPaidRaceId !== targetId) return
  siblingPaidRaceId = null
  const stored = payments.get(targetId)
  if (stored) {
    stored.status = 'PAID'
    stored.receiptNo = 'RCPT-RACE'
    stored.paidAt = new Date()
    stored.method = 'CASH'
  }
}

function cloneMap(map: RecordMap): RecordMap {
  return new Map([...map.entries()].map(([key, value]) => [key, { ...value }]))
}

function replaceMap(target: RecordMap, next: RecordMap) {
  target.clear()
  for (const [key, value] of next.entries()) target.set(key, { ...value })
}

function cloneArray(items: Record<string, any>[]) {
  return items.map((item) => ({ ...item }))
}

function paymentMatches(payment: Record<string, any>, where: Record<string, any>) {
  if (where.id?.in && !where.id.in.includes(payment.id)) return false
  if (typeof where.id === 'string' && payment.id !== where.id) return false
  if (where.receiptNo === null && payment.receiptNo != null) return false
  if (where.invoiceNo && payment.invoiceNo !== where.invoiceNo) return false
  if (where.admissionId && payment.admissionId !== where.admissionId) return false
  if (typeof where.agentId === 'string' && payment.agentId !== where.agentId) return false
  if (typeof where.status === 'string' && payment.status !== where.status) return false
  if (where.status?.in && !where.status.in.includes(payment.status)) return false
  if (where.status?.not && payment.status === where.status.not) return false
  if (where.status?.notIn && where.status.notIn.includes(payment.status)) return false
  if (where.purpose?.in && !where.purpose.in.includes(payment.purpose)) return false
  if (typeof where.purpose === 'string' && payment.purpose !== where.purpose) return false
  if (where.OR) {
    return where.OR.some((clause: Record<string, any>) => {
      if ('userId' in clause) return payment.userId === clause.userId
      if (clause.NOT && 'userId' in clause.NOT) return payment.userId !== clause.NOT.userId
      return false
    })
  }
  return true
}

const cohortPaidRefundPaymentIds = new Set<string>()
const cohortBlockedRefundKeys = new Set<string>()

const db: any = {
  tuitionInstallmentAppeal: { findFirst: async () => tuitionPlan?.appealStatus === 'APPROVED' ? { id: 'appeal-1', status: 'APPROVED', approvedInitialAmount: tuitionPlan.approvedInitialAmount ?? null } : null },
  learningCohortRefundPaymentClaim: {
    findMany: async ({ where }: any) => {
      const ids: string[] = Array.isArray(where?.paymentId?.in) ? where.paymentId.in : []
      return ids.filter((id) => cohortPaidRefundPaymentIds.has(id)).map((paymentId) => ({ paymentId }))
    },
  },
  learningCohortRefundRequest: {
    findMany: async ({ where }: any) => {
      const pid = where?.programId
      const userIds: string[] = Array.isArray(where?.userId?.in) ? where.userId.in : []
      return userIds.filter((uid) => cohortBlockedRefundKeys.has(`${pid}:${uid}`)).map((userId) => ({ userId }))
    },
  },
  scholarshipGrantOperation: {
    findUnique: async ({ where }: any) => scholarshipOperations.get(where.id) || null,
    groupBy: async ({ where }: any) => {
      const counts = new Map<string, { definitionId: string; programId: string; _count: { _all: number } }>()
      for (const operation of scholarshipOperations.values()) {
        if (where.definitionId?.in && !where.definitionId.in.includes(operation.definitionId)) continue
        if (where.status?.in && !where.status.in.includes(operation.status)) continue
        const key = operation.definitionId + ':' + operation.programId
        const current = counts.get(key)
        if (current) current._count._all++
        else counts.set(key, {
          definitionId: operation.definitionId, programId: operation.programId, _count: { _all: 1 },
        })
      }
      return [...counts.values()]
    },
    findFirst: async ({ where }: any) => [...scholarshipOperations.values()].find((op) => {
      if (where?.definitionId && op.definitionId !== where.definitionId) return false
      if (where?.userId && op.userId !== where.userId) return false
      if (where?.admissionId && op.admissionId !== where.admissionId) return false
      if (where?.admissionId === null && op.admissionId) return false
      if (where?.agentId === null && op.agentId) return false
      if (typeof where?.agentId === 'string' && op.agentId !== where.agentId) return false
      if (where?.status && typeof where.status === 'string' && op.status !== where.status) return false
      if (where?.status?.in && !where.status.in.includes(op.status)) return false
      if (where?.definition?.is?.coverage?.in) {
        const def = scholarshipDefinitions.get(op.definitionId)
        if (!def || !where.definition.is.coverage.in.includes(def.coverage)) return false
      }
      if (typeof where?.accreditationType === 'string' && op.accreditationType !== where.accreditationType) return false
      if (where?.accreditationType === null && op.accreditationType) return false
      if (where?.links?.some?.paymentId
        && ![...scholarshipLinks.values()].some((link) => link.operationId === op.id && link.paymentId === where.links.some.paymentId)) return false
      if (where?.links?.none
        && [...scholarshipLinks.values()].some((link) => link.operationId === op.id)) return false
      return true
    }) || null,
    count: async ({ where }: any) => [...scholarshipOperations.values()].filter((op) => {
      if (where.definitionId && op.definitionId !== where.definitionId) return false
      if (where.userId && op.userId !== where.userId) return false
      if (where.programId && op.programId !== where.programId) return false
      if (where.status?.in && !where.status.in.includes(op.status)) return false
      if (where.status?.not && where.status.not === op.status) return false
      return true
    }).length,
    deleteMany: async ({ where }: any) => {
      let count = 0
      for (const [key, op] of scholarshipOperations) {
        if (op.definitionId === where.definitionId && op.status === where.status) {
          scholarshipOperations.delete(key)
          count++
        }
      }
      const definition = scholarshipDefinitions.get(where.definitionId)
      if (definition) definition.operations = (definition.operations || []).filter((op: any) => op.status !== where.status)
      return { count }
    },
    create: async ({ data }: any) => {
      const op = {
        ...data, id: 'test-operation-' + (scholarshipOperations.size + 1),
        createdAt: new Date(), updatedAt: new Date(),
      }
      scholarshipOperations.set(op.id, op)
      return { ...op }
    },
    update: async ({ where, data }: any) => {
      const op = scholarshipOperations.get(where.id)
      if (!op) throw new Error('OPERATION_NOT_FOUND')
      Object.assign(op, data)
      return { ...op }
    },
    findMany: async ({ where }: any) => [...scholarshipOperations.values()].filter((op) => {
      if (where?.status && typeof where.status === 'string' && op.status !== where.status) return false
      if (where?.status?.in && !where.status.in.includes(op.status)) return false
      if (where?.definitionId && typeof where.definitionId === 'string' && op.definitionId !== where.definitionId) return false
      if (where?.definitionId?.in && !where.definitionId.in.includes(op.definitionId)) return false
      if (where?.programId && op.programId !== where.programId) return false
      if (where?.userId && op.userId !== where.userId) return false
      if (where?.admissionId && op.admissionId !== where.admissionId) return false
      if (where?.admissionId === null && op.admissionId) return false
      if (where?.agentId === null && op.agentId) return false
      if (typeof where?.agentId === 'string' && op.agentId !== where.agentId) return false
      if (where?.id?.in && !where.id.in.includes(op.id)) return false
      return true
    }).map((op) => ({ ...op })),
    updateMany: async ({ where, data }: any) => {
      const ids = where.id?.in || (where.id ? [where.id] : [])
      let count = 0
      for (const id of ids) {
        const op = scholarshipOperations.get(id)
        if (!op) continue
        if (typeof where.status === 'string' && where.status !== op.status) continue
        if (where.status?.in && !where.status.in.includes(op.status)) continue
        Object.assign(op, data)
        count++
      }
      return { count }
    },
  },
  scholarshipGrantLink: {
    count: async ({ where }: any) => [...scholarshipLinks.values()].filter(link => link.definitionId === where.definitionId).length,
    findUnique: async ({ where, include }: any) => {
      const row = [...scholarshipLinks.values()].find((item) => item.waiverCodeId === where.waiverCodeId) || null
      return row ? { ...row, ...(include?.operation ? { operation: scholarshipOperations.get(row.operationId) || null } : {}) } : null
    },
    findFirst: async ({ where }: any) => [...scholarshipLinks.values()].find((link) =>
      (!where.definitionId || link.definitionId === where.definitionId)
      && (!where.paymentId || link.paymentId === where.paymentId)
      && (!where.waiverCodeId || link.waiverCodeId === where.waiverCodeId)
    ) || null,
    findMany: async ({ where }: any) => [...scholarshipLinks.values()].filter((link) =>
      !where?.operationId
      || (typeof where.operationId === 'string'
        ? link.operationId === where.operationId
        : where.operationId.in?.includes(link.operationId))
    ),
    create: async ({ data }: any) => {
      if ([...scholarshipLinks.values()].some((item) => item.waiverCodeId === data.waiverCodeId)) throw new Error('DUPLICATE_GRANT_LINK')
      const row = { ...data, id: 'test-link-' + (scholarshipLinks.size + 1), createdAt: new Date() }
      scholarshipLinks.set(row.id, row)
      return { ...row }
    },
  },
  scholarshipWaitlistEntry: {
    count: async ({ where }: any) => [...waitlistEntries.values()].filter(entry => entry.definitionId === where.definitionId).length,
    updateMany: async ({ where, data }: any) => {
      let count = 0
      for (const row of waitlistEntries.values()) {
        if (where.userId && row.userId !== where.userId) continue
        if (where.status?.in && !where.status.in.includes(row.status)) continue
        Object.assign(row, data)
        count++
      }
      return { count }
    },
  },
  scholarshipDefinitionProgram: {
    deleteMany: async ({ where }: any) => {
      const row = scholarshipDefinitions.get(where.definitionId)
      if (!row) return { count: 0 }
      const count = (row.programs || []).length
      row.programs = []
      return { count }
    },
    create: async ({ data }: any) => {
      const row = scholarshipDefinitions.get(data.definitionId)!
      const program = { programId: data.programId, seats: data.seats ?? null }
      row.programs = [...(row.programs || []), program]
      return program
    },
  },
  scholarshipDefinition: {
    findMany: async () => [...scholarshipDefinitions.values()].map((row) => ({
      ...row,
      _count: {
        links: [...scholarshipLinks.values()].filter(link => link.definitionId === row.id).length,
        waitlist: [...waitlistEntries.values()].filter(entry => entry.definitionId === row.id).length,
        operations: [...scholarshipOperations.values()].filter(op => op.definitionId === row.id && op.status !== 'TARGETED').length,
      },
    })),
    findUnique: async ({ where }: any) => scholarshipDefinitions.get(where.id) || null,
    findUniqueOrThrow: async ({ where }: any) => {
      const row = scholarshipDefinitions.get(where.id)
      if (!row) throw new Error('SCHOLARSHIP_NOT_FOUND')
      return { ...row, operations: [...(row.operations || []), ...[...scholarshipOperations.values()].filter(op => op.definitionId === row.id && op.status === 'TARGETED')] }
    },
    delete: async ({ where }: any) => {
      const row = scholarshipDefinitions.get(where.id)
      if (!row) throw new Error('SCHOLARSHIP_NOT_FOUND')
      scholarshipDefinitions.delete(where.id)
      return row
    },
    create: async ({ data }: any) => {
      const id = 'test-scholarship-' + (scholarshipDefinitions.size + 1)
      const row = {
        ...data,
        id,
        programs: (data.programs?.create || []).map((p: any) => ({
          programId: p.programId, seats: p.seats ?? null,
        })),
        operations: data.operations?.create ? [{ ...data.operations.create }] : [],
        createdAt: new Date(),
        updatedAt: new Date(),
      }
      scholarshipDefinitions.set(id, row)
      return { ...row }
    },
    update: async ({ where, data }: any) => {
      const row = scholarshipDefinitions.get(where.id)
      if (!row) throw new Error('SCHOLARSHIP_NOT_FOUND')
      Object.assign(row, data)
      return { ...row }
    },
  },
  setting: {
    findMany: async ({ where }: any = {}) => [...grantSettings.values()]
      .filter((row) => !where?.key?.startsWith || row.key.startsWith(where.key.startsWith))
      .map((row) => ({ ...row })),
    findUnique: async ({ where }: any) => grantSettings.get(where.key) || null,
    create: async ({ data }: any) => {
      if (grantSettings.has(data.key)) throw new Error('UNIQUE_SETTING')
      const row = { ...data, updatedAt: new Date() }
      grantSettings.set(row.key, row)
      return { ...row }
    },
    update: async ({ where, data }: any) => {
      const row = grantSettings.get(where.key)
      if (!row) throw new Error('SETTING_NOT_FOUND')
      Object.assign(row, data)
      return { ...row }
    },
    upsert: async ({ where, create, update }: any) => {
      const row = grantSettings.get(where.key) || { ...create }
      if (grantSettings.has(where.key)) Object.assign(row, update)
      grantSettings.set(where.key, row)
      return { ...row }
    },
    delete: async ({ where }: any) => { grantSettings.delete(where.key); return {} },
    deleteMany: async ({ where }: any) => { grantSettings.delete(where.key); return { count: 1 } },
  },
  $queryRaw: async (strings: any, ...values: any[]) => {
    const statement = Array.isArray(strings) ? strings.join('?') : String(strings?.sql ?? strings)
    rawQueries.push(statement)
    if (statement.includes('refund-activation-snapshot')) {
      const params: string[] = strings.values
      const scoped = statement.includes('r."programId" =')
      const paymentIds = scoped ? params.slice(0, -2) : params
      const [program, user] = scoped ? params.slice(-2) : ['', '']
      return [
        ...paymentIds.filter(id => cohortPaidRefundPaymentIds.has(id)).map(id => ({ kind: 'PAID', id })),
        ...(scoped && cohortBlockedRefundKeys.has(`${program}:${user}`) ? [{ kind: 'BLOCKED', id: user }] : []),
      ]
    }
    if (statement.includes('FROM "AdmissionApplication"') && statement.includes('NOWAIT') && admissionNowaitBusy > 0) {
      admissionNowaitBusy--
      throw Object.assign(new Error('lock not available'), { code: 'P2010', meta: { code: '55P03' } })
    }
    // nextval is atomic and does not roll back with the failed insert.
    if (statement.includes('nextval') && statement.includes('Certificate_serial_seq')) {
      return [{ value: BigInt(++certificateSequence) }]
    }
    if (statement.includes('FROM "User"') && statement.includes('FOR UPDATE')) {
      return values[0] && users.has(values[0]) ? [{ id: values[0] }] : []
    }
    if (statement.includes('FROM "AgentApplication"') && statement.includes('FOR UPDATE')) {
      return values[0] && agentApplications.has(values[0]) ? [{ id: values[0] }] : []
    }
    if (statement.includes('FROM "ScholarshipDefinition"') && statement.includes('FOR UPDATE')) {
      return values[0] && scholarshipDefinitions.has(values[0]) ? [{ id: values[0] }] : []
    }
    if (statement.includes('FROM "Payment"') && statement.includes('FOR UPDATE')) {
      return values[0] && payments.has(values[0]) ? [{ id: values[0] }] : []
    }
    return []
  },
  $transaction: async (work: (tx: any) => Promise<any>) => {
    transactionCalls++
    if (beforeTransactionHook) {
      const hook = beforeTransactionHook
      beforeTransactionHook = null
      hook()
    }
    const snapshot = {
      payments: cloneMap(payments),
      admissions: cloneMap(admissions),
      users: cloneMap(users),
      enrollments: cloneMap(enrollments),
      rulesSnapshots: cloneMap(rulesSnapshots),
      semesterStates: cloneMap(semesterStates),
      scholarshipOperations: cloneMap(scholarshipOperations),
      scholarshipDefinitions: cloneMap(scholarshipDefinitions),
      waitlistEntries: cloneMap(waitlistEntries),
      scholarshipLinks: cloneMap(scholarshipLinks),
      waiverCodes: cloneArray(waiverCodes),
      waiverAttempts: cloneArray(waiverAttempts),
      audits: cloneArray(audits),
    }
    try {
      // Prisma's interactive transaction client is distinct from the root
      // client; this distinction catches forbidden in-transaction P2002 retry.
      return await work({ ...db })
    } catch (error) {
      replaceMap(payments, snapshot.payments)
      replaceMap(admissions, snapshot.admissions)
      replaceMap(users, snapshot.users)
      replaceMap(enrollments, snapshot.enrollments)
      replaceMap(rulesSnapshots, snapshot.rulesSnapshots)
      replaceMap(semesterStates, snapshot.semesterStates)
      replaceMap(scholarshipOperations, snapshot.scholarshipOperations)
      replaceMap(scholarshipDefinitions, snapshot.scholarshipDefinitions)
      replaceMap(waitlistEntries, snapshot.waitlistEntries)
      replaceMap(scholarshipLinks, snapshot.scholarshipLinks)
      waiverCodes.splice(0, waiverCodes.length, ...snapshot.waiverCodes)
      waiverAttempts.splice(0, waiverAttempts.length, ...snapshot.waiverAttempts)
      audits.splice(0, audits.length, ...snapshot.audits)
      throw error
    }
  },
  payment: {
    findUnique: async ({ where, include }: { where: Record<string, any>; include?: Record<string, any> }) => {
      const payment = where.id
        ? payments.get(where.id)
        : [...payments.values()].find((item) => item.invoiceNo === where.invoiceNo)
      if (!payment) return null
      const result: Record<string, any> = { ...payment }
      // Resolve relation includes the way Prisma would, from the mirrored
      // tables, when the stored row does not already embed the relation.
      if (include?.agent && !result.agent && payment.agentId) {
        const agent = agentApplications.get(payment.agentId)
        if (agent) result.agent = { ...agent }
      }
      if (include?.admission && !result.admission && payment.admissionId) {
        const admission = admissions.get(payment.admissionId)
        if (admission) result.admission = { ...admission }
      }
      return result
    },
    findUniqueOrThrow: async ({ where }: { where: Record<string, any> }) => {
      const payment = where.id
        ? payments.get(where.id)
        : [...payments.values()].find((item) => item.invoiceNo === where.invoiceNo)
      if (!payment) throw new Error('PAYMENT_NOT_FOUND')
      return { ...payment }
    },
    findFirst: async ({ where }: { where: Record<string, any> }) => {
      const payment = [...payments.values()].find((item) => paymentMatches(item, where))
      return payment ? { ...payment } : null
    },
    findMany: async ({ where }: { where: Record<string, any> }) =>
      [...payments.values()].filter((item) => paymentMatches(item, where)).map((item) => ({ ...item })),
    updateMany: async ({ where, data }: { where: Record<string, any>; data: Record<string, any> }) => {
      consumeSiblingPaidRace(where.id)
      let count = 0
      for (const payment of payments.values()) {
        if (!paymentMatches(payment, where)) continue
        Object.assign(payment, data)
        count++
      }
      return { count }
    },
    update: async ({ where, data }: { where: { id: string }; data: Record<string, any> }) => {
      const payment = payments.get(where.id)
      if (!payment) throw new Error('PAYMENT_NOT_FOUND')
      consumeSiblingPaidRace(where.id)
      Object.assign(payment, data)
      return { ...payment }
    },
    create: async ({ data }: { data: Record<string, any> }) => {
      if (tuitionInvoiceCollisionOnce && data.purpose === 'TUITION') {
        tuitionInvoiceCollisionOnce = false
        const error: any = new Error('Unique constraint failed on invoiceNo')
        error.code = 'P2002'
        throw error
      }
      const payment = { ...data, id: data.id || `payment-${payments.size + 1}`, status: data.status ?? 'UNPAID' }
      payments.set(payment.id, payment)
      return { ...payment }
    },
  },
  paymentWaiverCode: {
    findMany: async ({ where }: any) => waiverCodes.filter((row) => {
      if (where?.id?.in && !where.id.in.includes(row.id)) return false
      if (where?.status?.in && !where.status.in.includes(row.status)) return false
      if (where?.OR && !where.OR.some((condition: any) => {
        if (typeof condition.status === 'string') return row.status === condition.status
        if (condition.status?.in && !condition.status.in.includes(row.status)) return false
        if (condition.expiresAt?.gt && (!row.expiresAt || row.expiresAt <= condition.expiresAt.gt)) return false
        return true
      })) return false
      if (where?.waiverType?.in && !where.waiverType.in.includes(row.waiverType)) return false
      const payment = payments.get(row.paymentId)
      if (!payment) return false
      // Match Prisma's relation filter used by organized-grant RELEASE:
      // waiver codes belong to the original admission, not necessarily a link.
      const admissionId = where?.payment?.is?.admissionId
      if (admissionId && payment.admissionId !== admissionId) return false
      // A null agentId filter excludes agent-linked (accreditation) payments.
      if (where?.payment?.is?.agentId === null && payment.agentId) return false
      if (typeof where?.payment?.is?.agentId === 'string' && payment.agentId !== where.payment.is.agentId) return false
      const ownership = where?.payment?.is?.OR
      if (ownership && !ownership.some((rule: any) =>
        (rule.userId && payment.userId === rule.userId) ||
        (rule.agentId && payment.agentId === rule.agentId) ||
        (rule.admission?.is?.userId && payment.admission?.userId === rule.admission.is.userId)
      )) return false
      return true
    }).map((row) => ({ ...row, payment: payments.get(row.paymentId) })),
    count: async ({ where }: any) => waiverCodes.filter((row) =>
      (!where?.paymentId?.in || where.paymentId.in.includes(row.paymentId))
      && (!where?.id?.in || where.id.in.includes(row.id))
      && (!where?.status?.in || where.status.in.includes(row.status))
    ).length,
    findUnique: async ({ where, include }: { where: Record<string, any>; include?: Record<string, any> }) => {
      const waiver = waiverCodes.find((item) => item.id === where.id)
      if (!waiver) return null
      const result: Record<string, any> = { ...waiver }
      if (include?.payment) {
        const payment = payments.get(waiver.paymentId)
        result.payment = payment ? { ...payment } : null
        // Resolve the payment's nested includes the way Prisma would.
        const paymentInclude = include.payment.include
        if (payment && result.payment && paymentInclude?.agent && !result.payment.agent && payment.agentId) {
          const agent = agentApplications.get(payment.agentId)
          if (agent) result.payment.agent = { ...agent }
        }
        if (payment && result.payment && paymentInclude?.admission && !result.payment.admission && payment.admissionId) {
          const admission = admissions.get(payment.admissionId)
          if (admission) result.payment.admission = { ...admission }
        }
      }
      return result
    },
    findFirst: async ({ where }: { where: Record<string, any> }) =>
      waiverCodes.find((item) => {
        if (where.paymentId && item.paymentId !== where.paymentId) return false
        if (where.codeHash !== undefined && item.codeHash !== where.codeHash) return false
        if (where.status?.in && !where.status.in.includes(item.status)) return false
        if (typeof where.status === 'string' && item.status !== where.status) return false
        if (where.waiverType?.in && !where.waiverType.in.includes(item.waiverType)) return false
        if (where.OR && !where.OR.some((condition: any) => {
          if (typeof condition.status === 'string') return item.status === condition.status
          if (condition.status?.in && !condition.status.in.includes(item.status)) return false
          if (condition.expiresAt?.gt && (!item.expiresAt || item.expiresAt <= condition.expiresAt.gt)) return false
          return true
        })) return false
        if (where.payment?.is?.OR) {
          const payment = payments.get(item.paymentId)
          if (!payment) return false
          if (where.payment.is.agentId === null && payment.agentId) return false
          if (typeof where.payment.is.agentId === 'string' && payment.agentId !== where.payment.is.agentId) return false
          if (!where.payment.is.OR.some((rule: any) =>
            (rule.userId && payment.userId === rule.userId) ||
            (rule.agentId && payment.agentId === rule.agentId) ||
            (rule.admission?.is?.userId && payment.admission?.userId === rule.admission.is.userId)
          )) return false
        }
        return true
      }) || null,
    create: async ({ data }: { data: Record<string, any> }) => {
      const waiver = {
        ...data, id: `waiver-${waiverCodes.length + 1}`, status: 'ISSUED',
        createdAt: new Date(), verifiedAt: null, approvedAt: null,
      }
      waiverCodes.push(waiver)
      return { ...waiver }
    },
    update: async ({ where, data }: { where: { id: string }; data: Record<string, any> }) => {
      const waiver = waiverCodes.find((item) => item.id === where.id)
      if (!waiver) throw new Error('WAIVER_NOT_FOUND')
      Object.assign(waiver, data)
      return { ...waiver }
    },
    updateMany: async ({ where, data }: { where: Record<string, any>; data: Record<string, any> }) => {
      let count = 0
      for (const waiver of waiverCodes) {
        if (where.id && waiver.id !== where.id) continue
        if (where.status && waiver.status !== where.status) continue
        Object.assign(waiver, data)
        count++
      }
      return { count }
    },
    findUniqueOrThrow: async ({ where }: { where: { id: string } }) => {
      const waiver = waiverCodes.find((item) => item.id === where.id)
      if (!waiver) throw new Error('WAIVER_NOT_FOUND')
      return { ...waiver }
    },
  },
  paymentWaiverAttempt: {
    count: async ({ where }: { where: Record<string, any> }) => waiverAttempts.filter((attempt) => {
      if (attempt.paymentId !== where.paymentId) return false
      if (attempt.userId !== where.userId) return false
      if (attempt.success !== where.success) return false
      if (where.createdAt?.gte && attempt.createdAt < where.createdAt.gte) return false
      return true
    }).length,
    create: async ({ data }: { data: Record<string, any> }) => {
      const attempt = { ...data, id: `attempt-${waiverAttempts.length + 1}`, createdAt: data.createdAt || new Date() }
      waiverAttempts.push(attempt)
      return { ...attempt }
    },
  },
  admissionApplication: {
    findUnique: async ({ where, select, include }: { where: { id: string }; select?: any; include?: any }) => {
      admissionFindUniqueCalls++
      const app = admissions.get(where.id)
      return app ? { ...app, ...(select?.payments ? { programRef: { price: 350 }, payments: [...payments.values()].filter(p => p.admissionId === where.id) } : {}), ...((select?.enrollment || include?.enrollment) ? { enrollment: [...enrollments.values()].find(e=>e.admissionId===where.id) ? { ...[...enrollments.values()].find(e=>e.admissionId===where.id), payments: [...payments.values()].filter(p => p.enrollmentId === [...enrollments.values()].find(e=>e.admissionId===where.id)?.id) } : null } : {}) } : null
    },
    update: async ({ where, data }: { where: { id: string }; data: Record<string, any> }) => {
      const app = admissions.get(where.id)
      if (!app) throw new Error('ADMISSION_NOT_FOUND')
      Object.assign(app, data)
      return { ...app }
    },
    updateMany: async ({ where, data }: { where: Record<string, any>; data: Record<string, any> }) => {
      // يعكس دلالات العميل الحقيقي للشروط التي يستخدمها التفعيل:
      // supervisorId/supervisorAt فارغان، أو الحالة كما قُرئت.
      const app = admissions.get(where.id)
      if (!app) return { count: 0 }
      if (where.supervisorId === null && app.supervisorId !== null && app.supervisorId !== undefined) return { count: 0 }
      if (where.supervisorAt === null && app.supervisorAt !== null && app.supervisorAt !== undefined) return { count: 0 }
      if (typeof where.status === 'string' && app.status !== where.status) return { count: 0 }
      Object.assign(app, data)
      return { count: 1 }
    },
  },
  user: {
    findUnique: async ({ where }: { where: Record<string, any> }) => {
      const user = where.id
        ? users.get(where.id)
        : [...users.values()].find((item) => item.email === where.email)
      return user ? { ...user } : null
    },
    findMany: async ({ where }: { where: Record<string, any> }) =>
      [...users.values()].filter((user) => !where.role || user.role === where.role).map((user) => ({ id: user.id })),
  },
  enrollment: {
    findUnique: async ({ where }: { where: Record<string, any> }) => {
      const enrollment = where.id
        ? [...enrollments.values()].find(row => row.id === where.id && (!where.programId || row.programId === where.programId))
        : enrollments.get(`${where.userId_programId.userId}:${where.userId_programId.programId}`)
      return enrollment ? { academicStartedAt: null, admissionId: null, cohortCurriculumVersionId: null, ...enrollment, admission: enrollment.admissionId ? admissions.get(enrollment.admissionId) || null : null } : null
    },
    create: async ({ data }: { data: Record<string, any> }) => {
      if (enrollmentCreateFails) throw new Error('INJECTED_ENROLLMENT_CREATE_OUTAGE')
      if (enrollmentRacePhantom) {
        enrollmentRacePhantom = false
        const key = `${data.userId}:${data.programId}`
        if (!enrollments.has(key)) {
          enrollments.set(key, { academicStartedAt: null, admissionId: null, cohortCurriculumVersionId: null, ...data, ...enrollmentRaceOverride, id: 'enrollment-winner', createdAt: new Date(), extensionDays: 0 })
        }
        const error: any = new Error('Unique constraint failed on the fields: (`userId`, `programId`)')
        error.code = 'P2002'
        throw error
      }
      const enrollment = { academicStartedAt: null, admissionId: null, cohortCurriculumVersionId: null, ...data, id: `enrollment-${enrollments.size + 1}`, createdAt: new Date(), extensionDays: 0 }
      enrollments.set(`${data.userId}:${data.programId}`, enrollment)
      return { ...enrollment }
    },
    updateMany: async ({ where, data }: { where: Record<string, any>; data: Record<string, any> }) => {
      if (directActivationWriteFails && data.status === 'ACTIVE') throw Error('SYNTHETIC_DIRECT_ACTIVATION_FAILURE')
      const entry = [...enrollments.values()].find(e => Object.entries(where).every(([key, value]) => e[key] === value))
      if (!entry) return { count: 0 }
      Object.assign(entry, data)
      return { count: 1 }
    },
    update: async ({ where, data }: { where: { id: string }; data: Record<string, any> }) => {
      if (directActivationWriteFails && data.status === 'ACTIVE') throw Error('SYNTHETIC_DIRECT_ACTIVATION_FAILURE')
      const entry = [...enrollments.entries()].find(([, value]) => value.id === where.id)
      if (!entry) throw new Error('ENROLLMENT_NOT_FOUND')
      Object.assign(entry[1], data)
      return { academicStartedAt: null, admissionId: null, cohortCurriculumVersionId: null, ...entry[1] }
    },
  },
  program: {
    findUnique: async () => ({ id: 'program-1', category: 'DIPLOMA', admissionRules: null, semestersCount: 2, maxStudyDays: 90 }),
    count: async ({ where }: any) => (where?.id?.in || []).filter(
      (id: string) => ['program-1', 'program-A', 'program-B'].includes(id),
    ).length,
  },
  programLearningPlan: {
    // لا خطة في هذه المحاكاة: الاشتقاق يُقرأ فعلًا فيُعيد null فلا تعبئة.
    findUnique: async (args: any) => {
      programLearningPlanSelections.push(args?.select)
      programLearningPlanFindUniqueCalls++
      return null
    },
  },
  learningCohort: {
    // لا دفعة مُطلقة في هذه المحاكاة: reserveDeferredAdmission يقرأها مع
    // خطة البرنامج عند غياب اختيار النمط، وnull يعني لا إطلاق سابق.
    findFirst: async () => null,
  },
  unit: {
    findMany: async () => [
      { id: 'unit-1', semester: 1, order: 1 },
      { id: 'unit-2', semester: 2, order: 2 },
    ],
  },
  enrollmentRulesSnapshot: {
    findUnique: async ({ where }: any) => rulesSnapshots.get(where.enrollmentId) || null,
    create: async ({ data }: any) => {
      if (snapshotWriteFails) throw new Error('snapshot database unavailable')
      const row = { id: `snapshot-${rulesSnapshots.size + 1}`, ...data, capturedAt: new Date() }
      rulesSnapshots.set(data.enrollmentId, row)
      return row
    },
  },
  enrollmentSemesterState: {
    findUnique: async ({ where }: any) => {
      const w = where.enrollmentId_semester
      return semesterStates.get(`${w.enrollmentId}:${w.semester}`) || null
    },
    create: async ({ data }: any) => {
      const key = `${data.enrollmentId}:${data.semester}`
      const row = { ...data, id: `state-${semesterStates.size + 1}` }
      semesterStates.set(key, row)
      return row
    },
    count: async ({ where }: any) => [...semesterStates.values()].filter((row) => row.enrollmentId === where.enrollmentId).length,
    findFirst: async ({ where }: any) => {
      const row = [...semesterStates.values()].find((item) => {
        if (item.enrollmentId !== where.enrollmentId) return false
        if (!where.OR) return true
        return where.OR.some((clause: any) => {
          if ('status' in clause) return item.status === clause.status
          if (clause.result?.not === null) return item.result != null
          if (clause.approvedScore?.not === null) return item.approvedScore != null
          return false
        })
      })
      return row || null
    },
  },
  aiLiveCredit: { findFirst: async () => null },
  agentApplication: {
    findUnique: async ({ where, include }: { where: Record<string, any>; include?: Record<string, any> }) => {
      const agent = agentApplications.get(where.id)
      return agent ? { ...agent, ...(include?.certificates ? { certificates: certificates.filter(c => c.agentId === agent.id) } : {}) } : null
    },
    update: async ({ where, data }: { where: Record<string, any>; data: Record<string, any> }) => {
      const agent = agentApplications.get(where.id)
      if (!agent) throw new Error('AGENT_NOT_FOUND')
      Object.assign(agent, data)
      return { ...agent }
    },
  },
  certificate: {
    count: async () => certificates.length,
    findMany: async ({ where }: { where?: Record<string, any> } = {}) => certificates
      .filter((item) => !where?.serial?.startsWith || String(item.serial).startsWith(where.serial.startsWith))
      .map((item) => ({ serial: item.serial })),
    create: async ({ data }: { data: Record<string, any> }) => {
      if (failCertificateCreateOnce) {
        failCertificateCreateOnce = false
        throw new Error('synthetic certificate persistence interruption')
      }
      // محاكاة فائز متزامن: أول إنشاء بالرقم المشطوب يزرع شهادة «المنافس»
      // بالرقم نفسه (فيرتفع العدّ) ثم يرمي P2002 كما تفعل قاعدة البيانات.
      if (certPhantomSerial && data.serial === certPhantomSerial) {
        certificates.push({ id: `cert-phantom-${certificates.length + 1}`, ...data, agentId: 'unrelated-concurrent-agent' })
        certPhantomSerial = null
        const error: any = new Error('Unique constraint failed on the fields: (`serial`)')
        error.code = 'P2002'
        throw error
      }
      if (certificates.some((item) => item.serial === data.serial)) {
        const error: any = new Error('Unique constraint failed on the fields: (`serial`)')
        error.code = 'P2002'
        throw error
      }
      const row = { id: `cert-${certificates.length + 1}`, ...data }
      certificates.push(row)
      return { ...row }
    },
  },
  examAttempt: {
    count: async ({ where }: { where: Record<string, any> }) => examAttempts.filter((item) => (
      item.userId === where.userId
      && (!where.exam?.is?.unit?.is?.programId || item.programId === where.exam.is.unit.is.programId)
    )).length,
  },
  programExamAttempt: { count: async () => 0 },
  graduationRequest: { findUnique: async () => null },
  auditLog: { findFirst: async () => null, create: async ({ data }: { data: Record<string, any> }) => {
    const row = { id: `audit-${audits.length + 1}`, ...data, actor: { id: data.actorId, name: data.actorName } }
    audits.push(row)
    return row
  } },
  notification: { create: async ({ data }: { data: Record<string, any> }) => ({ id: `notification-${notifications.length + 1}`, ...data }) },
}

mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/notify', () => ({
  notify: async (userId: string | null | undefined, type: string, title: string, body: string, link?: string) => {
    if (!userId) return
    notifications.push({ userId, type, title, body, link })
  },
  audit: async (actor: any, action: string, entity: string, entityId?: string | null, details?: string) => {
    audits.push({ actor, action, entity, entityId, details })
  },
}))
const realSettings = await import('../../src/lib/settings')
mock.module('@/lib/settings', () => ({
  ...realSettings,
  // The real getSettings always supplies the registered fee defaults;
  // payment-waivers keeps no second copy of these amounts.
  getSettings: async () => ({ THESIS_MAX_MONTHS: '6', FEE_DOCTORATE: '1300', FEE_MASTERS: '700', FEE_DIPLOMAS_MAX: '350' }),
  nextInvoiceNo: async () => `INV-${payments.size + 1}`,
  nextReceiptNo: async () => `RCPT-${++receiptSequence}`,
}))

const realMailer = await import('../../src/lib/mailer')
mock.module('@/lib/mailer', () => ({
  ...realMailer,
  emailPaymentReceipt: async (email: string, name: string, invoiceNo: string, description: string, amount: number, receiptNo: string) => {
    receiptEmails.push({ email, name, invoiceNo, description, amount, receiptNo })
    return true
  },
  emailFinalRegistration: async (email: string, name: string, program: string) => {
    finalRegistrationEmails.push({ email, name, program })
    return true
  },
  emailPaymentWaiverCode: async () => true,
  emailCertificateIssued: async (email: string, name: string, program: string, serial: string) => { certificateEmails.push({ email, name, program, serial }); return true },
  isEmailDeliveryConfigured: async () => false,
}))

const realTuitionInstallments = await import('../../src/lib/tuition-installments')
mock.module('@/lib/tuition-installments', () => ({
  ...realTuitionInstallments,
  getAdmissionTuitionPlan: async () => tuitionPlan,
}))
mock.module('@/lib/live-usage-guard', () => ({ grantGeminiLiveCredit: async () => {} }))

mock.module('@/lib/auth', () => ({
  requireAdmin: async () => ({ id: 'admin-1', name: 'Admin', email: 'admin@example.test' }),
}))

const { createPaymentWaiverCode, verifyPaymentWaiverCode, approvePaymentWaiver } = await import('../../src/lib/payment-waivers')
const { markInvoicePaid, finalizeAdmissionAfterSettlement } = await import('../../src/lib/settle-payment')
const { GET: waiversRouteGET, POST: waiversRoutePOST, PATCH: waiversRoutePATCH, DELETE: waiversRouteDELETE } = await import('../../src/app/api/admin/payments/waivers/route')
const { PATCH: paymentsRoutePATCH } = await import('../../src/app/api/admin/payments/route')
const { PATCH: applicationsRoutePATCH } = await import('../../src/app/api/admin/applications/route')
const { hasLifecycleFootprint, progressionGate } = await import('../../src/lib/progression')

beforeEach(() => {
  certificateSequence = 0
  delete process.env.SCHOLARSHIP_ORGANIZATION_ENABLED
  cohortPaidRefundPaymentIds.clear()
  cohortBlockedRefundKeys.clear()
  scholarshipDefinitions.clear()
  scholarshipOperations.clear()
  scholarshipLinks.clear()
  waitlistEntries.clear()
  grantSettings.clear()
  payments.clear()
  admissions.clear()
  users.clear()
  enrollments.clear()
  rulesSnapshots.clear()
  semesterStates.clear()
  snapshotWriteFails = false
  directActivationWriteFails = false
  waiverCodes.splice(0, waiverCodes.length)
  waiverAttempts.splice(0, waiverAttempts.length)
  notifications.splice(0, notifications.length)
  audits.splice(0, audits.length)
  receiptEmails.splice(0, receiptEmails.length)
  finalRegistrationEmails.splice(0, finalRegistrationEmails.length)
  admissionFindUniqueCalls = 0
  programLearningPlanFindUniqueCalls = 0
  programLearningPlanSelections.length = 0
  receiptSequence = 0
  tuitionPlan = null
  agentApplications.clear()
  certificates.splice(0, certificates.length)
  certificateEmails.splice(0, certificateEmails.length)
  failCertificateCreateOnce = false
  examAttempts.splice(0, examAttempts.length)
  certPhantomSerial = null
  tuitionInvoiceCollisionOnce = false
  transactionCalls = 0
  beforeTransactionHook = null
  rawQueries.splice(0, rawQueries.length)
  admissionNowaitBusy = 0
  enrollmentRacePhantom = false
  enrollmentRaceOverride = {}
  enrollmentCreateFails = false
  siblingPaidRaceId = null
})

describe('organization schema migration gate', () => {
  test('finance UI sees server-side readiness as false until grant migration is present', async () => {
    const response = await waiversRouteGET(new NextRequest('http://localhost/api/admin/payments/waivers?mode=policies'))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.ready).toBe(false)
    expect(body.policies).toEqual([])
  })

  test('new grant issuance and definition creation reject without writing', async () => {
    for (const action of ['CREATE_POLICY', 'ISSUE_POLICY']) {
      const response = await waiversRoutePOST(new NextRequest('http://localhost/api/admin/payments/waivers', {
        method: 'POST',
        body: JSON.stringify({ action, paymentId: 'missing', policyId: 'missing' }),
      }))
      expect(response.status).toBe(503)
      expect((await response.json()).code).toBe('GRANT_ORGANIZATION_NOT_READY')
    }
    expect(grantSettings.size).toBe(0)
    expect(waiverCodes.length).toBe(0)
  })

  test('draft policy status cannot change before migration', async () => {
    const response = await waiversRoutePATCH(new NextRequest('http://localhost/api/admin/payments/waivers', {
      method: 'PATCH',
      body: JSON.stringify({ action: 'TOGGLE_POLICY', policyId: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa' }),
    }))
    expect(response.status).toBe(503)
    expect((await response.json()).code).toBe('GRANT_ORGANIZATION_NOT_READY')
    expect(grantSettings.size).toBe(0)
  })
})

describe('active organized-grants issuance guard', () => {
  test('direct legacy POST is rejected once organization becomes active, without a waiver write', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    const response = await waiversRoutePOST(new NextRequest('http://localhost/api/admin/payments/waivers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        paymentId: 'any-invoice', waiverType: 'FULL_SCHOLARSHIP',
        requestedAmount: 999999, reason: 'محاولة تجاوز تنظيم المنح',
      }),
    }))
    expect(response.status).toBe(409)
    expect((await response.json()).code).toBe('GRANT_POLICY_REQUIRED')
    expect(waiverCodes).toHaveLength(0)
    expect(scholarshipOperations.size).toBe(0)
  })

  test('program grant stores exact seats and time window in dedicated tables, not Setting', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    const start = '2030-03-15T08:00:00.000Z'
    const end = '2030-04-15T08:00:00.000Z'
    const response = await waiversRoutePOST(new NextRequest('http://localhost/api/admin/payments/waivers', {
      method: 'POST',
      body: JSON.stringify({
        action: 'CREATE_POLICY', title: 'منحة تخصص الإدارة', scope: 'PROGRAM',
        programIds: ['program-A'], seatLimits: { 'program-A': '3' },
        coverage: 'TUITION', valueMode: 'PERCENT', value: 25,
        reason: 'قرار لجنة المنح المعتمد', startsAt: start, endsAt: end,
      }),
    }))
    expect(response.status).toBe(201)
    const body = await response.json()
    const persisted = scholarshipDefinitions.get(body.policy.id)!
    expect(persisted.active).toBe(false)
    expect(body.policy.active).toBe(false)
    expect(persisted.value).toBe(2500)
    expect(persisted.programs).toEqual([{ programId: 'program-A', seats: 3 }])
    expect(persisted.startsAt.toISOString()).toBe(start)
    expect(persisted.endsAt.toISOString()).toBe(end)
    expect(grantSettings.size).toBe(0)
    expect(waiverCodes).toHaveLength(0)
  })

  test('invalid campaign seat limits are rejected server-side without creating a policy', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    for (const seats of [0, -1, 2.5, 100001, 'not-a-number']) {
      const response = await waiversRoutePOST(new NextRequest('http://localhost/api/admin/payments/waivers', {
        method: 'POST',
        body: JSON.stringify({
          action: 'CREATE_POLICY', title: 'منحة اختبار المقاعد', scope: 'PROGRAM',
          programIds: ['program-A'], seatLimits: { 'program-A': seats },
          coverage: 'TUITION', valueMode: 'FULL', reason: 'قرار إداري للتحقق',
        }),
      }))
      expect(response.status).toBe(400)
    }
    expect(scholarshipDefinitions.size).toBe(0)
    expect(waiverCodes).toHaveLength(0)
  })
})

describe('organized policy editing, deletion and financial history protection', () => {
  const url = 'http://localhost/api/admin/payments/waivers'
  const original = {
    title: 'منحة تجريبية', reason: 'قرار اللجنة المختصة', scope: 'PROGRAM',
    programIds: ['program-A'], seatLimits: { 'program-A': 3 },
    coverage: 'TUITION', valueMode: 'PERCENT', value: 25, startsAt: null, endsAt: null,
  }
  async function create() {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    const res = await waiversRoutePOST(new NextRequest(url, { method: 'POST', body: JSON.stringify({ ...original, action: 'CREATE_POLICY' }) }))
    expect(res.status).toBe(201)
    return (await res.json()).policy
  }
  const patch = (body: any) => waiversRoutePATCH(new NextRequest(url, { method: 'PATCH', body: JSON.stringify(body) }))
  const edit = (policy: any, changes: any = {}) => patch({ ...original, action: 'UPDATE_POLICY', policyId: policy.id, expectedUpdatedAt: policy.updatedAt, ...changes })
  const remove = (policy: any) => waiversRouteDELETE(new NextRequest(url + '?' + new URLSearchParams({ policyId: policy.id, expectedUpdatedAt: policy.updatedAt }), { method: 'DELETE' }))
  test('unused draft may change terms and be deleted, with no financial write', async () => {
    const policy = await create()
    const res = await edit(policy, { title: 'منحة معدلة', value: 42.5, seatLimits: { 'program-A': 5 } })
    expect(res.status).toBe(200)
    const updated = (await res.json()).policy
    expect(updated.updatedAt).not.toBe(policy.updatedAt)
    expect(updated.value).toBe(42.5)
    expect(updated.active).toBe(false)
    expect(scholarshipDefinitions.get(policy.id)?.programs).toEqual([{ programId: 'program-A', seats: 5 }])
    expect(rawQueries.some(sql => sql.includes('FROM "ScholarshipDefinition"') && sql.includes('FOR UPDATE'))).toBe(true)
    expect((await remove(updated)).status).toBe(200)
    expect(scholarshipDefinitions.has(policy.id)).toBe(false)
    expect(waiverCodes.length).toBe(0)
    expect(payments.size).toBe(0)
  })
  test('a concurrent pause cannot be undone by a stale edit or stale activation', async () => {
    const draft = await create()
    const activated = await patch({ action: 'TOGGLE_POLICY', policyId: draft.id, expectedUpdatedAt: draft.updatedAt, active: true })
    expect(activated.status).toBe(200)
    const active = (await activated.json()).policy
    const paused = await patch({ action: 'TOGGLE_POLICY', policyId: active.id, expectedUpdatedAt: active.updatedAt, active: false })
    expect(paused.status).toBe(200)
    const stale = await edit(active, { title: 'تعديل قديم' })
    expect(stale.status).toBe(409)
    expect((await stale.json()).code).toBe('GRANT_POLICY_STALE')
    const repeated = await patch({ action: 'TOGGLE_POLICY', policyId: active.id, expectedUpdatedAt: active.updatedAt, active: true })
    expect(repeated.status).toBe(409)
    expect(scholarshipDefinitions.get(draft.id)?.active).toBe(false)
    expect(scholarshipDefinitions.get(draft.id)?.title).toBe(original.title)
  })
  test('activation is forbidden inside edit and active unused grant cannot be deleted', async () => {
    const draft = await create()
    expect((await edit(draft, { active: true })).status).toBe(400)
    const activated = await patch({ action: 'TOGGLE_POLICY', policyId: draft.id, expectedUpdatedAt: draft.updatedAt, active: true })
    const active = (await activated.json()).policy
    const res = await remove(active)
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('GRANT_POLICY_ACTIVE')
    expect(scholarshipDefinitions.has(draft.id)).toBe(true)
  })
  for (const history of ['ISSUING', 'ISSUED', 'APPROVED', 'INCOMPLETE', 'CANCELLED', 'LINK', 'WAITING', 'LEFT']) {
    test('protects financial terms and deletion when historical record is ' + history, async () => {
      const policy = await create()
      if (history === 'LINK') scholarshipLinks.set('link-history', { id: 'link-history', definitionId: policy.id })
      else if (history === 'WAITING' || history === 'LEFT') waitlistEntries.set('wait-history', { id: 'wait-history', definitionId: policy.id, status: history })
      else scholarshipOperations.set('op-history', { id: 'op-history', definitionId: policy.id, status: history })
      const res = await edit(policy, { value: 40, seatLimits: { 'program-A': 1 } })
      expect(res.status).toBe(409)
      expect((await res.json()).code).toBe('GRANT_POLICY_FINANCIAL_LOCKED')
      const denied = await remove(policy)
      expect(denied.status).toBe(409)
      expect((await denied.json()).code).toBe('GRANT_POLICY_HAS_HISTORY')
      const metadata = await patch({ action: 'UPDATE_POLICY', policyId: policy.id, expectedUpdatedAt: policy.updatedAt, metadataOnly: true,
        title: 'اسم منحة محدث', reason: original.reason, startsAt: null, endsAt: null })
      expect(metadata.status).toBe(200)
      expect(scholarshipDefinitions.get(policy.id)?.value).toBe(2500)
      expect(scholarshipDefinitions.get(policy.id)?.programs).toEqual([{ programId: 'program-A', seats: 3 }])
      expect(scholarshipDefinitions.get(policy.id)?.title).toBe('اسم منحة محدث')
      expect(scholarshipOperations.size + scholarshipLinks.size + waitlistEntries.size).toBe(1)
    })
  }
  test('a newly committed issuance between validation and lock rejects the edit', async () => {
    const policy = await create()
    beforeTransactionHook = () => scholarshipOperations.set('concurrent', { id: 'concurrent', definitionId: policy.id, status: 'ISSUING' })
    const res = await edit(policy, { value: 80 })
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('GRANT_POLICY_FINANCIAL_LOCKED')
    expect(scholarshipDefinitions.get(policy.id)?.value).toBe(2500)
    expect(scholarshipOperations.get('concurrent')?.status).toBe('ISSUING')
  })
})

describe('organized grant eligibility before issuing an existing waiver code', () => {
  const programPolicyId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'
  const individualPolicyId = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb'
  const basePolicy = {
    title: 'منحة اختبار', scope: 'PROGRAM', programIds: ['program-A'], admissionId: null,
    coverage: 'TUITION', valueMode: 'PERCENT', value: 25, reason: 'قرار لجنة المنح',
    active: true, createdAt: new Date().toISOString(),
  }
  function seedPolicy(id: string, overrides: Record<string, any> = {}) {
    const policy = { id, ...basePolicy, ...overrides }
    scholarshipDefinitions.set(id, {
      ...policy,
      value: policy.valueMode === 'FULL' ? 0 : policy.value * 100,
      createdAt: new Date(policy.createdAt),
      startsAt: null,
      endsAt: null,
      programs: (policy.programIds || []).map((programId: string) => ({ programId })),
      operations: policy.scope === 'INDIVIDUAL' ? [{
        admissionId: policy.admissionId,
        userId: 'student-grant-1',
        status: 'TARGETED',
      }] : [],
    })
  }
  function seedStudentPayment(programId: string) {
    const payment = {
      id: 'grant-payment', admissionId: 'admission-1', userId: 'student-grant-1',
      admission: { id: 'admission-1', fullName: 'طالب تجريبي', programId, userId: 'student-grant-1' },
      purpose: 'TUITION', status: 'UNPAID', amount: 199.99, amountCents: 19999,
      invoiceNo: 'GRANT-INVOICE',
    }
    payments.set(payment.id, payment)
    return payment
  }
  function quoteRequest(id: string) {
    const params = new URLSearchParams({
      mode: 'quote', policyId: id, paymentId: 'grant-payment',
      requestedAmount: '999999', // injected amount must not override the server calculation
    })
    return new NextRequest('http://localhost/api/admin/payments/waivers?' + params.toString())
  }
  test('read-only scholarship catalog is backed by migrated tables and converts stored basis points', async () => {
    seedPolicy(programPolicyId, { value: 33.33 })
    const response = await waiversRouteGET(new NextRequest('http://localhost/api/admin/payments/waivers?mode=policies'))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.ready).toBe(false)
    expect(body.policies).toHaveLength(1)
    expect(body.policies[0].value).toBe(33.33)
    expect(body.policies[0].programIds).toEqual(['program-A'])
    expect(grantSettings.size).toBe(0)
  })

  test('campaign seat counts include pending issues but release successfully cancelled operations', async () => {
    seedPolicy(programPolicyId)
    scholarshipDefinitions.get(programPolicyId)!.programs[0].seats = 2
    scholarshipOperations.set('seat-a', {
      id: 'seat-a', definitionId: programPolicyId, programId: 'program-A', status: 'INCOMPLETE',
    })
    scholarshipOperations.set('seat-b', {
      id: 'seat-b', definitionId: programPolicyId, programId: 'program-A', status: 'CANCELLED',
    })
    const request = new NextRequest('http://localhost/api/admin/payments/waivers?mode=policies')
    const first = await waiversRouteGET(request)
    expect(first.status).toBe(200)
    const firstSeats = (await first.json()).policies[0].programAvailability[0]
    expect(firstSeats.seats).toBe(2)
    expect(firstSeats.occupied).toBe(1)
    expect(firstSeats.remaining).toBe(1)
    scholarshipOperations.get('seat-a')!.status = 'CANCELLED'
    const second = await waiversRouteGET(new NextRequest('http://localhost/api/admin/payments/waivers?mode=policies'))
    const availableSeats = (await second.json()).policies[0].programAvailability[0]
    expect(availableSeats.occupied).toBe(0)
    expect(availableSeats.remaining).toBe(2)
  })

  function seedIssuedOperation(opId: string, ownerId: string, codeRows: Array<Record<string, any>>) {
    payments.set('payment-' + opId, {
      id: 'payment-' + opId, admissionId: 'admission-' + opId, userId: ownerId,
      admission: { id: 'admission-' + opId, fullName: 'طالب آخر', programId: 'program-A', userId: ownerId },
      purpose: 'TUITION', status: 'UNPAID', amount: 199.99, amountCents: 19999,
    })
    scholarshipOperations.set(opId, {
      id: opId, definitionId: programPolicyId, programId: 'program-A',
      userId: ownerId, admissionId: 'admission-' + opId, status: 'ISSUED',
      expectedCodes: codeRows.length, expectedCents: 5000,
    })
    codeRows.forEach((code, index) => {
      const waiverId = opId + '-code-' + index
      waiverCodes.push({ paymentId: 'payment-' + opId, waiverType: 'PARTIAL_TUITION', codePreview: 'TEST-ONLY', ...code, id: waiverId })
      scholarshipLinks.set('link-' + waiverId, {
        id: 'link-' + waiverId, operationId: opId, definitionId: programPolicyId,
        waiverCodeId: waiverId, paymentId: 'payment-' + opId, userId: ownerId,
        admissionId: 'admission-' + opId, programId: 'program-A', baseCents: 19999, grantCents: 5000,
      })
    })
  }

  test('a fully expired organized reservation releases its campaign seat on its own', async () => {
    seedPolicy(programPolicyId)
    scholarshipDefinitions.get(programPolicyId)!.programs[0].seats = 1
    seedIssuedOperation('op-expired', 'student-other', [
      { status: 'EXPIRED', expiresAt: new Date(Date.now() - 60_000) },
    ])
    const response = await waiversRouteGET(new NextRequest('http://localhost/api/admin/payments/waivers?mode=policies'))
    expect(response.status).toBe(200)
    const seats = (await response.json()).policies[0].programAvailability[0]
    expect(seats.occupied).toBe(0)
    expect(seats.remaining).toBe(1)
    expect(scholarshipOperations.get('op-expired')?.status).toBe('CANCELLED')
  })

  test('resend after the seat was released is refused up front and mints no code', async () => {
    seedPolicy(programPolicyId)
    seedIssuedOperation('op-closed', 'student-closed', [
      { status: 'ISSUED', reason: '[GRANT:' + programPolicyId + '] قرار لجنة المنح', expiresAt: new Date(Date.now() + 60_000) },
    ])
    // The expiry release already closed the operation and freed the seat.
    scholarshipOperations.get('op-closed')!.status = 'CANCELLED'
    const response = await waiversRoutePATCH(new NextRequest('http://localhost/api/admin/payments/waivers', {
      method: 'PATCH',
      body: JSON.stringify({ action: 'RESEND', paymentId: 'payment-op-closed' }),
    }))
    expect(response.status).toBe(409)
    expect((await response.json()).code).toBe('GRANT_OPERATION_CLOSED')
    expect(waiverCodes).toHaveLength(1)
    expect(waiverCodes[0].status).toBe('ISSUED')
  })

  test('an issued code past its expiry releases the seat even before the sweep flips its status', async () => {
    seedPolicy(programPolicyId)
    scholarshipDefinitions.get(programPolicyId)!.programs[0].seats = 1
    seedIssuedOperation('op-lapsed', 'student-other', [
      { status: 'ISSUED', expiresAt: new Date(Date.now() - 60_000) },
    ])
    const response = await waiversRouteGET(new NextRequest('http://localhost/api/admin/payments/waivers?mode=policies'))
    const seats = (await response.json()).policies[0].programAvailability[0]
    expect(seats.occupied).toBe(0)
    expect(seats.remaining).toBe(1)
    expect(scholarshipOperations.get('op-lapsed')?.status).toBe('CANCELLED')
  })

  test('one live code keeps the whole reservation and its seat', async () => {
    seedPolicy(programPolicyId)
    scholarshipDefinitions.get(programPolicyId)!.programs[0].seats = 1
    seedIssuedOperation('op-mixed', 'student-other', [
      { status: 'EXPIRED', expiresAt: new Date(Date.now() - 60_000) },
      { status: 'VERIFIED', expiresAt: new Date(Date.now() + 60_000) },
    ])
    const response = await waiversRouteGET(new NextRequest('http://localhost/api/admin/payments/waivers?mode=policies'))
    const seats = (await response.json()).policies[0].programAvailability[0]
    expect(seats.occupied).toBe(1)
    expect(seats.remaining).toBe(0)
    expect(scholarshipOperations.get('op-mixed')?.status).toBe('ISSUED')
  })

  test('an approved code never releases its reservation through expiry', async () => {
    seedPolicy(programPolicyId)
    scholarshipDefinitions.get(programPolicyId)!.programs[0].seats = 1
    seedIssuedOperation('op-approved', 'student-other', [
      { status: 'APPROVED', expiresAt: new Date(Date.now() - 60_000) },
    ])
    const response = await waiversRouteGET(new NextRequest('http://localhost/api/admin/payments/waivers?mode=policies'))
    const seats = (await response.json()).policies[0].programAvailability[0]
    expect(seats.occupied).toBe(1)
    expect(scholarshipOperations.get('op-approved')?.status).toBe('ISSUED')
  })

  test('a student whose organized reservation expired can be quoted a new scholarship', async () => {
    seedStudentPayment('program-A')
    seedPolicy('cccccccc-cccc-4ccc-cccc-cccccccccccc')
    seedPolicy(programPolicyId)
    scholarshipOperations.set('op-stale-own', {
      id: 'op-stale-own', definitionId: 'cccccccc-cccc-4ccc-cccc-cccccccccccc', programId: 'program-A',
      userId: 'student-grant-1', admissionId: 'admission-1', status: 'ISSUED',
      expectedCodes: 1, expectedCents: 5000,
    })
    waiverCodes.push({
      id: 'stale-own-code', paymentId: 'grant-payment', status: 'EXPIRED',
      waiverType: 'PARTIAL_TUITION', expiresAt: new Date(Date.now() - 60_000), codePreview: 'TEST-ONLY',
    })
    scholarshipLinks.set('link-stale-own', {
      id: 'link-stale-own', operationId: 'op-stale-own', definitionId: 'cccccccc-cccc-4ccc-cccc-cccccccccccc',
      waiverCodeId: 'stale-own-code', paymentId: 'grant-payment', userId: 'student-grant-1',
      admissionId: 'admission-1', programId: 'program-A', baseCents: 19999, grantCents: 5000,
    })
    const response = await waiversRouteGET(quoteRequest(programPolicyId))
    expect(response.status).toBe(200)
    expect(scholarshipOperations.get('op-stale-own')?.status).toBe('CANCELLED')
  })

  test('organized approval refuses missing links, unfinished operation and changed student program', async () => {
    const payment = seedStudentPayment('program-A')
    seedPolicy(programPolicyId)
    const waiverId = 'organized-verified-1'
    waiverCodes.push({
      id: waiverId, paymentId: payment.id, status: 'VERIFIED', waiverType: 'PARTIAL_TUITION',
      reason: 'قرار لجنة المنح [GRANT:' + programPolicyId + ']',
      requestedAmountCents: 5000, codePreview: 'TEST-ONLY',
    })
    const approve = () => waiversRoutePATCH(new NextRequest('http://localhost/api/admin/payments/waivers', {
      method: 'PATCH', body: JSON.stringify({ action: 'APPROVE', waiverId }),
    }))
    const withoutLink = await approve()
    expect(withoutLink.status).toBe(409)
    expect((await withoutLink.json()).code).toBe('GRANT_LINK_MISSING')

    scholarshipOperations.set('op-organized-1', {
      id: 'op-organized-1', definitionId: programPolicyId,
      userId: 'student-grant-1', admissionId: 'admission-1', programId: 'program-A',
      status: 'INCOMPLETE', expectedCodes: 1, expectedCents: 5000,
    })
    scholarshipLinks.set('link-organized-1', {
      id: 'link-organized-1', operationId: 'op-organized-1',
      definitionId: programPolicyId, waiverCodeId: waiverId, paymentId: payment.id,
      userId: 'student-grant-1', admissionId: 'admission-1', programId: 'program-A',
      baseCents: 19999, grantCents: 5000,
    })
    const incomplete = await approve()
    expect(incomplete.status).toBe(409)
    expect((await incomplete.json()).code).toBe('GRANT_OPERATION_INCOMPLETE')

    scholarshipOperations.get('op-organized-1')!.status = 'ISSUED'
    payment.admission.programId = 'program-B'
    const changedProgram = await approve()
    expect(changedProgram.status).toBe(409)
    expect((await changedProgram.json()).code).toBe('GRANT_PROGRAM_CHANGED')
    expect(waiverCodes.find((item) => item.id === waiverId)?.status).toBe('VERIFIED')
    expect(payments.get(payment.id)?.status).toBe('UNPAID')
  })

  test('server blocks a program grant when the applicant belongs to another specialty', async () => {
    seedStudentPayment('program-B')
    seedPolicy(programPolicyId)
    const response = await waiversRouteGET(quoteRequest(programPolicyId))
    expect(response.status).toBe(409)
    const body = await response.json()
    expect(body.code).toBe('GRANT_NOT_ELIGIBLE')
    expect(body.error).toContain('غير مشمول')
  })
  test('individual exception can serve any specialty but remains bound to that admission', async () => {
    seedStudentPayment('program-B')
    seedPolicy(individualPolicyId, { scope: 'INDIVIDUAL', programIds: [], admissionId: 'admission-1' })
    const response = await waiversRouteGET(quoteRequest(individualPolicyId))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.quote.baseCents).toBe(19999)
    expect(body.quote.grantCents).toBe(5000)
    expect(body.quote.requestedAmount).toBe(50)
    expect(body.quote.waiverType).toBe('PARTIAL_TUITION')
  })
  test('percentage discounts use exact basis-point rounding to whole cents', async () => {
    seedStudentPayment('program-A')
    seedPolicy(programPolicyId, { value: 33.33 })
    const result = await waiversRouteGET(quoteRequest(programPolicyId))
    expect(result.status).toBe(200)
    const quote = (await result.json()).quote
    expect(quote.baseCents).toBe(19999)
    expect(quote.grantCents).toBe(6666)
    expect(quote.requestedAmount).toBe(66.66)
  })
  test('unsupported percentage precision and rounded full waiver are rejected', async () => {
    const payment = seedStudentPayment('program-A')
    seedPolicy(programPolicyId, { value: 33.333 })
    const excessivePrecision = await waiversRouteGET(quoteRequest(programPolicyId))
    expect(excessivePrecision.status).toBe(409)

    payment.amountCents = 1
    payment.amount = 0.01
    seedPolicy(programPolicyId, { value: 99.99 })
    const accidentallyFull = await waiversRouteGET(quoteRequest(programPolicyId))
    expect(accidentallyFull.status).toBe(409)
    expect((await accidentallyFull.json()).error).toContain('كامل')
  })
  test('student with a scholarship on another admission cannot receive a second scholarship', async () => {
    seedStudentPayment('program-A')
    payments.set('grant-payment-other', {
      id: 'grant-payment-other', userId: 'student-grant-1', admissionId: 'admission-2',
      admission: { id: 'admission-2', userId: 'student-grant-1', programId: 'program-B' },
      purpose: 'TUITION', status: 'UNPAID', amount: 200, amountCents: 20000,
    })
    waiverCodes.push({ id: 'prior-scholarship', paymentId: 'grant-payment-other', waiverType: 'FULL_SCHOLARSHIP', status: 'APPROVED' })
    seedPolicy(programPolicyId)
    const response = await waiversRouteGET(quoteRequest(programPolicyId))
    expect(response.status).toBe(409)
    expect((await response.json()).error).toContain('منحة')
  })
  test('expired and unapproved previous waiver does not block a new eligible quote', async () => {
    seedStudentPayment('program-A')
    payments.set('prior-expired-invoice', {
      id: 'prior-expired-invoice', userId: 'student-grant-1', admissionId: 'admission-2',
      admission: { id: 'admission-2', userId: 'student-grant-1', programId: 'program-B' },
      purpose: 'TUITION', status: 'UNPAID', amount: 200, amountCents: 20000,
    })
    waiverCodes.push({
      id: 'expired-scholarship', paymentId: 'prior-expired-invoice',
      waiverType: 'FULL_SCHOLARSHIP', status: 'ISSUED',
      expiresAt: new Date(Date.now() - 60000),
    })
    seedPolicy(programPolicyId)
    const response = await waiversRouteGET(quoteRequest(programPolicyId))
    expect(response.status).toBe(200)
  })

  test('an unresolved organized operation still blocks a quote even when the old code expired', async () => {
    seedStudentPayment('program-A')
    seedPolicy(programPolicyId)
    scholarshipDefinitions.set('old-policy', {
      id: 'old-policy', scope: 'PROGRAM', coverage: 'TUITION',
      programs: [{ programId: 'program-B' }], operations: [],
      title: 'منحة سابقة', valueMode: 'FULL', value: 0, reason: 'قرار قديم',
      active: true, startsAt: null, endsAt: null, createdAt: new Date(),
    })
    scholarshipOperations.set('pending-old', {
      id: 'pending-old', definitionId: 'old-policy',
      userId: 'student-grant-1', admissionId: 'admission-2',
      programId: 'program-B', status: 'ISSUED',
    })
    const response = await waiversRouteGET(quoteRequest(programPolicyId))
    expect(response.status).toBe(409)
    expect((await response.json()).error).toContain('عملية منحة')
  })

  test('registration-only waiver does not consume the one tuition scholarship', async () => {
    seedStudentPayment('program-A')
    payments.set('grant-registration-other', {
      id: 'grant-registration-other', userId: 'student-grant-1', admissionId: 'admission-2',
      admission: { id: 'admission-2', userId: 'student-grant-1', programId: 'program-B' },
      purpose: 'APPLICATION_FEE', status: 'WAIVED', amount: 30, amountCents: 3000,
    })
    waiverCodes.push({ id: 'registration-only', paymentId: 'grant-registration-other', waiverType: 'APPLICATION_FEE', status: 'APPROVED' })
    seedPolicy(programPolicyId)
    const response = await waiversRouteGET(quoteRequest(programPolicyId))
    expect(response.status).toBe(200)
  })
  test('unlinked student identity is not accepted for tuition scholarships', async () => {
    const payment: any = seedStudentPayment('program-A')
    payment.userId = null
    payment.admission.userId = null
    seedPolicy(programPolicyId)
    const response = await waiversRouteGET(quoteRequest(programPolicyId))
    expect(response.status).toBe(409)
    expect((await response.json()).error).toContain('هوية')
  })
  test('individual grant for a different admission and an active existing code are both blocked', async () => {
    seedStudentPayment('program-A')
    seedPolicy(individualPolicyId, { scope: 'INDIVIDUAL', programIds: [], admissionId: 'admission-other' })
    const wrongStudent = await waiversRouteGET(quoteRequest(individualPolicyId))
    expect(wrongStudent.status).toBe(409)
    seedPolicy(programPolicyId)
    waiverCodes.push({ id: 'active-existing', paymentId: 'grant-payment', status: 'ISSUED' })
    const activeCode = await waiversRouteGET(quoteRequest(programPolicyId))
    expect(activeCode.status).toBe(409)
    expect((await activeCode.json()).error).toContain('كود إعفاء نشط')
  })
})

describe('payment waiver verification attempts', () => {
  test('failed attempts survive transaction rollback and the sixth invalid code is rate-limited without a new attempt', async () => {
    payments.set('payment-1', {
      id: 'payment-1',
      invoiceNo: 'INV-WAIVER-1',
      userId: 'student-1',
      status: 'UNPAID',
      purpose: 'TUITION',
      amount: 100,
      amountCents: 10_000,
    })

    for (let index = 0; index < 5; index++) {
      await expect(verifyPaymentWaiverCode({
        paymentId: 'payment-1',
        code: `wrong-${index}`,
        user: { id: 'student-1', email: 'student@example.test', name: 'Student' },
      })).rejects.toThrow('كود الإعفاء غير صحيح')
    }

    expect(waiverAttempts).toHaveLength(5)
    expect(waiverAttempts.every((attempt) => attempt.success === false)).toBe(true)

    try {
      await verifyPaymentWaiverCode({
        paymentId: 'payment-1',
        code: 'wrong-sixth',
        user: { id: 'student-1', email: 'student@example.test', name: 'Student' },
      })
      throw new Error('Expected sixth invalid waiver attempt to be rate-limited')
    } catch (error: any) {
      expect(error.status).toBe(429)
      expect(error.code).toBe('WAIVER_CODE_RATE_LIMITED')
    }

    expect(waiverAttempts).toHaveLength(5)
  })
})

function seedAcademicAdmission(tuitionStatus: 'UNPAID' | 'WAIVED') {
  users.set('student-1', { id: 'student-1', email: 'student@example.test', name: 'Student', role: 'STUDENT' })
  admissions.set('admission-1', {
    id: 'admission-1', userId: 'student-1', email: 'student@example.test',
    fullName: 'Student', country: 'PS', reference: 'APP-STUDY',
    program: 'دبلوم تجريبي', programId: 'program-1', status: 'AWAITING_TUITION', supervisorId: null,
  })
  payments.set('fee', {
    id: 'fee', invoiceNo: 'INV-APPLICATION', admissionId: 'admission-1',
    userId: 'student-1', status: 'PAID', purpose: 'APPLICATION_FEE',
    description: 'رسوم تقديم', amount: 30, amountCents: 3_000,
  })
  payments.set('tuition', {
    id: 'tuition', invoiceNo: 'INV-TUITION', admissionId: 'admission-1',
    userId: 'student-1', status: tuitionStatus, purpose: 'TUITION',
    description: 'رسوم الدراسة', amount: 350, amountCents: 35_000,
    payerName: 'Student', payerEmail: 'student@example.test',
    ...(tuitionStatus === 'WAIVED' ? { amount: 0, amountCents: 0, originalAmount: 350, originalAmountCents: 35000,
      waivedAmount: 350, waivedAmountCents: 35000, waiverType: 'FULL_SCHOLARSHIP', waiverStatus: 'APPROVED',
      waiverApprovedById: 'admin-1', waiverApprovedAt: new Date(), receiptNo: 'QA-APPROVED-WAIVER', method: 'WAIVER' } : {}),
  })
}

describe('application fee settlement preserves a newer admissions decision', () => {
  for (const source of ['PAYMENT', 'WAIVER'] as const) {
    for (const newer of ['DOCUMENTS_NEED_REPLACEMENT', 'REJECTED', null] as const) {
      test(`${source}: ${newer ?? 'normal transition'}`, async () => {
        seedAcademicAdmission('UNPAID')
        users.set('admin-1', { id: 'admin-1', role: 'ADMIN', name: 'Admin' })
        const app = admissions.get('admission-1')!
        app.status = 'AWAITING_FEE'
        const fee = payments.get('fee')!
        fee.receiptNo = 'QA-FEE-RECEIPT'
        if (source === 'WAIVER') Object.assign(fee, { status: 'WAIVED', waiverType: 'APPLICATION_FEE', waiverStatus: 'APPROVED' })
        const before = { ...fee }
        let interrupted = false
        const client = {
          ...db,
          admissionApplication: {
            ...db.admissionApplication,
            findUnique: async (args: any) => {
              const snapshot = await db.admissionApplication.findUnique(args)
              if (!interrupted && newer) {
                interrupted = true
                app.status = newer
              }
              return snapshot
            },
          },
        }
        await finalizeAdmissionAfterSettlement(client, app.id, { source })
        const expected = newer ?? (source === 'PAYMENT' ? 'UNDER_REVIEW' : 'AWAITING_TUITION')
        expect(app.status).toBe(expected)
        const adminNotices = () => notifications.filter(n => n.userId === 'admin-1' && n.type === 'ADMISSION')
        expect(adminNotices()).toHaveLength(!newer && source === 'PAYMENT' ? 1 : 0)
        await finalizeAdmissionAfterSettlement(client, app.id, { source })
        expect(app.status).toBe(expected)
        expect(adminNotices()).toHaveLength(!newer && source === 'PAYMENT' ? 1 : 0)
        expect(payments.get('fee')).toEqual(before)
        expect(enrollments.size).toBe(0)
        expect(certificates).toHaveLength(0)
      })
    }
  }
})

describe('refund financial snapshot at settlement', () => {
  test('payout between legacy claims and pending reads must not resurrect refunded tuition', async () => {
    seedAcademicAdmission('UNPAID')
    const tuition = payments.get('tuition')!
    tuition.status = 'PAID'
    tuition.receiptNo = 'SYNTHETIC-PAID-TUITION'
    const app = admissions.get('admission-1')!
    app.studyModeChoice = 'AI_SELF_STUDY'
    const key = 'program-1:student-1'
    cohortBlockedRefundKeys.add(key)
    // Simulate the payout committing right after the old paid-claim query.
    const commitPayout = () => {
      cohortBlockedRefundKeys.delete(key)
      cohortPaidRefundPaymentIds.add('tuition')
    }
    const client = {
      ...db,
      $queryRaw: async (...args: any[]) => {
        const snapshot = await db.$queryRaw(...args)
        if (String(args[0]?.sql).includes('refund-activation-snapshot')) commitPayout()
        return snapshot
      },
      learningCohortRefundPaymentClaim: {
        findMany: async (args: any) => {
          const prior = await db.learningCohortRefundPaymentClaim.findMany(args)
          commitPayout()
          return prior
        },
      },
    }
    const result = await finalizeAdmissionAfterSettlement(client, app.id, { source: 'PAYMENT', resume: true })
    expect(result?.finalRegistration).toBe(false)
    expect(app.status).toBe('AWAITING_TUITION')
    expect(enrollments.size).toBe(0)
    expect(tuition.status).toBe('PAID')
    expect(tuition.receiptNo).toBe('SYNTHETIC-PAID-TUITION')
    // The replay sees the disbursed claim instead of the pending block;
    // neither read can reactivate the refunded receipt.
    expect((await finalizeAdmissionAfterSettlement(db, app.id, { source: 'PAYMENT', resume: true }))?.finalRegistration).toBe(false)
    expect(enrollments.size).toBe(0)

  })
})

describe('atomic direct enrollment activation after a committed receipt', () => {
  test('invoice admission provenance changed before activation must not open the old scope', async () => {
    users.set('student-1', { id: 'student-1', email: 'synthetic@example.test', name: 'QA', role: 'STUDENT' })
    enrollments.set('student-1:program-1', {
      id: 'direct-enrollment', userId: 'student-1', programId: 'program-1', status: 'PENDING_PAYMENT',
      academicStartedAt: null, createdAt: new Date('2026-11-01'), extensionDays: 0, program: { titleAr: 'QA programme' },
    })
    payments.set('direct-payment', {
      id: 'direct-payment', enrollmentId: 'direct-enrollment', userId: 'student-1', invoiceNo: 'DIRECT-PAID',
      receiptNo: 'DIRECT-RECEIPT', status: 'PAID', purpose: 'TUITION', amount: 350, amountCents: 35000,
      method: 'CASH', description: 'Synthetic tuition', paidAt: new Date(),
    })
    beforeTransactionHook = () => { payments.get('direct-payment')!.admissionId = 'new-origin' }
    const result = await markInvoicePaid('DIRECT-PAID', 'CASH')
    expect(result).toMatchObject({ ok: true, receiptNo: 'DIRECT-RECEIPT' })
    expect(enrollments.get('student-1:program-1')?.status).toBe('PENDING_PAYMENT')
    expect(rulesSnapshots.size).toBe(0)
    expect(semesterStates.size).toBe(0)
    expect(finalRegistrationEmails).toHaveLength(0)
  })

  test('failure saving ACTIVE leaves no partial academic state and the same receipt can resume', async () => {
    users.set('student-1', { id: 'student-1', email: 'synthetic@example.test', name: 'QA', role: 'STUDENT' })
    enrollments.set('student-1:program-1', {
      id: 'direct-enrollment', userId: 'student-1', programId: 'program-1', status: 'PENDING_PAYMENT',
      academicStartedAt: null, createdAt: new Date('2026-11-01'), extensionDays: 0, program: { titleAr: 'QA programme' },
    })
    payments.set('direct-payment', {
      id: 'direct-payment', enrollmentId: 'direct-enrollment', userId: 'student-1', invoiceNo: 'DIRECT-PAID',
      receiptNo: 'DIRECT-RECEIPT', status: 'PAID', purpose: 'TUITION', amount: 350, amountCents: 35000,
      method: 'CASH', description: 'Synthetic tuition', paidAt: new Date(),
    })
    directActivationWriteFails = true
    await expect(markInvoicePaid('DIRECT-PAID', 'CASH')).rejects.toThrow('SYNTHETIC_DIRECT_ACTIVATION_FAILURE')
    expect(payments.get('direct-payment')?.receiptNo).toBe('DIRECT-RECEIPT')
    expect(enrollments.get('student-1:program-1')?.status).toBe('PENDING_PAYMENT')
    expect(rulesSnapshots.size).toBe(0)
    expect(semesterStates.size).toBe(0)
    directActivationWriteFails = false
    const retry = await markInvoicePaid('DIRECT-PAID', 'CASH')
    expect(retry).toMatchObject({ ok: true, receiptNo: 'DIRECT-RECEIPT' })
    expect(enrollments.get('student-1:program-1')?.status).toBe('ACTIVE')
    expect(rulesSnapshots.size).toBe(1)
    expect(semesterStates.size).toBe(2)
    await markInvoicePaid('DIRECT-PAID', 'CASH')
    expect(rulesSnapshots.size).toBe(1)
    expect(semesterStates.size).toBe(2)
    expect(finalRegistrationEmails).toHaveLength(1)
  })
})

describe('new academic enrollment lifecycle', () => {
  test('full tuition settlement stores ENROLLMENT snapshot and both semester states', async () => {
    seedAcademicAdmission('UNPAID')
    const paid = await markInvoicePaid('INV-TUITION', 'CARD', { actor: { id: 'admin-1', name: 'Admin' } })
    expect(paid.ok).toBe(true)
    // Both the new human-policy check and the original supervisor derivation must run.
    expect(programLearningPlanFindUniqueCalls).toBe(2)
    expect(programLearningPlanSelections).toContainEqual({ teachingMode: true, startPolicy: true })
    expect(programLearningPlanSelections.some(select => select?.supervisorId === true && select?.status === true)).toBe(true)
    const enrollment = enrollments.get('student-1:program-1')
    expect(enrollment?.status).toBe('ACTIVE')
    expect(rulesSnapshots.get(enrollment!.id)?.basis).toBe('ENROLLMENT')
    expect(semesterStates.has(`${enrollment!.id}:1`)).toBe(true)
    expect(semesterStates.has(`${enrollment!.id}:2`)).toBe(true)
    expect(await hasLifecycleFootprint(db, enrollment!.id)).toBe(true)
    const gate = await progressionGate(db, {
      id: enrollment!.id, userId: 'student-1', programId: 'program-1',
    }, 2, 'DIPLOMA')
    expect(gate.open).toBe(false)
    expect(gate.reasons.join(' ')).toContain('غير معتمدة')
  })

  test('original tuition cannot settle after a recorded installment, including old webhook attempts', async () => {
    seedAcademicAdmission('UNPAID')
    payments.set('installment', {
      id: 'installment', invoiceNo: 'INV-INSTALLMENT', admissionId: 'admission-1',
      userId: 'student-1', status: 'PAID', purpose: 'TUITION_INSTALLMENT',
      description: 'الدفعة الأولى', amount: 80, amountCents: 8000, receiptNo: 'EXISTING',
    })
    for (const opts of [{ actor: { name: 'Admin' } }, { viaWebhook: true }]) {
      const result = await markInvoicePaid('INV-TUITION', 'CARD', opts)
      expect(result).toMatchObject({ ok: false, code: 'TUITION_REFERENCE_ONLY' })
      expect(payments.get('tuition')?.status).toBe('UNPAID')
      expect(payments.get('tuition')?.receiptNo).toBeUndefined()
      expect(payments.get('installment')?.receiptNo).toBe('EXISTING')
      expect(receiptSequence).toBe(0)
      expect(enrollments.size).toBe(0)
    }
  })

  test('approval only and pending installment also block full settlement; other admission unaffected', async () => {
    seedAcademicAdmission('UNPAID')
    tuitionPlan = { appealStatus: 'APPROVED' }
    expect(await markInvoicePaid('INV-TUITION', 'CARD')).toMatchObject({ ok: false, code: 'TUITION_REFERENCE_ONLY' })
    tuitionPlan = null
    payments.set('installment', { id: 'installment', invoiceNo: 'INV-INSTALLMENT', admissionId: 'admission-1', status: 'UNPAID', purpose: 'TUITION_INSTALLMENT', amount: 80 })
    expect(await markInvoicePaid('INV-TUITION', 'CARD')).toMatchObject({ ok: false, code: 'TUITION_REFERENCE_ONLY' })
    payments.get('installment')!.admissionId = 'different-admission'
    expect((await markInvoicePaid('INV-TUITION', 'CARD')).ok).toBe(true)
  })

  test('locked re-read sees a competing installment before the receipt allocation', async () => {
    seedAcademicAdmission('UNPAID')
    beforeTransactionHook = () => payments.set('competing', {
      id: 'competing', invoiceNo: 'INV-COMPETING', admissionId: 'admission-1', purpose: 'TUITION_INSTALLMENT',
      status: 'PAID', amount: 80, amountCents: 8000, receiptNo: 'KEEP',
    })
    expect(await markInvoicePaid('INV-TUITION', 'CARD')).toMatchObject({ ok: false, code: 'TUITION_REFERENCE_ONLY' })
    expect(rawQueries.some(sql => sql.includes('FROM "AdmissionApplication"') && sql.includes('FOR UPDATE'))).toBe(true)
    expect(payments.get('tuition')?.status).toBe('UNPAID')
    expect(receiptSequence).toBe(0)
  })

  test('busy admission NOWAIT retries whole transaction before allocation, then settles once', async () => {
    seedAcademicAdmission('UNPAID')
    admissionNowaitBusy = 1
    const result = await markInvoicePaid('INV-TUITION', 'CARD')
    expect(result.ok).toBe(true)
    expect(rawQueries.filter(sql => sql.includes('FROM "AdmissionApplication"') && sql.includes('NOWAIT'))).toHaveLength(2)
    expect(receiptSequence).toBe(1)
    expect(payments.get('tuition')?.status).toBe('PAID')
  })

  test('busy admission exhaustion is explicit, cannot mint a receipt or trigger effects', async () => {
    seedAcademicAdmission('UNPAID')
    admissionNowaitBusy = 8
    expect(await markInvoicePaid('INV-TUITION', 'CARD')).toMatchObject({ ok: false, code: 'TUITION_COLLECTION_BUSY' })
    expect(rawQueries.filter(sql => sql.includes('FROM "AdmissionApplication"') && sql.includes('NOWAIT'))).toHaveLength(8)
    expect(receiptSequence).toBe(0)
    expect(payments.get('tuition')?.status).toBe('UNPAID')
    expect(enrollments.size).toBe(0)
  })

  test('stale installment exceeding actual remaining balance is refused without receipt', async () => {
    seedAcademicAdmission('UNPAID')
    payments.set('settled', { id: 'settled', invoiceNo: 'INV-FIRST', admissionId: 'admission-1', purpose: 'TUITION_INSTALLMENT', status: 'PAID', amount: 100, amountCents: 10000, receiptNo: 'KEEP' })
    payments.set('stale', { id: 'stale', invoiceNo: 'INV-STALE', admissionId: 'admission-1', purpose: 'TUITION_INSTALLMENT', status: 'UNPAID', amount: 300, amountCents: 30000 })
    const result = await markInvoicePaid('INV-STALE', 'CARD')
    expect(result).toMatchObject({ ok: false, code: 'TUITION_INSTALLMENT_BALANCE_CHANGED' })
    expect(payments.get('stale')?.status).toBe('UNPAID')
    expect(payments.get('settled')?.receiptNo).toBe('KEEP')
    expect(receiptSequence).toBe(0)
  })

  test('approved installment activation stores the same frozen lifecycle', async () => {
    seedAcademicAdmission('UNPAID')
    payments.set('installment', {
      id: 'installment', invoiceNo: 'INV-INSTALLMENT', admissionId: 'admission-1',
      userId: 'student-1', status: 'UNPAID', purpose: 'TUITION_INSTALLMENT',
      description: 'الدفعة الأولى', amount: 100, amountCents: 10_000,
      payerName: 'Student', payerEmail: 'student@example.test',
    })
    tuitionPlan = { appealStatus: 'APPROVED', approvedInitialAmount: 100, paidTuition: 100 }
    const paid = await markInvoicePaid('INV-INSTALLMENT', 'CARD', { actor: { id: 'admin-1', name: 'Admin' } })
    expect(paid.ok).toBe(true)
    const enrollment = enrollments.get('student-1:program-1')
    expect(rulesSnapshots.get(enrollment!.id)?.basis).toBe('ENROLLMENT')
    expect(semesterStates.has(`${enrollment!.id}:2`)).toBe(true)
  })

  test('actual installment settlement on recovered waiting keeps receipt but never activates or restarts study', async () => {
    seedAcademicAdmission('UNPAID')
    const existing = { id: 'recovered-enrollment', userId: 'student-1', programId: 'program-1', admissionId: 'admission-1',
      status: 'WAITING_HUMAN_COHORT', studyMode: 'HUMAN_LECTURER', academicStartedAt: null, createdAt: new Date('2026-11-01'), extensionDays: 0 }
    enrollments.set('student-1:program-1', { ...existing })
    Object.assign(admissions.get('admission-1')!, { studyModeChoice: 'HUMAN_LECTURER', learningWaitingRegistration: { admissionId: 'admission-1', userId: 'student-1', programId: 'program-1', activatedAt: null, releasedAt: null } })
    payments.set('installment', {
      id: 'installment', invoiceNo: 'INV-INSTALLMENT', admissionId: 'admission-1', userId: 'student-1',
      purpose: 'TUITION_INSTALLMENT', status: 'UNPAID', amount: 80, amountCents: 8000, description: 'Synthetic installment',
    })
    tuitionPlan = { appealStatus: 'APPROVED', approvedInitialAmount: 80, paidTuition: 80 }
    const result = await markInvoicePaid('INV-INSTALLMENT', 'DIRECT_PAYMENT')
    expect(result.ok).toBe(true)
    expect(payments.get('installment')).toMatchObject({ status: 'PAID', receiptNo: result.receiptNo })
    expect(receiptEmails).toHaveLength(1)
    expect(finalRegistrationEmails).toHaveLength(0)
    expect(enrollments.get('student-1:program-1')).toEqual(existing)
    expect(admissions.get('admission-1')?.status).toBe('AWAITING_TUITION')
    expect(rulesSnapshots.size).toBe(0)
    expect(semesterStates.size).toBe(0)
    expect(payments.get('tuition')?.status).toBe('UNPAID')
  })

  test('installment linked only to exact recovered enrollment settles on the admission ledger without backfilling receipt', async () => {
    seedAcademicAdmission('UNPAID')
    enrollments.set('student-1:program-1', { id: 'enr-only', userId: 'student-1', programId: 'program-1', admissionId: 'admission-1',
      status: 'WAITING_HUMAN_COHORT', studyMode: 'HUMAN_LECTURER', academicStartedAt: null, createdAt: new Date('2026-11-01'), extensionDays: 0 })
    Object.assign(admissions.get('admission-1')!, { studyModeChoice: 'HUMAN_LECTURER', learningWaitingRegistration: { admissionId: 'admission-1', userId: 'student-1', programId: 'program-1', activatedAt: null, releasedAt: null } })
    payments.set('inst-only', { id: 'inst-only', invoiceNo: 'INV-ONLY', admissionId: null, enrollmentId: 'enr-only',
      userId: 'student-1', purpose: 'TUITION_INSTALLMENT', status: 'UNPAID', amount: 80, amountCents: 8000, description: 'Synthetic' })
    tuitionPlan = { appealStatus: 'APPROVED', approvedInitialAmount: 80, paidTuition: 80 }
    const result = await markInvoicePaid('INV-ONLY', 'DIRECT_PAYMENT')
    expect(result.ok).toBe(true)
    expect(payments.get('inst-only')).toMatchObject({ admissionId: null, status: 'PAID', receiptNo: result.receiptNo })
    expect(rawQueries.some(sql => sql.includes('FROM "Enrollment"') && sql.includes('NOWAIT'))).toBe(true)
    expect(rawQueries.some(sql => sql.includes('FROM "AdmissionApplication"') && sql.includes('NOWAIT'))).toBe(true)
    expect(receiptEmails).toHaveLength(1)
    expect(finalRegistrationEmails).toHaveLength(0)
    expect(enrollments.get('student-1:program-1')?.status).toBe('WAITING_HUMAN_COHORT')
    expect((await markInvoicePaid('INV-ONLY', 'DIRECT_PAYMENT')).ok).toBe(true)
    expect(receiptEmails).toHaveLength(1)
    expect(payments.get('inst-only')?.receiptNo).toBe(result.receiptNo)
  })

  test('linked-only tuition without an original invoice cannot mistake seat fee or a partial receipt for full coverage', async () => {
    seedAcademicAdmission('UNPAID')
    payments.delete('tuition')
    enrollments.set('student-1:program-1', { id: 'enr-only', userId: 'student-1', programId: 'program-1', admissionId: 'admission-1',
      status: 'WAITING_HUMAN_COHORT', studyMode: 'HUMAN_LECTURER', academicStartedAt: null, createdAt: new Date('2026-11-01'), extensionDays: 0 })
    Object.assign(admissions.get('admission-1')!, { studyModeChoice: 'HUMAN_LECTURER', learningWaitingRegistration: { admissionId: 'admission-1', userId: 'student-1', programId: 'program-1', activatedAt: null, releasedAt: null } })
    const seatOnly = await finalizeAdmissionAfterSettlement(db, 'admission-1', { source: 'PAYMENT' })
    expect(seatOnly).toMatchObject({ allSettled: false, tuitionSettled: false, finalRegistration: false })
    for (const [id, amount] of [['part-a', 80], ['part-b', 270]] as const) {
      payments.set(id, { id, invoiceNo: id, admissionId: null, enrollmentId: 'enr-only', userId: 'student-1',
        purpose: 'TUITION_INSTALLMENT', status: 'UNPAID', amount, amountCents: amount*100, description: 'Synthetic' })
      expect((await markInvoicePaid(id, 'DIRECT_PAYMENT')).ok).toBe(true)
      const result = await finalizeAdmissionAfterSettlement(db, 'admission-1', { source: 'PAYMENT' })
      expect(result?.allSettled).toBe(id === 'part-b')
    }
    expect(enrollments.get('student-1:program-1')?.status).toBe('WAITING_HUMAN_COHORT')
    expect(finalRegistrationEmails).toHaveLength(0)
    expect(receiptEmails).toHaveLength(2)
    expect(semesterStates.size).toBe(0)
  })

  test('tuition waiver activates the student with enrollment provenance and semester states', async () => {
    seedAcademicAdmission('WAIVED')
    await finalizeAdmissionAfterSettlement(db, 'admission-1', { source: 'WAIVER' })
    const enrollment = enrollments.get('student-1:program-1')
    expect(enrollment?.status).toBe('ACTIVE')
    expect(rulesSnapshots.get(enrollment!.id)?.basis).toBe('ENROLLMENT')
    expect(semesterStates.has(`${enrollment!.id}:1`)).toBe(true)
    expect(semesterStates.has(`${enrollment!.id}:2`)).toBe(true)
  })

  test('failed snapshot creation does not finalize admission; retry completes without duplicate enrollment', async () => {
    seedAcademicAdmission('UNPAID')
    snapshotWriteFails = true
    await expect(markInvoicePaid('INV-TUITION', 'CARD', { actor: { name: 'Admin' } }))
      .rejects.toThrow('snapshot database unavailable')
    expect(admissions.get('admission-1')?.status).toBe('AWAITING_TUITION')
    expect(rulesSnapshots.size).toBe(0)
    expect(enrollments.size).toBe(1)
    snapshotWriteFails = false
    const resumed = await markInvoicePaid('INV-TUITION', 'CARD', { actor: { name: 'Admin' } })
    expect(resumed.ok).toBe(true)
    expect(enrollments.size).toBe(1)
    const enrollment = enrollments.get('student-1:program-1')
    expect(rulesSnapshots.get(enrollment!.id)?.basis).toBe('ENROLLMENT')
    expect(admissions.get('admission-1')?.status).toBe('SUPERVISOR_ASSIGNED')
  })

  test('item 7 — WAIVER finalize fault at enrollment creation (after money committed) retries safely: one enrollment, one activation notice', async () => {
    seedAcademicAdmission('WAIVED')
    // المال ملتزم أصلًا في هذا الفرع (الفواتير WAIVED) والتفعيل هو الأثر
    // اللاحق وحده: العطل المحقون يضرب إنشاء الالتحاق منتصف التفعيل.
    enrollmentCreateFails = true
    await expect(finalizeAdmissionAfterSettlement(db, 'admission-1', { source: 'WAIVER' }))
      .rejects.toThrow('INJECTED_ENROLLMENT_CREATE_OUTAGE')
    // الحالة الوسيطة الآمنة: القبول لم يتقدم (بقي قبل البوابة) فترى
    // إعادة المحاولة عملها كاملًا — قبل الإصلاح كانت الحالة تتقدم هنا
    // ولا يعود الفرع يُدخل أبدًا فيضيع الالتحاق رغم التزام المال.
    expect(admissions.get('admission-1')?.status).toBe('AWAITING_TUITION')
    expect(enrollments.size).toBe(0)
    enrollmentCreateFails = false
    const retried = await finalizeAdmissionAfterSettlement(db, 'admission-1', { source: 'WAIVER' })
    expect(retried?.allSettled).toBe(true)
    expect(enrollments.size).toBe(1)
    const enrollment = enrollments.get('student-1:program-1')
    expect(enrollment?.status).toBe('ACTIVE')
    expect(rulesSnapshots.get(enrollment!.id)?.basis).toBe('ENROLLMENT')
    expect(admissions.get('admission-1')?.status).toBe('SUPERVISOR_ASSIGNED')
    // إشعار التفعيل وبريد التسجيل النهائي صدرا مرة واحدة فقط (من
    // المحاولة الناجحة) — لا تضاعف من المحاولة المعطوبة.
    expect(notifications.filter((n) => n.userId === 'student-1' && n.title === 'تم تفعيل تسجيلك بمنحة/إعفاء')).toHaveLength(1)
    expect(finalRegistrationEmails).toHaveLength(1)
    // إعادة ثالثة فوق المكتمل: لا التحاق ثانٍ ولا إشعارات جديدة.
    await finalizeAdmissionAfterSettlement(db, 'admission-1', { source: 'WAIVER' })
    expect(enrollments.size).toBe(1)
    expect(notifications.filter((n) => n.userId === 'student-1' && n.title === 'تم تفعيل تسجيلك بمنحة/إعفاء')).toHaveLength(1)
  })
})

describe('invoice settlement admission finalization', () => {
  test('waived invoice cannot be converted to paid settlement', async () => {
    payments.set('payment-waived', {
      id: 'payment-waived',
      invoiceNo: 'INV-WAIVED-1',
      admissionId: 'admission-1',
      userId: 'student-1',
      status: 'WAIVED',
      purpose: 'TUITION',
      description: 'رسوم دراسية معفاة',
      amount: 100,
      amountCents: 10_000,
    })

    const result = await markInvoicePaid('INV-WAIVED-1', 'BANK_TRANSFER', { actor: { id: 'admin-1', name: 'Admin' } })

    expect(result.ok).toBe(false)
    expect(result.error).toContain('فاتورة معفاة')
    expect(payments.get('payment-waived')?.status).toBe('WAIVED')
    expect(receiptEmails).toHaveLength(0)
    expect(notifications).toHaveLength(0)
  })

  test('normal admission payment finalizes once and emits one payment notification', async () => {
    users.set('student-1', { id: 'student-1', email: 'student@example.test', name: 'Student', role: 'STUDENT' })
    admissions.set('admission-1', {
      id: 'admission-1',
      userId: 'student-1',
      email: 'student@example.test',
      fullName: 'Student One',
      country: 'PS',
      reference: 'APP-1',
      program: 'برنامج اختبار',
      programId: 'program-1',
      status: 'UNDER_REVIEW',
      supervisorId: null,
    })
    payments.set('payment-1', {
      id: 'payment-1',
      invoiceNo: 'INV-PAY-1',
      admissionId: 'admission-1',
      userId: 'student-1',
      status: 'UNPAID',
      purpose: 'APPLICATION_FEE',
      description: 'رسوم تقديم',
      amount: 30,
      amountCents: 3_000,
      payerName: 'Student One',
      payerEmail: 'student@example.test',
    })

    const result = await markInvoicePaid('INV-PAY-1', 'CARD', { actor: { id: 'admin-1', name: 'Admin' } })

    expect(result.ok).toBe(true)
    expect(result.receiptNo).toBe('RCPT-1')
    expect(admissionFindUniqueCalls).toBe(1)
    expect(notifications).toHaveLength(1)
    expect(notifications[0]).toMatchObject({
      userId: 'student-1',
      type: 'PAYMENT',
      title: 'تم استلام دفعتك بنجاح',
    })
    expect(receiptEmails).toHaveLength(1)
    expect(admissions.get('admission-1')?.status).toBe('UNDER_REVIEW')
    expect(payments.get('payment-1')?.status).toBe('PAID')
  })
})

function patchRequest(url: string, body: Record<string, any>) {
  return new NextRequest(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function seedWaiverAdmission() {
  users.set('student-1', { id: 'student-1', email: 'student@example.test', name: 'Student', role: 'STUDENT' })
  admissions.set('admission-1', {
    id: 'admission-1', userId: 'student-1', email: 'student@example.test',
    fullName: 'Student', country: 'PS', reference: 'APP-WAIVER',
    program: 'دبلوم تجريبي', programId: 'program-1', status: 'AWAITING_TUITION',
    supervisorId: null, approvedAt: new Date(), scholarshipFull: false,
  })
}

describe('waiver approval atomicity and expiry (audit fixes 1 + 4)', () => {
  test('approving an organized tuition grant settles financially and marks the reserved seat approved', async () => {
    seedWaiverAdmission()
    const policyId = 'organized-policy-1'
    scholarshipDefinitions.set(policyId, {
      id: policyId, title: 'منحة تخصصية', scope: 'PROGRAM', coverage: 'TUITION',
      valueMode: 'AMOUNT', value: 10000, reason: 'قرار لجنة المنح',
      active: true, createdAt: new Date(), startsAt: null, endsAt: null,
      programs: [{ programId: 'program-1' }], operations: [],
    })
    scholarshipOperations.set('organized-op-1', {
      id: 'organized-op-1', definitionId: policyId, userId: 'student-1',
      admissionId: 'admission-1', programId: 'program-1',
      status: 'ISSUED', expectedCodes: 1, expectedCents: 10000,
    })
    scholarshipLinks.set('organized-link-1', {
      id: 'organized-link-1', waiverCodeId: 'organized-waiver-1',
      operationId: 'organized-op-1', definitionId: policyId,
      paymentId: 'tuition', userId: 'student-1', admissionId: 'admission-1',
      programId: 'program-1', baseCents: 35000, grantCents: 10000,
    })
    payments.set('tuition', {
      id: 'tuition', invoiceNo: 'INV-TUIT-ORG', admissionId: 'admission-1',
      userId: 'student-1', status: 'UNPAID', purpose: 'TUITION',
      description: 'رسوم الدراسة', amount: 350, amountCents: 35000,
      admission: { id: 'admission-1', userId: 'student-1', programId: 'program-1' },
    })
    waiverCodes.push({
      id: 'organized-waiver-1', paymentId: 'tuition', status: 'VERIFIED',
      waiverType: 'PARTIAL_TUITION', requestedAmountCents: 10000,
      reason: 'قرار لجنة المنح [GRANT:organized-policy-1]', codePreview: '••••-1122',
      expiresAt: new Date(Date.now() + 60000), approvedById: null,
    })
    const response = await waiversRoutePATCH(patchRequest('http://localhost/api/admin/payments/waivers', {
      action: 'APPROVE', waiverId: 'organized-waiver-1',
    }))
    expect(response.status).toBe(200)
    expect((await response.json()).organizationWarning).toBeUndefined()
    expect(waiverCodes.find((w) => w.id === 'organized-waiver-1')?.status).toBe('APPROVED')
    expect(payments.get('tuition')?.waivedAmountCents).toBe(10000)
    expect(scholarshipOperations.get('organized-op-1')?.status).toBe('APPROVED')
  })

  test('expired VERIFIED code cannot be approved and stays VERIFIED', async () => {
    seedWaiverAdmission()
    payments.set('tuition', {
      id: 'tuition', invoiceNo: 'INV-TUIT-EXP', admissionId: 'admission-1', userId: 'student-1',
      status: 'UNPAID', purpose: 'TUITION', description: 'رسوم الدراسة', amount: 350, amountCents: 35_000,
    })
    waiverCodes.push({
      id: 'wv-expired', paymentId: 'tuition', status: 'VERIFIED', waiverType: 'FULL_SCHOLARSHIP',
      requestedAmountCents: null, reason: 'منحة كاملة', codePreview: '••••-2222',
      expiresAt: new Date(Date.now() - 60_000), approvedById: null,
    })

    await expect(approvePaymentWaiver({ waiverId: 'wv-expired', actor: { id: 'admin-1', name: 'Admin' } }))
      .rejects.toThrow('انتهت صلاحية كود الإعفاء')
    expect(waiverCodes.find((w) => w.id === 'wv-expired')?.status).toBe('VERIFIED')
    expect(payments.get('tuition')?.status).toBe('UNPAID')
    expect(payments.get('tuition')?.waivedAmountCents || 0).toBe(0)
  })

  test('approval refuses a freshly PAID invoice and the code is NOT left APPROVED', async () => {
    seedWaiverAdmission()
    payments.set('tuition', {
      id: 'tuition', invoiceNo: 'INV-TUIT-PAID', admissionId: 'admission-1', userId: 'student-1',
      status: 'PAID', purpose: 'TUITION', description: 'رسوم الدراسة', amount: 350, amountCents: 35_000,
    })
    waiverCodes.push({
      id: 'wv-paid', paymentId: 'tuition', status: 'VERIFIED', waiverType: 'FULL_SCHOLARSHIP',
      requestedAmountCents: null, reason: 'منحة كاملة', codePreview: '••••-3333',
      expiresAt: new Date(Date.now() + 60_000), approvedById: null,
    })

    await expect(approvePaymentWaiver({ waiverId: 'wv-paid', actor: { id: 'admin-1', name: 'Admin' } }))
      .rejects.toThrow('لا يمكن إعفاء فاتورة مسددة فعلياً')
    // قبل الإصلاح كان قلب الكود يلتزم في معاملة منفصلة فيبقى APPROVED بلا آثار.
    expect(waiverCodes.find((w) => w.id === 'wv-paid')?.status).toBe('VERIFIED')
    expect(payments.get('tuition')?.status).toBe('PAID')
  })

  test('partial tuition approval applies amounts and code flip together', async () => {
    seedWaiverAdmission()
    payments.set('tuition', {
      id: 'tuition', invoiceNo: 'INV-TUIT-PART', admissionId: 'admission-1', userId: 'student-1',
      status: 'UNPAID', purpose: 'TUITION', description: 'رسوم الدراسة', amount: 350, amountCents: 35_000,
    })
    waiverCodes.push({
      id: 'wv-part', paymentId: 'tuition', status: 'VERIFIED', waiverType: 'PARTIAL_TUITION',
      requestedAmountCents: 10_000, reason: 'إعفاء جزئي موثق', codePreview: '••••-4444',
      expiresAt: new Date(Date.now() + 60_000), approvedById: null,
    })

    const updated = await approvePaymentWaiver({ waiverId: 'wv-part', actor: { id: 'admin-1', name: 'Admin' } })
    expect(updated.status).toBe('UNPAID')
    expect(updated.amountCents).toBe(25_000)
    expect(updated.waivedAmountCents).toBe(10_000)
    expect(updated.waiverStatus).toBe('APPROVED')
    expect(waiverCodes.find((w) => w.id === 'wv-part')?.status).toBe('APPROVED')
    expect(audits.map((a) => a.action)).toContain('PAYMENT_WAIVER_APPROVED')
    expect(admissions.get('admission-1')?.status).toBe('AWAITING_TUITION')
    expect(enrollments.size).toBe(0)
  })

  test('application-fee partial approval creates the tuition invoice via the retrying helper and activates (fix 7)', async () => {
    seedWaiverAdmission()
    payments.set('fee', {
      id: 'fee', invoiceNo: 'INV-FEE-PART', admissionId: 'admission-1', userId: 'student-1',
      status: 'UNPAID', purpose: 'APPLICATION_FEE', description: 'رسوم تقديم', amount: 30, amountCents: 3_000,
    })
    waiverCodes.push({
      id: 'wv-fee', paymentId: 'fee', status: 'VERIFIED', waiverType: 'PARTIAL_TUITION',
      requestedAmountCents: 38_000, reason: 'إعفاء يغطي التقديم والدراسة', codePreview: '••••-5555',
      expiresAt: new Date(Date.now() + 60_000), approvedById: null,
    })

    const updated = await approvePaymentWaiver({ waiverId: 'wv-fee', actor: { id: 'admin-1', name: 'Admin' } })
    expect(updated.status).toBe('WAIVED')
    expect(updated.waiverStatus).toBe('PROGRAM_APPLIED')
    const tuition = [...payments.values()].find((p) => p.purpose === 'TUITION')
    expect(tuition).toBeTruthy()
    if (!tuition) throw new Error('Expected tuition invoice from approved application-fee waiver')
    // رقم الفاتورة جاء من nextInvoiceNo عبر createPaymentWithInvoiceNo
    // (ترقيم هذا الحarness التجريبي: INV-<عدد الفواتير + 1>).
    expect(tuition.invoiceNo).toBe('INV-2')
    expect(tuition.status).toBe('WAIVED')
    expect(tuition.amountCents).toBe(0)
    expect(tuition.waivedAmountCents).toBe(35_000)
    const enrollment = enrollments.get('student-1:program-1')
    expect(enrollment?.status).toBe('ACTIVE')
    expect(admissions.get('admission-1')?.status).toBe('SUPERVISOR_ASSIGNED')
  })
  test('a tuition invoice P2002 rolls back then retries the entire waiver-approval transaction', async () => {
    seedWaiverAdmission()
    payments.set('fee', {
      id: 'fee', invoiceNo: 'INV-FEE-RACE', admissionId: 'admission-1', userId: 'student-1',
      status: 'UNPAID', purpose: 'APPLICATION_FEE', description: 'رسوم تقديم', amount: 30, amountCents: 3_000,
    })
    waiverCodes.push({
      id: 'wv-race', paymentId: 'fee', status: 'VERIFIED', waiverType: 'PARTIAL_TUITION',
      requestedAmountCents: 38_000, reason: 'إعفاء يغطي التقديم والدراسة', codePreview: '••••-5555',
      expiresAt: new Date(Date.now() + 60_000), approvedById: null,
    })
    tuitionInvoiceCollisionOnce = true
    const updated = await approvePaymentWaiver({ waiverId: 'wv-race', actor: { id: 'admin-1', name: 'Admin' } })
    expect(tuitionInvoiceCollisionOnce).toBe(false)
    expect(transactionCalls).toBeGreaterThanOrEqual(2)
    expect(updated.status).toBe('WAIVED')
    expect(waiverCodes.find((w) => w.id === 'wv-race')?.status).toBe('APPROVED')
    expect([...payments.values()].filter((p) => p.purpose === 'TUITION')).toHaveLength(1)
    expect(audits.filter((a) => a.action === 'PAYMENT_WAIVER_APPROVED')).toHaveLength(1)
  })
})

describe('accreditation certificate serial collision retry (audit fix 6)', () => {
  test('a concurrent serial winner makes the first create collide; settlement retries with the next serial', async () => {
    agentApplications.set('agent-1', {
      id: 'agent-1', status: 'APPROVED', kind: 'ACCREDITATION', accreditationType: 'TRAINER',
      orgName: 'Test Org', repName: 'Rep', email: '', country: 'PS', certificates: [],
    })
    payments.set('acc-pay', {
      id: 'acc-pay', invoiceNo: 'INV-ACC-1', status: 'UNPAID', purpose: 'ACCREDITATION',
      agentId: 'agent-1', description: 'رسوم اعتماد', amount: 200, amountCents: 20_000,
      payerName: 'Rep', payerEmail: '',
    })
    const year = new Date().getFullYear()
    certPhantomSerial = `AACT-C-${year}-00001`

    const result = await markInvoicePaid('INV-ACC-1', 'BANK_TRANSFER', { actor: { id: 'admin-1', name: 'Admin' } })
    expect(result.ok).toBe(true)
    expect(payments.get('acc-pay')?.status).toBe('PAID')
    expect(certificates).toHaveLength(2)
    expect(certificates[0].serial).toBe(`AACT-C-${year}-00001`)
    expect(certificates[1].serial).toBe(`AACT-C-${year}-00002`)
    expect(certificates[1].agentId).toBe('agent-1')
  })
})

describe('waiver cancel reversal (audit fix 2)', () => {
  function seedFullScholarshipActivation() {
    seedWaiverAdmission()
    const admission = admissions.get('admission-1')!
    admission.status = 'THESIS'
    admission.supervisorId = 'sup-1'
    admission.scholarshipFull = true
    payments.set('fee', {
      id: 'fee', invoiceNo: 'INV-FEE-FULL', admissionId: 'admission-1', userId: 'student-1',
      status: 'WAIVED', purpose: 'APPLICATION_FEE', description: 'رسوم تقديم',
      amount: 0, amountCents: 0, originalAmount: 30, originalAmountCents: 3_000,
      waivedAmount: 30, waivedAmountCents: 3_000, waiverType: 'FULL_SCHOLARSHIP',
      waiverStatus: 'APPROVED', waiverReason: 'منحة كاملة معتمدة', waiverApprovedById: 'admin-1',
      receiptNo: 'RCPT-FEE', method: 'WAIVER', paidAt: new Date(),
    })
    payments.set('tuition', {
      id: 'tuition', invoiceNo: 'INV-TUIT-FULL', admissionId: 'admission-1', userId: 'student-1',
      status: 'WAIVED', purpose: 'TUITION', description: 'رسوم الدراسة',
      amount: 0, amountCents: 0, originalAmount: 350, originalAmountCents: 35_000,
      waivedAmount: 350, waivedAmountCents: 35_000, waiverType: 'FULL_SCHOLARSHIP',
      waiverStatus: 'APPROVED', waiverReason: 'منحة كاملة معتمدة', waiverApprovedById: 'admin-1',
      receiptNo: 'RCPT-TUIT', method: 'WAIVER', paidAt: new Date(),
    })
    waiverCodes.push({
      id: 'wv-full', paymentId: 'tuition', status: 'APPROVED', waiverType: 'FULL_SCHOLARSHIP',
      requestedAmountCents: null, reason: 'منحة كاملة معتمدة', codePreview: '••••-9999',
      expiresAt: new Date(Date.now() + 60_000), approvedById: 'admin-1',
    })
    enrollments.set('student-1:program-1', {
      id: 'enr-1', userId: 'student-1', programId: 'program-1', status: 'ACTIVE',
      completedUnits: '[]', finalScore: null, certificateNo: null, createdAt: new Date(), extensionDays: 0,
    })
  }

  function seedOrganizedFullGrant() {
    seedFullScholarshipActivation()
    const reason = 'منحة كاملة معتمدة [GRANT:organized-policy-1]'
    for (const paymentId of ['fee', 'tuition']) {
      payments.get(paymentId)!.waiverReason = reason
    }
    waiverCodes.find((code) => code.id === 'wv-full')!.reason = reason
    scholarshipOperations.set('grant-operation-1', {
      id: 'grant-operation-1', definitionId: 'organized-policy-1',
      userId: 'student-1', admissionId: 'admission-1', programId: 'program-1',
      status: 'APPROVED', expectedCodes: 1, expectedCents: 35000,
    })
    scholarshipLinks.set('grant-link-1', {
      id: 'grant-link-1', operationId: 'grant-operation-1',
      waiverCodeId: 'wv-full', paymentId: 'tuition', definitionId: 'organized-policy-1',
      userId: 'student-1', admissionId: 'admission-1', programId: 'program-1',
      baseCents: 35000, grantCents: 35000,
    })
  }

  test('successful organized grant cancellation releases the seat with the financial reversal', async () => {
    seedOrganizedFullGrant()
    const res = await waiversRoutePATCH(patchRequest('http://localhost/api/admin/payments/waivers', {
      action: 'CANCEL', waiverId: 'wv-full',
    }))
    expect(res.status).toBe(200)
    expect(scholarshipOperations.get('grant-operation-1')?.status).toBe('CANCELLED')
    expect(enrollments.get('student-1:program-1')?.status).toBe('PENDING_PAYMENT')
    expect(payments.get('tuition')?.status).toBe('UNPAID')
  })

  test('cancelling one pending grouped code keeps the remaining code and campaign seat reserved', async () => {
    const reason = 'Grouped grant [GRANT:group-policy-1]'
    for (const suffix of ['a', 'b']) {
      const id = 'group-payment-' + suffix
      payments.set(id, {
        id, userId: 'student-1', status: 'UNPAID', purpose: 'TUITION',
        amount: 100, amountCents: 10000, waiverStatus: 'REQUESTED',
      })
      waiverCodes.push({
        id: 'group-code-' + suffix, paymentId: id, status: 'ISSUED',
        waiverType: 'PARTIAL_TUITION', reason, codePreview: '••••-0001',
      })
      scholarshipLinks.set('group-link-' + suffix, {
        id: 'group-link-' + suffix, operationId: 'group-operation',
        definitionId: 'group-policy-1', waiverCodeId: 'group-code-' + suffix,
        paymentId: id, userId: 'student-1', admissionId: 'admission-1',
        programId: 'program-1', baseCents: 10000, grantCents: 5000,
      })
    }
    scholarshipOperations.set('group-operation', {
      id: 'group-operation', definitionId: 'group-policy-1',
      userId: 'student-1', admissionId: 'admission-1', programId: 'program-1',
      status: 'ISSUED', expectedCodes: 2, expectedCents: 10000,
    })
    const res = await waiversRoutePATCH(patchRequest('http://localhost/api/admin/payments/waivers', {
      action: 'CANCEL', waiverId: 'group-code-a',
    }))
    expect(res.status).toBe(200)
    expect(waiverCodes.find((code) => code.id === 'group-code-a')?.status).toBe('CANCELLED')
    expect(waiverCodes.find((code) => code.id === 'group-code-b')?.status).toBe('ISSUED')
    expect(scholarshipOperations.get('group-operation')?.status).toBe('ISSUED')
  })

  test('unsafe organized cancellation keeps both enrollment and campaign seat reserved', async () => {
    seedOrganizedFullGrant()
    payments.set('paid-installment', {
      id: 'paid-installment', admissionId: 'admission-1', userId: 'student-1',
      purpose: 'TUITION_INSTALLMENT', status: 'PAID', amount: 40, amountCents: 4000,
    })
    const res = await waiversRoutePATCH(patchRequest('http://localhost/api/admin/payments/waivers', {
      action: 'CANCEL', waiverId: 'wv-full',
    }))
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('WAIVER_CANCEL_UNSAFE')
    expect(scholarshipOperations.get('grant-operation-1')?.status).toBe('APPROVED')
    expect(enrollments.get('student-1:program-1')?.status).toBe('ACTIVE')
    expect(payments.get('tuition')?.status).toBe('WAIVED')
  })

  function linkFullScholarshipOperation() {
    const reason = 'منحة كاملة معتمدة [GRANT:grant-policy-1]'
    waiverCodes.find((item) => item.id === 'wv-full')!.reason = reason
    payments.get('tuition')!.waiverReason = reason
    payments.get('fee')!.waiverReason = reason
    scholarshipOperations.set('grant-operation-1', {
      id: 'grant-operation-1', definitionId: 'grant-policy-1',
      userId: 'student-1', admissionId: 'admission-1', programId: 'program-1',
      status: 'APPROVED', expectedCodes: 1, expectedCents: 35000,
    })
    scholarshipLinks.set('grant-link-1', {
      id: 'grant-link-1', definitionId: 'grant-policy-1',
      operationId: 'grant-operation-1', waiverCodeId: 'wv-full',
      paymentId: 'tuition', userId: 'student-1', admissionId: 'admission-1',
      programId: 'program-1', baseCents: 35000, grantCents: 35000,
    })
  }

  test('cancelling an approved organized scholarship reverses tuition and frees its seat in one transaction', async () => {
    seedFullScholarshipActivation()
    linkFullScholarshipOperation()
    const result = await waiversRoutePATCH(patchRequest('http://localhost/api/admin/payments/waivers', {
      action: 'CANCEL', waiverId: 'wv-full',
    }))
    expect(result.status).toBe(200)
    expect(scholarshipOperations.get('grant-operation-1')?.status).toBe('CANCELLED')
    expect(waiverCodes.find((w) => w.id === 'wv-full')?.status).toBe('CANCELLED')
    expect(payments.get('tuition')?.status).toBe('UNPAID')
    expect(enrollments.get('student-1:program-1')?.status).toBe('PENDING_PAYMENT')
  })

  test('unsafe organized scholarship reversal keeps the seat and academic access unchanged', async () => {
    seedFullScholarshipActivation()
    linkFullScholarshipOperation()
    payments.set('paid-tuition', {
      id: 'paid-tuition', userId: 'student-1', admissionId: 'admission-1',
      status: 'PAID', purpose: 'TUITION_INSTALLMENT', amount: 50, amountCents: 5000,
    })
    const result = await waiversRoutePATCH(patchRequest('http://localhost/api/admin/payments/waivers', {
      action: 'CANCEL', waiverId: 'wv-full',
    }))
    expect(result.status).toBe(409)
    expect((await result.json()).code).toBe('WAIVER_CANCEL_UNSAFE')
    expect(scholarshipOperations.get('grant-operation-1')?.status).toBe('APPROVED')
    expect(waiverCodes.find((w) => w.id === 'wv-full')?.status).toBe('APPROVED')
    expect(enrollments.get('student-1:program-1')?.status).toBe('ACTIVE')
  })

  test('safe cancel restores both invoices, the admission stage and the enrollment', async () => {
    seedFullScholarshipActivation()
    const res = await waiversRoutePATCH(patchRequest('http://localhost/api/admin/payments/waivers', { action: 'CANCEL', waiverId: 'wv-full' }))
    expect(res.status).toBe(200)
    const tuition = payments.get('tuition')!
    expect(tuition.status).toBe('UNPAID')
    expect(tuition.amountCents).toBe(35_000)
    expect(tuition.waivedAmountCents).toBe(0)
    expect(tuition.receiptNo).toBe(null)
    const fee = payments.get('fee')!
    expect(fee.status).toBe('UNPAID')
    expect(fee.amountCents).toBe(3_000)
    expect(fee.waivedAmountCents).toBe(0)
    expect(admissions.get('admission-1')?.status).toBe('AWAITING_TUITION')
    expect(admissions.get('admission-1')?.scholarshipFull).toBe(false)
    expect(enrollments.get('student-1:program-1')?.status).toBe('PENDING_PAYMENT')
    expect(waiverCodes.find((w) => w.id === 'wv-full')?.status).toBe('CANCELLED')
  })

  test('revoking a tuition grant keeps the separately paid application fee and blocks enrollment immediately', async () => {
    seedFullScholarshipActivation()
    Object.assign(payments.get('fee')!, {
      status: 'PAID',
      amount: 30,
      amountCents: 3_000,
      waivedAmount: 0,
      waivedAmountCents: 0,
      waiverType: null,
      waiverStatus: null,
      waiverReason: null,
      waiverApprovedById: null,
      receiptNo: 'RCPT-CASH-APPLICATION',
      method: 'BANK_TRANSFER',
    })
    const response = await waiversRoutePATCH(patchRequest('http://localhost/api/admin/payments/waivers', {
      action: 'CANCEL', waiverId: 'wv-full',
    }))
    expect(response.status).toBe(200)
    expect(payments.get('fee')?.status).toBe('PAID')
    expect(payments.get('fee')?.amountCents).toBe(3_000)
    expect(payments.get('fee')?.receiptNo).toBe('RCPT-CASH-APPLICATION')
    expect(payments.get('fee')?.method).toBe('BANK_TRANSFER')
    expect(payments.get('tuition')?.status).toBe('UNPAID')
    expect(payments.get('tuition')?.amountCents).toBe(35_000)
    expect(admissions.get('admission-1')?.scholarshipFull).toBe(false)
    expect(enrollments.get('student-1:program-1')?.status).toBe('PENDING_PAYMENT')
  })

  test('cancel refused with 409 when another invoice was really paid', async () => {
    seedFullScholarshipActivation()
    payments.set('inst', {
      id: 'inst', invoiceNo: 'INV-INST-1', admissionId: 'admission-1', userId: 'student-1',
      status: 'PAID', purpose: 'TUITION_INSTALLMENT', description: 'دفعة', amount: 100, amountCents: 10_000,
    })
    const res = await waiversRoutePATCH(patchRequest('http://localhost/api/admin/payments/waivers', { action: 'CANCEL', waiverId: 'wv-full' }))
    const body = await res.json()
    expect(res.status).toBe(409)
    expect(body.code).toBe('WAIVER_CANCEL_UNSAFE')
    expect(waiverCodes.find((w) => w.id === 'wv-full')?.status).toBe('APPROVED')
    expect(payments.get('tuition')?.status).toBe('WAIVED')
    expect(enrollments.get('student-1:program-1')?.status).toBe('ACTIVE')
    expect(admissions.get('admission-1')?.status).toBe('THESIS')
  })

  test('academic attempts in another program do not block safe scholarship cancellation', async () => {
    seedFullScholarshipActivation()
    examAttempts.push({ id: 'attempt-other', userId: 'student-1', programId: 'program-2' })
    const res = await waiversRoutePATCH(patchRequest('http://localhost/api/admin/payments/waivers', { action: 'CANCEL', waiverId: 'wv-full' }))
    expect(res.status).toBe(200)
    expect(enrollments.get('student-1:program-1')?.status).toBe('PENDING_PAYMENT')
    expect(payments.get('tuition')?.status).toBe('UNPAID')
  })

  test('academic attempts in the affected program still refuse cancellation without touching grades', async () => {
    seedFullScholarshipActivation()
    examAttempts.push({ id: 'attempt-current', userId: 'student-1', programId: 'program-1' })
    const res = await waiversRoutePATCH(patchRequest('http://localhost/api/admin/payments/waivers', { action: 'CANCEL', waiverId: 'wv-full' }))
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('WAIVER_CANCEL_UNSAFE')
    expect(waiverCodes.find((w) => w.id === 'wv-full')?.status).toBe('APPROVED')
    expect(enrollments.get('student-1:program-1')?.status).toBe('ACTIVE')
  })

  test('cancel refused with 409 when the student already completed a unit', async () => {
    seedFullScholarshipActivation()
    enrollments.get('student-1:program-1')!.completedUnits = '["unit-1"]'
    const res = await waiversRoutePATCH(patchRequest('http://localhost/api/admin/payments/waivers', { action: 'CANCEL', waiverId: 'wv-full' }))
    expect(res.status).toBe(409)
    expect(waiverCodes.find((w) => w.id === 'wv-full')?.status).toBe('APPROVED')
    expect(payments.get('tuition')?.status).toBe('WAIVED')
  })

  test('cancel of an approved code without an admission keeps the plain invoice restore', async () => {
    payments.set('pay-x', {
      id: 'pay-x', invoiceNo: 'INV-X-1', status: 'WAIVED', purpose: 'ACCREDITATION',
      amount: 0, amountCents: 0, originalAmount: 200, originalAmountCents: 20_000,
      waivedAmount: 200, waivedAmountCents: 20_000, waiverType: 'FULL_SCHOLARSHIP',
      waiverStatus: 'APPROVED', waiverReason: 'منحة اعتماد', waiverApprovedById: 'admin-1',
    })
    waiverCodes.push({
      id: 'wv-x', paymentId: 'pay-x', status: 'APPROVED', waiverType: 'FULL_SCHOLARSHIP',
      requestedAmountCents: null, reason: 'منحة اعتماد', codePreview: '••••-1212',
      expiresAt: new Date(Date.now() + 60_000), approvedById: 'admin-1',
    })
    const res = await waiversRoutePATCH(patchRequest('http://localhost/api/admin/payments/waivers', { action: 'CANCEL', waiverId: 'wv-x' }))
    expect(res.status).toBe(200)
    expect(payments.get('pay-x')?.status).toBe('UNPAID')
    expect(payments.get('pay-x')?.amountCents).toBe(20_000)
    expect(waiverCodes.find((w) => w.id === 'wv-x')?.status).toBe('CANCELLED')
  })
})

describe('REFRESH_AMOUNT waiver awareness (audit fix 3)', () => {
  function seedRefreshPayment(overrides: Record<string, any> = {}) {
    payments.set('pay-refresh', {
      id: 'pay-refresh', invoiceNo: 'INV-REF-1', status: 'UNPAID', purpose: 'TUITION',
      description: 'رسوم الدراسة', amount: 250, amountCents: 25_000,
      originalAmount: 350, originalAmountCents: 35_000,
      waivedAmount: 100, waivedAmountCents: 10_000,
      waiverStatus: 'APPROVED', waiverType: 'PARTIAL_TUITION',
      admission: { programRef: { price: 400, category: 'DIPLOMA' }, program: 'دبلوم تجريبي', education: 'BACHELOR' },
      enrollment: null, agent: null, proofs: [],
      ...overrides,
    })
  }

  test('partial waiver: due = new total − waived, original moves to the new total, waiver preserved', async () => {
    seedRefreshPayment()
    const res = await paymentsRoutePATCH(patchRequest('http://localhost/api/admin/payments', { id: 'pay-refresh', action: 'REFRESH_AMOUNT', reason: 'تحديث سعر البرنامج السنوي' }))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.newAmount).toBe(300)
    const stored = payments.get('pay-refresh')!
    expect(stored.amountCents).toBe(30_000)
    expect(stored.originalAmountCents).toBe(40_000)
    expect(stored.waivedAmountCents).toBe(10_000)
  })

  test('partial waiver dry run reports the waived-aware due without writing', async () => {
    seedRefreshPayment()
    const res = await paymentsRoutePATCH(patchRequest('http://localhost/api/admin/payments', { id: 'pay-refresh', action: 'REFRESH_AMOUNT', dryRun: true }))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.newAmount).toBe(300)
    expect(body.newTotalCents).toBe(40_000)
    expect(body.waivedAmountCents).toBe(10_000)
    expect(payments.get('pay-refresh')?.amountCents).toBe(25_000)
  })

  test('full scholarship on an unpaid invoice: refresh refused', async () => {
    seedRefreshPayment({ waiverType: 'FULL_SCHOLARSHIP' })
    const res = await paymentsRoutePATCH(patchRequest('http://localhost/api/admin/payments', { id: 'pay-refresh', action: 'REFRESH_AMOUNT', reason: 'تحديث سعر البرنامج السنوي' }))
    const body = await res.json()
    expect(res.status).toBe(400)
    expect(String(body.error)).toContain('منحة كاملة')
    expect(payments.get('pay-refresh')?.amountCents).toBe(25_000)
  })

  test('plain invoice without a waiver keeps the legacy refresh behavior', async () => {
    seedRefreshPayment({ waiverStatus: null, waiverType: null, waivedAmount: null, waivedAmountCents: null, originalAmount: null, originalAmountCents: null, amount: 350, amountCents: 35_000 })
    const res = await paymentsRoutePATCH(patchRequest('http://localhost/api/admin/payments', { id: 'pay-refresh', action: 'REFRESH_AMOUNT', reason: 'تحديث سعر البرنامج السنوي' }))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.newAmount).toBe(400)
    const stored = payments.get('pay-refresh')!
    expect(stored.amountCents).toBe(40_000)
    expect(stored.originalAmountCents).toBe(null)
  })
})

describe('waiver cancel: own paid invoice guard (U15, completion-audit finding 1)', () => {
  function seedPartialWaiverPaidTuition() {
    seedWaiverAdmission()
    admissions.get('admission-1')!.status = 'SUPERVISOR_ASSIGNED'
    payments.set('tuition', {
      id: 'tuition', invoiceNo: 'INV-TUIT-U15', admissionId: 'admission-1', userId: 'student-1',
      status: 'PAID', purpose: 'TUITION', description: 'رسوم الدراسة',
      amount: 250, amountCents: 25_000, originalAmount: 350, originalAmountCents: 35_000,
      waivedAmount: 100, waivedAmountCents: 10_000, waiverType: 'PARTIAL_TUITION',
      waiverStatus: 'APPROVED', waiverReason: 'إعفاء جزئي موثق', waiverApprovedById: 'admin-1',
      receiptNo: 'RCPT-CASH-1', paidAt: new Date(), method: 'CASH',
    })
    waiverCodes.push({
      id: 'wv-u15', paymentId: 'tuition', status: 'APPROVED', waiverType: 'PARTIAL_TUITION',
      requestedAmountCents: 10_000, reason: 'إعفاء جزئي موثق', codePreview: '••••-1501',
      expiresAt: new Date(Date.now() + 60_000), approvedById: 'admin-1',
    })
    enrollments.set('student-1:program-1', {
      id: 'enr-1', userId: 'student-1', programId: 'program-1', status: 'ACTIVE',
      completedUnits: '[]', finalScore: null, certificateNo: null, createdAt: new Date(), extensionDays: 0,
    })
  }

  test('cancel refused with 409 when the student paid the remainder of a partially waived invoice', async () => {
    seedPartialWaiverPaidTuition()
    const res = await waiversRoutePATCH(patchRequest('http://localhost/api/admin/payments/waivers', { action: 'CANCEL', waiverId: 'wv-u15' }))
    const body = await res.json()
    expect(res.status).toBe(409)
    expect(body.code).toBe('WAIVER_CANCEL_UNSAFE')
    // السداد الحقيقي وإيصاله والإعفاء المعتمد كلها تبقى كما هي.
    expect(waiverCodes.find((w) => w.id === 'wv-u15')?.status).toBe('APPROVED')
    const tuition = payments.get('tuition')!
    expect(tuition.status).toBe('PAID')
    expect(tuition.receiptNo).toBe('RCPT-CASH-1')
    expect(tuition.waivedAmountCents).toBe(10_000)
    expect(tuition.amountCents).toBe(25_000)
    expect(enrollments.get('student-1:program-1')?.status).toBe('ACTIVE')
    expect(admissions.get('admission-1')?.status).toBe('SUPERVISOR_ASSIGNED')
  })

  test('cancel refused with 409 for a paid invoice even when the waiver has no admission (planner never runs)', async () => {
    payments.set('pay-y', {
      id: 'pay-y', invoiceNo: 'INV-Y-1', status: 'PAID', purpose: 'SERVICE_FEE',
      amount: 250, amountCents: 25_000, originalAmount: 350, originalAmountCents: 35_000,
      waivedAmount: 100, waivedAmountCents: 10_000, waiverType: 'PARTIAL_TUITION',
      waiverStatus: 'APPROVED', waiverReason: 'إعفاء جزئي', waiverApprovedById: 'admin-1',
      receiptNo: 'RCPT-CASH-2', paidAt: new Date(), method: 'BANK_TRANSFER',
    })
    waiverCodes.push({
      id: 'wv-y', paymentId: 'pay-y', status: 'APPROVED', waiverType: 'PARTIAL_TUITION',
      requestedAmountCents: 10_000, reason: 'إعفاء جزئي', codePreview: '••••-1502',
      expiresAt: new Date(Date.now() + 60_000), approvedById: 'admin-1',
    })
    const res = await waiversRoutePATCH(patchRequest('http://localhost/api/admin/payments/waivers', { action: 'CANCEL', waiverId: 'wv-y' }))
    const body = await res.json()
    expect(res.status).toBe(409)
    expect(body.code).toBe('WAIVER_CANCEL_UNSAFE')
    expect(waiverCodes.find((w) => w.id === 'wv-y')?.status).toBe('APPROVED')
    expect(payments.get('pay-y')?.status).toBe('PAID')
    expect(payments.get('pay-y')?.receiptNo).toBe('RCPT-CASH-2')
  })
})

describe('waiver cancel/reject: decision from the fresh in-transaction read (U07/M5)', () => {
  function seedVerifiedFullScholarship() {
    seedWaiverAdmission()
    admissions.get('admission-1')!.scholarshipFull = true
    payments.set('tuition', {
      id: 'tuition', invoiceNo: 'INV-TUIT-U07', admissionId: 'admission-1', userId: 'student-1',
      status: 'UNPAID', purpose: 'TUITION', description: 'رسوم الدراسة', amount: 350, amountCents: 35_000,
      waiverStatus: 'VERIFIED', waiverType: 'FULL_SCHOLARSHIP', waiverReason: 'منحة كاملة معتمدة',
    })
    waiverCodes.push({
      id: 'wv-u07', paymentId: 'tuition', status: 'VERIFIED', waiverType: 'FULL_SCHOLARSHIP',
      requestedAmountCents: null, reason: 'منحة كاملة معتمدة', codePreview: '••••-0701',
      expiresAt: new Date(Date.now() + 60_000), approvedById: null,
    })
  }

  function concurrentApprovalCommits() {
    const code = waiverCodes.find((w) => w.id === 'wv-u07')!
    code.status = 'APPROVED'
    code.approvedById = 'admin-1'
    const payment = payments.get('tuition')!
    payment.status = 'WAIVED'
    payment.amount = 0
    payment.amountCents = 0
    payment.waivedAmount = 350
    payment.waivedAmountCents = 35_000
    payment.waiverStatus = 'APPROVED'
  }

  test('cancel adapts to an approval that committed while waiting for the payment lock: full reversal, no WAIVED leftover', async () => {
    seedVerifiedFullScholarship()
    beforeTransactionHook = concurrentApprovalCommits
    const res = await waiversRoutePATCH(patchRequest('http://localhost/api/admin/payments/waivers', { action: 'CANCEL', waiverId: 'wv-u07' }))
    expect(res.status).toBe(200)
    expect(waiverCodes.find((w) => w.id === 'wv-u07')?.status).toBe('CANCELLED')
    const tuition = payments.get('tuition')!
    expect(tuition.status).toBe('UNPAID')
    expect(tuition.amountCents).toBe(35_000)
    expect(tuition.waivedAmountCents).toBe(0)
    expect(admissions.get('admission-1')?.scholarshipFull).toBe(false)
  })

  test('reject after a concurrent approval is a 409 conflict, not a silent overwrite', async () => {
    seedVerifiedFullScholarship()
    beforeTransactionHook = concurrentApprovalCommits
    const res = await waiversRoutePATCH(patchRequest('http://localhost/api/admin/payments/waivers', { action: 'REJECT', waiverId: 'wv-u07' }))
    const body = await res.json()
    expect(res.status).toBe(409)
    expect(body.code).toBe('WAIVER_DECISION_CONFLICT')
    expect(waiverCodes.find((w) => w.id === 'wv-u07')?.status).toBe('APPROVED')
    expect(payments.get('tuition')?.status).toBe('WAIVED')
    expect(payments.get('tuition')?.waiverStatus).toBe('APPROVED')
  })

  test('item 8b — approve after a cancel that committed while waiting for the payment lock: clean refusal, zero money movement', async () => {
    seedVerifiedFullScholarship()
    // الإلغاء التزم بين قراءة الاعتماد قبل المعاملة وقراءته الطازجة
    // داخلها (حاجز التداخل نفسه): الاعتماد يجب أن يرفض من القراءة
    // الطازجة لا أن يعيد إحياء كود ملغي أو يحرك مالًا.
    beforeTransactionHook = () => {
      const code = waiverCodes.find((w) => w.id === 'wv-u07')!
      code.status = 'CANCELLED'
    }
    await expect(approvePaymentWaiver({ waiverId: 'wv-u07', actor: { id: 'admin-1', name: 'Admin' } }))
      .rejects.toThrow('لا يمكن اعتماد الكود قبل أن يدخله الطالب ويتحقق منه')
    expect(waiverCodes.find((w) => w.id === 'wv-u07')?.status).toBe('CANCELLED')
    const tuition = payments.get('tuition')!
    expect(tuition.status).toBe('UNPAID')
    expect(tuition.waivedAmountCents || 0).toBe(0)
    // علم المنحة كما زرعه الـfixture (قائم من الإصدار/التحقق) — الاعتماد
    // المرفوض لم يلمس القبول أصلًا؛ عكسُ العلم وظيفة إلغاء ناجح لا رفضِ اعتماد.
    expect(admissions.get('admission-1')?.scholarshipFull).toBe(true)
  })
})

describe('full scholarship sweep: a concurrent cash payment is never overwritten (U08/M6)', () => {
  test('installment flipped to PAID between the sweep read and write stays PAID with its receipt', async () => {
    seedWaiverAdmission()
    payments.set('fee', {
      id: 'fee', invoiceNo: 'INV-FEE-U08', admissionId: 'admission-1', userId: 'student-1',
      status: 'UNPAID', purpose: 'APPLICATION_FEE', description: 'رسوم تقديم', amount: 30, amountCents: 3_000,
    })
    payments.set('inst-race', {
      id: 'inst-race', invoiceNo: 'INV-INST-U08', admissionId: 'admission-1', userId: 'student-1',
      status: 'UNPAID', purpose: 'TUITION_INSTALLMENT', description: 'دفعة أولى', amount: 100, amountCents: 10_000,
    })
    waiverCodes.push({
      id: 'wv-u08', paymentId: 'fee', status: 'VERIFIED', waiverType: 'FULL_SCHOLARSHIP',
      requestedAmountCents: null, reason: 'منحة كاملة معتمدة', codePreview: '••••-0801',
      expiresAt: new Date(Date.now() + 60_000), approvedById: null,
    })
    siblingPaidRaceId = 'inst-race'
    const updated = await approvePaymentWaiver({ waiverId: 'wv-u08', actor: { id: 'admin-1', name: 'Admin' } })
    expect(updated.status).toBe('WAIVED')
    const inst = payments.get('inst-race')!
    expect(inst.status).toBe('PAID')
    expect(inst.receiptNo).toBe('RCPT-RACE')
    expect(inst.amountCents).toBe(10_000)
    const tuitions = [...payments.values()].filter((p) => p.purpose === 'TUITION')
    expect(tuitions).toHaveLength(1)
    expect(tuitions[0].status).toBe('WAIVED')
    expect(waiverCodes.find((w) => w.id === 'wv-u08')?.status).toBe('APPROVED')
  })
})

describe('fee-branch ensure never rewrites a settled tuition invoice (item 8c — found by PG Scenario G)', () => {
  function seedPaidTuition() {
    seedWaiverAdmission()
    payments.set('fee', {
      id: 'fee', invoiceNo: 'INV-FEE-8C', admissionId: 'admission-1', userId: 'student-1',
      status: 'UNPAID', purpose: 'APPLICATION_FEE', description: 'رسوم تقديم', amount: 30, amountCents: 3_000,
    })
    payments.set('tuition', {
      id: 'tuition', invoiceNo: 'INV-TUIT-8C', admissionId: 'admission-1', userId: 'student-1',
      status: 'PAID', purpose: 'TUITION', description: 'رسوم الدراسة', amount: 350, amountCents: 35_000,
      method: 'CASH', receiptNo: 'RCPT-8C-1', paidAt: new Date('2026-11-01T10:00:00.000Z'),
    })
  }

  test('FULL_SCHOLARSHIP on the fee leaves a cash-PAID tuition byte-identical', async () => {
    seedPaidTuition()
    waiverCodes.push({
      id: 'wv-8c-full', paymentId: 'fee', status: 'VERIFIED', waiverType: 'FULL_SCHOLARSHIP',
      requestedAmountCents: null, reason: 'منحة كاملة معتمدة', codePreview: '••••-0803',
      expiresAt: new Date(Date.now() + 60_000), approvedById: null,
    })
    await approvePaymentWaiver({ waiverId: 'wv-8c-full', actor: { id: 'admin-1', name: 'Admin' } })
    const tuition = payments.get('tuition')!
    expect(tuition.status).toBe('PAID')
    expect(tuition.receiptNo).toBe('RCPT-8C-1')
    expect(tuition.amountCents).toBe(35_000)
    expect(tuition.waivedAmountCents || 0).toBe(0)
    expect(tuition.waiverStatus).toBeUndefined()
    expect(payments.get('fee')?.status).toBe('WAIVED')
    expect(waiverCodes.find((w) => w.id === 'wv-8c-full')?.status).toBe('APPROVED')
    expect(enrollments.get('student-1:program-1')?.status).toBe('ACTIVE')
  })

  test('cash flip landing between the ensure read and its write: the status pin misses and the PAID tuition survives', async () => {
    seedWaiverAdmission()
    payments.set('fee', {
      id: 'fee', invoiceNo: 'INV-FEE-8C2', admissionId: 'admission-1', userId: 'student-1',
      status: 'UNPAID', purpose: 'APPLICATION_FEE', description: 'رسوم تقديم', amount: 30, amountCents: 3_000,
    })
    payments.set('tuition', {
      id: 'tuition', invoiceNo: 'INV-TUIT-8C2', admissionId: 'admission-1', userId: 'student-1',
      status: 'UNPAID', purpose: 'TUITION', description: 'رسوم الدراسة', amount: 350, amountCents: 35_000,
    })
    waiverCodes.push({
      id: 'wv-8c-race', paymentId: 'fee', status: 'VERIFIED', waiverType: 'FULL_SCHOLARSHIP',
      requestedAmountCents: null, reason: 'منحة كاملة معتمدة', codePreview: '••••-0805',
      expiresAt: new Date(Date.now() + 60_000), approvedById: null,
    })
    // أول كتابة تستهدف فاتورة الدراسة (كتابة الـensure) تجدها قد قُلبت
    // PAID بإيصال نقدي في هذه الأثناء — التثبيت بالحالة المرصودة يجب
    // أن يُخطئ فلا يُكتب فوق التسوية النقدية.
    siblingPaidRaceId = 'tuition'
    await approvePaymentWaiver({ waiverId: 'wv-8c-race', actor: { id: 'admin-1', name: 'Admin' } })
    const tuition = payments.get('tuition')!
    expect(tuition.status).toBe('PAID')
    expect(tuition.receiptNo).toBe('RCPT-RACE')
    expect(tuition.amountCents).toBe(35_000)
    expect(tuition.waivedAmountCents || 0).toBe(0)
    expect(payments.get('fee')?.status).toBe('WAIVED')
    expect(waiverCodes.find((w) => w.id === 'wv-8c-race')?.status).toBe('APPROVED')
  })

  test('PARTIAL_TUITION credit on the fee also leaves a cash-PAID tuition untouched', async () => {
    seedPaidTuition()
    waiverCodes.push({
      id: 'wv-8c-part', paymentId: 'fee', status: 'VERIFIED', waiverType: 'PARTIAL_TUITION',
      requestedAmountCents: 38_000, reason: 'إعفاء يغطي التقديم والدراسة', codePreview: '••••-0804',
      expiresAt: new Date(Date.now() + 60_000), approvedById: null,
    })
    await approvePaymentWaiver({ waiverId: 'wv-8c-part', actor: { id: 'admin-1', name: 'Admin' } })
    const tuition = payments.get('tuition')!
    expect(tuition.status).toBe('PAID')
    expect(tuition.receiptNo).toBe('RCPT-8C-1')
    expect(tuition.amountCents).toBe(35_000)
    expect(tuition.waivedAmountCents || 0).toBe(0)
    expect(payments.get('fee')?.status).toBe('WAIVED')
  })
})

describe('tuition invoice creation under the admission lock (U16)', () => {
  test('fee-branch approval locks Payment first, then AdmissionApplication, before creating the tuition invoice', async () => {
    seedWaiverAdmission()
    payments.set('fee', {
      id: 'fee', invoiceNo: 'INV-FEE-U16', admissionId: 'admission-1', userId: 'student-1',
      status: 'UNPAID', purpose: 'APPLICATION_FEE', description: 'رسوم تقديم', amount: 30, amountCents: 3_000,
    })
    waiverCodes.push({
      id: 'wv-u16', paymentId: 'fee', status: 'VERIFIED', waiverType: 'PARTIAL_TUITION',
      requestedAmountCents: 38_000, reason: 'إعفاء يغطي التقديم والدراسة', codePreview: '••••-1601',
      expiresAt: new Date(Date.now() + 60_000), approvedById: null,
    })
    await approvePaymentWaiver({ waiverId: 'wv-u16', actor: { id: 'admin-1', name: 'Admin' } })
    const paymentLockIdx = rawQueries.findIndex((q) => q.includes('FROM "Payment"') && q.includes('FOR UPDATE'))
    const admissionLockIdx = rawQueries.findIndex((q) => q.includes('FROM "AdmissionApplication"') && q.includes('FOR UPDATE'))
    expect(paymentLockIdx).toBeGreaterThanOrEqual(0)
    expect(admissionLockIdx).toBeGreaterThan(paymentLockIdx)
    expect([...payments.values()].filter((p) => p.purpose === 'TUITION')).toHaveLength(1)
  })

  test('two different fee waivers on one admission, approved sequentially, still yield exactly one tuition invoice', async () => {
    seedWaiverAdmission()
    for (const suffix of ['1', '2']) {
      payments.set(`fee${suffix}`, {
        id: `fee${suffix}`, invoiceNo: `INV-FEE-U16-${suffix}`, admissionId: 'admission-1', userId: 'student-1',
        status: 'UNPAID', purpose: 'APPLICATION_FEE', description: 'رسوم تقديم', amount: 30, amountCents: 3_000,
      })
    }
    waiverCodes.push({
      id: 'wv-c1', paymentId: 'fee1', status: 'VERIFIED', waiverType: 'PARTIAL_TUITION',
      requestedAmountCents: 38_000, reason: 'إعفاء يغطي التقديم والدراسة', codePreview: '••••-1602',
      expiresAt: new Date(Date.now() + 60_000), approvedById: null,
    })
    waiverCodes.push({
      id: 'wv-c2', paymentId: 'fee2', status: 'VERIFIED', waiverType: 'APPLICATION_FEE',
      requestedAmountCents: null, reason: 'إعفاء رسوم تقديم', codePreview: '••••-1603',
      expiresAt: new Date(Date.now() + 60_000), approvedById: null,
    })
    await approvePaymentWaiver({ waiverId: 'wv-c1', actor: { id: 'admin-1', name: 'Admin' } })
    await approvePaymentWaiver({ waiverId: 'wv-c2', actor: { id: 'admin-1', name: 'Admin' } })
    expect(waiverCodes.find((w) => w.id === 'wv-c1')?.status).toBe('APPROVED')
    expect(waiverCodes.find((w) => w.id === 'wv-c2')?.status).toBe('APPROVED')
    const tuitions = [...payments.values()].filter((p) => p.purpose === 'TUITION')
    expect(tuitions).toHaveLength(1)
    expect(tuitions[0].status).toBe('WAIVED')
    expect(tuitions[0].waivedAmountCents).toBe(35_000)
    expect(payments.get('fee1')?.waivedAmountCents).toBe(3_000)
    expect(payments.get('fee2')?.waivedAmountCents).toBe(3_000)
  })
})

describe('REFRESH_AMOUNT waiver consistency rule (U17)', () => {
  function seedRefreshCase(price: number) {
    payments.set('pay-u17', {
      id: 'pay-u17', invoiceNo: 'INV-U17', status: 'UNPAID', purpose: 'TUITION',
      description: 'رسوم الدراسة', amount: 250, amountCents: 25_000,
      originalAmount: 350, originalAmountCents: 35_000,
      waivedAmount: 100, waivedAmountCents: 10_000,
      waiverStatus: 'APPROVED', waiverType: 'PARTIAL_TUITION',
      admission: { programRef: { price, category: 'DIPLOMA' }, program: 'دبلوم تجريبي', education: 'BACHELOR' },
      enrollment: null, agent: null, proofs: [],
    })
  }

  test('new total below the approved waiver is refused and nothing is written', async () => {
    seedRefreshCase(50)
    const res = await paymentsRoutePATCH(patchRequest('http://localhost/api/admin/payments', { id: 'pay-u17', action: 'REFRESH_AMOUNT', reason: 'تخفيض سعر البرنامج السنوي' }))
    const body = await res.json()
    expect(res.status).toBe(400)
    expect(String(body.error)).toContain('يساوي الإعفاء المعتمد أو يقل عنه')
    const stored = payments.get('pay-u17')!
    expect(stored.amountCents).toBe(25_000)
    expect(stored.originalAmountCents).toBe(35_000)
    expect(stored.waivedAmountCents).toBe(10_000)
  })

  test('new total equal to the waiver is refused too — and the dry run shows the same refusal', async () => {
    seedRefreshCase(100)
    const res = await paymentsRoutePATCH(patchRequest('http://localhost/api/admin/payments', { id: 'pay-u17', action: 'REFRESH_AMOUNT', reason: 'مساواة السعر للإعفاء المعتمد' }))
    expect(res.status).toBe(400)
    const dry = await paymentsRoutePATCH(patchRequest('http://localhost/api/admin/payments', { id: 'pay-u17', action: 'REFRESH_AMOUNT', dryRun: true }))
    expect(dry.status).toBe(400)
    const stored = payments.get('pay-u17')!
    expect(stored.amountCents).toBe(25_000)
    expect(stored.originalAmountCents).toBe(35_000)
    expect(stored.waivedAmountCents).toBe(10_000)
  })

  test('waiver amount changed by a concurrent decision between read and write: 409 and no write', async () => {
    seedRefreshCase(400)
    beforeTransactionHook = () => {
      const stored = payments.get('pay-u17')!
      stored.waivedAmountCents = 15_000
      stored.waivedAmount = 150
    }
    const res = await paymentsRoutePATCH(patchRequest('http://localhost/api/admin/payments', { id: 'pay-u17', action: 'REFRESH_AMOUNT', reason: 'تحديث سعر البرنامج السنوي' }))
    const body = await res.json()
    expect(res.status).toBe(409)
    expect(body.code).toBe('REFRESH_AMOUNT_CONFLICT')
    expect(payments.get('pay-u17')?.amountCents).toBe(25_000)
    expect(payments.get('pay-u17')?.originalAmountCents).toBe(35_000)
  })
})

describe('finalize enrollment creation race (U09/M7)', () => {
  test('PAYMENT branch: a concurrent enrollment winner turns the create P2002 into a completed activation', async () => {
    seedAcademicAdmission('UNPAID')
    enrollmentRacePhantom = true
    const paid = await markInvoicePaid('INV-TUITION', 'CARD', { actor: { id: 'admin-1', name: 'Admin' } })
    expect(paid.ok).toBe(true)
    expect(enrollments.size).toBe(1)
    const enrollment = enrollments.get('student-1:program-1')
    expect(enrollment?.status).toBe('ACTIVE')
    expect(rulesSnapshots.get(enrollment!.id)?.basis).toBe('ENROLLMENT')
    expect(admissions.get('admission-1')?.status).toBe('SUPERVISOR_ASSIGNED')
  })

  test('WAIVER branch: the same race resolves onto the winner enrollment instead of throwing', async () => {
    seedAcademicAdmission('WAIVED')
    enrollmentRacePhantom = true
    const result = await finalizeAdmissionAfterSettlement(db, 'admission-1', { source: 'WAIVER' })
    expect(result?.tuitionSettled).toBe(true)
    expect(enrollments.size).toBe(1)
    const enrollment = enrollments.get('student-1:program-1')
    expect(enrollment?.status).toBe('ACTIVE')
    expect(rulesSnapshots.get(enrollment!.id)?.basis).toBe('ENROLLMENT')
  })
})

describe('organized issuance end-to-end: retry, seat contention, comparative finance', () => {
  const policyId = 'dddddddd-dddd-4ddd-dddd-dddddddddddd'
  function seedPolicyC(overrides: Record<string, any> = {}) {
    scholarshipDefinitions.set(policyId, {
      id: policyId, title: 'منحة مقارنة', scope: 'PROGRAM', coverage: 'TUITION',
      valueMode: 'PERCENT', value: 2500, reason: 'قرار لجنة المنح',
      active: true, startsAt: null, endsAt: null, createdAt: new Date(),
      programs: [{ programId: 'program-A', seats: null }],
      operations: [],
      ...overrides,
    })
  }
  function seedStudentC(suffix: string) {
    const userId = 'student-c-' + suffix
    const admissionId = 'admission-c-' + suffix
    const paymentId = 'payment-c-' + suffix
    users.set(userId, { id: userId, email: userId + '@example.test', name: 'Student ' + suffix, role: 'STUDENT' })
    admissions.set(admissionId, {
      id: admissionId, userId, email: userId + '@example.test', fullName: 'Student ' + suffix,
      country: 'PS', reference: 'APP-C-' + suffix, program: 'برنامج تجريبي', programId: 'program-A',
      status: 'AWAITING_TUITION', supervisorId: null, approvedAt: new Date(), scholarshipFull: false,
    })
    payments.set(paymentId, {
      id: paymentId, admissionId, userId,
      admission: { id: admissionId, fullName: 'Student ' + suffix, programId: 'program-A', userId },
      purpose: 'TUITION', status: 'UNPAID', amount: 199.99, amountCents: 19999,
      invoiceNo: 'INV-C-' + suffix, waiverStatus: null, waivedAmountCents: 0,
    })
    return { userId, admissionId, paymentId }
  }
  async function quoteFor(paymentId: string) {
    const params = new URLSearchParams({ mode: 'quote', policyId, paymentId })
    return waiversRouteGET(new NextRequest('http://localhost/api/admin/payments/waivers?' + params.toString()))
  }
  async function issueFor(paymentId: string) {
    const quoteRes = await quoteFor(paymentId)
    if (quoteRes.status !== 200) return quoteRes
    const quote = (await quoteRes.json()).quote
    return waiversRoutePOST(new NextRequest('http://localhost/api/admin/payments/waivers', {
      method: 'POST',
      body: JSON.stringify({ action: 'ISSUE_POLICY', paymentId, policyId, signature: quote.signature }),
    }))
  }
  function financialSnapshot(paymentId: string, admissionId: string) {
    const payment = payments.get(paymentId)
    const admission = admissions.get(admissionId)
    return {
      status: payment?.status, waivedAmountCents: payment?.waivedAmountCents || 0,
      waiverStatus: payment?.waiverStatus || null, scholarshipFull: admission?.scholarshipFull || false,
    }
  }

  test('policy revision after quote invalidates issuance inside the reservation lock', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    seedPolicyC()
    const student = seedStudentC('stale-policy')
    const quoted = await quoteFor(student.paymentId)
    expect(quoted.status).toBe(200)
    const quote = (await quoted.json()).quote
    beforeTransactionHook = () => {
      const row = scholarshipDefinitions.get(policyId)!
      row.updatedAt = new Date(new Date(quote.policy.updatedAt).getTime() + 1000)
      row.reason = 'قرار آخر'
    }
    const res = await waiversRoutePOST(new NextRequest('http://localhost/api/admin/payments/waivers', {
      method: 'POST', body: JSON.stringify({ action: 'ISSUE_POLICY', paymentId: student.paymentId, policyId, signature: quote.signature }),
    }))
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('GRANT_QUOTE_CHANGED')
    expect(scholarshipOperations.size).toBe(0)
    expect(waiverCodes.length).toBe(0)
  })

  test('ISSUE_POLICY runs reserve, engine issuance and linking end to end', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    seedPolicyC()
    const s = seedStudentC('one')
    const response = await issueFor(s.paymentId)
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.operationId).toBeTruthy()
    const operation = scholarshipOperations.get(body.operationId)
    expect(operation?.status).toBe('ISSUED')
    expect(operation?.userId).toBe(s.userId)
    const link = [...scholarshipLinks.values()].find((row) => row.operationId === body.operationId)
    expect(link?.grantCents).toBe(5000)
    expect(link?.baseCents).toBe(19999)
    expect(link?.percentBps).toBe(2500)
    expect(waiverCodes).toHaveLength(1)
    expect(waiverCodes[0].status).toBe('ISSUED')
    expect(waiverCodes[0].reason).toContain('[GRANT:' + policyId + ']')
  })

  test('issuing a grant removes the beneficiary from every waitlist', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    seedPolicyC()
    const s = seedStudentC('waitlisted')
    waitlistEntries.set('entry-beneficiary', {
      id: 'entry-beneficiary', definitionId: 'some-other-campaign', programId: 'program-B',
      userId: s.userId, status: 'WAITING', releaseKey: null,
    })
    const response = await issueFor(s.paymentId)
    expect(response.status).toBe(200)
    expect(waitlistEntries.get('entry-beneficiary')?.status).toBe('FULFILLED')
  })

  test('a repeated submission of the same grant is refused and writes nothing twice', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    seedPolicyC()
    const s = seedStudentC('retry')
    const first = await issueFor(s.paymentId)
    expect(first.status).toBe(200)
    const second = await issueFor(s.paymentId)
    expect(second.status).toBe(409)
    expect(scholarshipOperations.size).toBe(1)
    expect(waiverCodes).toHaveLength(1)
    expect(scholarshipLinks.size).toBe(1)
  })

  test('the last seat goes to the first issuer; after cancellation the next student can issue', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    seedPolicyC({ programs: [{ programId: 'program-A', seats: 1 }] })
    const a = seedStudentC('seat-a')
    const b = seedStudentC('seat-b')
    const issuedA = await issueFor(a.paymentId)
    expect(issuedA.status).toBe(200)
    const refusedB = await issueFor(b.paymentId)
    expect(refusedB.status).toBe(409)
    expect((await refusedB.json()).error).toContain('المقاعد')
    expect(scholarshipOperations.size).toBe(1)
    const cancel = await waiversRoutePATCH(new NextRequest('http://localhost/api/admin/payments/waivers', {
      method: 'PATCH',
      body: JSON.stringify({ action: 'CANCEL', waiverId: waiverCodes[0].id }),
    }))
    expect(cancel.status).toBe(200)
    expect([...scholarshipOperations.values()][0].status).toBe('CANCELLED')
    const issuedB = await issueFor(b.paymentId)
    expect(issuedB.status).toBe(200)
    expect(scholarshipOperations.size).toBe(2)
  })

  test('organized and legacy partial tuition waivers settle to identical finances', async () => {
    // Organized path
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    seedPolicyC()
    const org = seedStudentC('cmp-org')
    const issued = await issueFor(org.paymentId)
    expect(issued.status).toBe(200)
    const orgCode = waiverCodes[0]
    orgCode.status = 'VERIFIED'
    const orgApprove = await waiversRoutePATCH(new NextRequest('http://localhost/api/admin/payments/waivers', {
      method: 'PATCH',
      body: JSON.stringify({ action: 'APPROVE', waiverId: orgCode.id }),
    }))
    expect(orgApprove.status).toBe(200)
    const orgSnapshot = financialSnapshot(org.paymentId, org.admissionId)
    expect(orgSnapshot.waivedAmountCents).toBe(5000)
    expect([...scholarshipOperations.values()][0].status).toBe('APPROVED')

    // Legacy path on identical fixtures
    delete process.env.SCHOLARSHIP_ORGANIZATION_ENABLED
    const leg = seedStudentC('cmp-leg')
    const created = await waiversRoutePOST(new NextRequest('http://localhost/api/admin/payments/waivers', {
      method: 'POST',
      body: JSON.stringify({
        paymentId: leg.paymentId, waiverType: 'PARTIAL_TUITION',
        requestedAmount: 50, reason: 'قرار لجنة المنح',
      }),
    }))
    expect(created.status).toBe(200)
    const legCode = waiverCodes.find((row) => row.paymentId === leg.paymentId)!
    legCode.status = 'VERIFIED'
    const legApprove = await waiversRoutePATCH(new NextRequest('http://localhost/api/admin/payments/waivers', {
      method: 'PATCH',
      body: JSON.stringify({ action: 'APPROVE', waiverId: legCode.id }),
    }))
    expect(legApprove.status).toBe(200)
    expect(financialSnapshot(leg.paymentId, leg.admissionId)).toEqual(orgSnapshot)
  })

  test('organized and legacy full scholarships settle to identical finances', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    seedPolicyC({ valueMode: 'FULL', value: 0 })
    const org = seedStudentC('full-org')
    const issued = await issueFor(org.paymentId)
    expect(issued.status).toBe(200)
    const orgCode = waiverCodes[0]
    expect(orgCode.waiverType).toBe('FULL_SCHOLARSHIP')
    orgCode.status = 'VERIFIED'
    const orgApprove = await waiversRoutePATCH(new NextRequest('http://localhost/api/admin/payments/waivers', {
      method: 'PATCH',
      body: JSON.stringify({ action: 'APPROVE', waiverId: orgCode.id }),
    }))
    expect(orgApprove.status).toBe(200)
    const orgSnapshot = financialSnapshot(org.paymentId, org.admissionId)
    expect(orgSnapshot).toEqual({ status: 'WAIVED', waivedAmountCents: 19999, waiverStatus: 'APPROVED', scholarshipFull: true })

    delete process.env.SCHOLARSHIP_ORGANIZATION_ENABLED
    const leg = seedStudentC('full-leg')
    const created = await waiversRoutePOST(new NextRequest('http://localhost/api/admin/payments/waivers', {
      method: 'POST',
      body: JSON.stringify({
        paymentId: leg.paymentId, waiverType: 'FULL_SCHOLARSHIP',
        requestedAmount: null, reason: 'قرار لجنة المنح',
      }),
    }))
    expect(created.status).toBe(200)
    const legCode = waiverCodes.find((row) => row.paymentId === leg.paymentId)!
    legCode.status = 'VERIFIED'
    const legApprove = await waiversRoutePATCH(new NextRequest('http://localhost/api/admin/payments/waivers', {
      method: 'PATCH',
      body: JSON.stringify({ action: 'APPROVE', waiverId: legCode.id }),
    }))
    expect(legApprove.status).toBe(200)
    expect(financialSnapshot(leg.paymentId, leg.admissionId)).toEqual(orgSnapshot)
  })
})

describe('stuck grant operation settlement (RESOLVE_GRANT_OPERATION)', () => {
  const resolvePolicyId = 'eeeeeeee-eeee-4eee-eeee-eeeeeeeeeeee'
  function seedResolveFixture(suffix: string, codeStatus: string) {
    scholarshipDefinitions.set(resolvePolicyId, {
      id: resolvePolicyId, title: 'منحة تسوية', scope: 'PROGRAM', coverage: 'TUITION',
      valueMode: 'PERCENT', value: 2500, reason: 'قرار لجنة المنح',
      active: true, startsAt: null, endsAt: null, createdAt: new Date(),
      programs: [{ programId: 'program-A', seats: null }],
      operations: [],
    })
    const userId = 'student-resolve-' + suffix
    const admissionId = 'admission-resolve-' + suffix
    const paymentId = 'payment-resolve-' + suffix
    users.set(userId, { id: userId, email: userId + '@example.test', name: 'Student ' + suffix, role: 'STUDENT' })
    admissions.set(admissionId, {
      id: admissionId, userId, email: userId + '@example.test', fullName: 'Student ' + suffix,
      country: 'PS', reference: 'APP-R-' + suffix, program: 'برنامج تجريبي', programId: 'program-A',
      status: 'AWAITING_TUITION', supervisorId: null, approvedAt: new Date(), scholarshipFull: false,
    })
    payments.set(paymentId, {
      id: paymentId, admissionId, userId,
      admission: { id: admissionId, fullName: 'Student ' + suffix, programId: 'program-A', userId },
      purpose: 'TUITION', status: 'UNPAID', amount: 199.99, amountCents: 19999,
      invoiceNo: 'INV-R-' + suffix, waiverStatus: null, waivedAmountCents: 0,
    })
    const operationId = 'op-stuck-' + suffix
    const codeId = 'code-stuck-' + suffix
    scholarshipOperations.set(operationId, {
      id: operationId, definitionId: resolvePolicyId, userId, admissionId, programId: 'program-A',
      status: 'INCOMPLETE', expectedCodes: 1, expectedCents: 5000, createdById: 'admin-1',
      createdAt: new Date(), updatedAt: new Date(),
    })
    waiverCodes.push({
      id: codeId, paymentId, userId, waiverType: 'PARTIAL_TUITION', status: codeStatus,
      expiresAt: new Date(Date.now() + 3600_000), reason: '[GRANT:' + resolvePolicyId + '] stuck',
      createdAt: new Date(),
    })
    scholarshipLinks.set('link-stuck-' + suffix, {
      id: 'link-stuck-' + suffix, definitionId: resolvePolicyId, operationId, waiverCodeId: codeId,
      paymentId, userId, admissionId, programId: 'program-A',
    })
    return { userId, admissionId, paymentId, operationId, codeId }
  }
  const resolve = (operationId: string, decision: string) => waiversRoutePATCH(new NextRequest('http://localhost/api/admin/payments/waivers', {
    method: 'PATCH',
    body: JSON.stringify({ action: 'RESOLVE_GRANT_OPERATION', operationId, decision }),
  }))

  test('release is refused while a linked code is live; restore completes the quarantined operation', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    const fixture = seedResolveFixture('live', 'ISSUED')
    const refused = await resolve(fixture.operationId, 'RELEASE')
    expect(refused.status).toBe(409)
    expect((await refused.json()).code).toBe('GRANT_OPERATION_HAS_LIVE_CODE')
    expect(scholarshipOperations.get(fixture.operationId)?.status).toBe('INCOMPLETE')
    const restored = await resolve(fixture.operationId, 'RESTORE')
    expect(restored.status).toBe(200)
    expect(scholarshipOperations.get(fixture.operationId)?.status).toBe('ISSUED')
    const notStuck = await resolve(fixture.operationId, 'RELEASE')
    expect(notStuck.status).toBe(409)
    expect((await notStuck.json()).code).toBe('GRANT_OPERATION_NOT_STUCK')
  })

  test('release succeeds once every code on the operation is dead', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    const fixture = seedResolveFixture('dead', 'CANCELLED')
    const released = await resolve(fixture.operationId, 'RELEASE')
    expect(released.status).toBe(200)
    expect(scholarshipOperations.get(fixture.operationId)?.status).toBe('CANCELLED')
  })

  test('a live code persisted before its grant link prevents manual release after the issuing timeout', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    const fixture = seedResolveFixture('unlinked-live', 'ISSUED')
    scholarshipLinks.delete('link-stuck-unlinked-live')
    const operation = scholarshipOperations.get(fixture.operationId)!
    operation.status = 'ISSUING'
    operation.createdAt = new Date(Date.now() - 60 * 60 * 1000)
    const refused = await resolve(fixture.operationId, 'RELEASE')
    expect(refused.status).toBe(409)
    expect((await refused.json()).code).toBe('GRANT_OPERATION_HAS_LIVE_CODE')
    expect(scholarshipOperations.get(fixture.operationId)?.status).toBe('ISSUING')
  })

  test('fresh ISSUING operation is not releasable while an issuer may still be working', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    const fixture = seedResolveFixture('unlinked-fresh', 'CANCELLED')
    scholarshipLinks.delete('link-stuck-unlinked-fresh')
    const operation = scholarshipOperations.get(fixture.operationId)!
    operation.status = 'ISSUING'
    const refused = await resolve(fixture.operationId, 'RELEASE')
    expect(refused.status).toBe(409)
    expect((await refused.json()).code).toBe('GRANT_OPERATION_ISSUING_IN_PROGRESS')
    expect(scholarshipOperations.get(fixture.operationId)?.status).toBe('ISSUING')
  })

  test('only an explicit administrative release can free an old unlinked ISSUING seat with no live code', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    const fixture = seedResolveFixture('unlinked-dead', 'CANCELLED')
    scholarshipLinks.delete('link-stuck-unlinked-dead')
    const operation = scholarshipOperations.get(fixture.operationId)!
    operation.status = 'ISSUING'
    operation.createdAt = new Date(Date.now() - 60 * 60 * 1000)
    const released = await resolve(fixture.operationId, 'RELEASE')
    expect(released.status).toBe(200)
    expect(scholarshipOperations.get(fixture.operationId)?.status).toBe('CANCELLED')
  })
})

describe('accreditation waiver (organized grant for AgentApplication)', () => {
  const AGENT_ID = 'agent-acc-1'
  const AGENT_USER_ID = 'agent-user-1'
  const FEE_ID = 'acc-fee-1'
  const CATEGORY_ID = 'acc-category-1'

  function agentEmbed(agent: any) {
    return { id: agent.id, userId: agent.userId, email: agent.email, orgName: agent.orgName, repName: agent.repName, accreditationType: agent.accreditationType, kind: agent.kind, status: agent.status }
  }

  function seedAgent(type = 'TRAINER') {
    users.set(AGENT_USER_ID, { id: AGENT_USER_ID, email: 'agent@example.test', name: 'Agent Rep', role: 'AGENT' })
    const agent = { id: AGENT_ID, userId: AGENT_USER_ID, kind: 'ACCREDITATION', accreditationType: type, orgName: 'Test Training Org', repName: 'Agent Rep', email: 'agent@example.test', phone: '', country: 'PS', status: 'PENDING', certificates: [] }
    agentApplications.set(AGENT_ID, agent)
    return agent
  }

  function seedFee(status = 'UNPAID') {
    const agent = agentApplications.get(AGENT_ID)!
    const payment = { id: FEE_ID, invoiceNo: 'INV-ACC-FEE-1', status, purpose: 'ACCREDITATION_FEE', agentId: AGENT_ID, userId: AGENT_USER_ID, amount: 100, amountCents: 10000, description: 'رسوم تقديم الاعتماد', agent: agentEmbed(agent) }
    payments.set(payment.id, payment)
    return payment
  }

  function seedCategory(status = 'UNPAID') {
    const agent = agentApplications.get(AGENT_ID)!
    const payment = { id: CATEGORY_ID, invoiceNo: 'INV-ACC-CAT-1', status, purpose: 'ACCREDITATION', agentId: AGENT_ID, userId: AGENT_USER_ID, amount: 200, amountCents: 20000, description: 'رسوم اعتماد مدرب دولي', agent: agentEmbed(agent) }
    payments.set(payment.id, payment)
    return payment
  }

  function seedAccreditationPolicy(id: string, overrides: Record<string, any> = {}) {
    const policy = { id, title: 'منحة اعتماد مدرب', scope: 'PROGRAM', coverage: 'BOTH', valueMode: 'FULL', value: 0, reason: 'قرار إدارة الاعتماد', active: true, accreditationTypes: ['TRAINER'], agentId: null, admissionId: null, createdAt: new Date(), startsAt: null, endsAt: null, programs: [], operations: [], ...overrides }
    scholarshipDefinitions.set(id, { ...policy, value: policy.valueMode === 'FULL' ? 0 : policy.value * 100, createdAt: new Date(policy.createdAt) })
    return policy
  }

  function quoteUrl(policyId: string, paymentId: string) {
    return new NextRequest(`http://localhost/api/admin/payments/waivers?mode=quote&policyId=${policyId}&paymentId=${paymentId}`)
  }

  async function issueGrant(paymentId: string, policyId: string) {
    const quoteResponse = await waiversRouteGET(quoteUrl(policyId, paymentId))
    expect(quoteResponse.status).toBe(200)
    const { quote } = await quoteResponse.json()
    const response = await waiversRoutePOST(new NextRequest('http://localhost/api/admin/payments/waivers', {
      method: 'POST',
      body: JSON.stringify({ action: 'ISSUE_POLICY', paymentId, policyId, signature: quote.signature }),
    }))
    expect(response.status).toBe(200)
    const body = await response.json()
    return { quote, code: body.code as string, waiver: body.waiver }
  }

  const applicantUser = { id: AGENT_USER_ID, email: 'agent@example.test', name: 'Agent Rep', emailVerifiedAt: new Date() }

  async function approveCode(waiverId: string) {
    return waiversRoutePATCH(new NextRequest('http://localhost/api/admin/payments/waivers', {
      method: 'PATCH',
      body: JSON.stringify({ action: 'APPROVE', waiverId }),
    }))
  }

  function approveApplication() {
    return applicationsRoutePATCH(new NextRequest('http://localhost/api/admin/applications', {
      method: 'PATCH',
      body: JSON.stringify({ id: AGENT_ID, status: 'APPROVED' }),
    }))
  }

  test('accreditation fee invoice quotes a matching accreditation policy as a registration waiver', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    seedAgent('TRAINER')
    seedFee('UNPAID')
    seedAccreditationPolicy('acc-policy-1')
    const response = await waiversRouteGET(quoteUrl('acc-policy-1', FEE_ID))
    expect(response.status).toBe(200)
    const { quote } = await response.json()
    expect(quote.waiverType).toBe('APPLICATION_FEE')
    expect(quote.grantCents).toBe(10000)
    expect(quote.agentId).toBe(AGENT_ID)
    expect(quote.accreditationType).toBe('TRAINER')
    expect(quote.summary).toContain('رسوم تقديم الاعتماد')
  })

  test('a policy for another accreditation type refuses the quote', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    seedAgent('CONSULTANT')
    seedFee('UNPAID')
    seedAccreditationPolicy('acc-policy-1')
    const response = await waiversRouteGET(quoteUrl('acc-policy-1', FEE_ID))
    expect(response.status).toBe(409)
    expect((await response.json()).error).toContain('غير مشمول')
  })

  test('a student policy cannot be quoted on an accreditation invoice', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    seedAgent('TRAINER')
    seedFee('UNPAID')
    seedAccreditationPolicy('acc-policy-1', { accreditationTypes: [] })
    const response = await waiversRouteGET(quoteUrl('acc-policy-1', FEE_ID))
    expect(response.status).toBe(409)
    expect((await response.json()).error).toContain('للطلاب')
  })

  test('a registration-only accreditation policy cannot be quoted on the category invoice', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    seedAgent('TRAINER')
    seedCategory('UNPAID')
    seedAccreditationPolicy('acc-policy-1', { coverage: 'REGISTRATION' })
    const response = await waiversRouteGET(quoteUrl('acc-policy-1', CATEGORY_ID))
    expect(response.status).toBe(409)
    expect((await response.json()).error).toContain('لرسوم تقديم الاعتماد فقط')
  })

  test('category invoice quotes a tuition accreditation policy as a full scholarship', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    seedAgent('TRAINER')
    seedCategory('UNPAID')
    seedAccreditationPolicy('acc-policy-1', { coverage: 'TUITION' })
    const response = await waiversRouteGET(quoteUrl('acc-policy-1', CATEGORY_ID))
    expect(response.status).toBe(200)
    const { quote } = await response.json()
    expect(quote.waiverType).toBe('FULL_SCHOLARSHIP')
    expect(quote.grantCents).toBe(20000)
    expect(quote.summary).toContain('رسوم فئة الاعتماد')
  })

  test('an individual accreditation policy serves only its targeted application', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    seedAgent('TRAINER')
    seedFee('UNPAID')
    seedAccreditationPolicy('acc-policy-1', {
      scope: 'INDIVIDUAL',
      operations: [{ agentId: AGENT_ID, accreditationType: 'TRAINER', userId: AGENT_USER_ID, admissionId: null, programId: null, status: 'TARGETED' }],
    })
    const ok = await waiversRouteGET(quoteUrl('acc-policy-1', FEE_ID))
    expect(ok.status).toBe(200)
    seedAccreditationPolicy('acc-policy-2', {
      scope: 'INDIVIDUAL',
      operations: [{ agentId: 'agent-other', accreditationType: 'TRAINER', userId: 'other-user', admissionId: null, programId: null, status: 'TARGETED' }],
    })
    const refused = await waiversRouteGET(quoteUrl('acc-policy-2', FEE_ID))
    expect(refused.status).toBe(409)
    expect((await refused.json()).error).toContain('لطلب اعتماد آخر')
  })

  test('waived accreditation fee lets the accept flow create the category invoice', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    seedAgent('TRAINER')
    seedFee('UNPAID')
    seedAccreditationPolicy('acc-policy-1')
    const { code, waiver } = await issueGrant(FEE_ID, 'acc-policy-1')
    const verified = await verifyPaymentWaiverCode({ paymentId: FEE_ID, code, user: applicantUser })
    expect(verified.status).toBe('VERIFIED')
    const approved = await approveCode(waiver.id)
    expect(approved.status).toBe(200)
    expect(payments.get(FEE_ID)?.status).toBe('WAIVED')
    const accept = await approveApplication()
    expect(accept.status).toBe(200)
    const acceptBody = await accept.json()
    expect(acceptBody.categoryInvoice?.amount).toBe(200)
    expect(agentApplications.get(AGENT_ID)?.status).toBe('APPROVED')
    const category = [...payments.values()].find((p) => p.purpose === 'ACCREDITATION' && p.agentId === AGENT_ID)
    expect(category?.status).toBe('UNPAID')
    expect(category?.amount).toBe(200)
  })

  test('accept still refuses when the accreditation fee is neither paid nor waived', async () => {
    seedAgent('TRAINER')
    seedFee('UNPAID')
    const response = await approveApplication()
    expect(response.status).toBe(400)
    expect((await response.json()).error).toContain('رسوم التقديم')
    expect(agentApplications.get(AGENT_ID)?.status).toBe('PENDING')
  })

  test('accept still works when the accreditation fee was paid in cash', async () => {
    seedAgent('TRAINER')
    seedFee('PAID')
    const response = await approveApplication()
    expect(response.status).toBe(200)
    expect((await response.json()).categoryInvoice?.amount).toBe(200)
  })

  test('waiving the category invoice issues exactly one accreditation certificate', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    seedAgent('TRAINER')
    seedFee('WAIVED')
    const accept = await approveApplication()
    expect(accept.status).toBe(200)
    const category = [...payments.values()].find((p) => p.purpose === 'ACCREDITATION' && p.agentId === AGENT_ID)!
    expect(category.status).toBe('UNPAID')
    seedAccreditationPolicy('acc-policy-1', { coverage: 'TUITION' })
    const { code, waiver } = await issueGrant(category.id, 'acc-policy-1')
    await verifyPaymentWaiverCode({ paymentId: category.id, code, user: applicantUser })
    const approved = await approveCode(waiver.id)
    expect(approved.status).toBe(200)
    expect(payments.get(category.id)?.status).toBe('WAIVED')
    expect(certificates).toHaveLength(1)
    expect(certificates[0].agentId).toBe(AGENT_ID)
    expect(certificates[0].type).toBe('ACCREDITATION')
    // A waived invoice cannot be converted to a paid settlement, so no
    // second certificate can ever be issued for it.
    const settle = await markInvoicePaid(category.invoiceNo, 'CASH')
    expect(settle.ok).toBe(false)
    expect(certificates).toHaveLength(1)
    // Re-approval of this exact committed accreditation grant is
    // idempotent, including its certificate and notification effects.
    const again = await approveCode(waiver.id)
    expect(again.status).toBe(200)
    expect(certificates).toHaveLength(1)
    expect(certificateEmails).toHaveLength(1)
  })

  test('partial category waiver leaves 150 USD due and sends no certificate until balance is paid', async () => {
    const agent = seedAgent('TRAINER')
    agent.status = 'APPROVED'
    const category = seedCategory()
    waiverCodes.push({ id: 'partial-acc-waiver', paymentId: category.id, status: 'VERIFIED',
      waiverType: 'PARTIAL_TUITION', requestedAmountCents: 5000, reason: 'Synthetic partial waiver',
      codePreview: 'TEST', expiresAt: new Date(Date.now() + 60_000) })
    const actor = { id: 'admin-1', name: 'Admin' }
    await approvePaymentWaiver({ waiverId: 'partial-acc-waiver', actor })
    expect(payments.get(category.id)).toMatchObject({ status: 'UNPAID', amountCents: 15000, waivedAmountCents: 5000 })
    expect(certificates).toHaveLength(0)
    expect(certificateEmails).toHaveLength(0)
    expect(notifications.filter(n => n.title === 'تم إصدار شهادة اعتمادك')).toHaveLength(0)
    await approvePaymentWaiver({ waiverId: 'partial-acc-waiver', actor })
    expect(payments.get(category.id)).toMatchObject({ status: 'UNPAID', amountCents: 15000, waivedAmountCents: 5000 })
    expect((await markInvoicePaid(category.invoiceNo, 'CASH')).ok).toBe(true)
    expect(certificates).toHaveLength(1)
    expect(certificateEmails).toHaveLength(1)
    expect(notifications.filter(n => n.title === 'تم إصدار شهادة اعتمادك')).toHaveLength(1)
  })

  test('resume an organized category waiver after certificate persistence fails', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    seedAgent('TRAINER')
    seedFee('WAIVED')
    expect((await approveApplication()).status).toBe(200)
    const category = [...payments.values()].find(p => p.purpose === 'ACCREDITATION' && p.agentId === AGENT_ID)!
    seedAccreditationPolicy('acc-recovery-policy', { coverage: 'TUITION' })
    const { code, waiver } = await issueGrant(category.id, 'acc-recovery-policy')
    await verifyPaymentWaiverCode({ paymentId: category.id, code, user: applicantUser })
    failCertificateCreateOnce = true
    expect((await approveCode(waiver.id)).status).toBe(400)
    expect(payments.get(category.id)).toMatchObject({ status: 'WAIVED', amountCents: 0, waivedAmountCents: 20000 })
    expect(waiverCodes.find(w => w.id === waiver.id)?.status).toBe('APPROVED')
    expect(certificates).toHaveLength(0)
    expect(certificateEmails).toHaveLength(0)
    expect((await approveCode(waiver.id)).status).toBe(200)
    expect((await approveCode(waiver.id)).status).toBe(200)
    expect(payments.get(category.id)).toMatchObject({ status: 'WAIVED', amountCents: 0, waivedAmountCents: 20000 })
    expect(certificates).toHaveLength(1)
    expect(certificateEmails).toHaveLength(1)
    expect(notifications.filter(n => n.title === 'تم إصدار شهادة اعتمادك')).toHaveLength(1)
  })

  test('a settled category invoice cannot issue a certificate for an unapproved application', async () => {
    seedAgent('TRAINER')
    const category = seedCategory()
    waiverCodes.push({ id: 'pending-acc-waiver', paymentId: category.id, status: 'VERIFIED',
      waiverType: 'FULL_SCHOLARSHIP', reason: 'Synthetic pending application',
      codePreview: 'TEST', expiresAt: new Date(Date.now() + 60_000) })
    await approvePaymentWaiver({ waiverId: 'pending-acc-waiver', actor: { id: 'admin-1', name: 'Admin' } })
    expect(certificates).toHaveLength(0)
    expect(certificateEmails).toHaveLength(0)
    expect(notifications.filter(n => n.title === 'تم إصدار شهادة اعتمادك')).toHaveLength(0)
  })

  test('one live accreditation scholarship blocks a second category waiver for the same application', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    seedAgent('TRAINER')
    seedCategory('UNPAID')
    // A second category invoice for the same application (edge case: the
    // one-scholarship rule is agent-scoped, so it must block across invoices).
    const second = { id: 'acc-category-2', invoiceNo: 'INV-ACC-CAT-2', status: 'UNPAID', purpose: 'ACCREDITATION', agentId: AGENT_ID, userId: AGENT_USER_ID, amount: 200, amountCents: 20000, description: 'رسوم اعتماد مدرب دولي', agent: agentEmbed(agentApplications.get(AGENT_ID)!) }
    payments.set(second.id, second)
    seedAccreditationPolicy('acc-policy-1', { coverage: 'TUITION' })
    await issueGrant(CATEGORY_ID, 'acc-policy-1')
    const refused = await waiversRouteGET(quoteUrl('acc-policy-1', second.id))
    expect(refused.status).toBe(409)
    expect((await refused.json()).error).toContain('منحة اعتماد نشطة')
  })

  test('an accreditation grant does not count as a student scholarship for the same user', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    seedAgent('TRAINER')
    seedCategory('UNPAID')
    seedAccreditationPolicy('acc-policy-1', { coverage: 'TUITION' })
    await issueGrant(CATEGORY_ID, 'acc-policy-1')
    // The same person is also a student with an unpaid TUITION invoice.
    admissions.set('admission-1', { id: 'admission-1', userId: AGENT_USER_ID, programId: 'program-A', fullName: 'Agent Rep', program: 'برنامج تجريبي' })
    payments.set('student-pay-1', { id: 'student-pay-1', admissionId: 'admission-1', userId: AGENT_USER_ID, admission: { id: 'admission-1', programId: 'program-A', fullName: 'Agent Rep', userId: AGENT_USER_ID }, purpose: 'TUITION', status: 'UNPAID', amount: 350, amountCents: 35000, invoiceNo: 'INV-STU-1' })
    scholarshipDefinitions.set('student-policy-1', { id: 'student-policy-1', title: 'منحة دراسية', scope: 'PROGRAM', coverage: 'TUITION', valueMode: 'FULL', value: 0, reason: 'قرار لجنة', active: true, accreditationTypes: [], programIds: ['program-A'], admissionId: null, createdAt: new Date(), startsAt: null, endsAt: null, programs: [{ programId: 'program-A' }], operations: [] })
    const response = await waiversRouteGET(new NextRequest('http://localhost/api/admin/payments/waivers?mode=quote&policyId=student-policy-1&paymentId=student-pay-1'))
    expect(response.status).toBe(200)
    expect((await response.json()).quote.waiverType).toBe('FULL_SCHOLARSHIP')
  })

  test('legacy partial waiver on the accreditation fee is refused (excess has no category invoice yet)', async () => {
    seedAgent('TRAINER')
    seedFee('UNPAID')
    // The guard's own message (not the generic allowlist one) explains why.
    await expect(createPaymentWaiverCode({ paymentId: FEE_ID, waiverType: 'PARTIAL_TUITION', reason: 'إعفاء جزئي تجريبي', requestedAmount: 150 })).rejects.toThrow('تُعفى كاملة فقط')
    expect(waiverCodes).toHaveLength(0)
    // The admin route returns a generic error string for code creation
    // failures (existing behaviour); the refusal itself is the guard.
    const response = await waiversRoutePOST(new NextRequest('http://localhost/api/admin/payments/waivers', {
      method: 'POST',
      body: JSON.stringify({ paymentId: FEE_ID, waiverType: 'PARTIAL_TUITION', reason: 'إعفاء جزئي تجريبي', requestedAmount: 150 }),
    }))
    expect(response.status).toBe(400)
    expect(waiverCodes).toHaveLength(0)
  })

  test('legacy full application-fee waiver on the accreditation fee works without the organization flag', async () => {
    seedAgent('TRAINER')
    seedFee('UNPAID')
    const response = await waiversRoutePOST(new NextRequest('http://localhost/api/admin/payments/waivers', {
      method: 'POST',
      body: JSON.stringify({ paymentId: FEE_ID, waiverType: 'APPLICATION_FEE', reason: 'إعفاء رسوم التقديم' }),
    }))
    expect(response.status).toBe(200)
    expect(waiverCodes).toHaveLength(1)
  })

  test('an accreditation policy is created with its types and an individual agent target', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    seedAgent('TRAINER')
    const response = await waiversRoutePOST(new NextRequest('http://localhost/api/admin/payments/waivers', {
      method: 'POST',
      body: JSON.stringify({ action: 'CREATE_POLICY', title: 'منحة اعتماد مدرب فردية', scope: 'INDIVIDUAL', accreditationTypes: ['TRAINER'], agentId: AGENT_ID, coverage: 'TUITION', valueMode: 'FULL', value: 0, reason: 'قرار إدارة الاعتماد' }),
    }))
    expect(response.status).toBe(201)
    const body = await response.json()
    expect(body.policy.accreditationTypes).toEqual(['TRAINER'])
    expect(body.policy.agentId).toBe(AGENT_ID)
    expect(body.policy.active).toBe(false)
    expect(scholarshipDefinitions.get(body.policy.id)?.accreditationTypes).toEqual(['TRAINER'])
  })
})

describe('researcher grant reservation, reader compatibility and frozen invoices (PR #245 completion)', () => {
  const researcherPolicyId = 'researcher-policy-245'
  function seedDefinition(id: string, overrides: Record<string, any> = {}) {
    scholarshipDefinitions.set(id, {
      id, title: 'منحة اختبار ' + id, scope: 'GENERAL', coverage: 'TUITION',
      valueMode: 'PERCENT', value: 2500, reason: 'قرار لجنة المنح', active: true,
      accreditationTypes: [], startsAt: null, endsAt: null,
      createdAt: new Date(), updatedAt: new Date(), programs: [], operations: [],
      ...overrides,
    })
  }
  function seedResearcherInvoice() {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    seedDefinition(researcherPolicyId, {
      coverage: 'RESEARCH_BOTH', value: 5000, accreditationTypes: ['ACADEMIC_RESEARCHER'],
    })
    users.set('researcher-1', { id: 'researcher-1', email: 'researcher@example.test', name: 'باحث', role: 'STUDENT' })
    admissions.set('researcher-admission', {
      id: 'researcher-admission', userId: 'researcher-1', programId: 'program-R',
      fullName: 'باحث', program: 'اعتماد باحث أكاديمي',
    })
    payments.set('researcher-pay', {
      id: 'researcher-pay', admissionId: 'researcher-admission', userId: 'researcher-1', agentId: null,
      admission: {
        id: 'researcher-admission', programId: 'program-R', userId: 'researcher-1',
        fullName: 'باحث', programRef: { slug: 'academic-researcher-accreditation' },
      },
      academicResearchSubmission: null,
      purpose: 'RESEARCH_PEER_REVIEW', status: 'UNPAID', amount: 100, amountCents: 10_000,
      waivedAmount: 0, waivedAmountCents: 0, invoiceNo: 'INV-RES-1',
      payerName: 'باحث', payerEmail: 'researcher@example.test', description: 'رسوم تحكيم بحث',
    })
  }
  async function issueResearcher() {
    const quoteRes = await waiversRouteGET(new NextRequest(
      'http://localhost/api/admin/payments/waivers?mode=quote&policyId=' + researcherPolicyId + '&paymentId=researcher-pay'))
    expect(quoteRes.status).toBe(200)
    const quote = (await quoteRes.json()).quote
    return waiversRoutePOST(new NextRequest('http://localhost/api/admin/payments/waivers', {
      method: 'POST',
      body: JSON.stringify({ action: 'ISSUE_POLICY', paymentId: 'researcher-pay', policyId: researcherPolicyId, signature: quote.signature }),
    }))
  }

  test('one unreadable definition does not take the grants list down, and issuance of it stays fail-closed', async () => {
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    seedDefinition('student-valid')
    seedDefinition('researcher-valid', { coverage: 'PEER_REVIEW', accreditationTypes: ['ACADEMIC_RESEARCHER'] })
    seedDefinition('future-coverage', { coverage: 'FUTURE_COVERAGE' })
    seedDefinition('future-type', { accreditationTypes: ['FUTURE_TYPE'] })
    const response = await waiversRouteGET(new NextRequest('http://localhost/api/admin/payments/waivers?mode=policies'))
    expect(response.status).toBe(200)
    const ids = (await response.json()).policies.map((policy: any) => policy.id)
    expect(ids).toContain('student-valid')
    expect(ids).toContain('researcher-valid')
    expect(ids).not.toContain('future-coverage')
    expect(ids).not.toContain('future-type')
    const refused = await waiversRouteGET(new NextRequest(
      'http://localhost/api/admin/payments/waivers?mode=quote&policyId=future-coverage&paymentId=any'))
    expect(refused.status).toBe(409)
  })

  test('an invoice reassigned between quote and reservation is refused inside the lock', async () => {
    seedResearcherInvoice()
    beforeTransactionHook = () => { payments.get('researcher-pay')!.userId = 'someone-else' }
    const response = await issueResearcher()
    expect(response.status).toBe(409)
    expect(scholarshipOperations.size).toBe(0)
    expect(waiverCodes).toHaveLength(0)
    expect(rawQueries.some((sql) => sql.includes('FROM "Payment"') && sql.includes('FOR UPDATE'))).toBe(true)
  })

  test('an invoice re-purposed between quote and reservation is refused even when coverage still fits', async () => {
    seedResearcherInvoice()
    beforeTransactionHook = () => { payments.get('researcher-pay')!.purpose = 'RESEARCHER_RENEWAL' }
    const response = await issueResearcher()
    expect(response.status).toBe(409)
    expect(scholarshipOperations.size).toBe(0)
    expect(waiverCodes).toHaveLength(0)
  })

  test('a stuck operation linked to the same invoice blocks a second grant on it', async () => {
    seedResearcherInvoice()
    scholarshipOperations.set('op-linked-stuck', {
      id: 'op-linked-stuck', definitionId: researcherPolicyId, userId: 'researcher-1',
      admissionId: 'researcher-admission', programId: 'program-R', agentId: null,
      accreditationType: 'ACADEMIC_RESEARCHER', status: 'INCOMPLETE',
      expectedCodes: 1, expectedCents: 5000, createdAt: new Date(), updatedAt: new Date(),
    })
    scholarshipLinks.set('link-stuck', {
      id: 'link-stuck', definitionId: researcherPolicyId, operationId: 'op-linked-stuck',
      waiverCodeId: 'dead-code', paymentId: 'researcher-pay', userId: 'researcher-1',
    })
    const response = await issueResearcher()
    expect(response.status).toBe(409)
    expect(scholarshipOperations.size).toBe(1)
    expect(waiverCodes).toHaveLength(0)
  })

  test('an unlinked in-flight researcher operation serializes issuance until it is settled', async () => {
    seedResearcherInvoice()
    scholarshipOperations.set('op-in-flight', {
      id: 'op-in-flight', definitionId: researcherPolicyId, userId: 'researcher-1',
      admissionId: 'researcher-admission', programId: 'program-R', agentId: null,
      accreditationType: 'ACADEMIC_RESEARCHER', status: 'ISSUING',
      expectedCodes: 1, expectedCents: 5000, createdAt: new Date(), updatedAt: new Date(),
    })
    const response = await issueResearcher()
    expect(response.status).toBe(409)
    expect(scholarshipOperations.size).toBe(1)
    expect(waiverCodes).toHaveLength(0)
  })

  test('an issued researcher grant on another invoice does not block this one (no one-per-person rule)', async () => {
    seedResearcherInvoice()
    payments.set('researcher-pay-other', {
      id: 'researcher-pay-other', admissionId: 'researcher-admission', userId: 'researcher-1',
      purpose: 'RESEARCH_PEER_REVIEW', status: 'UNPAID', amount: 100, amountCents: 10_000,
      invoiceNo: 'INV-RES-0',
    })
    scholarshipOperations.set('op-issued-other', {
      id: 'op-issued-other', definitionId: researcherPolicyId, userId: 'researcher-1',
      admissionId: 'researcher-admission', programId: 'program-R', agentId: null,
      accreditationType: 'ACADEMIC_RESEARCHER', status: 'ISSUED',
      expectedCodes: 1, expectedCents: 5000, createdAt: new Date(), updatedAt: new Date(),
    })
    scholarshipLinks.set('link-other', {
      id: 'link-other', definitionId: researcherPolicyId, operationId: 'op-issued-other',
      waiverCodeId: 'live-other-code', paymentId: 'researcher-pay-other', userId: 'researcher-1',
    })
    waiverCodes.push({
      id: 'live-other-code', paymentId: 'researcher-pay-other', status: 'ISSUED',
      waiverType: 'PARTIAL_TUITION', expiresAt: new Date(Date.now() + 86_400_000),
    })
    const response = await issueResearcher()
    expect(response.status).toBe(200)
    expect(scholarshipOperations.size).toBe(2)
    expect(waiverCodes.filter((code) => code.paymentId === 'researcher-pay')).toHaveLength(1)
  })

  test('a waiver credit never reprices an existing tuition invoice to today\'s fee setting', async () => {
    seedWaiverAdmission()
    payments.set('fee', {
      id: 'fee', invoiceNo: 'INV-FEE-FROZEN', admissionId: 'admission-1', userId: 'student-1',
      status: 'UNPAID', purpose: 'APPLICATION_FEE', description: 'رسوم تقديم', amount: 30, amountCents: 3_000,
    })
    // Stored at $200 while the admin diploma fee setting in this harness
    // is $350: the old Math.max rewrote the original up to $350.
    payments.set('tuition', {
      id: 'tuition', invoiceNo: 'INV-TUIT-FROZEN', admissionId: 'admission-1', userId: 'student-1',
      status: 'UNPAID', purpose: 'TUITION', description: 'رسوم الدراسة',
      amount: 200, amountCents: 20_000, originalAmount: 200, originalAmountCents: 20_000,
      waivedAmount: 0, waivedAmountCents: 0,
    })
    waiverCodes.push({
      id: 'wv-frozen', paymentId: 'fee', status: 'VERIFIED', waiverType: 'PARTIAL_TUITION',
      requestedAmountCents: 8_000, reason: 'إعفاء جزئي موثق', codePreview: '••••-7777',
      expiresAt: new Date(Date.now() + 60_000), approvedById: null,
    })
    await approvePaymentWaiver({ waiverId: 'wv-frozen', actor: { id: 'admin-1', name: 'Admin' } })
    expect(payments.get('tuition')?.originalAmountCents).toBe(20_000)
    expect(payments.get('tuition')?.amountCents).toBe(15_000)
    expect(payments.get('tuition')?.waivedAmountCents).toBe(5_000)
  })
})

describe('final registration cannot adopt a different explicit admission FK', () => {
  for(const source of ['PAYMENT','WAIVER'] as const) for(const status of ['ACTIVE','PENDING_PAYMENT'] as const) {
    test(`${source} keeps ${status} enrollment of another admission untouched`, async()=>{
      seedAcademicAdmission(source==='WAIVER'?'WAIVED':'UNPAID')
      const app=admissions.get('admission-1')!
      app.studyModeChoice='AI_SELF_STUDY'
      if(source==='PAYMENT')Object.assign(payments.get('tuition')!,{status:'PAID',receiptNo:'QA-PAID'})
      admissions.set('foreign-admission',{...app,id:'foreign-admission',reference:'QA-FOREIGN',status:'SUPERVISOR_ASSIGNED'})
      const enrollment={id:'foreign-enrollment',userId:'student-1',programId:'program-1',admissionId:'foreign-admission',status,studyMode:'AI_SELF_STUDY',academicStartedAt:null,createdAt:new Date('2026-11-01'),extensionDays:0}
      enrollments.set('student-1:program-1',enrollment)
      const before={...enrollment}
      await finalizeAdmissionAfterSettlement(db,app.id,{source})
      expect(admissions.get(app.id)?.status).toBe('AWAITING_TUITION')
      expect(enrollments.get('student-1:program-1')).toEqual(before)
      expect(rulesSnapshots.size).toBe(0)
      expect(semesterStates.size).toBe(0)
      expect(finalRegistrationEmails).toHaveLength(0)
      expect(payments.get('tuition')?.status).toBe(source==='WAIVER'?'WAIVED':'PAID')
    })
  }
})

for(const source of ['PAYMENT','WAIVER'] as const) {
  test(`${source} refuses a P2002 winner with another explicit admission FK`,async()=>{
    seedAcademicAdmission(source==='WAIVER'?'WAIVED':'UNPAID')
    const app=admissions.get('admission-1')!
    app.studyModeChoice='AI_SELF_STUDY'
    if(source==='PAYMENT')Object.assign(payments.get('tuition')!,{status:'PAID',receiptNo:'QA-PAID'})
    admissions.set('foreign-admission',{...app,id:'foreign-admission',reference:'QA-FOREIGN',status:'SUPERVISOR_ASSIGNED'})
    enrollmentRacePhantom=true;enrollmentRaceOverride={admissionId:'foreign-admission',status:'PENDING_PAYMENT'}
    await finalizeAdmissionAfterSettlement(db,app.id,{source})
    expect(admissions.get(app.id)?.status).toBe('AWAITING_TUITION')
    expect(enrollments.get('student-1:program-1')).toMatchObject({id:'enrollment-winner',admissionId:'foreign-admission',status:'PENDING_PAYMENT'})
    expect(rulesSnapshots.size).toBe(0);expect(finalRegistrationEmails).toHaveLength(0)
  })
}

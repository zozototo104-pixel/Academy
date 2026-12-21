import { createHash, timingSafeEqual } from 'node:crypto'
import type { Prisma } from '@prisma/client'

export const QA_CAMPUS_RESET_DATABASE = 'academy_campus_247_qa'
export const QA_CAMPUS_RESET_ACTION = 'QA_CAMPUS_PASSWORDS_RESET_ONCE'

export const QA_CAMPUS_RESET_ACCOUNTS = [
  { email: 'campus247-human@aact.test', role: 'STUDENT' },
  { email: 'campus247-ai@aact.test', role: 'STUDENT' },
  { email: 'campus247-supervisor@aact.test', role: 'SUPERVISOR' },
  { email: 'campus247-admin@aact.test', role: 'ADMIN' },
  { email: 'campus247-graduate@aact.test', role: 'STUDENT' },
] as const

type QaCampusResetEnv = {
  VERCEL_ENV?: string
  AACT_PREVIEW_DB_ISOLATED?: string
  AACT_QA_DB_IDENTITY?: string
  QA_CAMPUS_RESET_CODE?: string
  [key: string]: string | undefined
}

type QaCampusResetDb = {
  $transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T>
}

export class QaCampusResetError extends Error {
  constructor(
    public code: string,
    public status: number,
    message: string,
  ) {
    super(message)
    this.name = 'QaCampusResetError'
  }
}

function assertOwnerAuthorized(env: QaCampusResetEnv, authorizationCode: string) {
  const configured = env.QA_CAMPUS_RESET_CODE || ''
  const supplied = authorizationCode || ''
  const configuredHash = createHash('sha256').update(configured).digest()
  const suppliedHash = createHash('sha256').update(supplied).digest()
  if (configured.length < 16 || supplied.length < 16 || !timingSafeEqual(configuredHash, suppliedHash)) {
    throw new QaCampusResetError('QA_RESET_UNAUTHORIZED', 403, 'رمز إذن مالك QA غير صالح')
  }
}

function disabled() {
  return new QaCampusResetError('QA_RESET_DISABLED', 403, 'مسار QA المؤقت غير متاح في هذه البيئة')
}

function expectedIdentity(env: QaCampusResetEnv) {
  if (env.VERCEL_ENV !== 'preview' || env.AACT_PREVIEW_DB_ISOLATED !== 'true') throw disabled()
  const expected = env.AACT_QA_DB_IDENTITY?.trim() || ''
  const parts = expected.split(':')
  if (
    parts.length !== 3
    || !/^[a-z0-9-]+$/.test(parts[0])
    || !/^br-[a-z0-9-]+$/.test(parts[1])
    || parts[2] !== QA_CAMPUS_RESET_DATABASE
  ) throw disabled()
  return expected
}

async function verifyInsideTransaction(tx: Prisma.TransactionClient, env: QaCampusResetEnv) {
  const expected = expectedIdentity(env)
  const [identity] = await tx.$queryRaw<Array<{
    project_id: string | null
    branch_id: string | null
    database_name: string
  }>>`
    SELECT current_setting('neon.project_id', true) AS project_id,
           current_setting('neon.branch_id', true) AS branch_id,
           current_database() AS database_name
  `
  const actual = identity?.project_id && identity.branch_id && identity.database_name
    ? [identity.project_id, identity.branch_id, identity.database_name].join(':')
    : ''
  if (actual !== expected) {
    throw new QaCampusResetError('QA_DATABASE_MISMATCH', 403, 'هوية قاعدة QA غير مثبتة')
  }

  const users = await tx.user.findMany({
    where: { email: { in: QA_CAMPUS_RESET_ACCOUNTS.map((account) => account.email) } },
    select: { id: true, email: true, role: true, status: true },
  })
  const byEmail = new Map(users.map((user) => [user.email, user]))
  const ordered = QA_CAMPUS_RESET_ACCOUNTS.map((account) => byEmail.get(account.email))
  if (
    users.length !== QA_CAMPUS_RESET_ACCOUNTS.length
    || ordered.some((user, index) => (
      !user
      || user.role !== QA_CAMPUS_RESET_ACCOUNTS[index].role
      || user.status !== 'ACTIVE'
    ))
  ) {
    throw new QaCampusResetError('QA_ACCOUNTS_MISMATCH', 409, 'حسابات QA الخمسة غير مطابقة للسجل المتوقع')
  }
  return ordered as Array<{ id: string; email: string; role: string; status: string }>
}

async function alreadyUsed(tx: Prisma.TransactionClient) {
  return !!(await tx.auditLog.findFirst({
    where: { action: QA_CAMPUS_RESET_ACTION, entity: 'QaCampusReset' },
    select: { id: true },
  }))
}

export async function getQaCampusResetStatus(input: { db: QaCampusResetDb; env: QaCampusResetEnv }) {
  expectedIdentity(input.env)
  return input.db.$transaction(async (tx) => {
    await verifyInsideTransaction(tx, input.env)
    const used = await alreadyUsed(tx)
    return { ready: !used, alreadyUsed: used, accounts: QA_CAMPUS_RESET_ACCOUNTS.length }
  })
}

export async function resetQaCampusPasswords(input: {
  db: QaCampusResetDb
  env: QaCampusResetEnv
  password: string
  authorizationCode: string
  hashPassword: (password: string) => string
}) {
  expectedIdentity(input.env)
  assertOwnerAuthorized(input.env, input.authorizationCode)
  if (input.password.length < 12 || input.password.length > 128) {
    throw new QaCampusResetError('QA_PASSWORD_INVALID', 400, 'كلمة المرور يجب أن تكون بين 12 و128 حرفًا')
  }
  const passwordHash = input.hashPassword(input.password)

  return input.db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${QA_CAMPUS_RESET_ACTION}))::text`
    const users = await verifyInsideTransaction(tx, input.env)
    if (await alreadyUsed(tx)) {
      throw new QaCampusResetError('QA_RESET_ALREADY_USED', 409, 'استُعمل مسار QA المؤقت سابقًا ولا يمكن إعادة استعماله')
    }

    for (const [index, user] of users.entries()) {
      const account = QA_CAMPUS_RESET_ACCOUNTS[index]
      const changed = await tx.user.updateMany({
        where: { id: user.id, email: account.email, role: account.role, status: 'ACTIVE' },
        data: {
          password: passwordHash,
          passwordResetTokenHash: null,
          passwordResetExpiresAt: null,
          passwordResetUsedAt: new Date(),
        },
      })
      if (changed.count !== 1) {
        throw new QaCampusResetError('QA_ACCOUNTS_MISMATCH', 409, 'تغيّر أحد حسابات QA أثناء التنفيذ')
      }
    }

    await tx.session.deleteMany({ where: { userId: { in: users.map((user) => user.id) } } })
    const admin = users[3]
    await tx.auditLog.create({
      data: {
        actorId: admin.id,
        actorName: 'QA campus one-time reset',
        action: QA_CAMPUS_RESET_ACTION,
        entity: 'QaCampusReset',
        entityId: QA_CAMPUS_RESET_DATABASE,
        details: JSON.stringify({
          database: QA_CAMPUS_RESET_DATABASE,
          accounts: QA_CAMPUS_RESET_ACCOUNTS.map((account) => account.email),
        }),
      },
    })
    return { ok: true as const, accounts: users.length }
  })
}

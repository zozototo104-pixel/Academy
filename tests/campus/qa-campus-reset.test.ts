import { describe, expect, test } from 'bun:test'
import {
  QA_CAMPUS_RESET_ACCOUNTS,
  QaCampusResetError,
  getQaCampusResetStatus,
  resetQaCampusPasswords,
} from '../../src/lib/qa-campus-reset'

const env = {
  VERCEL_ENV: 'preview',
  AACT_PREVIEW_DB_ISOLATED: 'true',
  AACT_QA_DB_IDENTITY: 'academy-db:br-qa:academy_campus_247_qa',
  QA_CAMPUS_RESET_CODE: 'owner-only-code-123',
}

function fixture(options: {
  identity?: { project_id: string | null; branch_id: string | null; database_name: string }
  users?: Array<{ id: string; email: string; role: string; status: string }>
  used?: boolean
} = {}) {
  const users = options.users ?? QA_CAMPUS_RESET_ACCOUNTS.map((account, index) => ({
    id: `u${index}`,
    email: account.email,
    role: account.role,
    status: 'ACTIVE',
  }))
  const state = {
    updates: [] as unknown[],
    sessionDeletes: [] as unknown[],
    audits: [] as unknown[],
    locks: 0,
  }
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join(' ')
      if (sql.includes('pg_advisory_xact_lock')) {
        // pg_advisory_xact_lock returns PostgreSQL VOID, which Prisma $queryRaw cannot decode.
        if (!sql.includes('::text')) throw new Error('Failed to deserialize column of type void')
        state.locks += 1
        return [{ pg_advisory_xact_lock: '' }]
      }
      return [options.identity ?? {
        project_id: 'academy-db',
        branch_id: 'br-qa',
        database_name: 'academy_campus_247_qa',
      }]
    },
    auditLog: {
      findFirst: async () => (options.used ? { id: 'used' } : null),
      create: async (args: unknown) => {
        state.audits.push(args)
        return { id: 'audit' }
      },
    },
    user: {
      findMany: async () => users,
      updateMany: async (args: { where: { id: string } }) => {
        state.updates.push(args)
        return { count: users.some((user) => user.id === args.where.id) ? 1 : 0 }
      },
    },
    session: {
      deleteMany: async (args: unknown) => {
        state.sessionDeletes.push(args)
        return { count: 2 }
      },
    },
  }
  return {
    state,
    db: {
      $transaction: async <T>(work: (client: typeof tx) => Promise<T>) => work(tx),
    },
  }
}

async function expectCode(promise: Promise<unknown>, code: string) {
  try {
    await promise
    throw new Error('expected rejection')
  } catch (error) {
    expect(error).toBeInstanceOf(QaCampusResetError)
    expect((error as QaCampusResetError).code).toBe(code)
  }
}

describe('temporary QA campus password reset', () => {
  test('resets exactly the five named accounts, invalidates sessions and audits without the secret', async () => {
    const { db, state } = fixture()
    const result = await resetQaCampusPasswords({
      db: db as never,
      env,
      password: 'owner-chosen-password',
      authorizationCode: 'owner-only-code-123',
      hashPassword: () => 'salt:hash',
    })

    expect(result).toEqual({ ok: true, accounts: 5 })
    expect(state.locks).toBe(1)
    expect(state.updates).toHaveLength(5)
    expect(state.sessionDeletes).toEqual([{ where: { userId: { in: ['u0', 'u1', 'u2', 'u3', 'u4'] } } }])
    expect(state.audits).toHaveLength(1)
    expect(JSON.stringify(state.audits)).not.toContain('owner-chosen-password')
    expect(JSON.stringify(state.audits)).not.toContain('salt:hash')
  })

  test('production and non-isolated preview fail closed before any write', async () => {
    for (const badEnv of [
      { ...env, VERCEL_ENV: 'production' },
      { ...env, AACT_PREVIEW_DB_ISOLATED: 'false' },
      { ...env, AACT_QA_DB_IDENTITY: 'academy-db:br-qa:production_db' },
    ]) {
      const { db, state } = fixture()
      await expectCode(resetQaCampusPasswords({
        db: db as never,
        env: badEnv,
        password: 'owner-chosen-password',
      authorizationCode: 'owner-only-code-123',
        hashPassword: () => 'salt:hash',
      }), 'QA_RESET_DISABLED')
      expect(state.updates).toHaveLength(0)
    }
  })

  test('a different database identity fails closed inside the transaction', async () => {
    const { db, state } = fixture({
      identity: { project_id: 'academy-db', branch_id: 'br-other', database_name: 'academy_campus_247_qa' },
    })
    await expectCode(resetQaCampusPasswords({
      db: db as never,
      env,
      password: 'owner-chosen-password',
      authorizationCode: 'owner-only-code-123',
      hashPassword: () => 'salt:hash',
    }), 'QA_DATABASE_MISMATCH')
    expect(state.updates).toHaveLength(0)
  })

  test('missing, extra-role or inactive named accounts fail closed', async () => {
    const users = QA_CAMPUS_RESET_ACCOUNTS.map((account, index) => ({
      id: `u${index}`,
      email: account.email,
      role: index === 3 ? 'STUDENT' : account.role,
      status: 'ACTIVE',
    }))
    const { db, state } = fixture({ users })
    await expectCode(resetQaCampusPasswords({
      db: db as never,
      env,
      password: 'owner-chosen-password',
      authorizationCode: 'owner-only-code-123',
      hashPassword: () => 'salt:hash',
    }), 'QA_ACCOUNTS_MISMATCH')
    expect(state.updates).toHaveLength(0)
  })

  test('reuse after the first successful reset is refused', async () => {
    const { db, state } = fixture({ used: true })
    await expectCode(resetQaCampusPasswords({
      db: db as never,
      env,
      password: 'owner-chosen-password',
      authorizationCode: 'owner-only-code-123',
      hashPassword: () => 'salt:hash',
    }), 'QA_RESET_ALREADY_USED')
    expect(state.updates).toHaveLength(0)
    await expect(getQaCampusResetStatus({ db: db as never, env })).resolves.toEqual({
      ready: false,
      alreadyUsed: true,
      accounts: 5,
    })
  })
})

describe('temporary QA campus reset authorization', () => {
  test('missing or wrong owner code is refused before any write', async () => {
    for (const authorizationCode of ['', 'wrong-code-123456']) {
      const { db, state } = fixture()
      await expectCode(resetQaCampusPasswords({
        db: db as never,
        env,
        password: 'owner-chosen-password',
        authorizationCode,
        hashPassword: () => 'salt:hash',
      }), 'QA_RESET_UNAUTHORIZED')
      expect(state.updates).toHaveLength(0)
    }
  })

  test('missing owner-code configuration fails closed', async () => {
    const { db, state } = fixture()
    await expectCode(resetQaCampusPasswords({
      db: db as never,
      env: { ...env, QA_CAMPUS_RESET_CODE: '' },
      password: 'owner-chosen-password',
      authorizationCode: 'owner-only-code-123',
      hashPassword: () => 'salt:hash',
    }), 'QA_RESET_UNAUTHORIZED')
    expect(state.updates).toHaveLength(0)
  })
})

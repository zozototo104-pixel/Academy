import { Prisma, PrismaClient } from '@prisma/client'
import { after } from 'next/server'
import { dbTcpTarget, makeDbConnectionDiagnostics, probeDbTcp } from './db-connection-diagnostics'

const DATABASE_URL_CANDIDATES = [
  'DATABASE_URL',
  'DATABASE_POSTGRES_PRISMA_URL',
  'POSTGRES_PRISMA_URL',
  'DATABASE_POSTGRES_URL',
  'POSTGRES_URL',
  'DATABASE_POSTGRES_URL_NON_POOLING',
  'POSTGRES_URL_NON_POOLING',
  'DATABASE_SUPABASE_URL',
  'SUPABASE_URL',
]

if (!process.env.DATABASE_URL) {
  const fallback = DATABASE_URL_CANDIDATES.map((key) => process.env[key]).find((value) => value && /^postgres(ql)?:\/\//i.test(value.trim()))
  if (fallback) process.env.DATABASE_URL = fallback.trim()
}

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
}

const diagnosticsEnabled = process.env.AACT_DB_CONNECTION_DIAGNOSTICS === '1'
function createClient() {
  const log: (Prisma.LogLevel | Prisma.LogDefinition)[] =
    process.env.NODE_ENV === 'production' ? ['error', 'warn'] : ['query', 'error', 'warn']
  if (diagnosticsEnabled) log.push({ level: 'error', emit: 'event' })
  const client = new PrismaClient({ log })
  if (diagnosticsEnabled) {
    const target = dbTcpTarget(process.env.DATABASE_URL)
    const report = makeDbConnectionDiagnostics({
      // The native counters belong to this warm Prisma client only.
      metrics: () => client.$metrics.json(),
      probe: target ? () => probeDbTcp(target) : undefined,
      defer: after,
      log: record => console.warn('academy-db-connection-diagnostic', record),
    })
    client.$on('error', event => report(event.message))
  }
  return client
}

export const db = globalForPrisma.prisma ?? createClient()
if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = db

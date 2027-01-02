import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'
import { previewIdentityFailureDiagnostic, readPreviewIdentity, directNeonPreviewMigrationUrl, retryPreviewMigration } from './preview-migration-retry'

const deployCandidates = [
  // Prefer direct/unpooled URLs for Prisma schema operations.
  'DIRECT_URL',
  'DATABASE_URL_UNPOOLED',
  'DATABASE_POSTGRES_URL_NON_POOLING',
  'POSTGRES_URL_NON_POOLING',
  'DATABASE_POSTGRES_URL',
  'POSTGRES_URL',
  'DATABASE_POSTGRES_PRISMA_URL',
  'POSTGRES_PRISMA_URL',
  'DATABASE_URL',
  'DATABASE_SUPABASE_URL',
  'SUPABASE_URL',
]

const rawArgs = process.argv.slice(2)
const allowedArgs = new Set(['--generate', '--migrate', '--push', '--force-push'])
// Refuse unknown, duplicate or conflicting flags before resolving a database URL.
if (rawArgs.length > 1 || rawArgs.some(arg => !allowedArgs.has(arg))) {
  console.error('Prisma deploy refused: use at most one of --generate, --migrate, --push, --force-push.')
  process.exit(1)
}
// Explicit generation is read-only even in production and isolated Preview.
if (rawArgs[0] === '--generate') {
  const result = spawnSync('npx', ['prisma', 'generate', '--schema', 'prisma/schema.prisma'], {
    stdio: 'inherit', shell: process.platform === 'win32', env: process.env,
  })
  process.exit(result.status ?? 1)
}
const args = new Set(rawArgs)
const mutatesDatabase = args.size === 0 || args.has('--migrate') || args.has('--push') || args.has('--force-push')

// بوابة الأمان العليا: الترحيل التلقائي (بلا أعلام) لا يعمل إلا في إنتاج Vercel.
// لكن التشغيل الصريح بعلم (--migrate/--push/--force-push) مسموح في حالتين
// مقصودتين أصلاً في منطق السكربت بالأسفل: قاعدة Preview معزولة مُعلنة، أو
// تشغيل محلي بيد المشغّل خارج Vercel وCI. وقاعدة Preview المعزولة تحتاج العلم والتحقق من هوية Neon الفعلية، فأمر البناء يبقى
// بلا أعلام ويصل الترحيل إليها عبر shouldRunMigrateDeploy بالأسفل. سابقاً كانت
// البوابة تقتل حتى هذه الحالات بصمت ('skipped') فبدت خطوات التشغيل الموثقة معطّلة.
const hasExplicitMutationFlag = args.has('--migrate') || args.has('--push') || args.has('--force-push')
const isCiRun = String(process.env.CI || '').toLowerCase() === 'true' || String(process.env.GITHUB_ACTIONS || '').toLowerCase() === 'true'
const isIsolatedPreview = process.env.VERCEL_ENV === 'preview' && String(process.env.AACT_PREVIEW_DB_ISOLATED || '').toLowerCase() === 'true'
const isLocalOperatorRun = !process.env.VERCEL && !process.env.VERCEL_ENV && !isCiRun
const explicitMutationAllowed = hasExplicitMutationFlag && (isIsolatedPreview || isLocalOperatorRun)
// The flag permits the read-only attestation, not migration itself. The build
// command stays unchanged; no preview mutation may precede successful attestation.
const isolatedPreviewMigrationAllowed = isIsolatedPreview

if (process.env.VERCEL_ENV !== 'production' && mutatesDatabase && !explicitMutationAllowed && !isolatedPreviewMigrationAllowed) {
  console.log('skipped')
  console.log('prisma-deploy: no database change was made. Automatic migration runs only on Vercel production; for an isolated preview database set AACT_PREVIEW_DB_ISOLATED=true, and for a local database pass --migrate/--push explicitly outside Vercel/CI (a shell carrying VERCEL_ENV counts as a Vercel context, not a local one).')
  // Automatic builds still need a fresh client, even when database writes are forbidden.
  // Prisma generate reads the checked-out schema and does not connect to the database.
  if (args.size === 0) {
    const result = spawnSync('npx', ['prisma', 'generate', '--schema', 'prisma/schema.prisma'], {
      stdio: 'inherit',
      shell: process.platform === 'win32',
      env: process.env,
    })
    if (result.status !== 0) process.exit(result.status || 1)
    console.log('Prisma client generated from the current schema; database mutation skipped.')
  }
  process.exit(0)
}

if ((explicitMutationAllowed || isolatedPreviewMigrationAllowed) && process.env.VERCEL_ENV !== 'production') {
  console.warn('prisma-deploy: explicit database change requested outside Vercel production — target is the configured DATABASE_URL/DIRECT_URL. Make sure it is NOT the production database.')
}

function resolveDatabaseUrl() {
  for (const key of deployCandidates) {
    const value = process.env[key]
    if (value && /^postgres(ql)?:\/\//i.test(value.trim())) {
      if (key !== 'DATABASE_URL') console.log(`Using ${key} as DATABASE_URL for Prisma operations.`)
      return value.trim()
    }
  }
  throw new Error(
    `Missing PostgreSQL connection string. Set DATABASE_URL or one of: ${deployCandidates.filter((k) => k !== 'DATABASE_URL').join(', ')}`
  )
}

const env: NodeJS.ProcessEnv = {
  ...process.env,
  DATABASE_URL: resolveDatabaseUrl(),
}

// Prisma CLI uses directUrl for migration operations. Pin both datasource
// variables to the exact attested connection in Preview, so the CLI cannot
// silently choose another inherited DIRECT_URL after the read-only check.
if (isIsolatedPreview) {
  const migrationUrl = directNeonPreviewMigrationUrl(env.DATABASE_URL!)
  env.DATABASE_URL = migrationUrl
  env.DIRECT_URL = migrationUrl
}

async function attestPreviewMigrationTarget() {
  const expected = process.env.AACT_QA_DB_IDENTITY?.trim()
  const runtimeUrl = process.env.DATABASE_URL?.trim()
  const migrationUrl = env.DIRECT_URL?.trim()
  if (!expected || !/^[a-z0-9-]+:br-[a-z0-9-]+:[a-zA-Z0-9_-]+$/.test(expected) ||
      !runtimeUrl || !/^postgres(ql)?:\/\//i.test(runtimeUrl) || !migrationUrl) {
    console.error('QA identity configuration incomplete or invalid.')
    throw new Error('QA migration identity or explicit connection missing')
  }
  const { PrismaClient } = await import('@prisma/client')
  for (const datasourceUrl of new Set([runtimeUrl, migrationUrl])) {
    const client = new PrismaClient({ datasourceUrl })
    const stage = datasourceUrl === runtimeUrl ? (runtimeUrl === migrationUrl ? 'shared' : 'runtime') : 'migration'
    const started = Date.now()
    try {
      const [identity] = await readPreviewIdentity(() => client.$queryRaw<Array<{ project_id: string | null; branch_id: string | null; database_name: string }>>`
        SELECT current_setting('neon.project_id', true) AS project_id,
               current_setting('neon.branch_id', true) AS branch_id,
               current_database() AS database_name
      `, wait).catch((error: unknown) => {
        console.error(previewIdentityFailureDiagnostic(stage, Date.now() - started, error))
        throw error
      })
      if (!identity?.project_id || !identity.branch_id || !identity.database_name ||
          [identity.project_id, identity.branch_id, identity.database_name].join(':') !== expected) {
        console.error(datasourceUrl === runtimeUrl ? 'QA runtime identity mismatch.' : 'QA migration identity mismatch.')
        throw new Error('QA migration identity mismatch')
      }
    } finally { await client.$disconnect() }
  }
  console.log('QA_MIGRATION_IDENTITY_VERIFIED: runtime and exact migration connection match configured isolated QA.')
}

function run(command: string, args: string[]) {
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env,
  })
  if (result.status !== 0) process.exit(result.status || 1)
}

function isProductionDeployment() {
  return process.env.VERCEL_ENV === 'production'
}

function isPreviewDeployment() {
  return process.env.VERCEL_ENV === 'preview'
}

function isPreviewDatabaseIsolated() {
  return String(process.env.AACT_PREVIEW_DB_ISOLATED || '').toLowerCase() === 'true'
}

function isNonVercelCiBuild() {
  const isCi = String(process.env.CI || '').toLowerCase() === 'true' || String(process.env.GITHUB_ACTIONS || '').toLowerCase() === 'true'
  return isCi && !process.env.VERCEL
}

function committedMigrationDirectories() {
  const migrationsPath = 'prisma/migrations'
  if (!existsSync(migrationsPath)) return []
  return readdirSync(migrationsPath)
    .map((name) => join(migrationsPath, name))
    .filter((path) => statSync(path).isDirectory())
    .filter((path) => existsSync(join(path, 'migration.sql')))
}

function assertMigrationsAvailableForDeploy() {
  const migrations = committedMigrationDirectories()
  if (migrations.length > 0) return

  console.error('Refusing Prisma migrate deploy: prisma/migrations is missing or has no migration.sql files.')
  console.error('Create and commit a safe Prisma migration before deploying database changes.')
  process.exit(1)
}

function shouldRunMigrateDeploy(args: Set<string>) {
  if (isNonVercelCiBuild()) {
    if (args.has('--migrate')) console.warn('CI build: skipping migrate deploy')
    return false
  }

  if (isProductionDeployment()) return true

  if (isPreviewDeployment()) {
    if (isPreviewDatabaseIsolated()) return true
    if (args.has('--migrate')) {
      console.warn('Skipping Prisma migrate deploy in Vercel Preview because AACT_PREVIEW_DB_ISOLATED is not true.')
      console.warn('Set AACT_PREVIEW_DB_ISOLATED=true only when Preview DATABASE_URL/DIRECT_URL point to an isolated preview database.')
    }
    return false
  }

  return args.has('--migrate')
}

async function main() {
  if (isIsolatedPreview && !process.env.AACT_QA_DB_IDENTITY?.trim()) {
    throw new Error('Missing independent QA database identity')
  }
  run('npx', ['prisma', 'generate'])
  if (isIsolatedPreview && mutatesDatabase) await attestPreviewMigrationTarget()

  const runMigrateDeploy = shouldRunMigrateDeploy(args)
  if (runMigrateDeploy) {
    assertMigrationsAvailableForDeploy()
    const migration = ['prisma', 'migrate', 'deploy', '--schema', 'prisma/schema.prisma']
    if (!isIsolatedPreview) {
      run('npx', migration)
      process.exit(0)
    }
    // The exact runtime and migration connections were attested above.
    // Capture the CLI output only here to distinguish a busy advisory lock
    // from invalid SQL, connection failures and build configuration errors.
    const result = await retryPreviewMigration(() => {
      const child = spawnSync('npx', migration, { shell: process.platform === 'win32', env, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 })
      const output = String(child.stdout ?? '') + '\n' + String(child.stderr ?? '')
      process.stdout.write(output.replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, '[connection redacted]'))
      return { status: child.status, output }
    }, wait, delay => console.warn('QA migration advisory lock busy; retrying in '+(delay / 1000)+' seconds.'))
    process.exit(result.status ?? 1)
  }

  if (args.has('--push')) {
    run('npx', ['prisma', 'db', 'push'])
    process.exit(0)
  }

  if (args.has('--force-push')) {
    if (process.env.AACT_CONFIRM_DATA_LOSS !== 'YES') {
      console.error('Refusing destructive db push. Set AACT_CONFIRM_DATA_LOSS=YES to allow --accept-data-loss.')
      process.exit(1)
    }
    run('npx', ['prisma', 'db', 'push', '--accept-data-loss'])
    process.exit(0)
  }

  console.log('Prisma client generated. No schema mutation was run. Use --migrate, --push, or --force-push explicitly when needed.')
}
main().catch(() => {
  // Avoid logging URLs, credentials or database driver diagnostics.
  console.error('Prisma deploy refused: preview database identity could not be verified or deployment preparation failed.')
  process.exitCode = 1
})

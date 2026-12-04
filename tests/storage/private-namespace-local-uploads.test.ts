import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { storeFileBuffer } from '../../src/lib/storage'

// Regression for the isolated Chromium journey (run 46875647844): the
// student application uploads four documents under the private
// `admissions/` namespace. storeFileBuffer's private branch refused local
// storage whenever NODE_ENV was production — even with the experiment-only
// AACT_ALLOW_LOCAL_UPLOADS=true flag that the journey job sets — so the
// application failed with FILE_STORAGE_NOT_CONFIGURED although the flag
// was on. The flag must open the local fallback for private namespaces
// too; without it, production still refuses.
const previousEnv = new Map<string, string | undefined>()
const createdKeys: string[] = []

beforeEach(() => {
  for (const key of ['NODE_ENV', 'AACT_ALLOW_LOCAL_UPLOADS']) {
    previousEnv.set(key, process.env[key])
  }
  for (const key of ['AACT_S3_ENDPOINT', 'AACT_S3_BUCKET', 'AACT_S3_ACCESS_KEY_ID', 'AACT_S3_SECRET_ACCESS_KEY']) {
    delete process.env[key]
  }
})

afterEach(async () => {
  for (const [key, value] of previousEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  for (const key of createdKeys.splice(0)) {
    await rm(path.join(process.cwd(), '.data', 'private-uploads', key), { force: true })
  }
})

describe('private-namespace local uploads', () => {
  test('admissions document stores locally when the experiment flag is on', async () => {
    // Direct assignment fails the project's type check: @types/node marks
    // process.env.NODE_ENV readonly. Object.assign writes the same value
    // at runtime without tripping TS2540.
    Object.assign(process.env, { NODE_ENV: 'production' })
    process.env.AACT_ALLOW_LOCAL_UPLOADS = 'true'
    const stored = await storeFileBuffer({
      buffer: Buffer.from('%PDF-1.4 synthetic QA only'),
      fileName: 'qa-degree.pdf',
      mimeType: 'application/pdf',
      namespace: 'admissions/degree',
    })
    createdKeys.push(stored.key)
    expect(stored.provider).toBe('local')
    expect(stored.key.startsWith('admissions/degree/')).toBe(true)
  })

  test('admissions document still refuses local storage in production without the flag', async () => {
    Object.assign(process.env, { NODE_ENV: 'production' })
    delete process.env.AACT_ALLOW_LOCAL_UPLOADS
    await expect(storeFileBuffer({
      buffer: Buffer.from('%PDF-1.4 synthetic QA only'),
      fileName: 'qa-degree.pdf',
      mimeType: 'application/pdf',
      namespace: 'admissions/degree',
    })).rejects.toThrow('PRIVATE_FILE_STORAGE_NOT_CONFIGURED')
  })
})

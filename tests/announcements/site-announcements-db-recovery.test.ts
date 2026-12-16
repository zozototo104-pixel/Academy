import { expect, mock, test } from 'bun:test'
import { Prisma } from '@prisma/client'
import { retryDbReadOnce } from '../../src/lib/db-connection-errors'

let outcomes: Array<Error | { value: string }> = []
let calls = 0
let cached: unknown
mock.module('@/lib/db', () => ({
  db: { setting: { findUnique: async () => {
    calls++
    const next = outcomes.shift()
    if (next instanceof Error) throw next
    if (!next) throw new Error('Unexpected database read')
    return next
  } } },
}))
mock.module('next/cache', () => ({
  // Simulate the cache boundary: resolved results are stored; rejections aren't.
  unstable_cache: (load: () => Promise<unknown>) => async () => cached ??= await load(),
  revalidateTag: () => { cached = undefined },
}))
const { getActiveSiteAnnouncementsCached } = await import('@/lib/site-announcements')

test('a briefly unreachable database still returns real announcements on one retry', async () => {
  cached = undefined
  calls = 0
  outcomes = [new Prisma.PrismaClientInitializationError("\nCan't reach database server at \`127.0.0.1:1\`\n", 'fixture'),
    { value: JSON.stringify([{ id: 'fixture', title: 'إعلان', summary: 'ملخص', body: '', display: 'TICKER', active: true }]) }]
  expect(await getActiveSiteAnnouncementsCached()).toMatchObject([{ id: 'fixture' }])
  expect(calls).toBe(2)
})

test('pool exhaustion does not retry or cache an empty answer', async () => {
  cached = undefined
  calls = 0
  const exhausted = Object.assign(new Error('fixture'), { code: 'P2024' })
  outcomes = [exhausted, { value: JSON.stringify([{ id: 'restored', title: 'إعلان', summary: 'ملخص', body: '', display: 'TICKER', active: true }]) }]
  await expect(getActiveSiteAnnouncementsCached()).rejects.toBe(exhausted)
  expect(calls).toBe(1)
  expect(await getActiveSiteAnnouncementsCached()).toMatchObject([{ id: 'restored' }])
  expect(calls).toBe(2)
})

test('read retries are bounded, and a programming error is not retried', async () => {
  const untyped = new Error("Can't reach database server at \`127.0.0.1:1\`")
  let untypedCalls = 0
  await expect(retryDbReadOnce(async () => { untypedCalls++; throw untyped })).rejects.toBe(untyped)
  expect(untypedCalls).toBe(1)
  for (const [code, expected] of [['P1017', 2], ['P2025', 1], ['P1000', 1]] as const) {
    let count = 0
    const error = Object.assign(new Error('fixture'), { code })
    await expect(retryDbReadOnce(async () => { count++; throw error })).rejects.toBe(error)
    expect(count).toBe(expected)
  }
})

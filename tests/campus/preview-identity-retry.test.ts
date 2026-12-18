import { expect, test } from 'bun:test'
import { readPreviewIdentity } from '../../scripts/preview-migration-retry'

test('a transient connection can recover before identity comparison', async () => {
  const waits: number[] = []
  let calls = 0
  const result = await readPreviewIdentity(async () => {
    if (++calls === 1) throw { errorCode: 'P1001' }
    return 'wrong identity'
  }, async ms => waits.push(ms))
  expect(result).toBe('wrong identity')
  expect(waits).toEqual([2000])
})

test('identity probe stops on auth errors and bounds connection retries', async () => {
  for (const code of ['P1000', 'P1002', 'P1017', 'UNKNOWN']) {
    let calls = 0
    const failure = Object.assign(new Error('probe failed'), { code })
    await expect(readPreviewIdentity(async () => {
      calls++
      throw failure
    }, async () => {})).rejects.toThrow('probe failed')
    expect(calls).toBe(['P1002', 'P1017'].includes(code) ? 3 : 1)
  }
})

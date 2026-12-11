import { beforeEach, expect, mock, test } from 'bun:test'

let address = 'student@example.test'
let writes = 0
let rejectWrite = false
mock.module('@/lib/db', () => ({ db: {
  user: { findUnique: async () => ({ email:address }) },
  notification: { create: async () => {
    if (rejectWrite) throw Error('isolated persistence rejection')
    writes++
    return { id:'synthetic-notice' }
  } },
} }))

const { notify } = await import('../../src/lib/notify')
beforeEach(() => { address = 'student@example.test'; writes = 0; rejectWrite = false })

test('confirms only a persisted in-app notification', async () => {
  expect(await notify('student','FOLLOW_UP','title','body')).toBe(true)
  expect(writes).toBe(1)
})
test('skipped and failed in-app notifications have no positive receipt', async () => {
  address = 'student@aact.test'
  expect(await notify('student','FOLLOW_UP','title','body')).toBe(false)
  address = 'student@example.test'
  rejectWrite = true
  expect(await notify('student','FOLLOW_UP','title','body')).toBe(false)
  expect(await notify(null,'FOLLOW_UP','title','body')).toBe(false)
  expect(writes).toBe(0)
})

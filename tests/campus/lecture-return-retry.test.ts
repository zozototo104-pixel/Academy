import { expect, test } from 'bun:test'
import { retryReadOnReconnect } from '../../src/components/campus/lecture-return-retry'

const settled = () => new Promise<void>(resolve => setTimeout(resolve, 0))
const online = (events: EventTarget) => events.dispatchEvent(new Event('online'))

test('retries one failed read when the tab comes back online', async () => {
  const events = new EventTarget()
  let reads = 0
  retryReadOnReconnect(async () => ++reads === 2, new AbortController().signal, events)
  await settled()
  expect(reads).toBe(1)
  online(events)
  online(events)
  await settled()
  expect(reads).toBe(2)
  online(events)
  expect(reads).toBe(2)
})

test('does not lose a reconnect that arrives while the failed response is pending', async () => {
  const events = new EventTarget()
  let finish!: (ok: boolean) => void
  let reads = 0
  retryReadOnReconnect(async () => ++reads === 1 ?
    new Promise<boolean>(resolve => { finish = resolve }) : true, new AbortController().signal, events)
  online(events)
  expect(reads).toBe(1)
  finish(false)
  await settled()
  expect(reads).toBe(2)
})

test('never retries after deliberate cleanup, success or a second failure', async () => {
  for (const mode of ['abort', 'dispose', 'success', 'still-offline']) {
    const events = new EventTarget()
    const ctrl = new AbortController()
    let reads = 0
    const stop = retryReadOnReconnect(async () => { reads++; return mode === 'success' }, ctrl.signal, events)
    await settled()
    if (mode === 'abort') ctrl.abort()
    if (mode === 'dispose') stop()
    online(events)
    await settled()
    online(events)
    await settled()
    expect(reads).toBe(mode === 'still-offline' ? 2 : 1)
  }
})

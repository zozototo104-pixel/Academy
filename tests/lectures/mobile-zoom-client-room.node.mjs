import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { GET } from '../../src/app/lecture-room/[sessionId]/route.ts'

const script = readFileSync(new URL('../../public/lecture-room-client.js', import.meta.url), 'utf8')
const fixture = Object.freeze({
  signature: 'fixture-signature-never-render',
  sdkKey: 'fixture-app-key',
  meetingNumber: '123456789',
  userName: 'fixture-personal-name',
  password: 'fixture-passcode-never-render',
})
const base = 'https://source.zoom.us/6.2.0'
const vendorScripts = ['react', 'react-dom', 'react-redux', 'redux', 'redux-thunk']
  .map(x => `${base}/lib/vendor/${x}.min.js`)
  .concat(`${base}/zoom-meeting-6.2.0.min.js`)
const secretError = 'raw vendor error with fixture-passcode-never-render'
const untilMicrotasksSettle = () => new Promise(resolve => setImmediate(resolve))

function stubElement() {
  return {
    listeners: new Map(),
    disabled: false,
    hidden: false,
    textContent: '',
    addEventListener(type, fn) { this.listeners.set(type, fn) },
    click() { return this.listeners.get('click')?.({ preventDefault() {} }) },
    remove() {},
  }
}

function harness({ serverStatus = 200, payload = { zoomSdk: fixture }, autoLoad = true, pendingAuth = false, pendingLanguage = false, returnHref = '/dashboard?tab=lectures' } = {}) {
  const ids = ['academy-room', 'academy-room-status', 'academy-room-join', 'academy-room-reload', 'academy-room-leave']
  const [room, status, join, reload, back] = ids.map(stubElement)
  back.getAttribute = name => name === 'href' ? returnHref : null
  const elements = Object.fromEntries(ids.map((id, i) => [id, [room, status, join, reload, back][i]]))
  const requests = []
  const assets = []
  const scripts = []
  const departures = []
  const windowEvents = new Map()
  const timers = new Map()
  const sdkEvents = new Map()
  const zoom = { joinCalls: [], options: null, setup: [] }
  let timer = 0
  let authResolve
  let languageResolve, languageReject
  const storage = new Proxy({}, { get() { throw new Error('room must not touch browser storage') } })
  const global = {
    window: {
      addEventListener: (type, fn) => windowEvents.set(type, fn),
      location: {
        pathname: '/lecture-room/session-123',
        origin: 'https://academy.example.test',
        replace: (value) => departures.push(value),
        reload: () => departures.push('reload'),
      },
      crossOriginIsolated: false,
      localStorage: storage,
      sessionStorage: storage,
      postMessage() { throw new Error('room must not message third parties') },
      ZoomMtg: {
        preLoadWasm() { zoom.setup.push('preload') },
        prepareWebSDK() { zoom.setup.push('prepare') },
        i18n: { load(language) {
          zoom.setup.push(language)
          return pendingLanguage ? new Promise((resolve, reject) => { languageResolve = resolve; languageReject = reject }) : Promise.resolve()
        } },
        init(options) { zoom.options = options },
        inMeetingServiceListener(type, cb) { sdkEvents.set(type, cb) },
        join(options) { zoom.joinCalls.push(options) },
        leaveMeeting(options) { zoom.leaveOptions = options },
      },
    },
    document: {
      getElementById: (id) => elements[id],
      createElement: stubElement,
      head: { appendChild: (element) => {
        assets.push(element.src)
        scripts.push(element)
        if (autoLoad) queueMicrotask(() => element.onload())
      } },
    },
    AbortController,
    URL,
    localStorage: storage,
    sessionStorage: storage,
    setTimeout: (fn, ms) => { timers.set(++timer, { fn, ms }); return timer },
    clearTimeout: (id) => timers.delete(id),
    fetch: (url, options) => {
      requests.push({ url, options })
      const result = { status: serverStatus, ok: serverStatus === 200, json: () => Promise.resolve(payload) }
      return pendingAuth
        ? new Promise(resolve => { authResolve = () => resolve(result) })
        : Promise.resolve(result)
    },
    console: new Proxy({}, { get() { throw new Error('room must not log meeting data') } }),
  }
  vm.runInNewContext(script, global)
  function expire(ms) {
    for (const [id, entry] of timers) {
      if (entry.ms === ms) { timers.delete(id); entry.fn() }
    }
  }
  return { room, status, join, reload, back, assets, scripts, requests, departures, zoom, sdkEvents, windowEvents, expire, finishAuth: () => authResolve?.(), finishLanguage: () => languageResolve?.(), rejectLanguage: () => languageReject?.(new Error(secretError)) }
}

test('credential-free HTML shell has a mobile viewport, accessible controls, and fixed Academy return', async () => {
  const request = new Request('https://academy.example.test/lecture-room/session-123?pwd=ignore-this')
  const response = await GET(request, { params: Promise.resolve({ sessionId: 'session-123' }) })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'private, no-store')
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  assert.match(response.headers.get('x-robots-tag'), /noindex/)
  const html = await response.text()
  assert.match(html, /width=device-width,initial-scale=1,viewport-fit=cover/)
  assert.match(html, /flex-wrap: *wrap/)
  assert.match(html, /role="status" aria-live="polite"/)
  assert.match(html, /href="\/dashboard\?tab=lectures"/)
  assert.doesNotMatch(html, /session-123|ignore-this|zoom\.us|iframe|signature/)
  const bad = await GET(request, { params: Promise.resolve({ sessionId: '<invalid>' }) })
  assert.equal(bad.status, 404)
})

test('a scoped campus entry returns to its own board, including during SDK departure', async () => {
  const returnHref = '/campus/lectures/program_A?view=meetings'
  const request = new Request('https://academy.example.test/lecture-room/session-123?campusProgram=program_A')
  const response = await GET(request, { params: Promise.resolve({ sessionId: 'session-123' }) })
  assert.ok((await response.text()).includes('href="' + returnHref + '"'))

  const beforeJoin = harness({ returnHref })
  beforeJoin.back.click()
  assert.deepEqual(beforeJoin.departures, [returnHref])
  assert.equal(beforeJoin.requests.length, 0)

  const h = harness({ returnHref })
  await h.join.click()
  assert.equal(h.zoom.options.leaveUrl, 'https://academy.example.test' + returnHref)
  h.zoom.options.success()
  h.back.click()
  assert.deepEqual(h.departures, [])
  h.zoom.leaveOptions.success()
  assert.deepEqual(h.departures, [returnHref])
  assert.equal(h.requests.length, 1)
})

test('invalid or ambiguous campus return hints retain the regular lecture destination', async () => {
  for (const query of ['campusProgram=', 'campusProgram=program.A', 'campusProgram=one&campusProgram=two', 'programId=one']) {
    const request = new Request('https://academy.example.test/lecture-room/session-123?' + query)
    const response = await GET(request, { params: Promise.resolve({ sessionId: 'session-123' }) })
    assert.match(await response.text(), /href="\/dashboard\?tab=lectures"/)
  }
  const h = harness({ returnHref: '/dashboard?tab=messages' })
  h.back.click()
  assert.deepEqual(h.departures, ['/dashboard?tab=lectures'])
})

test('explicit user tap requests the credentials exactly once and starts pinned Client View only', async () => {
  const h = harness()
  assert.equal(h.requests.length, 0)
  assert.deepEqual(h.assets, [])
  await Promise.all([h.join.click(), h.join.click()])
  assert.equal(h.requests.length, 1)
  assert.equal(h.requests[0].url, '/api/my/lectures/session-123/join?view=client')
  const options = h.requests[0].options
  assert.equal(options.credentials, 'same-origin')
  assert.equal(options.mode, 'same-origin')
  assert.equal(options.cache, 'no-store')
  assert.equal(options.redirect, 'error')
  assert.equal(options.method, 'POST')
  assert.equal(options.body, undefined)
  assert.deepEqual(h.assets, vendorScripts)
  assert.deepEqual(h.zoom.setup, ['preload', 'prepare', 'en-US'])
  assert.equal(h.zoom.options.leaveUrl, 'https://academy.example.test/dashboard?tab=lectures')
  assert.equal(h.zoom.options.leaveOnPageUnload, true)
  assert.equal(h.zoom.options.disableCORP, true)
  assert.equal(h.zoom.joinCalls.length, 0)
  h.zoom.options.success()
  h.zoom.options.success()
  assert.equal(h.zoom.joinCalls.length, 1)
  const args = h.zoom.joinCalls[0]
  assert.equal(args.signature, fixture.signature)
  assert.equal(args.meetingNumber, fixture.meetingNumber)
  assert.equal(args.userName, fixture.userName)
  assert.equal(args.passWord, fixture.password)
  assert.equal(args.password, undefined)
  assert.doesNotMatch(h.status.textContent, /fixture|https:/)
  h.expire(25_000)
  assert.match(h.status.textContent, /بانتظار المضيف/)
  assert.equal(h.join.disabled, true)
  assert.equal(h.zoom.leaveOptions, undefined)
  h.sdkEvents.get('onUserIsInWaitingRoom')()
  assert.equal(h.room.hidden, true)
  assert.equal(h.requests.length, 1)
  assert.deepEqual(h.departures, [])
})

test('scope/unauthorized failure does not load Zoom or echo error details', async () => {
  for (const code of [401, 403, 404, 429]) {
    const h = harness({ serverStatus: code, payload: { error: secretError } })
    await h.join.click()
    assert.equal(h.requests.length, 1)
    assert.equal(h.join.disabled, false)
    assert.equal(h.assets.length, 0)
    assert.doesNotMatch(h.status.textContent, /fixture|vendor/)
  }
})

test('transport watchdog invalidates late response and permits a fresh request only before SDK', async () => {
  const h = harness({ pendingAuth: true })
  const pending = h.join.click()
  h.expire(20_000)
  assert.equal(h.requests[0].options.signal.aborted, true)
  assert.equal(h.join.disabled, false)
  h.finishAuth()
  await pending
  assert.equal(h.assets.length, 0)
  assert.equal(h.zoom.joinCalls.length, 0)
})

test('no overlapping singleton after SDK startup hangs, and stale init never calls join', async () => {
  const h = harness()
  await h.join.click()
  h.expire(20_000)
  assert.equal(h.join.disabled, true)
  assert.equal(h.reload.hidden, false)
  await h.join.click()
  assert.equal(h.requests.length, 1)
  h.zoom.options.success()
  assert.equal(h.zoom.joinCalls.length, 0)
  h.reload.click()
  assert.deepEqual(h.departures, ['reload'])
})

test('failed CDN download retries only after it has failed and never falls back off Academy', async () => {
  const h = harness({ autoLoad: false })
  const attempt = h.join.click()
  await untilMicrotasksSettle()
  assert.equal(h.assets.length, 1)
  h.scripts[0].onerror()
  await attempt
  assert.equal(h.join.disabled, false)
  assert.ok(h.reload.hidden)
  assert.deepEqual(h.departures, [])
})

test('failed or stale join callback does not print raw SDK output or leave parallel client running', async () => {
  const h = harness()
  await h.join.click()
  h.zoom.options.success()
  h.zoom.joinCalls[0].error(secretError)
  assert.equal(h.room.hidden, false)
  assert.equal(h.reload.hidden, false)
  assert.doesNotMatch(h.status.textContent, /fixture|vendor/)
  h.zoom.joinCalls[0].success()
  assert.equal(h.zoom.leaveOptions.confirm, false)
  assert.deepEqual(h.departures, [])
})

test('return during SDK join leaves once, and bfcache restore reloads rather than rejoining', async () => {
  const h = harness()
  await h.join.click()
  h.zoom.options.success()
  h.back.click()
  h.back.click()
  assert.equal(h.zoom.leaveOptions.confirm, false)
  h.zoom.leaveOptions.success()
  h.expire(2000)
  assert.deepEqual(h.departures, ['/dashboard?tab=lectures'])
  h.windowEvents.get('pagehide')()
  h.windowEvents.get('pageshow')({ persisted: true })
  assert.deepEqual(h.departures, ['/dashboard?tab=lectures', 'reload'])
  assert.equal(h.requests.length, 1)
})


test('Client View does not initialize until its language resources finish', async () => {
  const h = harness({ pendingLanguage: true })
  const joining = h.join.click()
  await untilMicrotasksSettle()
  assert.deepEqual(h.zoom.setup, ['preload', 'prepare', 'en-US'])
  assert.equal(h.zoom.options, null)
  assert.equal(h.zoom.joinCalls.length, 0)
  h.finishLanguage()
  await joining
  assert.ok(h.zoom.options)
  h.zoom.options.success()
  assert.equal(h.zoom.joinCalls.length, 1)
})

test('failed and timed-out language loads cannot initialize a stale room', async () => {
  for (const timeout of [false, true]) {
    const h = harness({ pendingLanguage: true })
    const joining = h.join.click()
    await untilMicrotasksSettle()
    if (timeout) {
      h.expire(20_000)
      h.finishLanguage()
    } else h.rejectLanguage()
    await joining
    assert.equal(h.zoom.options, null)
    assert.equal(h.zoom.joinCalls.length, 0)
    assert.equal(h.reload.hidden, false)
    assert.doesNotMatch(h.status.textContent, /fixture-passcode/)
  }
})

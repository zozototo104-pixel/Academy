import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { GET } from '../../src/app/meetings/claimed/[inviteId]/room/route.ts'

const script = readFileSync(new URL('../../public/meeting-room-client.js', import.meta.url), 'utf8')
const fixture = Object.freeze({
  signature: 'fixture-signature-never-render',
  sdkKey: 'fixture-app-key',
  meetingNumber: '123456789',
  userName: 'fixture-personal-name',
  password: 'fixture-passcode-never-render',
})
const base = 'https://source.zoom.us/6.2.0'
const vendorScripts = ['react', 'react-dom', 'react-redux', 'redux', 'redux-thunk']
  .map((name) => `${base}/lib/vendor/${name}.min.js`)
  .concat(`${base}/zoom-meeting-6.2.0.min.js`)
const secretError = 'raw vendor error with fixture-passcode-never-render'
const settle = () => new Promise((resolve) => setImmediate(resolve))

function stubElement() {
  const classes = new Set()
  return {
    listeners: new Map(),
    disabled: false,
    hidden: false,
    textContent: '',
    classList: {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      contains: (name) => classes.has(name),
    },
    addEventListener(type, fn) { this.listeners.set(type, fn) },
    click() { return this.listeners.get('click')?.({ preventDefault() {} }) },
    remove() {},
  }
}

function harness({
  inviteId = 'invite-1',
  returnHref = `/meetings/claimed/${inviteId}`,
  serverStatus = 200,
  payload = { zoomSdk: fixture },
  autoLoad = true,
  pendingAuth = false,
  pendingLanguage = false,
} = {}) {
  const ids = [
    'academy-meeting-room',
    'academy-meeting-status',
    'academy-meeting-join',
    'academy-meeting-reload',
    'academy-meeting-leave',
  ]
  const [room, status, join, reload, back] = ids.map(stubElement)
  back.getAttribute = (name) => name === 'href' ? returnHref : null
  const elements = Object.fromEntries(ids.map((id, i) => [id, [room, status, join, reload, back][i]]))
  const requests = []
  const assets = []
  const scripts = []
  const departures = []
  const windowEvents = new Map()
  const timers = new Map()
  const sdkEvents = new Map()
  const order = []
  const zoom = { joinCalls: [], options: null, setup: [], leaveCalls: 0, currentUserCalls: 0, currentUserError: false, currentUser: { audio: '', muted: true } }
  let timer = 0
  let authResolve
  let languageResolve
  let languageReject
  let mediaCalls = 0
  const storage = new Proxy({}, { get() { throw new Error('room must not touch browser storage') } })
  const global = {
    window: {
      addEventListener: (type, fn) => windowEvents.set(type, fn),
      location: {
        pathname: `/meetings/claimed/${inviteId}/room`,
        origin: 'https://academy.example.test',
        replace: (value) => departures.push(value),
        reload: () => departures.push('reload'),
      },
      crossOriginIsolated: false,
      localStorage: storage,
      sessionStorage: storage,
      ZoomMtg: {
        preLoadWasm() { zoom.setup.push('preload') },
        prepareWebSDK() { zoom.setup.push('prepare') },
        i18n: { load(language) {
          zoom.setup.push(language)
          return pendingLanguage
            ? new Promise((resolve, reject) => { languageResolve = resolve; languageReject = reject })
            : Promise.resolve()
        } },
        init(options) { zoom.options = options },
        inMeetingServiceListener(type, cb) { order.push(`listen:${type}`); sdkEvents.set(type, cb) },
        join(options) { order.push('join'); zoom.joinCalls.push(options) },
        leaveMeeting(options) { zoom.leaveCalls += 1; zoom.leaveOptions = options; zoom.onLeave?.() },
        getCurrentUser(options) { zoom.currentUserCalls += 1; if (zoom.currentUserError) options?.error?.(new Error(secretError)); else options?.success?.({ result: { currentUser: zoom.currentUser } }) },
      },
    },
    navigator: {
      mediaDevices: {
        // The Academy must never preflight devices: attendance is not
        // conditional on camera/mic, and Zoom's native controls own each
        // permission choice. Any call here is a regression (and would be a
        // second prompt / orphan-stream risk).
        getUserMedia: async () => {
          mediaCalls += 1
          throw Object.assign(new Error(secretError), { name: 'NotAllowedError' })
        },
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
      const result = { status: serverStatus, ok: serverStatus >= 200 && serverStatus < 300, json: () => Promise.resolve(payload) }
      return pendingAuth
        ? new Promise((resolve) => { authResolve = () => resolve(result) })
        : Promise.resolve(result)
    },
    console: new Proxy({}, { get() { throw new Error('room must not log meeting data') } }),
  }
  vm.runInNewContext(script, global)
  function expire(ms) {
    for (const [id, entry] of [...timers]) {
      if (entry.ms === ms) { timers.delete(id); entry.fn() }
    }
  }
  return {
    room, status, join, reload, back, assets, scripts, requests, departures,
    zoom, sdkEvents, windowEvents, order, expire,
    mediaCalls: () => mediaCalls,
    finishAuth: () => authResolve?.(),
    finishLanguage: () => languageResolve?.(),
    rejectLanguage: () => languageReject?.(new Error(secretError)),
  }
}


async function enterMeeting(h) {
  await Promise.all([h.join.click(), h.join.click()])
  h.zoom.options.success()
  assert.equal(h.zoom.joinCalls.length, 1)
  h.zoom.joinCalls[0].success()
  h.sdkEvents.get('onMeetingStatus')({ status: 2 })
  assert.equal(h.mediaCalls(), 0, 'Academy must not preflight camera/mic')
  assert.equal(h.requests.length, 1)
  assert.equal(h.zoom.leaveCalls, 0)
  assert.deepEqual(h.departures, [])
}

test('credential-free shell stays in Academy and returns to platform or campus claimed invite', async () => {
  for (const [query, href] of [
    ['', '/meetings/claimed/invite-1'],
    ['?presentation=campus', '/campus/meeting/claimed/invite-1'],
    ['?presentation=other', '/meetings/claimed/invite-1'],
    ['?presentation=campus&presentation=campus', '/meetings/claimed/invite-1'],
  ]) {
    const response = await GET(
      new Request(`https://academy.example.test/meetings/claimed/invite-1/room${query}`),
      { params: Promise.resolve({ inviteId: 'invite-1' }) },
    )
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'private, no-store')
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
    const html = await response.text()
    assert.match(html, /width=device-width,initial-scale=1,viewport-fit=cover/)
    assert.match(html, /لا تحتاج إلى حساب أو تطبيق Zoom/)
    assert.match(html, /دخول الاجتماع الآن/)
    assert.match(html, /الكاميرا والميكروفون اختياريان/)
    assert.match(html, /رفض أيٍّ منهما لا يمنع حضورك/)
    assert.ok(html.includes(`href="${href}"`))
    assert.doesNotMatch(html, /signature|passcode|zoom\.us|iframe/)
  }
  const bad = await GET(
    new Request('https://academy.example.test/meetings/claimed/bad/room'),
    { params: Promise.resolve({ inviteId: '<invalid>' }) },
  )
  assert.equal(bad.status, 404)
})

test('camera denied but audio allowed still enters; camera stays optional', async () => {
  const h = harness()
  // Native Zoom outcome: computer-audio channel joined, video off/denied.
  h.zoom.currentUser = { audio: 'computer', muted: true, bVideoOn: false }
  await enterMeeting(h)
  assert.equal(h.room.hidden, false)
  assert.match(h.status.textContent, /أكّد Zoom اتصال قناة صوت الكمبيوتر/)
  assert.match(h.status.textContent, /الكاميرا اختيارية، ورفضها لا يمنع حضورك/)
})

test('mic denied can still hear; guidance never claims the mic works or auto-unmutes', async () => {
  const h = harness()
  // Receive-only computer audio: channel connected, local mic muted/denied.
  h.zoom.currentUser = { audio: 'computer', muted: true }
  await enterMeeting(h)
  assert.match(h.status.textContent, /أكّد Zoom اتصال قناة صوت الكمبيوتر/)
  assert.match(h.status.textContent, /الميكروفون قد يبقى مكتومًا أو غير مسموح/)
  assert.match(h.status.textContent, /فعّله لاحقًا من تحكم Zoom/)
  const args = h.zoom.joinCalls[0]
  assert.deepEqual(Object.keys(args).sort(), ['error', 'meetingNumber', 'passWord', 'signature', 'success', 'userName'])
  assert.doesNotMatch(script, /navigator\.mediaDevices/)
})

test('no devices still attends as listener, then later native activation is recognised', async () => {
  const h = harness()
  h.zoom.currentUser = { audio: '', muted: true }
  await enterMeeting(h)
  assert.equal(h.room.hidden, false)
  assert.match(h.status.textContent, /الكاميرا والميكروفون اختياريان/)
  h.expire(25_000)
  assert.equal(h.room.hidden, false)
  assert.equal(h.join.hidden, true)
  assert.equal(h.zoom.leaveCalls, 0)
  assert.match(h.status.textContent, /يمكنك البقاء مستمعًا بلا كاميرا أو ميكروفون/)

  // Another participant's payload is only a trigger to re-read local state;
  // it must never be mistaken for this guest's audio.
  const callsBefore = h.zoom.currentUserCalls
  h.sdkEvents.get('onUserUpdate')({ userId: 99, audio: 'computer', muted: false })
  assert.ok(h.zoom.currentUserCalls > callsBefore)
  assert.match(h.status.textContent, /لم يؤكد Zoom اتصال قناة الصوت بعد/)

  // Arbitrary local strings are unconfirmed too, even when another
  // participant's event payload claims computer audio.
  for (const audio of ['phone', 'unknown', 'undefined', 'unsupported', 'random-channel', 'COMPUTER', ' computer ']) {
    h.zoom.currentUser = { audio, muted: false }
    h.sdkEvents.get('onUserUpdate')({ userId: 99, audio: 'computer', muted: false })
    assert.equal(h.room.classList.contains('is-audio-pending'), true)
    assert.match(h.status.textContent, /لم يؤكد Zoom اتصال قناة الصوت بعد/)
    assert.doesNotMatch(h.status.textContent, /أكّد Zoom اتصال قناة صوت الكمبيوتر/)
  }

  // Guest later enables audio from Zoom's native control: only the SDK
  // current-user channel changes the Arabic guidance, and it stays visible.
  h.zoom.currentUser = { audio: 'computer', muted: true }
  h.sdkEvents.get('onUserUpdate')({ userId: 99, audio: '', muted: true })
  assert.equal(h.room.hidden, false)
  assert.match(h.status.textContent, /أكّد Zoom اتصال قناة صوت الكمبيوتر/)

  // If local SDK state becomes unprovable, do not keep claiming connection.
  h.zoom.currentUserError = true
  h.sdkEvents.get('onUserUpdate')({ userId: 99, audio: 'computer', muted: false })
  assert.match(h.status.textContent, /لم يؤكد Zoom اتصال قناة الصوت بعد/)
  assert.doesNotMatch(h.status.textContent, /fixture|vendor/)
})

test('one tap makes exactly one claimed join request and pinned Client View join', async () => {
  const h = harness()
  assert.equal(h.requests.length, 0)
  assert.deepEqual(h.assets, [])
  await Promise.all([h.join.click(), h.join.click()])
  assert.equal(h.mediaCalls(), 0)
  assert.equal(h.requests.length, 1)
  assert.equal(h.requests[0].url, '/api/meetings/claimed/invite-1')
  const options = h.requests[0].options
  assert.equal(options.method, 'POST')
  assert.equal(options.credentials, 'same-origin')
  assert.equal(options.mode, 'same-origin')
  assert.equal(options.cache, 'no-store')
  assert.equal(options.redirect, 'error')
  assert.deepEqual(JSON.parse(options.body), { action: 'join' })
  assert.deepEqual(h.assets, vendorScripts)
  assert.deepEqual(h.zoom.setup, ['preload', 'prepare', 'en-US'])
  assert.equal(h.zoom.options.leaveUrl, 'https://academy.example.test/meetings/claimed/invite-1')
  assert.equal(h.zoom.joinCalls.length, 0)
  h.zoom.options.success()
  h.zoom.options.success()
  assert.equal(h.zoom.joinCalls.length, 1)
  assert.ok(h.order.indexOf('listen:onUserUpdate') < h.order.indexOf('join'))
  assert.ok(h.order.indexOf('listen:onMeetingStatus') < h.order.indexOf('join'))
  const args = h.zoom.joinCalls[0]
  assert.equal(args.signature, fixture.signature)
  assert.equal(args.meetingNumber, fixture.meetingNumber)
  assert.equal(args.userName, fixture.userName)
  assert.equal(args.passWord, fixture.password)
  assert.equal(args.password, undefined)
  assert.doesNotMatch(h.status.textContent, /fixture|https:/)
})

test('meeting entry does not clear Arabic audio guidance until SDK audio evidence', async () => {
  const h = harness()
  await h.join.click()
  h.zoom.options.success()
  h.zoom.joinCalls[0].success()
  h.sdkEvents.get('onMeetingStatus')({ status: 2 })
  assert.equal(h.room.hidden, false)
  assert.equal(h.room.classList.contains('is-audio-pending'), true)
  assert.match(h.status.textContent, /دخلت الاجتماع/)
  h.expire(25_000)
  assert.match(h.status.textContent, /لم يؤكد Zoom اتصال قناة الصوت بعد/)
  assert.equal(h.room.hidden, false)
  h.zoom.currentUser = { audio: 'computer', muted: true }
  h.sdkEvents.get('onUserUpdate')({ userId: 42 })
  assert.equal(h.room.hidden, false)
  assert.equal(h.room.classList.contains('is-audio-pending'), true)
  assert.match(h.status.textContent, /أكّد Zoom اتصال قناة صوت الكمبيوتر/)
  h.zoom.currentUser = { audio: '', muted: true }
  h.sdkEvents.get('onUserUpdate')({ userId: 42 })
  assert.equal(h.room.hidden, false)
  assert.match(h.status.textContent, /Join Audio/)
})

test('three guests in separate profiles use only their own claimed invitation', async () => {
  const guests = [1, 2, 3].map((n) => harness({
    inviteId: `invite-${n}`,
    payload: { zoomSdk: { ...fixture, userName: `guest-${n}` } },
  }))
  await Promise.all(guests.map((guest) => guest.join.click()))
  guests.forEach((guest, index) => {
    const n = index + 1
    assert.equal(guest.requests.length, 1)
    assert.equal(guest.requests[0].url, `/api/meetings/claimed/invite-${n}`)
    guest.zoom.options.success()
    assert.equal(guest.zoom.joinCalls.length, 1)
    assert.equal(guest.zoom.joinCalls[0].userName, `guest-${n}`)
    assert.equal(guest.departures.length, 0)
  })
})

test('unauthorized or unconfigured Zoom never loads SDK or falls back externally', async () => {
  for (const code of [401, 403, 404, 409, 429]) {
    const h = harness({ serverStatus: code, payload: { error: secretError, meetingUrl: 'https://zoom.us/j/123456789' } })
    await h.join.click()
    assert.equal(h.requests.length, 1)
    assert.equal(h.assets.length, 0)
    assert.equal(h.zoom.joinCalls.length, 0)
    assert.deepEqual(h.departures, [])
    assert.doesNotMatch(h.status.textContent, /fixture|vendor|zoom\.us/)
  }
  const unconfigured = harness({ payload: { ok: true, meetingUrl: 'https://zoom.us/j/123456789' } })
  await unconfigured.join.click()
  assert.equal(unconfigured.assets.length, 0)
  assert.deepEqual(unconfigured.departures, [])
  assert.match(unconfigured.status.textContent, /لن نحوّلك إلى تطبيق Zoom/)
})

test('startup timeout invalidates late credentials; SDK timeout blocks a second client', async () => {
  const pending = harness({ pendingAuth: true })
  const joining = pending.join.click()
  await settle()
  pending.expire(20_000)
  assert.equal(pending.requests[0].options.signal.aborted, true)
  assert.equal(pending.join.disabled, false)
  pending.finishAuth()
  await joining
  assert.equal(pending.assets.length, 0)
  assert.equal(pending.zoom.joinCalls.length, 0)

  const sdk = harness()
  await sdk.join.click()
  sdk.expire(20_000)
  assert.equal(sdk.join.disabled, true)
  assert.equal(sdk.reload.hidden, false)
  await sdk.join.click()
  assert.equal(sdk.requests.length, 1)
  sdk.zoom.options.success()
  assert.equal(sdk.zoom.joinCalls.length, 0)
  sdk.reload.click()
  assert.deepEqual(sdk.departures, ['reload'])
})

test('waiting room keeps Arabic guidance and does not disconnect the guest', async () => {
  const h = harness()
  await h.join.click()
  h.zoom.options.success()
  h.sdkEvents.get('onUserIsInWaitingRoom')()
  assert.match(h.status.textContent, /غرفة الانتظار/)
  h.expire(25_000)
  assert.match(h.status.textContent, /بانتظار المضيف/)
  // JOIN_NOTICE is a waiting notice, not a join timeout: the guest waiting
  // for the host is never evicted, disconnected, or forced to reload.
  assert.equal(h.zoom.leaveCalls, 0)
  assert.equal(h.join.hidden, true)
  assert.equal(h.reload.hidden, true)
  assert.deepEqual(h.departures, [])
  h.sdkEvents.get('onMeetingStatus')({ status: 2 })
  assert.equal(h.zoom.leaveCalls, 0)
})

test('leave during join leaves once, returns to claimed invite, and fresh re-entry joins once', async () => {
  const h = harness({ returnHref: '/campus/meeting/claimed/invite-1' })
  await h.join.click()
  h.zoom.options.success()
  h.back.click()
  h.back.click()
  assert.equal(h.zoom.leaveCalls, 1)
  assert.equal(h.zoom.leaveOptions.confirm, false)
  h.zoom.joinCalls[0].success()
  assert.equal(h.zoom.leaveCalls, 1)
  h.zoom.leaveOptions.success()
  h.expire(2_000)
  assert.deepEqual(h.departures, ['/campus/meeting/claimed/invite-1'])

  const reentry = harness({ returnHref: '/campus/meeting/claimed/invite-1' })
  await reentry.join.click()
  reentry.zoom.options.success()
  assert.equal(reentry.requests.length, 1)
  assert.equal(reentry.zoom.joinCalls.length, 1)
})

test('failed join and BFCache restore do not leave a parallel client running', async () => {
  const failed = harness()
  await failed.join.click()
  failed.zoom.options.success()
  failed.zoom.joinCalls[0].error(secretError)
  assert.equal(failed.zoom.leaveCalls, 1, 'partial SDK session is closed immediately, once')
  assert.equal(failed.reload.hidden, false)
  assert.doesNotMatch(failed.status.textContent, /fixture|vendor/)
  failed.zoom.joinCalls[0].success()
  assert.equal(failed.zoom.leaveCalls, 1)
  assert.deepEqual(failed.departures, [])

  const restored = harness()
  await restored.join.click()
  restored.windowEvents.get('pagehide')()
  restored.windowEvents.get('pageshow')({ persisted: true })
  assert.deepEqual(restored.departures, ['reload'])
  assert.equal(restored.requests.length, 1)
})

test('init error and disconnect each close the SDK session exactly once', async () => {
  const initFailed = harness()
  await initFailed.join.click()
  initFailed.zoom.options.error(secretError)
  assert.equal(initFailed.zoom.leaveCalls, 1)
  assert.equal(initFailed.reload.hidden, false)
  assert.doesNotMatch(initFailed.status.textContent, /fixture|vendor/)

  const disconnected = harness()
  await enterMeeting(disconnected)
  disconnected.sdkEvents.get('onMeetingStatus')({ status: 3 })
  assert.equal(disconnected.zoom.leaveCalls, 1)
  assert.equal(disconnected.reload.hidden, false)
  disconnected.sdkEvents.get('onMeetingStatus')({ status: 3 })
  assert.equal(disconnected.zoom.leaveCalls, 1)
})

test('Client View does not initialize until language resources finish', async () => {
  const h = harness({ pendingLanguage: true })
  const joining = h.join.click()
  await settle()
  assert.deepEqual(h.zoom.setup, ['preload', 'prepare', 'en-US'])
  assert.equal(h.zoom.options, null)
  h.finishLanguage()
  await joining
  assert.ok(h.zoom.options)
  h.zoom.options.success()
  assert.equal(h.zoom.joinCalls.length, 1)

  const failed = harness({ pendingLanguage: true })
  const failing = failed.join.click()
  await settle()
  failed.rejectLanguage()
  await failing
  assert.equal(failed.zoom.options, null)
  assert.equal(failed.zoom.joinCalls.length, 0)
  assert.equal(failed.reload.hidden, false)
  assert.doesNotMatch(failed.status.textContent, /fixture-passcode/)
})


test('synchronous disconnect during leaveMeeting cannot re-enter fail or double-close', async () => {
  const disconnected = harness()
  await enterMeeting(disconnected)
  disconnected.zoom.onLeave = () => disconnected.sdkEvents.get('onMeetingStatus')({ status: 3 })
  disconnected.sdkEvents.get('onMeetingStatus')({ status: 3 })
  assert.equal(disconnected.zoom.leaveCalls, 1)
  assert.match(disconnected.status.textContent, /انتهى اتصال الاجتماع/)
  assert.equal(disconnected.reload.hidden, false)
  assert.deepEqual(disconnected.departures, [])

  const joinFailed = harness()
  await joinFailed.join.click()
  joinFailed.zoom.options.success()
  joinFailed.zoom.onLeave = () => joinFailed.sdkEvents.get('onMeetingStatus')({ status: 3 })
  joinFailed.zoom.joinCalls[0].error(secretError)
  assert.equal(joinFailed.zoom.leaveCalls, 1)
  assert.match(joinFailed.status.textContent, /تعذّر الانضمام/)
  joinFailed.zoom.joinCalls[0].success() // late success after failure
  assert.equal(joinFailed.zoom.leaveCalls, 1)
  assert.deepEqual(joinFailed.departures, [])
})

test('personal link on a new device, denied-then-granted audio, exit and return keep guest identity', async () => {
  const payload = { zoomSdk: { ...fixture, userName: 'same-guest' } }
  const firstDevice = harness({ inviteId: 'invite-personal', payload })
  firstDevice.zoom.currentUser = { audio: '', muted: true } // permission denied/absent
  await enterMeeting(firstDevice)
  assert.equal(firstDevice.zoom.joinCalls[0].userName, 'same-guest')
  assert.match(firstDevice.status.textContent, /الكاميرا والميكروفون اختياريان/)
  firstDevice.zoom.currentUser = { audio: 'computer', muted: true } // granted later in Zoom
  firstDevice.sdkEvents.get('onUserUpdate')({ userId: 7 })
  assert.match(firstDevice.status.textContent, /أكّد Zoom اتصال قناة صوت الكمبيوتر/)
  firstDevice.back.click()
  assert.equal(firstDevice.zoom.leaveCalls, 1)
  firstDevice.zoom.leaveOptions.success()
  assert.deepEqual(firstDevice.departures, ['/meetings/claimed/invite-personal'])

  // A fresh profile/device opening the same personal claimed link asks the
  // server again and joins under the same server-issued guest identity.
  const newDevice = harness({ inviteId: 'invite-personal', payload })
  await enterMeeting(newDevice)
  assert.equal(newDevice.requests.length, 1)
  assert.equal(newDevice.requests[0].url, '/api/meetings/claimed/invite-personal')
  assert.equal(newDevice.zoom.joinCalls.length, 1)
  assert.equal(newDevice.zoom.joinCalls[0].userName, 'same-guest')
  assert.equal(newDevice.mediaCalls(), 0)
})

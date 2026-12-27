/* Academy mobile Zoom room. This document deliberately loads no app-wide CSS or scripts. */
(() => {
  'use strict'

  const ROOM_PATH = /^\/lecture-room\/([A-Za-z0-9_-]{1,128})\/?$/
  const DASHBOARD_PATH = '/dashboard?tab=lectures'
  const ZOOM_BASE = 'https://source.zoom.us/6.2.0'
  // Pinned Client View assets. See Zoom's meetingsdk-web-sample v6.2.0 / CDN/meeting.html.
  const zoomFiles = ['react', 'react-dom', 'react-redux', 'redux', 'redux-thunk']
    .map((name) => `${ZOOM_BASE}/lib/vendor/${name}.min.js`)
    .concat(`${ZOOM_BASE}/zoom-meeting-6.2.0.min.js`)
  const STARTUP_TIMEOUT_MS = 20_000
  const JOIN_NOTICE_MS = 25_000
  const LEAVE_TIMEOUT_MS = 2_000
  const match = ROOM_PATH.exec(window.location.pathname)
  const room = document.getElementById('academy-room')
  const status = document.getElementById('academy-room-status')
  const join = document.getElementById('academy-room-join')
  const reload = document.getElementById('academy-room-reload')
  const back = document.getElementById('academy-room-leave')
  if (!room || !status || !join || !reload || !back) return
  const returnHint = back.getAttribute('href') || ''
  const returnPath = /^\/campus\/lectures\/[A-Za-z0-9_-]{1,128}\?view=meetings$/.test(returnHint) ? returnHint : DASHBOARD_PATH
  if (!match) {
    status.textContent = 'رابط القاعة غير صالح. ارجع إلى قائمة المحاضرات.'
    return
  }

  // Only an explicit action in the same-origin campus can start this frame.
  const campus = window.parent && window.parent !== window
  let seatTimer, seatTab
  function campusStatus(connected, state) {
    if (!campus && window.crypto?.randomUUID) {
      clearInterval(seatTimer)
      if (connected && !seatTab) seatTab = window.crypto.randomUUID()
      const tab = seatTab
      const seat = action => fetch('/api/campus/board?id=' + encodeURIComponent(match[1]), {
        method: 'POST', headers: {'content-type':'application/json'}, keepalive:true,
        body: JSON.stringify({action, tab, platform:true, zoom:true}),
      }).catch(() => null)
      if (connected) {
        const beat = async () => {
          const r = await seat('pulse')
          if (r?.ok && tab !== seatTab) void seat('leave')
        }
        void beat()
        seatTimer = setInterval(beat,12000)
      } else if (tab) {
        seatTab = undefined
        void seat('leave')
      }
    }
    if (campus) window.parent.postMessage({type:'campus-zoom',id:match[1],connected,state:state||(connected?'connected':'disconnected')},window.location.origin)
  }
  if (campus) window.addEventListener('message', event => {
    if (event.origin === window.location.origin && event.source === window.parent &&
        event.data?.type === 'campus-start' && event.data.id === match[1]) void openRoom()
  })
  const apiPath = `/api/my/lectures/${encodeURIComponent(match[1])}/join?view=client`
  let current = null
  let cleanupAttempt = null
  let needsReload = false
  let leaving = false
  const scripts = new Map()

  function message(text) {
    status.textContent = text
  }

  function fail(attempt, text, resetDocument) {
    if (current !== attempt) return
    if (attempt.joinInvoked && attempt.sdk) cleanupAttempt = attempt
    current = null
    clearTimeout(attempt.timer)
    attempt.cancel.abort()
    attempt.joinData = null
    campusStatus(false, 'failed')
    room.hidden = false
    needsReload = resetDocument
    join.disabled = resetDocument
    reload.hidden = !resetDocument
    message(text)
  }

  function loadOnce(url) {
    const existing = scripts.get(url)
    if (existing) return existing
    const pending = new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = url
      script.async = false
      script.onload = resolve
      script.onerror = () => {
        script.remove()
        reject(new Error('SDK_SCRIPT'))
      }
      document.head.appendChild(script)
    })
    scripts.set(url, pending)
    pending.catch(() => { if (scripts.get(url) === pending) scripts.delete(url) })
    return pending
  }

  function joinConfig(data) {
    const x = data?.zoomSdk
    if (!x || typeof x.signature !== 'string' || !x.signature ||
      typeof x.sdkKey !== 'string' || !x.sdkKey ||
      typeof x.meetingNumber !== 'string' || !/^\d{9,11}$/.test(x.meetingNumber) ||
      typeof x.userName !== 'string' || !x.userName || typeof x.password !== 'string') {
      return null
    }
    // Deliberately do not carry arbitrary fields from the API response.
    return { signature: x.signature, meetingNumber: x.meetingNumber, userName: x.userName, passWord: x.password }
  }

  function accessError(response, data) {
    if (response.status === 401) return 'سجّل الدخول للأكاديمية من جديد، ثم ارجع إلى المحاضرات.'
    if (response.status === 429) return 'محاولات كثيرة. انتظر قليلًا قبل إعادة المحاولة.'
    if (response.status === 403 || response.status === 404) return 'المحاضرة غير متاحة لك الآن. ارجع إلى قائمة المحاضرات وتحقق من الموعد.'
    if (data?.code === 'ZOOM_PASSCODE_REQUIRED') return 'رمز دخول Zoom غير مضبوط. يرجى التواصل مع الإدارة.'
    return 'قاعة Zoom داخل الأكاديمية غير متاحة الآن. حاول مجددًا أو تواصل مع الإدارة.'
  }

  function closeMeeting(sdk, done = () => {}) {
    try { sdk?.leaveMeeting({ confirm: false, success: done, error: done }) }
    catch { done() }
  }

  function sdkVisible(attempt) {
    if (current !== attempt || leaving) return
    clearTimeout(attempt.timer)
    room.hidden = true
  }

  async function startSdk(attempt, sdk) {
    attempt.sdk = sdk
    attempt.stage = 'sdk'
    sdk.preLoadWasm()
    sdk.prepareWebSDK()
    // Client View 4+ needs its language resources before initialization.
    try {
      await sdk.i18n.load('en-US')
    } catch {
      fail(attempt, 'تعذّر تحميل موارد لغة Zoom. أعد تحميل القاعة للمحاولة من جديد.', true)
      return
    }
    if (current !== attempt || leaving) return
    sdk.init({
      leaveUrl: new URL(returnPath, window.location.origin).href,
      leaveOnPageUnload: true,
      disableCORP: !window.crossOriginIsolated,
      disableInvite: true,
      isShowJoiningErrorDialog: false,
      debug: false,
      success: () => {
        if (current !== attempt || leaving || attempt.joinInvoked) return
        attempt.joinInvoked = true
        clearTimeout(attempt.timer)
        // SDK owns the waiting room and host waiting. Do not timeout/disconnect
        // an attendee just because the host has not started.
        const notice = () => {
          if (current !== attempt || leaving) return
          room.hidden = false
          message('الانضمام لم يكتمل بعد. قد يكون اللقاء بانتظار المضيف. تابع حالة Zoom أو ارجع إلى المحاضرات.')
        }
        attempt.timer = setTimeout(notice, JOIN_NOTICE_MS)
        const params = attempt.joinData
        attempt.joinData = null
        try {
          sdk.inMeetingServiceListener('onUserIsInWaitingRoom', () => {
            if (current !== attempt || leaving) return
            sdkVisible(attempt)
            campusStatus(false, 'waiting')
          })
          sdk.inMeetingServiceListener('onMeetingStatus', (event) => {
            if (current !== attempt || leaving) return
            if (event?.status === 2) { sdkVisible(attempt); campusStatus(true, 'connected') }
            if (event?.status === 3) campusStatus(false, 'disconnected')
            if (event?.status === 3) {
              cleanupAttempt = attempt
              current = null
              clearTimeout(attempt.timer)
              attempt.cancel.abort()
              attempt.joinData = null
              room.hidden = false
              needsReload = true
              join.disabled = true
              reload.hidden = false
              message('انتهى اتصال Zoom. يمكنك إعادة تحميل القاعة أو الرجوع إلى المحاضرات.')
            }
            if (event?.status === 4) campusStatus(false, 'reconnecting')
          })
          sdk.join({
            ...params,
            success: () => {
              // A cancelled document attempt must never leave a late SDK
              // connection running or start a second one.
              if (current !== attempt || leaving) {
                closeMeeting(sdk)
                return
              }
              sdkVisible(attempt)
            },
            error: () => fail(attempt, 'تعذّر الانضمام إلى Zoom داخل الأكاديمية. أعد تحميل القاعة للمحاولة من جديد.', true),
          })
        } catch {
          fail(attempt, 'تعذّر الانضمام إلى Zoom داخل الأكاديمية. أعد تحميل القاعة للمحاولة من جديد.', true)
        }
      },
      error: () => fail(attempt, 'تعذّر تجهيز Zoom. أعد تحميل القاعة للمحاولة من جديد.', true),
    })
  }

  async function openRoom() {
    if (current || needsReload || leaving) return
    const attempt = { cancel: new AbortController(), stage: 'request', timer: null, joinData: null, sdk: null, joinInvoked: false }
    current = attempt
    join.disabled = true
    message('جارٍ التحقق من إتاحة المحاضرة…')
    attempt.timer = setTimeout(() => {
      fail(attempt, 'استغرق تجهيز القاعة وقتًا طويلًا. جرّب مجددًا أو ارجع إلى المحاضرات.', attempt.stage !== 'request')
    }, STARTUP_TIMEOUT_MS)
    try {
      const response = await fetch(apiPath, {
        method: 'POST',
        mode: 'same-origin',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal: attempt.cancel.signal,
      })
      const data = await response.json().catch(() => null)
      if (current !== attempt || leaving) return
      if (!response.ok) {
        fail(attempt, accessError(response, data), false)
        return
      }
      attempt.joinData = joinConfig(data)
      if (!attempt.joinData) {
        fail(attempt, 'قاعة Zoom داخل الأكاديمية غير متاحة الآن. تواصل مع الإدارة.', false)
        return
      }
      attempt.stage = 'script'
      message('جارٍ تجهيز قاعة Zoom…')
      for (const url of zoomFiles) {
        await loadOnce(url)
        if (current !== attempt || leaving) return
      }
      const sdk = window.ZoomMtg
      if (!sdk || typeof sdk.i18n?.load !== 'function' ||
        !['preLoadWasm', 'prepareWebSDK', 'init', 'join', 'leaveMeeting', 'inMeetingServiceListener'].every((key) => typeof sdk[key] === 'function')) {
        fail(attempt, 'تعذّر تشغيل مكتبة Zoom. أعد تحميل القاعة للمحاولة من جديد.', true)
        return
      }
      await startSdk(attempt, sdk)
    } catch {
      fail(attempt, 'تعذّر تجهيز القاعة داخل الأكاديمية. تحقق من الاتصال وحاول مجددًا.', attempt.stage === 'sdk')
    }
  }

  function leaveRoom(event) {
    event.preventDefault()
    if (leaving) return
    leaving = true
    const attempt = current || cleanupAttempt
    current = null
    cleanupAttempt = null
    if (attempt) {
      clearTimeout(attempt.timer)
      attempt.cancel.abort()
      attempt.joinData = null
    }
    join.disabled = true
    reload.hidden = true
    message('جارٍ العودة إلى المحاضرات…')
    const doneLeave = () => {
      if (campus) {
        campusStatus(false, 'left')
        return
      }
      campusStatus(false)
      window.location.replace(returnPath)
    }
    if (!attempt?.joinInvoked) {
      doneLeave()
      return
    }
    let returned = false
    const finish = () => {
      if (returned) return
      returned = true
      clearTimeout(leaveTimer)
      doneLeave()
    }
    const leaveTimer = setTimeout(finish, LEAVE_TIMEOUT_MS)
    closeMeeting(attempt.sdk, finish)
  }

  window.addEventListener('pagehide', () => {
    campusStatus(false)
    // Navigation/reload destroys the SDK document. Invalidate all callbacks;
    // the SDK handles leaveOnPageUnload. If restored by history, start fresh.
    leaving = true
    const active = current || cleanupAttempt
    current = null
    cleanupAttempt = null
    if (active) {
      clearTimeout(active.timer)
      active.cancel.abort()
      active.joinData = null
    }
  })
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) window.location.reload()
  })
  join.addEventListener('click', openRoom)
  reload.addEventListener('click', () => {
    if (needsReload && !leaving) window.location.reload()
  })
  back.addEventListener('click', leaveRoom)
  join.disabled = false
})()

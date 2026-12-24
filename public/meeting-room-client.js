/* Academy meeting-invite mobile room. No app-wide CSS or scripts are loaded. */
(() => {
  'use strict'

  const ROOM_PATH = /^\/meetings\/claimed\/([A-Za-z0-9_-]{1,128})\/room\/?$/
  const ZOOM_BASE = 'https://source.zoom.us/6.2.0'
  // Pinned Client View assets, matching the proven lecture-room version.
  const zoomFiles = ['react', 'react-dom', 'react-redux', 'redux', 'redux-thunk']
    .map((name) => `${ZOOM_BASE}/lib/vendor/${name}.min.js`)
    .concat(`${ZOOM_BASE}/zoom-meeting-6.2.0.min.js`)
  const PERMISSION_TIMEOUT_MS = 60_000
  const STARTUP_TIMEOUT_MS = 20_000
  const JOIN_NOTICE_MS = 25_000
  const LEAVE_TIMEOUT_MS = 2_000
  const match = ROOM_PATH.exec(window.location.pathname)
  const room = document.getElementById('academy-meeting-room')
  const status = document.getElementById('academy-meeting-status')
  const join = document.getElementById('academy-meeting-join')
  const reload = document.getElementById('academy-meeting-reload')
  const back = document.getElementById('academy-meeting-leave')
  if (!room || !status || !join || !reload || !back) return
  const inviteId = match?.[1] || ''
  const platformReturn = `/meetings/claimed/${inviteId}`
  const campusReturn = `/campus/meeting/claimed/${inviteId}`
  const returnHint = back.getAttribute('href') || ''
  const returnPath = returnHint === campusReturn ? campusReturn : platformReturn
  if (!match) {
    status.textContent = 'رابط قاعة الاجتماع غير صالح. ارجع إلى دعوة الاجتماع.'
    return
  }

  const apiPath = `/api/meetings/claimed/${encodeURIComponent(inviteId)}`
  let current = null
  let needsReload = false
  let leaving = false
  const scripts = new Map()

  function message(text) {
    status.textContent = text
  }

  function showAudioPending(attempt, text) {
    if (current !== attempt || leaving || attempt.audioConnected) return
    room.hidden = false
    room.classList.add('is-audio-pending')
    join.hidden = true
    reload.hidden = true
    message(text || (attempt.audioNoticeDue
      ? 'دخلت الاجتماع، لكن الصوت لم يتصل بعد. اضغط «Join Audio» أو «الانضمام للصوت» داخل القاعة، واسمح بالميكروفون والكاميرا من إعدادات المتصفح.'
      : 'دخلت الاجتماع. انتظر ظهور أيقونتي الميكروفون والكاميرا؛ إن لم تظهرا اضغط «Join Audio» أو «الانضمام للصوت» داخل القاعة.'))
  }

  function hideAudioPending(attempt) {
    if (current !== attempt || leaving) return
    clearTimeout(attempt.timer)
    room.classList.remove('is-audio-pending')
    room.hidden = true
  }

  function fail(attempt, text, resetDocument) {
    if (current !== attempt || leaving) return
    current = null
    clearTimeout(attempt.timer)
    attempt.cancel.abort()
    attempt.joinData = null
    room.hidden = false
    room.classList.remove('is-audio-pending')
    needsReload = resetDocument
    join.hidden = false
    join.disabled = resetDocument
    reload.hidden = !resetDocument
    message(text)
  }

  function armTimer(attempt, ms, onTimeout) {
    clearTimeout(attempt.timer)
    attempt.timer = setTimeout(() => {
      if (current === attempt && !leaving) onTimeout()
    }, ms)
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

  function accessError(response) {
    if (response.status === 401) return 'سجّل الدخول إلى الأكاديمية من جديد، ثم ارجع إلى دعوة الاجتماع.'
    if (response.status === 429) return 'محاولات كثيرة. انتظر قليلًا قبل إعادة المحاولة.'
    if (response.status === 403 || response.status === 404) {
      return 'هذه الدعوة غير متاحة لهذا الحساب الآن. ارجع إلى الدعوة وتحقق من الحساب والموعد.'
    }
    if (response.status === 409 || response.status === 410) {
      return 'الاجتماع غير متاح الآن. ارجع إلى الدعوة للتحقق من حالته وموعد فتح الدخول.'
    }
    return 'قاعة الاجتماع داخل الأكاديمية غير متاحة الآن. حاول مجددًا أو تواصل مع الإدارة.'
  }

  async function requestMedia(attempt) {
    if (!navigator.mediaDevices?.getUserMedia) {
      fail(attempt, 'هذا المتصفح لا يسمح بتشغيل الميكروفون والكاميرا داخل الأكاديمية. افتح رابط الدعوة في متصفح حديث.', false)
      return false
    }
    let stream = null
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true })
    } catch (error) {
      if (current !== attempt || leaving) return false
      const name = error?.name || ''
      fail(attempt, name === 'NotFoundError' || name === 'OverconstrainedError'
        ? 'لم نجد ميكروفونًا وكاميرا متاحين على هذا الجهاز. وصّلهما أو جرّب جهازًا آخر، ثم اضغط الزر مجددًا.'
        : name === 'NotReadableError' || name === 'AbortError'
          ? 'الميكروفون أو الكاميرا مشغولان في تطبيق آخر. أغلق التطبيق الذي يستخدمهما، ثم اضغط الزر مجددًا.'
          : 'لم تسمح بالميكروفون والكاميرا، لذلك لم ندخلك الاجتماع. اسمح بهما من إعدادات الموقع في المتصفح، ثم اضغط الزر مجددًا.', false)
      return false
    } finally {
      // This is only a permission preflight. Zoom opens its own tracks.
      stream?.getTracks?.().forEach((track) => track.stop())
    }
    return current === attempt && !leaving
  }

  function audioConnected(user) {
    if (!user || typeof user !== 'object' || typeof user.audio !== 'string') return false
    const channel = user.audio.trim().toLowerCase()
    return channel !== '' && channel !== 'none' && channel !== 'off' && channel !== 'disconnected'
  }

  function checkAudio(attempt) {
    if (current !== attempt || leaving || !attempt.sdk?.getCurrentUser) return
    const apply = (user) => {
      if (current !== attempt || leaving) return
      attempt.audioConnected = audioConnected(user)
      if (attempt.audioConnected) hideAudioPending(attempt)
      else if (attempt.connected) showAudioPending(attempt)
    }
    try {
      const result = attempt.sdk.getCurrentUser({
        success: (res) => apply(res?.result?.currentUser ?? res?.currentUser ?? res),
        error: () => {},
      })
      if (result && typeof result === 'object') {
        apply(result.result?.currentUser ?? result.currentUser ?? result)
      }
    } catch {
      // Keep the Arabic guidance visible when SDK state cannot be proven.
    }
  }

  function closeMeeting(attempt, done = () => {}) {
    if (!attempt?.sdk || attempt.leaveInvoked) {
      done()
      return
    }
    attempt.leaveInvoked = true
    try {
      attempt.sdk.leaveMeeting({ confirm: false, success: done, error: done })
    } catch {
      done()
    }
  }

  async function startSdk(attempt, sdk) {
    attempt.sdk = sdk
    attempt.stage = 'sdk'
    sdk.preLoadWasm()
    sdk.prepareWebSDK()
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
        armTimer(attempt, JOIN_NOTICE_MS, () => {
          attempt.audioNoticeDue = true
          showAudioPending(attempt, attempt.connected
            ? undefined
            : 'الانضمام لم يكتمل بعد. قد يكون الاجتماع بانتظار المضيف؛ تابع حالة القاعة أو ارجع إلى الدعوة.')
        })
        const params = attempt.joinData
        attempt.joinData = null
        try {
          sdk.inMeetingServiceListener('onUserIsInWaitingRoom', () => {
            if (current !== attempt || leaving) return
            attempt.waiting = true
            showAudioPending(attempt, 'أنت في غرفة الانتظار داخل الأكاديمية. عند قبولك، تأكد من ظهور أيقونتي الميكروفون والكاميرا.')
          })
          sdk.inMeetingServiceListener('onMeetingStatus', (event) => {
            if (current !== attempt || leaving) return
            if (event?.status === 2) {
              attempt.connected = true
              attempt.waiting = false
              showAudioPending(attempt)
              checkAudio(attempt)
            }
            if (event?.status === 3 && (attempt.connected || attempt.waiting)) {
              fail(attempt, 'انتهى اتصال الاجتماع. أعد تحميل القاعة إن أردت الدخول مجددًا، أو ارجع إلى الدعوة.', true)
            }
          })
          sdk.inMeetingServiceListener('onUserJoin', () => checkAudio(attempt))
          sdk.inMeetingServiceListener('onUserUpdate', () => checkAudio(attempt))
          sdk.join({
            ...params,
            success: () => {
              if (current !== attempt || leaving) {
                closeMeeting(attempt)
                return
              }
              attempt.connected = true
              attempt.waiting = false
              showAudioPending(attempt)
              checkAudio(attempt)
            },
            error: () => fail(attempt, 'تعذّر الانضمام إلى الاجتماع داخل الأكاديمية. أعد تحميل القاعة للمحاولة من جديد.', true),
          })
        } catch {
          fail(attempt, 'تعذّر الانضمام إلى الاجتماع داخل الأكاديمية. أعد تحميل القاعة للمحاولة من جديد.', true)
        }
      },
      error: () => fail(attempt, 'تعذّر تجهيز قاعة الاجتماع. أعد تحميل القاعة للمحاولة من جديد.', true),
    })
  }

  async function openRoom() {
    if (current || needsReload || leaving) return
    const attempt = {
      cancel: new AbortController(),
      stage: 'permission',
      timer: null,
      joinData: null,
      sdk: null,
      joinInvoked: false,
      leaveInvoked: false,
      connected: false,
      waiting: false,
      audioConnected: false,
      audioNoticeDue: false,
    }
    // Synchronous lock: a second tap cannot request permission, credentials,
    // scripts or an SDK join while this attempt exists.
    current = attempt
    join.disabled = true
    message('جارٍ طلب إذن الميكروفون والكاميرا…')
    armTimer(attempt, PERMISSION_TIMEOUT_MS, () => {
      fail(attempt, 'انتهت مهلة إذن الميكروفون والكاميرا قبل الدخول. اسمح بهما ثم اضغط الزر مجددًا.', false)
    })
    if (!(await requestMedia(attempt))) return
    if (current !== attempt || leaving) return

    attempt.stage = 'request'
    message('جارٍ التحقق من دعوتك وفتح الاجتماع…')
    armTimer(attempt, STARTUP_TIMEOUT_MS, () => {
      fail(attempt, 'استغرق تجهيز القاعة وقتًا طويلًا. جرّب مجددًا أو ارجع إلى الدعوة.', attempt.stage !== 'request')
    })
    try {
      const response = await fetch(apiPath, {
        method: 'POST',
        mode: 'same-origin',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'join' }),
        signal: attempt.cancel.signal,
      })
      const data = await response.json().catch(() => null)
      if (current !== attempt || leaving) return
      if (!response.ok) {
        fail(attempt, accessError(response), false)
        return
      }
      attempt.joinData = joinConfig(data)
      if (!attempt.joinData) {
        fail(attempt, 'قاعة Zoom داخل الأكاديمية غير مضبوطة لهذا الاجتماع. تواصل مع الإدارة؛ لن نحوّلك إلى تطبيق Zoom.', false)
        return
      }
      attempt.stage = 'script'
      message('جارٍ تجهيز قاعة الاجتماع داخل الأكاديمية…')
      for (const url of zoomFiles) {
        await loadOnce(url)
        if (current !== attempt || leaving) return
      }
      const sdk = window.ZoomMtg
      if (!sdk || typeof sdk.i18n?.load !== 'function' ||
        !['preLoadWasm', 'prepareWebSDK', 'init', 'join', 'leaveMeeting', 'inMeetingServiceListener', 'getCurrentUser']
          .every((key) => typeof sdk[key] === 'function')) {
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
    const attempt = current
    current = null
    if (attempt) {
      clearTimeout(attempt.timer)
      attempt.cancel.abort()
      attempt.joinData = null
    }
    join.disabled = true
    reload.hidden = true
    room.hidden = false
    room.classList.remove('is-audio-pending')
    message('جارٍ العودة إلى دعوة الاجتماع…')
    if (!attempt?.joinInvoked) {
      window.location.replace(returnPath)
      return
    }
    let returned = false
    const finish = () => {
      if (returned) return
      returned = true
      clearTimeout(leaveTimer)
      window.location.replace(returnPath)
    }
    const leaveTimer = setTimeout(finish, LEAVE_TIMEOUT_MS)
    closeMeeting(attempt, finish)
  }

  window.addEventListener('pagehide', () => {
    leaving = true
    if (current) {
      clearTimeout(current.timer)
      current.cancel.abort()
      current.joinData = null
      current = null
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

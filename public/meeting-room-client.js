/* Academy meeting-invite mobile room. No app-wide CSS or scripts are loaded. */
(() => {
  'use strict'

  const ROOM_PATH = /^\/meetings\/claimed\/([A-Za-z0-9_-]{1,128})\/room\/?$/
  const ZOOM_BASE = 'https://source.zoom.us/6.2.0'
  // Pinned Client View assets, matching the proven lecture-room version.
  const zoomFiles = ['react', 'react-dom', 'react-redux', 'redux', 'redux-thunk']
    .map((name) => `${ZOOM_BASE}/lib/vendor/${name}.min.js`)
    .concat(`${ZOOM_BASE}/zoom-meeting-6.2.0.min.js`)
  const STARTUP_TIMEOUT_MS = 20_000
  const RECHECK_INTERVAL_MS = 20_000
  const RECHECK_TIMEOUT_MS = 10_000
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

  function showUnverified(attempt) {
    if (current !== attempt || leaving) return
    room.hidden = false
    room.classList.add('is-audio-pending')
    join.hidden = true
    reload.hidden = true
    message('تعذّر إعادة التحقق من الدعوة الآن. أخفينا إرشاد الأكاديمية مؤقتًا ولم نعامل الجلسة كملغاة؛ سنعيد التحقق تلقائيًا، ويمكنك العودة إلى الدعوة في أي وقت.')
  }

  function showMeetingGuidance(attempt, text) {
    if (current !== attempt || leaving) return
    if (!attempt.verified) {
      showUnverified(attempt)
      return
    }
    room.hidden = false
    room.classList.add('is-audio-pending')
    join.hidden = true
    reload.hidden = true
    message(text || (attempt.waiting
      ? attempt.audioNoticeDue
        ? 'الانضمام لم يكتمل بعد. قد يكون الاجتماع بانتظار المضيف؛ تابع حالة القاعة أو ارجع إلى الدعوة.'
        : 'أنت في غرفة الانتظار داخل الأكاديمية. عند قبولك، استخدم تحكم Zoom للانضمام للصوت؛ الكاميرا والميكروفون اختياريان.'
      : attempt.audioConnected
      ? 'أكّد Zoom اتصال قناة صوت الكمبيوتر. إن لم تسمع، تحقق من مكبر الصوت ومن تحكم Zoom. الميكروفون قد يبقى مكتومًا أو غير مسموح؛ فعّله لاحقًا من تحكم Zoom إن أردت الكلام. الكاميرا اختيارية، ورفضها لا يمنع حضورك.'
      : attempt.audioNoticeDue
        ? 'أنت داخل الاجتماع، ولم يؤكد Zoom اتصال قناة الصوت بعد. اضغط «Join Audio» أو «الانضمام للصوت» من تحكم Zoom للسماع؛ يمكنك البقاء مستمعًا بلا كاميرا أو ميكروفون.'
        : 'دخلت الاجتماع. اضغط «Join Audio» أو «الانضمام للصوت» من تحكم Zoom للسماع. الكاميرا والميكروفون اختياريان، ويمكنك الحضور مستمعًا.'))
  }

  function stopRecheck(attempt) {
    if (!attempt) return
    clearInterval(attempt.recheckTimer)
    clearTimeout(attempt.recheckTimeout)
    attempt.recheckTimer = null
    attempt.recheckTimeout = null
    attempt.recheckSeq += 1
    attempt.recheckAbort?.abort()
    attempt.recheckAbort = null
    attempt.recheckInFlight = null
  }

  function fail(attempt, text, resetDocument, cleanupSdk = false) {
    if (current !== attempt || leaving) return
    // Invalidate this attempt before touching the SDK: leaveMeeting may
    // synchronously emit a disconnect callback, and that callback must not
    // re-enter fail() or overwrite this failure. A partial SDK session can
    // still hold a seat, so close it exactly once afterwards; the
    // leaveInvoked guard also covers a late success callback.
    current = null
    clearTimeout(attempt.timer)
    stopRecheck(attempt)
    attempt.cancel.abort()
    attempt.verified = false
    attempt.joinData = null
    if (cleanupSdk) closeMeeting(attempt)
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

  function classifyState(data, attempt) {
    if (!data || typeof data !== 'object' || data.ok !== true) return { kind: 'unverified' }
    if (data.level !== 'FULL') return { kind: 'explicit' }
    if (typeof data.viewerUserId !== 'string' || !data.viewerUserId.trim() ||
      typeof data.claimedInviteId !== 'string' || !data.claimedInviteId ||
      typeof data.joinOpen !== 'boolean') return { kind: 'unverified' }
    if (data.claimedInviteId !== inviteId) return { kind: 'explicit' }
    if (attempt.viewerUserId && data.viewerUserId !== attempt.viewerUserId) {
      return { kind: 'explicit' }
    }
    if (data.effectiveStatus === 'CANCELLED' || data.effectiveStatus === 'ENDED' ||
      data.meeting?.status === 'CANCELLED' || data.joinOpen !== true) {
      return { kind: 'explicit' }
    }
    return { kind: 'ok', viewerUserId: data.viewerUserId }
  }

  async function fetchState(attempt, seq) {
    attempt.recheckAbort?.abort()
    const controller = new AbortController()
    attempt.recheckAbort = controller
    clearTimeout(attempt.recheckTimeout)
    attempt.recheckTimeout = setTimeout(() => controller.abort(), RECHECK_TIMEOUT_MS)
    try {
      const response = await fetch(apiPath, {
        method: 'GET',
        mode: 'same-origin',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal: controller.signal,
      })
      const data = await response.json().catch(() => null)
      if (seq !== attempt.recheckSeq || current !== attempt || leaving) return { kind: 'stale' }
      if (!response.ok) {
        return [401, 403, 404, 409, 410].includes(response.status)
          ? { kind: 'explicit' }
          : { kind: 'unverified' }
      }
      return classifyState(data, attempt)
    } catch {
      return seq !== attempt.recheckSeq || current !== attempt || leaving
        ? { kind: 'stale' }
        : { kind: 'unverified' }
    } finally {
      if (seq === attempt.recheckSeq) {
        clearTimeout(attempt.recheckTimeout)
        attempt.recheckTimeout = null
        attempt.recheckAbort = null
      }
    }
  }

  async function recheck(attempt, phase) {
    if (current !== attempt || leaving) return false
    if (attempt.prejoinChecking && phase !== 'prejoin') {
      attempt.recheckQueued = true
      return false
    }
    if (phase === 'return' && attempt.recheckInFlight?.phase === 'return') return false
    const seq = ++attempt.recheckSeq
    attempt.recheckInFlight = { seq, phase }
    const result = await fetchState(attempt, seq)
    if (attempt.recheckInFlight?.seq === seq) attempt.recheckInFlight = null
    if (result.kind === 'stale' || current !== attempt || leaving) return false
    if (result.kind === 'ok') {
      attempt.viewerUserId = attempt.viewerUserId || result.viewerUserId
      attempt.verified = true
      if (attempt.joinInvoked) showMeetingGuidance(attempt)
      return true
    }

    attempt.verified = false
    const cleanupSdk = attempt.sdkInitialized || attempt.joinInvoked
    if (result.kind === 'explicit') {
      const text = phase === 'initial'
        ? 'هذه الدعوة غير متاحة لهذا الحساب الآن. ارجع إلى الدعوة وتحقق من الحساب والموعد.'
        : cleanupSdk
          ? 'لم تعد هذه الدعوة متاحة لهذا الحساب الآن. أوقفنا إرشاد الأكاديمية وطلبنا مغادرة Zoom؛ لا نؤكد خروجًا فعليًا إن بقيت صورة الاجتماع ظاهرة، فاستخدم العودة إلى الدعوة.'
          : 'لم تعد هذه الدعوة متاحة لهذا الحساب الآن. أوقفنا الدخول ومسحنا بيانات المحاولة؛ ارجع إلى الدعوة وتحقق من الحساب والموعد.'
      fail(attempt, text, phase !== 'initial', cleanupSdk)
      return false
    }

    if (attempt.joinInvoked) {
      // A transient verification failure is not a confirmed cancellation:
      // hide Academy guidance, keep the established Zoom session, and let
      // the periodic/return checks prove the state again.
      showUnverified(attempt)
      return false
    }
    fail(
      attempt,
      'تعذّر التحقق من الدعوة الآن، فلم ندخل الاجتماع. تحقق من الاتصال وحاول مجددًا أو ارجع إلى الدعوة.',
      attempt.stage === 'sdk' || cleanupSdk,
      cleanupSdk,
    )
    return false
  }

  function audioConnected(user) {
    // Client View getCurrentUser() is untyped in Meeting SDK Web 6.2.
    // Only the explicit computer-audio value confirms the local channel;
    // phone/unknown/undefined/unsupported/random strings stay unconfirmed.
    return !!user && typeof user === 'object' && user.audio === 'computer'
  }

  function checkAudio(attempt) {
    if (current !== attempt || leaving || !attempt.sdk?.getCurrentUser) return
    const apply = (user) => {
      if (current !== attempt || leaving) return
      attempt.audioConnected = audioConnected(user)
      if (attempt.connected) showMeetingGuidance(attempt)
    }
    try {
      const result = attempt.sdk.getCurrentUser({
        success: (res) => apply(res?.result?.currentUser ?? res?.currentUser ?? res),
        error: () => apply(null),
      })
      if (result && typeof result === 'object') {
        apply(result.result?.currentUser ?? result.currentUser ?? result)
      }
    } catch {
      // Unprovable local state is not connected state; keep guidance visible.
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
      success: async () => {
        attempt.sdkInitialized = true
        if (current !== attempt || leaving || attempt.joinStarted) {
          closeMeeting(attempt)
          return
        }
        attempt.joinStarted = true
        attempt.prejoinChecking = true
        const verified = await recheck(attempt, 'prejoin')
        attempt.prejoinChecking = false
        if (!verified) {
          if (current !== attempt || leaving) closeMeeting(attempt)
          return
        }
        if (current !== attempt || leaving) {
          closeMeeting(attempt)
          return
        }
        attempt.joinInvoked = true
        armTimer(attempt, JOIN_NOTICE_MS, () => {
          attempt.audioNoticeDue = true
          showMeetingGuidance(attempt, attempt.connected
            ? undefined
            : 'الانضمام لم يكتمل بعد. قد يكون الاجتماع بانتظار المضيف؛ تابع حالة القاعة أو ارجع إلى الدعوة.')
        })
        const params = attempt.joinData
        attempt.joinData = null
        try {
          sdk.inMeetingServiceListener('onUserIsInWaitingRoom', () => {
            if (current !== attempt || leaving) return
            attempt.waiting = true
            showMeetingGuidance(attempt, 'أنت في غرفة الانتظار داخل الأكاديمية. عند قبولك، استخدم تحكم Zoom للانضمام للصوت؛ الكاميرا والميكروفون اختياريان.')
          })
          sdk.inMeetingServiceListener('onMeetingStatus', (event) => {
            if (current !== attempt || leaving) return
            if (event?.status === 2) {
              attempt.connected = true
              attempt.waiting = false
              showMeetingGuidance(attempt)
              checkAudio(attempt)
            }
            if (event?.status === 3 && (attempt.connected || attempt.waiting)) {
              fail(attempt, 'انتهى اتصال الاجتماع. أعد تحميل القاعة إن أردت الدخول مجددًا، أو ارجع إلى الدعوة.', true, true)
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
              showMeetingGuidance(attempt)
              checkAudio(attempt)
            },
            error: () => {
              if (current !== attempt || leaving) {
                closeMeeting(attempt)
                return
              }
              fail(attempt, 'تعذّر الانضمام إلى الاجتماع داخل الأكاديمية. أعد تحميل القاعة للمحاولة من جديد.', true, true)
            },
          })
        } catch {
          fail(attempt, 'تعذّر الانضمام إلى الاجتماع داخل الأكاديمية. أعد تحميل القاعة للمحاولة من جديد.', true, true)
          return
        }
        if (attempt.recheckQueued && current === attempt && !leaving) {
          attempt.recheckQueued = false
          void recheck(attempt, 'return')
        }
      },
      error: () => {
        if (current !== attempt || leaving) {
          closeMeeting(attempt)
          return
        }
        fail(attempt, 'تعذّر تجهيز قاعة الاجتماع. أعد تحميل القاعة للمحاولة من جديد.', true, true)
      },
    })
  }

  async function openRoom() {
    if (current || needsReload || leaving) return
    const attempt = {
      cancel: new AbortController(),
      stage: 'request',
      timer: null,
      joinData: null,
      sdk: null,
      sdkInitialized: false,
      joinStarted: false,
      joinInvoked: false,
      leaveInvoked: false,
      viewerUserId: null,
      verified: false,
      recheckTimer: null,
      recheckTimeout: null,
      recheckSeq: 0,
      recheckAbort: null,
      recheckInFlight: null,
      prejoinChecking: false,
      recheckQueued: false,
      connected: false,
      waiting: false,
      audioConnected: false,
      audioNoticeDue: false,
    }
    // Synchronous lock: a second tap cannot request credentials, scripts or
    // an SDK join while this attempt exists. We deliberately do not call
    // getUserMedia here: attendance is not conditional on camera/mic, Zoom's
    // native controls own those choices, and a preflight would add a second
    // permission prompt plus a stream that must be stopped.
    current = attempt
    join.disabled = true
    message('جارٍ التحقق من دعوتك وفتح الاجتماع…')
    armTimer(attempt, STARTUP_TIMEOUT_MS, () => {
      fail(attempt, 'استغرق تجهيز القاعة وقتًا طويلًا. جرّب مجددًا أو ارجع إلى الدعوة.', attempt.stage !== 'request', attempt.sdkInitialized || attempt.joinInvoked)
    })
    try {
      if (!await recheck(attempt, 'initial')) return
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
      if (data?.viewerUserId !== attempt.viewerUserId) {
        fail(attempt, 'تعذّر مطابقة بيانات الدخول مع حسابك الحالي. أوقفنا الدخول؛ ارجع إلى الدعوة وأعد المحاولة.', true)
        return
      }
      attempt.joinData = joinConfig(data)
      if (!attempt.joinData) {
        fail(attempt, data?.zoomSdkError === 'ZOOM_PASSCODE_REQUIRED' ? 'ينقص رمز دخول اجتماع Zoom الأصلي. تواصل مع الإدارة؛ لن نحوّلك إلى تطبيق Zoom.' : 'قاعة Zoom داخل الأكاديمية غير مضبوطة لهذا الاجتماع. تواصل مع الإدارة؛ لن نحوّلك إلى تطبيق Zoom.', false)
        return
      }
      if (!await recheck(attempt, 'post')) return
      attempt.recheckTimer = setInterval(() => { void recheck(attempt, 'periodic') }, RECHECK_INTERVAL_MS)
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
      fail(attempt, 'تعذّر تجهيز القاعة داخل الأكاديمية. تحقق من الاتصال وحاول مجددًا.', attempt.stage === 'sdk', attempt.sdkInitialized || attempt.joinInvoked)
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
      stopRecheck(attempt)
      attempt.cancel.abort()
      attempt.verified = false
      attempt.joinData = null
    }
    join.disabled = true
    reload.hidden = true
    room.hidden = false
    room.classList.remove('is-audio-pending')
    message('جارٍ العودة إلى دعوة الاجتماع…')
    if (!attempt?.joinInvoked && !attempt?.sdkInitialized) {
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

  function recheckOnReturn() {
    if (current?.recheckTimer && !leaving) void recheck(current, 'return')
  }
  window.addEventListener('pagehide', () => {
    leaving = true
    if (current) {
      clearTimeout(current.timer)
      stopRecheck(current)
      current.cancel.abort()
      current.verified = false
      current.joinData = null
      current = null
    }
  })
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) window.location.reload()
    else recheckOnReturn()
  })
  window.addEventListener('focus', recheckOnReturn)
  window.addEventListener('online', recheckOnReturn)
  document.addEventListener?.('visibilitychange', () => {
    if (!document.hidden) recheckOnReturn()
  })
  join.addEventListener('click', openRoom)
  reload.addEventListener('click', () => {
    if (needsReload && !leaving) window.location.reload()
  })
  back.addEventListener('click', leaveRoom)
  join.disabled = false
})()

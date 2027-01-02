export type CampusReplySpeechResult =
  | { ok: true }
  | { ok: false; reason: 'synthesis' | 'timeout' }

export function campusVoiceAccessErrorMessage(input: {
  active?: boolean
  status?: number
  network?: boolean
}) {
  if (input.active === false || input.status === 401 || input.status === 403) {
    return 'صلاحية الصوت غير مفعّلة لهذا الحساب. راجع اشتراك الصوت أو تفعيل الإدارة، وبتقدر تكمل كتابةً.'
  }
  return 'تعذّر التحقق من صلاحية الصوت بسبب الشبكة أو خدمة التحقق. تحقق من الاتصال ثم أعد المحاولة، وبتقدر تكمل كتابةً.'
}

export function campusMicErrorMessage(error: string) {
  if (error === 'not-allowed' || error === 'service-not-allowed') {
    return 'اسمح بالميكروفون أولًا من إعدادات المتصفح، ثم أعد المحاولة.'
  }
  if (error === 'audio-capture') {
    return 'الميكروفون غير متاح أو مشغول الآن. وصّله أو حرّره ثم أعد المحاولة.'
  }
  if (error === 'network') {
    return 'تعذّر التعرف على الصوت بسبب شبكة التعرف على الصوت. تحقق من الاتصال أو اكتب سؤالك.'
  }
  if (error === 'language-not-supported') {
    return 'المتصفح لا يدعم التعرف العربي المحلي هنا. اكتب سؤالك لنفس الموظف.'
  }
  if (error === 'aborted') {
    return 'توقف التقاط الصوت قبل اكتماله. أعد المحاولة أو اكتب سؤالك.'
  }
  return 'تعذّر التقاط الصوت من الميكروفون. جرّب مجددًا أو اكتب سؤالك.'
}

export function campusEmployeeReplyErrorMessage() {
  return 'تعذّر الحصول على جواب الموظف الآن. راجع المحادثة المكتوبة ثم أعد المحاولة أو تابع كتابةً.'
}

export function campusLocalArabicVoice(synth: SpeechSynthesis) {
  try {
    return synth.getVoices().find((voice) => voice.localService === true && /^ar(?:-|$)/i.test(voice.lang))
  } catch {
    return undefined
  }
}

export function waitForCampusLocalArabicVoice(
  synth: SpeechSynthesis,
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
) {
  if (options.signal?.aborted) return Promise.resolve(undefined)
  const immediate = campusLocalArabicVoice(synth)
  if (immediate) return Promise.resolve(immediate)

  return new Promise<SpeechSynthesisVoice | undefined>((resolve) => {
    let settled = false
    let timer: ReturnType<typeof globalThis.setTimeout> | undefined
    const previousOnVoicesChanged = synth.onvoiceschanged
    const cleanup = () => {
      globalThis.clearTimeout(timer)
      synth.removeEventListener?.('voiceschanged', check)
      if (!synth.addEventListener && synth.onvoiceschanged === fallbackVoicesChanged) {
        synth.onvoiceschanged = previousOnVoicesChanged
      }
      options.signal?.removeEventListener('abort', abort)
    }
    const finish = (voice: SpeechSynthesisVoice | undefined) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(voice)
    }
    const check = () => {
      const voice = campusLocalArabicVoice(synth)
      if (voice) finish(voice)
    }
    const abort = () => finish(undefined)
    const fallbackVoicesChanged = (event: Event) => {
      try { previousOnVoicesChanged?.call(synth, event) }
      finally { check() }
    }

    if (synth.addEventListener) synth.addEventListener('voiceschanged', check)
    else synth.onvoiceschanged = fallbackVoicesChanged
    options.signal?.addEventListener('abort', abort, { once: true })
    timer = globalThis.setTimeout(() => finish(campusLocalArabicVoice(synth)), options.timeoutMs ?? 1500)
    check()
  })
}

// Mobile engines sometimes finish speaking without dispatching "end".
// Keep a strong reference to each short utterance and advance it only once.
export function speakCampusReply(
  synth: SpeechSynthesis,
  answer: string,
  pitch: number,
  done: (result: CampusReplySpeechResult) => void,
) {
  const localVoice = campusLocalArabicVoice(synth)
  if (!localVoice) return null
  // Keep the validated voice non-optional in the deferred reader.
  const voice: SpeechSynthesisVoice = localVoice
  const words = answer.trim().split(/\s+/)
  const parts: string[] = []
  for (const word of words) {
    const last = parts.length - 1
    if (last >= 0 && parts[last].length + word.length < 140) parts[last] += ' ' + word
    else parts.push(word)
  }
  let current: SpeechSynthesisUtterance | undefined
  let timer = 0
  let closed = false
  let canceledUnstarted = false
  function clear() {
    window.clearTimeout(timer)
    if (current) {
      current.onstart = null
      current.onend = null
      current.onerror = null
      current = undefined
    }
  }
  function finish(result: CampusReplySpeechResult) {
    if (closed) return
    closed = true
    clear()
    done(result)
  }
  function read() {
    if (closed) return
    const part = parts.shift()
    if (!part) return finish({ ok: true })
    let line: SpeechSynthesisUtterance
    try {
      line = new SpeechSynthesisUtterance(part)
    } catch {
      finish({ ok: false, reason: 'synthesis' })
      return
    }
    current = line
    line.voice = voice
    line.lang = voice.lang
    line.pitch = pitch
    const advance = () => {
      if (current !== line || closed) return
      clear()
      timer = window.setTimeout(read, 50)
    }
    // Global engine flags do not establish that this particular part started.
    let partStarted = false
    line.onstart = () => {
      if (current === line && !closed) partStarted = true
    }
    line.onend = advance
    line.onerror = () => {
      if (current === line) finish({ ok: false, reason: 'synthesis' })
    }
    const started = Date.now()
    const watch = () => {
      if (current !== line || closed) return
      const elapsed = Date.now() - started
      if (elapsed > 25000) {
        clear()
        synth.cancel()
        finish({ ok: false, reason: 'timeout' })
        return
      }
      if (elapsed > 1200 && !synth.speaking && !synth.pending) {
        // Recover a missing end only with evidence from this utterance.
        if (partStarted) advance()
        else {
          // The accepted line might start late; clear its callbacks before
          // cancelling so the caller can reopen recognition only afterwards.
          clear()
          canceledUnstarted = true
          try { synth.cancel() } catch { /* Cancellation is best effort. */ }
          finish({ ok: false, reason: 'synthesis' })
        }
        return
      }
      timer = window.setTimeout(watch, 350)
    }
    watch()
    try {
      synth.speak(line)
    } catch {
      finish({ ok: false, reason: 'synthesis' })
    }
  }
  read()
  return () => {
    if (canceledUnstarted) return
    closed = true
    clear()
    synth.cancel()
  }
}

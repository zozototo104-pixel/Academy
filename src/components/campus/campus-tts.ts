export function campusLocalArabicVoice(synth: SpeechSynthesis) {
  try {
    return synth.getVoices().find((voice) => voice.localService === true && /^ar(?:-|$)/i.test(voice.lang))
  } catch {
    return undefined
  }
}

// Mobile engines sometimes finish speaking without dispatching "end".
// Keep a strong reference to each short utterance and advance it only once.
export function speakCampusReply(synth: SpeechSynthesis, answer: string, pitch: number, done: () => void) {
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
  function clear() {
    window.clearTimeout(timer)
    if (current) {
      current.onend = null
      current.onerror = null
      current = undefined
    }
  }
  function finish() {
    if (closed) return
    closed = true
    clear()
    done()
  }
  function read() {
    if (closed) return
    const part = parts.shift()
    if (!part) return finish()
    const line = new SpeechSynthesisUtterance(part)
    current = line
    line.voice = voice
    line.lang = voice.lang
    line.pitch = pitch
    const advance = () => {
      if (current !== line || closed) return
      clear()
      timer = window.setTimeout(read, 50)
    }
    line.onend = advance
    line.onerror = () => {
      if (current === line) finish()
    }
    const started = Date.now()
    const watch = () => {
      if (current !== line || closed) return
      const elapsed = Date.now() - started
      if (elapsed > 25000) {
        clear()
        synth.cancel()
        finish()
        return
      }
      if (elapsed > 1200 && !synth.speaking && !synth.pending) {
        advance()
        return
      }
      timer = window.setTimeout(watch, 350)
    }
    watch()
    try {
      synth.speak(line)
    } catch {
      finish()
    }
  }
  read()
  return () => {
    closed = true
    clear()
    synth.cancel()
  }
}

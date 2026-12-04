'use client'

import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'

export function PublicDefenseQuestionPlayback({ text }: { text: string }) {
  const owned = useRef<SpeechSynthesisUtterance | null>(null)
  const [status, setStatus] = useState('')
  useEffect(() => () => {
    // Only cancel a playback started by this question, not unrelated speech.
    if (owned.current && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      owned.current.onend = null
      owned.current.onerror = null
      window.speechSynthesis.cancel()
      owned.current = null
    }
  }, [])
  function play() {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      setStatus('القراءة الصوتية غير متاحة؛ السؤال ظاهر مكتوبًا.'); return
    }
    const synth = window.speechSynthesis
    if (owned.current) {
      owned.current.onend = null; owned.current.onerror = null
      owned.current = null; synth.cancel(); setStatus('توقفت القراءة الصوتية.'); return
    }
    if (synth.speaking || synth.pending) { setStatus('انتظر انتهاء القراءة الحالية.'); return }
    // Never submit a public question to another network TTS provider.
    const voice = synth.getVoices().find(v => v.localService && /^ar(?:-|_|$)/i.test(v.lang))
    if (!voice) { setStatus('لا يوجد صوت عربي محلي متاح؛ اقرأ السؤال المكتوب.'); return }
    try {
      const utterance = new SpeechSynthesisUtterance(text)
      utterance.voice = voice; utterance.lang = voice.lang
      owned.current = utterance
      utterance.onend = () => { if (owned.current === utterance) { owned.current = null; setStatus('انتهت القراءة.') } }
      utterance.onerror = () => { if (owned.current === utterance) { owned.current = null; setStatus('تعذرت القراءة؛ السؤال مكتوب أعلاه.') } }
      setStatus('تجري قراءة السؤال محليًا. استخدم السماعات لتجنب صدى القاعة.')
      synth.speak(utterance)
    } catch { owned.current = null; setStatus('تعذرت القراءة؛ السؤال مكتوب أعلاه.') }
  }
  return <div className="mt-1 space-y-1">
    <Button type="button" size="sm" variant="outline" onClick={play}>استمع إلى السؤال / أوقف القراءة</Button>
    {status && <p role="status">{status}</p>}
  </div>
}

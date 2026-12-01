'use client'

import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { GeminiLiveAgent } from '@/lib/voice/geminiLiveAgent'
import type { ManagedDefenseVoiceScope } from '@/lib/managed-defense-voice'

type Running = { agent: GeminiLiveAgent; timer: ReturnType<typeof setTimeout> | null; reservations: Map<string, number>; active: boolean }
function settle(sessionId: string, startedAt: number) {
  let token = ''
  try {
    token = localStorage.getItem('aact_token') || ''
  } catch {
    // Cookie authentication is still available when browser storage is blocked.
    token = ''
  }
  void fetch('/api/ai/live-usage', { method: 'POST', keepalive: true,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify({ sessionId, actualSeconds: Math.ceil((Date.now() - startedAt) / 1000) }),
  }).catch(() => {})
}
function dispose(item: Running | null) {
  if (!item || !item.active) return
  item.active = false
  if (item.timer) clearTimeout(item.timer)
  item.agent.stop()
  for (const [id, time] of item.reservations) settle(id, time)
  item.reservations.clear()
}

export function ManagedDefenseVoicePanel({ thesisId, scope }: { thesisId: string; scope: ManagedDefenseVoiceScope }) {
  const current = useRef<Running | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [active, setActive] = useState(false)
  const [status, setStatus] = useState('')
  const [question, setQuestion] = useState('')
  useEffect(() => () => { dispose(current.current); current.current = null }, [])
  function stop(message = 'أُوقف المستشار الصوتي؛ تستمر المناقشة البشرية.') {
    const item = current.current
    current.current = null
    dispose(item)
    setActive(false); setConfirmed(false); setStatus(message)
  }
  async function start() {
    if (!confirmed || current.current) return
    setQuestion(''); setActive(true); setStatus('جارٍ الاتصال الصوتي الاختياري...')
    let item: Running
    const agent = new GeminiLiveAgent({
      purpose: 'DISCUSSION', thesisId, managedDefenseScope: scope, voice: 'Aoede',
      onSessionCreated: id => {
        const time = Date.now()
        if (current.current !== item || !item.active) settle(id, time)
        else item.reservations.set(id, time)
      },
      onState: state => {
        if (current.current !== item || !item.active) return
        if (state === 'LISTENING') setStatus('المستشار يستمع إلى ميكروفون رئيس اللجنة')
        if (state === 'AI_SPEAKING') setStatus('المستشار يجيب صوتياً على جهاز الرئيس')
      },
      onAiCaption: value => { if (current.current === item && item.active) setQuestion(value.slice(0,1500)) },
      onError: () => { if (current.current === item) stop('تعذر الاتصال الصوتي. تابع المناقشة البشرية دون أي أثر على التقييم.') },
    })
    item = { agent, timer: null, reservations: new Map(), active: true }
    current.current = item
    item.timer = setTimeout(() => { if (current.current === item) stop('انتهت مدة الاستشارة القصيرة. يمكنك طلب استشارة جديدة اختيارياً.') }, 120_000)
    try { await agent.start() }
    catch { if (current.current === item) stop('المستشار الصوتي غير متاح. تابع المناقشة البشرية دون أي أثر على التقييم.') }
  }
  return <div className="space-y-2 rounded border border-white/20 p-2 text-xs">
    <p className="font-bold">استشارة صوتية مباشرة اختيارية — رئيس اللجنة فقط</p>
    <p>استعمل سماعات الرأس وتحدث بنفسك. يُرسل ميكروفونك وسياق هذا البحث إلى مزوّد الذكاء؛ لا تُرسل مسارات صوت المشاركين أو المحاضر السرية أو العلامات. تجنب التقاط أصوات الآخرين عبر الميكروفون. الصوت والاقتراح على جهازك، ولا يبثان تلقائياً للطالب. راجع السؤال قبل طرحه بنفسك في القاعة. لا يؤثر الإيقاف أو التعطل في الدرجات أو سير المناقشة.</p>
    {!active && <label className="flex gap-2"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />أوافق على الاستشارة واستخدام الميكروفون لهذا الغرض.</label>}
    <Button type="button" size="sm" variant="outline" disabled={!active && !confirmed} onClick={() => active ? stop() : void start()}>{active ? 'إيقاف المستشار الصوتي' : 'بدء استشارة صوتية (دقيقتان كحد أقصى)'}</Button>
    {status && <p role="status">{status}</p>}
    {question && <p className="whitespace-pre-wrap break-words">اقتراح خاص للمراجعة: {question}</p>}
  </div>
}

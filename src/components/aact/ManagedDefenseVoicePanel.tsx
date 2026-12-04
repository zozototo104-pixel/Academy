'use client'

import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { api } from '@/lib/store'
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

export function ManagedDefenseVoicePanel({ thesisId, scope, beginPrivateVoice, endPrivateVoice }: {
  thesisId: string; scope: ManagedDefenseVoiceScope
  beginPrivateVoice?: () => boolean; endPrivateVoice?: () => void
}) {
  const current = useRef<Running | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [active, setActive] = useState(false)
  const [status, setStatus] = useState('')
  const [question, setQuestion] = useState('')
  const [publicDraft, setPublicDraft] = useState<{ content: string; requestId: string } | null>(null)
  const [publicConfirmed, setPublicConfirmed] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [publicationStatus, setPublicationStatus] = useState('')
  useEffect(() => () => {
    const item = current.current
    current.current = null
    if (item) { dispose(item); endPrivateVoice?.() }
  }, [endPrivateVoice])
  function stop(message = 'أُوقف المستشار الصوتي؛ تستمر المناقشة البشرية.') {
    const item = current.current
    current.current = null
    dispose(item)
    if (item) endPrivateVoice?.()
    setActive(false); setConfirmed(false); setStatus(message)
  }
  async function start() {
    if (!confirmed || current.current || publishing) return
    if (!beginPrivateVoice || !endPrivateVoice) { setStatus('الاستشارة غير متاحة دون عزل ميكروفون القاعة.'); return }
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
    // Acquire the public microphone lock before opening the independent private microphone.
    if (!beginPrivateVoice()) { setStatus('تعذر عزل ميكروفون القاعة؛ الاستشارة لم تبدأ.'); return }
    setQuestion(''); setPublicDraft(null); setPublicConfirmed(false); setPublicationStatus('')
    setActive(true); setStatus('جارٍ الاتصال الصوتي الاختياري...')
    item = { agent, timer: null, reservations: new Map(), active: true }
    current.current = item
    item.timer = setTimeout(() => { if (current.current === item) stop('انتهت مدة الاستشارة القصيرة. يمكنك طلب استشارة جديدة اختيارياً.') }, 120_000)
    try { await agent.start() }
    catch { if (current.current === item) stop('المستشار الصوتي غير متاح. تابع المناقشة البشرية دون أي أثر على التقييم.') }
  }
  async function publish() {
    if (active || publishing || !publicDraft || !publicDraft.content.trim() || !publicConfirmed) return
    const draft = publicDraft
    setPublishing(true); setPublicationStatus('')
    try {
      await api('/api/defense/room', { method: 'POST', body: JSON.stringify({
        thesisId, ...scope, action: 'publish-advisory', requestId: draft.requestId,
        content: draft.content, confirmed: true,
      }) })
      setPublicDraft(null); setPublicConfirmed(false)
      setPublicationStatus('نُشر النص الذي راجعته في القاعة لجميع المشاركين دون تغيير أي علامة.')
    } catch {
      setPublicationStatus('تعذر نشر السؤال؛ يمكنك إعادة المحاولة دون تكرار الحفظ. تستمر المناقشة البشرية.')
    } finally { setPublishing(false) }
  }
  return <div className="space-y-2 rounded border border-white/20 p-2 text-xs">
    <p className="font-bold">استشارة صوتية مباشرة اختيارية — رئيس اللجنة فقط</p>
    <p>استعمل سماعات الرأس وتحدث بنفسك. يُكتم ميكروفون القاعة طوال الاستشارة ويظل مكتومًا بعد إيقافها حتى تعيد فتحه بنفسك. يُرسل ميكروفونك وسياق هذا البحث إلى مزوّد الذكاء؛ لا تُرسل مسارات صوت المشاركين أو المحاضر السرية أو العلامات. تجنب التقاط أصوات الآخرين عبر الميكروفون. الصوت والاقتراح على جهازك، ولا يبثان تلقائياً للطالب. راجع السؤال قبل طرحه بنفسك في القاعة. لا يؤثر الإيقاف أو التعطل في الدرجات أو سير المناقشة.</p>
    {!active && <label className="flex gap-2"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />أوافق على الاستشارة واستخدام الميكروفون لهذا الغرض.</label>}
    <Button type="button" size="sm" variant="outline" disabled={publishing || (!active && !confirmed)} onClick={() => active ? stop() : void start()}>{active ? 'إيقاف المستشار الصوتي' : 'بدء استشارة صوتية (دقيقتان كحد أقصى)'}</Button>
    {status && <p role="status">{status}</p>}
    {question && <p className="whitespace-pre-wrap break-words">اقتراح خاص للمراجعة: {question}</p>}
    {!active && question && !publicDraft && <Button type="button" variant="outline" size="sm" disabled={publishing}
      onClick={() => { setPublicDraft({ content: question, requestId: crypto.randomUUID() }); setPublicConfirmed(false); setPublicationStatus('') }}>
      مراجعة سؤال الاستشارة للنشر العام
    </Button>}
    {publicDraft && !active && <div className="space-y-2 rounded border p-2">
      <p>مسودة عامة منفصلة: احذف أي إجابات نموذجية أو معلومات سرية. سيظهر النص التالي للطالب والضيوف وأعضاء اللجنة.</p>
      <Textarea aria-label="السؤال العام بعد مراجعة رئيس اللجنة" maxLength={1500} value={publicDraft.content} disabled={publishing}
        onChange={event => { setPublicDraft({ content: event.target.value, requestId: crypto.randomUUID() }); setPublicConfirmed(false) }} />
      <label className="flex gap-2"><input type="checkbox" checked={publicConfirmed} disabled={publishing}
        onChange={event => setPublicConfirmed(event.target.checked)} />راجعت النص وأوافق على إظهاره لجميع المشاركين.</label>
      <Button type="button" size="sm" disabled={publishing || !publicConfirmed || !publicDraft.content.trim()}
        onClick={() => void publish()}>{publishing ? 'جارٍ النشر…' : 'نشر السؤال العام'}</Button>
      <Button type="button" size="sm" variant="outline" disabled={publishing}
        onClick={() => { setPublicDraft(null); setPublicConfirmed(false) }}>إلغاء المسودة</Button>
    </div>}
    {publicationStatus && <p role="status">{publicationStatus}</p>}
  </div>
}

'use client'

import { useEffect, useRef, useState } from 'react'
import { api } from '@/lib/store'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'

type Entry = { id: string; kind: string; text: string | null; size: number | null; createdByName: string; createdAt: string; committeeRevision: number; lifecycleRevision: number }
type ArchiveData = {
  sessionId: string; state: string; mode: string; committeeRevision: number; lifecycleRevision: number
  canAttach: boolean; canSwitch: boolean; canAsk: boolean; canPublishQuestion: boolean; minutes: { minutes: string | null; createdAt: string } | null
  entries: Entry[]; page: number; total: number; pageSize: number; maxRecordingBytes: number
}
const labels: Record<string,string> = { MINUTES: 'محضر إضافي', RECORDING: 'تسجيل', SWITCH_PROVIDER: 'تغيير طريقة الاجتماع', AI_QUESTION: 'سؤال ذكي استشاري خاص', AI_QUESTION_PUBLIC: 'سؤال راجعته اللجنة ونشرته للمشاركين', ROOM_MESSAGE: 'رسالة عامة في القاعة' }
const modes = { ACADEMY: 'قاعة الأكاديمية', ZOOM: 'Zoom', MEET: 'Google Meet', EXTERNAL: 'اجتماع خارجي', ONSITE: 'حضوري' }
const focuses = { METHODOLOGY: 'المنهجية', RESULTS: 'النتائج', CONTRIBUTION: 'الإسهام', LITERATURE: 'الأدبيات', PRESENTATION: 'العرض' }

export function DefenseSessionArchivePanel({ sessionId, onChanged }: { sessionId: string; onChanged?: () => void }) {
  return <ArchiveWorkspace key={sessionId} sessionId={sessionId} onChanged={onChanged} />
}
function PublishAdvisoryQuestion({ entry, data, onPublished }: { entry: Entry; data: ArchiveData; onPublished: () => void }) {
  const [open, setOpen] = useState(false)
  const [publicText, setPublicText] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function publish() {
    if (!confirmed || !publicText.trim() || busy) return
    setBusy(true); setError('')
    try {
      await api('/api/defense/archive', { method: 'POST', body: JSON.stringify({
        action: 'AI_QUESTION_PUBLISH', sessionId: data.sessionId, requestId: crypto.randomUUID(),
        sourceId: entry.id, publicText, confirmed: true, committeeRevision: data.committeeRevision, lifecycleRevision: data.lifecycleRevision,
      }) })
      setOpen(false); setPublicText(''); setConfirmed(false); onPublished()
    } catch (err) { setError(err instanceof Error ? err.message : 'تعذر نشر السؤال') } finally { setBusy(false) }
  }
  return <div className="mt-2 space-y-2 rounded border p-2">
    <Button type="button" size="sm" variant="outline" aria-expanded={open} disabled={busy} onClick={() => { setOpen(!open); setPublicText(''); setConfirmed(false); setError('') }}>مراجعة سؤال للنشر في القاعة</Button>
    {open && <>
      <p>النص التالي سيظهر للطالب والضيوف وأعضاء اللجنة المتصلين. لا يُنشر الاقتراح الخاص تلقائياً ولا تُعتمد درجة منه.</p>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { setPublicText((entry.text || '').slice(0,1500)); setConfirmed(false) }}>نسخ الاقتراح إلى مسودة عامة للمراجعة</Button>
      <Textarea aria-label="السؤال العام الذي راجعته اللجنة" value={publicText} maxLength={1500} disabled={busy} onChange={e => { setPublicText(e.target.value); setConfirmed(false) }} />
      <label className="flex gap-2"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e => setConfirmed(e.target.checked)} />راجعت هذا النص وأوافق على إظهاره لجميع المشاركين.</label>
      <Button type="button" size="sm" disabled={busy || !confirmed || !publicText.trim()} onClick={() => void publish()}>{busy ? 'جارٍ النشر...' : 'نشر السؤال العام'}</Button>
      {error && <p role="alert">{error}</p>}
    </>}
  </div>
}
function ArchiveWorkspace({ sessionId, onChanged }: { sessionId: string; onChanged?: () => void }) {
  const [open, setOpen] = useState(false)
  const [data, setData] = useState<ArchiveData | null>(null)
  const [page, setPage] = useState(1)
  const [reload, setReload] = useState(0)
  const [action, setAction] = useState('MINUTES')
  const [minutes, setMinutes] = useState('')
  const [reason, setReason] = useState('')
  const [mode, setMode] = useState('ACADEMY')
  const [meetingUrl, setMeetingUrl] = useState('')
  const [zoomPasscode, setZoomPasscode] = useState('')
  const [location, setLocation] = useState('')
  const [focus, setFocus] = useState('METHODOLOGY')
  const [file, setFile] = useState<File | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [requestId, setRequestId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const speech = useRef<SpeechSynthesisUtterance | null>(null)
  const [speakingId, setSpeakingId] = useState('')
  useEffect(() => () => { if (speech.current && typeof window !== 'undefined' && 'speechSynthesis' in window) { window.speechSynthesis.cancel(); speech.current = null } }, [])
  function stopSpeech() {
    if (speech.current && 'speechSynthesis' in window) window.speechSynthesis.cancel()
    speech.current = null; setSpeakingId('')
  }
  function readQuestion(entry: Entry) {
    if (entry.kind !== 'AI_QUESTION' || !entry.text || !data?.canAsk) return
    stopSpeech()
    if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') { setError('القراءة الصوتية غير متاحة على جهازك. يمكنك قراءة السؤال بنفسك.'); return }
    const utterance = new SpeechSynthesisUtterance(entry.text)
    utterance.lang = 'ar'; utterance.rate = 0.95
    // Prefer an on-device Arabic voice. Do not send the question to a cloud TTS service.
    const voice = window.speechSynthesis.getVoices().find(v => v.localService && /^ar(?:-|$)/i.test(v.lang))
    if (!voice) { setError('لا يوجد صوت عربي محلي على هذا الجهاز. اقرأ السؤال بنفسك؛ لا يتأثر التقييم.'); return }
    utterance.voice = voice
    speech.current = utterance; setSpeakingId(entry.id); setError('')
    utterance.onend = () => { if (speech.current === utterance) { speech.current = null; setSpeakingId('') } }
    utterance.onerror = () => { if (speech.current === utterance) { speech.current = null; setSpeakingId(''); setError('تعذرت القراءة الصوتية؛ استمر بالمناقشة البشرية.') } }
    try { window.speechSynthesis.speak(utterance) } catch { stopSpeech(); setError('تعذرت القراءة الصوتية؛ استمر بالمناقشة البشرية.') }
  }
  useEffect(() => {
    if (!open) return
    let cancelled = false
    api<ArchiveData>('/api/defense/archive?' + new URLSearchParams({ sessionId, page: String(page) }))
      .then(value => { if (!cancelled) { setData(value); setError('') } })
      .catch(err => { if (!cancelled) { setData(null); setError(err instanceof Error ? err.message : 'تعذر تحميل الأرشيف') } })
    return () => { cancelled = true }
  }, [open, page, reload, sessionId])
  const actions = data ? [
    ...(data.canAttach ? ['MINUTES','RECORDING'] : []),
    ...(data.canSwitch ? ['SWITCH_PROVIDER'] : []),
    ...(data.canAsk ? ['AI_QUESTION'] : []),
  ] : []
  const selected = actions.includes(action) ? action : actions[0] || ''
  function edit() { setConfirmed(false); setRequestId(''); setError(''); setNotice('') }
  function refresh() { stopSpeech(); setData(null); setReload(v => v + 1) }
  const ready = !!data && confirmed && (selected === 'MINUTES' ? minutes.trim().length >= 10 :
    selected === 'RECORDING' ? !!file && file.size > 0 && file.size <= data.maxRecordingBytes :
    selected === 'AI_QUESTION' ? !!focus :
    selected === 'SWITCH_PROVIDER' && mode !== data.mode && reason.trim().length >= 10 &&
    (!['ZOOM','MEET','EXTERNAL'].includes(mode) || !!meetingUrl.trim()) && (mode !== 'ONSITE' || !!location.trim()))
  async function save() {
    if (!data || !ready || busy) return
    const key = requestId || crypto.randomUUID()
    stopSpeech(); setRequestId(key); setBusy(true); setError(''); setNotice('')
    const input = { sessionId, requestId: key, committeeRevision: data.committeeRevision, lifecycleRevision: data.lifecycleRevision, confirmed: true }
    try {
      if (selected === 'RECORDING') {
        if (!file) return
        const mime = file.name.toLowerCase().endsWith('.mp4') ? 'video/mp4' : file.name.toLowerCase().endsWith('.webm') ? 'video/webm' : ''
        if (!mime) throw Error('اختر ملف MP4 أو WebM')
        const chunkSize = 2 * 1024 * 1024
        const total = Math.ceil(file.size / chunkSize)
        const digest = async (blob: Blob) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())), b => b.toString(16).padStart(2, '0')).join('')
        const fileSha256 = await digest(file)
        const manifest = { ...input, fileSize: file.size, total, fileSha256 }
        const send = async (fields: Record<string, string | number | boolean>, body?: Blob) => {
          const params = new URLSearchParams(Object.entries({ ...manifest, ...fields }).map(([k,v]) => [k,String(v)]))
          const response = await fetch('/api/defense/archive?' + params, { method: 'PUT', body, headers: { 'Content-Type': mime } })
          const result = await response.json().catch(() => ({}))
          if (!response.ok || !result.ok) throw Error(result.error || 'تعذر رفع التسجيل؛ أعد المحاولة لاستكمال الأجزاء')
          return result
        }
        let archived = false
        for (let index = 0; index < total; index++) {
          const part = file.slice(index * chunkSize, Math.min(file.size, (index + 1) * chunkSize))
          setNotice('جارٍ رفع الجزء ' + (index + 1) + ' من ' + total)
          const result = await send({ uploadAction: 'chunk', index, partSha256: await digest(part) }, part)
          if (result.entryId) { archived = true; break }
        }
        if (!archived) {
          setNotice('جارٍ التحقق من التسجيل وتجميعه')
          await send({ uploadAction: 'complete' })
        }
      } else {
        await api('/api/defense/archive', { method: 'POST', body: JSON.stringify({ ...input, action: selected,
          ...(selected === 'MINUTES' ? { reason: minutes } : selected === 'AI_QUESTION' ? { focus } : { reason, mode, meetingUrl, location, ...(mode === 'ZOOM' ? { zoomPasscode } : {}) }) }) })
      }
      setMinutes(''); setReason(''); setMeetingUrl(''); setZoomPasscode(''); setLocation(''); setFile(null); setConfirmed(false); setRequestId('')
      setNotice('حُفظ الإجراء في أرشيف هذه المحاولة دون تغيير الدرجة.')
      setPage(1); refresh()
      if (selected === 'SWITCH_PROVIDER') onChanged?.()
    } catch (err) { setError(err instanceof Error ? err.message : 'تعذر حفظ الإجراء') }
    finally { setBusy(false) }
  }
  return <section className="space-y-2 rounded border p-2 text-xs" dir="rtl">
    <Button type="button" size="sm" variant="outline" aria-expanded={open} disabled={busy} onClick={() => { stopSpeech(); setOpen(!open); setData(null) }}>أرشيف المحاولة وتغيير طريقة المناقشة والذكاء الاختياري</Button>
    {open && <>
      <p>هذا الأرشيف خاص بالإدارة ورئيس اللجنة المعيّن، ويضم الرسائل العامة التي ظهرت للمشاركين. لا يعرض للطالب الاقتراحات السرية أو أسباب القرارات.</p>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={refresh}>تحديث الأرشيف والحالة</Button>
      {!data && !error && <p>جارٍ التحميل...</p>}
      {data && <>
        {data.minutes?.minutes && <details><summary>المحضر الرسمي عند إنهاء الجلسة</summary><p className="whitespace-pre-wrap">{data.minutes.minutes}</p></details>}
        <p>المواد المؤرشفة: {data.total}</p>
        {data.entries.map(entry => <div key={entry.id} className="rounded bg-slate-50 p-2">
          <p className="font-bold">{labels[entry.kind] || entry.kind} — {entry.createdByName} · {new Date(entry.createdAt).toLocaleString('ar-EG')}</p>
          {entry.text && <p className="whitespace-pre-wrap break-words">{entry.text}</p>}
          {entry.kind === 'AI_QUESTION' && data.canAsk && <Button type="button" size="sm" variant="outline" onClick={() => speakingId === entry.id ? stopSpeech() : readQuestion(entry)}>{speakingId === entry.id ? 'إيقاف قراءة السؤال' : 'قراءة السؤال صوتياً على جهازي'}</Button>}
          {entry.kind === 'AI_QUESTION' && data.canPublishQuestion && entry.committeeRevision === data.committeeRevision && entry.lifecycleRevision === data.lifecycleRevision &&
            <PublishAdvisoryQuestion key={entry.id + ':' + data.lifecycleRevision + ':' + data.committeeRevision} entry={entry} data={data} onPublished={() => { setNotice('نُشر النص الذي راجعته اللجنة دون تعديل الدرجة.'); setPage(1); refresh() }} />}
          {entry.kind === 'RECORDING' && <a className="underline" href={'/api/defense/archive?' + new URLSearchParams({ sessionId, entryId: entry.id })}>تنزيل التسجيل ({Math.round((entry.size || 0)/1024)} كيلوبايت)</a>}
        </div>)}
        {data.total > data.pageSize && <div className="flex gap-2">
          <Button type="button" size="sm" disabled={busy || data.page <= 1} onClick={() => { stopSpeech(); setData(null); setPage(data.page - 1) }}>السابق</Button>
          <Button type="button" size="sm" disabled={busy || data.page * data.pageSize >= data.total} onClick={() => { stopSpeech(); setData(null); setPage(data.page + 1) }}>التالي</Button>
        </div>}
        {!!actions.length && <div className="space-y-2 rounded border p-2">
          <select aria-label="إجراء أرشيف المحاولة" value={selected} disabled={busy} className="w-full rounded border p-2" onChange={e => { edit(); setAction(e.target.value) }}>
            {actions.map(value => <option key={value} value={value}>{labels[value]}</option>)}
          </select>
          {selected === 'MINUTES' && <Textarea aria-label="محضر إضافي للمحاولة" value={minutes} maxLength={12000} disabled={busy} onChange={e => { edit(); setMinutes(e.target.value) }} placeholder="محضر إضافي لا يستبدل محضر الإنهاء الرسمي" />}
          {selected === 'RECORDING' && <>
            <Input aria-label="ملف تسجيل المحاولة" type="file" accept=".mp4,.webm,video/mp4,video/webm" disabled={busy} onChange={e => { edit(); setFile(e.target.files?.[0] || null) }} />
            <p>{file ? file.name : 'ارفع تسجيل الاجتماع الذي لديك إذن بحفظه'} — الحد 20 ميجابايت لكل ملف. يمكن إرفاق أكثر من جزء.</p>
          </>}
          {selected === 'SWITCH_PROVIDER' && <>
            <p>ستغلق اتصالات القاعة والدعوات السابقة دون حذف سجلها أو إعادة بدء التقييم. تبقى المحاولة واللجنة والحضور والمستحق المالي كما هي.</p>
            <select aria-label="طريقة الاجتماع البديلة" value={mode} disabled={busy} className="w-full rounded border p-2" onChange={e => { edit(); setMode(e.target.value); setMeetingUrl(''); setZoomPasscode(''); setLocation('') }}>
              {Object.entries(modes).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            {mode === 'ZOOM' && <Input aria-label="رمز مرور Zoom البديل (اختياري)" type="password" autoComplete="off" maxLength={64} value={zoomPasscode} disabled={busy} onChange={e => { edit(); setZoomPasscode(e.target.value) }} />}
            {mode !== 'ONSITE' ? <Input aria-label="رابط الاجتماع البديل" value={meetingUrl} disabled={busy} onChange={e => { edit(); setMeetingUrl(e.target.value) }} /> :
              <Input aria-label="مكان الاجتماع البديل" value={location} disabled={busy} onChange={e => { edit(); setLocation(e.target.value) }} />}
            <Textarea aria-label="سبب تغيير طريقة المناقشة" value={reason} maxLength={2000} disabled={busy} onChange={e => { edit(); setReason(e.target.value) }} />
          </>}
          {selected === 'AI_QUESTION' && <>
            <p>اقتراح نصي اختياري من سياق البحث فقط، ويمكن لرئيس اللجنة تشغيل قراءة محلية للسؤال يدوياً. لا يستمع إلى الطالب ولا يعتمد درجات. عند تعذر الذكاء أو الصوت تستمر المناقشة البشرية.</p>
            <select aria-label="محور السؤال الذكي" value={focus} disabled={busy} className="w-full rounded border p-2" onChange={e => { edit(); setFocus(e.target.value) }}>
              {Object.entries(focuses).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </>}
          <label className="flex gap-2"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e => setConfirmed(e.target.checked)} />{selected === 'RECORDING' ? 'أؤكد أن لدي إذنًا لحفظ التسجيل في الأرشيف الأكاديمي' : selected === 'AI_QUESTION' ? 'أطلب هذا الاقتراح النصي اختيارياً دون أثر أكاديمي' : 'أؤكد حفظ الإجراء لهذه المحاولة المحددة'}</label>
          <Button type="button" size="sm" disabled={!ready || busy} onClick={() => void save()}>{busy ? 'جارٍ الحفظ...' : selected === 'AI_QUESTION' ? 'اقتراح سؤال للجنة' : 'حفظ الإجراء'}</Button>
        </div>}
      </>}
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </>}
  </section>
}

'use client'

import { useEffect, useState } from 'react'
import dynamic from 'next/dynamic'

const DefenseRoom = dynamic(() => import('@/components/aact/DefenseRoom').then(mod => mod.DefenseRoom), { ssr: false })
import { api } from '@/lib/store'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'

type Member = { userId: string; nameSnapshot: string }
type Candidate = { id: string; name: string; email: string }
type Session = { id: string; thesisId: string; title: string; attempt: number; fileVersion: number; scheduledAt: string; state: string; mode?: string;
  committeeRevision: number; lifecycleRevision: number; startedAt?: string | null; endedAt?: string | null; chairUserId: string | null; quorum: number | null; members: Member[]; current: boolean; canConfigure: boolean; canOperate: boolean }
type AdminData = { session: Session | null; candidates: Candidate[] }
type Queue = { sessions: Session[]; count: number; page: number; pageSize: number }
type Question = { id: string; question: string; focus: string; expectedDiscussion?: string | null }
type QuestionPage = { session: Session; questions: Question[]; count: number; page: number; pageSize: number }
const errorText = (error: unknown) => error instanceof Error ? error.message : 'تعذر تحميل الجلسة'

export function DefenseSessionCommittee({ thesisId, onChanged }: { thesisId: string; onChanged?: () => void }) {
  const [open, setOpen] = useState(false)
  const [data, setData] = useState<AdminData | null>(null)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  useEffect(() => {
    if (!open) return
    let cancelled = false
    api<AdminData>('/api/defense/sessions?' + new URLSearchParams({ thesisId }))
      .then(value => { if (!cancelled) { setData(value); setError('') } })
      .catch(err => { if (!cancelled) { setData(null); setError(errorText(err)) } })
    return () => { cancelled = true }
  }, [thesisId, open, reload])
  return <div className="space-y-2 rounded border bg-white p-2" dir="rtl">
    <Button type="button" size="sm" variant="outline" aria-expanded={open} onClick={() => { setOpen(!open); setData(null); setError('') }}>هوية الجلسة وتعيين حسابات اللجنة</Button>
    {open && (error ? <p role="alert">{error}</p> : !data ? <p>جارٍ التحميل...</p> : !data.session ? <p>موعد تاريخي بلا هوية جلسة مستقلة؛ لم تُستنتج لجنة من الأسماء المحفوظة.</p> :
      <CommitteeEditor key={data.session.id + ':' + data.session.committeeRevision} session={data.session} initialCandidates={data.candidates}
        refresh={() => { setData(null); setReload(v => v + 1); onChanged?.() }} />)}
  </div>
}

function CommitteeEditor({ session, initialCandidates, refresh }: { session: Session; initialCandidates: Candidate[]; refresh: () => void }) {
  const [members, setMembers] = useState(session.members)
  const [chair, setChair] = useState(session.chairUserId || '')
  const [quorum, setQuorum] = useState(String(session.quorum || ''))
  const [reason, setReason] = useState('')
  const [search, setSearch] = useState('')
  const [candidates, setCandidates] = useState(initialCandidates)
  const [candidate, setCandidate] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  async function find() {
    setBusy(true); setError('')
    try {
      const data = await api<AdminData>('/api/defense/sessions?' + new URLSearchParams({ thesisId: session.thesisId, search }))
      if (data.session?.id !== session.id || data.session.committeeRevision !== session.committeeRevision) { refresh(); return }
      setCandidates(data.candidates); setCandidate('')
    } catch (err) { setError(errorText(err)) } finally { setBusy(false) }
  }
  async function save() {
    if (busy || !session.canConfigure) return
    setBusy(true); setError(''); setNotice('')
    try {
      await api('/api/defense/sessions', { method: 'POST', body: JSON.stringify({ sessionId: session.id, committeeRevision: session.committeeRevision,
        memberIds: members.map(member => member.userId), chairUserId: chair, quorum: Number(quorum), reason }) })
      refresh()
    } catch (err) { setError(errorText(err)) } finally { setBusy(false) }
  }
  const selected = candidates.find(item => item.id === candidate)
  return <div className="space-y-2 text-xs">
    <p className="font-bold">المحاولة {session.attempt} · نسخة الملف {session.fileVersion} · {new Date(session.scheduledAt).toLocaleString('ar-EG')}</p>
    <p className="break-all">معرّف الجلسة: {session.id}</p>
    <p>هذه الحسابات تخوّل أصحابها الاطلاع على أسئلة التحضير المعتمدة لهذه الجلسة فقط. يمكن لرئيس اللجنة أو الإدارة توثيق الحضور والبدء والإنهاء بشرياً. دخول القاعة والدعوات مرتبطان بهوية المحاولة. الحضور الآلي والتسجيل المرتبط بالمحاولة ما زالا قيد التطوير.</p>
    <p>{session.committeeRevision ? 'اللجنة المحفوظة — مراجعة ' + session.committeeRevision : 'لم تُعتمد حسابات اللجنة بعد'}</p>
    {session.canConfigure && <>
      <Input aria-label="بحث عن حساب عضو اللجنة" value={search} onChange={e => setSearch(e.target.value)} disabled={busy} placeholder="الاسم أو البريد" />
      <Button type="button" size="sm" variant="outline" onClick={() => void find()} disabled={busy}>بحث عن حساب</Button>
      <select aria-label="حساب عضو اللجنة" className="w-full rounded border p-2" value={candidate} onChange={e => setCandidate(e.target.value)} disabled={busy}>
        <option value="">اختر حساباً نشطاً</option>{candidates.filter(item => !members.some(m => m.userId === item.id)).map(item => <option key={item.id} value={item.id}>{item.name} — {item.email}</option>)}
      </select>
      <Button type="button" size="sm" disabled={busy || !selected || members.length >= 6 || members.some(m => m.userId === candidate)}
        onClick={() => { if (selected) setMembers(old => [...old, { userId: selected.id, nameSnapshot: selected.name }]); setCandidate('') }}>إضافة عضو</Button>
    </>}
    {members.map(member => <div key={member.userId} className="flex flex-wrap items-center gap-2">
      <span>{member.nameSnapshot}{chair === member.userId ? ' — الرئيس' : ''}</span>
      {session.canConfigure && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { setMembers(old => old.filter(m => m.userId !== member.userId)); if (chair === member.userId) setChair('') }}>إزالة</Button>}
    </div>)}
    {session.canConfigure && <>
      <select aria-label="رئيس اللجنة" className="w-full rounded border p-2" value={chair} onChange={e => setChair(e.target.value)} disabled={busy}>
        <option value="">حدد الرئيس</option>{members.map(member => <option key={member.userId} value={member.userId}>{member.nameSnapshot}</option>)}
      </select>
      <Input aria-label="نصاب اللجنة" type="number" min={1} max={members.length || 1} step={1} value={quorum} onChange={e => setQuorum(e.target.value)} disabled={busy} placeholder="عدد الأعضاء المطلوب" />
      <Textarea aria-label="سبب اعتماد اللجنة" value={reason} onChange={e => setReason(e.target.value)} disabled={busy} maxLength={2000} placeholder="سبب التعيين أو التغيير (سجل إداري)" />
      <Button type="button" size="sm" disabled={busy || !members.some(m => m.userId === chair) || !Number.isInteger(Number(quorum)) || Number(quorum) < 1 || Number(quorum) > members.length || reason.trim().length < 10}
        onClick={() => void save()}>اعتماد حسابات اللجنة والنصاب</Button>
    </>}
    {!session.canConfigure && <p>لا يمكن تعديل التعيين بعد بدء المناقشة أو تغير النسخة.</p>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <HumanLifecycle key={session.id + ':' + session.lifecycleRevision + ':' + session.committeeRevision} session={session} refresh={refresh} />
  </div>
}

export function AssignedDefenseSessions() {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(1)
  const [queue, setQueue] = useState<Queue | null>(null)
  const [reload, setReload] = useState(0)
  const [selected, setSelected] = useState('')
  const [roomId, setRoomId] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    if (!open) return
    let cancelled = false
    api<Queue>('/api/defense/sessions?page=' + page).then(value => { if (!cancelled) { setQueue(value); setError('') } })
      .catch(err => { if (!cancelled) { setQueue(null); setError(errorText(err)) } })
    return () => { cancelled = true }
  }, [open, page, reload])
  return <div className="mb-4 space-y-2 rounded-xl border bg-white p-3 text-xs" dir="rtl">
    <Button type="button" variant="outline" size="sm" aria-expanded={open} onClick={() => { setOpen(!open); setSelected(''); setRoomId(''); setQueue(null); setError('') }}>جلسات المناقشة التي أُعيّنت في لجنتها</Button>
    {open && (error ? <p role="alert">{error}</p> : !queue ? <p>جارٍ التحميل...</p> : <>
      {!queue.count && <p>لا توجد جلسات معينة لهذا الحساب.</p>}
      {queue.sessions.map(session => <div key={session.id} className="rounded border p-2">
        <p>{session.title} — المحاولة {session.attempt} — {new Date(session.scheduledAt).toLocaleString('ar-EG')}</p>
        <Button type="button" size="sm" variant="outline" aria-expanded={selected === session.id} onClick={() => setSelected(selected === session.id ? '' : session.id)}>أسئلة التحضير المعتمدة — سرية</Button>
        {session.mode === 'ACADEMY' && <Button type="button" size="sm" variant="outline" onClick={() => setRoomId(roomId === session.id ? '' : session.id)}>{roomId === session.id ? 'إغلاق القاعة' : 'دخول القاعة بصفتي عضواً'}</Button>}
        {roomId === session.id && <DefenseRoom key={session.id} thesis={{ id: session.thesisId, title: session.title, abstract: '', defenseDate: session.scheduledAt, committee: JSON.stringify(session.members.map(m => m.nameSnapshot)) }} mode="committee" expectedSessionId={session.id} onFinished={() => { setRoomId(''); setReload(v => v + 1) }} />}
        {selected === session.id && <CommitteeQuestions key={session.id} sessionId={session.id} onChanged={() => { setQueue(null); setSelected(''); setReload(v => v + 1) }} />}
      </div>)}
      {queue.count > queue.pageSize && <div className="flex gap-2"><Button type="button" size="sm" disabled={queue.page <= 1} onClick={() => { setQueue(null); setSelected(''); setPage(queue.page - 1) }}>السابق</Button>
        <Button type="button" size="sm" disabled={queue.page * queue.pageSize >= queue.count} onClick={() => { setQueue(null); setSelected(''); setPage(queue.page + 1) }}>التالي</Button></div>}
    </>)}
  </div>
}
function CommitteeQuestions({ sessionId, onChanged }: { sessionId: string; onChanged: () => void }) {
  const [page, setPage] = useState(1)
  const [data, setData] = useState<QuestionPage | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let cancelled = false
    api<QuestionPage>('/api/defense/sessions?' + new URLSearchParams({ sessionId, page: String(page) }))
      .then(value => { if (!cancelled) { setData(value); setError('') } })
      .catch(err => { if (!cancelled) { setData(null); setError(errorText(err)) } })
    return () => { cancelled = true }
  }, [sessionId, page])
  return <div className="space-y-2 border p-2">
    {error ? <p role="alert">{error}</p> : !data ? <p>جارٍ التحميل...</p> : <>
      <HumanLifecycle key={data.session.id + ':' + data.session.lifecycleRevision} session={data.session} refresh={onChanged} />
      <p>نسخة {data.session.fileVersion} — {data.count} سؤال معتمد. لا تُعرض للطالب.</p>
      {data.questions.map(item => <div key={item.id} className="rounded bg-slate-50 p-2"><p className="font-bold">{item.question}</p><p>{item.focus}</p>{item.expectedDiscussion && <p className="whitespace-pre-wrap">نقاط المناقشة: {item.expectedDiscussion}</p>}</div>)}
      {data.count > data.pageSize && <div className="flex gap-2"><Button type="button" size="sm" disabled={data.page <= 1} onClick={() => { setData(null); setPage(data.page - 1) }}>السابق</Button>
        <Button type="button" size="sm" disabled={data.page * data.pageSize >= data.count} onClick={() => { setData(null); setPage(data.page + 1) }}>التالي</Button></div>}
    </>}
  </div>
}

function HumanLifecycle({ session, refresh }: { session: Session; refresh: () => void }) {
  const [members, setMembers] = useState<string[]>([])
  const [studentPresent, setStudentPresent] = useState(false)
  const [reason, setReason] = useState('')
  const [minutes, setMinutes] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const phase = session.state === 'SCHEDULED' ? 'START' : session.state === 'IN_PROGRESS' ? 'END' : null
  if (!phase || !session.canOperate || !session.chairUserId || session.quorum == null) return null
  const ready = studentPresent && members.includes(session.chairUserId) && members.length >= session.quorum &&
    reason.trim().length >= 10 && (phase === 'START' || minutes.trim().length >= 10)
  async function submit() {
    if (busy || !ready) return
    setBusy(true); setError('')
    try {
      await api('/api/defense/lifecycle', { method: 'POST', body: JSON.stringify({
        sessionId: session.id, action: phase, committeeRevision: session.committeeRevision,
        lifecycleRevision: session.lifecycleRevision, memberIds: members, studentPresent, reason, minutes,
      }) })
      refresh()
    } catch (err) { setError(errorText(err)) } finally { setBusy(false) }
  }
  return <div className="space-y-2 rounded border p-2" dir="rtl">
    <p className="font-bold">{phase === 'START' ? 'بدء المناقشة البشرية' : 'إنهاء المناقشة البشرية'}</p>
    <p>توثيق يدوي للحضور الفعلي؛ لا يعتمد على المناقش الذكي. اختر من حضر فعلاً. النصاب {session.quorum} مع حضور الرئيس والطالب.</p>
    {session.members.map(member => <label key={member.userId} className="flex gap-2">
      <input type="checkbox" checked={members.includes(member.userId)} disabled={busy}
        onChange={e => { const checked = e.target.checked; setMembers(old => checked ? [...old, member.userId] : old.filter(id => id !== member.userId)) }} />
      {member.nameSnapshot}{member.userId === session.chairUserId ? ' — الرئيس' : ''}
    </label>)}
    <label className="flex gap-2"><input type="checkbox" checked={studentPresent} disabled={busy} onChange={e => setStudentPresent(e.target.checked)} />الطالب حاضر فعلياً</label>
    <Textarea aria-label="سبب توثيق الحضور" value={reason} onChange={e => setReason(e.target.value)} maxLength={2000} disabled={busy} />
    {phase === 'END' && <Textarea aria-label="محضر المناقشة البشري" value={minutes} onChange={e => setMinutes(e.target.value)} maxLength={12000} disabled={busy} />}
    <Button type="button" size="sm" disabled={!ready || busy} onClick={() => void submit()}>{phase === 'START' ? 'توثيق الحضور وبدء الجلسة' : 'توثيق الحضور وإنهاء الجلسة'}</Button>
    {error && <p role="alert" className="text-red-700">{error}</p>}
  </div>
}

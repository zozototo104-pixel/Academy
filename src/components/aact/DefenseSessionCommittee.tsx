'use client'

import { useEffect, useState } from 'react'
import dynamic from 'next/dynamic'

const DefenseRoom = dynamic(() => import('@/components/aact/DefenseRoom').then(mod => mod.DefenseRoom), { ssr: false })
import { api } from '@/lib/store'
import { DefenseZoomJoin } from '@/components/aact/DefenseZoomJoin'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { DefenseSessionArchivePanel } from '@/components/aact/DefenseSessionArchivePanel'
import { incidentDispositions } from '@/lib/defense-incident-disposition'
import { DefenseMemberEvaluationPanel } from '@/components/aact/DefenseMemberEvaluationPanel'
import { DefenseOutcomePanel } from '@/components/aact/DefenseOutcomePanel'

type Member = { userId: string; nameSnapshot: string }
type Candidate = { id: string; name: string; email: string }
type Session = { id: string; thesisId: string; title: string; attempt: number; fileVersion: number; scheduledAt: string; state: string; mode?: string; meetingUrl?: string | null; location?: string | null;
  committeeRevision: number; lifecycleRevision: number; startedAt?: string | null; endedAt?: string | null; chairUserId: string | null; quorum: number | null; members: Member[]; current: boolean; canConfigure: boolean; canOperate: boolean; canManageSchedule: boolean; canRemindCommittee?: boolean; closedAt?: string | null }
type LegacyAdoption = { eligible: boolean; reasons: string[]; revision: string; scheduledAt: string | null; fileVersion: number; mode: string }
type AdminData = { session: Session | null; candidates: Candidate[]; legacyAdoption?: LegacyAdoption | null }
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
    {open && (error ? <p role="alert">{error}</p> : !data ? <p>جارٍ التحميل...</p> : !data.session ? <div className="space-y-2"><p>موعد تاريخي بلا هوية جلسة مستقلة؛ لم تُستنتج لجنة من الأسماء المحفوظة.</p>
      {data.legacyAdoption && <LegacyAppointmentAdoption key={data.legacyAdoption.revision} thesisId={thesisId} check={data.legacyAdoption}
        onChanged={() => { setData(null); setReload(v => v + 1); onChanged?.() }} />}</div> :
      <CommitteeEditor key={data.session.id + ':' + data.session.committeeRevision} session={data.session} initialCandidates={data.candidates}
        refresh={() => { setData(null); setReload(v => v + 1); onChanged?.() }} />)}
    {open && <LegacyDefenseEvidence key={thesisId} thesisId={thesisId} />}
  </div>
}

function LegacyAppointmentAdoption({ thesisId, check, onChanged }: { thesisId: string; check: LegacyAdoption; onChanged: () => void }) {
  const [confirmed, setConfirmed] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function adopt() {
    if (!check.eligible || !confirmed || reason.trim().length < 10 || busy) return
    setBusy(true); setError('')
    try {
      await api('/api/defense/sessions', { method: 'POST', body: JSON.stringify({ action: 'ADOPT_LEGACY_APPOINTMENT',
        thesisId, revision: check.revision, confirmed, reason }) })
      onChanged()
    } catch (err) { setError(errorText(err)) } finally { setBusy(false) }
  }
  return <div className="space-y-2 rounded border p-2 text-xs">
    <p className="font-bold">تسوية موعد قديم لم يبدأ</p>
    {check.scheduledAt && <p>الموعد: {new Date(check.scheduledAt).toLocaleString('ar-EG')} · النسخة {check.fileVersion} · {check.mode}</p>}
    {!check.eligible ? <><p className="text-amber-700">لا يمكن التسوية الآلية؛ تُحفظ البيانات للمراجعة الفردية.</p>
      <ul className="list-disc pr-4">{check.reasons.map(item => <li key={item}>{item}</li>)}</ul></> : <>
      <p>ينشأ معرّف محاولة مستقل دون تغيير الموعد أو الدرجات أو الرسوم. يلزم تعيين اللجنة بالحسابات الفعلية بعد التسوية.</p>
      <Textarea value={reason} maxLength={2000} onChange={e => setReason(e.target.value)} placeholder="سبب اعتماد الموعد التاريخي" disabled={busy} />
      <label className="flex gap-2"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} disabled={busy} />
        تحققت من التسجيل والنسخة والموعد ومن عدم بدء أي مناقشة أو استحقاق رسوم سابق.</label>
      <Button type="button" size="sm" disabled={!confirmed || reason.trim().length < 10 || busy} onClick={() => void adopt()}>{busy ? 'جارٍ الاعتماد...' : 'اعتماد هوية الموعد المحفوظ'}</Button>
    </>}
    {error && <p role="alert">{error}</p>}
  </div>
}

type LegacyEvidence = { messages: { id: string; role: string; content: string; createdAt: string; score: number | null }[];
  count: number; page: number; pageSize: number; hasManaged: boolean; hasRecording: boolean;
  metadata: { defenseDate: string | null; defenseStatus: string | null; defenseCompletedAt: string | null;
    committee: string | null; defenseAttendance: string | null; defenseMinutes: string | null;
    resultScore: number | null; writtenScore: number | null; passed: boolean | null } | null }

function LegacyDefenseEvidence({ thesisId }: { thesisId: string }) {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(1)
  const [data, setData] = useState<LegacyEvidence | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!open) return
    let cancelled = false
    api<LegacyEvidence>('/api/defense/sessions?' + new URLSearchParams({ thesisId, legacy: '1', page: String(page) }))
      .then(value => { if (!cancelled) { setData(value); setError('') } })
      .catch(err => { if (!cancelled) { setData(null); setError(errorText(err)) } })
    return () => { cancelled = true }
  }, [thesisId, open, page])
  return <div className="space-y-2 rounded border p-2 text-xs">
    <Button type="button" size="sm" variant="outline" aria-expanded={open} onClick={() => { setOpen(!open); setData(null); setError('') }}>السجل التاريخي غير المنسوب لمحاولة — للإدارة فقط</Button>
    {open && <>
      <p>عرض للقراءة فقط. لا يُستنتج الحضور أو هوية اللجنة أو نتيجة جديدة من السجلات القديمة.</p>
      {error ? <p role="alert">{error}</p> : !data ? <p>جارٍ التحميل...</p> : <>
        {data.hasManaged && <p className="text-amber-700">توجد محاولات مستقلة؛ لا تُنسب الرسائل التاريخية لأي منها. لا نعرض حقول البحث الحالية بوصفها سجلًا تاريخيًا.</p>}
        {data.metadata && <div className="space-y-1">
          {data.metadata.defenseDate && <p>الموعد المحفوظ: {new Date(data.metadata.defenseDate).toLocaleString('ar-EG')}</p>}
          {data.metadata.defenseStatus && <p>الحالة المحفوظة: {data.metadata.defenseStatus}</p>}
          {data.metadata.defenseCompletedAt && <p>وقت الإكمال المسجل: {new Date(data.metadata.defenseCompletedAt).toLocaleString('ar-EG')}</p>}
          {data.metadata.committee && <p className="break-words">أسماء اللجنة التاريخية: {data.metadata.committee}</p>}
          {data.metadata.defenseAttendance && <p className="whitespace-pre-wrap">الحضور المحفوظ: {data.metadata.defenseAttendance}</p>}
          {data.metadata.defenseMinutes && <details><summary>المحضر الكامل المحفوظ</summary><p className="whitespace-pre-wrap break-words">{data.metadata.defenseMinutes}</p></details>}
          {data.metadata.writtenScore != null && <p>علامة البحث المحفوظة: {data.metadata.writtenScore}</p>}
          {data.metadata.resultScore != null && <p>علامة المناقشة المحفوظة: {data.metadata.resultScore}</p>}
          {data.metadata.passed != null && <p>القرار المسجل: {data.metadata.passed ? 'اجتاز' : 'لم يجتز'}</p>}
          {data.hasRecording && <a className="underline" href={'/api/admin/defense-recording?' + new URLSearchParams({ thesisId })} target="_blank" rel="noreferrer">عرض التسجيل التاريخي</a>}
        </div>}
        <p>عدد الرسائل التاريخية: {data.count}</p>
        {data.messages.map(message => <div key={message.id} className="rounded bg-slate-50 p-2">
          <p className="font-bold">{message.role} · {new Date(message.createdAt).toLocaleString('ar-EG')}</p>
          <p className="whitespace-pre-wrap break-words">{message.content}</p>
          {message.score != null && <p>التقييم القديم المسجل: {message.score}</p>}
        </div>)}
        {data.count > data.pageSize && <div className="flex gap-2">
          <Button type="button" size="sm" disabled={data.page <= 1} onClick={() => { setData(null); setPage(data.page - 1) }}>السابق</Button>
          <Button type="button" size="sm" disabled={data.page * data.pageSize >= data.count} onClick={() => { setData(null); setPage(data.page + 1) }}>التالي</Button>
        </div>}
      </>}
    </>}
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
  async function remind() {
    if (busy || !session.canRemindCommittee) return
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await api<{ added: number; duplicate: boolean }>('/api/defense/sessions', { method: 'POST', body: JSON.stringify({
        action: 'REMIND_COMMITTEE', sessionId: session.id, committeeRevision: session.committeeRevision,
        lifecycleRevision: session.lifecycleRevision, confirmed: true,
      }) })
      setNotice(result.duplicate ? 'التذكير لهذه المراجعة محفوظ مسبقاً؛ لم يُكرر.' : 'أُدرج تذكير اللجنة في قائمة الإرسال المحمية: ' + result.added + ' مستلم.')
    } catch (err) { setError(errorText(err)) } finally { setBusy(false) }
  }
  const selected = candidates.find(item => item.id === candidate)
  return <div className="space-y-2 text-xs">
    <p className="font-bold">المحاولة {session.attempt} · نسخة الملف {session.fileVersion} · {new Date(session.scheduledAt).toLocaleString('ar-EG')}</p>
    <p className="break-all">معرّف الجلسة: {session.id}</p>
    <p>حالة المحاولة: {scheduleStateLabels[session.state] || session.state}</p>
    <p>هذه الحسابات تخوّل أصحابها الاطلاع على أسئلة التحضير المعتمدة لهذه الجلسة فقط. يمكن لرئيس اللجنة أو الإدارة توثيق الحضور والبدء والإنهاء بشرياً. دخول القاعة والدعوات مرتبطان بهوية المحاولة. سجل الاتصال دليل تقني مساعد فقط؛ لا يُعدّ حضوراً أو غياباً أكاديمياً. يمكن إرفاق تسجيلات ومحاضر مستقلة وتغيير طريقة الاجتماع من أرشيف المحاولة.</p>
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
    {session.canRemindCommittee && <div className="space-y-1 rounded border p-2">
      <p>تذكير اختياري خلال 24 ساعة قبل الموعد. لا يتكرر للمراجعة نفسها ولا يتضمن رابطاً سرياً أو بيانات البحث.</p>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void remind()}>إدراج تذكير لأعضاء اللجنة الحاليين</Button>
    </div>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <HumanLifecycle key={session.id + ':' + session.lifecycleRevision + ':' + session.committeeRevision} session={session} refresh={refresh} />
    <AttendanceEvidence key={'attendance:' + session.id + ':' + session.lifecycleRevision + ':' + session.committeeRevision} session={session} onChanged={refresh} />
    <ScheduleControls key={'schedule:' + session.id + ':' + session.lifecycleRevision + ':' + session.committeeRevision} session={session} refresh={refresh} />
    <DefenseSessionArchivePanel sessionId={session.id} onChanged={refresh} />
    <DefenseMemberEvaluationPanel sessionId={session.id} onChanged={refresh} />
    <DefenseOutcomePanel key={session.id} sessionId={session.id} onChanged={refresh} />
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
      <Button type="button" size="sm" variant="outline" onClick={() => { setRoomId(''); setSelected(''); setQueue(null); setReload(v => v + 1) }}>تحديث الجلسات وطريقة الاجتماع</Button>
      {!queue.count && <p>لا توجد جلسات معينة لهذا الحساب.</p>}
      {queue.sessions.map(session => <div key={session.id} className="rounded border p-2">
        <p>{session.title} — المحاولة {session.attempt} — {new Date(session.scheduledAt).toLocaleString('ar-EG')}</p>
        {session.state !== 'COMPLETED' && <Button type="button" size="sm" variant="outline" aria-expanded={selected === session.id} onClick={() => setSelected(selected === session.id ? '' : session.id)}>أسئلة التحضير المعتمدة — سرية</Button>}
        {session.state === 'COMPLETED' && <DefenseMemberEvaluationPanel sessionId={session.id} />}
        {session.state !== 'COMPLETED' && session.mode === 'ACADEMY' && <Button type="button" size="sm" variant="outline" onClick={() => setRoomId(roomId === session.id ? '' : session.id)}>{roomId === session.id ? 'إغلاق القاعة' : 'دخول القاعة بصفتي عضواً'}</Button>}
        {session.current && session.mode === 'ZOOM' && <DefenseZoomJoin key={session.id} sessionId={session.id} title={session.title} />}
        {session.mode !== 'ACADEMY' && session.mode !== 'ZOOM' && session.meetingUrl && <a href={session.meetingUrl} target="_blank" rel="noreferrer" className="block underline">الانضمام إلى الاجتماع الخارجي الحالي</a>}
        {session.mode === 'ONSITE' && session.location && <p>مكان المناقشة: {session.location}</p>}
        {session.state !== 'COMPLETED' && session.mode === 'ACADEMY' && roomId === session.id && <DefenseRoom key={session.id} thesis={{ id: session.thesisId, title: session.title, abstract: '', defenseDate: session.scheduledAt, committee: JSON.stringify(session.members.map(m => m.nameSnapshot)) }} mode="committee" expectedSessionId={session.id} onFinished={() => { setRoomId(''); setReload(v => v + 1) }} />}
        {session.state !== 'COMPLETED' && selected === session.id && <CommitteeQuestions key={session.id} sessionId={session.id} onChanged={() => { setQueue(null); setSelected(''); setReload(v => v + 1) }} />}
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
      {data.session.canOperate && <DefenseSessionArchivePanel sessionId={data.session.id} onChanged={onChanged} />}
      {data.session.canOperate && <AttendanceEvidence key={'attendance:' + data.session.id + ':' + data.session.lifecycleRevision + ':' + data.session.committeeRevision} session={data.session} />}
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


const incidentLabels: Record<string, string> = {
  STUDENT_NOT_PRESENT: 'عدم حضور الطالب (ملاحظة بشرية)',
  NO_QUORUM: 'عدم تحقق نصاب اللجنة',
  TECHNICAL_INTERRUPTION: 'انقطاع أو عطل تقني',
}
const presenceLabels: Record<string, string> = { PRESENT: 'حاضر', NOT_PRESENT: 'غير حاضر حسب المشاهدة', UNKNOWN: 'لم أتحقق' }
const roleLabels: Record<string, string> = { STUDENT: 'طالب', COMMITTEE: 'عضو لجنة', AGENT: 'ضيف الوكيل', OBSERVER: 'مراقب إداري' }
const closeLabels: Record<string, string> = { LEFT: 'مغادرة', HEARTBEAT_GAP: 'فجوة اتصال', IDENTITY_REVISION: 'تغيّر التعيين', SESSION_COMPLETED: 'إتمام الجلسة', MEMBERSHIP_REVOKED: 'إلغاء العضوية', INVITE_REVOKED: 'إلغاء الدعوة' }
type EvidenceData = {
  spanCount: number; spanPage: number; incidentCount: number; incidentPage: number; pageSize: number
  spans: { id: string; nameSnapshot: string; role: string; joinedAt: string; lastSeenAt: string; endedAt: string | null; closeReason: string | null; recentHeartbeat: boolean }[]
  incidents: { id: string; kind: string; studentPresence: string; reason: string; recordedByName: string; createdAt: string; committeeRevision: number; lifecycleRevision: number; decision: { action: string; incidentDisposition: string | null } | null }[]
}
function AttendanceEvidence({ session, onChanged }: { session: Session; onChanged?: () => void }) {
  const [open, setOpen] = useState(false)
  const [data, setData] = useState<EvidenceData | null>(null)
  const [spanPage, setSpanPage] = useState(1)
  const [incidentPage, setIncidentPage] = useState(1)
  const [reload, setReload] = useState(0)
  const [kind, setKind] = useState('TECHNICAL_INTERRUPTION')
  const [presence, setPresence] = useState('UNKNOWN')
  const [members, setMembers] = useState<string[]>([])
  const [reason, setReason] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [requestId, setRequestId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (!open) return
    let cancelled = false
    api<EvidenceData>('/api/defense/attendance?' + new URLSearchParams({ sessionId: session.id, spanPage: String(spanPage), incidentPage: String(incidentPage) }))
      .then(value => { if (!cancelled) { setData(value); setError('') } })
      .catch(err => { if (!cancelled) { setData(null); setError(errorText(err)) } })
    return () => { cancelled = true }
  }, [session.id, open, spanPage, incidentPage, reload])
  function refresh() { setData(null); setReload(v => v + 1) }
  function edit() { setRequestId(''); setConfirmed(false); setNotice('') }
  async function save() {
    if (busy || !confirmed || reason.trim().length < 10) return
    setBusy(true); setError(''); setNotice('')
    const key = requestId || crypto.randomUUID()
    setRequestId(key)
    try {
      await api('/api/defense/attendance', { method: 'POST', body: JSON.stringify({ sessionId: session.id, requestId: key,
        kind, studentPresence: presence, memberIds: members, reason, confirmedObservation: confirmed,
        committeeRevision: session.committeeRevision, lifecycleRevision: session.lifecycleRevision }) })
      setReason(''); setConfirmed(false); setMembers([]); setPresence('UNKNOWN'); setRequestId('')
      setNotice('حُفظت الواقعة للمراجعة دون تغيير النتيجة أو فرض رسوم.')
      setIncidentPage(1); refresh()
    } catch (err) { setError(errorText(err)) } finally { setBusy(false) }
  }
  return <section className="space-y-2 rounded border p-2 text-xs" dir="rtl">
    <Button type="button" variant="outline" size="sm" aria-expanded={open} onClick={() => { setOpen(!open); setData(null); setError('') }}>سجل الاتصال والوقائع البشرية</Button>
    {open && <>
      <p>لا يثبت الاتصال وحده حضور المناقشة؛ لا يُحسب انقطاع الشبكة غياباً، ولا تُستنتج منه درجة أو رسوم أو عقوبة. في الجلسة الخارجية يعتمد التوثيق على المشاهدة البشرية.</p>
      <Button type="button" size="sm" variant="outline" onClick={refresh}>تحديث سجل الاتصال</Button>
      {!data && !error && <p>جارٍ التحميل...</p>}
      {data && <>
        <p className="font-bold">فترات الاتصال المرصودة: {data.spanCount}</p>
        {!data.spans.length && <p>لا توجد بيانات اتصال مرصودة؛ لا يعني ذلك عدم الحضور.</p>}
        {data.spans.map(span => <div key={span.id} className="rounded bg-slate-50 p-2">
          <p>{span.nameSnapshot} — {roleLabels[span.role] || span.role}</p>
          <p>أول رصد: {new Date(span.joinedAt).toLocaleString('ar-EG')} · آخر رصد: {new Date(span.lastSeenAt).toLocaleString('ar-EG')}</p>
          <p>{span.endedAt ? closeLabels[span.closeReason || ''] || 'انتهت الفترة' : span.recentHeartbeat ? 'نبض اتصال حديث' : 'لا يوجد نبض حديث'}</p>
        </div>)}
        {data.spanCount > data.pageSize && <div className="flex gap-2">
          <Button type="button" size="sm" disabled={data.spanPage <= 1} onClick={() => { setData(null); setSpanPage(data.spanPage - 1) }}>اتصالات سابقة</Button>
          <Button type="button" size="sm" disabled={data.spanPage * data.pageSize >= data.spanCount} onClick={() => { setData(null); setSpanPage(data.spanPage + 1) }}>اتصالات تالية</Button>
        </div>}
        <p className="font-bold">الوقائع الموثقة بشرياً: {data.incidentCount}</p>
        {data.incidents.map(item => <div key={item.id} className="rounded border p-2">
          <p>{incidentLabels[item.kind] || item.kind} — {presenceLabels[item.studentPresence] || item.studentPresence}</p>
          <p className="whitespace-pre-wrap">{item.reason}</p>
          <p>{item.recordedByName} · {new Date(item.createdAt).toLocaleString('ar-EG')}</p>
          {item.decision ? <p>القرار: {dispositionLabels[item.decision.incidentDisposition || ''] || item.decision.incidentDisposition} — {item.decision.action === 'POSTPONE' ? 'تأجيل' : 'إلغاء'}</p> : onChanged && session.canManageSchedule && session.canOperate && item.committeeRevision === session.committeeRevision && item.lifecycleRevision === session.lifecycleRevision && <IncidentDecision session={session} incident={item} onChanged={onChanged} />}
        </div>)}
        {data.incidentCount > data.pageSize && <div className="flex gap-2">
          <Button type="button" size="sm" disabled={data.incidentPage <= 1} onClick={() => { setData(null); setIncidentPage(data.incidentPage - 1) }}>وقائع سابقة</Button>
          <Button type="button" size="sm" disabled={data.incidentPage * data.pageSize >= data.incidentCount} onClick={() => { setData(null); setIncidentPage(data.incidentPage + 1) }}>وقائع تالية</Button>
        </div>}
      </>}
      {session.canOperate && <div className="space-y-2 rounded border p-2">
        <p className="font-bold">توثيق واقعة للمراجعة — ليس قراراً نهائياً</p>
        <select aria-label="نوع واقعة المناقشة" className="w-full rounded border p-2" value={kind} disabled={busy} onChange={e => { edit(); setKind(e.target.value); setPresence('UNKNOWN') }}>
          {Object.entries(incidentLabels).filter(([key]) => key !== 'STUDENT_NOT_PRESENT' || session.state === 'SCHEDULED').map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <select aria-label="مشاهدة حضور الطالب" className="w-full rounded border p-2" value={presence} disabled={busy} onChange={e => { edit(); setPresence(e.target.value) }}>
          {Object.entries(presenceLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <p>أعضاء اللجنة الذين تحققت من حضورهم:</p>
        {session.members.map(member => <label className="flex gap-2" key={member.userId}>
          <input type="checkbox" checked={members.includes(member.userId)} disabled={busy} onChange={e => { edit(); const checked = e.target.checked; setMembers(old => checked ? [...old, member.userId] : old.filter(id => id !== member.userId)) }} />
          {member.nameSnapshot}
        </label>)}
        <Textarea aria-label="وصف الواقعة المشاهدة" placeholder="الوقائع التي تحققت منها وسبب التوثيق" value={reason} maxLength={2000} disabled={busy} onChange={e => { edit(); setReason(e.target.value) }} />
        <label className="flex gap-2"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e => setConfirmed(e.target.checked)} />أؤكد أن هذا التوثيق ملاحظة بشرية وليس استنتاجاً آلياً من انقطاع الاتصال</label>
        <Button type="button" size="sm" disabled={busy || !confirmed || reason.trim().length < 10 || (kind === 'STUDENT_NOT_PRESENT' && presence !== 'NOT_PRESENT')} onClick={() => void save()}>حفظ الواقعة للمراجعة</Button>
      </div>}
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </>}
  </section>
}


const scheduleStateLabels: Record<string, string> = {
  SCHEDULED: 'مجدولة', IN_PROGRESS: 'جارية', COMPLETED: 'مكتملة',
  CANCELLED: 'ملغاة', POSTPONED: 'مؤجلة', RESCHEDULED: 'استبدلت بموعد جديد',
}
const scheduleModeLabels: Record<string, string> = { ACADEMY: 'قاعة الأكاديمية', ZOOM: 'Zoom', MEET: 'Google Meet', EXTERNAL: 'اجتماع خارجي', ONSITE: 'حضوري' }
function ScheduleControls({ session, refresh }: { session: Session; refresh: () => void }) {
  const terminal = ['CANCELLED','POSTPONED'].includes(session.state)
  const [action, setAction] = useState(terminal ? 'RESCHEDULE' : 'POSTPONE')
  const [date, setDate] = useState('')
  const [mode, setMode] = useState(session.mode || 'ACADEMY')
  const [url, setUrl] = useState('')
  const [zoomPasscode, setZoomPasscode] = useState('')
  const [location, setLocation] = useState('')
  const [reason, setReason] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [requestId, setRequestId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [history, setHistory] = useState<{ attempts: { id: string; attempt: number; state: string; scheduledAt: string; closedAt?: string | null; decisions: { id: string; action: string; reason: string; actorName: string; createdAt: string }[] }[]; total: number; page: number } | null>(null)
  const [historyPage, setHistoryPage] = useState(1)
  useEffect(() => {
    if (!historyOpen) return
    let cancelled = false
    api<NonNullable<typeof history>>('/api/defense/scheduling?' + new URLSearchParams({ thesisId: session.thesisId, page: String(historyPage) }))
      .then(value => { if (!cancelled) setHistory(value) })
      .catch(err => { if (!cancelled) setError(errorText(err)) })
    return () => { cancelled = true }
  }, [historyOpen, historyPage, session.id, session.thesisId, session.lifecycleRevision])
  function edit() { setConfirmed(false); setRequestId(''); setError('') }
  const external = ['ZOOM','MEET','EXTERNAL'].includes(mode)
  const ready = confirmed && reason.trim().length >= 10 && (action !== 'RESCHEDULE' ||
    (!!date && (!external || !!url.trim()) && (mode !== 'ONSITE' || !!location.trim())))
  async function save() {
    if (!ready || busy || !session.canManageSchedule) return
    setBusy(true); setError('')
    const key = requestId || crypto.randomUUID()
    setRequestId(key)
    try {
      await api('/api/defense/scheduling', { method: 'POST', body: JSON.stringify({
        sessionId: session.id, requestId: key, action, reason, confirmed,
        lifecycleRevision: session.lifecycleRevision, committeeRevision: session.committeeRevision,
        ...(action === 'RESCHEDULE' ? { scheduledAt: new Date(date).toISOString(), mode, meetingUrl: url.trim(), location: location.trim(), ...(mode === 'ZOOM' ? { zoomPasscode } : {}) } : {}),
      }) })
      refresh()
    } catch (err) { setError(errorText(err)) } finally { setBusy(false) }
  }
  return <section className="space-y-2 rounded border p-2" dir="rtl">
    <p className="font-bold">إدارة موعد المناقشة وسجل المحاولات</p>
    <Button type="button" size="sm" variant="outline" aria-expanded={historyOpen} onClick={() => { setHistoryOpen(!historyOpen); setHistory(null) }}>سجل المواعيد السابقة</Button>
    {historyOpen && (!history ? <p>جارٍ التحميل...</p> : <>
      {history.attempts.map(item => <div key={item.id} className="rounded bg-slate-50 p-2">
        <p>المحاولة {item.attempt} — {scheduleStateLabels[item.state] || item.state} — {new Date(item.scheduledAt).toLocaleString('ar-EG')}</p>
        {item.decisions.map(d => <div key={d.id} className="border-t pt-1"><p>{d.actorName} · {new Date(d.createdAt).toLocaleString('ar-EG')}</p><p className="whitespace-pre-wrap">{d.reason}</p></div>)}
        {item.id !== session.id && <><DefenseSessionArchivePanel sessionId={item.id} /><DefenseOutcomePanel sessionId={item.id} /></>}
      </div>)}
      <div className="flex gap-2">
        <Button type="button" size="sm" disabled={history.page <= 1} onClick={() => { setHistory(null); setHistoryPage(history.page - 1) }}>السابق</Button>
        <Button type="button" size="sm" disabled={history.page * 10 >= history.total} onClick={() => { setHistory(null); setHistoryPage(history.page + 1) }}>التالي</Button>
      </div>
    </>)}
    {session.canManageSchedule && <>
      <p>يبقى سجل المحاولة السابقة والمستحق المالي كما هو. الموعد الجديد يحتاج اعتماد اللجنة ودعوات جديدة. لا رسوم جديدة ولا استرداد تلقائي، ولا قرار رسوب بسبب التأجيل أو الإلغاء.</p>
      <select aria-label="قرار موعد المناقشة" value={action} className="w-full rounded border p-2" disabled={busy} onChange={e => { edit(); setAction(e.target.value) }}>
        {!terminal && <><option value="POSTPONE">تأجيل دون تحديد موعد</option><option value="CANCEL">إلغاء الموعد</option></>}
        {session.state !== 'IN_PROGRESS' && <option value="RESCHEDULE">إعادة الجدولة</option>}
      </select>
      {action === 'RESCHEDULE' && <>
        <label className="block">الموعد الجديد حسب توقيت جهازك<Input aria-label="موعد المناقشة الجديد" type="datetime-local" value={date} disabled={busy} onChange={e => { edit(); setDate(e.target.value) }} /></label>
        <select aria-label="طريقة المناقشة الجديدة" value={mode} className="w-full rounded border p-2" disabled={busy} onChange={e => { edit(); setMode(e.target.value); setUrl(''); setZoomPasscode(''); setLocation('') }}>
          {Object.entries(scheduleModeLabels).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        {mode !== 'ONSITE' && <Input aria-label="رابط الاجتماع الجديد" placeholder={external ? 'رابط HTTPS مطلوب' : 'رابط احتياطي اختياري'} value={url} disabled={busy} onChange={e => { edit(); setUrl(e.target.value) }} />}
        {mode === 'ZOOM' && <Input aria-label="رمز مرور Zoom الجديد (اختياري)" type="password" autoComplete="off" maxLength={64} value={zoomPasscode} disabled={busy} onChange={e => { edit(); setZoomPasscode(e.target.value) }} />}
        {mode === 'ONSITE' && <Input aria-label="مكان المناقشة الجديد" value={location} maxLength={500} disabled={busy} onChange={e => { edit(); setLocation(e.target.value) }} />}
      </>}
      <Textarea aria-label="سبب قرار موعد المناقشة" placeholder="سبب إداري سري (10 أحرف على الأقل)" maxLength={2000} value={reason} disabled={busy} onChange={e => { edit(); setReason(e.target.value) }} />
      <label className="flex gap-2"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e => setConfirmed(e.target.checked)} />أؤكد القرار وإغلاق الدعوات السابقة دون تغيير الدرجة أو المستحق المالي</label>
      <Button type="button" size="sm" disabled={!ready || busy} onClick={() => void save()}>حفظ قرار الموعد</Button>
    </>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
  </section>
}


const dispositionLabels: Record<string,string> = {
  EXCUSED_ABSENCE: 'غياب بعذر مقبول', UNEXCUSED_ABSENCE: 'غياب دون عذر مقبول',
  NO_QUORUM: 'عدم تحقق النصاب', TECHNICAL_INTERRUPTION: 'عطل تقني (ليس غياباً)',
}
function IncidentDecision({ session, incident, onChanged }: { session: Session; incident: EvidenceData['incidents'][number]; onChanged: () => void }) {
  const choices = incidentDispositions[incident.kind] || []
  const [disposition, setDisposition] = useState(choices[0] || '')
  const [action, setAction] = useState('POSTPONE')
  const [reason, setReason] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [requestId, setRequestId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  function edit() { setRequestId(''); setConfirmed(false); setError('') }
  async function save() {
    if (busy || !confirmed || !choices.includes(disposition) || reason.trim().length < 10) return
    const key = requestId || crypto.randomUUID()
    setRequestId(key); setBusy(true); setError('')
    try {
      await api('/api/defense/scheduling', { method: 'POST', body: JSON.stringify({
        sessionId: session.id, requestId: key, action, reason, confirmed, incidentId: incident.id, incidentDisposition: disposition,
        committeeRevision: session.committeeRevision, lifecycleRevision: session.lifecycleRevision,
      }) })
      onChanged()
    } catch (err) { setError(errorText(err)) } finally { setBusy(false) }
  }
  if (!choices.length || (incident.kind === 'STUDENT_NOT_PRESENT' && session.state !== 'SCHEDULED')) return null
  return <details className="space-y-2 border-t pt-2">
    <summary className="font-bold">البت الإداري في هذه الواقعة</summary>
    <p>هذا القرار لا يفرض عقوبة أو رسوماً ولا يغير درجة الطالب. يمكن تحديد موعد جديد بعد التأجيل أو الإلغاء.</p>
    <select aria-label="تصنيف الواقعة المعتمد" value={disposition} disabled={busy} className="w-full rounded border p-2" onChange={e => { edit(); setDisposition(e.target.value) }}>
      {choices.map(value => <option key={value} value={value}>{dispositionLabels[value]}</option>)}
    </select>
    <select aria-label="إجراء الموعد بعد الواقعة" value={action} disabled={busy} className="w-full rounded border p-2" onChange={e => { edit(); setAction(e.target.value) }}>
      <option value="POSTPONE">تأجيل المناقشة</option><option value="CANCEL">إلغاء الموعد</option>
    </select>
    <Textarea aria-label="مبررات البت في الواقعة" value={reason} disabled={busy} maxLength={2000} onChange={e => { edit(); setReason(e.target.value) }} />
    <label className="flex gap-2"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e => setConfirmed(e.target.checked)} />راجعت الواقعة وأؤكد التصنيف والقرار</label>
    <Button type="button" size="sm" disabled={busy || !confirmed || reason.trim().length < 10} onClick={() => void save()}>اعتماد القرار وحفظ السجل</Button>
    {error && <p role="alert">{error}</p>}
  </details>
}

'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import type { Card, Snapshot, Mode } from '../../lib/campus-office'
import {
  places,
  modes,
  deliverOfficeSignal,
  TemporaryOfficeFailure,
  consentMatches,
  bookingLabel,
} from '../../lib/campus-office'
import type { Social } from '../../lib/campus-layout'
const DirectVoice = dynamic(() => import('./CampusPeers').then((m) => m.DirectVoice), { ssr: false })
const VoiceNote = dynamic(() => import('./CampusPeers').then((m) => m.VoiceNote), { ssr: false })
const button = 'rounded-xl bg-teal-800 px-3 py-2 text-sm font-bold text-white disabled:opacity-50'
const field = 'w-full rounded-xl border border-slate-300 bg-white p-2 text-slate-900'
const path = '/api/campus/office'
type Params = Record<string, string>
type Action = (action: string, params?: Params, signal?: AbortSignal) => Promise<boolean | string>
type Detail = NonNullable<Snapshot['detail']>
const time = (iso: string) => new Date(iso).toLocaleString('ar', { dateStyle: 'short', timeStyle: 'short' })
function VoiceSession({
  token,
  act,
  incoming,
  detail,
}: {
  token: string
  act: Action
  incoming: boolean
  detail: Detail
}) {
  const [social, share] = useState<Social | undefined>(() => ({
    key: token,
    exchange: { id: token, lines: [], voice: token },
  }))
  const signalled = useRef(false)
  const [failed, fail] = useState(false)
  const description = social?.exchange?.channel === token ? social.exchange.description : undefined
  useEffect(() => {
    if (!description || signalled.current) return
    const controller = new AbortController()
    const signal = controller.signal
    void deliverOfficeSignal(
      async (request) => (await act('signal', { token, sdp: description.sdp }, request)) === true,
      signal,
    ).then((ok) => {
      if (signal.aborted) return
      if (ok) signalled.current = true
      else fail(true)
    })
    return () => controller.abort()
  }, [description, token, act])
  if (failed)
    return (
      <p role="alert">تعذّر إنشاء الاتصال. أوقفنا الميكروفون. أنهِ الصوت واطلب الاتصال مجددًا أو تابع بالكتابة.</p>
    )
  return (
    <DirectVoice
      channel={token}
      initiator={!incoming}
      description={detail.description}
      ice={detail.ice}
      share={share}
    />
  )
}

function Conversation({ card, detail, act, own }: { card: Card; detail: Detail; act: Action; own: Mode }) {
  const [text, write] = useState('')
  const [date, choose] = useState('')
  const [grant, consent] = useState<string | null>(null)
  const [recorder, reset] = useState(0)
  const [sending, send] = useState(false)
  const [deliveryNotice, setDeliveryNotice] = useState('')
  const sendingRef = useRef(false)
  const pendingVerify = useRef<{ content: string; beforeIds: Set<string>; startedAt: number } | null>(null)
  const { state, incoming, mode } = card
  function decideAppointment(action: 'approve' | 'cancelBooking') {
    const start = card.appointment
    if (!start) return
    if (card.scope === 'advisor') {
      const verb = action === 'approve' ? 'تأكيد موعد الإشراف' : 'إلغاء موعد الإشراف'
      if (!window.confirm(verb + ' مع ' + card.name + ' · ' + card.title + ' يوم ' + time(start) + ' بتوقيت جهازك؟')) return
    }
    void act(action, { time: start })
  }
  const inside = ['inside', 'call'].includes(state)
  const token = detail.token
  const voice = consentMatches(grant, token)
  useEffect(() => {
    const pending = pendingVerify.current
    if (!pending) return
    const saved = detail.posts.find(
      (p) =>
        p.mine &&
        p.content === pending.content &&
        (!pending.beforeIds.has(p.id) || Date.parse(p.time) >= pending.startedAt - 5000),
    )
    if (saved) {
      pendingVerify.current = null
      write('')
      setDeliveryNotice('وصلت رسالتك وحُفظت في السجل الرسمي بعد التحقق؛ لم يُكرَّر الإرسال.')
    }
  }, [detail.posts])
  async function message(clip = '') {
    if (sending || sendingRef.current) return
    const trimmed = clip ? '' : text.trim()
    if (!trimmed && !clip) return
    const beforeIds = new Set(detail.posts.map((p) => p.id))
    const startedAt = Date.now()
    sendingRef.current = true
    send(true)
    setDeliveryNotice('')
    try {
      if (await act('message', { text: trimmed, clip })) {
        pendingVerify.current = null
        if (!clip) write('')
        else reset((n) => n + 1)
      } else if (!clip) {
        pendingVerify.current = { content: trimmed, beforeIds, startedAt }
      }
    } finally {
      sendingRef.current = false
      send(false)
    }
  }
  return (
    <div className="space-y-3">
      <h3 className="font-black text-lg">
        {card.name} · {card.title}
      </h3>
      {!incoming && (
        <p>
          {modes[mode]}{' '}
          {['offline', 'quiet'].includes(mode) &&
            '· اترك رسالة أو اطلب موعدًا. يمكنك العودة للدليل الذكي دون إرسال محادثتك إليه.'}
        </p>
      )}
      {card.scope === 'admin' && <small>رسائل الطالب للإدارة مشتركة مع فريق الإدارة.</small>}
      {card.scope === 'lecturer' && <small>التواصل متاح خلال نافذة المحاضرة الحالية.</small>}
      <div className="flex flex-wrap items-center gap-2">
        {!incoming && state === 'idle' && !['quiet', 'offline'].includes(mode) && (
          <button className={button} onClick={() => act('knock')}>
            طرق الباب · طلب الدخول
          </button>
        )}
        {state === 'waiting' && (
          <>
            <b>الدور {card.position}</b>
            {incoming && (
              <button
                disabled={card.position !== 1 || own !== 'available' || mode !== 'available'}
                className={button}
                onClick={() => act('admit')}
              >
                السماح بالدخول
              </button>
            )}
          </>
        )}
        {inside && <b className="text-teal-800">جلسة خاصة مع {card.name}</b>}
        {state !== 'idle' && (
          <button className="rounded-xl bg-rose-800 p-2 text-white" onClick={() => act('end')}>
            {inside ? 'إنهاء اللقاء' : incoming ? 'رفض الطلب' : 'مغادرة الدور'}
          </button>
        )}
      </div>
      {inside && (
        <div className="space-y-2 rounded-xl bg-slate-100 p-3">
          <p className="text-xs">
            الصوت بإذن الطرفين. قد يظهر عنوان الشبكة للطرف الآخر. أوقف ميكروفون المحاضرة أولًا.
          </p>
          {!token && !incoming && (
            <button
              className={button}
              onClick={async () => {
                const issued = await act('call')
                if (typeof issued === 'string') consent(issued)
              }}
            >
              طلب اتصال صوتي
            </button>
          )}
          {token && (
            <div className="flex flex-wrap gap-2">
              {state === 'inside' &&
                (incoming ? (
                  <button
                    className={button}
                    onClick={async () => {
                      if (await act('answer', { token })) consent(token)
                    }}
                  >
                    قبول المكالمة
                  </button>
                ) : (
                  <span>بانتظار الرد…</span>
                ))}
              {state === 'call' && !voice && (
                <button className={button} onClick={() => consent(token)}>
                  تشغيل الميكروفون
                </button>
              )}
              <button
                className="text-rose-800 font-bold"
                onClick={() => {
                  consent(null)
                  void act('hang', { token })
                }}
              >
                إنهاء الصوت
              </button>
            </div>
          )}
          {state === 'call' && voice && token && (
            <VoiceSession key={token} token={token} act={act} incoming={incoming} detail={detail} />
          )}
        </div>
      )}
      <div className="max-h-52 space-y-2 overflow-y-auto" aria-live="polite">
        {[...detail.posts].reverse().map((p) => (
          <div key={p.id} className={'rounded-xl p-2 break-words ' + (p.mine ? 'bg-teal-50' : 'bg-amber-50')}>
            <small>
              {p.mine ? 'أنت' : card.scope === 'admin' && !incoming ? 'الإدارة' : card.name} · {time(p.time)}
            </small>
            <p>{p.content}</p>
            {p.clip && <audio preload="none" controls className="max-w-full" src={p.clip} />}
          </div>
        ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void message()
        }}
        className="flex gap-2"
      >
        <input
          aria-label="رسالة بشرية"
          className={field}
          maxLength={1000}
          value={text}
          onChange={(e) => write(e.target.value)}
          placeholder="اكتب رسالة…"
        />
        <button className={button} disabled={sending || !text.trim()}>
          إرسال
        </button>
      </form>
      {deliveryNotice && <p role="status" className="text-xs font-bold text-teal-800">{deliveryNotice}</p>}
      {!token && <VoiceNote persistent key={recorder} send={(clip) => void message(clip)} />}
      {card.scope !== 'lecturer' && (
        <div className="space-y-2 rounded-xl border p-3">
          {card.appointment && (
            <>
              <p>
                {bookingLabel(card.booking)} · {time(card.appointment)} · ١٥ دقيقة بتوقيت جهازك
              </p>
              {incoming && card.booking === 'requested' && (
                <button className={button} onClick={() => decideAppointment('approve')}>
                  تأكيد الموعد
                </button>
              )}
              {!incoming && (card.booking === 'confirmed' || card.booking === 'current') && (
                <p>
                  اطرق الباب خلال موعدك لأولوية الدور. تبدأ الجلسة بعد انتهاء اللقاء الجاري وموافقة صاحب المكتب.
                </p>
              )}
              {card.booking !== 'expired' && (
                <button className="mx-2 underline" onClick={() => decideAppointment('cancelBooking')}>
                  إلغاء الموعد
                </button>
              )}
            </>
          )}
          {!incoming && (!card.appointment || card.booking === 'expired') && (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault()
                const start=new Date(date)
                if(Number.isFinite(+start) && window.confirm('طلب موعد مع '+card.name+' · '+card.title+' يوم '+time(start.toISOString())+' بتوقيت جهازك؟'))
                  void act('book', { time: start.toISOString() })
              }}
            >
              <label>
                موعد خاص · ١٥ دقيقة بتوقيت جهازك
                <input
                  className={field}
                  type="datetime-local"
                  value={date}
                  required
                  onChange={(e) => choose(e.target.value)}
                />
              </label>
              <button className={button}>طلب موعد</button>
            </form>
          )}
        </div>
      )}
    </div>
  )
}
export function LiveCounts({ counts }: { counts: Snapshot['counts'] }) {
  return (
    <div className="my-2 flex flex-wrap gap-2 text-xs" aria-label="الحضور المباشر">
      {Object.entries(counts).map(([p, n]) => (
        <span key={p} className="rounded-full bg-teal-800 px-3 py-1 text-white">
          {places[p as keyof typeof places]} · {n}
        </span>
      ))}
    </div>
  )
}

export default function Office({
  view,
  desk,
  program,
  map = false,
  campus = false,
  hide = false,
  onSnapshot,
}: {
  view: string
  desk?: string
  program?: string
  map?: boolean
  campus?: boolean
  hide?: boolean
  onSnapshot?: (s?: Snapshot) => void
}) {
  const [open, show] = useState(false)
  const [id, select] = useState('')
  const [data, set] = useState<Snapshot>()
  const [error, warn] = useState('')
  const [pending, badge] = useState(0)
  const [version, refresh] = useState(0)
  const dialog = useRef<HTMLDialogElement>(null)
  const tab = useRef('')
  const me = useRef('')
  const busy = useRef(false)
  const focused = useRef('')
  const target = useRef('')
  useEffect(() => {
    target.current = id
  }, [id])
  const full = open || campus
  const send = useCallback(
    async (action: string, params: Params = {}, signal?: AbortSignal) => {
      const response = await fetch(path, {
        method: 'POST',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...params,
          action,
          me: me.current,
          id: target.current,
          tab: tab.current,
          view,
          map,
        }),
        signal,
      })
      if (response.status >= 500 || response.status === 408 || response.status === 429)
        throw new TemporaryOfficeFailure('انقطع الاتصال بالمكتب.')
      const value = await response.json()
      if (!response.ok) throw new Error(value.error || 'انقطع الاتصال بالمكتب.')
      return value
    },
    [view, map],
  )
  const act = useCallback<Action>(
    async (action, params = {}, signal) => {
      if (action === 'signal') return (await send(action, params, signal)).ok === true
      if (busy.current && action !== 'hang') return false
      busy.current = true
      try {
        const result = await send(action, params)
        warn('')
        return action === 'call' ? result.token : result.ok === true
      } catch (e) {
        warn((e as Error).message)
        return false
      } finally {
        busy.current = false
        refresh((v) => v + 1)
      }
    },
    [send],
  )
  useEffect(() => {
    tab.current = crypto.randomUUID()
    const launch = (event:Event) => {
      const line=event instanceof CustomEvent ? event.detail?.line : undefined
      if(line && !campus)return
      select(typeof line==='string' && /^[a-f0-9]{64}$/.test(line) ? line : focused.current)
      show(true)
      warn('')
    }
    const leave = () => {
      void fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        keepalive: true,
        body: JSON.stringify({ action: 'leave', tab: tab.current, me: me.current }),
      }).catch(() => {})
    }
    window.addEventListener('campus-office', launch)
    window.addEventListener('pagehide', leave)
    return () => {
      leave()
      window.removeEventListener('campus-office', launch)
      window.removeEventListener('pagehide', leave)
    }
  }, [campus])
  useEffect(() => {
    let timer = 0,
      serial = 0
    const controller = new AbortController()
    async function poll() {
      const current = ++serial
      clearTimeout(timer)
      if (document.hidden) {
        set(undefined)
        onSnapshot?.()
        return
      }
      try {
        const value = await send(full ? 'poll' : 'badge', {}, controller.signal)
        if (controller.signal.aborted || serial !== current) return
        me.current = value.me
        if (full) {
          set(value)
          onSnapshot?.({ ...value, detail: undefined })
          badge(
            value.cards.filter(
              (c: Card) => (c.incoming && c.state === 'waiting') || (!c.incoming && c.state === 'inside'),
            ).length,
          )
        } else badge(value.pending)
      } catch (e) {
        if (controller.signal.aborted || serial !== current) return
        set(undefined)
        onSnapshot?.()
        warn((e as Error).message)
        select('')
      }
      if (!controller.signal.aborted && current === serial)
        timer = window.setTimeout(poll, open ? 3000 : campus ? 12000 : 15000)
    }
    void poll()
    document.addEventListener('visibilitychange', poll)
    return () => {
      controller.abort()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', poll)
    }
  }, [send, id, version, open, full, campus, onSnapshot])
  useEffect(() => {
    if (open) dialog.current?.showModal()
    else dialog.current?.close()
  }, [open])
  const card = data?.cards.find((c) => c.id === id)
  const scope = desk === 'administration' ? 'admin' : desk === 'lecturer' ? 'lecturer' : 'advisor'
  useEffect(() => {
    const contacts =
      data?.cards.filter(
        (c) => !c.incoming && c.scope === scope && (!program || !c.program || program === c.program),
      ) || []
    focused.current = desk
      ? (contacts.find((c) => c.mode === 'available') || contacts.find((c) => c.mode !== 'offline') || contacts[0])
          ?.id || ''
      : ''
  }, [data, scope, desk, program])
  function launch() {
    select(focused.current)
    show(true)
    warn('')
  }
  function close() {
    if (data?.detail?.token) void act('hang', { token: data.detail.token })
    show(false)
    select('')
    set(undefined)
    warn('')
  }
  return (
    <>
      {!hide && (
        <button
          type="button"
          onClick={launch}
          className={
            campus
              ? 'rounded-full bg-teal-800 px-3 py-2 font-bold text-white'
              : 'fixed bottom-3 left-3 z-40 rounded-full bg-teal-900 px-3 py-2 text-xs font-bold text-white shadow-lg'
          }
        >
          المكتب المباشر {pending > 0 ? ' · ' + pending : ''}
        </button>
      )}
      <dialog
        ref={dialog}
        onCancel={(e) => {
          e.preventDefault()
          close()
        }}
        dir="rtl"
        aria-label="المكتب المباشر"
        className="m-auto max-h-[88dvh] w-[min(95vw,490px)] overflow-y-auto rounded-3xl bg-white p-4 text-right text-sm text-slate-900 shadow-xl backdrop:bg-slate-950/65"
      >
        {open && (
          <>
            <header className="sticky top-0 z-10 mb-3 flex justify-between bg-white py-2 font-black">
              {id ? (
                <button
                  onClick={() => {
                    if (data?.detail?.token) void act('hang', { token: data.detail.token })
                    select('')
                    warn('')
                  }}
                >
                  كل المكاتب
                </button>
              ) : (
                <b>المكتب المباشر · تواصل بشري</b>
              )}
              <button onClick={close}>إغلاق ×</button>
            </header>
            {error && (
              <p role="alert" className="rounded-xl bg-rose-50 p-2">
                {error}
              </p>
            )}
            {!data && !error && <p>جارٍ الاتصال…</p>}
            {data && !id && (
              <>
                {data.staff && (
                  <label>
                    حالتي
                    <select
                      value={data.mode}
                      className={field}
                      onChange={(e) => act('mode', { mode: e.target.value })}
                    >
                      {(['available', 'busy', 'teaching', 'grading', 'quiet', 'hidden'] as const).map((m) => (
                        <option key={m} value={m}>
                          {modes[m]}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <p className="my-3 text-xs">
                  الحضور تقريبي. المحادثات هنا مع أشخاص، والدليل الذكي منفصل عنها. حدّث الصفحة إذا غيّرت حسابك.
                </p>
                {!data.cards.length && <p>لا توجد طلبات أو مكاتب متاحة حاليًا.</p>}
                {[...data.cards]
                  .sort(
                    (a, b) =>
                      (a.position || 999) - (b.position || 999) ||
                      (b.changed || '').localeCompare(a.changed || ''),
                  )
                  .map((c) => (
                    <button
                      key={c.id}
                      className="my-1 block w-full rounded-xl border p-3 text-right hover:bg-teal-50"
                      onClick={() => {
                        select(c.id)
                        warn('')
                      }}
                    >
                      <b>
                        {c.name} · {c.title}
                      </b>
                      <p>
                        {c.incoming ? 'وارد' : modes[c.mode]} {c.position ? ' · الدور ' + c.position : ''}{' '}
                        {['inside', 'call'].includes(c.state) ? ' · ادخل اللقاء' : ''}
                      </p>
                      {c.appointment && (
                        <small>
                          {bookingLabel(c.booking)} · {time(c.appointment)}
                        </small>
                      )}
                    </button>
                  ))}
              </>
            )}
            {id && card && data?.detail?.id === id && (
              <Conversation key={id} card={card} detail={data.detail} act={act} own={data.mode} />
            )}
          </>
        )}
      </dialog>
    </>
  )
}

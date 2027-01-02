'use client'

import { forNotificationViewer, notificationRequest, notificationRefresh, notificationReset } from '@/lib/notification-client'
import { useAppStore, api, clearToken } from '@/lib/store'
import { cleanAssistantReplyText } from '@/lib/utils'
import {
  resolveAdminSectionForNotification,
  resolveAdminTabForNotification,
  resolveDashboardTabForNotification,
  resolveSupervisorSectionForNotification,
} from '@/lib/notification-routing'
import { UrgentMessageAlert } from '@/components/aact/UrgentMessageAlert'
import AccountEmailDialog from '@/components/aact/AccountEmailDialog'
import { useEffect, useRef, useState } from 'react'
import { Bell, Bot, ChevronDown, ChevronUp, ShieldCheck, Users2, Send, Loader2, X, ExternalLink, MessageCircle, UserRound, Mail, Globe2 } from 'lucide-react'

type ShellOfficialContact = {
  legalEntity: string
  registrationNumber: string
  address: string
  email: string
  phones: string[]
  whatsapps: string[]
  responsiblePerson: string
}

const EMPTY_OFFICIAL_CONTACT: ShellOfficialContact = {
  legalEntity: '',
  registrationNumber: '',
  address: '',
  email: '',
  phones: [],
  whatsapps: [],
  responsiblePerson: '',
}

function contactList(primary?: unknown, list?: unknown): string[] {
  const values = [primary, ...(Array.isArray(list) ? list : [])]
    .map((value) => String(value || '').trim())
    .filter(Boolean)
  return Array.from(new Set(values))
}

function parseOfficialContact(raw?: string): ShellOfficialContact {
  try {
    const parsed = JSON.parse(raw || '{}')
    const phones = contactList(parsed.phone, parsed.phones)
    const whatsapps = contactList(parsed.whatsapp, parsed.whatsapps)
    return {
      legalEntity: String(parsed.legalEntity || ''),
      registrationNumber: String(parsed.registrationNumber || ''),
      address: String(parsed.address || ''),
      email: String(parsed.email || ''),
      phones,
      whatsapps,
      responsiblePerson: String(parsed.responsiblePerson || ''),
    }
  } catch {
    return EMPTY_OFFICIAL_CONTACT
  }
}

// أزرار عائمة: واتساب ذكي + العودة للأعلى — تختفي عند الطباعة
export function FloatingActions() {
  const { view, navigate } = useAppStore()
  const [showTop, setShowTop] = useState(false)
  const [open, setOpen] = useState(false)
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [officialContact, setOfficialContact] = useState<ShellOfficialContact>(EMPTY_OFFICIAL_CONTACT)
  const [floatPos, setFloatPos] = useState<{ left: number; top: number } | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const messagesEndRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef({ dragging: false, moved: false, suppressClick: false, startX: 0, startY: 0, startLeft: 0, startTop: 0, width: 56, height: 56 })
  const [messages, setMessages] = useState<{ role: 'assistant' | 'user'; content: string }[]>([
    {
      role: 'assistant',
      content: 'أهلاً بك في وكيل واتساب الذكي للأكاديمية. اسألني عن البرامج، الرسوم، شروط القبول، الشهادات، الاعتمادات، أو طريقة التسجيل. أرقام التواصل الرسمية تُقرأ من إعدادات الأكاديمية.',
    },
  ])
  // Operational workspaces must never have controls covered by floating support.
  const docked = ['admin', 'supervisor', 'dashboard', 'unit', 'exam', 'agent', 'student-preview', 'agent-preview', 'auth', 'apply', 'chat', 'visitor'].includes(view)
  const [compact, setCompact] = useState(false)
  useEffect(() => {
    const media = window.matchMedia('(max-width: 767px)')
    const update = () => setCompact(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  const dockControls = docked || compact
  const primaryWhatsapp = officialContact.whatsapps[0] || ''
  const directContactText = primaryWhatsapp || officialContact.phones[0] || 'صفحة التواصل الرسمية'
  const officialContactText = [
    officialContact.whatsapps.length ? `واتساب: ${officialContact.whatsapps.join(' / ')}` : '',
    officialContact.phones.length ? `هاتف: ${officialContact.phones.join(' / ')}` : '',
  ].filter(Boolean).join(' — ') || 'لم تُضبط أرقام التواصل الرسمية بعد، ويمكنك استخدام صفحة التواصل الرسمية.'
  const whatsappUrl = primaryWhatsapp
    ? `https://wa.me/${primaryWhatsapp.replace(/\D/g, '')}?text=${encodeURIComponent('السلام عليكم، أريد التحدث مع الوكيل الذكي الرسمي للأكاديمية والاستفسار عن البرامج والرسوم والتسجيل.')}`
    : '#'

  useEffect(() => {
    api<{ values?: Record<string, string> }>('/api/settings')
      .then((data) => setOfficialContact(parseOfficialContact(data.values?.OFFICIAL_CONTACT)))
      .catch(() => setOfficialContact(EMPTY_OFFICIAL_CONTACT))
  }, [])

  useEffect(() => {
    setMessages((prev) => {
      if (prev.length !== 1 || prev[0]?.role !== 'assistant') return prev
      return [{
        role: 'assistant',
        content: `أهلاً بك في وكيل واتساب الذكي للأكاديمية. اسألني عن البرامج، الرسوم، شروط القبول، الشهادات، الاعتمادات، أو طريقة التسجيل. أرقام التواصل الرسمية: ${officialContactText}`,
      }]
    })
  }, [officialContactText])

  useEffect(() => {
    const onScroll = () => setShowTop(window.scrollY > 420)
    window.addEventListener('scroll', onScroll, { passive: true })
    onScroll()
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  const beginDrag = (e: any) => {
    if (dockControls) return
    const rect = containerRef.current?.getBoundingClientRect()
    dragRef.current = {
      dragging: true,
      moved: false,
      suppressClick: false,
      startX: e.clientX,
      startY: e.clientY,
      startLeft: rect?.left ?? 12,
      startTop: rect?.top ?? Math.max(80, window.innerHeight - 120),
      width: rect?.width ?? 56,
      height: rect?.height ?? 56,
    }
    e.currentTarget?.setPointerCapture?.(e.pointerId)
  }

  const moveDrag = (e: any) => {
    const drag = dragRef.current
    if (!drag.dragging) return
    const dx = e.clientX - drag.startX
    const dy = e.clientY - drag.startY
    if (Math.abs(dx) + Math.abs(dy) > 6) drag.moved = true
    const maxLeft = Math.max(8, window.innerWidth - drag.width - 8)
    const maxTop = Math.max(72, window.innerHeight - drag.height - 8)
    setFloatPos({
      left: Math.min(Math.max(8, drag.startLeft + dx), maxLeft),
      top: Math.min(Math.max(72, drag.startTop + dy), maxTop),
    })
  }

  const endDrag = (e: any) => {
    const moved = dragRef.current.moved
    dragRef.current.dragging = false
    dragRef.current.suppressClick = moved
    e.currentTarget?.releasePointerCapture?.(e.pointerId)
    if (moved) window.setTimeout(() => { dragRef.current.suppressClick = false }, 160)
  }

  useEffect(() => {
    if (!open) return
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages, loading, error, open])

  const visitorId = () => {
    try {
      const key = 'aact_public_whatsapp_visitor'
      const existing = localStorage.getItem(key)
      if (existing) return existing
      const id = `visitor-${Date.now()}-${Math.random().toString(36).slice(2)}`
      localStorage.setItem(key, id)
      return id
    } catch {
      return 'visitor'
    }
  }

  const cleanFloatingAssistantReply = cleanAssistantReplyText

  const typeFloatingAssistantReply = async (reply: string) => {
    const clean = cleanFloatingAssistantReply(reply) || 'أهلاً بك، كيف أساعدك؟'
    const assistantIndex = messages.length + 1
    let visible = ''
    setMessages((prev) => [...prev, { role: 'assistant', content: '' }])
    const pieces = clean.match(/\s+|[^\s]+\s*/g) || [clean]
    for (const piece of pieces) {
      visible += piece
      setMessages((prev) => prev.map((m, idx) => idx === assistantIndex ? { ...m, content: visible } : m))
      await new Promise((resolve) => setTimeout(resolve, piece.trim().length > 12 ? 44 : 26))
    }
  }

  const send = async () => {
    const text = input.trim()
    if (!text || loading) return
    setInput('')
    setError('')
    const nextMessages = [...messages, { role: 'user' as const, content: text }]
    setMessages(nextMessages)
    setLoading(true)
    try {
      const res = await fetch('/api/public/whatsapp-assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, history: messages.slice(-8), visitorId: visitorId() }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || 'تعذر الرد الآن')
      setLoading(false)
      await typeFloatingAssistantReply(data.reply || 'أهلاً بك، كيف أساعدك؟')
    } catch (e: any) {
      setError(String(e?.message || 'تعذر تشغيل وكيل واتساب الذكي مؤقتاً'))
      setLoading(false)
      await typeFloatingAssistantReply(`تعذر الرد الآلي مؤقتاً. يمكنك استخدام ${directContactText} وسيتم تحويل استفسارك للإدارة.`)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div
      ref={containerRef}
      style={!dockControls && floatPos ? { left: floatPos.left, top: floatPos.top } : undefined}
      className={`aact-no-print flex flex-col items-center gap-2.5 ${dockControls ? 'relative w-full border-t border-slate-200 bg-white px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]' : `fixed z-40 transition-all duration-300 ${floatPos ? '' : 'left-3 sm:left-4 bottom-[calc(1rem+env(safe-area-inset-bottom))]'}`}`}
    >
      {open && (
        <div className="mb-1 w-[min(94vw,370px)] max-h-[82dvh] overflow-hidden rounded-3xl border border-[#25d366]/30 bg-white shadow-2xl sm:max-h-[620px]" dir="rtl">
          <div className="flex items-center justify-between gap-2 bg-gradient-to-l from-[#25d366] to-[#128c7e] px-4 py-3 text-white">
            <div className="flex items-center gap-2">
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-white/18"><MessageCircle className="h-5 w-5" /></span>
              <div>
                <p className="text-sm font-black">وكيل واتساب الذكي</p>
                <p className="text-[10px] font-semibold text-white/85">يرد آلياً على استفسارات المنصة والبرامج</p>
              </div>
            </div>
            <button onClick={() => setOpen(false)} className="rounded-full p-1.5 hover:bg-white/15" aria-label="إغلاق وكيل واتساب الذكي">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="max-h-[52dvh] space-y-2 overflow-y-auto bg-[#f6fbf8] px-3 py-3 sm:max-h-96">
            {messages.map((m, i) => (
              <div key={i} className={`flex ${m.role === 'user' ? 'justify-start' : 'justify-end'}`}>
                <div className={`max-w-[88%] whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-[13px] leading-7 shadow-sm ${m.role === 'user' ? 'bg-[#dcf8c6] text-slate-800' : 'bg-white text-[#0f2b46]'}`}>
                  {m.content || (m.role === 'assistant' ? '…' : '')}
                </div>
              </div>
            ))}
            {loading && (
              <div className="flex justify-end">
                <div className="flex items-center gap-2 rounded-2xl bg-white px-3 py-2 text-xs font-bold text-slate-500 shadow-sm">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> يكتب الرد...
                </div>
              </div>
            )}
            {error && <p className="text-center text-[10px] font-bold text-red-500">{error}</p>}
            <div ref={messagesEndRef} />
          </div>
          <div className="border-t border-[#25d366]/10 bg-white p-3">
            <div className="flex gap-2">
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') send() }}
                placeholder="اكتب سؤالك عن البرامج أو التسجيل..."
                className="min-w-0 flex-1 rounded-2xl border border-slate-200 px-3 py-2 text-xs outline-none focus:border-[#25d366]"
                disabled={loading}
              />
              <button onClick={send} disabled={loading || !input.trim()} className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[#25d366] text-white disabled:opacity-50" aria-label="إرسال">
                {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              </button>
            </div>
            <a
              href={whatsappUrl}
              target={primaryWhatsapp ? '_blank' : undefined}
              rel={primaryWhatsapp ? 'noreferrer' : undefined}
              onClick={(e) => { if (!primaryWhatsapp) { e.preventDefault(); navigate('contact') } }}
              className="mt-2 flex items-center justify-center gap-1 rounded-2xl border border-[#25d366]/30 px-3 py-2 text-[11px] font-black text-[#128c7e] hover:bg-[#dcf8c6]/40"
            >
              {primaryWhatsapp ? 'فتح المحادثة على واتساب الرسمي' : 'فتح صفحة التواصل الرسمية'} <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>
      )}

      {/* العودة للأعلى — يظهر بعد التمرير */}
      <button
        onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
        aria-label="العودة للأعلى"
        className={`flex h-10 w-10 items-center justify-center rounded-full border border-[#c9a227]/50 bg-[#0f2b46] text-[#e0b83a] shadow-lg transition-all duration-300 hover:bg-[#12365c] sm:h-11 sm:w-11 ${
          showTop ? 'translate-y-0 opacity-100' : dockControls ? 'hidden' : 'pointer-events-none translate-y-3 opacity-0'
        }`}
      >
        <ChevronUp className="h-5 w-5" />
      </button>
      <button
        type="button"
        onPointerDown={beginDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onClick={() => {
          if (!dockControls && dragRef.current.suppressClick) return
          setOpen((v) => !v)
        }}
        aria-label="افتح وكيل واتساب الذكي للأكاديمية"
        title={dockControls ? "افتح وكيل واتساب الذكي" : "اسحب زر واتساب لأي مكان أو اضغط لفتح وكيل واتساب الذكي"}
        className="group relative flex h-12 w-12 touch-none select-none items-center justify-center rounded-full bg-[#25d366] text-white shadow-xl transition-transform duration-300 hover:scale-110 sm:h-14 sm:w-14"
      >
        <span className="pointer-events-none absolute inset-0 overflow-hidden rounded-full" aria-hidden="true">
          <span className="absolute inset-2 animate-ping rounded-full bg-[#25d366]/40" />
        </span>
        <svg viewBox="0 0 24 24" className="relative h-7 w-7 fill-current" aria-hidden="true">
          <path d="M12.04 2c-5.46 0-9.91 4.45-9.91 9.91 0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91S17.5 2 12.04 2zm0 18.03c-1.48 0-2.93-.4-4.2-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.26 8.26 0 0 1-1.26-4.38c0-4.54 3.7-8.24 8.25-8.24 4.54 0 8.24 3.7 8.24 8.24s-3.7 8.24-8.24 8.24zm4.52-6.16c-.25-.12-1.47-.72-1.69-.81-.23-.08-.39-.12-.56.13-.17.25-.64.81-.78.97-.15.17-.29.19-.54.06-.25-.12-1.05-.39-1.99-1.23-.74-.66-1.23-1.47-1.38-1.72-.14-.25-.02-.38.11-.51.11-.11.25-.29.37-.43.12-.14.17-.25.25-.41.08-.17.04-.31-.02-.43-.06-.12-.56-1.34-.76-1.84-.2-.48-.41-.42-.56-.43h-.48c-.17 0-.43.06-.66.31-.22.25-.86.85-.86 2.07 0 1.22.89 2.4 1.01 2.56.12.17 1.75 2.67 4.23 3.74.59.26 1.05.41 1.41.52.59.19 1.13.16 1.56.1.48-.07 1.47-.6 1.67-1.18.21-.58.21-1.07.14-1.18-.06-.11-.22-.17-.47-.29z" />
        </svg>
        <span className="pointer-events-none absolute right-full ml-2 hidden whitespace-nowrap rounded-lg bg-[#0f2b46] px-3 py-1.5 text-[11px] font-bold text-white shadow-lg group-hover:block">
          وكيل واتساب الذكي
        </span>
      </button>
    </div>
  )
}

// الشعار الرسمي للأكاديمية (الختم الدائري المعتمد) — صورة واحدة في كل الموقع
export function AcademyLogo({
  size = 44,
  light = false,
  className = '',
}: {
  size?: number
  light?: boolean
  className?: string
}) {
  // شعار الأكاديمية المرفوع في public.
  const sources = ['/aact-logo.png', '/icon-512.png?v=seal-circle-1', '/icon-192.png', '/apple-touch-icon.png']
  const [srcIndex, setSrcIndex] = useState(0)
  const [failed, setFailed] = useState(false)
  const ring = light ? 'ring-2 ring-[#b08a38]/70 ring-offset-2 ring-offset-[#1d2947]' : ''

  if (failed) {
    return (
      <span
        aria-label="شعار الأكاديمية الأمريكية للاستشارات والتدريب — AACT"
        className={`flex shrink-0 select-none items-center justify-center rounded-full border-2 border-[#b08a38] bg-[#1d2947] text-center font-black leading-none text-[#d2ad5a] ${ring} ${className}`}
        style={{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.28)) }}
      >
        AACT
      </span>
    )
  }

  return (
    <img
      key={sources[srcIndex]}
      src={sources[srcIndex]}
      alt="شعار الأكاديمية الأمريكية للاستشارات والتدريب — AACT"
      width={size}
      height={size}
      className={`shrink-0 select-none object-contain ${ring} ${className}`}
      style={{ width: size, height: size }}
      draggable={false}
      onError={() => {
        if (srcIndex < sources.length - 1) setSrcIndex((i) => i + 1)
        else setFailed(true)
      }}
    />
  )
}

interface Notif {
  id: string
  type: string
  title: string
  body: string
  read: boolean
  createdAt: string
  link?: string
}

function NotificationBell({ mobile = false }: { mobile?: boolean } = {}) {
  const { user, navigate, setMobileMenuOpen } = useAppStore()
  const [open, setOpen] = useState(false)
  const bellRef = useRef<HTMLDivElement>(null)
  const bellTriggerRef = useRef<HTMLButtonElement>(null)
  const [items, setItems] = useState<Notif[]>([])
  const [notificationDetail, setNotificationDetail] = useState<Notif | null>(null)
  const [unread, setUnread] = useState(0)
  const unreadRef = useRef(0)
  const loadedOnceRef = useRef(false)
  const itemsRef = useRef<Notif[]>([])
  const markTimerRef = useRef<number | null>(null)

  const playNotificationSound = () => {
    try {
      const AudioCtx = (window as any).AudioContext || (window as any).webkitAudioContext
      if (!AudioCtx) return
      const ctx = new AudioCtx()
      const oscillator = ctx.createOscillator()
      const gain = ctx.createGain()
      oscillator.type = 'sine'
      oscillator.frequency.value = 880
      gain.gain.value = 0.05
      oscillator.connect(gain)
      gain.connect(ctx.destination)
      oscillator.start()
      oscillator.stop(ctx.currentTime + 0.18)
      window.setTimeout(() => ctx.close().catch((error: unknown) => { console.warn('Failed to close notification audio context.', error) }), 300)
    } catch (error) {
      console.warn('Failed to play notification sound.', error)
    }
  }

  const revision = useRef(0)
  const saving = useRef(false)
  const load = async () => {
    if (!user) return
    const request = ++revision.current
    try {
      const d = await notificationRequest<{ notifications: Notif[]; unread: number }>(user, '/api/notifications')
      if (revision.current !== request) return
      if (loadedOnceRef.current && d.unread > unreadRef.current) playNotificationSound()
      loadedOnceRef.current = true
      unreadRef.current = d.unread
      itemsRef.current = d.notifications
      setItems(d.notifications)
      setUnread(d.unread)
    } catch {
      if (revision.current === request) setNotificationDetail(null)
    }
  }

  useEffect(() => {
    const invalidate = () => { revision.current++ }
    const clear = () => {
      invalidate()
      if (markTimerRef.current) window.clearTimeout(markTimerRef.current)
      loadedOnceRef.current = false
      unreadRef.current = 0
      itemsRef.current = []
      setUnread(0)
      setItems([])
      setNotificationDetail(null)
      setOpen(false)
    }
    const refresh = () => { void load() }
    const visible = () => { if (!document.hidden) refresh() }
    clear()
    refresh()
    const t = setInterval(refresh, 30000)
    window.addEventListener(notificationReset, clear)
    window.addEventListener(notificationRefresh, refresh)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', visible)
    return () => {
      invalidate()
      clearInterval(t)
      if (markTimerRef.current) window.clearTimeout(markTimerRef.current)
      window.removeEventListener(notificationReset, clear)
      window.removeEventListener(notificationRefresh, refresh)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [user?.id, user?.role])

  // Outside dismissal must not depend on an overlay trapped in the header's stacking context.
  useEffect(() => {
    if (!open) return
    const dismiss = (restoreFocus = false) => {
      if (markTimerRef.current) window.clearTimeout(markTimerRef.current)
      markTimerRef.current = null
      setOpen(false)
      setNotificationDetail(null)
      if (restoreFocus) bellTriggerRef.current?.focus()
    }
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !bellRef.current?.contains(event.target)) dismiss()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); dismiss(true) }
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape)
      if (markTimerRef.current) window.clearTimeout(markTimerRef.current)
      markTimerRef.current = null
    }
  }, [open])

  if (!user) return null

  const mark = async (body: string) => {
    if (saving.current) return false
    if (markTimerRef.current) window.clearTimeout(markTimerRef.current)
    saving.current = true
    try {
      await forNotificationViewer(user, headers => api('/api/notifications', { method: 'PATCH', headers, body, retry: false, clearUserOnUnauthorized: false }))
      return true
    } catch {
      return false
    } finally {
      saving.current = false
      // A lost response may follow a commit. Re-read without repeating the write.
      window.dispatchEvent(new Event(notificationRefresh))
    }
  }
  const markAll = () => mark('{}')

  const closeBell = () => {
    if (markTimerRef.current) window.clearTimeout(markTimerRef.current)
    markTimerRef.current = null
    setOpen(false)
    setNotificationDetail(null)
  }

  // «لما يشوفها تتعلم مقروءه» (إصلاح 2026-10-30): فتح القائمة يعلّم المعروض
  // مقروءاً بعد مهلة قصيرة — حتى يلحق المستخدم رؤية العلامة، وإغلاقها قبل
  // المهلة يلغي التعليم لأنه لم يقرأ فعلاً.
  const scheduleMarkSeen = () => {
    if (markTimerRef.current) window.clearTimeout(markTimerRef.current)
    markTimerRef.current = window.setTimeout(() => {
      const ids = itemsRef.current.filter((n) => !n.read).map((n) => n.id)
      if (!ids.length) return
      void mark(JSON.stringify({ ids }))
    }, 1200)
  }

  const adminTabForNotification = (n: Notif, params?: URLSearchParams) => resolveAdminTabForNotification(n, params)

  const dispatchAdminTab = (tab: string | null, detail: Record<string, any> = {}) => {
    if (!tab) return
    // The URL now selects the tab. Retry only the auxiliary target payload,
    // and never pull an administrator back after they navigate elsewhere.
    if (!Object.keys(detail).some(key => key !== 'tab' && key !== 'view')) return
    const targetHref = window.location.href
    ;[80, 250, 600, 1100].forEach((delay) => {
      window.setTimeout(() => {
        if (window.location.href !== targetHref || useAppStore.getState().view !== 'admin') return
        window.dispatchEvent(new CustomEvent('aact-admin-tab', { detail: { ...detail, tab } }))
      }, delay)
    })
  }

  // Same staggered re-dispatch for the student dashboard (its tab listener
  // may mount after navigation), mirroring the urgent-message alert.
  const dispatchDashboardTab = (tab: string, admissionId?: string | null) => {
    ;[80, 300, 700, 1200].forEach((delay) => {
      window.setTimeout(() => window.dispatchEvent(new CustomEvent('aact:dashboard-tab', { detail: { tab, admissionId: admissionId || null } })), delay)
    })
  }

  const dispatchSupervisorSection = (section: string) => {
    // In-app navigation can keep SupervisorView mounted, so URL parsing
    // on mount alone would not open the newly requested section.
    ;[80, 250, 600].forEach((delay) => window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent('aact-supervisor-section', { detail: { section } }))
    }, delay))
  }

  const routeNotificationLink = (n: Notif) => {
    const rawLink = String(n.link || '').trim()
    if (rawLink === "campus-office") { window.dispatchEvent(new Event("campus-office")); return true }
    if (user.role === 'ADMIN' && /^\/campus\/director\/recommendations\/[a-zA-Z0-9_-]{1,128}$/.test(rawLink)) {
      const recordId=rawLink.split('/').at(-1)!
      navigate('admin', {tab:'director-recommendations', recommendation:recordId})
      return true
    }
    if (/^\/campus\/graduation\/[a-zA-Z0-9_-]{1,128}$/.test(rawLink)) {
      window.location.assign(rawLink)
      return true
    }
    const viewLinks = new Set(['home', 'programs', 'apply', 'auth', 'dashboard', 'chat', 'agent', 'admin', 'supervisor', 'verify', 'directory', 'about', 'contact'])

    if (rawLink) {
      // Historical admin chat links use a colon separator, not an HTTP URL.
      // URL() treats "admin-messages:..." as a custom scheme and sends the
      // browser nowhere; route it internally to its actual thread instead.
      const message = rawLink.match(/^\/?admin-messages:([a-z0-9_-]{3,128})$/i)
      if (message && user?.role === 'ADMIN') {
        navigate('admin' as any, { tab: 'admin-messages' })
        dispatchAdminTab('admin-messages', { admissionId: message[1] })
        return true
      }
      if (message && user?.role === 'STUDENT') {
        // The same stored link in the student's own bell must open HIS
        // admin-messages conversation (dashboard messages tab), not just
        // the read-only alert detail.
        navigate('dashboard' as any)
        dispatchDashboardTab('messages', message[1])
        return true
      }
      const url = new URL(rawLink, window.location.origin)
      // Links stored in notifications are data, never executable protocols.
      if (!['http:', 'https:'].includes(url.protocol)) return false
      if (url.origin !== window.location.origin) {
        window.location.assign(url.href)
        return true
      }
      const params = url.searchParams
      const parts = url.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p))
      const legacyView = params.get('view') || ''
      const first = parts[0] || ''
      const second = parts[1] || ''
      const third = parts[2] || ''
      const routeParams = Object.fromEntries(params.entries())

      if (first === 'admin' && second === 'students' && third) {
        navigate('student-preview' as any, { studentId: third })
        return true
      }
      if (first === 'admin' && second === 'agents' && third) {
        navigate('agent-preview' as any, { agentId: third })
        return true
      }
      if (first === 'dashboard' && second === 'program' && third) {
        const dashTab = resolveDashboardTabForNotification(n, params)
        if (!/^[a-zA-Z0-9_-]{1,128}$/.test(third) || parts.length !== 3) return false
        // Remount the dashboard with the exact enrollment, even from another open program.
        if (dashTab) params.set('tab', dashTab)
        params.set('campusProgramScope', '1')
        window.location.assign(new URL('/dashboard/program/' + third + '?' + params.toString(), window.location.origin).href)
        return true
      }
      if (first === 'programs' && second) {
        navigate('program-detail' as any, { program: second })
        return true
      }

      const view = viewLinks.has(legacyView) ? legacyView : viewLinks.has(first) ? first : rawLink.replace(/^\?view=/, '').replace(/^\//, '').split(/[?#&]/)[0]
      if (viewLinks.has(view)) {
        if (view === 'admin' && user?.role === 'SUPERVISOR') {
          const supSection = resolveSupervisorSectionForNotification(n, params)
          navigate('supervisor' as any, supSection ? { section: supSection } : {})
          if (supSection) dispatchSupervisorSection(supSection)
          return true
        }
        const adminTab = view === 'admin' ? adminTabForNotification(n, params) : null
        const adminSection = view === 'admin' ? resolveAdminSectionForNotification(n, params) : null
        if (view === 'admin' && user?.role === 'ADMIN' && !adminTab) return false
        navigate(view as any, adminTab ? { ...routeParams, tab: adminTab } : routeParams)
        if (adminTab) {
          dispatchAdminTab(adminTab, adminSection ? { ...routeParams, section: adminSection } : routeParams)
        }
        if (view === 'dashboard') {
          const dashTab = resolveDashboardTabForNotification(n, params)
          if (dashTab) dispatchDashboardTab(dashTab, routeParams.admissionId || null)
        }
        if (view === 'supervisor') {
          const supSection = resolveSupervisorSectionForNotification(n, params)
          if (supSection) dispatchSupervisorSection(supSection)
        }
        return true
      }

      if (rawLink.startsWith('/') || rawLink.startsWith('?')) {
        window.location.assign(rawLink)
        return true
      }
    }

    const adminTab = user?.role === 'ADMIN' ? adminTabForNotification(n) : null
    if (adminTab) {
      const adminSection = resolveAdminSectionForNotification(n)
      navigate('admin' as any, { tab: adminTab })
      dispatchAdminTab(adminTab, adminSection ? { section: adminSection } : {})
      return true
    }
    if (user?.role === 'SUPERVISOR') {
      const supSection = resolveSupervisorSectionForNotification(n)
      navigate('supervisor' as any, supSection ? { section: supSection } : {})
      if (supSection) dispatchSupervisorSection(supSection)
      return true
    }
    if (user?.role === 'STUDENT') {
      const dashTab = resolveDashboardTabForNotification(n)
      navigate('dashboard' as any, dashTab ? { tab: dashTab } : {})
      if (dashTab) dispatchDashboardTab(dashTab)
      return true
    }
    if (user?.role === 'AGENT') {
      navigate('agent' as any)
      return true
    }
    return false
  }

  const openNotification = async (n: Notif) => {
    if (n.read) {
      try { await notificationRequest(user, '/api/notifications?take=1') } catch { return }
    } else if (!await mark(JSON.stringify({ id: n.id }))) return
    let routed = false
    try { routed = routeNotificationLink(n) } catch (error) {
      console.warn('Failed to route notification link.', error)
    }
    if (routed) {
      setNotificationDetail(null)
      closeBell()
      if (mobile) setMobileMenuOpen(false)
    } else {
      // Preserve access to the complete alert when it has no actionable URL.
      setNotificationDetail(n)
      setOpen(true)
    }
  }

  return (
    <div ref={bellRef} className={mobile ? 'w-full' : 'relative'}>
      <button
        ref={bellTriggerRef}
        type="button"
        onClick={() => {
          if (open) { closeBell(); return }
          setOpen(true)
          load()
          scheduleMarkSeen()
        }}
        className={mobile ? 'mt-2 flex w-full items-center justify-between rounded-lg bg-white/5 px-4 py-2.5 text-right text-sm font-bold text-white hover:bg-white/10' : 'relative rounded-lg p-2 text-[#f5f0e1] hover:bg-white/10'}
        aria-label="الإشعارات"
        aria-expanded={open}
      >
        {mobile ? <span className="flex items-center gap-2"><Bell className="h-4 w-4 text-[#d2ad5a]" /> الإشعارات</span> : (
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M13.73 21a2 2 0 0 1-3.46 0" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
        {unread > 0 && (
          <span className={mobile ? 'flex h-5 min-w-5 items-center justify-center rounded-full bg-[#b22234] px-1 text-[10px] font-black text-white' : 'absolute -left-0.5 -top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-[#b22234] px-1 text-[10px] font-black text-white'}>
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>
      {open && (
        <>
          <div className={mobile ? 'relative z-50 mt-2 w-full overflow-hidden rounded-2xl border border-[#c9a227]/30 bg-white shadow-2xl' : 'absolute left-0 z-50 mt-2 w-80 max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl border border-[#c9a227]/30 bg-white shadow-2xl'}>
            <div className="flex items-center justify-between border-b border-slate-100 bg-[#f7edd0]/60 px-4 py-3">
              <span className="text-sm font-black text-[#0f2b46]">الإشعارات</span>
              <div className="flex flex-wrap items-center justify-end gap-2">
                {unread > 0 && (
                  <button type="button" onClick={markAll} className="text-[11px] font-bold text-[#a8841a] hover:underline">
                    تحديد الكل كمقروء
                  </button>
                )}
                <button type="button" onClick={() => { closeBell(); bellTriggerRef.current?.focus() }} className="shrink-0 rounded-lg p-2 text-slate-600 hover:bg-white" aria-label="إغلاق الإشعارات"><X className="h-4 w-4" /></button>
              </div>
            </div>
            <div className="aact-scroll max-h-[min(20rem,50dvh)] overflow-y-auto overscroll-contain">
              {notificationDetail ? (
                <div className="space-y-3 p-4 text-right" dir="rtl">
                  <button type="button" onClick={() => setNotificationDetail(null)} className="text-xs font-bold text-[#a8841a] hover:underline">العودة إلى الإشعارات</button>
                  <p className="text-sm font-black text-[#0f2b46]">{notificationDetail.title}</p>
                  <p className="whitespace-pre-wrap break-words text-xs leading-6 text-slate-700">{notificationDetail.body}</p>
                  <p className="text-[10px] text-slate-400">{new Date(notificationDetail.createdAt).toLocaleString('ar-EG')}</p>
                  <p className="text-[10px] text-slate-500">هذا الإشعار لا يحتوي رابطًا مباشرًا صالحًا؛ تفاصيله معروضة هنا بدل توجيهك لصفحة خاطئة.</p>
                </div>
              ) : items.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-400">لا توجد إشعارات بعد</div>
              ) : (
                items.map((n) => (
                  <button
                    key={n.id}
                    onClick={() => openNotification(n)}
                    className={`block w-full border-b border-slate-50 px-4 py-3 text-right transition-colors hover:bg-[#f7edd0]/40 ${
                      n.read ? '' : 'bg-[#c9a227]/5'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="min-w-0 break-words [overflow-wrap:anywhere] text-xs font-black text-[#0f2b46]">{n.title}</span>
                      {!n.read && <span className="h-2 w-2 shrink-0 rounded-full bg-[#b22234]" />}
                    </div>
                    <p className="mt-1 whitespace-pre-line break-words [overflow-wrap:anywhere] text-[11px] leading-relaxed text-slate-600">{n.body}</p>
                    <span className="mt-1 block text-[10px] text-slate-300">
                      {new Date(n.createdAt).toLocaleDateString('ar-EG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

export function Header() {
  const { user, setUser, navigate, view, mobileMenuOpen, setMobileMenuOpen } = useAppStore()
  const [profileOpen, setProfileOpen] = useState(false)
  const profileRef = useRef<HTMLDivElement>(null)
  const profileTriggerRef = useRef<HTMLButtonElement>(null)
  const [emailDialogOpen, setEmailDialogOpen] = useState(false)
  const canUseStudentPortal = user?.role === 'STUDENT'

  // ===== التنقل العلمي: العناصر مجمعة في مجموعات وظيفية واضحة =====
  type NavItem = { label: string; target: any; desc: string; path?: string }
  const studentItems: NavItem[] = [
    { label: 'بوابة الطالب', target: 'dashboard', desc: 'برامجك، دفعاتك، بحثك، شهاداتك' },
    { label: 'الوكيل/المشرف الذكي', target: 'chat', desc: 'محادثة نصية وصوتية حية' },
  ]
  const academyItems: NavItem[] = [
    { label: 'البحوث الأكاديمية', target: 'research', path: '/research', desc: 'البحوث المحكّمة وزوايا الباحثين المعتمدين' },
    { label: 'التراخيص والوثائق الرسمية', target: 'accreditation', path: '/accreditation', desc: 'وثائق الترخيص والشراكات وروابط التحقق الرسمية' },
    { label: 'الوكالة والاعتماد', target: 'agent', path: '/agent', desc: 'تمثيل دولي واعتماد مؤسسات' },
    { label: 'دليل المعتمدين', target: 'directory', desc: 'وكلاء ومستشارون معتمدون' },
    { label: 'تواصل معنا', target: 'contact', desc: 'استفسارات ودعم' },
  ]

  useEffect(() => {
    setProfileOpen(false)
  }, [view])

  useEffect(() => {
    if (!profileOpen) return
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !profileRef.current?.contains(event.target)) setProfileOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setProfileOpen(false)
        profileTriggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape)
    }
  }, [profileOpen])

  const isActiveGroup = (targets: any[]) => targets.includes(view)
  const goMobile = (target: any) => {
    setMobileMenuOpen(false)
    setProfileOpen(false)
    navigate(target)
  }

  // علامة الإشعارات على الموبايل (إصلاح 2026-10-30): عدّاد خفيف لقائمة الهاتف
  // حتى يرى المستخدم غير المقروء قبل فتح أي شيء — الجرس وحده لم يكن يصله هناك.
  const mobileViewerKey = user ? JSON.stringify([user.id, user.role]) : null
  const [mobileNoticeCount, setMobileNoticeCount] = useState<{ viewer: string | null; unread: number }>({ viewer: null, unread: 0 })
  const mobileUnread = mobileNoticeCount.viewer === mobileViewerKey ? mobileNoticeCount.unread : 0
  useEffect(() => {
    if (!user) return
    let cancelled = false
    let revision = 0
    const reset = () => { revision++; setMobileNoticeCount({ viewer: mobileViewerKey, unread: 0 }) }
    const tick = () => {
      const request = ++revision
      notificationRequest<{ unread: number }>(user, '/api/notifications').then((d) => {
        if (!cancelled && revision === request) setMobileNoticeCount({ viewer: mobileViewerKey, unread: d.unread || 0 })
      }).catch(() => {})
    }
    reset()
    tick()
    const t = setInterval(tick, 30000)
    window.addEventListener(notificationReset, reset)
    window.addEventListener(notificationRefresh, tick)
    return () => {
      cancelled = true
      clearInterval(t)
      window.removeEventListener(notificationReset, reset)
      window.removeEventListener(notificationRefresh, tick)
    }
  }, [user, mobileViewerKey])

  const openMobileNotifications = () => {
    setMobileMenuOpen(false)
    setProfileOpen(false)
    if (user?.role === 'STUDENT') {
      navigate('dashboard' as any)
      ;[80, 250, 600, 1100].forEach((delay) => {
        window.setTimeout(() => window.dispatchEvent(new CustomEvent('aact:dashboard-tab', { detail: { tab: 'notifications' } })), delay)
      })
    } else if (user?.role === 'ADMIN') {
      navigate('admin' as any)
    } else if (user?.role === 'SUPERVISOR') {
      navigate('supervisor' as any)
    }
  }

  const GroupMenu = ({ label, items, groupTargets, gold }: { label: string; items: NavItem[]; groupTargets: any[]; gold?: boolean }) => {
    const [open, setOpen] = useState(false)
    const active = isActiveGroup(groupTargets)
    return (
      <div className="relative" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
        <button
          onClick={() => setOpen(true)}
          className={`flex items-center gap-1 rounded-lg px-3 py-2 text-sm font-bold transition-colors ${
            active ? 'text-[#e0b83a]' : 'text-[#f5f0e1]/85 hover:bg-white/10 hover:text-[#f5f0e1]'
          }`}
        >
          {label}
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
        {open && (
          <div className="absolute right-0 top-full z-50 w-72 pt-1">
            <div className="overflow-hidden rounded-xl border border-[#c9a227]/25 bg-white shadow-2xl">
              {items.map((it) => (
                <button
                  key={it.target}
                  onClick={() => {
                    setOpen(false)
                    if (it.path) window.location.assign(it.path)
                    else navigate(it.target)
                  }}
                  className={`block w-full border-b border-slate-100 px-4 py-3 text-right transition-colors last:border-0 hover:bg-[#f7edd0]/60 ${view === it.target ? 'bg-[#f7edd0]' : ''}`}
                >
                  <span className={`block text-sm font-black ${view === it.target || gold ? 'text-[#a8841a]' : 'text-[#0f2b46]'}`}>{it.label}</span>
                  <span className="block text-[10px] leading-relaxed text-slate-400">{it.desc}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    )
  }

  return (
    <header className="sticky top-0 z-50 border-b-4 border-[#bf1646] bg-[#1d2947]/97 shadow-[0_10px_35px_-25px_rgba(0,0,0,0.55)] backdrop-blur supports-[backdrop-filter]:bg-[#1d2947]/92">
      <div className="mx-auto flex h-16 max-w-[1800px] min-w-0 items-center justify-between gap-2 px-3 sm:h-20 sm:gap-3 sm:px-4">
        <button
          onClick={() => navigate('home')}
          className="flex min-w-0 items-center gap-2.5 text-right"
          aria-label="الصفحة الرئيسية"
        >
          <AcademyLogo size={36} />
          <div className="min-w-0 leading-tight">
            <div className="max-w-[190px] truncate text-[12px] font-extrabold text-[#f5f0e1] sm:max-w-none sm:text-sm">
              الأكاديمية الأمريكية
            </div>
            <div className="text-[10px] font-semibold tracking-[0.08em] text-[#d2ad5a] sm:text-[11px]">
              للاستشارات والتدريب — EST. 2016
            </div>
          </div>
        </button>

        {/* Desktop nav — تنظيم علمي: مسار عام ← مسار الطالب ← مسار الأكاديمية */}
        <nav className="hidden shrink-0 items-center gap-0.5 min-[1536px]:flex" aria-label="التنقل الرئيسي">
          <button
            onClick={() => navigate('home')}
            className={`rounded-full px-1.5 min-[1720px]:px-3.5 py-2 text-sm font-black transition-colors ${
              view === 'home' ? 'bg-[#bf1646] text-white shadow-lg shadow-[#bf1646]/20' : 'text-white/86 hover:bg-white/10 hover:text-white'
            }`}
          >
            الرئيسية
          </button>
          <button
            onClick={() => navigate('programs')}
            className={`rounded-full px-1.5 min-[1720px]:px-3.5 py-2 text-sm font-black transition-colors ${
              (view === 'programs' || view === 'program-detail') ? 'bg-[#bf1646] text-white shadow-lg shadow-[#bf1646]/20' : 'text-white/86 hover:bg-white/10 hover:text-white'
            }`}
          >
            البرامج والخدمات
          </button>
          <button
            onClick={() => navigate('verify')}
            className={`rounded-full px-1.5 min-[1720px]:px-3.5 py-2 text-sm font-black transition-colors ${
              view === 'verify' ? 'bg-[#bf1646] text-white shadow-lg shadow-[#bf1646]/20' : 'text-white/86 hover:bg-white/10 hover:text-white'
            }`}
          >
            الشهادات
          </button>
          <button
            onClick={() => window.location.assign('/representatives')}
            className="rounded-full px-1.5 min-[1720px]:px-3.5 py-2 text-sm font-black text-white/86 transition-colors hover:bg-white/10 hover:text-white"
          >
            ممثلو الدول
          </button>
          <button
            onClick={() => navigate('about')}
            className={`rounded-full px-1.5 min-[1720px]:px-3.5 py-2 text-sm font-black transition-colors ${
              view === 'about' ? 'bg-[#bf1646] text-white shadow-lg shadow-[#bf1646]/20' : 'text-white/86 hover:bg-white/10 hover:text-white'
            }`}
          >
            من نحن
          </button>
          <button
            onClick={() => navigate('apply')}
            className={`rounded-full px-1.5 min-[1720px]:px-3.5 py-2 text-sm font-black transition-colors ${
              view === 'apply' ? 'bg-[#bf1646] text-white shadow-lg shadow-[#bf1646]/20' : 'text-white/86 hover:bg-white/10 hover:text-white'
            }`}
          >
            طلب الالتحاق
          </button>
          <a href="/campus" className="rounded-full bg-[#e0b83a] px-3 py-2 text-xs font-black text-[#10233f] hover:bg-[#f5d878]">
            مقر الأكاديمية الافتراضي
          </a>
          {canUseStudentPortal && <GroupMenu label="بوابة الدراسة" items={studentItems} groupTargets={['dashboard', 'chat', 'unit', 'exam']} />}
          {user?.role === 'SUPERVISOR' && (
            <button
              onClick={() => navigate('supervisor')}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-bold transition-colors ${
                view === 'supervisor' ? 'bg-[#c9a227] text-[#0f2b46]' : 'text-[#f5f0e1]/85 hover:bg-white/10 hover:text-[#f5f0e1]'
              }`}
              title="الطلاب والأبحاث المعيّنة لك كمشرف بشري"
            >
              <Users2 className="h-4 w-4" />
              طلابي تحت الإشراف
            </button>
          )}
          {user && !canUseStudentPortal && (
            <button
              onClick={() => navigate('chat')}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-bold transition-colors ${
                view === 'chat' ? 'bg-[#c9a227] text-[#0f2b46]' : 'text-[#f5f0e1]/85 hover:bg-white/10 hover:text-[#f5f0e1]'
              }`}
              title="الوكيل الذكي المتكامل للمنصة"
            >
              <Bot className="h-4 w-4" />
              الوكيل الذكي
            </button>
          )}
          <GroupMenu label="الاعتمادات والعضويات" items={academyItems} groupTargets={['agent', 'directory', 'contact']} />
          {user?.role === 'ADMIN' && (
            <button
              onClick={() => navigate('admin')}
              className={`flex items-center gap-1.5 rounded-lg border-2 border-[#c9a227] px-3 py-1.5 text-sm font-black shadow transition-colors ${
                view === 'admin' ? 'bg-[#f5f0e1] text-[#0f2b46]' : 'bg-[#c9a227] text-[#0f2b46] hover:bg-[#e0b83a]'
              }`}
              title="إدارة طلبات الالتحاق والطلاب والمالية والامتحانات"
            >
              <ShieldCheck className="h-4 w-4" />
              لوحة الإدارة
            </button>
          )}
          {user ? (
            <div className="mr-2 flex items-center gap-2 border-r border-white/15 pr-3">
              <NotificationBell key={JSON.stringify([user.id, user.role])} />
              <UrgentMessageAlert />
              <div ref={profileRef} className="relative">
                <button
                  ref={profileTriggerRef}
                  type="button"
                  onClick={() => setProfileOpen((v) => !v)}
                  className="flex items-center gap-2 rounded-xl px-2 py-1.5 text-left leading-tight transition-colors hover:bg-white/10"
                  aria-label="فتح الملف الشخصي المختصر"
                  aria-expanded={profileOpen}
                >
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#c9a227]/18 text-[#e0b83a]"><UserRound className="h-4 w-4" /></span>
                  <span className="hidden min-[1720px]:block">
                    <span className="block max-w-[120px] truncate text-xs font-bold text-[#f5f0e1]">{user.name}</span>
                    <span className="block text-[10px] text-[#c9a227]">مرحباً بك مجدداً</span>
                  </span>
                </button>
                {profileOpen && (
                  <div className="absolute left-0 top-full z-50 mt-2 max-h-[min(26rem,65dvh)] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain rounded-2xl border border-[#c9a227]/25 bg-white text-right shadow-2xl" dir="rtl">
                    <div className="bg-gradient-to-l from-[#0f2b46] to-[#1d2947] px-4 py-3 text-white">
                      <div className="flex items-center gap-2">
                        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[#c9a227]/20 text-[#e0b83a]"><UserRound className="h-5 w-5" /></span>
                        <div className="min-w-0">
                          <p className="break-words text-sm font-black">{user.name}</p>
                          <p className="text-[10px] font-bold text-[#d2ad5a]">{user.role === 'ADMIN' ? 'مدير نظام' : user.role === 'SUPERVISOR' ? 'مشرف أكاديمي' : 'طالب / عميل'}</p>
                        </div>
                        <button type="button" onClick={() => { setProfileOpen(false); profileTriggerRef.current?.focus() }} className="mr-auto shrink-0 rounded-lg p-2 hover:bg-white/10" aria-label="إغلاق الملف الشخصي"><X className="h-4 w-4" /></button>
                      </div>
                    </div>
                    <div className="space-y-2 p-3 text-xs font-bold text-slate-600">
                      <p className="flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2" dir="ltr"><Mail className="h-3.5 w-3.5 text-[#a8841a]" /> <span className="truncate">{user.email}</span></p>
                      <button onClick={() => { setProfileOpen(false); setEmailDialogOpen(true) }} className="w-full rounded-xl border border-[#c9a227]/30 px-3 py-2 text-[11px] font-black text-[#a8841a] hover:bg-[#f7edd0]/45">إعدادات البريد الإلكتروني</button>
                      {user.country && <p className="flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2"><Globe2 className="h-3.5 w-3.5 text-[#a8841a]" /> {user.country}</p>}
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        {canUseStudentPortal && (
                          <button onClick={() => { setProfileOpen(false); navigate('dashboard') }} className="rounded-xl bg-[#0f2b46] px-3 py-2 text-[11px] font-black text-white hover:bg-[#12365c]">بوابة الطالب</button>
                        )}
                        <button onClick={() => { setProfileOpen(false); navigate('apply', { tab: 'track' }) }} className="rounded-xl border border-[#c9a227]/30 px-3 py-2 text-[11px] font-black text-[#a8841a] hover:bg-[#f7edd0]/45">تتبع الطلبات</button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
              <button
                onClick={async () => {
                  await api('/api/auth/logout', { method: 'POST' }).catch(() => {})
                  clearToken()
                  setUser(null)
                  navigate('home')
                }}
                className="rounded-lg border border-white/25 px-3 py-1.5 text-xs font-bold text-[#f5f0e1] hover:bg-white/10"
              >
                خروج
              </button>
            </div>
          ) : (
            <button
              onClick={() => navigate('auth')}
              className="mr-2 rounded-full bg-[#bf1646] px-5 py-2 text-sm font-extrabold text-white shadow-lg shadow-[#bf1646]/25 hover:bg-[#a61139]"
            >
              دخول / تسجيل
            </button>
          )}
        </nav>

        {/* Mobile menu button */}
        <button
          className="shrink-0 rounded-lg p-2 text-[#f5f0e1] hover:bg-white/10 min-[1536px]:hidden"
          onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
          aria-label="القائمة"
          aria-expanded={mobileMenuOpen}
        >
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            {mobileMenuOpen ? (
              <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
            ) : (
              <path d="M4 7h16M4 12h16M4 17h16" strokeLinecap="round" />
            )}
          </svg>
        </button>
      </div>

      {/* Mobile nav — مجمعة بعناوين أقسام واضحة */}
      {mobileMenuOpen && (
        <div className="max-h-[calc(100dvh-4rem)] overflow-y-auto overscroll-contain border-t border-white/10 bg-[#1d2947] px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-2 shadow-2xl sm:max-h-[calc(100dvh-5rem)] min-[1536px]:hidden">
          <div className="flex flex-col gap-1">
            {user && (user.role === 'ADMIN' || user.role === 'SUPERVISOR') ? (
              <NotificationBell key={JSON.stringify([user.id, user.role])} mobile />
            ) : user && (
              <button
                onClick={openMobileNotifications}
                className="mt-2 flex items-center justify-between rounded-lg bg-white/5 px-4 py-2.5 text-right text-sm font-bold text-white/92 hover:bg-white/10"
              >
                <span className="flex items-center gap-2"><Bell className="h-4 w-4 text-[#d2ad5a]" /> الإشعارات</span>
                {mobileUnread > 0 && (
                  <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-[#b22234] px-1 text-[10px] font-black text-white">
                    {mobileUnread > 9 ? '9+' : mobileUnread}
                  </span>
                )}
              </button>
            )}
            <p className="mb-1 mt-2 text-[10px] font-black text-[#d2ad5a]/75">القائمة الرئيسية</p>
            {[
              { label: 'الرئيسية', target: 'home' as const },
              { label: 'البرامج والخدمات', target: 'programs' as const },
              { label: 'الشهادات والتحقق', target: 'verify' as const },
              { label: 'ممثلو الدول', target: 'representatives' as any },
              { label: 'من نحن', target: 'about' as const },
              { label: 'طلب الالتحاق وتتبعه', target: 'apply' as const },
            ].map((n) => (
              <button
                key={n.target}
                onClick={() => {
                  if (n.target === 'representatives') {
                    setMobileMenuOpen(false)
                    window.location.assign('/representatives')
                    return
                  }
                  goMobile(n.target)
                }}
                className={`rounded-lg px-4 py-2.5 text-right text-sm font-bold ${
                  (view === n.target || (n.target === 'programs' && view === 'program-detail')) ? 'bg-[#bf1646] text-white shadow-lg shadow-[#bf1646]/20' : 'text-white/88 hover:bg-white/10'
                }`}
              >
                {n.label}
              </button>
            ))}
            <a href="/campus" onClick={() => setMobileMenuOpen(false)} className="rounded-lg bg-[#e0b83a] px-4 py-3 text-right text-sm font-black text-[#10233f]">
              مقر الأكاديمية الافتراضي
            </a>
            {canUseStudentPortal && (
              <>
                <p className="mb-1 mt-3 text-[10px] font-black text-[#c9a227]/70">بوابة الدراسة</p>
                {studentItems.map((n) => (
                  <button
                    key={n.target}
                    onClick={() => goMobile(n.target)}
                    className={`rounded-lg px-4 py-2.5 text-right text-sm font-bold ${
                      view === n.target ? 'bg-[#bf1646] text-white shadow-lg shadow-[#bf1646]/20' : 'text-white/88 hover:bg-white/10'
                    }`}
                  >
                    {n.label}
                  </button>
                ))}
              </>
            )}
            {user?.role === 'SUPERVISOR' && (
              <button
                onClick={() => goMobile('supervisor')}
                className={`mt-2 flex items-center gap-2 rounded-lg px-4 py-3 text-right text-sm font-black ${
                  view === 'supervisor' ? 'bg-[#bf1646] text-white shadow-lg shadow-[#bf1646]/20' : 'text-white/88 hover:bg-white/10'
                }`}
              >
                <Users2 className="h-4 w-4" />
                طلابي تحت الإشراف
              </button>
            )}
            {user && !canUseStudentPortal && (
              <button
                onClick={() => goMobile('chat')}
                className={`mt-2 flex items-center gap-2 rounded-lg px-4 py-3 text-right text-sm font-black ${
                  view === 'chat' ? 'bg-[#bf1646] text-white shadow-lg shadow-[#bf1646]/20' : 'text-white/88 hover:bg-white/10'
                }`}
              >
                <Bot className="h-4 w-4" />
                الوكيل الذكي المتكامل
              </button>
            )}
            <p className="mb-1 mt-3 text-[10px] font-black text-[#d2ad5a]/80">الاعتمادات والعضويات</p>
            {academyItems.map((n) => (
              <button
                key={n.target}
                onClick={() => {
                  if (n.path) {
                    setMobileMenuOpen(false)
                    setProfileOpen(false)
                    window.location.assign(n.path)
                    return
                  }
                  goMobile(n.target)
                }}
                className={`rounded-lg px-4 py-2.5 text-right text-sm font-bold ${
                  view === n.target ? 'bg-[#bf1646] text-white shadow-lg shadow-[#bf1646]/20' : 'text-white/88 hover:bg-white/10'
                }`}
              >
                {n.label}
              </button>
            ))}
            {user?.role === 'ADMIN' && (
              <button
                onClick={() => goMobile('admin')}
                className={`mt-2 flex items-center gap-2 rounded-lg bg-[#bf1646] px-4 py-3 text-right text-sm font-black text-white shadow-lg shadow-[#bf1646]/20 ${
                  view === 'admin' ? 'ring-2 ring-white/45' : ''
                }`}
              >
                <ShieldCheck className="h-4 w-4" />
                لوحة الإدارة — طلبات الالتحاق والطلاب والمالية
              </button>
            )}
            {user ? (
              <>
                <button
                  type="button"
                  onClick={() => goMobile(user.role === 'STUDENT' ? 'dashboard' : user.role === 'ADMIN' ? 'admin' : 'supervisor')}
                  className="mt-3 rounded-xl border border-[#c9a227]/35 bg-white/8 px-4 py-3 text-right text-sm font-bold text-[#f5f0e1] hover:bg-white/12"
                >
                  <span className="flex items-center gap-2"><UserRound className="h-4 w-4 text-[#e0b83a]" /> {user.name}</span>
                  <span className="mt-1 block break-all text-[10px] font-semibold text-[#d2ad5a]" dir="ltr">{user.email}</span>
                </button>
                <button type="button" onClick={() => { setMobileMenuOpen(false); setProfileOpen(false); setEmailDialogOpen(true) }}
                  className="rounded-xl border border-white/25 px-4 py-2.5 text-right text-sm font-bold text-[#f5f0e1] hover:bg-white/10">
                  إعدادات البريد الإلكتروني
                </button>
                <button type="button" onClick={() => { setMobileMenuOpen(false); setProfileOpen(false); navigate('apply', { tab: 'track' }) }}
                  className="rounded-xl border border-white/25 px-4 py-2.5 text-right text-sm font-bold text-[#f5f0e1] hover:bg-white/10">
                  تتبع الطلبات
                </button>
                <button
                  onClick={async () => {
                    await api('/api/auth/logout', { method: 'POST' }).catch(() => {})
                    clearToken()
                    setUser(null)
                    goMobile('home')
                  }}
                  className="mt-2 rounded-lg border border-white/25 px-4 py-3 text-right text-sm font-bold text-[#f5f0e1] hover:bg-white/10"
                >
                  تسجيل الخروج
                </button>
              </>
            ) : (
              <button
                onClick={() => goMobile('auth')}
                className="mt-2 rounded-lg bg-[#bf1646] px-4 py-3 text-sm font-extrabold text-white shadow-lg shadow-[#bf1646]/20"
              >
                دخول / تسجيل
              </button>
            )}

          </div>
        </div>
      )}
      {emailDialogOpen && <AccountEmailDialog open onClose={() => setEmailDialogOpen(false)} />}
    </header>
  )
}

export function Footer() {
  const { navigate } = useAppStore()
  const [officialContact, setOfficialContact] = useState<ShellOfficialContact>(EMPTY_OFFICIAL_CONTACT)

  useEffect(() => {
    api<{ values?: Record<string, string> }>('/api/settings')
      .then((data) => setOfficialContact(parseOfficialContact(data.values?.OFFICIAL_CONTACT)))
      .catch(() => setOfficialContact(EMPTY_OFFICIAL_CONTACT))
  }, [])

  const legalEntity = officialContact.legalEntity || 'الأكاديمية الأمريكية للاستشارات والتدريب'

  return (
    <footer className="mt-auto border-t border-[#c9a227]/25 bg-[#0a1f36] text-[#f5f0e1]">
      <div className="mx-auto grid max-w-7xl gap-8 px-4 py-10 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <div className="mb-3 flex items-center gap-2">
            <AcademyLogo size={38} />
            <div className="text-sm font-extrabold">{legalEntity}</div>
          </div>
          <p className="text-xs leading-relaxed text-[#f5f0e1]/70">
            بناء القيادات، صقل المهارات. منصة مهنية للدبلومات المهنية والدرجات
            المهنية واعتماد المستشارين والمدربين ومراكز التدريب.
          </p>
        </div>
        <div>
          <h4 className="mb-3 text-sm font-extrabold text-[#c9a227]">روابط سريعة</h4>
          <ul className="space-y-2 text-xs font-semibold text-[#f5f0e1]/80">
            <li><button className="hover:text-[#c9a227]" onClick={() => navigate('programs')}>البرامج والخدمات</button></li>
            <li><button className="hover:text-[#c9a227]" onClick={() => navigate('verify')}>الشهادات والتحقق</button></li>
            <li><button className="hover:text-[#c9a227]" onClick={() => window.location.assign('/accreditation')}>التراخيص والوثائق الرسمية</button></li>
            <li><button className="hover:text-[#c9a227]" onClick={() => navigate('about')}>من نحن</button></li>
            <li><button className="hover:text-[#c9a227]" onClick={() => navigate('apply')}>طلب الالتحاق وتتبعه</button></li>
            <li><button className="hover:text-[#c9a227]" onClick={() => window.location.assign('/agent')}>الوكالة الدولية والاعتمادات</button></li>
            <li><button className="hover:text-[#c9a227]" onClick={() => navigate('directory')}>دليل المعتمدين والوكلاء</button></li>
            <li><button className="hover:text-[#c9a227]" onClick={() => window.location.assign('/representatives')}>ممثلو الأكاديمية في الدول</button></li>
            <li><button className="hover:text-[#c9a227]" onClick={() => navigate('verify')}>التحقق من صحة الشهادات</button></li>
            <li><button className="hover:text-[#c9a227]" onClick={() => navigate('contact')}>تواصل معنا</button></li>
            <li><a href="/zoom" className="hover:text-[#c9a227]">دليل استخدام Zoom</a></li>
            <li><button className="hover:text-[#c9a227]" onClick={() => navigate('auth')}>التسجيل في الأكاديمية</button></li>
          </ul>
        </div>
        <div>
          <h4 className="mb-3 text-sm font-extrabold text-[#c9a227]">تواصل معنا</h4>
          <ul className="space-y-2 text-xs font-semibold text-[#f5f0e1]/80">
            {officialContact.address && <li>{officialContact.address}</li>}
            {officialContact.phones.map((phone, index) => (
              <li key={`phone-${phone}`} dir="ltr" className="text-right">{index === 0 ? 'الهاتف الرسمي' : `هاتف رسمي إضافي ${index + 1}`}: {phone}</li>
            ))}
            {officialContact.whatsapps.map((whatsapp, index) => (
              <li key={`whatsapp-${whatsapp}`} dir="ltr" className="text-right">{index === 0 ? 'واتساب رسمي' : `واتساب رسمي إضافي ${index + 1}`}: {whatsapp}</li>
            ))}
            {officialContact.email && <li dir="ltr" className="text-right">البريد الرسمي: {officialContact.email}</li>}
            {officialContact.responsiblePerson && <li>مسؤول التواصل: {officialContact.responsiblePerson}</li>}
            {!officialContact.address && !officialContact.email && officialContact.phones.length === 0 && officialContact.whatsapps.length === 0 && (
              <li>بيانات التواصل الرسمية تُضبط من إعدادات الأكاديمية.</li>
            )}
            <li>بناء القيادات، صقل المهارات</li>
            <li>Building Leaders, Refining Skills</li>
          </ul>
        </div>
        <div>
          <h4 className="mb-3 text-sm font-extrabold text-[#c9a227]">ثقة الأكاديمية</h4>
          <p className="text-xs leading-relaxed text-[#f5f0e1]/70">
            الشهادات تُصدر خلال 30 يوماً من استلام كشوف الدرجات والرسوم المقررة، وهي شهادات معتمدة دولياً.
          </p>
        </div>
      </div>
      <div className="border-t border-white/10 py-4 text-center text-[11px] text-[#f5f0e1]/60">
        © {new Date().getFullYear()} American Academy for Consulting and Training — جميع الحقوق محفوظة
      </div>
    </footer>
  )
}

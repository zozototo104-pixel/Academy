'use client'

import { campusPaymentMethods, invoiceDestination, paymentProofView } from '../../lib/payment-proof-view'
import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { api, getToken } from '@/lib/store'
import { parseOptionalProgramScope,parseOptionalRecordScope } from '@/lib/program-scope'
import { transcriptGradeFromRecord } from '@/lib/transcript-grade'
import { trainerPortalHref } from '@/lib/trainer-portal-scope'
import { useToast } from '@/hooks/use-toast'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { CertificateDialog, CertificateData } from '@/components/aact/CertificateDialog'
import { StudentThesisTab } from '@/components/aact/StudentThesisTab'
import { ScholarshipCampaignsCard } from '@/components/aact/ScholarshipCampaigns'
import { StudentRefundHistoryCard } from '@/components/aact/StudentRefundHistoryCard'
import type { StudentRefundHistory } from '@/lib/student-refund-history'
import {
  Award,
  Banknote,
  CheckCircle2,
  Clock3,
  CreditCard,
  FileText,
  Info,
  Landmark,
  Loader2,
  Printer,
  ReceiptText,
  ScrollText,
  Wallet,
} from 'lucide-react'

interface PaymentMethodStatus {
  id: string
  label: string
  enabled: boolean
  configured: boolean
  kind: 'gateway' | 'manual' | 'placeholder'
  reason?: string
}

interface PaymentConfig {
  mode: 'SANDBOX' | 'LIVE'
  sandboxAllowed: boolean
  trueGatewayCount: number
  warnings: string[]
  errors: string[]
  methods: PaymentMethodStatus[]
  contact?: {
    phones?: string[]
    whatsapps?: string[]
    email?: string
  }
  usdt?: {
    configured: boolean
    network: string
    instructions: string
    walletAddress?: string
    binancePayUserId?: string
    binancePayQrImageUrl?: string
    binanceDownloadUrl?: string
    binancePayWebUrl?: string
    binancePayGuideUrl?: string
  }
}

interface PaymentProofSummary {
  id: string
  proofType: string
  status: string
  note?: string | null
  adminNote?: string | null
  fileName: string
  fileUrl?: string | null
  downloadUrl?: string | null
  mimeType: string
  fileSize: number
  checksum?: string
  declaredAmountCents?: number | null
  createdAt: string
  reviewedAt?: string | null
}

interface Payment {
  id: string
  invoiceNo: string
  purpose: string
  description: string
  amount: number
  currency: string
  method?: string | null
  status: string
  waiverType?: string | null
  waiverStatus?: string | null
  waiverReason?: string | null
  waivedAmount?: number | null
  originalAmount?: number | null
  waiverCodes?: Array<{ id: string; codePreview: string; waiverType: string; requestedAmount?: number | null; status: string; expiresAt?: string | null; verifiedAt?: string | null; approvedAt?: string | null }>
  receiptNo?: string | null
  paidAt?: string | null
  createdAt: string
  reference?: string | null
  admissionId?: string | null
  provider?: string | null
  cryptoNetwork?: string | null
  cryptoWalletAddress?: string | null
  cryptoTxHash?: string | null
  cryptoVerificationStatus?: string | null
  cryptoVerificationNote?: string | null
  proofs?: PaymentProofSummary[]
}

interface TuitionPlan {
  admissionId: string
  reference: string
  program: string
  totalTuition: number
  paidTuition: number
  remainingTuition: number
  halfRequired: number
  finalRequired: number
  firstSemesterAllowed: boolean
  secondSemesterAllowed: boolean
  appealStatus: string | null
  appealId: string | null
  approvedInitialAmount: number | null
  firstSemesterRequiredAmount?: number | null
  finalRequiredAmount?: number | null
  admissionStatus?: string
  applicationFeePaid?: boolean
  canRequestInstallmentAppeal?: boolean
  installmentAppealBlockedReason?: string | null
}

type ExistingAppeal = {
  id: string
  status: string
  requestedInitialAmount: number
  reason: string | null
  proposedSchedule: string | null
}

type FinanceRecovery =
  | { kind: 'appeal'; amount: number; reason: string; schedule: string; existing: ExistingAppeal | null }
  | { kind: 'invoice'; amount: number }

const PURPOSE_LABEL: Record<string, string> = {
  APPLICATION_FEE: 'رسوم تقديم وحجز مقعد',
  TUITION: 'الرسوم الدراسية الكاملة',
  TUITION_INSTALLMENT: 'دفعة جزئية من الرسوم الدراسية',
  ACCREDITATION_APP: 'رسوم تقديم اعتماد',
  ACCREDITATION_FEE: 'رسوم تقديم اعتماد',
  ACCREDITATION: 'رسوم اعتماد',
  COHORT_TRANSFER_FEE: 'رسوم نقل دفعة',
  COHORT_DEFERRAL_FEE: 'رسوم تأجيل دفعة',
  SERVICE_FEE: 'رسوم تنفيذ خدمة',
  CAMPUS_LIBRARY: 'اشتراك مكتبة المقر',
  CAMPUS_VOICE: 'الصوت الحي في المقر · يتطلب تفعيل الإدارة',
  AI_LIVE_CREDIT: 'باقة دقائق صوت للمشرف الذكي',
  OTHER: 'رسوم أخرى',
}

const METHOD_LABEL: Record<string, string> = {
  PAYMOB: 'Paymob',
  FAWRY: 'فوري',
  STRIPE: 'Stripe',
  PAYPAL: 'PayPal',
  USDT: 'USDT / Tether',
  BANK_TRANSFER: 'تحويل بنكي',
  DIRECT_PAYMENT: 'دفع مباشر',
  SANDBOX: 'محاكاة آمنة',
}

export function visiblePaymentMethods(methods?: PaymentMethodStatus[]) {
  const list = Array.isArray(methods) ? methods : []
  return list.filter((m) => !['STRIPE', 'PAYPAL'].includes(String(m.id).toUpperCase()) || m.configured)
}

// الاختيار الافتراضي عند فتح نافذة الدفع: الدفع المباشر أولاً دائماً متى
// كان مفعّلاً (قرار المالك ٢٠٢٦-١٠-٣٠)، وإلا أول طريقة مفعّلة.
export function preferredPaymentMethodId(methods?: PaymentMethodStatus[]): string | null {
  const list = visiblePaymentMethods(methods)
  return list.find((m) => m.id === 'DIRECT_PAYMENT' && m.enabled)?.id
    || list.find((m) => m.enabled)?.id
    || null
}

function Money({ value }: { value: number }) {
  return <span dir='ltr'>{Math.round((Number(value) || 0) * 100) / 100}$</span>
}

// The Academy issues USD invoices; other explicit codes are accepted for
// display only when the runtime recognizes them as currencies. This is
// not a payment-eligibility or exchange-rate policy. Older runtimes fail
// closed for other codes, rather than grouping unverified values.
const displayCurrencyCodes = (() => {
  try { return new Set(['USD', ...Intl.supportedValuesOf('currency')]) }
  catch { return new Set(['USD']) }
})()

// Invoice currency is explicit in the payment record; plan balances have
// no currency field in their current contract and must not be combined.
function paymentCurrency(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const code = value.trim().toUpperCase()
  return code !== 'XXX' && code !== 'XTS' && displayCurrencyCodes.has(code) ? code : null
}

function PaymentAmount({ value, currency }: { value: number; currency?: unknown }) {
  const code = paymentCurrency(currency)
  const amount = Math.round((Number(value) || 0) * 100) / 100
  return <span><span dir='ltr'>{amount}{code === 'USD' ? '$' : code ? ` ${code}` : ''}</span>{!code && <span className='text-xs'> · {typeof currency === 'string' && currency.trim() ? 'العملة غير موثقة' : 'العملة غير محددة'}</span>}</span>
}

function PaymentCurrencyTotals({ rows, emptyCurrency }: { rows: Payment[]; emptyCurrency: string | null }) {
  const totals = new Map<string, number>()
  const unknown: Payment[] = []
  for (const row of rows) {
    const code = paymentCurrency(row.currency)
    if (code) totals.set(code, (totals.get(code) || 0) + row.amount)
    else unknown.push(row)
  }
  return <div className='space-y-1 text-lg font-black text-[#0f2b46]'>
    {rows.length === 0 && <p>{emptyCurrency ? <PaymentAmount value={0} currency={emptyCurrency} /> : 0}</p>}
    {[...totals].map(([code, total]) => <p key={code}><PaymentAmount value={total} currency={code} /></p>)}
    {unknown.map(row => <p key={row.id}><PaymentAmount value={row.amount} currency={row.currency} /></p>)}
  </div>
}

async function openAuthenticatedPdf(path: string, filename: string, onError: (message: string) => void) {
  const popup = window.open('', '_blank')
  if (popup) {
    popup.document.write('<p style="font-family:Arial;padding:24px;text-align:center">Preparing PDF...</p>')
    try { popup.opener = null } catch (error) { console.warn('Unable to detach authenticated PDF popup opener.', error) }
  }
  try {
    const token = getToken()
    const res = await fetch(path, {
      cache: 'no-store',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data?.error || `HTTP ${res.status}`)
    }
    const blob = await res.blob()
    const url = URL.createObjectURL(blob)
    if (popup) {
      popup.location.href = url
    } else {
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      a.remove()
    }
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  } catch (e: any) {
    try { popup?.close() } catch (closeError) { console.warn('Unable to close authenticated PDF popup after failure.', closeError) }
    onError(e.message || 'تعذر فتح ملف PDF')
  }
}

export function PaymentsTab({ requestedPlan, requestedInvoice, trainerRequestId, trainerPaymentClosed, campusCounter = false, refundViewerId }: { campusCounter?: boolean; requestedPlan?: string; requestedInvoice?: string; trainerRequestId?: string; trainerPaymentClosed?: boolean; refundViewerId?:string } = {}) {
  const { toast } = useToast()
  const router = useRouter()
  const [payments, setPayments] = useState<Payment[]>([])
  const [tuitionPlans, setTuitionPlans] = useState<TuitionPlan[]>([])
  const [loading, setLoading] = useState(true)
  const [payTarget, setPayTarget] = useState<Payment | null>(null)
  const [method, setMethod] = useState('DIRECT_PAYMENT')
  const [usdtInstructionMode, setUsdtInstructionMode] = useState<'QR' | 'USER'>('QR')
  const [paying, setPaying] = useState(false)
  const [receipt, setReceipt] = useState<{ payment: Payment } | null>(null)
  const [payConfig, setPayConfig] = useState<PaymentConfig | null>(null)
  const [payMode, setPayMode] = useState<'SANDBOX' | 'LIVE'>('SANDBOX')
  const [appealBusy, setAppealBusy] = useState(false)
  const [appealPlanId, setAppealPlanId] = useState<string | null>(null)
  const [appealAmount, setAppealAmount] = useState('')
  const [appealReason, setAppealReason] = useState('')
  const [appealSchedule, setAppealSchedule] = useState('')
  const [financeRecovery, setFinanceRecovery] = useState<Record<string, FinanceRecovery>>({})
  const [partialAmount, setPartialAmount] = useState<Record<string, string>>({})
  const [transferAmounts, setTransferAmounts] = useState<Record<string, string>>({})
  const [usdtHashes, setUsdtHashes] = useState<Record<string, string>>({})
  const [waiverCodes, setWaiverCodes] = useState<Record<string, string>>({})
  const [verifyingWaiver, setVerifyingWaiver] = useState<string | null>(null)
  const [verifyingUsdt, setVerifyingUsdt] = useState<string | null>(null)
  const [uploadingProof, setUploadingProof] = useState<string | null>(null)
  const [proofDrafts, setProofDrafts] = useState<Record<string, File>>({})
  const proofInFlight = useRef(false)
  const financeInFlight = useRef(false)
  const [pdfBusy, setPdfBusy] = useState<string | null>(null)
  const [initialInvoiceNo, setInitialInvoiceNo] = useState<string | null>(requestedInvoice || null)
  const [urlPlan] = useState<string | undefined>(() =>
    typeof window === 'undefined' ? undefined : new URLSearchParams(window.location.search).get('plan') || undefined,
  )
  const effectivePlan = requestedPlan || urlPlan
  const refundScope = JSON.stringify([refundViewerId??null, effectivePlan??null, trainerRequestId??null])
  const [studentRefund, setStudentRefund] = useState<{scope:string;history:StudentRefundHistory}|null>(null)
  const refundLoadGeneration = useRef(0)
  const [autoOpenedInvoiceNo, setAutoOpenedInvoiceNo] = useState<string | null>(null)
  const initialWaiverModeRef = useRef(false)

  const load = async () => {
    const refundGeneration = ++refundLoadGeneration.current
    setStudentRefund(null)
    const refundUnavailable = () => {
      if (!trainerRequestId && refundViewerId && refundGeneration === refundLoadGeneration.current)
        setStudentRefund({scope:refundScope,history:{ownerId:refundViewerId,rows:[],truncated:false,unavailable:true}})
    }
    const url = new URLSearchParams(window.location.search)
    const paid = url.get('paid') || undefined
    const canceled = url.get('canceled') || undefined
    const invoice = url.get('invoice') || requestedInvoice
    const params = new URLSearchParams()
    if (trainerRequestId) {
      params.set('scope', 'trainer')
      params.set('request', trainerRequestId)
    } else if (effectivePlan) {
      params.set('plan', effectivePlan)
    } else if (paid || canceled || invoice) {
      params.set('target', (paid || canceled || invoice)!)
    }
    let redirected = false
    let containsPaidInvoice = false
    let snapshot: { payments: Payment[]; tuitionPlans: TuitionPlan[] } | null = null
    await api<{ payments: Payment[]; tuitionPlans?: TuitionPlan[]; trainerRequestId?: string; refundHistory?:StudentRefundHistory }>(`/api/payments?${params}`)
      .then((d) => {
        // A slower load cannot overwrite a newer official financial snapshot.
        if (refundGeneration !== refundLoadGeneration.current) return
        if (!trainerRequestId && d.trainerRequestId) {
          redirected = true
          window.location.replace(trainerPortalHref({ requestId: d.trainerRequestId, invoice, paid, waived: url.get('waiver') === '1' }))
          return
        }
        const rows = Array.isArray(d.payments) ? d.payments : []
        containsPaidInvoice = Boolean(paid && rows.some((row) => row.invoiceNo === paid))
        const plans = Array.isArray(d.tuitionPlans) ? d.tuitionPlans : []
        snapshot = { payments: rows, tuitionPlans: plans }
        setPayments(rows)
        setTuitionPlans(plans)
        if (!trainerRequestId && refundViewerId && refundGeneration === refundLoadGeneration.current) {
          if (d.refundHistory?.ownerId===refundViewerId && Array.isArray(d.refundHistory.rows))
            setStudentRefund({scope:refundScope,history:d.refundHistory})
          else refundUnavailable()
        }
      })
      .catch(() => {
        if (refundGeneration !== refundLoadGeneration.current) return
        refundUnavailable()
        if (effectivePlan) { setPayments([]); setTuitionPlans([]) }
      })
      .finally(() => { if (!redirected && refundGeneration === refundLoadGeneration.current) setLoading(false) })
    const stale=refundGeneration!==refundLoadGeneration.current
    return { redirected, stale, containsPaidInvoice, snapshot: (stale?null:snapshot) as { payments: Payment[]; tuitionPlans: TuitionPlan[] } | null }
  }

  useEffect(() => {
    const loaded = Promise.resolve().then(load)
    api<PaymentConfig>('/api/payments/config')
      .then((d) => {
        if (campusCounter) d = { ...d, methods: campusPaymentMethods(d.methods) }
        setPayConfig(d)
        setPayMode(d.mode || 'SANDBOX')
        const preferred = preferredPaymentMethodId(d.methods)
        if (preferred) setMethod(preferred)
      })
      .catch(() => {})

    const q = new URLSearchParams(window.location.search)
    initialWaiverModeRef.current = q.get('waiver') === '1'
    const invoice = q.get('invoice')
    if (invoice) setInitialInvoiceNo(current => current || invoice)
    const paid = q.get('paid')
    if (paid) void loaded.then(({ redirected, stale, containsPaidInvoice }) => {
      if (stale || redirected || (trainerRequestId && !containsPaidInvoice)) return
      api<{ ok: boolean; status: string; receiptNo?: string; note?: string }>(`/api/payments/verify-session?invoiceNo=${encodeURIComponent(paid)}`)
        .then((d) => {
          if (d.status === 'PAID') toast({ title: 'تم تأكيد الدفع', description: `سُددت الفاتورة ${paid} — الإيصال ${d.receiptNo || ''}` })
          else toast({ title: 'الدفع قيد التحقق', description: d.note || 'سيُعتمد تلقائياً عند تأكيد المزود.' })
          if (trainerRequestId && d.status === 'PAID') router.refresh()
          load()
        })
        .catch(() => {})
      window.history.replaceState({}, '', trainerRequestId ? trainerPortalHref({ requestId: trainerRequestId }) : '/dashboard?tab=payments')
    })
  }, [campusCounter, effectivePlan, refundViewerId, trainerRequestId])

  const openPaymentDialog = (payment: Payment) => {
    const preferred = preferredPaymentMethodId(payConfig?.methods)
    if (preferred) setMethod(preferred)
    setPayTarget(payment)
  }

  useEffect(() => {
    if (!initialInvoiceNo || autoOpenedInvoiceNo === initialInvoiceNo || loading || trainerPaymentClosed) return
    const target = payments.find((p) => p.invoiceNo === initialInvoiceNo)
    if (!target) return
    setAutoOpenedInvoiceNo(initialInvoiceNo)
    const destination = invoiceDestination(target, initialWaiverModeRef.current, campusCounter)
    if (destination !== 'checkout') {
      const card = Array.from(document.querySelectorAll<HTMLElement>('[data-waiver-invoice]')).find(el => el.dataset.waiverInvoice === initialInvoiceNo)
      const field = destination === 'waiver' ? card?.querySelector<HTMLInputElement>('[data-waiver-code-input="1"]') : null
      const proof = destination === 'proof' ? card?.querySelector<HTMLElement>('[data-proof-panel]') : null
      const focusTarget = field || proof || card
      focusTarget?.scrollIntoView({ block: 'center' })
      if (target.status === 'WAIVED') toast({ title: 'الفاتورة معفاة', description: target.invoiceNo })
      if (target.status === 'PAID') toast({ title: 'الفاتورة مسددة', description: target.invoiceNo })
      field?.focus({ preventScroll: true })
      if (campusCounter) proof?.focus({ preventScroll: true })
      return
    }
    const firstEnabled = preferredPaymentMethodId(payConfig?.methods)
    if (firstEnabled) setMethod(firstEnabled)
    setPayTarget(target)
  }, [campusCounter, initialInvoiceNo, autoOpenedInvoiceNo, loading, payments, payConfig, toast, trainerPaymentClosed])

  const approvedInitialRemaining = (plan: TuitionPlan) =>
    plan.appealStatus === 'APPROVED' && plan.approvedInitialAmount !== null && plan.paidTuition < plan.approvedInitialAmount
      ? Math.max(0, Math.round((plan.approvedInitialAmount - plan.paidTuition) * 100) / 100)
      : 0

  const clearFinanceRecovery = (admissionId: string) => setFinanceRecovery(previous => {
    const next = { ...previous }
    delete next[admissionId]
    return next
  })

  const submitInstallmentAppeal = async (plan: TuitionPlan) => {
    if (!plan.canRequestInstallmentAppeal) {
      toast({ title: 'طلب التقسيط غير متاح الآن', description: plan.installmentAppealBlockedReason || 'يتاح بعد استيفاء شروط القبول والسداد.', variant: 'destructive' })
      return
    }
    const amount = Number(appealAmount || 0)
    if (!Number.isFinite(amount) || amount <= 0) {
      toast({ title: 'أدخل مبلغاً صحيحاً', description: 'حدد الدفعة التي تستطيع دفعها الآن.', variant: 'destructive' })
      return
    }
    if (financeInFlight.current) return
    if (campusCounter && !window.confirm(`تأكيد إرسال التماس التقسيط للطلب ${plan.reference} — دفعة مقترحة ${amount}$؟`)) return
    financeInFlight.current = true
    setAppealBusy(true)
    const draft = { kind: 'appeal' as const, amount, reason: appealReason, schedule: appealSchedule }
    try {
      await api('/api/tuition-appeals', {
        retry: false,
        method: 'POST',
        body: JSON.stringify({ admissionId: plan.admissionId, requestedInitialAmount: amount, reason: appealReason, proposedSchedule: appealSchedule }),
      })
      toast({ title: 'تم إرسال الالتماس', description: 'سيظهر القرار بعد مراجعة الإدارة.' })
      clearFinanceRecovery(plan.admissionId)
      setAppealPlanId(null)
      setAppealAmount('')
      setAppealReason('')
      setAppealSchedule('')
      load()
    } catch (e: any) {
      const { snapshot } = await load()
      const current = snapshot?.tuitionPlans.find(p => p.admissionId === plan.admissionId)
      // A different tab can commit before this POST ever reaches the server.
      // Finding a record (even with the same values) is not proof of our POST.
      let existing: ExistingAppeal | null = null
      if (current?.appealId) {
        const params = new URLSearchParams({ admissionId: plan.admissionId, appealId: current.appealId })
        const result = await api<{ appeal: ExistingAppeal }>(`/api/tuition-appeals?${params}`, { retry: false }).catch(() => null)
        if (result?.appeal?.id === current.appealId) existing = result.appeal
      }
      setFinanceRecovery(prev => ({ ...prev, [plan.admissionId]: { ...draft, existing } }))
      toast({ title: 'تعذر تأكيد إرسال الالتماس', description: current?.appealId ? 'يوجد التماس في السجل، لكن لم يثبت أنه طلبك من هذه الصفحة. مسودتك محفوظة هنا.' : e.message, variant: 'destructive' })
    } finally {
      financeInFlight.current = false
      setAppealBusy(false)
    }
  }

  const createInstallmentInvoice = async (plan: TuitionPlan) => {
    const pending = payments.find((p) => p.admissionId === plan.admissionId && p.status === 'UNPAID' && p.purpose === 'TUITION_INSTALLMENT')
    if (pending) {
      toast({ title: 'توجد فاتورة قيد السداد', description: `تابع الفاتورة ${pending.invoiceNo} بدل إنشاء فاتورة جديدة.` })
      openPaymentDialog(pending)
      return
    }
    const initialDue = approvedInitialRemaining(plan)
    const amount = initialDue > 0 ? initialDue : Number(partialAmount[plan.admissionId] || 0)
    if (!Number.isFinite(amount) || amount <= 0) {
      toast({ title: 'أدخل مبلغ الدفعة', description: 'يمكنك دفع أي مبلغ متوفر لديك ضمن المتبقي بعد تفعيل التسجيل.', variant: 'destructive' })
      return
    }
    if (financeInFlight.current) return
    if (campusCounter && !window.confirm(`تأكيد إنشاء فاتورة دفعة للطلب ${plan.reference} بمبلغ ${amount}$؟ لا يتم خصم أي مبلغ.`)) return
    financeInFlight.current = true
    setAppealBusy(true)
    try {
      const r = await api<{ payment: Payment }>('/api/payments/installment', {
        retry: false,
        method: 'POST',
        body: JSON.stringify({ admissionId: plan.admissionId, amount }),
      })
      toast({ title: 'تم إنشاء فاتورة دفعة جزئية', description: `يمكنك الآن دفع ${amount}$ من الفواتير.` })
      clearFinanceRecovery(plan.admissionId)
      setPartialAmount((prev) => ({ ...prev, [plan.admissionId]: '' }))
      load()
      if (r.payment) setPayTarget(r.payment)
    } catch (e: any) {
      const { snapshot } = await load()
      const current = snapshot?.payments.filter(p => p.admissionId === plan.admissionId && p.status === 'UNPAID' && p.purpose === 'TUITION_INSTALLMENT')
      // Do not clear the entered amount or open another invoice on an ambiguous response.
      setFinanceRecovery(prev => ({ ...prev, [plan.admissionId]: { kind: 'invoice', amount } }))
      toast({ title: 'تعذر تأكيد إنشاء الدفعة', description: current?.length ? 'توجد فاتورة محفوظة في السجل، لكن لم يثبت أنها الدفعة المطلوبة من هذه الصفحة. مسودتك محفوظة هنا.' : e.message, variant: 'destructive' })
    } finally {
      financeInFlight.current = false
      setAppealBusy(false)
    }
  }

  const openInvoicePdf = async (payment: Payment) => {
    setPdfBusy(payment.id)
    await openAuthenticatedPdf(`/api/pdf/invoices/${encodeURIComponent(payment.id)}`, `${payment.invoiceNo || 'aact-invoice'}.pdf`, (message) => toast({ title: 'تعذر فتح PDF الفاتورة', description: message, variant: 'destructive' }))
    setPdfBusy(null)
  }

  const copyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value)
      toast({ title: 'تم النسخ', description: `${label} جاهز للصق.` })
    } catch {
      toast({ title: 'تعذر النسخ', description: value, variant: 'destructive' })
    }
  }

  const uploadPaymentProof = async (payment: Payment, file?: File | null) => {
    if (!file) return
    if (proofInFlight.current) return
    const declaredAmount = Number(transferAmounts[payment.id] ?? payment.amount ?? 0)
    if (!Number.isFinite(declaredAmount) || declaredAmount <= 0) {
      toast({ title: 'أدخل مبلغ التحويل', description: 'قيمة المبلغ المحوّل يجب أن تكون أكبر من صفر.', variant: 'destructive' })
      return
    }
    if (file.size > 8 * 1024 * 1024) {
      toast({ title: 'الملف كبير جداً', description: 'حجم إثبات الدفع يجب ألا يتجاوز 8MB.', variant: 'destructive' })
      return
    }
    proofInFlight.current = true
    setUploadingProof(payment.id)
    let checksum: string | null = null
    try {
      if (campusCounter && globalThis.crypto?.subtle) {
        checksum = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())), byte => byte.toString(16).padStart(2, '0')).join('')
      }
      const form = new FormData()
      form.set('paymentId', payment.id)
      form.set('proofType', payment.method === 'USDT' ? 'USDT_RECEIPT' : 'TRANSFER_RECEIPT')
      form.set('amount', String(declaredAmount))
      form.set('file', file)
      const token = getToken()
      const res = await fetch('/api/payments/proofs', {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        body: form,
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || 'تعذر رفع إثبات الدفع')
      if (!data?.ok || data.proof?.paymentId !== payment.id) throw new Error('تعذر تأكيد حفظ الإثبات')
      setProofDrafts(prev => { const next = { ...prev }; delete next[payment.id]; return next })
      toast({ title: data?.duplicate ? 'الإثبات مرفوع سابقاً' : 'تم رفع إثبات الدفع', description: 'سيظهر للإدارة داخل نفس الفاتورة للمراجعة.' })
      load()
    } catch (e: any) {
      const { snapshot } = await load()
      const current = snapshot?.payments.find(row => row.id === payment.id)
      const recovered = checksum && current?.proofs?.some(proof => proof.checksum === checksum && proof.declaredAmountCents === Math.round(declaredAmount * 100))
      if (recovered) {
        setProofDrafts(prev => { const next = { ...prev }; delete next[payment.id]; return next })
        toast({ title: 'تم العثور على الإثبات المحفوظ', description: 'راجع حالته في نفس الفاتورة. لا تكرر التحويل.' })
      } else {
        toast({ title: 'تعذر تأكيد حفظ إثبات الدفع', description: e.message, variant: 'destructive' })
      }
    } finally {
      proofInFlight.current = false
      setUploadingProof(null)
    }
  }

  const submitUsdtProof = async (payment: Payment) => {
    const txHash = (usdtHashes[payment.id] || payment.cryptoTxHash || '').trim()
    if (!txHash) {
      toast({ title: 'أدخل رقم العملية', description: 'أدخل TX Hash للتحويل الشبكي أو رقم/إثبات عملية Binance Pay.', variant: 'destructive' })
      return
    }
    setVerifyingUsdt(payment.id)
    try {
      const res = await api<{ verification: { status: string; note: string }; payment: Payment }>('/api/payments/usdt/verify', {
        method: 'POST',
        body: JSON.stringify({ paymentId: payment.id, invoiceNo: payment.invoiceNo, txHash }),
      })
      toast({
        title: res.verification.status === 'VERIFIED' ? 'تم التحقق آلياً' : 'نتيجة التحقق من USDT',
        description: res.verification.note,
        variant: res.verification.status === 'FAILED' ? 'destructive' : undefined,
      })
      setUsdtHashes((prev) => ({ ...prev, [payment.id]: txHash }))
      load()
    } catch (e: any) {
      toast({ title: 'تعذر التحقق من USDT', description: e.message, variant: 'destructive' })
    } finally {
      setVerifyingUsdt(null)
    }
  }

  const submitWaiverCode = async (payment: Payment) => {
    const code = (waiverCodes[payment.id] || '').trim().toUpperCase()
    if (!code) {
      toast({ title: 'أدخل كود الإعفاء', description: 'اكتب الكود الذي زودتك به الإدارة.', variant: 'destructive' })
      return
    }
    setVerifyingWaiver(payment.id)
    try {
      const res = await api<{ message: string }>('/api/payments/waivers', {
        method: 'POST',
        body: JSON.stringify({ paymentId: payment.id, code }),
      })
      toast({ title: 'تم التحقق من الكود', description: res.message || 'بانتظار اعتماد الإدارة النهائي.' })
      setWaiverCodes((prev) => ({ ...prev, [payment.id]: '' }))
      load()
    } catch (e: any) {
      toast({ title: 'تعذر التحقق من كود الإعفاء', description: e.message, variant: 'destructive' })
    } finally {
      setVerifyingWaiver(null)
    }
  }

  const pay = async () => {
    if (!payTarget) return
    const selectedMethod = payConfig?.methods?.find((m) => m.id === method)
    if (campusCounter && !selectedMethod) {
      toast({ title: 'تعذّر التحقق من طريقة الدفع. أعد فتح الفاتورة أو راجع المالية.', variant: 'destructive' })
      return
    }
    if (selectedMethod && !selectedMethod.enabled) {
      toast({ title: 'طريقة الدفع غير متاحة حالياً', description: selectedMethod.reason || 'اختر وسيلة أخرى أو راجع الإدارة.', variant: 'destructive' })
      return
    }
    const selectedKind = selectedMethod?.kind
    if (payConfig && payConfig.trueGatewayCount === 0 && payMode === 'LIVE' && selectedKind !== 'manual') {
      toast({ title: 'الدفع الإلكتروني غير متاح حالياً', description: 'اختر وسيلة دفع يدوية مثل «دفع مباشر» أو USDT إذا كانت مفعلة.', variant: 'destructive' })
      return
    }
    setPaying(true)
    try {
      const co = await api<{ mode: 'SANDBOX' | 'LIVE' | 'MANUAL'; redirectUrl: string | null; provider: string; message?: string }>('/api/payments/checkout', {
        method: 'POST',
        body: JSON.stringify({ invoiceNo: payTarget.invoiceNo, method }),
      })
      if (co?.provider === 'DIRECT_PAYMENT' || co?.provider === 'USDT') {
        toast({ title: co.provider === 'USDT' ? 'تم اختيار الدفع عبر USDT' : 'تم اختيار الدفع المباشر', description: co.message || 'تواصل مع الإدارة لتأكيد السداد.' })
        setPayTarget(null)
        load()
        return
      }
      if (co?.redirectUrl) {
        window.location.href = co.redirectUrl
        return
      }
      if (co?.provider !== 'SANDBOX') throw new Error('تعذر استلام رابط الدفع من البوابة. حاول لاحقاً أو راجع الإدارة.')
      const d = await api<{ payment: Payment; receiptNo: string }>('/api/payments', {
        method: 'POST',
        body: JSON.stringify({ invoiceNo: payTarget.invoiceNo, method }),
      })
      setReceipt({ payment: { ...payTarget, status: 'PAID', receiptNo: d.receiptNo, method, paidAt: new Date().toISOString() } })
      if (trainerRequestId) router.refresh()
      setPayTarget(null)
      load()
    } catch (e: any) {
      toast({ title: 'خطأ في الدفع', description: e.message, variant: 'destructive' })
    } finally {
      setPaying(false)
    }
  }

  if (loading) return <div className='flex h-40 items-center justify-center'><Loader2 className='h-8 w-8 animate-spin text-[#c9a227]' /></div>

  if (effectivePlan && !tuitionPlans.some(plan => plan.admissionId === effectivePlan)) {
    return <div role="status" className="space-y-3 rounded-xl bg-white p-4">
      <p>تعذّر فتح خطة هذا الطلب من حسابك. أعد المحاولة أو راجع مكتب المالية.</p>
      <Button onClick={() => { setLoading(true); void load() }}>إعادة المحاولة</Button>
    </div>
  }

  if (initialInvoiceNo && !payments.some(p => p.invoiceNo === initialInvoiceNo)) {
    return <div role="alert" className="space-y-3 rounded-xl bg-white p-4">
      <p>الفاتورة المحددة غير متاحة ضمن حسابك الحالي؛ تحقّق من رقم الفاتورة أو راجع مكتب المالية.</p>
      <Button onClick={() => { setLoading(true); void load() }}>إعادة المحاولة</Button>
    </div>
  }

  const approvedPlanIds = new Set(tuitionPlans.filter((p) => p.appealStatus === 'APPROVED').map((p) => p.admissionId))
  const paymentHasActiveWaiver = (p: Payment) => ['REQUESTED', 'VERIFIED'].includes(String(p.waiverStatus || '')) || (p.waiverCodes || []).some((code) => ['ISSUED', 'VERIFIED'].includes(String(code.status || '')))
  const approvedPlansWithTuition = tuitionPlans.filter((p) => p.appealStatus === 'APPROVED' && p.totalTuition > 0)
  const invoiceDueOutsideApprovedPlans = payments
    .filter((p) => p.status === 'UNPAID')
    .filter((p) => paymentHasActiveWaiver(p) || !(p.admissionId && approvedPlanIds.has(p.admissionId) && ['TUITION', 'TUITION_INSTALLMENT'].includes(p.purpose)))
  const paidInvoices = payments.filter((p) => p.status === 'PAID')
  // A zero subtotal can use a currency only when every invoice in this
  // scoped snapshot has that same verified code. Empty, mixed and unknown
  // records cannot establish a currency for the zero.
  const invoiceCurrencies = new Set(payments.map(p => paymentCurrency(p.currency)))
  const emptyInvoiceCurrency = invoiceCurrencies.size === 1 ? invoiceCurrencies.values().next().value ?? null : null
  const displayPayments = [...payments]
    .filter((p) => paymentHasActiveWaiver(p) || !(p.status === 'UNPAID' && p.admissionId && approvedPlanIds.has(p.admissionId) && p.purpose === 'TUITION'))
    .sort((a, b) => new Date(b.paidAt || b.createdAt).getTime() - new Date(a.paidAt || a.createdAt).getTime())
  const plansWithBalance = tuitionPlans.filter((p) => p.totalTuition > 0 && p.remainingTuition > 0)

  return (
    <div className='space-y-4'>
      {effectivePlan && <h2 className="font-bold">خطة الرسوم · {tuitionPlans[0].program} · {tuitionPlans[0].reference}</h2>}
      {!trainerRequestId && !effectivePlan && <ScholarshipCampaignsCard />}
      <div className='grid grid-cols-2 gap-3 sm:grid-cols-3'>
        <Card className='border-[#0f2b46]/10'><CardContent className='flex items-center gap-3 p-4'><span className='rounded-xl bg-amber-100 p-2.5 text-amber-600'><Clock3 className='h-5 w-5' /></span><div className='min-w-0'>{(invoiceDueOutsideApprovedPlans.length > 0 || approvedPlansWithTuition.length === 0) && <PaymentCurrencyTotals rows={invoiceDueOutsideApprovedPlans} emptyCurrency={emptyInvoiceCurrency} />}{approvedPlansWithTuition.map(plan => <p key={plan.admissionId} className='break-words text-xs font-bold text-slate-600'>متبقي خطة الرسوم — {plan.program}: <PaymentAmount value={plan.remainingTuition} /></p>)}<p className='text-[10px] font-bold text-slate-500'>مستحق السداد</p></div></CardContent></Card>
        <Card className='border-[#0f2b46]/10'><CardContent className='flex items-center gap-3 p-4'><span className='rounded-xl bg-emerald-100 p-2.5 text-emerald-600'><Wallet className='h-5 w-5' /></span><div className='min-w-0'><PaymentCurrencyTotals rows={paidInvoices} emptyCurrency={emptyInvoiceCurrency} /><p className='text-[10px] font-bold text-slate-500'>إجمالي المسدد</p></div></CardContent></Card>
        <Card className='border-[#0f2b46]/10'><CardContent className='flex items-center gap-3 p-4'><span className='rounded-xl bg-[#f7edd0] p-2.5 text-[#a8841a]'><ReceiptText className='h-5 w-5' /></span><div><p className='text-lg font-black text-[#0f2b46]'>{displayPayments.length}</p><p className='text-[10px] font-bold text-slate-500'>عدد الفواتير</p></div></CardContent></Card>
      </div>

      {!trainerRequestId&&studentRefund?.scope===refundScope&&<StudentRefundHistoryCard history={studentRefund.history}/>}
      {tuitionPlans.some((p) => p.totalTuition > 0) && (
        <div className='rounded-2xl border border-[#c9a227]/30 bg-[#fffaf0] p-4 text-xs font-bold leading-6 text-[#0f2b46]'>
          <p className='font-black text-[#a8841a]'>قواعد فتح الاختبارات حسب السداد</p>
          <p className='mt-1'>يفتح امتحان الفصل الأول بعد استيفاء نصف الرسوم الدراسية على الأقل دفعاً أو إعفاءً، ويفتح امتحان الفصل الثاني بعد استيفاء كامل الرسوم. بطاقة خطة الرسوم أدناه هي مصدر الحقيقة للمتبقي والمستوفى.</p>
        </div>
      )}

      {plansWithBalance.map((plan) => {
        const initialDue = approvedInitialRemaining(plan)
        const recovery = financeRecovery[plan.admissionId]
        const pendingInstallmentInvoice = payments.find((p) => p.admissionId === plan.admissionId && p.status === 'UNPAID' && p.purpose === 'TUITION_INSTALLMENT')
        return (
          <Card key={plan.admissionId} className='border-blue-100 bg-blue-50/40'>
            <CardContent className='p-4'>
              <div className='flex flex-wrap items-start justify-between gap-3'>
                <div>
                  <p className='text-sm font-black text-[#0f2b46]'>خطة الرسوم الدراسية — {plan.program}</p>
                  <p className='mt-1 text-xs font-bold text-slate-600'>المسدد/المعفى <Money value={plan.paidTuition} /> من أصل <Money value={plan.totalTuition} /> — المتبقي <Money value={plan.remainingTuition} /></p>
                </div>
                <Badge className={plan.appealStatus === 'APPROVED' ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100' : plan.appealStatus === 'PENDING' ? 'bg-amber-100 text-amber-700 hover:bg-amber-100' : 'bg-slate-100 text-slate-600 hover:bg-slate-100'}>
                  {plan.appealStatus === 'APPROVED' ? 'تقسيط معتمد' : plan.appealStatus === 'PENDING' ? 'التماس قيد الدراسة' : 'بدون تقسيط'}
                </Badge>
              </div>
              <div className='mt-3 grid gap-2 sm:grid-cols-2'>
                <div className='rounded-xl bg-white p-3 text-xs font-bold text-slate-600'>فتح امتحان الفصل الأول: يلزم <Money value={plan.halfRequired} /> {plan.firstSemesterAllowed ? <span className='text-emerald-700'>— مستوفى</span> : <span className='text-amber-700'>— غير مستوفى</span>}</div>
                <div className='rounded-xl bg-white p-3 text-xs font-bold text-slate-600'>فتح امتحان الفصل الثاني: يلزم <Money value={plan.finalRequired} /> {plan.secondSemesterAllowed ? <span className='text-emerald-700'>— مستوفى</span> : <span className='text-amber-700'>— غير مستوفى</span>}</div>
              </div>
              {recovery && (
                <div role='status' data-finance-recovery={recovery.kind} className='mt-3 space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold text-amber-900'>
                  <p>لم نتمكن من إثبات نتيجة الإرسال من هذه الصفحة. لا تُعد الإرسال قبل مراجعة السجل الرسمي.</p>
                  <p>مسودتك في هذه الصفحة: <Money value={recovery.amount} /></p>
                  {recovery.kind === 'appeal' ? (
                    <>
                      {recovery.reason && <p className='break-words'>سبب المسودة: {recovery.reason}</p>}
                      {recovery.schedule && <p className='break-words'>جدول المسودة: {recovery.schedule}</p>}
                      {recovery.existing && recovery.existing.id === plan.appealId ? (
                        <div className='space-y-1 border-t border-amber-200 pt-2'>
                          <p>مبلغ الالتماس الموجود في السجل: <Money value={recovery.existing.requestedInitialAmount} /></p>
                          {recovery.existing.reason && <p className='break-words'>سبب الالتماس الموجود: {recovery.existing.reason}</p>}
                          {recovery.existing.proposedSchedule && <p className='break-words'>جدول الالتماس الموجود: {recovery.existing.proposedSchedule}</p>}
                        </div>
                      ) : plan.appealId ? <p>يوجد التماس رسمي؛ لم نتمكن من قراءة تفاصيله المطابقة.</p> : <p>لا يظهر التماس حالي في السجل.</p>}
                    </>
                  ) : (
                    payments.filter(p => p.admissionId === plan.admissionId && p.status === 'UNPAID' && p.purpose === 'TUITION_INSTALLMENT').map(p => (
                      <p key={p.id}>فاتورة موجودة في السجل: {p.invoiceNo} — <PaymentAmount value={p.amount} currency={p.currency} /></p>
                    ))
                  )}
                  <Button variant='outline' size='sm' onClick={() => {
                    clearFinanceRecovery(plan.admissionId)
                    if (recovery.kind === 'appeal' && appealPlanId === plan.admissionId) {
                      setAppealPlanId(null); setAppealAmount(''); setAppealReason(''); setAppealSchedule('')
                    } else if (recovery.kind === 'invoice') {
                      setPartialAmount(prev => ({ ...prev, [plan.admissionId]: '' }))
                    }
                  }}>تجاهل المسودة بعد المراجعة</Button>
                </div>
              )}
              {plan.appealStatus === 'APPROVED' ? (
                <div className='mt-3 rounded-xl border border-emerald-100 bg-white p-3'>
                  {pendingInstallmentInvoice ? (
                    <div className='space-y-3'>
                      <p className='text-xs font-black leading-6 text-emerald-800'>
                        توجد فاتورة دفعة جزئية قيد السداد بقيمة <PaymentAmount value={pendingInstallmentInvoice.amount} currency={pendingInstallmentInvoice.currency} />. تم إيقاف إنشاء فاتورة جديدة حتى تؤكد الإدارة هذه الفاتورة أو يتم سدادها.
                      </p>
                      <Button onClick={() => openPaymentDialog(pendingInstallmentInvoice)} className='w-full bg-[#c9a227] font-extrabold text-[#0f2b46] hover:bg-[#e0b83a]'>
                        <CreditCard className='ml-2 h-4 w-4' /> متابعة دفع الفاتورة الحالية
                      </Button>
                    </div>
                  ) : (
                    <>
                      {initialDue > 0 ? (
                        <p className='text-xs font-black text-emerald-800'>الدفعة الأولى المعتمدة لتفعيل التسجيل: <Money value={initialDue} />. يجب دفعها كاملة كما اعتمدتها الإدارة.</p>
                      ) : (
                        <p className='text-xs font-black text-emerald-800'>يمكنك دفع أي مبلغ متوفر لديك حتى اكتمال الرسوم.</p>
                      )}
                      <div className='mt-2 flex flex-col gap-2 sm:flex-row'>
                        <Input
                          value={initialDue > 0 ? String(initialDue) : partialAmount[plan.admissionId] || ''}
                          onChange={(e) => setPartialAmount((prev) => ({ ...prev, [plan.admissionId]: e.target.value }))}
                          inputMode='decimal'
                          readOnly={initialDue > 0}
                          placeholder={`مبلغ الدفعة — المتبقي ${plan.remainingTuition}$`}
                          className={initialDue > 0 ? 'bg-emerald-50 font-black text-emerald-800' : undefined}
                        />
                        <Button disabled={appealBusy} onClick={() => createInstallmentInvoice(plan)} className='bg-emerald-700 font-black text-white hover:bg-emerald-800'>
                          {initialDue > 0 ? 'إنشاء فاتورة الدفعة الأولى' : 'إنشاء فاتورة دفعة'}
                        </Button>
                      </div>
                    </>
                  )}
                </div>
              ) : plan.appealStatus === 'PENDING' ? (
                <div className='mt-3 rounded-xl border border-amber-100 bg-white p-3 text-xs font-bold text-amber-800'>التماس التقسيط قيد دراسة الإدارة. ستظهر لك إمكانية الدفع الجزئي بعد القبول.</div>
              ) : (
                <div className='mt-3 rounded-xl border border-blue-100 bg-white p-3'>
                  {!plan.canRequestInstallmentAppeal ? (
                    <div className='rounded-xl border border-amber-100 bg-amber-50 p-3 text-xs font-bold leading-6 text-amber-800'>
                      {plan.installmentAppealBlockedReason || 'يتاح طلب تقسيط الرسوم بعد سداد رسوم التقديم وحجز المقعد وموافقة الإدارة على الطلب.'}
                    </div>
                  ) : appealPlanId === plan.admissionId ? (
                    <div className='grid gap-2'>
                      <Input value={appealAmount} onChange={(e) => setAppealAmount(e.target.value)} inputMode='decimal' placeholder='المبلغ الذي تستطيع دفعه الآن' />
                      <Textarea value={appealReason} onChange={(e) => setAppealReason(e.target.value)} placeholder='سبب الالتماس أو ظرف الدفع' />
                      <Textarea value={appealSchedule} onChange={(e) => setAppealSchedule(e.target.value)} placeholder='اقتراحك لتسديد الباقي خلال الفصل' />
                      <div className='flex gap-2'>
                        <Button disabled={appealBusy} onClick={() => submitInstallmentAppeal(plan)} className='bg-blue-700 font-black text-white hover:bg-blue-800'>إرسال الالتماس</Button>
                        <Button variant='outline' onClick={() => setAppealPlanId(null)}>إلغاء</Button>
                      </div>
                    </div>
                  ) : (
                    <Button onClick={() => { setAppealPlanId(plan.admissionId); setAppealAmount(String(Math.ceil(plan.remainingTuition * 0.25))) }} variant='outline' className='border-blue-200 font-black text-blue-700'>طلب تقسيط الرسوم</Button>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        )
      })}

      {trainerRequestId && !trainerPaymentClosed && !displayPayments.some((p) => p.purpose === 'ACCREDITATION') && (
        <p className='rounded-xl border border-amber-200 bg-white p-3 text-sm font-bold'>رسوم اعتماد المدرّب تُستحق بعد القبول وصدور فاتورتها.</p>
      )}
      {displayPayments.length === 0 ? (
        <Card className='border-[#0f2b46]/10'><CardContent className='p-10 text-center text-sm text-slate-400'>لا توجد فواتير بعد</CardContent></Card>
      ) : (
        <div className='space-y-3'>
          {displayPayments.map((p) => {
            const review = paymentProofView(p)
            const selectedProof = campusCounter && p.invoiceNo === initialInvoiceNo
            return (
            <Card key={p.id} data-waiver-invoice={p.invoiceNo} className={`border ${p.status === 'PAID' ? 'border-emerald-100 bg-emerald-50/30' : 'border-amber-200 bg-amber-50/30'}`}>
              <CardContent className='grid gap-3 p-4 sm:flex sm:flex-wrap sm:items-center sm:justify-between'>
                <div className='min-w-0 w-full sm:flex-1'>
                  <div className='flex flex-wrap items-center gap-2'>
                    <span className='rounded-md bg-[#0f2b46] px-2 py-0.5 font-mono text-[10px] font-bold text-[#e0b83a]' dir='ltr'>{p.invoiceNo}</span>
                    <h4 className='text-sm font-black text-[#0f2b46]'>{p.description}</h4>
                    {p.status === 'PAID' ? <Badge className='bg-emerald-100 text-emerald-700 hover:bg-emerald-100'><CheckCircle2 className='ml-1 h-3 w-3' /> مسددة</Badge> : p.status === 'WAIVED' ? <Badge className='bg-blue-100 text-blue-700 hover:bg-blue-100'><CheckCircle2 className='ml-1 h-3 w-3' /> معفاة</Badge> : <Badge className='bg-amber-100 text-amber-700 hover:bg-amber-100'><Clock3 className='ml-1 h-3 w-3' /> {review && review.status !== 'REJECTED' ? 'لم يُعتمد السداد بعد' : 'بانتظار السداد'}</Badge>}
                  </div>
                  <p className='mt-1 text-[11px] text-slate-500'>{PURPOSE_LABEL[p.purpose] || p.purpose}{p.reference ? ` — طلب ${p.reference}` : ''}{p.method ? ` — عبر ${METHOD_LABEL[p.method] || p.method}` : ''}{p.receiptNo ? ` — إيصال ${p.receiptNo}` : ''}</p>
                  {trainerRequestId && (p.waivedAmount || 0) > 0 && <p className='mt-1 text-xs font-bold text-blue-800'>إعفاء هذه الفاتورة: <Money value={p.waivedAmount || 0} /> · المتبقي: <Money value={p.status === 'UNPAID' ? p.amount : 0} /></p>}
                  {!trainerPaymentClosed && p.status === 'UNPAID' && p.method === 'USDT' && (
                    <div className='mt-3 w-full max-w-full overflow-hidden rounded-xl border border-blue-100 bg-blue-50 p-3'>
                      <div className='flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold text-blue-900'>
                        <span>تحقق USDT: {p.cryptoVerificationStatus === 'VERIFIED' ? 'تم التحقق آلياً — بانتظار تأكيد الإدارة' : p.cryptoVerificationStatus === 'UNSUPPORTED' ? 'الإثبات يحتاج مراجعة يدوية من الإدارة' : p.cryptoVerificationStatus === 'FAILED' ? 'فشل التحقق — راجع Hash أو المبلغ/المحفظة' : 'بانتظار رقم العملية أو Hash التحويل'}</span>
                        {p.cryptoNetwork && <span className='rounded-full bg-white px-2 py-0.5'>{p.cryptoNetwork}</span>}
                      </div>
                      {p.cryptoWalletAddress && <p className='mt-1 break-all font-mono text-[10px] text-slate-500' dir='ltr'>{p.cryptoWalletAddress}</p>}
                      {p.cryptoVerificationNote && <p className='mt-1 text-[11px] font-bold leading-5 text-slate-600'>{p.cryptoVerificationNote}</p>}
                      <div className='mt-2 flex flex-col gap-2 sm:flex-row'>
                        <Input dir='ltr' value={usdtHashes[p.id] ?? p.cryptoTxHash ?? ''} onChange={(e) => setUsdtHashes((prev) => ({ ...prev, [p.id]: e.target.value }))} placeholder='رقم عملية Binance Pay أو TX Hash' className='font-mono text-xs' />
                        <Button size='sm' disabled={verifyingUsdt === p.id} onClick={() => submitUsdtProof(p)} className='bg-blue-700 font-black text-white hover:bg-blue-800'>
                          {verifyingUsdt === p.id ? <Loader2 className='ml-1 h-3.5 w-3.5 animate-spin' /> : null}
                          إرسال الإثبات
                        </Button>
                      </div>
                    </div>
                  )}
                  {!trainerPaymentClosed && p.status === 'UNPAID' && ['DIRECT_PAYMENT', 'BANK_TRANSFER', 'USDT', 'CASH'].includes(String(p.method || '').toUpperCase()) && (
                    <div
                      data-proof-panel
                      tabIndex={selectedProof ? -1 : undefined}
                      role={selectedProof ? 'group' : undefined}
                      aria-label={selectedProof ? `إثبات الدفع للفاتورة ${p.invoiceNo} · ${p.description}` : undefined}
                      className='mt-3 rounded-xl border border-emerald-100 bg-emerald-50 p-3 text-[11px] font-bold text-emerald-900 focus:outline-2 focus:outline-emerald-700'
                    >
                      <div className='flex flex-wrap items-center justify-between gap-2'>
                        <span>إثباتات الدفع المرفوعة: {p.proofs?.length || 0}</span>
                        {p.proofs?.[0] ? <Badge className='bg-white text-emerald-700 hover:bg-white'>{review?.label || p.proofs[0].status}</Badge> : null}
                      </div>
                      {review && <p className='mt-1'>{review.detail}</p>}
                      {review?.status === 'REJECTED' && p.proofs?.[0]?.adminNote &&
                        <p className='mt-1 break-words text-rose-800'>سبب الرفض · {p.proofs[0].adminNote}</p>}
                      {campusCounter && !review && ['DIRECT_PAYMENT', 'USDT'].includes(p.method || '') &&
                        <Button type='button' variant='outline' onClick={() => { setMethod(p.method === 'USDT' ? 'USDT' : 'DIRECT_PAYMENT'); setPayTarget(p) }}>عرض تعليمات الدفع</Button>}
                      {p.proofs?.[0] ? (
                        <div className='mt-1 space-y-1 text-emerald-800'>
                          <p>آخر ملف: {p.proofs[0].fileName}</p>
                          {(p.proofs[0].fileUrl || p.proofs[0].downloadUrl) && (
                            <a href={p.proofs[0].fileUrl || p.proofs[0].downloadUrl || '#'} target='_blank' rel='noopener noreferrer' className='inline-flex rounded-lg border border-emerald-200 bg-white px-2 py-1 text-[10px] font-black text-emerald-700 hover:bg-emerald-50'>تحميل الإيصال</a>
                          )}
                        </div>
                      ) : <p className='mt-1 text-emerald-800'>ارفع صورة أو PDF لإثبات التحويل حتى تراجعه الإدارة داخل الفاتورة.</p>}
                      <div className='mt-2 space-y-2'>
                        <Input
                          type='number'
                          inputMode='decimal'
                          min='0.01'
                          step='0.01'
                          value={transferAmounts[p.id] ?? String(p.amount)}
                          onChange={(event) => setTransferAmounts((prev) => ({ ...prev, [p.id]: event.target.value }))}
                          placeholder='المبلغ المحوّل ($)'
                          className='bg-white text-[11px]'
                        />
                        <Input
                          type='file'
                          accept='image/jpeg,image/png,image/webp,image/heic,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain'
                          disabled={uploadingProof !== null}
                          onChange={(event) => {
                            const file = event.currentTarget.files?.[0]
                            event.currentTarget.value = ''
                            if (campusCounter) {
                              if (file) setProofDrafts(prev => ({ ...prev, [p.id]: file }))
                            } else void uploadPaymentProof(p, file)
                          }}
                          className='bg-white text-[11px]'
                        />
                        {campusCounter && proofDrafts[p.id] && <div className='rounded-lg border bg-white p-2'>
                          <p className='break-all'>الملف المحدد: {proofDrafts[p.id].name} · الفاتورة {p.invoiceNo}</p>
                          <p>المبلغ المحوّل: {transferAmounts[p.id] ?? String(p.amount)}$</p>
                          <Button type='button' size='sm' disabled={uploadingProof !== null} onClick={() => void uploadPaymentProof(p, proofDrafts[p.id])}>تأكيد وإرسال الإثبات</Button>
                          <Button type='button' size='sm' variant='outline' disabled={uploadingProof !== null} onClick={() => setProofDrafts(prev => { const next = { ...prev }; delete next[p.id]; return next })}>إلغاء الإثبات</Button>
                        </div>}
                        {uploadingProof === p.id ? <p className='mt-1 flex items-center gap-1 text-emerald-700'><Loader2 className='h-3 w-3 animate-spin' /> جاري رفع إثبات الدفع...</p> : null}
                      </div>
                    </div>
                  )}
                  {!trainerPaymentClosed && p.status === 'UNPAID' && (p.waiverCodes?.[0] || ['REQUESTED', 'VERIFIED'].includes(String(p.waiverStatus || ''))) && (
                    <div className='mt-3 rounded-xl border border-blue-100 bg-blue-50 p-3 text-[11px] font-bold text-blue-950'>
                      <div className='flex flex-wrap items-center justify-between gap-2'>
                        <span>لديك كود إعفاء من الإدارة؟</span>
                        {p.waiverCodes?.[0] ? <Badge className='bg-white text-blue-700 hover:bg-white'>{p.waiverCodes[0].status === 'VERIFIED' ? 'تم التحقق — بانتظار الاعتماد' : p.waiverCodes[0].status}</Badge> : null}
                      </div>
                      <div className='mt-2 flex flex-col gap-2 sm:flex-row'>
                        <Input data-waiver-code-input='1' dir='ltr' value={waiverCodes[p.id] || ''} onChange={(e) => setWaiverCodes((prev) => ({ ...prev, [p.id]: e.target.value.toUpperCase() }))} placeholder='AACT-WV-XXXX-XXXX-XXXX-XXXXXXXX' className='bg-white font-mono text-xs' />
                        <Button size='sm' disabled={verifyingWaiver === p.id} onClick={() => submitWaiverCode(p)} className='bg-blue-700 font-black text-white hover:bg-blue-800'>
                          {verifyingWaiver === p.id ? <Loader2 className='ml-1 h-3.5 w-3.5 animate-spin' /> : null}
                          تحقق من الكود
                        </Button>
                      </div>
                      {p.waiverStatus === 'VERIFIED' ? <p className='mt-1 text-blue-800'>تم التحقق من الكود. بانتظار اعتماد الإدارة النهائي.</p> : null}
                    </div>
                  )}
                </div>
                <div className='flex w-full flex-wrap items-center justify-between gap-2 sm:w-auto sm:justify-end'>
                  <span className='text-lg font-black text-[#0f2b46]'><PaymentAmount value={p.amount} currency={p.currency} /></span>
                  <Button type='button' size='sm' variant='outline' disabled={pdfBusy === p.id} onClick={() => openInvoicePdf(p)} className='border-[#c9a227]/40 font-bold text-[#a8841a]'>
                    {pdfBusy === p.id ? <Loader2 className='ml-1 h-3.5 w-3.5 animate-spin' /> : <FileText className='ml-1 h-3.5 w-3.5' />}
                    PDF
                  </Button>
                  {p.status === 'PAID' ? (
                    <Button size='sm' variant='outline' onClick={() => setReceipt({ payment: p })} className='border-emerald-200 font-bold text-emerald-700'><ReceiptText className='ml-1 h-3.5 w-3.5' /> الإيصال</Button>
                  ) : p.status === 'WAIVED' ? (
                    <Badge className='bg-blue-100 text-blue-700 hover:bg-blue-100'><CheckCircle2 className='ml-1 h-3 w-3' /> معفاة من الإدارة</Badge>
                  ) : trainerPaymentClosed ? (
                    <Badge variant='outline'>الطلب مغلق</Badge>
                  ) : review ? (
                    <Badge variant='outline'>{review.label}</Badge>
                  ) : p.method === 'DIRECT_PAYMENT' ? (
                    <Badge className='bg-amber-100 text-amber-700 hover:bg-amber-100'><Clock3 className='ml-1 h-3 w-3' /> بانتظار تأكيد الإدارة</Badge>
                  ) : p.method === 'USDT' ? (
                    <Badge className='bg-blue-100 text-blue-700 hover:bg-blue-100'><Clock3 className='ml-1 h-3 w-3' /> بانتظار إثبات USDT</Badge>
                  ) : (
                    <Button size='sm' onClick={() => openPaymentDialog(p)} className='bg-[#c9a227] font-extrabold text-[#0f2b46] hover:bg-[#e0b83a]'><CreditCard className='ml-1 h-3.5 w-3.5' /> ادفع الآن</Button>
                  )}
                </div>
              </CardContent>
            </Card>
            )
          })}
        </div>
      )}

      <Dialog open={!!payTarget} onOpenChange={(v) => !v && setPayTarget(null)}>
        <DialogContent className='max-h-[92dvh] max-w-md overflow-y-auto' dir='rtl'>
          <DialogHeader>
            <DialogTitle className='flex items-center justify-between gap-2 font-black text-[#0f2b46]'>
              <span className='flex items-center gap-2'><Banknote className='h-5 w-5 text-[#c9a227]' /> إتمام الدفع</span>
              <Badge className={['DIRECT_PAYMENT', 'USDT'].includes(method) || payMode === 'LIVE' ? 'bg-emerald-100 text-emerald-700' : payConfig?.sandboxAllowed ? 'bg-amber-100 text-amber-700' : 'bg-red-100 text-red-700'}>{campusCounter && !payConfig?.methods?.some(m => m.id === method && m.enabled) ? 'غير متاح' : ['DIRECT_PAYMENT', 'USDT'].includes(method) ? 'دفع يدوي فعال' : payMode === 'LIVE' ? 'دفع حقيقي' : payConfig?.sandboxAllowed ? 'تجريبي' : 'غير مفعل'}</Badge>
            </DialogTitle>
            <DialogDescription>{payTarget?.description} — المبلغ <strong className='text-[#a8841a]'>{payTarget?.amount}$</strong></DialogDescription>
          </DialogHeader>
          <div className='space-y-4'>
            <div className='space-y-2'>
              <Label>اختر طريقة الدفع</Label>
              <Select value={method} onValueChange={setMethod}>
                <SelectTrigger className='w-full'><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(visiblePaymentMethods(payConfig?.methods).length || campusCounter ? visiblePaymentMethods(payConfig?.methods) : [{ id: 'DIRECT_PAYMENT', label: 'دفع مباشر — تواصل مع الإدارة', enabled: true, configured: true, kind: 'manual' as const }]).map((m) => (
                    <SelectItem key={m.id} value={m.id} disabled={!m.enabled}>
                      <span className='flex w-full items-center justify-between gap-2'>
                        <span>{m.label}</span>
                        {!m.enabled && <span className='rounded-full bg-amber-100 px-2 py-0.5 text-[9px] font-black text-amber-700'>جاري التجهيز</span>}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {payConfig?.methods?.find((m) => m.id === method && !m.enabled)?.reason && <p className='rounded-lg bg-amber-50 px-3 py-2 text-[10px] font-bold text-amber-700'>{payConfig.methods.find((m) => m.id === method)?.reason}</p>}
            </div>
            <div className='rounded-xl border border-slate-100 bg-slate-50 p-3 text-[11px] leading-relaxed text-slate-500'><Info className='mb-1 h-3.5 w-3.5 text-[#c9a227]' /> الدفع اليدوي لا يخصم تلقائياً؛ في USDT أدخل Hash التحويل بعد الدفع ليتم التحقق آلياً إن كانت الشبكة مدعومة، ثم تؤكد الإدارة السداد.</div>
            {method === 'DIRECT_PAYMENT' && (
              <div className='rounded-xl border border-amber-100 bg-amber-50 p-3 text-[11px] font-bold leading-6 text-amber-900'>
                <p className='font-black'>تعليمات الدفع المباشر</p>
                <ol className='mt-1 list-decimal space-y-1 pr-4'>
                  <li>تواصل مع الإدارة على الأرقام الرسمية التالية لتحديد طريقة الدفع المناسبة لك:</li>
                </ol>
                {((payConfig?.contact?.whatsapps?.length || payConfig?.contact?.phones?.length)) ? (
                  <div className='mt-2 flex flex-wrap gap-2'>
                    {(payConfig?.contact?.whatsapps || []).map((num) => (
                      <a key={`wa-${num}`} href={`https://wa.me/${num.replace(/\D/g, '')}`} target='_blank' rel='noreferrer' className='rounded-full bg-emerald-600 px-3 py-1.5 text-[11px] font-black text-white'>
                        واتساب <span dir='ltr'>{num}</span>
                      </a>
                    ))}
                    {(payConfig?.contact?.phones || []).map((num) => (
                      <a key={`tel-${num}`} href={`tel:${num.replace(/[^\d+]/g, '')}`} className='rounded-full bg-white px-3 py-1.5 text-[11px] font-black text-amber-900 ring-1 ring-amber-200'>
                        اتصال <span dir='ltr'>{num}</span>
                      </a>
                    ))}
                  </div>
                ) : (
                  <p className='mt-1 text-[10px] text-amber-800'>أرقام التواصل الرسمية ظاهرة في أسفل موقع الأكاديمية.</p>
                )}
                <ol className='mt-2 list-decimal space-y-1 pr-4' start={2}>
                  <li>عند الدفع استخدم رقم الفاتورة كمرجع: <span className='font-mono' dir='ltr'>{payTarget?.invoiceNo}</span> — وادفع المبلغ الظاهر في الفاتورة فقط.</li>
                  <li>بعد الدفع، ارفع صورة وصل الدفع من بطاقة الفاتورة في القائمة بالأسفل، وستعتمد الإدارة السداد بعد مراجعة الوصل ومطابقة المبلغ.</li>
                </ol>
              </div>
            )}
            {method === 'BANK_TRANSFER' && (
              <div className='rounded-xl border border-amber-100 bg-amber-50 p-3 text-[11px] font-bold leading-6 text-amber-900'>
                <p className='font-black'>تعليمات الدفع اليدوي</p>
                <ol className='mt-1 list-decimal space-y-1 pr-4'>
                  <li>استخدم رقم الفاتورة كمرجع للدفع: <span className='font-mono' dir='ltr'>{payTarget?.invoiceNo}</span></li>
                  <li>حوّل المبلغ الظاهر في الفاتورة فقط، ثم احتفظ بصورة الإيصال أو رقم العملية.</li>
                  <li>بعد اختيار الدفع اليدوي ستظهر بطاقة الفاتورة في القائمة وبداخلها خانة رفع إثبات الدفع.</li>
                  <li>ترفع الإدارة حالة الفاتورة إلى مسددة بعد مراجعة الإيصال ومطابقة المبلغ.</li>
                </ol>
                <p className='mt-2 text-[10px] text-amber-800'>إذا احتجت بيانات الحساب أو وسيلة التحويل، تواصل مع الإدارة عبر أرقام التواصل الرسمية قبل الدفع.</p>
              </div>
            )}
            {method === 'USDT' && payConfig?.usdt && (
              <div className='space-y-3 rounded-xl border border-blue-100 bg-blue-50 p-3 text-[11px] font-bold leading-relaxed text-blue-950'>
                <div>
                  <p className='text-sm font-black text-blue-950'>تعليمات الدفع عبر USDT / Binance Pay</p>
                  <p className='mt-1 text-blue-900'>ادفع مبلغ الفاتورة نفسه بالدولار USDT، ثم بعد إتمام العملية أدخل رقم العملية أو TX Hash في بطاقة الفاتورة ليتم تأكيدها من الإدارة.</p>
                  <div className='mt-2 flex flex-wrap gap-2'>
                    {payConfig.usdt.binanceDownloadUrl && <a href={payConfig.usdt.binanceDownloadUrl} target='_blank' rel='noreferrer' className='rounded-full bg-white px-3 py-1 text-[10px] font-black text-blue-700 underline'>تحميل تطبيق Binance</a>}
                    {payConfig.usdt.binancePayWebUrl && <a href={payConfig.usdt.binancePayWebUrl} target='_blank' rel='noreferrer' className='rounded-full bg-white px-3 py-1 text-[10px] font-black text-blue-700 underline'>الدفع من موقع Binance</a>}
                    {payConfig.usdt.binancePayGuideUrl && <a href={payConfig.usdt.binancePayGuideUrl} target='_blank' rel='noreferrer' className='rounded-full bg-white px-3 py-1 text-[10px] font-black text-blue-700 underline'>شرح Binance Pay</a>}
                  </div>
                </div>
                <div className='grid grid-cols-2 gap-2'>
                  <Button type='button' variant={usdtInstructionMode === 'QR' ? 'default' : 'outline'} onClick={() => setUsdtInstructionMode('QR')} className={usdtInstructionMode === 'QR' ? 'bg-blue-700 text-white hover:bg-blue-800' : 'border-blue-200 text-blue-700'}>الدفع باستخدام QR</Button>
                  <Button type='button' variant={usdtInstructionMode === 'USER' ? 'default' : 'outline'} onClick={() => setUsdtInstructionMode('USER')} className={usdtInstructionMode === 'USER' ? 'bg-blue-700 text-white hover:bg-blue-800' : 'border-blue-200 text-blue-700'}>الدفع باستخدام اليوزر</Button>
                </div>
                {usdtInstructionMode === 'QR' ? (
                  <div className='rounded-2xl border border-blue-100 bg-white p-3 text-center'>
                    {payConfig.usdt.binancePayQrImageUrl ? (
                      <img src={payConfig.usdt.binancePayQrImageUrl} alt='Binance Pay QR' className='mx-auto max-h-80 rounded-xl object-contain' />
                    ) : (
                      <p className='text-blue-700'>لم يتم ضبط صورة QR بعد. استخدم خيار اليوزر أو راجع الإدارة.</p>
                    )}
                    <p className='mt-2 text-[10px] text-slate-500'>افتح تطبيق Binance ثم Pay/Scan وامسح الرمز.</p>
                  </div>
                ) : (
                  <div className='rounded-2xl border border-blue-100 bg-white p-3'>
                    <p className='text-[10px] text-slate-500'>أرسل USDT من Binance Pay إلى هذا المستخدم:</p>
                    <div className='mt-2 flex items-center justify-between gap-2 rounded-xl bg-slate-50 p-3'>
                      <span className='min-w-0 break-all font-mono text-base font-black text-[#0f2b46]' dir='ltr'>{payConfig.usdt.binancePayUserId || 'غير مضبوط'}</span>
                      {payConfig.usdt.binancePayUserId && <Button type='button' size='sm' variant='outline' onClick={() => copyText(payConfig.usdt?.binancePayUserId || '', 'Binance Pay User ID')} className='shrink-0 border-blue-200 text-blue-700'>نسخ</Button>}
                    </div>
                    <p className='mt-2 text-[10px] text-slate-500'>يمكن الدفع من التطبيق أو من موقع Binance عبر Pay/Send ثم إدخال Binance ID إذا كان الخيار متاحاً لحسابك وبلدك.</p>
                  </div>
                )}
                {payConfig.usdt.walletAddress && <p>عنوان المحفظة البديل: <span className='break-all font-mono' dir='ltr'>{payConfig.usdt.walletAddress}</span></p>}
                {payConfig.usdt.instructions && <p className='text-blue-800'>{payConfig.usdt.instructions}</p>}
              </div>
            )}
            {campusCounter && !payConfig?.methods?.length && <p role="status">لم تتوفر تعليمات دفع مفعّلة. أعد فتح الفاتورة أو راجع المالية.</p>}
            <Button onClick={pay} disabled={paying || (campusCounter && !payConfig?.methods?.some(m => m.id === method && m.enabled))} className='w-full bg-[#c9a227] font-extrabold text-[#0f2b46] hover:bg-[#e0b83a]'>
              {paying ? <Loader2 className='ml-2 h-4 w-4 animate-spin' /> : <Landmark className='ml-2 h-4 w-4' />}
              {method === 'DIRECT_PAYMENT' ? 'اختيار الدفع المباشر وإبلاغ الإدارة' : method === 'USDT' ? 'تسجيل اختيار USDT وإبلاغ الإدارة' : `ادفع ${payTarget?.amount}$ الآن`}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!receipt} onOpenChange={(v) => !v && setReceipt(null)}>
        <DialogContent className='max-w-md' dir='rtl'>
          <DialogHeader><DialogTitle className='flex items-center gap-2 font-black text-[#0f2b46]'><ReceiptText className='h-5 w-5 text-emerald-600' /> إيصال دفع</DialogTitle></DialogHeader>
          {receipt && <div className='space-y-3 rounded-xl border border-emerald-100 bg-emerald-50/40 p-4 text-sm'><div className='flex items-center justify-between'><span className='font-bold text-slate-500'>رقم الإيصال</span><span className='font-mono font-black text-[#0f2b46]' dir='ltr'>{receipt.payment.receiptNo}</span></div><div className='flex items-center justify-between'><span className='font-bold text-slate-500'>الفاتورة</span><span dir='ltr'>{receipt.payment.invoiceNo}</span></div><div className='flex items-center justify-between'><span className='font-bold text-slate-500'>المبلغ</span><span className='font-black text-emerald-700'><PaymentAmount value={receipt.payment.amount} currency={receipt.payment.currency} /></span></div><Button type='button' variant='outline' disabled={pdfBusy === receipt.payment.id} onClick={() => openInvoicePdf(receipt.payment)} className='w-full border-emerald-200 font-bold text-emerald-700'>{pdfBusy === receipt.payment.id ? <Loader2 className='ml-1.5 h-4 w-4 animate-spin' /> : <Printer className='ml-1.5 h-4 w-4' />} طباعة / حفظ PDF</Button></div>}
        </DialogContent>
      </Dialog>
    </div>
  )
}

export function ThesisTab() {
  return <StudentThesisTab />
}

export function CertificatesTab() {
  const { toast } = useToast()
  const [certs, setCerts] = useState<CertificateData[]>([])
  const [review,setReview]=useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [selected, setSelected] = useState<CertificateData | null>(null)
  const [pdfBusy, setPdfBusy] = useState<string | null>(null)
  useEffect(() => {
    api<{ certificates: CertificateData[]; pendingReview?:string[] }>('/api/certificates').then((d) => {
      setCerts(Array.isArray(d.certificates) ? d.certificates : [])
      setReview(d.pendingReview||[])
    }).catch(() => setCerts([])).finally(() => setLoading(false))
  }, [])
  if (loading) return <div className='flex h-40 items-center justify-center'><Loader2 className='h-8 w-8 animate-spin text-[#c9a227]' /></div>
  return (
    <div className='space-y-3'>
      {review.length>0&&<div role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
        <b>سجل تخرّج بانتظار التحقق</b>
        {review.map((reason,i)=><p key={i}>{reason}</p>)}
        <a href="/dashboard?tab=messages" className="underline">مراسلة الإدارة لمراجعة السجل</a>
      </div>}
      {certs.length === 0 && !review.length ? <Card className='border-[#0f2b46]/10'><CardContent className='p-8 text-center text-sm text-slate-400'>لا توجد شهادات صادرة بعد</CardContent></Card> : certs.map((c: any) => <Card key={c.id || c.serial} className='border-[#0f2b46]/10'><CardContent className='flex flex-wrap items-center justify-between gap-3 p-4'><div><p className='font-black text-[#0f2b46]'>{c.title || c.programTitle || 'شهادة'}</p><p className='text-xs text-slate-500' dir='ltr'>{c.serial}</p></div><div className='flex flex-wrap gap-2'><Button type='button' size='sm' variant='outline' disabled={pdfBusy === (c.serial || c.id)} onClick={async () => { const key = c.serial || c.id; setPdfBusy(key); await openAuthenticatedPdf(`/api/pdf/certificates/${encodeURIComponent(key)}`, `${key}.pdf`, (message) => toast({ title: 'تعذر فتح PDF الشهادة', description: message, variant: 'destructive' })); setPdfBusy(null) }} className='border-[#c9a227]/40 font-bold text-[#a8841a]'>{pdfBusy === (c.serial || c.id) ? <Loader2 className='ml-1 h-4 w-4 animate-spin' /> : <FileText className='ml-1 h-4 w-4' />} PDF</Button><Button size='sm' variant='outline' onClick={() => setSelected(c)} className='font-bold'><Award className='ml-1 h-4 w-4' /> عرض</Button></div></CardContent></Card>)}
      <CertificateDialog certificate={selected} open={!!selected} onClose={() => setSelected(null)} />
    </div>
  )
}

interface TranscriptData {
  student?: { name?: string; email?: string; reference?: string | null }
  programs?: Array<any>
  summary?: { programsCount?: number; averageScore?: number | null; passedExams?: number; totalExams?: number }
}

export function TranscriptTab() {
  const [data, setData] = useState<TranscriptData | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [pdfBusy, setPdfBusy] = useState<string | null>(null)
  const [pdfFailure,setPdfFailure]=useState<{enrollmentId:string;message:string}|null>(null)
  async function openTranscriptPdf(programId:string,enrollmentId:string){
    setPdfBusy(enrollmentId)
    setPdfFailure(null)
    const showError=(message:string)=>setPdfFailure({enrollmentId,message})
    try{
      await openAuthenticatedPdf(`/api/pdf/transcript?programId=${encodeURIComponent(programId)}&enrollmentId=${encodeURIComponent(enrollmentId)}`,`AACT-TRANSCRIPT-${enrollmentId}.pdf`,showError)
    }catch{
      // A popup can be refused before the PDF request starts. Keep the
      // error visible in the actual transcript frame, not only a toast.
      showError('تعذر فتح ملف PDF. أعد المحاولة.')
    }finally{setPdfBusy(null)}
  }
  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams(window.location.search)
    const scope = parseOptionalProgramScope(params)
    const enrollment = parseOptionalRecordScope(params,'enrollmentId')
    const query=new URLSearchParams()
    if(scope.kind==='program')query.set('programId',scope.programId)
    if(enrollment.kind==='record')query.set('enrollmentId',enrollment.id)
    const endpoint = '/api/transcript' + (query.size?'?'+query.toString():'')
    const load = scope.kind === 'invalid'||enrollment.kind==='invalid'
      ? Promise.reject(new Error('Invalid programme scope'))
      : api<TranscriptData>(endpoint, { signal: controller.signal })
    load.then(d => {
      if (!controller.signal.aborted) setData(d)
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true)
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [])
  if (loading) return <div className='flex h-40 items-center justify-center'><Loader2 className='h-8 w-8 animate-spin text-[#c9a227]' /></div>
  if (failed) return <p role="status" className="p-6 text-sm">تعذّر فتح السجل الأكاديمي للنطاق المطلوب. ارجع للخدمة واختر البرنامج من جديد.</p>
  return (
    <Card className='border-[#0f2b46]/10 bg-white'>
      <CardContent className='p-6'>
        <div className='flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4'>
          <div>
            <h3 className='text-lg font-black text-[#0f2b46]'>السجل الأكاديمي</h3>
            <p className='text-xs text-slate-500'>{data?.student?.name || 'الطالب'}{data?.student?.reference ? ` — ${data.student.reference}` : ''}</p>
          </div>
          <div className='flex items-center gap-2'>
            <Badge className='bg-[#f7edd0] text-[#0f2b46] hover:bg-[#f7edd0]'>{data?.summary?.programsCount || data?.programs?.length || 0} برنامج</Badge>
            <ScrollText className='h-7 w-7 text-[#c9a227]' />
          </div>
        </div>
        {!data?.programs?.length ? (
          <p className='p-8 text-center text-sm text-slate-400'>لا توجد برامج مكتملة في السجل بعد</p>
        ) : (
          <div className='mt-4 grid gap-4'>
            {data.programs.map((p, i) => {
              const grade=transcriptGradeFromRecord(p)
              return <div key={p.enrollmentId || p.id || i} className='rounded-2xl border border-slate-100 bg-slate-50 p-4'>
                <div className='flex flex-wrap items-start justify-between gap-2'>
                  <div>
                    <p className='font-black text-[#0f2b46]'>{p.title || p.programTitle || 'برنامج'}</p>
                    <p className='mt-1 text-[11px] font-bold text-slate-500'>الحالة: {p.status || '—'}{p.certificateNo ? ` — شهادة ${p.certificateNo}` : ''}</p>
                  </div>
                  <div className='flex flex-wrap items-center gap-2'>
                    {p.enrollmentId && p.programId ? (
                      <Button type='button' size='sm' variant='outline' disabled={pdfBusy!==null} onClick={()=>void openTranscriptPdf(p.programId,p.enrollmentId)} className='border-[#c9a227]/40 font-bold text-[#a8841a]'>
                        {pdfBusy === p.enrollmentId ? <Loader2 className='ml-1 h-3.5 w-3.5 animate-spin' /> : <FileText className='ml-1 h-3.5 w-3.5' />}
                        PDF
                      </Button>
                    ) : null}
                    <Badge className={grade.score !== null ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100' : 'bg-amber-100 text-amber-700 hover:bg-amber-100'}>
                      الدرجة النهائية: {grade.score !== null ? `${grade.score}%` : grade.status==='unavailable' ? 'تعذّر التحقق' : 'قيد الاكتمال'}
                    </Badge>
                  </div>
                </div>
                {pdfFailure&&pdfFailure.enrollmentId===p.enrollmentId&&<div role='alert' className='mt-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800'>
                  <p className='font-bold'>تعذر فتح PDF السجل الأكاديمي</p>
                  <p>{pdfFailure.message}</p>
                </div>}
              </div>
            })}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const root = process.cwd()
const sourcePath = path.join(root, 'src/components/aact/AdminExtras.tsx')
const source = fs.readFileSync(sourcePath, 'utf8')

const financeStart = source.indexOf('export function AdminFinanceTab()')
const certMarker = '// ============ إدارة الشهادات ============'
const certStart = source.indexOf(certMarker)
expect(financeStart).toBeGreaterThan(-1)
expect(certStart).toBeGreaterThan(financeStart)
const financeBlock = source.slice(financeStart, certStart)
const certificatesAndAfter = source.slice(certStart)

const required = (text: string, needle: string) => {
  expect(text.includes(needle), `Missing required text: ${needle}`).toBe(true)
}

const functionBody = (name: string) => {
  const marker = `const ${name}`
  const start = financeBlock.indexOf(marker)
  expect(start, `Missing function: ${name}`).toBeGreaterThan(-1)
  const firstBrace = financeBlock.indexOf('{', start)
  expect(firstBrace, `Missing body for: ${name}`).toBeGreaterThan(start)
  let depth = 0
  for (let i = firstBrace; i < financeBlock.length; i += 1) {
    const char = financeBlock[i]
    if (char === '{') depth += 1
    if (char === '}') {
      depth -= 1
      if (depth === 0) return financeBlock.slice(start, i + 1)
    }
  }
  throw new Error(`Unclosed body for: ${name}`)
}

const requireAll = (text: string, needles: string[]) => {
  for (const needle of needles) required(text, needle)
}

describe('AdminFinanceTab workspace organization', () => {
  test('keeps AdminExtras TSX parseable through supported TypeScript API', () => {
    const result = ts.transpileModule(source, {
      fileName: sourcePath,
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      reportDiagnostics: true,
    })
    const errors = (result.diagnostics || []).filter((d) => d.category === ts.DiagnosticCategory.Error)
    expect(errors).toEqual([])
  })

  test('confines finance workspace state before certificates', () => {
    required(financeBlock, "const [openFinanceSection, setOpenFinanceSection] = useState<'payments' | 'reports' | 'grants' | null>('payments')")
    required(financeBlock, 'const toggleFinanceSection =')
    required(financeBlock, "setOpenFinanceSection((current) => (current === section ? null : section))")
    required(financeBlock, "window.scrollTo({ top: y, behavior: 'auto' })")
    expect(certificatesAndAfter.includes('openFinanceSection')).toBe(false)
    expect(certificatesAndAfter.includes('finance-section-')).toBe(false)
  })

  test('renders three isolated visual workspaces without changing behavior on open', () => {
    required(financeBlock, 'aria-label="مساحات عمل المالية والفواتير"')
    required(financeBlock, "['payments', 'الفواتير والإثباتات والإعفاءات'")
    required(financeBlock, "['grants', 'تنظيم المنح'")
    required(financeBlock, "['reports', 'التقارير والتحليلات'")
    required(financeBlock, 'type="button"')
    required(financeBlock, 'aria-expanded={active}')
    required(financeBlock, 'aria-controls={`finance-section-${value}`}')
    required(financeBlock, 'onClick={() => toggleFinanceSection(value)}')
    expect(financeBlock.includes('setOpenFinanceSection(value); load')).toBe(false)
    expect(financeBlock.includes('setOpenFinanceSection(value); api')).toBe(false)
  })

  test('keeps organized grant issuance off until the server migration gate is ready', () => {
    required(financeBlock, 'setGrantOrganizationReady(response.ready === true)')
    required(financeBlock, 'setGrantOrganizationReady(false)')
    required(financeBlock, 'disabled={grantSaving || !grantOrganizationReady}')
    required(financeBlock, 'if (grantOrganizationReady && !p.admission)')
    required(financeBlock, "if (grantOrganizationReady && p.admission && ['APPLICATION_FEE'")
    expect(financeBlock.includes('grantOrganizationReady && grantPolicies.length > 0')).toBe(false)
    required(financeBlock, 'تنظيم المنح والحملات قيد التحصين')
    required(financeBlock, 'إعادة إرسال تحقق')
    required(financeBlock, 'تأكيد وصول المبلغ')
  })

  test('admin grant form captures campaign windows and scoped seat limits without local financial calculations', () => {
    requireAll(financeBlock, [
      'id="grant-starts-at"',
      'id="grant-ends-at"',
      '<GrantDateTimeField id="grant-starts-at"',
      '<GrantDateTimeField id="grant-ends-at"',
      'new Date(grantForm.startsAt).toISOString()',
      'new Date(grantForm.endsAt).toISOString()',
      'grantForm.seatLimits[program.id]',
      "aria-label={'عدد مقاعد منحة ' + program.titleAr}",
      'seatLimits: {}',
    ])
    expect(financeBlock.includes("grantOrganizationReady && grantPolicies.length > 0")).toBe(false)
    required(financeBlock, "if (grantOrganizationReady && p.admission && ['APPLICATION_FEE'")
  })

  test('grant management sends versioned updates and confirmed deletion, not local financial writes', () => {
    requireAll(financeBlock, [
      "action: 'UPDATE_POLICY'",
      "action: 'TOGGLE_POLICY'",
      "expectedUpdatedAt: grantEdit.updatedAt",
      "expectedUpdatedAt: policy.updatedAt",
      "active: !policy.active",
      "metadataOnly: grantFinancialLocked",
      "disabled={grantFinancialLocked || grantSaving}",
      "policy.canDelete !== true",
      "method: 'DELETE'",
      "confirmAction({ title: 'حذف تعريف المنحة؟'",
    ])
    required(financeBlock, 'حفظ تعديلات المنحة')
    required(financeBlock, 'إلغاء التعديل')
  })

  test('keeps all three workspaces mounted and only hides their wrappers', () => {
    required(financeBlock, 'id="finance-section-reports"')
    required(financeBlock, 'id="finance-section-payments"')
    required(financeBlock, 'id="finance-section-grants"')
    required(financeBlock, "hidden={openFinanceSection !== 'reports'}")
    required(financeBlock, "hidden={openFinanceSection !== 'payments'}")
    required(financeBlock, "hidden={openFinanceSection !== 'grants'}")
    expect(financeBlock.includes("openFinanceSection === 'reports' &&")).toBe(false)
    expect(financeBlock.includes("openFinanceSection === 'payments' &&")).toBe(false)
    expect(financeBlock.includes("openFinanceSection === 'grants' &&")).toBe(false)
  })

  test('keeps finance KPI and warning content visible outside workspaces', () => {
    const switcherIndex = financeBlock.indexOf('aria-label="مساحات عمل المالية والفواتير"')
    for (const text of ['إجمالي المحصّل', 'مستحق غير مسدد', 'فواتير مسددة', 'شهادات صادرة (طلبات)', 'طلبات دفع مباشر بانتظار تأكيد وصول المبلغ']) {
      const index = financeBlock.indexOf(text)
      expect(index).toBeGreaterThan(-1)
      expect(index).toBeLessThan(switcherIndex)
    }
  })

  test('keeps report cards in the reports workspace', () => {
    const reportsIndex = financeBlock.indexOf('id="finance-section-reports"')
    const paymentsIndex = financeBlock.indexOf('id="finance-section-payments"')
    for (const text of ['معدلات القبول', 'الإيرادات حسب الدولة', 'أداء الوكلاء']) {
      const index = financeBlock.indexOf(text)
      expect(index).toBeGreaterThan(reportsIndex)
      expect(index).toBeLessThan(paymentsIndex)
    }
  })

  test('keeps invoices, proofs, waivers, and pager in the payments workspace', () => {
    const paymentsIndex = financeBlock.indexOf('id="finance-section-payments"')
    for (const text of [
      'AdminListToolbar',
      'كل الفواتير والإيصالات',
      'إثباتات الدفع',
      'قبول الإثبات',
      'رفض بسبب',
      'تأكيد وصول المبلغ',
      'إعادة إرسال تحقق',
      'إلغاء المنحة عن الطالب',
      'اعتماد الإعفاء',
      'تطبيق الإعفاء على البرنامج',
      'AdminPager',
    ]) {
      expect(financeBlock.indexOf(text, paymentsIndex)).toBeGreaterThan(paymentsIndex)
    }
  })

  test('keeps load and query effects unchanged at contract level', () => {
    required(financeBlock, 'const load = () => { invalidatePaymentScope(); setPaymentRefresh((v) => v + 1) }')
    required(financeBlock, "api<{ payments: PaymentRow[]; totals: any; total: number }>(`/api/admin/payments?${params.toString()}`)")
    required(financeBlock, "api<Report>('/api/admin/reports')")
    required(financeBlock, 'const params = new URLSearchParams({ page: String(paymentPage), pageSize: String(paymentPageSize), status: paymentStatusFilter })')
    required(financeBlock, "if (paymentSearch.trim()) params.set('search', paymentSearch.trim())")
  })

  test('keeps protected finance action body contracts', () => {
    requireAll(functionBody('confirm'), [
      "await submitAdminPaymentConfirmationOnce(fetch, { id: payment.id, approvalReference, approvalNote })",
      'approvalReference = trimmed',
      'approvalNote = trimmed',
      'hasPendingProof',
      'hasAcceptedProof',
      'evidenceSufficient',
      'savedReference.length >= 3',
      'savedNote.length >= 6',
      'تأكيد سداد بدليل إداري',
      "toast({ title: 'تم التأكيد'",
      'load()',
    ])

    requireAll(functionBody('reviewPaymentProof'), [
      "await api(`/api/admin/payments/proofs/${encodeURIComponent(proof.id)}`, { method: 'PATCH', body: JSON.stringify({ action, reason }) })",
      "await api(`/api/admin/payments/proofs/${encodeURIComponent(proof.id)}`, { method: 'PATCH', body: JSON.stringify({ action: 'ACCEPT', confirmUnderpayment: true }) })",
      "toast({ title: action === 'ACCEPT' ? 'تم قبول الإثبات' : 'تم رفض الإثبات'",
      "toast({ title: 'تم قبول الإثبات'",
      'load()',
      'setProofReviewBusy(null)',
    ])

    // Transitional bridge (owner decision 2026-11-09): organized issuance
    // requires a saved definition, a server quote, and the dedicated
    // ISSUE_POLICY action — but while the organization is NOT enabled,
    // the legacy generateWaiver path stays available in finance. The
    // legacy buttons must render only inside the not-ready branch, and
    // the server independently refuses legacy creation once enabled
    // (GRANT_POLICY_REQUIRED, pinned in the settlement suite).
    expect(financeBlock.includes('const generateWaiver =')).toBe(true)
    expect(financeBlock.includes('if (!grantOrganizationReady)')).toBe(true)
    expect(financeBlock.includes("generateWaiver(p, 'APPLICATION_FEE')")).toBe(true)
    expect(financeBlock.includes("generateWaiver(p, 'PARTIAL_TUITION')")).toBe(true)
    expect(financeBlock.includes("generateWaiver(p, 'FULL_SCHOLARSHIP')")).toBe(true)
    expect(financeBlock.includes('إصدار المنح الجديدة متاح حصريًا من تنظيم المنح.')).toBe(true)
    requireAll(functionBody('previewOrganizedGrant'), [
      "const policyId = grantSelection[payment.id]",
      "mode: 'quote'",
      "setGrantQuoteDialog({ payment, quote: result.quote })",
    ])
    requireAll(functionBody('issueOrganizedGrant'), [
      "action: 'ISSUE_POLICY'",
      "policyId: quote.policy.id",
      "signature: quote.signature",
      "await copyWaiverCode(payment.id, result.code)",
      "load()",
    ])

    requireAll(functionBody('approveWaiver'), [
      "const decision = await api<{ organizationWarning?: string }>('/api/admin/payments/waivers', {",
      "method: 'PATCH', body: JSON.stringify({ action: 'APPROVE', waiverId: waiver.id })",
      "decision.organizationWarning",
      "تم الاعتماد المالي — مراجعة سجل المنحة مطلوبة",
      "تم اعتماد الإعفاء",
      'load()',
    ])

    requireAll(functionBody('openInvoicePdf'), [
      'window.open',
      'getToken()',
      'fetch(`/api/pdf/invoices/${encodeURIComponent(id)}`',
      'URL.createObjectURL(blob)',
      "toast({ title: 'تعذر فتح PDF الفاتورة'",
      'setPdfBusy(null)',
    ])
  })

  test('cancel scholarship control invokes existing audited reversal without bypassing financial safety', () => {
    requireAll(functionBody('cancelStudentWaiver'), [
      "const approved = waiver.status === 'APPROVED'",
      "confirmAction({",
      "method: 'PATCH'",
      "action: 'CANCEL', waiverId: waiver.id",
      "title: 'لم يتم إلغاء المنحة'",
      "load()",
    ])
    required(financeBlock, "إلغاء المنحة عن الطالب")
    required(financeBlock, "p.status !== 'PAID'")
    required(financeBlock, "['ISSUED', 'VERIFIED', 'APPROVED'].includes(code.status)")
    required(financeBlock, "onClick={() => void cancelStudentWaiver(p, cancellable)}")
  })

  test('keeps payment filters, statuses, purposes, and manual pending shortcut', () => {
    for (const value of ['ALL', 'UNPAID', 'PAID', 'WAIVED', 'MANUAL_PENDING', 'APPLICATION_FEE', 'TUITION', 'TUITION_INSTALLMENT', 'SERVICE_FEE', 'AI_LIVE_CREDIT']) {
      required(financeBlock, `value: '${value}'`)
    }
    for (const purpose of ['APPLICATION_FEE', 'TUITION', 'TUITION_INSTALLMENT', 'ACCREDITATION_APP', 'ACCREDITATION_FEE', 'ACCREDITATION', 'SERVICE_FEE', 'AI_LIVE_CREDIT', 'OTHER']) {
      required(financeBlock, purpose)
    }
    required(financeBlock, "onClick={() => { invalidatePaymentScope(); setPaymentStatusFilter('MANUAL_PENDING'); setPaymentPage(1) }}")
  })
})

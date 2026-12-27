import { describe, expect, test } from 'bun:test'
import {
  admissionFactsToTypedFacts,
  financeFactsToTypedFacts,
  type CampusAdmissionRead,
  type CampusFinanceRead,
  type CampusSemanticPlan,
} from '@/lib/campus-agent'

const financePlan: CampusSemanticPlan = { tools: [{ name: 'finance.invoices' }], excluded: [], strictSource: true }
const admissionPlan: CampusSemanticPlan = { tools: [{ name: 'admissions.status' }], excluded: [], strictSource: true }

describe('finance.invoices disambiguation and truncation safety', () => {
  const twoOpen: Extract<CampusFinanceRead, { status: 'ok' }> = {
    status: 'ok',
    scope: 'account',
    truncated: false,
    invoices: [
      {
        invoiceNo: 'INV-APP-1',
        programId: 'p-1',
        purpose: 'APPLICATION_FEE',
        paymentStatus: 'UNPAID',
        proofStatus: null,
        amountCents: 5000,
        currency: 'USD',
        refundStatus: null,
      },
      {
        invoiceNo: 'INV-TUITION-2',
        programId: 'p-1',
        purpose: 'TUITION',
        paymentStatus: 'UNPAID',
        proofStatus: null,
        amountCents: 45000,
        currency: 'USD',
        refundStatus: null,
      },
    ],
  }

  test('current_invoice clarifies on multiple open invoices and never picks randomly or sums', () => {
    const facts = financeFactsToTypedFacts(twoOpen, financePlan, { field: 'current_invoice' })
    expect(facts).toHaveLength(1)
    expect(facts[0].outcome).toBe('clarify')
    expect(facts[0].value).not.toContain('INV-APP-1')
    expect(facts[0].value).not.toContain('INV-TUITION-2')
    expect(facts[0].value).not.toContain('500')
    expect(facts[0].value).not.toContain('450')
    expect(facts[0].value).not.toContain('50')
  })

  test('purpose selects the exact official invoice without mixing amounts', () => {
    const appFacts = financeFactsToTypedFacts(twoOpen, financePlan, { field: 'current_invoice', purpose: 'application_fee' })
    expect(appFacts).toHaveLength(1)
    expect(appFacts[0].outcome).toBeUndefined()
    expect(appFacts[0].value).toContain('INV-APP-1')
    expect(appFacts[0].value).toContain('50')
    expect(appFacts[0].value).not.toContain('INV-TUITION-2')

    const tuitionFacts = financeFactsToTypedFacts(twoOpen, financePlan, { field: 'current_invoice', purpose: 'tuition' })
    expect(tuitionFacts).toHaveLength(1)
    expect(tuitionFacts[0].value).toContain('INV-TUITION-2')
    expect(tuitionFacts[0].value).toContain('450')
    expect(tuitionFacts[0].value).not.toContain('INV-APP-1')

    const accreditationRead: CampusFinanceRead = {
      status: 'ok',
      scope: 'account',
      truncated: false,
      invoices: [
        {
          invoiceNo: 'INV-ACC-3',
          programId: 'p-1',
          purpose: 'ACCREDITATION_APP',
          paymentStatus: 'UNPAID',
          proofStatus: null,
          amountCents: 12000,
          currency: 'USD',
          refundStatus: null,
        },
        twoOpen.invoices[1],
      ],
    }
    const accFacts = financeFactsToTypedFacts(accreditationRead, financePlan, { field: 'current_invoice', purpose: 'accreditation' })
    expect(accFacts).toHaveLength(1)
    expect(accFacts[0].value).toContain('INV-ACC-3')
    expect(accFacts[0].value).not.toContain('INV-TUITION-2')
  })

  test('current_invoice and payment_status clarify on truncated list, while invoice_overview keeps disclaimer', () => {
    const truncated: CampusFinanceRead = { ...twoOpen, truncated: true, invoices: [twoOpen.invoices[0]] }
    for (const field of ['current_invoice', 'payment_status'] as const) {
      const facts = financeFactsToTypedFacts(truncated, financePlan, { field })
      expect(facts).toHaveLength(1)
      expect(facts[0].outcome).toBe('clarify')
      expect(facts[0].value).not.toContain('INV-APP-1')
    }

    const overview = financeFactsToTypedFacts(truncated, financePlan, { field: 'invoice_overview' })
    expect(overview.length).toBe(2)
    expect(overview[0].value).toContain('INV-APP-1')
    expect(overview[1].value).toContain('أقدم غير ظاهرة')
    expect(overview[1].value).toContain('لا يُجمع')
  })

  test('payment_status clarifies on multiple candidates and never treats pending proof as paid', () => {
    const multiPaidCheck = financeFactsToTypedFacts(twoOpen, financePlan, { field: 'payment_status' })
    expect(multiPaidCheck).toHaveLength(1)
    expect(multiPaidCheck[0].outcome).toBe('clarify')

    const pendingProof: CampusFinanceRead = {
      status: 'ok',
      scope: 'program',
      truncated: false,
      invoices: [
        {
          invoiceNo: 'INV-P-1',
          programId: 'p-1',
          purpose: 'TUITION',
          paymentStatus: 'PENDING',
          proofStatus: 'PENDING',
          amountCents: 30000,
          currency: 'USD',
          refundStatus: null,
        },
      ],
    }
    const facts = financeFactsToTypedFacts(pendingProof, financePlan, { field: 'payment_status', purpose: 'tuition' })
    expect(facts).toHaveLength(1)
    expect(facts[0].value).toContain('ليس سدادًا مؤكدًا')
    expect(facts[0].value).toContain('بانتظار مراجعة الإدارة')
  })
})

describe('admissions.status field separation and multi-application safety', () => {
  const twoApps: Extract<CampusAdmissionRead, { status: 'ok' }> = {
    status: 'ok',
    scope: 'account',
    truncated: false,
    applications: [
      {
        programId: 'p-1',
        programTitle: 'إدارة المشاريع',
        status: 'UNDER_REVIEW',
        studyMode: 'AI_SELF_STUDY',
        documents: { state: 'VERIFIED', missing: [{ type: 'ID', label: 'الهوية' }], replacements: [] },
      },
      {
        programId: 'p-2',
        programTitle: 'القيادة التربوية',
        status: 'ACCEPTED',
        studyMode: 'HUMAN_LECTURER',
        documents: { state: 'VERIFIED', missing: [], replacements: [{ type: 'CERT', label: 'الشهادة' }] },
      },
    ],
  }

  test('single-application fields clarify when multiple applications exist or list is truncated', () => {
    for (const field of ['status', 'documents', 'study_mode'] as const) {
      const multi = admissionFactsToTypedFacts(twoApps, admissionPlan, { field })
      expect(multi).toHaveLength(1)
      expect(multi[0].outcome).toBe('clarify')
      expect(multi[0].value).not.toContain('إدارة المشاريع')
      expect(multi[0].value).not.toContain('القيادة التربوية')

      const truncated = admissionFactsToTypedFacts({ ...twoApps, truncated: true, applications: [twoApps.applications[0]] }, admissionPlan, { field })
      expect(truncated).toHaveLength(1)
      expect(truncated[0].outcome).toBe('clarify')
    }
  })

  test('overview returns all applications while single-application fields return only the requested slice', () => {
    const overview = admissionFactsToTypedFacts(twoApps, admissionPlan, { field: 'overview' })
    expect(overview).toHaveLength(2)
    expect(overview[0].value).toContain('إدارة المشاريع')
    expect(overview[1].value).toContain('القيادة التربوية')

    const single: CampusAdmissionRead = { status: 'ok', scope: 'program', truncated: false, applications: [twoApps.applications[0]] }
    const statusOnly = admissionFactsToTypedFacts(single, admissionPlan, { field: 'status' })
    expect(statusOnly[0].value).toContain('قيد الدراسة')
    expect(statusOnly[0].value).not.toContain('الهوية')
    expect(statusOnly[0].value).not.toContain('الذكاء الاصطناعي')

    const docsOnly = admissionFactsToTypedFacts(single, admissionPlan, { field: 'documents' })
    expect(docsOnly[0].value).toContain('الهوية')
    expect(docsOnly[0].value).not.toContain('الذكاء الاصطناعي')

    const modeOnly = admissionFactsToTypedFacts(single, admissionPlan, { field: 'study_mode' })
    expect(modeOnly[0].value).toContain('الدراسة بالذكاء الاصطناعي')
    expect(modeOnly[0].value).toContain('لا يثبت بدء الدراسة')
  })

  test('missing/unavailable documents are never reported complete', () => {
    const unavailable: CampusAdmissionRead = {
      status: 'ok',
      scope: 'program',
      truncated: false,
      applications: [{ ...twoApps.applications[0], documents: { state: 'UNAVAILABLE' } }],
    }
    const facts = admissionFactsToTypedFacts(unavailable, admissionPlan, { field: 'documents' })
    expect(facts[0].value).toContain('غير متاحة حاليًا')
    expect(facts[0].value).toContain('لا أستطيع تأكيد اكتمالها')

    const notApplicable: CampusAdmissionRead = {
      status: 'ok',
      scope: 'program',
      truncated: false,
      applications: [{ ...twoApps.applications[0], documents: { state: 'NOT_APPLICABLE' } }],
    }
    const naFacts = admissionFactsToTypedFacts(notApplicable, admissionPlan, { field: 'documents' })
    expect(naFacts[0].value).toContain('لا تنطبق على المرحلة الحالية')
  })
})

test('replacement facts describe saved files without saying the request was submitted or accepted', () => {
  const docs = { state:'VERIFIED' as const, missing:[], replacements:[{type:'CV',label:'السيرة'}],
    savedReplacements:[{type:'ID',label:'الهوية'}] }
  const base: CampusAdmissionRead = {status:'ok',scope:'program',truncated:false,applications:[
    {programId:'p1',programTitle:'برنامج اختبار',status:'DOCUMENTS_NEED_REPLACEMENT',studyMode:null,documents:docs},
  ]}
  const partial=admissionFactsToTypedFacts(base,admissionPlan,{field:'documents'})[0].value
  expect(partial).toContain('المستندات المطلوب استبدالها: السيرة')
  expect(partial).toContain('بدائل محفوظة في طلب الاستبدال الحالي (لا تُرفع مجددًا): الهوية')
  expect(partial).not.toContain('المستندات المطلوب استبدالها: الهوية')
  expect(partial).toContain('حفظ الملفات ليس إعادة تقديم الطلب ولا قبولًا إداريًا')
  const full: CampusAdmissionRead={...base,applications:base.applications.map(app=>({...app,documents:{...docs,replacements:[],savedReplacements:[...docs.savedReplacements,...docs.replacements]}}))}
  const status=admissionFactsToTypedFacts(full,admissionPlan,{field:'status'})[0].value
  expect(status).toContain('لا يظهر رفع باقٍ')
  expect(status).toContain('لا يعني ذلك إعادة تقديمه أو قبوله')
  const all=admissionFactsToTypedFacts(full,admissionPlan,{field:'overview'})[0].value
  expect(all).not.toContain('المستندات المطلوب استبدالها:')
  expect(all).toContain('راجع متابعة الطلب الرسمي لاستكماله')
  const unavailable: CampusAdmissionRead={...base,applications:base.applications.map(app=>({...app,documents:{state:'UNAVAILABLE'}}))}
  expect(admissionFactsToTypedFacts(unavailable,admissionPlan,{field:'documents'})[0].value).not.toContain('لا يظهر رفع باقٍ')
})

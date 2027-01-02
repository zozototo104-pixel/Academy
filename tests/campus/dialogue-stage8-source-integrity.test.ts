import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { campusFactsSignature, campusVerifierGuard } from '../../src/lib/campus-source-integrity'
import { classifyCampusProviderFailure } from '../../src/lib/campus-provider-failure'
import { registerCampusSourceGuard, blockedCampusSourcePositions, type CampusSourceGuard } from '../../src/lib/campus-source-guards'
import { locateDecisionSpan, planCampusDialogueTools } from '../../src/lib/campus-dialogue-turn'
import {
  extractExplicitAdmissionReferences,
  extractExplicitCertificateReferences,
  extractExplicitInvoiceReferences,
} from '../../src/lib/campus-explicit-references'
import {
  admissionFactsToTypedFacts,
  certificateFactsToTypedFacts,
  financeFactsToTypedFacts,
} from '../../src/lib/campus-agent'
import { exactSupervisorTarget } from '../../src/lib/supervisor-service-target'
import type { CampusContext } from '../../src/lib/campus-context'
import type { CampusReadBinding } from '../../src/lib/campus-read-binding'
import type { CampusSharedUnderstanding } from '../../src/lib/campus-shared-understanding'

describe('Stage 8 — Source integrity, explicit references, keyword-gate removal, and provider failures', () => {
  test('campusVerifierGuard maps ok, changed, denied, exam_locked, and unavailable without touching sibling clauses', async () => {
    const msgs = {
      denied: 'مرفوض',
      changed: 'تغيّر السجل',
      unavailable: 'تعذّر التحقق',
    }
    expect(await campusVerifierGuard(async () => 'ok', msgs)()).toBeUndefined()
    expect(await campusVerifierGuard(async () => 'changed', msgs)()).toEqual({ outcome: 'unavailable', reason: 'تغيّر السجل' })
    expect(await campusVerifierGuard(async () => 'denied', msgs)()).toEqual({ outcome: 'denied', reason: 'مرفوض' })
    expect(await campusVerifierGuard(async () => 'unavailable', msgs)()).toEqual({ outcome: 'unavailable', reason: 'تعذّر التحقق' })
    const locked = await campusVerifierGuard(async () => 'exam_locked', msgs)()
    expect(locked?.outcome).toBe('denied')
    expect(locked?.reason).toContain('مقفلة أثناء امتحانك')

    const lecture = { tool: 'lectures.schedule', scope: 's' }
    const cert = { tool: 'certificates.status', scope: 's' }
    const clauses = [
      { index: 1, state: 'resolved' as const, operations: [lecture] },
      { index: 2, state: 'resolved' as const, operations: [cert] },
    ]
    const positions = new Map<number, CampusSourceGuard[]>()
    registerCampusSourceGuard(positions, clauses, lecture, campusVerifierGuard(async () => 'changed', msgs))
    registerCampusSourceGuard(positions, clauses, cert, campusVerifierGuard(async () => 'ok', msgs))
    const blocked = await blockedCampusSourcePositions(positions)
    expect([...blocked.keys()]).toEqual([1])
    expect(campusFactsSignature([{ type: 'a', source: 's', value: 'v' }, { type: 'b', source: 's', value: 'x', outcome: 'denied' }])).toBe(
      campusFactsSignature([{ type: 'a', source: 's', value: 'v' }]),
    )
  })

  test('provider failure classification separates rate limit, quota, outage, timeout, and generic error without echoing secrets', () => {
    expect(classifyCampusProviderFailure(Object.assign(new Error('429 Too Many Requests: rate limit per minute'), { status: 429 }))).toBe('provider_rate_limited')
    expect(classifyCampusProviderFailure(new Error('RESOURCE_EXHAUSTED: you exceeded your rpm quota'))).toBe('provider_rate_limited')
    expect(classifyCampusProviderFailure(Object.assign(new Error('Insufficient balance'), { status: 402 }))).toBe('provider_quota')
    expect(classifyCampusProviderFailure(new Error('free-models-per-day quota exceeded'))).toBe('provider_quota')
    expect(classifyCampusProviderFailure(Object.assign(new Error('upstream'), { status: 503 }))).toBe('provider_unavailable')
    expect(classifyCampusProviderFailure(new Error('502 Bad Gateway service unavailable'))).toBe('provider_unavailable')
    expect(classifyCampusProviderFailure(new Error('fetch failed ECONNRESET'))).toBe('provider_unavailable')
    expect(classifyCampusProviderFailure(Object.assign(new Error('x'), { status: 504 }))).toBe('provider_timeout')
    expect(classifyCampusProviderFailure(new Error('CAMPUS_DEADLINE'))).toBe('provider_timeout')
    expect(classifyCampusProviderFailure(new Error('Synthetic provider unavailable'))).toBe('provider_error')
    expect(classifyCampusProviderFailure(new Error('model returned nothing'))).toBe('provider_error')
    expect(classifyCampusProviderFailure(null)).toBe('provider_error')
    expect(classifyCampusProviderFailure(new Error('sk-secret-123 rate limit'))).toBe('provider_rate_limited')
  })

  test('locateDecisionSpan tolerates punctuation, ى/ي, and Arabic/Latin digits while rejecting invented or reordered words', () => {
    const q = 'كم باقي علي من القسط، ومتى محاضرتي القادمه؟ وايش رقم طلبي ٣١٢'
    const a = locateDecisionSpan(q, 'كم باقي علي من القسط', 0)!
    expect(q.slice(a.start, a.end)).toBe('كم باقي علي من القسط')
    const c = locateDecisionSpan(q, 'متي محاضرتي القادمه', a.end)!
    expect(q.slice(c.start, c.end)).toBe('متى محاضرتي القادمه')
    const d = locateDecisionSpan(q, 'وايش رقم طلبي 312', c.end)!
    expect(q.slice(d.start, d.end)).toBe('وايش رقم طلبي ٣١٢')
    expect(locateDecisionSpan('أنا مشغول، ما بدي شي', 'ما بدي، شي', 0)).toBeDefined()
    expect(locateDecisionSpan(q, 'محاضرتي القادمه ومتى', c.end)).toBeUndefined()
    expect(locateDecisionSpan(q, 'جيب لي علامتي', 0)).toBeUndefined()
    expect(locateDecisionSpan(q, 'ا', 0)).toBeUndefined()
  })

  test('explicit invoice, admission, certificate, and supervisor student references never substitute a different owned record', () => {
    expect(extractExplicitInvoiceReferences('شو حالة الفاتورة AACT-INV-2026-0099؟')).toEqual(['AACT-INV-2026-0099'])
    expect(extractExplicitInvoiceReferences('كم مبلغ فاتورة رقم INV-2026-٧٧؟')).toEqual(['INV-2026-77'])
    expect(extractExplicitAdmissionReferences('وين وصل طلبي AACT-2026-1042 مش فاتورة AACT-INV-2026-0001')).toEqual(['AACT-2026-1042'])
    expect(extractExplicitCertificateReferences('تحقق من الشهادة AACT-C-2026-00042')).toEqual(['AACT-C-2026-00042'])

    const finPlan = { tools: [{ name: 'finance.invoices' as const }], excluded: [], strictSource: true }
    const finRead = {
      status: 'ok' as const,
      scope: 'account' as const,
      truncated: false,
      invoices: [
        {
          invoiceNo: 'AACT-INV-2026-0001',
          programId: 'p1',
          programTitle: 'إدارة المشاريع',
          purpose: 'TUITION',
          paymentStatus: 'UNPAID',
          proofStatus: null,
          amountCents: 30000,
          currency: 'USD',
          refundStatus: null,
        },
      ],
    }
    const mismatchedInv = financeFactsToTypedFacts(finRead, finPlan, { field: 'current_invoice', question: 'شو وضع الفاتورة AACT-INV-2026-9999؟' })
    expect(mismatchedInv[0]?.outcome).toBe('empty')
    expect(mismatchedInv[0]?.value).not.toContain('AACT-INV-2026-0001')

    const matchedInv = financeFactsToTypedFacts(finRead, finPlan, { field: 'current_invoice', question: 'شو وضع الفاتورة AACT-INV-2026-0001؟' })
    expect(matchedInv[0]?.value).toContain('AACT-INV-2026-0001')

    const admPlan = { tools: [{ name: 'admissions.status' as const }], excluded: [], strictSource: true }
    const admRead = {
      status: 'ok' as const,
      scope: 'account' as const,
      truncated: false,
      applications: [
        {
          reference: 'AACT-2026-1001',
          programId: 'p1',
          programTitle: 'إدارة المشاريع',
          status: 'UNDER_REVIEW',
          studyMode: 'HUMAN_LECTURER' as const,
          documents: { state: 'NOT_APPLICABLE' as const },
        },
      ],
    }
    const mismatchedAdm = admissionFactsToTypedFacts(admRead, admPlan, { field: 'status', question: 'شو صار بالطلب AACT-2026-9999؟' })
    expect(mismatchedAdm[0]?.outcome).toBe('empty')
    expect(mismatchedAdm[0]?.value).not.toContain('إدارة المشاريع')

    const matchedAdm = admissionFactsToTypedFacts(admRead, admPlan, { field: 'status', question: 'شو صار بالطلب AACT-2026-1001؟' })
    expect(matchedAdm[0]?.value).toContain('إدارة المشاريع')

    const certPlan = { tools: [{ name: 'certificates.status' as const }], excluded: [], strictSource: true }
    const emptyCertRead = {
      status: 'ok' as const,
      scope: 'account' as const,
      truncated: false,
      certificates: [],
      pending: [],
    }
    const mismatchedCert = certificateFactsToTypedFacts(emptyCertRead, certPlan, { question: 'وين الشهادة AACT-C-2026-99999؟' })
    expect(mismatchedCert[0]?.outcome).toBe('empty')
    expect(mismatchedCert[0]?.value).toContain('AACT-C-2026-99999')

    // Supervisor explicit reference mismatch must fail closed even when the name matches
    const candidates = [
      { studentId: 's1', programId: 'p1', admissionId: 'a1', fullName: 'أحمد علي', reference: 'AACT-2026-1001', programTitle: 'إدارة المشاريع' },
    ]
    expect(exactSupervisorTarget('افتح ملف أحمد علي', candidates)).toEqual(candidates[0])
    expect(exactSupervisorTarget('افتح ملف أحمد علي رقم AACT-2026-9999', candidates)).toBeNull()
    expect(exactSupervisorTarget('افتح ملف أحمد علي رقم AACT-2026-1001', candidates)).toEqual(candidates[0])
  })

  test('model-directed dialect admin openPrograms and unfiltered library topic queries are not stopped by legacy keyword gates', () => {
    const adminContext: CampusContext = { role: 'ADMIN', name: 'مدير', programs: [], cards: [], staffFacts: {} }
    const adminBinding: CampusReadBinding = { actorId: 'adm-1', role: 'ADMIN', publicProgramIds: [], enrolled: [], admissions: [], certificates: [] }
    const adminUnderstanding: CampusSharedUnderstanding = {
      mode: 'tools',
      selections: new Map(),
      fields: new Map(),
      blocked: new Map(),
      clauseDecisions: [
        { index: 1, text: 'قديش برنامج فاتح وشغال حاليا؟', service: 'admin.transactions', field: 'openPrograms', scope: 'account' },
      ],
    }
    const adminPlan = planCampusDialogueTools(
      { desk: 'administration', question: 'قديش برنامج فاتح وشغال حاليا؟' },
      adminContext,
      adminBinding,
      Date.now() + 10_000,
      undefined,
      adminUnderstanding,
    )
    expect(adminPlan && !adminPlan.overflow).toBe(true)
    if (adminPlan && !adminPlan.overflow) {
      expect(adminPlan.clauses[0]?.state).toBe('resolved')
      expect(adminPlan.clauses[0]?.operations[0]?.tool).toBe('admin.transactions')
      adminPlan.registry.dispose()
    }

    const studentContext: CampusContext = { role: 'STUDENT', name: 'طالب', programs: [{ id: 'p1', title: 'الإدارة التربوية', state: 'active', supervisor: null }], cards: [], staffFacts: {} }
    const studentBinding: CampusReadBinding = {
      actorId: 'stu-1',
      role: 'STUDENT',
      publicProgramIds: ['p1'],
      enrolled: [{ programId: 'p1', enrollmentId: 'e1' }],
      admissions: [{ programId: 'p1', admissionId: 'a1' }],
      certificates: [],
    }
    const libUnderstanding: CampusSharedUnderstanding = {
      mode: 'tools',
      selections: new Map(),
      fields: new Map(),
      blocked: new Map(),
      clauseDecisions: [
        {
          index: 1,
          text: 'ابحث بالمكتبة عن شرح برنامج التحليل المالي',
          service: 'library.explain',
          scope: 'account',
          libraryParameters: { service: 'library.explain', kind: 'all', topic: 'التحليل المالي', programmeFilter: 'none' },
        },
      ],
    }
    const libPlan = planCampusDialogueTools(
      { desk: 'reception', question: 'ابحث بالمكتبة عن شرح برنامج التحليل المالي' },
      studentContext,
      studentBinding,
      Date.now() + 10_000,
      undefined,
      libUnderstanding,
    )
    expect(libPlan && !libPlan.overflow).toBe(true)
    if (libPlan && !libPlan.overflow) {
      expect(libPlan.clauses[0]?.state).toBe('resolved')
      expect(libPlan.clauses[0]?.operations[0]?.tool).toBe('library.explain')
      libPlan.registry.dispose()
    }
  })

  test('library authorized body-content search, empty-body excerpt honesty, and mid-flight publication withdrawal work end-to-end', () => {
    const run = spawnSync(
      'bun',
      [
        '-e',
        `
        import assert from 'node:assert/strict'
        import { mock } from 'bun:test'
        import { materialKey, textEdition } from './src/lib/campus-materials.ts'

        const now = Date.now()
        let compStartedAt = null
        let unitFlagMode = 'read'
        let unitSummary = 'تشرح هذه الوحدة مصفوفة SWOT لتحليل نقاط القوة والضعف في المشاريع.'
        let paid = true
        let changeBodyAfterSearch = false
        let textReads = 0

        const makeUnitEdition = () => textEdition({ title: 'الوحدة الثالثة', summary: unitSummary, content: '[]', objectives: null })
        const emptyBodyEdition = textEdition({ title: 'وحدة بدون محتوى', summary: '', content: '[]', objectives: null })
        const staleUnitEdition = textEdition({ title: 'وحدة قديمة', summary: 'نسخة أصلية', content: '[]', objectives: null })
        const shared = { title: 'مقدمة عامة', summary: 'تساعد الحوكمة في تنظيم أعمال المنشأة ومراجعة قراراتها.', content: '[]', objectives: null }
        const members = { title: 'حوكمة الموارد', summary: 'حوكمة الموارد تتضمن إدارة الموارد وتخصيصها.', content: '[]', objectives: null }

        mock.module('@/lib/campus-access', () => ({
          accessUser: async () => ({ id: 'u1', email: 'u1@test.local', role: 'STUDENT', status: 'ACTIVE', emailVerifiedAt: new Date() }),
          allowed: async () => paid,
          libraryAllowedForUser: async () => paid,
        }))
        mock.module('@/lib/db', () => ({
          db: {
            examAttempt: { findFirst: async () => null },
            programExamAttempt: { findMany: async () => [] },
            comprehensiveExamAttempt: {
              findMany: async () =>
                compStartedAt
                  ? [{ startedAt: compStartedAt, questionSnapshot: JSON.stringify({ questions: [1], durationMin: 30 }), exam: { durationMin: 30 } }]
                  : [],
            },
            setting: {
              findMany: async () => [
                ...(unitFlagMode !== 'private' ? [{ key: materialKey('unit', 'u-swot'), value: unitFlagMode + ':' + makeUnitEdition() }] : []),
                { key: materialKey('unit', 'u-empty'), value: 'read:' + emptyBodyEdition },
                { key: materialKey('unit', 'u-stale'), value: 'read:' + staleUnitEdition },
                { key: materialKey('unit', 'u-shared'), value: 'read:' + textEdition(shared) },
                { key: materialKey('unit', 'u-members'), value: 'members:' + textEdition(members) },
              ],
            },
            book: { findMany: async () => [] },
            programStudyGuide: { findMany: async () => [] },
            unit: {
              findMany: async (args) => {
                const all = [
                  { id: 'u-swot', programId: 'p1', title: 'الوحدة الثالثة', semester: 1, summary: unitSummary, content: '[]', objectives: null, program: { titleAr: 'إدارة المشاريع' } },
                  { id: 'u-empty', programId: 'p1', title: 'وحدة بدون محتوى', semester: 1, summary: '', content: '[]', objectives: null, program: { titleAr: 'إدارة المشاريع' } },
                  { id: 'u-stale', programId: 'p1', title: 'وحدة قديمة', semester: 1, summary: 'تحتوي مصفوفة SWOT بعد التعديل غير المرخص', content: '[]', objectives: null, program: { titleAr: 'إدارة المشاريع' } },
                  { id: 'u-shared', programId: 'p1', semester: 1, ...shared, program: { titleAr: 'إدارة المشاريع' } },
                  { id: 'u-members', programId: 'p1', semester: 1, ...members, program: { titleAr: 'إدارة المشاريع' } },
                ]
                if (!args.select?.title) return all.map(u => ({ id: u.id, programId: u.programId }))
                const ids = args.where?.id?.in ?? all.map(u => u.id)
                let rows = all.filter(u => ids.includes(u.id))
                if (args.where?.OR) {
                  rows = rows.filter(u => args.where.OR.some(filter => {
                    const term = filter.title?.contains ?? filter.program?.titleAr?.contains
                    return term && (filter.title ? u.title : u.program.titleAr).toLowerCase().includes(term.toLowerCase())
                  }))
                }
                if (args.select?.content) {
                  textReads++
                  if (changeBodyAfterSearch && textReads > 1) rows = rows.map(u =>
                    u.id === 'u-swot' ? { ...u, summary: 'نص تغير دون إذن النشر' } : u)
                }
                return rows.map(row => Object.fromEntries(Object.entries(row).filter(([key]) => args.select[key])))
              },
            },
          },
        }))

        const { readCampusLibraryFacts, verifyCampusLibraryRead, hasActiveCampusExamLock } = await import('./src/lib/campus-library-facts.ts')

        // 1. Body-content search finds authorized SWOT unit even though title is 'الوحدة الثالثة',
        //    and NEVER leaks stale-edition unit 'u-stale'.
        const swotRead = await readCampusLibraryFacts({ query: 'مصفوفة SWOT', kind: 'unit', mode: 'explain' })
        assert.equal(swotRead.status, 'ok')
        assert.deepEqual(swotRead.items.map(i => i.title), ['الوحدة الثالثة'])
        assert.ok(swotRead.items[0].excerpts && swotRead.items[0].excerpts[0].includes('SWOT'))

        // A metadata miss can still find a readable current edition by body,
        // without returning excerpts; the body-derived hit must be verified.
        const searchRead = await readCampusLibraryFacts({ query: 'مصفوفة SWOT', kind: 'unit', mode: 'search' })
        assert.equal(searchRead.status, 'ok')
        assert.deepEqual(searchRead.items.map(i => i.title), ['الوحدة الثالثة'])
        assert.equal(searchRead.items[0].excerpts, undefined)
        changeBodyAfterSearch = true
        textReads = 0
        assert.deepEqual(await readCampusLibraryFacts({ query: 'مصفوفة SWOT', kind: 'unit', mode: 'search' }), { status: 'not_accessible' })
        changeBodyAfterSearch = false

        // Shared words do not establish support for a distinct multiword
        // concept. And an explicit inaccessible title must not start a
        // fallback scan of other bodies, even if those bodies are public.
        paid = false
        const weakMatch = await readCampusLibraryFacts({ query: 'مصفوفة الحوكمة', kind: 'unit', mode: 'explain' })
        assert.equal(weakMatch.status, 'ok')
        assert.equal(weakMatch.items.length, 0)
        textReads = 0
        const blockedTitle = await readCampusLibraryFacts({ query: 'حوكمة الموارد', kind: 'unit', mode: 'explain' })
        assert.equal(blockedTitle.status, 'ok')
        assert.equal(blockedTitle.items.length, 1)
        assert.equal(blockedTitle.items[0].title, members.title)
        assert.equal(blockedTitle.items[0].readable, false)
        assert.equal(blockedTitle.items[0].excerpts, undefined)
        assert.equal(textReads, 0, 'exact restricted title does not authorize reading unrelated bodies')
        paid = true

        // 2. Empty-body unit matching by title must NOT fabricate an excerpt from its bare title.
        const emptyRead = await readCampusLibraryFacts({ query: 'بدون محتوى', kind: 'unit', mode: 'explain' })
        assert.equal(emptyRead.status, 'ok')
        assert.equal(emptyRead.items[0]?.title, 'وحدة بدون محتوى')
        assert.deepEqual(emptyRead.items[0]?.excerpts, [])

        // 3. Mid-flight publication withdrawal causes verifyCampusLibraryRead to return 'changed'.
        const snap = JSON.stringify(swotRead.items)
        assert.equal(await verifyCampusLibraryRead(snap, { query: 'مصفوفة SWOT', kind: 'unit', mode: 'explain' }), 'ok')
        unitFlagMode = 'private'
        assert.equal(await verifyCampusLibraryRead(snap, { query: 'مصفوفة SWOT', kind: 'unit', mode: 'explain' }), 'changed')
        unitFlagMode = 'read'

        // 4. Comprehensive exam lock holds inside the 15s official submission grace and unlocks after it.
        const user = { id: 'u1', email: 'u1@test.local', role: 'STUDENT', emailVerifiedAt: new Date() }
        compStartedAt = new Date(Date.now() - (30 * 60_000 + 5_000)) // 5s into 15s grace
        assert.equal(await hasActiveCampusExamLock(user), true)
        assert.equal(await verifyCampusLibraryRead(snap, { query: 'مصفوفة SWOT', kind: 'unit', mode: 'explain' }), 'exam_locked')
        compStartedAt = new Date(Date.now() - (30 * 60_000 + 25_000)) // past 15s grace
        assert.equal(await hasActiveCampusExamLock(user), false)
        `,
      ],
      { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] },
    )
    if (run.status !== 0) throw new Error(run.stderr.toString() || run.stdout.toString())
  })
})

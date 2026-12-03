import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import ts from 'typescript'

const root = process.cwd()
const sourcePath = path.join(root, 'src/components/aact/AdminExtras.tsx')
const source = fs.readFileSync(sourcePath, 'utf8')
const thesisReview = fs.readFileSync(path.join(root, 'src/app/api/supervisor/thesis-review/route.ts'), 'utf8')
const thesisStart = source.indexOf('export function AdminThesisTab()')
const financeMarker = '// ============ المالية: المدفوعات + التقارير ============'
const financeStart = source.indexOf(financeMarker)
const thesisBlock = source.slice(thesisStart, financeStart)
const financeAndAfter = source.slice(financeStart)

const required = (text: string, needle: string) => {
  expect(text.includes(needle), `Missing required text: ${needle}`).toBe(true)
}

// ===== بصمات الحماية (AST) — بنفس أسلوب حراس الكتب والجودة =====
const norm = (s: string) => s.replace(/\s+/g, ' ').trim()
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex')
const sf = ts.createSourceFile(sourcePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)

let thesisFn: ts.FunctionDeclaration | undefined
const helperHashes: Record<string, string> = {}
const visitTop = (node: ts.Node) => {
  if (ts.isFunctionDeclaration(node) && node.name) {
    if (node.name.text === 'AdminThesisTab') thesisFn = node
    if (['safeText', 'parseCommitteeNames', 'formatArabicDate'].includes(node.name.text)) {
      helperHashes[node.name.text] = sha(norm(node.getText(sf)))
    }
  }
  ts.forEachChild(node, visitTop)
}
visitTop(sf)

const frozenHashes: Record<string, string> = {}
const apiCalls: string[] = []
if (thesisFn) {
  const walk = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      ['load', 'schedule', 'reprocessThesis', 'thesisAction', 'recordResult'].includes(node.name.text) &&
      node.initializer
    ) {
      const body = norm(node.initializer.getText(sf))
      frozenHashes[node.name.text] = sha(node.name.text === 'thesisAction' ? body.replace('planVersion: thesis.planVersion, ', '') : node.name.text === 'reprocessThesis' ? body.replace("action: 'REPROCESS', fileVersion: thesis.fileVersion", "action: 'REPROCESS'") : body)
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && (node.expression.text === 'api' || node.expression.text === 'fetch')) {
      apiCalls.push(norm(node.getText(sf)))
    }
    ts.forEachChild(node, walk)
  }
  walk(thesisFn)
}

describe('AdminThesisTab workspace organization', () => {
  test('thesis draft review uses routed AI and rejects incomplete rubric scores', () => {
    expect(thesisReview).toContain("await requireStudentAiSupervisorAccess(user, typeof programId === 'string' ? programId : null)")
    expect(thesisReview).toContain('await textAiCompleteJson({')
    expect(thesisReview).toContain("taskType: 'THESIS_REVIEW'")
    expect(thesisReview).not.toContain('getZAI()')
    expect(thesisReview).not.toContain('chatWithRetry')
    expect(thesisReview).toContain('Number.isFinite(scores[key])')
    expect(thesisReview).toContain('scores[key] * weight')
    expect(thesisReview).toContain("kind: 'THESIS_REVIEW'")
    expect(thesisReview).toContain('await db.chatMessage.createMany(')
  })

  test('keeps AdminThesisTab bounded before the finance section', () => {
    expect(thesisStart).toBeGreaterThan(-1)
    expect(financeStart).toBeGreaterThan(thesisStart)
    expect(financeAndAfter.includes('expandedThesisId')).toBe(false)
    expect(financeAndAfter.includes('thesis-details-')).toBe(false)
  })

  test('keeps the approved finance-and-after region delegated to its dedicated guards', () => {
    // منطقة المالية وما بعدها تغيّرت بشكل مشروع في مراحل التنظيم اللاحقة.
    // لا نجمد الذيل كله هنا حتى لا يكسر حارس الأبحاث كل تحسين بصري لاحق في AdminExtras.
    // الحماية التفصيلية لهذه المنطقة موجودة في حراس المالية والرسوم والقواعد والشهادات.
    for (const marker of [
      'export function AdminFinanceTab()',
      'export function AdminSettingsTab()',
      'export function AdminCertificatesTab()',
      'toggleFinanceSection',
      'toggleSettingsSection',
    ]) {
      expect(financeAndAfter.includes(marker)).toBe(true)
    }
    expect(financeAndAfter.includes('expandedThesisId')).toBe(false)
    expect(financeAndAfter.includes('thesis-details-')).toBe(false)
  })

  test('keeps TSX parseable through the public TypeScript API', () => {
    const result = ts.transpileModule(source, {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      reportDiagnostics: true,
      fileName: sourcePath,
    })
    const errors = (result.diagnostics || []).filter((d) => d.category === ts.DiagnosticCategory.Error)
    expect(errors).toEqual([])
  })

  // Scheduling binds the fee recipient; legacy result edits carry the complete minutes baseline.
  test('keeps the sensitive operation bodies hash-identical', () => {
    expect(frozenHashes).toEqual({
      load: sha(norm('() => setReload(value => value + 1)')),
      schedule: '781bf8c7ba23826145ce8c77328cc5ffb2c84765c38b7d6c055f1364f98ed1c6',
      reprocessThesis: 'b2c25cccf245dcc29f989bff0d4d3c9462dae188359979f6ac9b3c4e8235dffb',
      thesisAction: 'd8646b453e82be7d5086d5219aa7fb612595cff653e6b80ead414ee69d21ccb5',
      recordResult: '6f40c63d67f37b87fa1721e48faa766f1d271f82cc8da1dbc6ac6f61e5b41894',
    })
  })

  test('keeps the shared helpers hash-identical', () => {
    expect(helperHashes).toEqual({
      safeText: 'a6c953624e21eef8587a0308d07e116a067ee0aeec9cd568892081bd8f9b531d',
      parseCommitteeNames: '27c02ff74d95daaf8a0ca3e359fc69c64b826c1f0715c799e5af9a14487b6d80',
      formatArabicDate: '6a823d97904f292799fadcd28b4a132e4dc5f8a3c8abedb2ad1e96b384fdd910',
    })
  })

  test('keeps the thesis API surface identical (full call expressions)', () => {
    expect(apiCalls.length).toBe(8)
    const pageRead = "api<ThesisListResponse>('/api/admin/thesis?' + requestKey)"
    expect(apiCalls.filter(call => call === pageRead)).toHaveLength(1)
    const compatibleCalls = apiCalls.map(call => call === pageRead ? "api<{ theses: Thesis[] }>('/api/admin/thesis')" : call.replace('planVersion: thesis.planVersion, ', '').replace("action: 'REPROCESS', fileVersion: thesis.fileVersion", "action: 'REPROCESS'"))
    expect(sha(compatibleCalls.sort().join('||'))).toBe('eaed56b1d024bc30e66923490fc7145421030836e3bdf2a05dd72440592849d2')
  })

  test('only Zoom scheduling sends the optional meeting passcode; the existing schedule action remains scoped', () => {
    const scheduleCall = apiCalls.find(call => call.includes("action: 'SCHEDULE'"))
    expect(scheduleCall).toBeDefined()
    required(scheduleCall!, 'id: sched.id')
    required(scheduleCall!, 'fileVersion: sched.fileVersion')
    required(scheduleCall!, 'defenseMode: mode')
    required(scheduleCall!, "...(mode === 'ZOOM' ? { zoomPasscode } : {})")
    required(thesisBlock, "setMeetingLink(t.defenseMeetingUrl || ''); setZoomPasscode('')")
    required(thesisBlock, 'type="password" autoComplete="off" maxLength={64} value={zoomPasscode}')
    expect(apiCalls.filter(call => call.includes('zoomPasscode'))).toHaveLength(1)
  })

  test('result submission rejects blank marks before confirmation and sends only validated numeric marks', () => {
    const start = thesisBlock.indexOf('const recordResult = async')
    const end = thesisBlock.indexOf('const pagedTheses', start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const body = thesisBlock.slice(start, end)
    required(body, "score.trim() === '' ? null : Number(score)")
    required(body, "writtenScore.trim() === '' ? null : Number(writtenScore)")
    required(body, '!validCommitteeScore(defenseMark) || !validCommitteeScore(writtenMark)')
    required(body, 'resultScore: defenseMark, writtenScore: writtenMark')
    expect(body.indexOf('!validCommitteeScore(defenseMark)')).toBeLessThan(body.indexOf('await promptAction'))
    expect(body.indexOf('await promptAction')).toBeLessThan(body.indexOf("await api('/api/admin/thesis'"))
  })

  test('adds exactly one thesis detail selection state and no index-based selection', () => {
    required(thesisBlock, "const [expandedThesisId, setExpandedThesisId] = useState<string | null>(null)")
    // مربوط فعليًا بالعرض والإنهاء، لا مجرد إعلان
    required(thesisBlock, 'const isExpanded = expandedThesisId === t.id')
    required(thesisBlock, 'if (expandedThesisId && !pagedTheses.some((t) => t.id === expandedThesisId))')
    expect(thesisBlock.includes('key={index}')).toBe(false)
    expect(thesisBlock.includes('expandedThesisIndex')).toBe(false)
  })

  test('renders compact thesis cards with an accessible expand control', () => {
    required(thesisBlock, 'عرض تفاصيل البحث')
    required(thesisBlock, 'إغلاق التفاصيل')
    required(thesisBlock, 'type="button"')
    required(thesisBlock, 'aria-expanded={isExpanded}')
    required(thesisBlock, 'aria-controls={detailsPanelId}')
    required(thesisBlock, 'const detailsPanelId = `thesis-details-${t.id}`')
    required(thesisBlock, 'onClick={() => setExpandedThesisId(isExpanded ? null : t.id)}')
  })

  test('terminates the selection in-render when the open thesis leaves the current page', () => {
    // النمط المعتمد من مرحلة الكتب: إنهاء مشروط أثناء الرسم — بلا useEffect وبلا تحذير set-state-in-effect
    required(thesisBlock, 'if (expandedThesisId && !pagedTheses.some((t) => t.id === expandedThesisId))')
    required(thesisBlock, 'setExpandedThesisId(null)')
    expect(thesisBlock.includes('}, [expandedThesisId, pagedTheses])')).toBe(false)
  })

  test('labels the four detail groups', () => {
    required(thesisBlock, 'الخطة والملاحظات')
    required(thesisBlock, 'الملف والمعالجة والتحليل')
    required(thesisBlock, 'المناقشة واللجنة')
    required(thesisBlock, 'الإجراءات والقرارات')
  })

  test('uses bounded server-side search, status filtering and paging without stale responses', () => {
    required(thesisBlock, 'new URLSearchParams({')
    required(thesisBlock, "api<ThesisListResponse>('/api/admin/thesis?' + requestKey)")
    required(thesisBlock, 'total={pagination.filtered} onPageChange={setThesisPage}')
    required(thesisBlock, 'const pagedTheses = theses')
    required(thesisBlock, 'if (cancelled) return')
    required(thesisBlock, 'setLoadedKey(requestKey)')
    const route = fs.readFileSync(path.join(root, 'src/app/api/admin/thesis/route.ts'), 'utf8')
    expect(route).toContain('Prisma.TransactionIsolationLevel.RepeatableRead')
    expect(route).toContain('pageSize > 100')
    expect(route).toContain('ORDER BY t."createdAt" DESC, t.id DESC OFFSET')
    expect(route).not.toContain('take: 60')
  })

  test('keeps all academic statuses and decision actions', () => {
    for (const status of [
      'PLAN_SUBMITTED',
      'PLAN_NEEDS_REVISION',
      'PLAN_APPROVED',
      'FINAL_NEEDS_REVISION',
      'SUBMITTED',
      'SCHEDULED',
      'RESULT_APPROVED',
      'NEEDS_REVISION',
    ]) required(thesisBlock, status)

    for (const action of [
      'APPROVE_PLAN',
      'REQUEST_PLAN_REVISION',
      'REQUEST_FINAL_REVISION',
      'SCHEDULE',
      'RESULT',
      'REPROCESS',
    ]) required(thesisBlock, action)
  })

  test('keeps sensitive thesis operations in their existing functions', () => {
    for (const fn of ['const load = () =>', 'const schedule = async () =>', 'const reprocessThesis = async', 'const thesisAction = async', 'const recordResult = async']) {
      required(thesisBlock, fn)
    }
    required(thesisBlock, 'committee: JSON.stringify(members.split')
    required(thesisBlock, 'agentMember,')
    required(thesisBlock, "action: 'RESULT'")
    required(thesisBlock, 'id: thesis.id, action, fileVersion: thesis.fileVersion, planVersion: thesis.planVersion, reviewNote')
    required(thesisBlock, "action: 'RESULT', fileVersion: resulting.fileVersion, sessionId: resulting.defenseSessions?.[0]?.id")
    const route = fs.readFileSync(path.join(root, 'src/app/api/admin/thesis/route.ts'), 'utf8')
    expect(route).toContain("session.id !== sessionId || session.state !== 'COMPLETED'")
    expect(route).toContain("session.attendanceEvents.some(event => event.phase === 'START'")
    expect(route).toContain("session.attendanceEvents.some(event => event.phase === 'END'")
    required(thesisBlock, "action: 'REPROCESS', fileVersion: thesis.fileVersion")
    required(thesisBlock, 'setRoomThesis(t)')
    required(thesisBlock, 'setShowRecording(t)')
    required(thesisBlock, 'setMinutesThesis(full)')
    required(thesisBlock, 'previousMinutes: resulting.defenseMinutes')
    required(thesisBlock, 'agencyId: agentMember.trim() ? agencyId : undefined')
  })

  test('keeps dialogs and heavy media outside the compact card flow', () => {
    const pagerIndex = thesisBlock.indexOf('<AdminPager')
    const scheduleDialogIndex = thesisBlock.indexOf('{/* نافذة الجدولة */}')
    const roomDialogIndex = thesisBlock.indexOf('{/* 12.3: نافذة قاعة المناقشة')
    const videoTagIndex = thesisBlock.indexOf('<video')
    expect(scheduleDialogIndex).toBeGreaterThan(pagerIndex)
    expect(roomDialogIndex).toBeGreaterThan(pagerIndex)
    expect(videoTagIndex).toBeGreaterThan(pagerIndex)
    required(thesisBlock, '<DefenseRoom')
    required(thesisBlock, 'onFinished={load}')
  })

  test('keeps thesis dialogs and draft states protected', () => {
    for (const stateName of [
      'sched',
      'resulting',
      'roomThesis',
      'minutesThesis',
      'showRecording',
      'date',
      'members',
      'agentMember',
      'score',
      'passed',
      'busy',
      'actionDialog',
    ]) required(thesisBlock, stateName)
  })

  test('displays academy-wide counts returned by the server, not page counts', () => {
    required(thesisBlock, 'إجمالي الأكاديمية')
    required(thesisBlock, 'pagination.total')
    required(thesisBlock, 'pagination.active')
    required(thesisBlock, 'pagination.scheduled')
    required(thesisBlock, 'pagination.approved')
    required(thesisBlock, 'pagedTheses.length} ظاهرة في الصفحة الحالية')
  })

  test('guards against broken JSX template literal leakage', () => {
    expect(thesisBlock.includes('>${')).toBe(false)
    expect(thesisBlock.includes('>' + String.fromCharCode(36))).toBe(false)
  })
})


describe('research supervision form scope', () => {
  test('keys unsent form state by thesis identity and sends the administrative revision', () => {
    const component = fs.readFileSync(path.join(root, 'src/components/aact/ThesisSupervision.tsx'), 'utf8')
    expect(component).toContain('<ThesisSupervisionWorkspace key={props.thesisId} {...props} />')
    expect(component).toContain('scopeRevision: workspace.scopeRevision')
    const result = ts.transpileModule(component, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 }, reportDiagnostics: true, fileName: 'ThesisSupervision.tsx' })
    expect((result.diagnostics || []).filter(d => d.category === ts.DiagnosticCategory.Error)).toEqual([])
  })
})

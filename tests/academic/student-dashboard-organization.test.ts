import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const root = process.cwd()
const sourcePath = path.join(root, 'src/components/aact/DashboardView.tsx')
const source = fs.readFileSync(sourcePath, 'utf8')

const required = (text: string, needle: string) => {
  expect(text.includes(needle), `Missing required text: ${needle}`).toBe(true)
}

const functionBody = (name: string) => {
  const marker = `const ${name}`
  const start = source.indexOf(marker)
  expect(start, `Missing function: ${name}`).toBeGreaterThan(-1)
  const firstBrace = source.indexOf('{', start)
  expect(firstBrace, `Missing body for: ${name}`).toBeGreaterThan(start)
  let depth = 0
  for (let i = firstBrace; i < source.length; i += 1) {
    const char = source[i]
    if (char === '{') depth += 1
    if (char === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`Unclosed body for: ${name}`)
}

const requireAll = (text: string, needles: string[]) => {
  for (const needle of needles) required(text, needle)
}

describe('student dashboard visual organization', () => {
  test('keeps DashboardView TSX parseable through the supported TypeScript API', () => {
    const result = ts.transpileModule(source, {
      fileName: sourcePath,
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      reportDiagnostics: true,
    })
    const errors = (result.diagnostics || []).filter((d) => d.category === ts.DiagnosticCategory.Error)
    expect(errors).toEqual([])
  })

  test('certificate promise requires completed status even when a renewed ACTIVE enrollment retains its score', () => {
    const tree = ts.createSourceFile(sourcePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const conditions: string[] = []
    function visit(node: ts.Node) {
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && node.right.getText(tree).includes('رقم الشهادة سيصدر تلقائياً') && ts.isParenthesizedExpression(node.right)) conditions.push(node.left.getText(tree))
      ts.forEachChild(node, visit)
    }
    visit(tree)
    expect(conditions).toEqual(["active.status === 'COMPLETED' && active.finalScore != null"])
    const evaluate = new Function('active', 'return ' + conditions[0])
    expect(evaluate({ status: 'ACTIVE', finalScore: 73 })).toBe(false)
    expect(evaluate({ status: 'COMPLETED', finalScore: 73 })).toBe(true)
    expect(evaluate({ status: 'COMPLETED', finalScore: null })).toBe(false)
  })

  test('keeps every original dashboard tab content mounted', () => {
    for (const tab of ['programs', 'supervision', 'lectures', 'guide', 'payments', 'deliverables', 'notifications', 'thesis', 'transcript', 'certs']) {
      required(source, `<TabsContent value="${tab}"`)
    }
    required(source, "const allowedTabs = ['programs', 'supervision', 'lectures', 'guide', 'payments', 'deliverables', 'notifications', 'messages', 'thesis', 'transcript', 'certs']")
  })

  test('adds a polished student command center without removing the existing tabs', () => {
    required(source, 'بوصلتك الدراسية')
    required(source, 'قائمة خدمات بوابة الطالب')
    required(source, 'مرحبًا مجددًا')
    required(source, 'المهام العاجلة')
    required(source, 'الوحدات الأقرب لك')
    required(source, 'نصيحة اليوم')
    required(source, 'إشعارات مهمة')
    required(source, 'aria-label="القائمة الكاملة لتبويبات بوابة الطالب"')
    required(source, 'dashboardTabOptions.map')
    required(source, '<TabsList className="hidden">')
    required(source, 'const dashboardContentRef = useRef<HTMLDivElement | null>(null)')
    required(source, 'id="student-dashboard-content"')
    required(source, 'onValueChange={selectDashboardTab}')
  })

  test('keeps the dashboard responsive to actual available content width instead of viewport-only breakpoints', () => {
    required(source, 'max-w-[1600px] px-3 py-5 sm:px-4 sm:py-8')
    required(source, '@container/dashboard')
    required(source, '@container/student-main')
    required(source, '@container/student-hero')
    required(source, '@min-[1100px]/dashboard:grid-cols-[200px_minmax(0,1fr)]')
    required(source, '@min-[1450px]/dashboard:grid-cols-[210px_minmax(0,1fr)_280px]')
    required(source, '@min-[960px]/student-main:grid-cols-[minmax(0,1fr)_300px]')
    required(source, '@min-[600px]/student-hero:grid-cols-[minmax(0,1fr)_minmax(0,240px)]')
    required(source, '@min-[380px]/student-main:grid-cols-2')
    required(source, '@min-[800px]/student-main:grid-cols-4')
    required(source, '@min-[1100px]/dashboard:hidden')
    required(source, '@min-[1100px]/dashboard:block')
    required(source, 'from-[#0f2b46] via-[#2856d6] to-[#6d5dfc]')
    expect(source).not.toContain('xl:grid-cols-[210px_minmax(0,1fr)_340px]')
    expect(source).not.toContain('md:grid-cols-[1fr_250px]')
  })

  test('congratulates only the selected graduated enrollment with a prominent heading and certificate access', () => {
    const start = source.indexOf("{!loadingActive && active?.archiveMode === 'GRADUATED' && (")
    expect(start).toBeGreaterThan(-1)
    const end = source.indexOf('</section>', start)
    const celebration = source.slice(start, end)
    required(celebration, 'aria-label="تهنئة التخرج"')
    required(celebration, 'text-3xl font-black')
    required(celebration, 'مبروك التخرج!')
    required(celebration, 'active.program.titleAr')
    required(celebration, "selectDashboardTab('certs')")
    required(celebration, "selectDashboardTab('transcript')")
  })

  test('keeps all important student areas reachable from the dropdown', () => {
    for (const label of [
      'الرئيسية والمقرر والكتاب',
      'المشرف الذكي وحواراته ونقاط القوة',
      'المحاضرات واللقاءات',
      'شرح خطوات الدراسة واجتياز الامتحانات في المنصة',
      'المدفوعات والرسوم',
      'المخرجات والخدمات',
      'الإشعارات والتنبيهات',
      'بحث التخرج والمناقشة',
      'السجل الأكاديمي',
      'الشهادات',
    ]) required(source, label)
  })

  test('keeps essential study work visible as primary cards', () => {
    for (const title of ['المقرر والكتاب', 'الوحدات والواجبات', 'المحاضرات واللقاءات', 'الامتحانات', 'الجدول الدراسي', 'المدفوعات والرسوم']) {
      required(source, `title: '${title}'`)
    }
    required(source, "action: () => openProgramWorkspace('content', 'books')")
    required(source, "action: () => openProgramWorkspace('content')")
    required(source, "action: () => openProgramWorkspace('content', 'exams')")
    required(source, "action: () => openProgramWorkspace('schedule')")
    required(source, "action: () => selectDashboardTab('lectures')")
    required(source, "action: () => selectDashboardTab('payments')")
  })

  test('shows the study-guide video as the first primary card without moving the dropdown tab', () => {
    const start = source.indexOf('const primaryStudentCards = [')
    expect(start).toBeGreaterThan(-1)
    const end = source.indexOf('].filter((item) => item.show)', start)
    expect(end).toBeGreaterThan(start)
    const block = source.slice(start, end)
    const keys = [...block.matchAll(/key: '([^']+)'/g)].map((m) => m[1])
    expect(keys).toEqual(['guide', 'book', 'units', 'lectures', 'exams', 'schedule', 'payments'])
    // The guide card opens the guide tab on tap, behind the exact same gate as the tab.
    required(block, "title: 'شرح خطوات الدراسة واجتياز الامتحانات في المنصة'")
    required(block, "text: 'شاهد الفيديو لتتعلم كيف تدرس من المنصة خطوة بخطوة'")
    required(block, "action: () => selectDashboardTab('guide')")
    required(block, 'show: hasProgramDashboard && guideVisible')
    // The dropdown tab stays 4th and the page still opens on programs — the
    // video never opens by itself; the student taps the card or the tab.
    const tabStart = source.indexOf('const dashboardTabOptions = [')
    expect(tabStart).toBeGreaterThan(-1)
    const tabEnd = source.indexOf('].filter((item) => item.show)', tabStart)
    expect(tabEnd).toBeGreaterThan(tabStart)
    const tabValues = [...source.slice(tabStart, tabEnd).matchAll(/\{ value: '([^']+)'/g)].map((m) => m[1])
    expect(tabValues).toEqual(['programs', 'supervision', 'lectures', 'guide', 'payments', 'deliverables', 'notifications', 'messages', 'thesis', 'transcript', 'certs'])
    required(source, "const [dashboardTab, setDashboardTab] = useState('programs')")
    // Exactly one place switches to the guide tab: the card's tap action.
    expect(source.split("selectDashboardTab('guide')").length - 1).toBe(1)
  })

  test('keeps student navigation visual only without adding network calls', () => {
    requireAll(functionBody('selectDashboardTab'), [
      "setDashboardTab(tab === 'thesis' && !showResearchTab ? 'programs' : tab)",
      'scrollToDashboardContent()',
    ])
    requireAll(functionBody('openProgramWorkspace'), [
      "setDashboardTab('programs')",
      'setProgramSection(section)',
      'if (contentTab) setProgramContentTab(contentTab)',
      'scrollToDashboardContent()',
    ])
    required(source, "const [programContentTab, setProgramContentTab] = useState('guides')")
    required(source, 'value={programContentTab} onValueChange={setProgramContentTab}')
    required(source, 'value="books"')
    required(source, 'value="exams"')
    const navStart = source.indexOf('const dashboardTabOptions')
    expect(navStart).toBeGreaterThan(-1)
    const navEnd = source.indexOf('\n  return (', navStart)
    expect(navEnd).toBeGreaterThan(navStart)
    const navModel = source.slice(navStart, navEnd)
    required(navModel, 'const primaryStudentCards = [')
    const navigationCode = [
      navModel,
      functionBody('selectDashboardTab'),
      functionBody('openProgramWorkspace'),
      functionBody('scrollToDashboardContent'),
    ].join('\n')
    expect(navigationCode).not.toMatch(/\bapi\s*(?:<|\()/)
    expect(navigationCode).not.toMatch(/\bfetch\s*\(/)
    expect(navigationCode).not.toMatch(/\blocalStorage\b/)
  })

  test('research tab is visible only for the currently selected verified research enrollment', () => {
    const match = source.match(/const showResearchTab = ([^\n]+)/)
    expect(match).not.toBeNull()
    const visible = new Function('hasProgramDashboard', 'active', 'return ' + match![1])
    expect(visible(true, { researchRequired: true, archiveMode: null })).toBe(true)
    expect(visible(true, { researchRequired: false, archiveMode: null })).toBe(false)
    expect(visible(true, { researchRequired: null, archiveMode: null })).toBe(false)
    expect(visible(true, { researchRequired: true, archiveMode: 'GRADUATED' })).toBe(false)
    expect(visible(true, null)).toBe(false)
    required(source, "show: showResearchTab")
    required(source, "if (tab === 'thesis' && d.researchRequired !== true) return 'programs'")
    required(source, "{showResearchTab && dashboardTab === 'thesis' ? <ThesisTab /> : null}")
    const navigate = new Function('tab', 'showResearchTab', 'return ' + functionBody('selectDashboardTab').match(/setDashboardTab\(([^\n]+)\)/)![1])
    expect(navigate('thesis', false)).toBe('programs')
    expect(navigate('thesis', true)).toBe('thesis')
    expect(navigate('certs', false)).toBe('certs')
  })

  test('keeps supervisor access behavior protected', () => {
    requireAll(functionBody('openAiSupervisor'), [
      'if (!aiSupervisorAllowed)',
      "toast({ title: 'المشرف الذكي غير مفعل بعد'",
      "navigate('chat')",
    ])
    required(source, '<Button disabled={!!active?.archiveMode} type="button" variant="outline" onClick={openAiSupervisor}')
  })

  test('adds a pulse notice and sound only behind explicit user action', () => {
    required(source, "const pulseNotice = (active?.archiveMode === 'GRADUATED' ? null : currentStudentAction)")
    required(source, 'animate-ping')
    required(source, 'onClick={playStudentPulseTone}')
    required(source, 'function playStudentPulseTone()')
    expect(source.includes('useEffect(() => {\n    playStudentPulseTone')).toBe(false)
  })

  test('keeps existing student data and learning API contracts', () => {
    for (const apiCall of [
      "api<{ programs: any[] }>('/api/programs?summary=1')",
      "api<{ enrollments: MyEnrollment[] }>('/api/my/enrollments')",
      "api<ProgressData>(`/api/progress?programId=${programId}`)",
      "api<{ assignments: StudentAssignment[] }>(`/api/assignments?programId=${programId}`)",
      "api<{ guides: StudentStudyGuide[] }>(`/api/study-guides?programId=${programId}`)",
      "api<{ items: StudentStudyScheduleItem[] }>(`/api/study-schedule?programId=${programId}`)",
      "api<{ messages: ChatMsg[] }>('/api/chat')",
      "api<{ memory: AcademicMemorySnapshot | null }>('/api/my/academic-memory')",
      "api<StudentDashboardSummary>('/api/my/dashboard-summary')",
      "api<{ deliverables: ServiceDeliverableRow[] }>('/api/service-deliverables')",
      "fetch('/api/my/lectures' + query, { cache: 'no-store' })",
      "fetch('/api/my/guide-video?programId=' + encodeURIComponent(selectedProgramId), { cache: 'no-store' })",
    ]) required(source, apiCall)
  })
})

import { expect, test } from 'bun:test'
import { readFileSync } from 'fs'
import { appendPublicJournalIssues, applyPublicResearchResponse, createLatestRequestTracker, runLatestRequest } from '../../src/app/research/public-research-state'

const read = (path: string) => readFileSync(path, 'utf8')

test('research settings link preselects the researcher program', () => {
  expect(read('src/components/aact/AdminAcademicResearchTab.tsx'))
    .toContain('/?view=admin&tab=rules&program=academic-researcher-accreditation')
  const rules = read('src/components/aact/AdminRulesTab.tsx')
  expect(rules).toContain("new URLSearchParams(window.location.search).get('program')")
  expect(rules).toContain('d.programs.find((p) => p.slug === requestedSlug) || d.programs[0]')
})

test('public researcher surfaces follow the intake approval gate', () => {
  const programsApi = read('src/app/api/programs/route.ts')
  expect(programsApi).toContain('researchIntakeOpen: row.slug === ACADEMIC_RESEARCHER_SLUG ? isAcademicResearchIntakeOpen(row) : null')

  for (const path of [
    'src/components/aact/ProgramsView.tsx',
    'src/components/aact/ProgramDetailsView.tsx',
    'src/components/aact/ApplyView.tsx',
  ]) {
    const source = read(path)
    expect(source).toContain('researchIntakeOpen === false')
    expect(source).toContain('حتى اعتماد الإدارة')
  }

  const details = read('src/components/aact/ProgramDetailsView.tsx')
  expect(details.match(/disabled=\{researchIntakeClosed\}/g)?.length).toBe(2)
  expect(details).toContain("researchIntakeClosed ? 'تقديم طلبات اعتماد الباحث الأكاديمي مغلق حالياً")

  // Home static card: closed until the loaded program proves the gate open,
  // so loading, a stale cache, or a missing row never shows an active apply
  // button; once researchIntakeOpen is true the card's own cta returns.
  const home = read('src/components/aact/HomeView.tsx')
  expect(home).toContain("s.slug === 'academic-researcher-accreditation'")
  expect(home).toContain('setPrograms(closeCachedResearchIntake)')
  expect(home).toContain('setPrograms(closeCachedResearchIntake(cachedList))')
  expect(home).toContain('{ ...program, researchIntakeOpen: false }')
  expect(home).toContain('setPrograms(list)')
  expect(home).not.toContain('setPrograms(cachedList)')
  expect(home).toContain("programs.find((p) => p.slug === s.slug)?.researchIntakeOpen !== true")
  expect(home).toContain('disabled={researchIntakeClosed || !serviceAvailable}')
  expect(home).toContain("researchIntakeClosed ? 'التقديم مغلق حتى اعتماد الإدارة' : serviceAvailable ? s.cta")

  const publicApi = read('src/app/api/public/academic-research/route.ts')
  expect(publicApi).toContain('intakeOpen: researcherProgram ? isAcademicResearchIntakeOpen(researcherProgram) : false')
  const publicPage = read('src/app/research/page.tsx')
  expect(publicPage).toContain('data.intakeOpen === true')
  expect(publicPage).toContain('التقديم مغلق حتى اعتماد الإدارة')
})

test('server intake rejection stays enforced', () => {
  const admissions = read('src/app/api/admissions/route.ts')
  expect(admissions).toContain('!isAcademicResearchIntakeOpen(programRec)')
  expect(admissions).toContain("code: 'RESEARCH_INTAKE_CLOSED'")
  expect(admissions).toContain('{ status: 403 }')
})

// Behavioural gate for the /research apply button. The shipped bug was
// that load() built state without json.intakeOpen, so the button stayed
// closed even when the server said intake was open; source-text checks
// above could not see that. These run the real state transitions.

const empty = { submissions: [] as Array<{ id: string }>, researchers: [] as Array<{ id: string }>, journalIssues: [] as Array<{ id: string }> }
const payload = (extra: Record<string, unknown>) => ({
  pagination: { page: 1 },
  submissions: [{ id: 's1' }],
  researchers: [{ id: 'r1' }],
  journalIssues: [{ id: 'j1' }],
  ...extra,
})

test('/research state opens intake only on an explicit server true', () => {
  expect(applyPublicResearchResponse(empty, payload({ intakeOpen: true })).intakeOpen).toBe(true)
  expect(applyPublicResearchResponse(empty, payload({ intakeOpen: false })).intakeOpen).toBe(false)
  expect(applyPublicResearchResponse(empty, payload({})).intakeOpen).toBe(false)
  expect(applyPublicResearchResponse(empty, payload({ intakeOpen: 'true' })).intakeOpen).toBe(false)
  // A previously open page closes again when the current answer says so
  // or stops carrying the field.
  const open = applyPublicResearchResponse(empty, payload({ intakeOpen: true }))
  expect(applyPublicResearchResponse(open, payload({ intakeOpen: false })).intakeOpen).toBe(false)
  expect(applyPublicResearchResponse(open, payload({})).intakeOpen).toBe(false)
})

test('/research append keeps the server intake state and de-duplicates', () => {
  const first = applyPublicResearchResponse(empty, payload({ intakeOpen: true }))
  const appended = applyPublicResearchResponse(first, {
    intakeOpen: true,
    pagination: { page: 2 },
    submissions: [{ id: 's1' }, { id: 's2' }],
    researchers: [{ id: 'r1' }, { id: 'r2' }],
    journalIssues: [{ id: 'j1' }],
  }, true)
  expect(appended.intakeOpen).toBe(true)
  expect(appended.submissions.map((s) => s.id)).toEqual(['s1', 's2'])
  expect(appended.researchers.map((r) => r.id)).toEqual(['r1', 'r2'])
  const closedAppend = applyPublicResearchResponse(first, { submissions: [], researchers: [], journalIssues: [] }, true)
  expect(closedAppend.intakeOpen).toBe(false)
})

test('/research issues-only load preserves the proven intake state', () => {
  const open = applyPublicResearchResponse(empty, payload({ intakeOpen: true }))
  const more = appendPublicJournalIssues(open, { journalIssues: [{ id: 'j1' }, { id: 'j2' }] })
  expect(more.intakeOpen).toBe(true)
  expect(more.journalIssues.map((j) => j.id)).toEqual(['j1', 'j2'])
  const closed = applyPublicResearchResponse(empty, payload({}))
  expect(appendPublicJournalIssues(closed, { journalIssues: [] }).intakeOpen).toBe(false)
})

test('/research page routes every load through the tested transitions', () => {
  const page = read('src/app/research/page.tsx')
  expect(page).toContain('applyPublicResearchResponse(prev, json, opts?.append)')
  expect(page).toContain('appendPublicJournalIssues(prev, json)')
  expect(page).toContain("setData((prev) => ({ ...prev, intakeOpen: false }))")
  expect(page).toContain('/apply?program=academic-researcher-accreditation')
  const apply = read('src/components/aact/ApplyView.tsx')
  expect(apply).toContain("new URLSearchParams(window.location.search).get('program')")
  expect(apply).toContain('programs.find((x) => x.slug === requested || x.id === requested)')
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

test('/research ignores older responses that settle after the latest request', async () => {
  const tracker = createLatestRequestTracker()
  let data = applyPublicResearchResponse(empty, payload({ intakeOpen: true }))
  let page = 1
  let error: string | null = null
  let loading = false

  const startLoad = (response: Promise<any>, nextPage: number) => {
    loading = true
    error = null
    return runLatestRequest(tracker, () => response, {
      success: (json) => {
        page = nextPage
        data = applyPublicResearchResponse(data, json)
      },
      error: (err: any) => {
        data = { ...data, intakeOpen: false }
        error = err?.message || 'failed'
      },
      finally: () => { loading = false },
    })
  }

  // The newer closed answer arrives first; the slow older open answer
  // must not restore the apply button, page, or rows.
  const olderOpen = deferred<any>()
  const newerClosed = deferred<any>()
  const olderRun = startLoad(olderOpen.promise, 2)
  const newerRun = startLoad(newerClosed.promise, 1)
  newerClosed.resolve(payload({ intakeOpen: false, submissions: [{ id: 'new' }] }))
  await newerRun
  olderOpen.resolve(payload({ intakeOpen: true, submissions: [{ id: 'old' }] }))
  await olderRun
  expect(data.intakeOpen).toBe(false)
  expect(data.submissions.map((row) => row.id)).toEqual(['new'])
  expect(page).toBe(1)
  expect(error).toBeNull()
  expect(loading).toBe(false)

  // An older failure likewise cannot close or stain a newer success.
  const olderFailure = deferred<any>()
  const newerSuccess = deferred<any>()
  const failureRun = startLoad(olderFailure.promise, 3)
  const successRun = startLoad(newerSuccess.promise, 1)
  newerSuccess.resolve(payload({ intakeOpen: true, submissions: [{ id: 'current' }] }))
  await successRun
  olderFailure.reject(new Error('stale failure'))
  await failureRun
  expect(data.intakeOpen).toBe(true)
  expect(data.submissions.map((row) => row.id)).toEqual(['current'])
  expect(error).toBeNull()
  expect(loading).toBe(false)

  // Issues-only shares the tracker: an issues response started before a
  // newer page load cannot append stale rows over that load afterwards.
  const olderIssues = deferred<any>()
  const issuesRun = runLatestRequest(tracker, () => olderIssues.promise, {
    success: (json) => { data = appendPublicJournalIssues(data, json) },
    error: (err: any) => { error = err?.message || 'failed' },
    finally: () => { loading = false },
  }, 'issues')
  const latestLoad = deferred<any>()
  const latestRun = startLoad(latestLoad.promise, 1)
  latestLoad.resolve(payload({ intakeOpen: false, journalIssues: [{ id: 'current-issue' }] }))
  await latestRun
  olderIssues.resolve({ journalIssues: [{ id: 'stale-issue' }] })
  await issuesRun
  expect(data.intakeOpen).toBe(false)
  expect(data.journalIssues.map((row) => row.id)).toEqual(['current-issue'])
  expect(error).toBeNull()
})


test('/research journal pagination cannot displace a pending answer about intake', async () => {
  const tracker = createLatestRequestTracker()
  let data = applyPublicResearchResponse(empty, payload({ intakeOpen: true }))
  const refresh = deferred<typeof data>()
  const pageRun = runLatestRequest(tracker, () => refresh.promise, {
    success: (json) => { data = applyPublicResearchResponse(data, json) },
    error: () => { data = { ...data, intakeOpen: false } },
  })
  let requests = 0
  const loadIssues = () => runLatestRequest(tracker, async () => {
    requests++
    return { journalIssues: [{ id: 'next-issue' }] }
  }, {
    success: (json) => { data = appendPublicJournalIssues(data, json) },
    error: () => { throw new Error('Unexpected issues request failure') },
  }, 'issues')

  await loadIssues()
  expect(requests).toBe(0)
  refresh.resolve(applyPublicResearchResponse(empty, payload({ intakeOpen: false })))
  await pageRun
  expect(data.intakeOpen).toBe(false)

  await loadIssues()
  expect(requests).toBe(1)
  expect(data.intakeOpen).toBe(false)
  expect(data.journalIssues.map((row) => row.id)).toEqual(['j1', 'next-issue'])
})

test('/research permits journal pagination again after a page failure', async () => {
  const tracker = createLatestRequestTracker()
  let error = false
  await runLatestRequest(tracker, async () => { throw new Error('failed') }, {
    success: () => { throw new Error('Unexpected page success') },
    error: () => { error = true },
  })
  let issued = false
  await runLatestRequest(tracker, async () => { issued = true }, {
    success: () => {},
    error: () => { throw new Error('Unexpected issues request failure') },
  }, 'issues')
  expect(error).toBe(true)
  expect(issued).toBe(true)
})

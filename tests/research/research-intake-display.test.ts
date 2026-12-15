import { expect, test } from 'bun:test'
import { readFileSync } from 'fs'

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
  expect(home).toContain('disabled={researchIntakeClosed}')
  expect(home).toContain("researchIntakeClosed ? 'التقديم مغلق حتى اعتماد الإدارة' : s.cta")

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

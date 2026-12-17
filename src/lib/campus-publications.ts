import { publicCurriculumProgram } from './learning-material-policy'

export const active = { active: true, NOT: [
  { slug: { startsWith: 'qa-full-journey-' } }, { slug: 'launch-quality-diagnostic-program' },
  { titleAr: { startsWith: 'برنامج جودة رحلة كاملة QA' } },
] }
const publicProgram = { ...active, AND: [publicCurriculumProgram] }
// Unreleased intakes and cohort-specific work are never public. A book
// in an ordinary catalogue has no separate publication flag.
export const books = {
  program: active,
  OR: [
    { program: publicProgram, learningMilestones: { none: {} }, materialIntakes: { none: {} } },
    { learningMilestones: { some: { status: 'CONFIRMED' as const, releasedAt: { not: null }, releaseCohortId: null } } },
  ],
}
export const units = { program: publicProgram, cohortCurriculumVersionId: null, status: 'APPROVED' }
export const guides = { program: publicProgram, status: 'PUBLISHED', OR: [{ unitId: null }, { unit: { is: units } }] }

function array(raw: string | null) {
  try { const rows: unknown = JSON.parse(raw || '[]'); return Array.isArray(rows) ? rows : [] } catch { return [] }
}
export function sections(raw: string | null) {
  return array(raw).flatMap(row => typeof row === 'string' ? [row] :
    [row?.heading || row?.title, row?.body || row?.summary || row?.content].filter(value => typeof value === 'string'))
}


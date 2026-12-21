import { ACADEMIC_RESEARCHER_SLUG, isAcademicResearchIntakeOpen } from '@/lib/academic-research'
import { parseAdmissionRules } from '@/lib/admission-required-documents'
import { publicCampusStudyRequirements } from '@/lib/campus-catalog-requirements'
import { db } from '@/lib/db'
import { academicProfileFromRules, isGenericAllSpecializationsProgram } from '@/lib/program-tracks'

const LIMIT = 12
type ProgramFact = Readonly<{
  title: string
  category: string
  publishedPriceUsd?: number
  trainingHours?: number
  publishedDurationLabel?: string
  publishedAdmissionRequirements?: NonNullable<ReturnType<typeof publicCampusStudyRequirements>>
}>
export type CampusCatalogRead =
  | { status: 'ok'; programs: ProgramFact[]; truncated: boolean; search?: { matched: number; unmatched: number } }
  | { status: 'unavailable' }

/** Public admissions offerings, not a student's application or entitlement.
 * No curriculum, staff data, application record, or claim of a reserved seat.
 */
export async function readCampusCatalogFacts(options?: {
  includeAdmissionRequirements?: boolean
  focusTitles?: readonly string[]
}): Promise<CampusCatalogRead> {
  try {
    const rows = await db.program.findMany({
      where: {
        active: true, registrationStatus: 'OPEN', category: { notIn: ['SERVICE', 'ACCREDITATION'] },
        AND: [
          { OR: [{ credentialType: null }, { credentialType: { not: 'SERVICE' } }] },
          { NOT: { slug: { startsWith: 'qa-full-journey-' } } },
          { NOT: { slug: 'launch-quality-diagnostic-program' } },
          { NOT: { titleAr: { startsWith: 'برنامج جودة رحلة كاملة QA' } } },
          { OR: [{ titleEn: null }, { NOT: { titleEn: { startsWith: 'QA Full Journey Program' } } }] },
        ],
      },
      select: {
        slug: true, titleAr: true, titleEn: true, category: true, credentialType: true,
        active: true, registrationStatus: true, admissionRules: true, price: true, hours: true,
      },
      orderBy: [{ order: 'asc' }, { titleAr: 'asc' }, { id: 'asc' }],
    })
    const visible = rows.filter(row =>
      row.active && row.registrationStatus === 'OPEN' &&
      !['SERVICE','ACCREDITATION'].includes(row.category) && row.credentialType !== 'SERVICE' &&
      !isGenericAllSpecializationsProgram(row) && !row.slug.startsWith('qa-full-journey-') &&
      row.slug !== 'launch-quality-diagnostic-program' && !row.titleAr.startsWith('برنامج جودة رحلة كاملة QA') &&
      !row.titleEn?.startsWith('QA Full Journey Program') &&
      (row.slug !== ACADEMIC_RESEARCHER_SLUG || isAcademicResearchIntakeOpen(row)))
    const target = options?.focusTitles === undefined ? null : targetCatalogue(visible, options.focusTitles)
    const matching = target?.rows ?? visible
    return {
      status: 'ok', truncated: matching.length > LIMIT,
      ...(target ? { search: target.search } : {}),
      programs: matching.slice(0, LIMIT).map(row => {
        // Use the same normalized override as the public programme page;
        // its category fallback is a study track, not a calendar duration.
        const profile = academicProfileFromRules(parseAdmissionRules(row.admissionRules))
        const duration = profile?.hiddenSections?.includes('duration') ? undefined : profile?.durationLabel
        const requirements = options?.includeAdmissionRequirements ? publicCampusStudyRequirements(row) : null
        return {
          title: row.titleAr,
          category: row.category,
          // These match the public programme page. Hours are not calendar duration;
          // listed fees are not a quote, private balance, waiver, or payment decision.
          ...(typeof row.price === 'number' && Number.isSafeInteger(row.price) && row.price >= 0
            ? { publishedPriceUsd: row.price } : {}),
          ...(typeof row.hours === 'number' && Number.isSafeInteger(row.hours) && row.hours > 0
            ? { trainingHours: row.hours } : {}),
          ...(duration ? { publishedDurationLabel: duration } : {}),
          ...(requirements ? { publishedAdmissionRequirements: requirements } : {}),
        }
      }),
    }
  } catch {
    return { status: 'unavailable' }
  }
}

function normalizedTitle(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/[\p{M}ـ]/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

const catalogueDegreePrefixes = [
  ['شهاده دوليه', 'INTL_CERT'], ['الدبلوم', 'DIPLOMA'], ['دبلوم', 'DIPLOMA'],
  ['الماجستير', 'MASTERS'], ['ماجستير', 'MASTERS'], ['الدكتوراه', 'DOCTORATE'],
  ['دكتوراه مهنيه', 'DOCTORATE'], ['دكتوراه', 'DOCTORATE'],
] as const

function targetCatalogue<T extends { titleAr: string; titleEn: string | null; category: string }>(rows: T[], titles: readonly string[]) {
  const targets = [...new Set(titles.slice(0, 3)
    .map(title => normalizedTitle(title.slice(0, 120)))
    .filter(title => title.length >= 3 && title.split(' ').length <= 8))]
  const indexed = rows.map(row => ({
    row, names: [normalizedTitle(row.titleAr), normalizedTitle(row.titleEn ?? '')],
  }))
  const matches = targets.map(title => {
    const degree = catalogueDegreePrefixes.find(([prefix]) => title.startsWith(prefix + ' '))
    const subject = degree ? title.slice(degree[0].length + 1) : title
    const words = subject.split(' ')
    const ranked = indexed.flatMap(item => {
      if (degree && item.row.category !== degree[1]) return []
      const exact = item.names.some(name => name === title || name === subject)
      const phrase = item.names.some(name => (' ' + name + ' ').includes(' ' + subject + ' '))
      const allWords = item.names.some(name => words.every(word => (' ' + name + ' ').includes(' ' + word + ' ')))
      return exact || phrase || allWords ? [{ row: item.row, rank: exact ? 3 : phrase ? 2 : 1 }] : []
    })
    return ranked.sort((a, b) => b.rank - a.rank).map(item => item.row)
  })
  const found = matches.filter(list => list.length > 0)
  const result = new Set<T>()
  // Give each comparison subject a chance before filling remaining slots.
  const depth = Math.max(0, ...found.map(list => list.length))
  for (let index = 0; index < depth; index++)
    for (const list of found) if (list[index]) result.add(list[index])
  return { rows: [...result], search: { matched: found.length, unmatched: targets.length - found.length } }
}

import { projectCampusLanguage } from './campus-semantic-language'

export type CampusCatalogCategory = 'DIPLOMA' | 'MASTERS' | 'DOCTORATE' | 'INTL_CERT'
export type CampusCatalogAspect = 'overview' | 'fees' | 'duration' | 'requirements' | 'comparison'
export type CampusCatalogParameters = Readonly<{
  service: 'programs.catalog'
  aspect: CampusCatalogAspect
  categories?: readonly CampusCatalogCategory[]
  searchTitles?: readonly string[]
}>

const categories = ['DIPLOMA', 'MASTERS', 'DOCTORATE', 'INTL_CERT'] as const
const aspects = ['overview', 'fees', 'duration', 'requirements', 'comparison'] as const

export const CAMPUS_CATALOG_PARAMETER_GUIDE = {
  aspect: aspects,
  optionalCategories: categories,
  optionalSearchTitles: '1-3 short programme titles/specializations (2-80 chars each, no URLs/IDs/control chars)',
  constraints: 'Public open study programmes only. Use requirements for eligibility rules and published required application documents. Published fees and requirements are general, never personal eligibility or quote decisions.',
} as const

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)

function safeSearchTitle(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const clean = value.trim().normalize('NFKC').replace(/\s+/g, ' ')
  if (clean.length < 2 || clean.length > 80) return undefined
  if (
    /https?:|www\.|@|[<>]|\{\{|\}\}|[\u0000-\u001f\u007f]|(?<![a-z0-9])c[a-z0-9]{24}(?![a-z0-9])|\b(?:password|token|secret)\b/iu.test(
      clean,
    )
  ) {
    return undefined
  }
  return clean
}

export function parseCampusCatalogParameters(scope: unknown, value: unknown): CampusCatalogParameters | undefined {
  if (scope !== 'public' || !isRecord(value)) return undefined
  if (!Object.hasOwn(value, 'aspect')) return undefined
  if (Object.keys(value).some(k => k !== 'aspect' && k !== 'categories' && k !== 'searchTitles')) return undefined
  if (typeof value.aspect !== 'string' || !(aspects as readonly string[]).includes(value.aspect)) return undefined

  let parsedCategories: CampusCatalogCategory[] | undefined
  if (Object.hasOwn(value, 'categories')) {
    if (!Array.isArray(value.categories) || value.categories.length < 1 || value.categories.length > 4) {
      return undefined
    }
    if (
      !value.categories.every(
        (c): c is CampusCatalogCategory => typeof c === 'string' && (categories as readonly string[]).includes(c),
      )
    ) {
      return undefined
    }
    if (new Set(value.categories).size !== value.categories.length) return undefined
    parsedCategories = [...value.categories]
  }

  let parsedTitles: string[] | undefined
  if (Object.hasOwn(value, 'searchTitles')) {
    if (!Array.isArray(value.searchTitles) || value.searchTitles.length < 1 || value.searchTitles.length > 3) {
      return undefined
    }
    const cleaned: string[] = []
    for (const item of value.searchTitles) {
      const title = safeSearchTitle(item)
      if (!title) return undefined
      cleaned.push(title)
    }
    parsedTitles = cleaned
  }

  return {
    service: 'programs.catalog',
    aspect: value.aspect as CampusCatalogAspect,
    ...(parsedCategories ? { categories: parsedCategories } : {}),
    ...(parsedTitles ? { searchTitles: parsedTitles } : {}),
  }
}

// A resolved title identifies the offering, not the requested quantity.
// Only veto a proposed duration read; never pick a service or infer a unit.
export function supportsPublicDuration(clause: string, titles: readonly string[]): boolean {
  const normalize = (s: string) => s.normalize('NFKC').replace(/[ً-ْـٰ\p{Cf}]/gu, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  let subject = ' ' + normalize(clause) + ' '
  for (const title of titles.map(normalize).filter(Boolean).sort((a,b) => b.length-a.length)) {
    subject = subject.split(' ' + title + ' ').join(' ')
  }
  const symbols = projectCampusLanguage(subject).parts.flatMap(part => part.symbols)
  if (symbols.includes('REMAINING') || symbols.includes('TIME_END')) return false

  // An enrolment window or a personal countdown cannot be established
  // from the public profile. A bare mention of registration can be context.
  const words = subject.trim().split(/ +/)
  if (words.some(word => /^(?:و|ف)?(?:ب|ل)?(?:ال)?(?:تسجيلي|تسجيلنا|اشتراك|اشتراكي|اشتراكنا|صلاحيه|انتهاء|انقضاء|تجديد|تنتهي|ينتهي|متبقيه|باقيلي|ضايللي)$/u.test(word))) return false
  if (/ (?:ال)?(?:مده|فتره|زمن|مهله) (?:ال)?(?:تسجيل|قبول|التحاق) /u.test(subject)) return false

  if (/ (?:يوم|ايام|اسبوع|اسابيع|شهر|اشهر|ساعه|ساعات) ل(?:ل)?(?:تسجيل|قبول|التحاق) /u.test(subject)) return false

  if (symbols.includes('DURATION')) return true
  if (/ (?:تستمر|يستمر|تستغرق|يستغرق|بتستغرق|بيستغرق|تدوم|يدوم|تمتد|يمتد) /u.test(subject)) return true
  if (/ (?:بتاخد|بياخد|تاخذ|ياخذ) /u.test(subject) && / وقت /u.test(subject)) return true
  if (/ (?:كم|قديش) عاما? /u.test(subject)) return true
  return words.some(word => !/^[وف]?اليوم$/u.test(word) && /^(?:و|ف)?(?:ب|ل)?(?:ال)?(?:ساعه|ساعات|ساعتين|يوما?|ايام|اسبوعا?|اسابيع|شهرا?|اشهر|شهور|شهرين|سنه|سنوات|سنين|اعوام)$/u.test(word))
}

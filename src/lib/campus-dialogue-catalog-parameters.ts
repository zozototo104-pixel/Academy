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
  constraints: 'Public open study programmes only. Published fees and requirements are general, never personal eligibility or quote decisions.',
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

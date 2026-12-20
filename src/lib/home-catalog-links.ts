export type HomeCatalogDestination =
  | { kind: 'detail'; slug: string }
  | { kind: 'programs'; filter: 'SERVICE' | 'ALL' }

/**
 * Static home cards name official catalog entries, but the detail route is
 * backed by an active database record. Only open that record when the loaded
 * catalog proves it exists; otherwise use the existing list for its kind.
 * Service offerings are transient service requests, not study enrollment.
 */
export function homeCatalogDestination(
  slug: string,
  catalogSlugs: readonly string[],
  catalogKnown: boolean,
  serviceSlugs: readonly string[],
): HomeCatalogDestination {
  if (catalogKnown && catalogSlugs.includes(slug)) return { kind: 'detail', slug }
  return { kind: 'programs', filter: serviceSlugs.includes(slug) ? 'SERVICE' : 'ALL' }
}

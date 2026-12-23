/** Only the embedded unit and supervision destinations use the strict
 * programme entry. Ordinary dashboard/deep links keep their legacy fallback. */
const programmePath = /^\/dashboard\/program\/([a-zA-Z0-9_-]{1,128})$/
const scopeParam = 'campusProgramScope'

export function campusScopedDashboardHref(href: string): string {
  return /^\/dashboard\/program\/[a-zA-Z0-9_-]{1,128}\?(?:section=units|tab=supervision)$/.test(href)
    ? href + '&' + scopeParam + '=1' : href
}

export function campusDashboardProgramme(pathname: string, search: string): string | null {
  const programme = programmePath.exec(pathname)?.[1]
  const query = new URLSearchParams(search)
  return programme && query.has(scopeParam) ? programme : null
}

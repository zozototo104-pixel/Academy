/** Campus-opened programme dashboard destinations use the strict programme
 * entry so a waiting/unowned programme never falls back to another programme.
 * Ordinary dashboard/deep links keep their legacy fallback. */
const programmePath = /^\/dashboard\/program\/([a-zA-Z0-9_-]{1,128})$/
const scopedProgramHref =
  /^\/dashboard\/program\/[a-zA-Z0-9_-]{1,128}(?:\?(?:tab=(?:supervision(?:&campusMeeting=1)?|lectures|thesis)|section=(?:units|appeals|schedule|books|guides|assignments|exams)))?$/
const scopeParam = 'campusProgramScope'

export function campusScopedDashboardHref(href: string): string {
  if (!scopedProgramHref.test(href)) return href
  return href.includes('?') ? href + '&' + scopeParam + '=1' : href + '?' + scopeParam + '=1'
}

export function campusDashboardProgramme(pathname: string, search: string): string | null {
  const programme = programmePath.exec(pathname)?.[1]
  const query = new URLSearchParams(search)
  return programme && query.has(scopeParam) ? programme : null
}

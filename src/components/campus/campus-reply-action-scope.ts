import type { CampusContext } from '../../lib/campus-context'

// The server and each official destination remain the authority. At click
// time, reject a previously offered academic link if its known programme
// evidence disappeared or changed in the refreshed viewer's context.
export function campusReplyActionScopeUnchanged(href: string, before: CampusContext, fresh: CampusContext): boolean {
  if (before.role !== fresh.role) return false
  const url = new URL(href, 'https://campus.invalid')
  if (url.origin !== 'https://campus.invalid') return false
  const pathId = /^\/(?:dashboard\/program|campus\/work|campus\/lectures)\/([a-zA-Z0-9_-]+)(?:\/|$)/.exec(url.pathname)?.[1]
  const transcriptId = url.pathname === '/dashboard' && url.searchParams.get('tab') === 'transcript' ? url.searchParams.get('programId') : null
  const programId = pathId ?? transcriptId
  if (programId && before.role === 'STUDENT') {
    const old = before.programs.find(p => p.id === programId)
    const next = fresh.programs.find(p => p.id === programId)
    if (!old || !next) return false
    const evidence = (p: typeof old) => [p.state, p.applicantOnly, p.study, p.lectures, p.studyMode, p.supervisor, p.humanSupervisor]
    if (JSON.stringify(evidence(old)) !== JSON.stringify(evidence(next))) return false
  }
  // If the offer came from a card with an explicit programme, do not reuse a
  // stale card against a different programme. The official route reauthorizes
  // account-level and opaque record identifiers not present in the card list.
  const oldCards = before.cards.filter(card => card.href === href && card.programId)
  if (oldCards.length && !fresh.cards.some(card => card.href === href && oldCards.some(old => old.programId === card.programId))) return false
  if (url.pathname === '/campus/director' && fresh.role === 'SUPERVISOR' && fresh.supervisorDirectorAccess !== true) return false
  return true
}

// Public endpoints remain usable when no authenticated viewer can be verified.
export function campusPublicReplyAction(href: string): boolean {
  return ['/apply','/apply?tab=track','/contact','/login','/forgot-password','/verify','/campus','/campus#review','/directory','/agent'].includes(href) || /^\/apply\?program=[^&#\s]+$/.test(href)
}

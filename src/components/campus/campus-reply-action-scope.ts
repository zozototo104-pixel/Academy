import { isCampusPlanHref } from '../../lib/campus-dialogue-contract'
import type { CampusContext } from '../../lib/campus-context'
import { isAllowedCampusServiceHref } from '../../lib/campus-dialogue-actions'

const STUDENT_ONLY_PATH = /^\/(?:dashboard(?:\/program\/|$)|campus\/(?:work|lectures)\/|campus\/counter\/(?:payments|certs|cohorts|researcher|thesis)(?:\/|$)|exam\/|unit\/)/

// The server and each official destination remain the authority. At click
// time, reject a previously offered academic link if its route is unapproved,
// mismatched with the viewer's role, or if its known programme evidence
// disappeared or changed in the refreshed viewer's context.
export function campusReplyActionScopeUnchanged(href: string, before: CampusContext, fresh: CampusContext, planProgramId?: string): boolean {
  const role = fresh.role ?? ''
  if (before.role !== fresh.role || role === 'DISABLED') return false
  if (!href.startsWith('/') || href.startsWith('//')) return false
  if (href !== '/campus' && href !== '/campus#review' && href !== '/campus#office' && !isAllowedCampusServiceHref(href)) return false
  const url = new URL(href, 'https://campus.invalid')
  if (url.origin !== 'https://campus.invalid') return false
  if ((url.pathname === '/admin' || url.pathname === '/campus/counter/admin') && role !== 'ADMIN') return false
  if ((url.pathname === '/supervisor' || url.pathname === '/campus/counter/supervisor' || href === '/campus#office') && role !== 'SUPERVISOR') return false
  if (url.pathname === '/apply' && url.searchParams.has('program') && ['ADMIN', 'SUPERVISOR', 'DISABLED'].includes(role)) return false
  if (STUDENT_ONLY_PATH.test(url.pathname) && role !== 'STUDENT') return false
  if (planProgramId !== undefined && !isCampusPlanHref(href)) return false
  if (isCampusPlanHref(href)) {
    const linked = before.cards.filter(card => card.href === href && card.programId)
    const target = planProgramId ?? linked[0]?.programId
    if (!target || linked.some(card => card.programId !== target)) return false
    if (fresh.cards.some(card => card.href === href && card.programId && card.programId !== target)) return false
    if (!before.programs.some(p => p.id === target) || !fresh.programs.some(p => p.id === target)) return false
  }
  const pathId = /^\/(?:dashboard\/program|campus\/work|campus\/lectures)\/([a-zA-Z0-9_-]+)(?:\/|$)/.exec(url.pathname)?.[1]
  const queryId =
    (url.pathname === '/dashboard' && url.searchParams.get('tab') === 'transcript') ||
    url.pathname === '/campus/counter/cohorts' ||
    url.pathname === '/campus/counter/thesis'
      ? url.searchParams.get('programId')
      : null
  const programId = pathId ?? queryId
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
  if (url.pathname === '/campus/director') {
    if (!['STUDENT', 'VISITOR', 'SUPERVISOR'].includes(role)) return false
    if (role === 'SUPERVISOR' && fresh.supervisorDirectorAccess !== true) return false
  }
  return true
}

// Public endpoints remain usable when no authenticated viewer can be verified.
export function campusPublicReplyAction(href: string): boolean {
  return ['/apply','/apply?tab=track','/contact','/login','/forgot-password','/verify','/campus','/campus#review','/directory','/agent'].includes(href) || /^\/apply\?program=[^&#\s]+$/.test(href)
}

// Presentation only. Clicking still requires the existing fresh viewer check.
export function campusReplyActionVisible(href: string, data: CampusContext, planProgramId?: string): boolean {
  if (!data.role || data.role === 'GUEST' || data.role === 'UNVERIFIED') return campusPublicReplyAction(href)
  return campusReplyActionScopeUnchanged(href, data, data, planProgramId)
}

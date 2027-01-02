export type MeetingInvitePresentation = 'platform' | 'campus'

export function meetingInvitePath(token: string, presentation: MeetingInvitePresentation = 'platform') {
  return (presentation === 'campus' ? '/campus/meeting/' : '/meetings/') + encodeURIComponent(token)
}

// Both destinations represent the same personal credential, not two claims.
export function campusMeetingInviteUrl(platformUrl: string): string | null {
  try {
    const url = new URL(platformUrl)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    const match = /^\/meetings\/([a-zA-Z0-9_-]{43})$/.exec(url.pathname)
    if (!match || url.username || url.password || url.search || url.hash) return null
    return url.origin + meetingInvitePath(match[1], 'campus')
  } catch {
    return null
  }
}

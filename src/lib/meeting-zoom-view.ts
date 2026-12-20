// Zoom Component View is desktop-only. iPadOS Safari can request a desktop UA.
export function meetingInviteUsesExternalZoom(
  campus: boolean,
  browser: { userAgent: string; platform?: string; maxTouchPoints?: number },
) {
  if (!campus) return false
  return /Android|iPhone|iPad|iPod|Mobile/i.test(browser.userAgent) ||
    (/^Mac/i.test(browser.platform ?? '') && (browser.maxTouchPoints ?? 0) > 1)
}

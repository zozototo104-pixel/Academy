import { expect, test } from 'bun:test'
import { meetingInviteUsesExternalZoom } from '../../src/lib/meeting-zoom-view'

test('Campus offers external Zoom on phones and tablets, including desktop-mode iPad', () => {
  for (const browser of [
    { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) Mobile Safari' },
    { userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_6 like Mac OS X) Safari' },
    { userAgent: 'Mozilla/5.0 (Linux; Android 15) Chrome' },
    { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Safari', platform: 'MacIntel', maxTouchPoints: 5 },
  ]) expect(meetingInviteUsesExternalZoom(true, browser)).toBe(true)
})

test('Desktop Campus and the existing platform invite keep their current Zoom view', () => {
  for (const browser of [
    { userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome', platform: 'Win32', maxTouchPoints: 10 },
    { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Safari', platform: 'MacIntel', maxTouchPoints: 0 },
    { userAgent: 'Mozilla/5.0 (X11; CrOS x86_64) Chrome', platform: 'Linux x86_64', maxTouchPoints: 10 },
  ]) expect(meetingInviteUsesExternalZoom(true, browser)).toBe(false)
  expect(meetingInviteUsesExternalZoom(false, { userAgent: 'iPhone Mobile Safari' })).toBe(false)
})

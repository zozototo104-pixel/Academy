import { expect, test } from 'bun:test'
import { lectureUsesZoom, preferZoomClientView } from '@/lib/lectures/zoom-room'

test('Client View selection recognizes iOS, iPadOS desktop UA and Android without switching a narrow laptop', () => {
  expect(preferZoomClientView({ userAgent: 'iPhone' })).toBe(true)
  expect(preferZoomClientView({ userAgent: 'Macintosh', platform: 'MacIntel', maxTouchPoints: 5 })).toBe(true)
  expect(preferZoomClientView({ userAgent: 'Android' })).toBe(true)
  expect(preferZoomClientView({ userAgent: 'Macintosh', platform: 'MacIntel', maxTouchPoints: 0 })).toBe(false)
  expect(preferZoomClientView({ userAgent: 'Windows', maxTouchPoints: 10 })).toBe(false)
  expect(preferZoomClientView({ maxTouchPoints: 1 }, true)).toBe(true)
  expect(preferZoomClientView({ maxTouchPoints: 0 }, true)).toBe(false)
})

test('old Zoom sessions are recognized by their own hostname, never by a lookalike', () => {
  expect(lectureUsesZoom('ZOOM', null)).toBe(true)
  expect(lectureUsesZoom('OTHER', 'https://example.zoom.us/j/123456789')).toBe(true)
  expect(lectureUsesZoom('OTHER', 'https://zoom.us.example.test/j/123456789')).toBe(false)
  expect(lectureUsesZoom('OTHER', 'https://example.test/zoom.us/j/123456789')).toBe(false)
})

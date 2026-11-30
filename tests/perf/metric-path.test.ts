import { expect, test } from 'bun:test'
import { metricPath } from '../../src/lib/metric-path'
test('metric paths contain only route families for new clients and legacy URLs', () => {
  expect(metricPath('https://local.invalid/reset-password?token=sample#private')).toBe('/reset-password')
  expect(metricPath('/verify/sample')).toBe('/verify')
  expect(metricPath('/dashboard/program/sample?invoice=sample')).toBe('/dashboard')
  expect(metricPath('/sample')).toBe('/other')
  expect(metricPath('/?view=home')).toBe('/')
})

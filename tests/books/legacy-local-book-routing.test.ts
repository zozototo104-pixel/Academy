import { expect, test } from 'bun:test'
import config from '../../next.config'

test('historic local book downloads use the authenticated handler before static assets', async () => {
  const routes = await config.rewrites?.()
  expect(routes && !Array.isArray(routes) && routes.beforeFiles).toContainEqual({
    source: '/uploads/books/:key*', destination: '/api/files/books/:key*',
  })
})

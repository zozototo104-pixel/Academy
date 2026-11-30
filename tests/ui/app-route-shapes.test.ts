import { expect, test } from 'bun:test'
import { isKnownAppPath, pathForView, VALID_APP_VIEWS } from '../../src/lib/app-routes'

test('all generated application links keep a registered route shape', () => {
  for (const view of VALID_APP_VIEWS) {
    const link = pathForView(view, { programId: 'p1', unitId: 'u1', examId: 'e1', studentId: 's1', agentId: 'a1' })
    expect(isKnownAppPath(new URL(link, 'https://local.invalid').pathname)).toBe(true)
  }
})

test('unknown paths, extra segments and invalid encodings are rejected', () => {
  for (const path of ['/missing-page', '/about/missing', '/programs/p1/extra', '/admin/students/s1/extra', '/unit', '/exam', '/%ZZ', '/unit/a%2Fb']) {
    expect(isKnownAppPath(path)).toBe(false)
  }
})

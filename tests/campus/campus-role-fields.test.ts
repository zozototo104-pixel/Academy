import { expect, test } from 'bun:test'
import { effectiveCampusRole, isVerifiedStudentFields, shouldRequireEmailVerificationFields, type CampusEffectiveRole } from '@/lib/campus-role-fields'

// The one decision table. Every consumer reads this, so the truth table is the
// contract: no consumer may widen it, and UNKNOWN is never a role.
const verified = new Date('2026-01-01T00:00:00Z')
const cases: [string, Parameters<typeof effectiveCampusRole>[0], CampusEffectiveRole][] = [
  ['no session is a guest', null, 'GUEST'],
  ['suspended account', { role: 'STUDENT', status: 'DISABLED', email: 'a@b.c', emailVerifiedAt: verified }, 'DISABLED'],
  ['verified visitor', { role: 'VISITOR', status: 'ACTIVE', email: 'v@b.c', emailVerifiedAt: verified }, 'VISITOR'],
  ['visitor awaiting verification', { role: 'VISITOR', status: 'ACTIVE', email: 'v@b.c', emailVerifiedAt: null }, 'UNVERIFIED'],
  ['admin', { role: 'ADMIN', status: 'ACTIVE', email: 'a@b.c', emailVerifiedAt: null }, 'ADMIN'],
  ['supervisor', { role: 'SUPERVISOR', status: 'ACTIVE', email: 's@b.c', emailVerifiedAt: null }, 'SUPERVISOR'],
  ['verified student', { role: 'STUDENT', status: 'ACTIVE', email: 'stu@b.c', emailVerifiedAt: verified }, 'STUDENT'],
  ['student without verification', { role: 'STUDENT', status: 'ACTIVE', email: 'stu@b.c', emailVerifiedAt: null }, 'UNVERIFIED'],
  ['student with an empty e-mail', { role: 'STUDENT', status: 'ACTIVE', email: '   ', emailVerifiedAt: verified }, 'UNVERIFIED'],
  ['unknown raw role is not a role', { role: 'AUDITOR', status: 'ACTIVE', email: 'x@b.c', emailVerifiedAt: verified }, 'UNKNOWN'],
  ['missing role is unknown', { role: null, status: 'ACTIVE', email: 'x@b.c' }, 'UNKNOWN'],
]
for (const [name, user, expected] of cases) {
  test('effective role: ' + name, () => {
    expect(effectiveCampusRole(user)).toBe(expected)
  })
}

test('the moved predicates keep their exact behaviour', () => {
  expect(isVerifiedStudentFields({ role: 'STUDENT', email: 'A@B.C ', emailVerifiedAt: verified })).toBe(true)
  expect(isVerifiedStudentFields({ role: 'STUDENT', email: '', emailVerifiedAt: verified })).toBe(false)
  expect(isVerifiedStudentFields({ role: 'STUDENT', email: 'a@b.c', emailVerifiedAt: null })).toBe(false)
  expect(isVerifiedStudentFields({ role: 'ADMIN', email: 'a@b.c', emailVerifiedAt: verified })).toBe(false)
  expect(shouldRequireEmailVerificationFields({ role: 'STUDENT', emailVerifiedAt: null })).toBe(true)
  expect(shouldRequireEmailVerificationFields({ role: 'STUDENT', emailVerifiedAt: verified })).toBe(false)
  expect(shouldRequireEmailVerificationFields({ role: 'ADMIN', emailVerifiedAt: null })).toBe(false)
})

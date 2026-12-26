/// <reference types="bun-types" />
import { expect, test } from 'bun:test'
import { campusGeminiLiveEnabled, campusLiveEntitlement, campusLiveExpiry } from '@/lib/campus-gemini-live-policy'
const now = 1_800_000_000_000
const admin = { id: 'admin', status: 'ACTIVE', role: 'ADMIN' }
const student = { id: 'student', status: 'ACTIVE', role: 'STUDENT' }
const eligible = { enabled: true, manual: false, suspended: false, until: now + 5 * 60_000, receipt: 'paid-fixture' }
test('campus Live choice fails closed until exact server boolean', () => {
  for (const state of [undefined, null, false, 'true', 1, {}]) expect(campusGeminiLiveEnabled(state)).toBe(false)
  expect(campusGeminiLiveEnabled(true)).toBe(true)
})
test('only active admin bypasses the campus paid subscription', () => {
  expect(campusLiveEntitlement(admin, null, null, now)).toEqual({permission:'admin',until:null})
  expect(campusLiveEntitlement({...admin,status:'DISABLED'}, null, null, now)).toBeNull()
  expect(campusLiveEntitlement(student, null, null, now)).toBeNull()
  expect(campusLiveEntitlement(student, null, eligible, now)).toEqual({permission:'subscriber',until:eligible.until})
  for (const state of [{...eligible,enabled:false},{...eligible,manual:true},{...eligible,suspended:true},{...eligible,receipt:null},{...eligible,until:now},{...eligible,until:null}]) {
    expect(campusLiveEntitlement(student,null,state,now)).toBeNull()
  }
  expect(campusLiveEntitlement(student,'account restriction',eligible,now)).toBeNull()
  expect(campusLiveEntitlement(null,null,eligible,now)).toBeNull()
})
test('token cannot outlive subscription, and cannot start within less than one full minute', () => {
  const decision=campusLiveEntitlement(student,null,eligible,now)!
  expect(campusLiveExpiry(decision,10,now)).toEqual({expiresAt:eligible.until,newSessionExpiresAt:now+60_000,sessionLimitMinutes:5})
  expect(campusLiveExpiry({permission:'subscriber',until:now+59_999},10,now)).toBeNull()
  expect(campusLiveExpiry({permission:'admin',until:null},30,now)?.expiresAt).toBe(now+30*60_000)
  expect(campusLiveExpiry({permission:'admin',until:null},31,now)).toBeNull()
})

import { beforeEach, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

let actor: { id: string; role: string } | null
let authFailure = false
let lookupFailure = false
let invite: { id: string; claimedByUserId: string } | null
let receivedStrict = false
const auth = await import('@/lib/auth')
mock.module('@/lib/auth', () => ({
  ...auth,
  getCurrentUser: async (options?: { propagateLookupFailure?: boolean }) => {
    receivedStrict = options?.propagateLookupFailure === true
    if (authFailure && receivedStrict) throw new Error('synthetic database outage')
    return authFailure ? null : actor
  },
}))
mock.module('@/lib/db', () => ({ db: {
  adminMeetingInvite: { findUnique: async () => {
    if (lookupFailure) throw new Error('synthetic database outage')
    return invite
  }},
} }))
mock.module('@/lib/meeting-entry', () => ({
  meetingState: async (_db: unknown, _invite: unknown, viewer: { id: string }) => ({
    status: 200,
    body: { ok: true, level: 'FULL', viewerUserId: viewer.id },
  }),
  meetingAction: async () => ({
    status: 200, body: { ok: true, zoomSdk: { signature: 'synthetic-only' } },
  }),
}))
const { GET, POST } = await import('@/app/api/meetings/claimed/[inviteId]/route')
const context = { params: Promise.resolve({ inviteId: 'qa-invite' }) }
const url = 'https://academy.invalid/api/meetings/claimed/qa-invite'
const read = () => GET(new NextRequest(url), context)
const join = () => POST(new NextRequest(url, { method: 'POST', body: JSON.stringify({ action: 'join' }) }), context)

beforeEach(() => {
  actor = { id: 'qa-owner', role: 'VISITOR' }
  invite = { id: 'qa-invite', claimedByUserId: 'qa-owner' }
  authFailure = false
  lookupFailure = false
  receivedStrict = false
})

test('transient session or invitation read failure is not a confirmed revoke', async () => {
  authFailure = true
  const authResponse = await read()
  expect(receivedStrict).toBe(true)
  expect(authResponse.status).toBe(503)
  expect(await authResponse.json()).toMatchObject({ code: 'MEETING_VERIFY_UNAVAILABLE' })
  authFailure = false
  lookupFailure = true
  const inviteResponse = await read()
  expect(inviteResponse.status).toBe(503)
  expect(inviteResponse.headers.get('Cache-Control')).toBe('private, no-store')
  expect((await join()).status).toBe(503)
})

test('confirmed missing or foreign invitation is NONE, not transient', async () => {
  actor = null
  expect(await (await read()).json()).toMatchObject({ level: 'NONE' })
  actor = { id: 'qa-other', role: 'VISITOR' }
  expect(await (await read()).json()).toMatchObject({ level: 'NONE' })
  expect((await join()).status).toBe(404)
})

test('join issuance identifies the exact authenticated viewer in the response', async () => {
  const response = await join()
  expect(response.status).toBe(200)
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  expect(await response.json()).toMatchObject({ viewerUserId: 'qa-owner', zoomSdk: { signature: 'synthetic-only' } })
  actor = { id: 'qa-admin', role: 'ADMIN' }
  expect(await (await join()).json()).toMatchObject({ viewerUserId: 'qa-admin' })
})

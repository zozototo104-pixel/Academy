import { expect, test } from 'bun:test'
import { graduationInviteEmail, inviteDeliveryKey, inviteStatus, pendingInvitation, sendGraduationInvites, type InviteCandidate } from '../../src/lib/campus-graduation-invites'

const c = (id: string, email: string, extra: Partial<InviteCandidate> = {}): InviteCandidate =>
  ({ certificateId: id, name: 'خريج ' + id, program: 'دبلوم', email, received: false, sentAt: null, ...extra })

test('invite status: unsent, sent, received', () => {
  expect(inviteStatus(c('1', 'a@test'))).toBe('unsent')
  expect(inviteStatus(c('1', 'a@test', { sentAt: '2026-12-19T00:00:00Z' }))).toBe('sent')
  expect(inviteStatus(c('1', 'a@test', { received: true, sentAt: 'x' }))).toBe('received')
})

test('individual send marks once; repeat, sent and received are skipped', async () => {
  const sent: string[] = [], marked: string[] = []
  const deps = { claim: async () => true, release: async () => {},
    send: async (x: InviteCandidate) => { sent.push(x.email); return 'SENT' as const },
    mark: async (id: string) => { marked.push(id) }, now: () => new Date('2026-12-19T10:00:00Z') }
  expect(await sendGraduationInvites([c('1', 'a@test')], deps)).toMatchObject({ sent: 1, failed: 0 })
  expect(marked).toEqual([inviteDeliveryKey('a@test')])
  const again = await sendGraduationInvites([
    c('1', 'a@test', { sentAt: '2026-12-19T10:00:00.000Z' }),
    c('2', 'b@test', { received: true }),
  ], deps)
  expect(again).toMatchObject({ sent: 0, skipped: 2 })
  expect(sent).toEqual(['a@test'])
})

test('bulk send dedupes one email across certificates and marks all', async () => {
  const sent: string[] = [], marked: string[] = []
  const result = await sendGraduationInvites([c('1', 'a@test'), c('2', 'A@test'), c('3', 'b@test')], {
    claim: async () => true, release: async () => {},
    send: async (x) => { sent.push(x.email); return x.email !== 'b@test' ? 'SENT' : 'RETRYABLE' },
    mark: async (id) => { marked.push(id) },
  })
  expect(sent).toEqual(['a@test', 'b@test'])
  expect(marked).toEqual([inviteDeliveryKey('a@test')])
  expect(result).toMatchObject({ sent: 1, failed: 1, skipped: 1 })
})

test('invite email carries the graduation link and program, escaped', () => {
  const mail = graduationInviteEmail('<b>سارة</b>', 'دبلوم الإدارة', 'https://www.aactacademy.com/campus/graduation')
  expect(mail.subject).toContain('حفل تخرجك')
  expect(mail.text).toContain('/campus/graduation')
  expect(mail.html).toContain('&lt;b&gt;سارة')
  expect(mail.html).not.toContain('<b>سارة</b>')
})

test('ambiguous delivery or a failed confirmation write never releases the claim', async () => {
  for (const outcome of ['UNKNOWN', 'SENT'] as const) {
    const state = new Map<string, string>()
    let delivered = 0
    const deps = {
      claim: async (key: string) => {
        if (state.has(key)) return false
        state.set(key, pendingInvitation)
        return true
      },
      mark: async () => { throw new Error('write unavailable') },
      release: async (key: string) => { state.delete(key) },
      send: async () => { delivered++; return outcome },
    }
    expect(await sendGraduationInvites([c('1', 'a@test')], deps)).toMatchObject({ sent: 0, unconfirmed: 1 })
    expect(await sendGraduationInvites([c('2', ' A@test ')], deps)).toMatchObject({ sent: 0, skipped: 1 })
    expect(delivered).toBe(1)
    expect(state.get(inviteDeliveryKey('a@test'))).toBe(pendingInvitation)
  }
})

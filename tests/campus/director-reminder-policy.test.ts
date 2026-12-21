import { describe, expect, test } from 'bun:test'
import { directorReminderDraft } from '../../src/lib/campus-director-reminder-policy'

const at = new Date('2026-12-21T08:00:00Z')
const booking = {
  id: 'booking', ownerId: 'alice', activeOwnerId: 'alice', state: 'BOOKED',
  startsAt: new Date(+at + 1_800_000), endsAt: new Date(+at + 3_000_000),
  caseId: 'private-case', caseType: 'EXAM', caseDecidedAt: new Date(+at - 10_000),
}
const cases = [{ caseId: 'private-case', type: 'EXAM', decidedAt: booking.caseDecidedAt.toISOString() }]

describe('director appointment reminder', () => {
  test('notifies the owner only and gives repeat sweeps the same identifier', () => {
    const material = directorReminderDraft(booking, 'alice', cases, at)
    expect(material?.userId).toBe('alice')
    expect(material?.link).toBe('/campus/director')
    expect(JSON.stringify(material)).not.toContain('private-case')
    expect(directorReminderDraft(booking, 'alice', cases, at)).toEqual(material)
    expect(directorReminderDraft(booking, 'bob', cases, at)).toBeNull()
  })

  test.each(['CANCELLED', 'IN_SESSION', 'ENDED'])('does not send when state is %s', state => {
    expect(directorReminderDraft({ ...booking, state }, 'alice', cases, at)).toBeNull()
  })

  test('rechecks active owner and exact version of a still eligible case', () => {
    expect(directorReminderDraft({ ...booking, activeOwnerId: 'bob' }, 'alice', cases, at)).toBeNull()
    expect(directorReminderDraft(booking, 'alice', [], at)).toBeNull()
    expect(directorReminderDraft({ ...booking, caseDecidedAt: at }, 'alice', cases, at)).toBeNull()
  })

  test('rejects starts outside the reminder window and invalid dates', () => {
    for (const startsAt of [at, new Date(+at - 1), new Date(+at + 1_800_001), new Date(NaN)]) {
      expect(directorReminderDraft({ ...booking, startsAt }, 'alice', cases, at)).toBeNull()
    }
  })
})

import { describe, expect, test } from 'bun:test'
import {
  CAMPUS_OFFICIAL_ACTION_KINDS,
  allowedCampusActions,
  campusActionSupportedScopes,
  isAllowedCampusServiceHref,
  parseCampusActionRequest,
  resolveCampusOfficialAction,
} from '@/lib/campus-dialogue-actions'
import { verifyCampusActionClauseCompatibility } from '@/lib/campus-compound-contract'
import { selectCampusSharedUnderstanding } from '@/lib/campus-shared-understanding'
import {
  campusPublicReplyAction,
  campusReplyActionScopeUnchanged,
  campusReplyActionVisible,
} from '@/components/campus/campus-reply-action-scope'
import { canOpenService } from '@/components/campus/CampusService'
import * as campusOffice from '@/lib/campus-office'
import type { CampusContext } from '@/lib/campus-context'
import type { CampusBoundScope } from '@/lib/campus-read-binding'

const supervisorCtx: CampusContext = {
  role: 'SUPERVISOR',
  name: 'مشرف اختباري',
  programs: [],
  cards: [],
}

const studentCtx: CampusContext = {
  role: 'STUDENT',
  name: 'طالب اختباري',
  programs: [],
  cards: [],
}

const adminCtx: CampusContext = {
  role: 'ADMIN',
  name: 'إداري اختباري',
  admin: true,
  programs: [],
  cards: [],
}

const disabledCtx: CampusContext = {
  role: 'DISABLED',
  name: 'حساب موقوف',
  programs: [],
  cards: [],
}

const supervisorScope: CampusBoundScope = {
  kind: 'account',
  role: 'SUPERVISOR',
  actorId: 'sup-1',
  enrollmentIds: [],
  enrollmentPairs: [],
  admissionIds: [],
}

describe('Supervisor dialogue -> official direct office bridge (RED -> GREEN)', () => {
  test('open_supervisor_desk supports section=office resolving to /campus#office strictly for SUPERVISOR without expanding action count or iframe allowlist', () => {
    expect(CAMPUS_OFFICIAL_ACTION_KINDS).toHaveLength(25)

    const supActions = allowedCampusActions('SUPERVISOR')
    const deskAction = supActions.find((a) => a.kind === 'open_supervisor_desk')
    expect(deskAction).toBeDefined()
    expect(deskAction?.optionalSection).toContain('office')
    expect(campusActionSupportedScopes('open_supervisor_desk', 'STUDENT')).toEqual([])
    expect(campusActionSupportedScopes('open_supervisor_desk', 'ADMIN')).toEqual([])

    const parsed = parseCampusActionRequest('SUPERVISOR', 'account', {
      kind: 'open_supervisor_desk',
      section: 'office',
    })
    expect(parsed).toEqual({ kind: 'open_supervisor_desk', scope: 'account', section: 'office' })

    const resolved = resolveCampusOfficialAction(parsed!, supervisorScope, supervisorCtx)
    expect(resolved.status).toBe('confirmation_required')
    if (resolved.status === 'confirmation_required') {
      expect(resolved.action.href).toBe('/campus#office')
      expect(resolved.action.label).toContain('المكتب المباشر')
      expect(resolved.message).toContain('لن يُنفَّذ')
      expect(resolved.message).toContain('تأكيدك الصريح')
    }

    expect(canOpenService('/campus#office')).toBe(false)
    expect(isAllowedCampusServiceHref('/campus#office')).toBe(false)
    expect(campusPublicReplyAction('/campus#office')).toBe(false)
  })

  test('click-time scope guard permits /campus#office strictly for unchanged SUPERVISOR and denies all other roles or role/status changes', () => {
    expect(campusReplyActionVisible('/campus#office', supervisorCtx)).toBe(true)
    expect(campusReplyActionScopeUnchanged('/campus#office', supervisorCtx, supervisorCtx)).toBe(true)

    expect(campusReplyActionScopeUnchanged('/campus#office', supervisorCtx, studentCtx)).toBe(false)
    expect(campusReplyActionScopeUnchanged('/campus#office', supervisorCtx, adminCtx)).toBe(false)
    expect(campusReplyActionScopeUnchanged('/campus#office', supervisorCtx, disabledCtx)).toBe(false)
    expect(campusReplyActionScopeUnchanged('/campus#office', studentCtx, studentCtx)).toBe(false)
    expect(campusReplyActionScopeUnchanged('/campus#office', adminCtx, adminCtx)).toBe(false)
    expect(campusReplyActionScopeUnchanged('/campus#office', disabledCtx, disabledCtx)).toBe(false)
    expect(campusReplyActionVisible('/campus#office', studentCtx)).toBe(false)
    expect(campusReplyActionVisible('/campus#office', adminCtx)).toBe(false)
    expect(campusReplyActionVisible('/campus#office', { role: 'GUEST', name: null, programs: [], cards: [] })).toBe(false)
  })

  test('routing precision: explicit supervision appointment opens office ONLY; general/ambiguous appointment and multi-section clauses clarify instead of guessing', () => {
    const officeAction = { kind: 'open_supervisor_desk', scope: 'account', section: 'office' } as const
    const genericAction = { kind: 'open_supervisor_desk', scope: 'account' } as const
    const studentsAction = { kind: 'open_supervisor_desk', scope: 'account', section: 'students' } as const
    const lecturesAction = { kind: 'open_supervisor_desk', scope: 'account', section: 'lectures' } as const
    const reviewAction = { kind: 'open_supervisor_desk', scope: 'account', section: 'review' } as const

    // 1. Explicit supervisor direct-office / appointment clauses MUST open section=office ONLY
    for (const clause of [
      'افتحلي المكتب المباشر لمراجعة الموعد',
      'افتح طلب الموعد المعلق',
      'افتحلي موعد الإشراف',
      'افتحلي طلبات الموعد',
      'افتحلي مواعيد الإشراف',
      'افتحلي طلبات المكتب',
      'افتح المكتب المباشر',
    ]) {
      expect(verifyCampusActionClauseCompatibility(officeAction, clause, 'SUPERVISOR'), `office:${clause}`).toBeUndefined()
      expect(verifyCampusActionClauseCompatibility(genericAction, clause, 'SUPERVISOR'), `generic:${clause}`).toBe(
        'action_section_mismatch',
      )
      expect(verifyCampusActionClauseCompatibility(studentsAction, clause, 'SUPERVISOR'), `students:${clause}`).toBe(
        'action_section_mismatch',
      )
      expect(verifyCampusActionClauseCompatibility(lecturesAction, clause, 'SUPERVISOR'), `lectures:${clause}`).toBe(
        'action_section_mismatch',
      )
      expect(verifyCampusActionClauseCompatibility(reviewAction, clause, 'SUPERVISOR'), `review:${clause}`).toBe(
        'action_section_mismatch',
      )
    }

    // 2. General / ambiguous appointments (not tied explicitly to direct office / supervision booking) MUST clarify
    for (const ambiguous of [
      'افتحلي الموعد',
      'افتح الموعد العام',
      'افتحلي المواعيد',
      'افتح مواعيدي',
      'افتح موعد الاجتماع',
      'افتح موعد المناقشة',
    ]) {
      expect(verifyCampusActionClauseCompatibility(officeAction, ambiguous, 'SUPERVISOR'), `amb-office:${ambiguous}`).toBe(
        'action_section_mismatch',
      )
      expect(verifyCampusActionClauseCompatibility(genericAction, ambiguous, 'SUPERVISOR'), `amb-generic:${ambiguous}`).toBe(
        'action_section_mismatch',
      )
    }

    // 3. Multi-section clauses MUST clarify rather than silently opening one section
    for (const multi of [
      'افتح المكتب المباشر وطلابي والمتابعة',
      'افتح محاضراتي والمكتب المباشر',
      'افتح مراجعة الدرجات والالتماسات وطلابي والمتابعة',
      'افتح محاضراتي وموعد الإشراف',
    ]) {
      expect(verifyCampusActionClauseCompatibility(officeAction, multi, 'SUPERVISOR'), `multi-office:${multi}`).toBe(
        'action_section_mismatch',
      )
      expect(verifyCampusActionClauseCompatibility(genericAction, multi, 'SUPERVISOR'), `multi-generic:${multi}`).toBe(
        'action_section_mismatch',
      )
      expect(verifyCampusActionClauseCompatibility(studentsAction, multi, 'SUPERVISOR'), `multi-students:${multi}`).toBe(
        'action_section_mismatch',
      )
      expect(verifyCampusActionClauseCompatibility(lecturesAction, multi, 'SUPERVISOR'), `multi-lectures:${multi}`).toBe(
        'action_section_mismatch',
      )
    }

    // 4. Explicit lecture appointment does not open direct office; general desk and named non-office sections still work
    expect(verifyCampusActionClauseCompatibility(officeAction, 'افتح موعد المحاضرة', 'SUPERVISOR')).toBe(
      'action_section_mismatch',
    )
    expect(verifyCampusActionClauseCompatibility(lecturesAction, 'افتح موعد المحاضرة', 'SUPERVISOR')).toBeUndefined()
    expect(verifyCampusActionClauseCompatibility(genericAction, 'افتح مكتب الإشراف', 'SUPERVISOR')).toBeUndefined()
    expect(verifyCampusActionClauseCompatibility(officeAction, 'افتح مكتب الإشراف', 'SUPERVISOR')).toBe('action_section_mismatch')
    expect(verifyCampusActionClauseCompatibility(officeAction, 'افتح مراجعة الدرجات والالتماسات', 'SUPERVISOR')).toBe(
      'action_section_mismatch',
    )
  })

  test('shared understanding keeps supervisor compound read + office action independent, rejects negated clauses, and clarifies ambiguous appointments without losing read', async () => {
    const question = 'كم طلب موعد معلق عندي، وافتحلي المكتب المباشر لمراجعة الموعد؟'
    const result = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: question, desk: 'academic-supervisor' }],
      'SUPERVISOR',
      async () =>
        JSON.stringify({
          mode: 'tools',
          decisions: [
            {
              index: 1,
              text: 'كم طلب موعد معلق عندي',
              polarity: 'positive',
              owner: 'self',
              service: 'supervisor.students',
              scope: 'account',
              field: 'pendingAppointmentRequests',
              counterScope: { topic: 'office_request', state: 'requested', period: null },
            },
            {
              index: 1,
              text: 'افتحلي المكتب المباشر لمراجعة الموعد',
              polarity: 'positive',
              owner: 'self',
              scope: 'account',
              action: { kind: 'open_supervisor_desk', section: 'office' },
            },
          ],
        }),
    )

    expect(result.clauseDecisions).toHaveLength(2)
    expect(result.clauseDecisions[0].service).toBe('supervisor.students')
    expect(result.clauseDecisions[0].field).toBe('pendingAppointmentRequests')
    expect(result.clauseDecisions[1].action).toEqual({
      kind: 'open_supervisor_desk',
      scope: 'account',
      section: 'office',
    })

    // Ambiguous general appointment in compound question clarifies action while preserving valid read
    const ambigQ = 'كم طلب موعد معلق عندي، وافتحلي الموعد العام؟'
    const ambig = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: ambigQ, desk: 'academic-supervisor' }],
      'SUPERVISOR',
      async () =>
        JSON.stringify({
          mode: 'tools',
          decisions: [
            {
              index: 1,
              text: 'كم طلب موعد معلق عندي',
              polarity: 'positive',
              owner: 'self',
              service: 'supervisor.students',
              scope: 'account',
              field: 'pendingAppointmentRequests',
              counterScope: { topic: 'office_request', state: 'requested', period: null },
            },
            {
              index: 1,
              text: 'افتحلي الموعد العام',
              polarity: 'positive',
              owner: 'self',
              scope: 'account',
              action: { kind: 'open_supervisor_desk', section: 'office' },
            },
          ],
        }),
    )
    expect(ambig.clauseDecisions).toHaveLength(2)
    expect(ambig.clauseDecisions[0].field).toBe('pendingAppointmentRequests')
    expect(ambig.clauseDecisions[1].blocked).toBe('clarify')
    expect(ambig.clauseDecisions[1].clarifyReason).toBe('action_section_mismatch')
    expect(ambig.clauseDecisions.some((d) => d.action)).toBe(false)

    // Negated office open must drop the action while preserving the independent read
    const negatedQuestion = 'كم طلب موعد معلق عندي، ولا تفتح المكتب المباشر'
    const negated = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: negatedQuestion, desk: 'academic-supervisor' }],
      'SUPERVISOR',
      async () =>
        JSON.stringify({
          mode: 'tools',
          decisions: [
            {
              index: 1,
              text: 'كم طلب موعد معلق عندي',
              polarity: 'positive',
              owner: 'self',
              service: 'supervisor.students',
              scope: 'account',
              field: 'pendingAppointmentRequests',
              counterScope: { topic: 'office_request', state: 'requested', period: null },
            },
            {
              index: 1,
              text: 'تفتح المكتب المباشر',
              polarity: 'positive',
              owner: 'self',
              scope: 'account',
              action: { kind: 'open_supervisor_desk', section: 'office' },
            },
          ],
        }),
    )
    expect(negated.clauseDecisions).toHaveLength(2)
    expect(negated.clauseDecisions[0].service).toBe('supervisor.students')
    expect(negated.clauseDecisions[0].field).toBe('pendingAppointmentRequests')
    expect(negated.clauseDecisions[1].blocked).toBe('excluded')
    expect(negated.clauseDecisions[1].excludedReason).toBe('refusal')
    expect(negated.clauseDecisions.some((d) => d.action)).toBe(false)

    // Counter-witness: the same compound with the model choosing the old
    // union for an explicit appointment clause clarifies the read instead
    // of widening it, while the independent office action is preserved.
    const unionChoice = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: question, desk: 'academic-supervisor' }],
      'SUPERVISOR',
      async () =>
        JSON.stringify({
          mode: 'tools',
          decisions: [
            {
              index: 1,
              text: 'كم طلب موعد معلق عندي',
              polarity: 'positive',
              owner: 'self',
              service: 'supervisor.students',
              scope: 'account',
              field: 'pendingOfficeRequests',
              counterScope: { topic: 'office_request', state: 'pending', period: null },
            },
            {
              index: 1,
              text: 'افتحلي المكتب المباشر لمراجعة الموعد',
              polarity: 'positive',
              owner: 'self',
              scope: 'account',
              action: { kind: 'open_supervisor_desk', section: 'office' },
            },
          ],
        }),
    )
    expect(unionChoice.clauseDecisions).toHaveLength(2)
    expect(unionChoice.clauseDecisions[0].blocked).toBe('clarify')
    expect(unionChoice.clauseDecisions[0].service).toBeUndefined()
    expect(unionChoice.clauseDecisions[0].field).toBeUndefined()
    expect(unionChoice.clauseDecisions[0].clarification).toEqual({
      dimension: 'state',
      forService: 'supervisor.students',
      options: ['pendingAppointmentRequests', 'pendingOfficeRequests', 'waitingOfficeRequests'],
    })
    expect(unionChoice.fields.get(1)).toBeUndefined()
    expect(unionChoice.clauseDecisions[1].action).toEqual({
      kind: 'open_supervisor_desk',
      scope: 'account',
      section: 'office',
    })
  })

  test('authoritative lost-acknowledgement reconciliation proves exact requestKey/recordId and refuses false attribution on concurrent decision, replacement slot, or lost request', () => {
    const reconcile = (campusOffice as Record<string, unknown>).reconcileOfficeDecision as
      | ((
          pending: { lineId: string; action: 'approve' | 'cancelBooking'; appointment: string; requestKey: string; expectedChanged: string },
          card: { id: string; scope: string; booking: string | null; appointment: string | null; changed: string },
          verified?: { key: string; action: 'approve' | 'cancelBooking'; time: string; recordId: string } | null,
        ) => { outcome: string; clearError: boolean; message: string })
      | undefined

    expect(typeof reconcile).toBe('function')

    const lineId = 'a'.repeat(64)
    const slot1 = '2026-12-30T10:00:00.000Z'
    const slot2 = '2026-12-30T14:00:00.000Z'
    const keyOwn = 'req-key-own-1234567890'
    const keyOther = 'req-key-other-987654321'
    const version = '2026-12-29T10:00:00.000Z'
    const nextVersion = '2026-12-29T10:00:01.000Z'

    // 1. Real lost-ack: exact requestKey + recordId verified AND state is confirmed on exact slot -> confirmed_own
    const ownApprove = reconcile!(
      { lineId, action: 'approve', appointment: slot1, requestKey: keyOwn, expectedChanged: version },
      { id: lineId, scope: 'advisor', booking: 'confirmed', appointment: slot1, changed: version },
      { key: keyOwn, action: 'approve', time: slot1, recordId: 'ofc_123456' },
    )
    expect(ownApprove.outcome).toBe('confirmed_own')
    expect(ownApprove.clearError).toBe(true)

    // 2. Concurrent approval from ANOTHER session (booking became 'confirmed', but verifiedDecision is null or different key) -> MUST NOT attribute success to this request
    const concurrentApprove = reconcile!(
      { lineId, action: 'approve', appointment: slot1, requestKey: keyOwn, expectedChanged: version },
      { id: lineId, scope: 'advisor', booking: 'confirmed', appointment: slot1, changed: version },
      null,
    )
    expect(concurrentApprove.outcome).toBe('changed_unattributed')
    expect(concurrentApprove.clearError).toBe(true)
    expect(concurrentApprove.message).toContain('دون إثبات')

    const wrongKeyApprove = reconcile!(
      { lineId, action: 'approve', appointment: slot1, requestKey: keyOwn, expectedChanged: version },
      { id: lineId, scope: 'advisor', booking: 'confirmed', appointment: slot1, changed: version },
      { key: keyOther, action: 'approve', time: slot1, recordId: 'ofc_other' },
    )
    expect(wrongKeyApprove.outcome).toBe('changed_unattributed')

    // 3. Replacement appointment booked by student after cancelling slot1 (without own proof) -> replaced_unattributed
    const replacementSlot = reconcile!(
      { lineId, action: 'cancelBooking', appointment: slot1, requestKey: keyOwn, expectedChanged: version },
      { id: lineId, scope: 'advisor', booking: 'requested', appointment: slot2, changed: version },
      null,
    )
    expect(replacementSlot.outcome).toBe('replaced_unattributed')
    expect(replacementSlot.clearError).toBe(true)
    expect(replacementSlot.message).toContain('وقت مختلف')
    expect(replacementSlot.message).toContain('دون إثبات')

    // 4. Student cancelled before supervisor approve reached server -> changed_unattributed (never claims approve succeeded)
    const studentCancelled = reconcile!(
      { lineId, action: 'approve', appointment: slot1, requestKey: keyOwn, expectedChanged: version },
      { id: lineId, scope: 'advisor', booking: null, appointment: null, changed: version },
      null,
    )
    expect(studentCancelled.outcome).toBe('changed_unattributed')
    expect(studentCancelled.message).toContain('دون إثبات')

    // 5. Own approve committed, then student cancelled before poll -> current record is cancelled, so MUST NOT claim confirmed
    const approvedThenCancelled = reconcile!(
      { lineId, action: 'approve', appointment: slot1, requestKey: keyOwn, expectedChanged: version },
      { id: lineId, scope: 'advisor', booking: null, appointment: null, changed: version },
      { key: keyOwn, action: 'approve', time: slot1, recordId: 'ofc_123456' },
    )
    expect(approvedThenCancelled.outcome).toBe('confirmed_own_state_changed')
    expect(approvedThenCancelled.message).toContain('الحالة الظاهرة للموعد لا تطابق')

    // 6. Own cancelBooking committed AND student booked a replacement slot -> confirmed_own with explicit note of new slot
    const ownCancelThenReplacement = reconcile!(
      { lineId, action: 'cancelBooking', appointment: slot1, requestKey: keyOwn, expectedChanged: version },
      { id: lineId, scope: 'advisor', booking: 'requested', appointment: slot2, changed: version },
      { key: keyOwn, action: 'cancelBooking', time: slot1, recordId: 'ofc_cancel1' },
    )
    expect(ownCancelThenReplacement.outcome).toBe('confirmed_own')
    expect(ownCancelThenReplacement.message).toContain('موعد جديد')

    // 7. Request may still be processing. The same snapshot could mean not delivered OR not yet committed.
    const lostRequest = reconcile!(
      { lineId, action: 'approve', appointment: slot1, requestKey: keyOwn, expectedChanged: version },
      { id: lineId, scope: 'advisor', booking: 'requested', appointment: slot1, changed: version },
      null,
    )
    expect(lostRequest.outcome).toBe('unchanged_unverified')
    expect(lostRequest.message).not.toContain('لم يصل القرار')
    expect(lostRequest.message).toContain('لا يمكن الجزم')
    expect(lostRequest.clearError).toBe(false)
    // Cancel/rebook at the same time: no receipt, but the old version can no longer commit.
    for (const action of ['approve', 'cancelBooking'] as const) {
      const replacedSameSlot = reconcile!(
        { lineId, action, appointment: slot1, requestKey: keyOwn, expectedChanged: version },
        { id: lineId, scope: 'advisor', booking: 'requested', appointment: slot1, changed: nextVersion },
        null,
      )
      expect(replacedSameSlot.outcome).toBe('changed_unattributed')
      expect(replacedSameSlot.clearError).toBe(true)
      expect(replacedSameSlot.message).toContain('دون إثبات')
    }
  })

  test('only marked official pre-commit rejection statuses are definite; proxy and unknown responses stay uncertain', () => {
    for (const status of [401, 403, 409, 413]) {
      expect(campusOffice.isOfficeDefiniteRejection(status, '1')).toBe(true)
      expect(campusOffice.isOfficeDefiniteRejection(status, null)).toBe(false)
    }
    for (const status of [400, 404, 408, 425, 429, 500, 503]) {
      expect(campusOffice.isOfficeDefiniteRejection(status, '1')).toBe(false)
    }
  })

  test('only a verification poll that started for the exact actor, line, action, appointment and request key can resolve it', () => {
    const pending = { actorId: 'actor-1', lineId: 'line-1', action: 'approve', appointment: '2026-12-30T10:00:00.000Z', requestKey: 'req-key-own-1234567890', expectedChanged: '2026-12-29T10:00:00.000Z' } as const
    const matched = campusOffice.matchesOfficeVerificationPoll
    expect(matched(undefined, pending, pending.actorId, pending.lineId)).toBe(false) // stale ordinary poll
    expect(matched({ ...pending, requestKey: 'old-request-key-1234' }, pending, pending.actorId, pending.lineId)).toBe(false)
    expect(matched({ ...pending, action: 'cancelBooking' }, pending, pending.actorId, pending.lineId)).toBe(false)
    expect(matched({ ...pending, expectedChanged: '2026-12-29T10:00:01.000Z' }, pending, pending.actorId, pending.lineId)).toBe(false)
    expect(matched({ ...pending, appointment: '2026-12-30T14:00:00.000Z' }, pending, pending.actorId, pending.lineId)).toBe(false)
    expect(matched(pending, pending, 'actor-2', pending.lineId)).toBe(false)
    expect(matched(pending, pending, pending.actorId, 'line-2')).toBe(false)
    expect(matched(pending, pending, pending.actorId, pending.lineId)).toBe(true)
    expect(campusOffice.officeVerificationIdentity('actor-1', 'line-1')).not.toBe(campusOffice.officeVerificationIdentity('actor-2', 'line-1'))
    expect(campusOffice.officeVerificationIdentity('actor-1', 'line-1')).not.toBe(campusOffice.officeVerificationIdentity('actor-1', 'line-2'))
  })
})

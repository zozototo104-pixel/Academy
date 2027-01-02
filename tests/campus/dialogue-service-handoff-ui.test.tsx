import { describe, expect, test } from 'bun:test'
import { campusPublicReplyAction, campusReplyActionScopeUnchanged } from '../../src/components/campus/campus-reply-action-scope'
import { campusPartPresentation, campusPresentationParts } from '../../src/components/campus/campus-reply-outcome'
import { canOpenService, serviceSource } from '../../src/components/campus/CampusService'
import { isAllowedCampusServiceHref } from '../../src/lib/campus-dialogue-actions'
import type { CampusContext } from '../../src/lib/campus-context'

const activeProgram = {
  id: 'prog-a',
  title: 'دبلوم الإدارة التطبيقية',
  supervisor: 'د. سليم',
  state: 'active' as const,
  study: true,
  lectures: false,
}

const studentCtx: CampusContext = {
  role: 'STUDENT',
  name: 'طالب الاختبار',
  programs: [activeProgram],
  cards: [
    {
      desk: 'finance-scholarships',
      title: 'فاتورة FX-1',
      detail: 'غير مدفوعة',
      label: 'مراجعة الفاتورة',
      href: '/dashboard?tab=payments&invoice=FX-1',
      programId: 'prog-a',
    },
  ],
}

const supervisorCtx: CampusContext = {
  role: 'SUPERVISOR',
  name: 'مشرف الاختبار',
  programs: [],
  cards: [],
}

const adminCtx: CampusContext = {
  role: 'ADMIN',
  name: 'مدير الاختبار',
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

describe('Phase 2 — Dialogue-to-Official-Service UI Handoff Guards', () => {
  test('RED->GREEN: click-time scope check enforces role boundaries and cohorts/thesis programme scope', () => {
    // Role-mismatched destinations must be rejected even if they are allowlisted routes
    expect(campusReplyActionScopeUnchanged('/admin?tab=campus&section=now', studentCtx, studentCtx)).toBe(false)
    expect(campusReplyActionScopeUnchanged('/admin?tab=campus', supervisorCtx, supervisorCtx)).toBe(false)
    expect(campusReplyActionScopeUnchanged('/supervisor?section=students', studentCtx, studentCtx)).toBe(false)
    expect(campusReplyActionScopeUnchanged('/supervisor?section=students', adminCtx, adminCtx)).toBe(false)
    expect(campusReplyActionScopeUnchanged('/dashboard?tab=payments', adminCtx, adminCtx)).toBe(false)
    expect(campusReplyActionScopeUnchanged('/dashboard?tab=payments', supervisorCtx, supervisorCtx)).toBe(false)
    expect(campusReplyActionScopeUnchanged('/dashboard/program/prog-a?section=assignments', adminCtx, adminCtx)).toBe(false)
    expect(campusReplyActionScopeUnchanged('/dashboard/program/prog-a?section=exams', supervisorCtx, supervisorCtx)).toBe(false)
    expect(campusReplyActionScopeUnchanged('/exam/exam-1', supervisorCtx, supervisorCtx)).toBe(false)
    expect(campusReplyActionScopeUnchanged('/apply?program=prog-a', adminCtx, adminCtx)).toBe(false)
    expect(campusReplyActionScopeUnchanged('/apply?program=prog-a', supervisorCtx, supervisorCtx)).toBe(false)
    expect(campusReplyActionScopeUnchanged('/dashboard?tab=payments', disabledCtx, disabledCtx)).toBe(false)
    expect(campusReplyActionScopeUnchanged('/apply?program=prog-a', disabledCtx, disabledCtx)).toBe(false)

    // Programme-scoped cohorts/thesis links must reject when programme state changes or disappears
    expect(
      campusReplyActionScopeUnchanged('/campus/counter/cohorts?programId=prog-a', studentCtx, {
        ...studentCtx,
        programs: [{ ...activeProgram, state: 'EXPIRED' }],
      }),
    ).toBe(false)
    expect(
      campusReplyActionScopeUnchanged('/campus/counter/cohorts?programId=prog-a', studentCtx, {
        ...studentCtx,
        programs: [],
      }),
    ).toBe(false)

    // Valid role-matched destinations remain allowed when unchanged
    expect(campusReplyActionScopeUnchanged('/admin?tab=campus&section=now', adminCtx, adminCtx)).toBe(true)
    expect(campusReplyActionScopeUnchanged('/supervisor?section=students', supervisorCtx, supervisorCtx)).toBe(true)
    expect(campusReplyActionScopeUnchanged('/dashboard?tab=payments', studentCtx, studentCtx)).toBe(true)
    expect(campusReplyActionScopeUnchanged('/dashboard/program/prog-a?section=assignments', studentCtx, studentCtx)).toBe(true)
    expect(campusReplyActionScopeUnchanged('/dashboard/program/prog-a?section=exams', studentCtx, studentCtx)).toBe(true)
    expect(campusReplyActionScopeUnchanged('/dashboard/program/prog-a?section=units', studentCtx, studentCtx)).toBe(true)
    expect(campusReplyActionScopeUnchanged('/dashboard/program/prog-a?tab=supervision', studentCtx, studentCtx)).toBe(true)
    expect(campusReplyActionScopeUnchanged('/verify', studentCtx, studentCtx)).toBe(true)
    expect(campusReplyActionScopeUnchanged('/verify', supervisorCtx, supervisorCtx)).toBe(true)
    expect(campusReplyActionScopeUnchanged('/verify', adminCtx, adminCtx)).toBe(true)
  })

  test('Rejects external, protocol-relative, script, API, and unapproved internal destinations in dialogue parts', () => {
    const hostileWire = [
      {
        index: 1,
        outcome: 'confirmation_required',
        answer: 'راجع الخدمة الرسمية.',
        actions: [
          { href: 'https://evil.invalid/steal', label: 'خارجي' },
          { href: '//evil.invalid/proto', label: 'بروتوكول نسبي' },
          { href: 'javascript:alert(1)', label: 'سكربت' },
          { href: '/api/payments/proofs', label: 'مسار API' },
          { href: '/admin/secret-panel', label: 'مسار غير معتمد' },
          { href: '/verify', label: 'التحقق من الشهادات' },
        ],
      },
    ]

    const safeParts = campusPresentationParts(hostileWire)
    expect(safeParts).toHaveLength(1)
    const presented = campusPartPresentation(hostileWire, true)
    const renderedAllowed = presented[0].actions.filter(
      ({ href }) => canOpenService(href) || href === '/campus' || href === '/campus#review',
    )
    expect(renderedAllowed).toEqual([{ href: '/verify', label: 'التحقق من الشهادات' }])

    for (const bad of [
      'https://evil.invalid/steal',
      '//evil.invalid/proto',
      'javascript:alert(1)',
      '/api/payments/proofs',
      '/admin/secret-panel',
      '/dashboard?tab=unknown',
    ]) {
      expect(canOpenService(bad)).toBe(false)
      expect(isAllowedCampusServiceHref(bad)).toBe(false)
      expect(serviceSource(bad)).toBeNull()
      expect(campusPublicReplyAction(bad)).toBe(false)
      expect(campusReplyActionScopeUnchanged(bad, studentCtx, studentCtx)).toBe(false)
    }
  })

  test('Denied, clarify, and empty parts never promote actions to clickable services', () => {
    for (const outcome of ['denied', 'clarify', 'empty'] as const) {
      const wire = [
        {
          index: 1,
          outcome,
          answer: 'غير متاح.',
          actions: [{ href: '/dashboard?tab=payments', label: 'المالية' }],
        },
      ]
      const presented = campusPartPresentation(wire, true)
      expect(presented[0].actions).toEqual([])
    }
  })

  test('All required official service routes map strictly to approved in-campus sources', () => {
    expect(serviceSource('/apply?program=prog-a')).toBe('/apply?program=prog-a')
    expect(serviceSource('/dashboard?tab=payments')).toBe('/campus/counter/payments')
    expect(serviceSource('/dashboard?tab=payments&invoice=FX-1')).toBe('/campus/counter/payments?invoice=FX-1')
    expect(serviceSource('/dashboard/program/prog-a?section=units')).toBe('/dashboard/program/prog-a?section=units&campusProgramScope=1')
    expect(serviceSource('/dashboard/program/prog-a?section=assignments')).toBe('/campus/work/prog-a/assignments')
    expect(serviceSource('/dashboard/program/prog-a?section=exams')).toBe('/campus/work/prog-a/exams')
    expect(serviceSource('/dashboard/program/prog-a?tab=supervision')).toBe('/dashboard/program/prog-a?tab=supervision&campusProgramScope=1')
    expect(serviceSource('/verify')).toBe('/verify')
    expect(serviceSource('/supervisor?section=students')).toBe('/campus/counter/supervisor?section=students')
    expect(serviceSource('/admin?tab=campus&section=now')).toBe('/campus/counter/admin?section=now')
  })
})

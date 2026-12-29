import type { CampusContext } from './campus-context'
import type { CampusBoundScope, CampusReadBinding } from './campus-read-binding'
import { isSupervisorServiceHref } from './supervisor-service-target'
import {
  campusAccountScopeWouldBroaden,
  isCampusProgrammeFilterRef,
  isCampusProgrammeRef,
  resolveCampusPublicProgramRef,
  resolveCampusStudentProgrammeScope,
  type CampusProgrammeFilterRef,
  type CampusProgrammeRef,
  type CampusProgrammeTarget,
} from './campus-dialogue-programme-scope'

export const CAMPUS_OFFICIAL_ACTION_KINDS = [
  'apply_program',
  'track_application',
  'open_support_contact',
  'open_login',
  'open_password_recovery',
  'open_certificate_verify',
  'open_payments',
  'open_exams',
  'open_appeals',
  'open_reopen_exam_appeal',
  'open_reopen_assignment_appeal',
  'open_extension_request',
  'open_assignments',
  'open_units',
  'open_lectures',
  'open_supervision',
  'open_thesis',
  'open_cohorts',
  'open_certificates',
  'open_researcher',
  'open_transcript',
  'open_director',
  'open_supervisor_desk',
  'open_admin_campus',
  'open_admin_admissions',
] as const

export type CampusOfficialActionKind = (typeof CAMPUS_OFFICIAL_ACTION_KINDS)[number]
export type CampusSupervisorDeskSection = 'students' | 'lectures' | 'review' | 'office'
export type CampusAdminCampusSection =
  | 'now'
  | 'study'
  | 'requests'
  | 'staff'
  | 'announcements'
  | 'voice'
  | 'library'
  | 'prices'
  | 'graduation'

export type CampusActionRequest = Readonly<{
  kind: CampusOfficialActionKind
  scope: 'public' | 'account' | 'programme'
  programmeRef?: CampusProgrammeRef | CampusProgrammeFilterRef
  section?: CampusSupervisorDeskSection | CampusAdminCampusSection
}>

const supervisorSections = ['students', 'lectures', 'review', 'office'] as const
const adminSections = ['now', 'study', 'requests', 'staff', 'announcements', 'voice', 'library', 'prices', 'graduation'] as const
const publicActions = new Set<CampusOfficialActionKind>([
  'apply_program',
  'track_application',
  'open_support_contact',
  'open_login',
  'open_password_recovery',
  'open_certificate_verify',
])
const studentAccountOrProgrammeActions = new Set<CampusOfficialActionKind>([
  'open_payments',
  'open_cohorts',
  'open_transcript',
])
const studentProgrammeOnlyActions = new Set<CampusOfficialActionKind>([
  'open_exams',
  'open_appeals',
  'open_reopen_exam_appeal',
  'open_reopen_assignment_appeal',
  'open_extension_request',
  'open_assignments',
  'open_units',
  'open_lectures',
  'open_supervision',
  'open_thesis',
])
const studentAccountOnlyActions = new Set<CampusOfficialActionKind>([
  'open_certificates',
  'open_researcher',
])

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)

/** Server-safe mirror of CampusService's canOpenService allowlist (no React/client import). */
export function isAllowedCampusServiceHref(href: string): boolean {
  return (
    isSupervisorServiceHref(href) ||
    [
      '/campus/director',
      '/verify',
      '/contact',
      '/login',
      '/forgot-password',
      '/dashboard',
      '/campus/graduation',
      '/campus/counter/cohorts',
      '/directory',
      '/agent',
    ].includes(href) ||
    /^\/campus\/work\/[a-zA-Z0-9_-]+\/assignments\?item=[a-zA-Z0-9_-]+$/.test(href) ||
    /^\/campus\/counter\/cohorts\?programId=[a-zA-Z0-9_-]+$/.test(href) ||
    /^\/campus\/meeting\/claimed\/[a-zA-Z0-9_-]+$/.test(href) ||
    /^\/campus\/graduation\/[a-zA-Z0-9_-]+$/.test(href) ||
    /^\/research\/[a-zA-Z0-9_-]+$/.test(href) ||
    /^\/exam\/[a-zA-Z0-9_-]+(?:\?kind=final)?$/.test(href) ||
    /^\/dashboard\/program\/[a-zA-Z0-9_-]+\?tab=supervision&campusMeeting=1$/.test(href) ||
    /^\/admin\?tab=(?:grading-review|admissions|lectures|finance|certs|academic-research|thesis|attempts|supervisors)$/.test(
      href,
    ) ||
    /^\/admin\?tab=campus(?:&section=(?:now|study|requests|staff|announcements|voice|library|prices|graduation))?$/.test(
      href,
    ) ||
    href === '/admin' ||
    /^\/supervisor(?:\?section=(?:students|lectures|review))?$/.test(href) ||
    /^\/unit\/[a-zA-Z0-9_-]+$/.test(href) ||
    /^\/campus\/lectures\/[a-zA-Z0-9_-]+(?:\?view=(?:meetings|recordings|papers))?$/.test(href) ||
    /^\/dashboard\/program\/[a-zA-Z0-9_-]+(?:\?(?:tab=(?:lectures|supervision|thesis)|section=(?:schedule|books|guides|assignments|units|exams|appeals)))?$/.test(
      href,
    ) ||
    /^\/dashboard\?tab=(?:certs|thesis|researcher|lectures|messages|supervision)$/.test(href) ||
    /^\/dashboard\?tab=transcript(?:&programId=[a-zA-Z0-9_-]{1,128}(?:&enrollmentId=[a-zA-Z0-9_-]{1,128})?)?$/.test(
      href,
    ) ||
    /^\/apply(?:\?(?:program=[^&#\s]+|tab=track))?$/.test(href) ||
    /^\/dashboard\?tab=payments&plan=[a-zA-Z0-9_-]+$/.test(href) ||
    /^\/dashboard\?tab=payments(?:&invoice=[^&#\s]+(?:&waiver=1)?)?$/.test(href)
  )
}

export function isCampusPublicAction(kind: CampusOfficialActionKind): boolean {
  return publicActions.has(kind)
}

export function campusActionSupportedScopes(kind: CampusOfficialActionKind, role: string): readonly ('public' | 'account' | 'programme')[] {
  if (publicActions.has(kind)) {
    if (kind === 'apply_program' && ['ADMIN', 'SUPERVISOR', 'DISABLED'].includes(role)) return []
    return ['public']
  }
  if (studentAccountOnlyActions.has(kind)) return role === 'STUDENT' ? ['account'] : []
  if (studentProgrammeOnlyActions.has(kind)) return role === 'STUDENT' ? ['programme'] : []
  if (studentAccountOrProgrammeActions.has(kind)) return role === 'STUDENT' ? ['account', 'programme'] : []
  if (kind === 'open_director') return ['STUDENT', 'VISITOR', 'SUPERVISOR'].includes(role) ? ['account'] : []
  if (kind === 'open_supervisor_desk') return role === 'SUPERVISOR' ? ['account'] : []
  if (kind === 'open_admin_campus' || kind === 'open_admin_admissions') return role === 'ADMIN' ? ['account'] : []
  return []
}

const actionLabels: Readonly<Record<CampusOfficialActionKind, string>> = {
  apply_program: 'فتح نموذج الالتحاق داخل المقر',
  track_application: 'فتح متابعة طلب الالتحاق داخل المقر',
  open_support_contact: 'فتح التواصل مع الأكاديمية داخل المقر',
  open_login: 'فتح تسجيل الدخول داخل المقر',
  open_password_recovery: 'فتح استعادة كلمة المرور داخل المقر',
  open_certificate_verify: 'فتح التحقق من الشهادات داخل المقر',
  open_payments: 'فتح المالية والمدفوعات داخل المقر',
  open_exams: 'فتح امتحانات البرنامج داخل المقر',
  open_appeals: 'فتح اعتراضات الدرجات داخل المقر',
  open_reopen_exam_appeal: 'فتح التماس إعادة فتح الامتحان داخل المقر',
  open_reopen_assignment_appeal: 'فتح التماس إعادة فتح الواجب داخل المقر',
  open_extension_request: 'فتح طلب تمديد المهلة داخل المقر',
  open_assignments: 'فتح واجبات البرنامج داخل المقر',
  open_units: 'فتح وحدات البرنامج داخل المقر',
  open_lectures: 'فتح محاضرات البرنامج داخل المقر',
  open_supervision: 'فتح الإشراف داخل المقر',
  open_thesis: 'فتح بحث التخرج داخل المقر',
  open_cohorts: 'فتح الدفعات داخل المقر',
  open_certificates: 'فتح الشهادات داخل المقر',
  open_researcher: 'فتح بوابة الباحث داخل المقر',
  open_transcript: 'فتح السجل الأكاديمي داخل المقر',
  open_director: 'فتح مكتب الدكتور محمد داخل المقر',
  open_supervisor_desk: 'فتح مكتب الإشراف داخل المقر',
  open_admin_campus: 'فتح إدارة المقر',
  open_admin_admissions: 'مراجعة طلبات الالتحاق',
}

export function allowedCampusActions(role: string) {
  return CAMPUS_OFFICIAL_ACTION_KINDS.flatMap(kind => {
    const scopes = campusActionSupportedScopes(kind, role)
    if (!scopes.length) return []
    return [{
      kind,
      scopes,
      ...(kind === 'apply_program' ? { optionalProgrammeRef: ['none', 'named', 'prior', 'selected'] } : {}),
      ...(studentProgrammeOnlyActions.has(kind) || studentAccountOrProgrammeActions.has(kind)
        ? { programmeRef: 'required when scope is programme: selected/named/prior/only' }
        : {}),
      ...(kind === 'open_supervisor_desk' ? { optionalSection: supervisorSections } : {}),
      ...(kind === 'open_admin_campus' ? { optionalSection: adminSections } : {}),
    }]
  })
}

export function parseCampusActionRequest(
  role: string,
  scope: unknown,
  value: unknown,
): CampusActionRequest | undefined {
  if (!isRecord(value) || typeof value.kind !== 'string') return undefined
  if (!(CAMPUS_OFFICIAL_ACTION_KINDS as readonly string[]).includes(value.kind)) return undefined
  const kind = value.kind as CampusOfficialActionKind
  const scopes = campusActionSupportedScopes(kind, role)
  if (!scopes.length || typeof scope !== 'string' || !scopes.includes(scope as 'public' | 'account' | 'programme')) {
    return undefined
  }
  const typedScope = scope as 'public' | 'account' | 'programme'
  const allowedKeys = new Set<string>(['kind'])
  if (kind === 'apply_program') allowedKeys.add('programmeRef')
  if (typedScope === 'programme') allowedKeys.add('programmeRef')
  if (kind === 'open_supervisor_desk' || kind === 'open_admin_campus') allowedKeys.add('section')
  if (Object.keys(value).some(k => !allowedKeys.has(k))) return undefined

  let programmeRef: CampusProgrammeRef | CampusProgrammeFilterRef | undefined
  if (kind === 'apply_program') {
    if (Object.hasOwn(value, 'programmeRef')) {
      if (!isCampusProgrammeFilterRef(value.programmeRef)) return undefined
      programmeRef = value.programmeRef
    }
  } else if (typedScope === 'programme') {
    if (!isCampusProgrammeRef(value.programmeRef)) return undefined
    programmeRef = value.programmeRef
  }

  let section: CampusSupervisorDeskSection | CampusAdminCampusSection | undefined
  if (Object.hasOwn(value, 'section')) {
    if (kind === 'open_supervisor_desk') {
      if (typeof value.section !== 'string' || !(supervisorSections as readonly string[]).includes(value.section)) {
        return undefined
      }
      section = value.section as CampusSupervisorDeskSection
    } else if (kind === 'open_admin_campus') {
      if (typeof value.section !== 'string' || !(adminSections as readonly string[]).includes(value.section)) {
        return undefined
      }
      section = value.section as CampusAdminCampusSection
    } else {
      return undefined
    }
  }

  return {
    kind,
    scope: typedScope,
    ...(programmeRef ? { programmeRef } : {}),
    ...(section ? { section } : {}),
  }
}

export function resolveCampusActionScope(
  action: CampusActionRequest,
  binding: CampusReadBinding,
  programmes: readonly CampusProgrammeTarget[],
  currentText: string,
  previousText: string | undefined,
  selectedId: string | undefined,
): { kind: 'public'; programId?: string } | { kind: 'account' } | { kind: 'programme'; programId: string } | { kind: 'clarify' | 'denied' } {
  if (isCampusPublicAction(action.kind)) {
    if (action.kind === 'apply_program' && ['ADMIN', 'SUPERVISOR', 'DISABLED'].includes(binding.role)) {
      return { kind: 'denied' }
    }
    if (action.kind === 'apply_program') {
      // Match against all known records before checking publication, so a
      // private/same-name reference cannot be mistaken for a public one.
      const publicPrograms = programmes
      const resolved = resolveCampusPublicProgramRef(
        (action.programmeRef ?? 'none') as CampusProgrammeFilterRef,
        binding.publicProgramIds,
        publicPrograms,
        currentText,
        previousText,
        selectedId,
      )
      if (resolved.kind === 'clarify') return { kind: 'clarify' }
      return resolved.kind === 'programme' ? { kind: 'public', programId: resolved.programId } : { kind: 'public' }
    }
    return { kind: 'public' }
  }
  const scopes = campusActionSupportedScopes(action.kind, binding.role)
  if (!scopes.includes(action.scope) || !binding.actorId) return { kind: 'denied' }
  if (action.scope === 'programme') {
    return resolveCampusStudentProgrammeScope(
      'programme',
      action.programmeRef as CampusProgrammeRef | undefined,
      binding,
      programmes,
      currentText,
      previousText,
      selectedId,
    )
  }
  if (binding.role === 'STUDENT' && studentAccountOrProgrammeActions.has(action.kind) &&
    campusAccountScopeWouldBroaden(currentText, previousText, programmes)) return { kind: 'clarify' }
  return { kind: 'account' }
}

import type { CampusReplyAction } from './campus-dialogue-contract'
export type CampusActionResolution =
  | { status: 'confirmation_required'; action: CampusReplyAction; message: string }
  | { status: 'clarify' | 'denied'; message: string }

const confirmNote = ' هذا يفتح الخدمة الرسمية داخل المقر فقط؛ لن يُنفَّذ أي إرسال أو تعديل أو دفع أو بدء امتحان إلا بعد تأكيدك الصريح داخلها.'

/**
 * Maps a server-verified action request to its exact official in-campus route.
 * Zero DB mutations occur here. The user must open the official service and
 * confirm explicitly inside it.
 */
export function resolveCampusOfficialAction(
  action: CampusActionRequest,
  scope: CampusBoundScope,
  context: CampusContext,
): CampusActionResolution {
  const allowedScopes = campusActionSupportedScopes(action.kind, scope.role)
  if (!allowedScopes.includes(action.scope) || scope.kind !== action.scope) {
    return { status: 'denied', message: 'هذه الخدمة الرسمية غير متاحة ضمن صلاحية جلستك الحالية.' }
  }

  let href: string | undefined
  let planProgramId: string | undefined
  let label = actionLabels[action.kind]

  switch (action.kind) {
    case 'apply_program':
      if (['ADMIN', 'SUPERVISOR', 'DISABLED'].includes(scope.role)) {
        return { status: 'denied', message: 'فتح طلب الالتحاق غير متاح من دور حسابك الحالي.' }
      }
      href = scope.programId ? '/apply?program=' + encodeURIComponent(scope.programId) : '/apply'
      if (scope.programId) {
        const title = context.cards.find(c => c.programId === scope.programId)?.title
        if (title) label = 'فتح طلب الالتحاق · ' + title
      }
      break
    case 'track_application':
      href = '/apply?tab=track'
      break
    case 'open_support_contact':
      href = '/contact'
      break
    case 'open_login':
      href = '/login'
      break
    case 'open_password_recovery':
      href = '/forgot-password'
      break
    case 'open_certificate_verify':
      href = '/verify'
      break
    case 'open_payments':
      if (scope.kind === 'programme') {
        if (scope.admissionIds.length > 1) {
          return { status: 'clarify', message: 'يظهر أكثر من طلب قبول لهذا البرنامج؛ حدّد الطلب أو افتح المالية لعرضها.' }
        }
        if (scope.admissionIds.length === 1) {
          if (!scope.programId) return { status: 'clarify', message: 'حدّد البرنامج المطلوب لمراجعة خطته.' }
          planProgramId = scope.programId
          href = '/dashboard?tab=payments&plan=' + encodeURIComponent(scope.admissionIds[0])
        } else if (scope.enrollmentIds.length === 1 && context.programs.length <= 1) {
          href = '/dashboard?tab=payments'
        } else if (scope.enrollmentIds.length >= 1) {
          return { status: 'clarify', message: 'لا تظهر خطة رسوم مستقلة مربوطة بطلب قبول لهذا البرنامج؛ حدّد الطلب أو افتح المالية العامة لحسابك.' }
        } else {
          return { status: 'denied', message: 'لا يظهر سجل مالي مرتبط بهذا البرنامج في حسابك.' }
        }
      } else {
        href = '/dashboard?tab=payments'
      }
      break
    case 'open_exams':
    case 'open_appeals':
    case 'open_reopen_exam_appeal':
    case 'open_reopen_assignment_appeal':
    case 'open_extension_request':
    case 'open_assignments':
    case 'open_units':
    case 'open_lectures':
    case 'open_supervision':
    case 'open_thesis': {
      if (!scope.programId || !scope.enrollmentIds.length) {
        return { status: 'denied', message: 'لا يظهر تسجيل مملوك لهذا البرنامج في جلستك الحالية.' }
      }
      if (scope.enrollmentIds.length > 1) {
        return { status: 'clarify', message: 'يظهر أكثر من تسجيل لهذا البرنامج؛ حدّد التسجيل المقصود قبل فتح الخدمة.' }
      }
      const prog = context.programs.find(p => p.id === scope.programId)
      if (!prog || prog.applicantOnly || ['waiting', 'unpaid', 'pending', 'rejected'].includes(prog.state ?? '')) {
        return { status: 'denied', message: 'هذه الخدمة متاحة فقط للتسجيل المفعّل، وليست متاحة لبرنامج في حالة انتظار أو قبل السداد.' }
      }
      if (
        ['open_exams', 'open_reopen_exam_appeal', 'open_assignments', 'open_reopen_assignment_appeal', 'open_lectures', 'open_supervision', 'open_thesis'].includes(action.kind) &&
        prog.state !== 'active'
      ) {
        return { status: 'denied', message: 'فتح هذه الخدمة متاح فقط للتسجيل النشط حاليًا.' }
      }
      if (action.kind === 'open_extension_request' && prog.state !== 'active' && prog.state !== 'EXPIRED') {
        return { status: 'denied', message: 'طلب تمديد المهلة غير متاح لحالة التسجيل الحالية.' }
      }
      if (
        (action.kind === 'open_appeals' || action.kind === 'open_units') &&
        prog.state !== 'active' &&
        prog.state !== 'EXPIRED' &&
        prog.state !== 'GRADUATED'
      ) {
        return { status: 'denied', message: 'هذه الخدمة غير متاحة لحالة التسجيل الحالية.' }
      }
      const queryMap = {
        open_exams: 'section=exams',
        open_appeals: 'section=appeals',
        open_reopen_exam_appeal: 'section=exams',
        open_reopen_assignment_appeal: 'section=assignments',
        open_extension_request: 'section=schedule',
        open_assignments: 'section=assignments',
        open_units: 'section=units',
        open_lectures: 'tab=lectures',
        open_supervision: 'tab=supervision',
        open_thesis: 'tab=thesis',
      } as const
      href = '/dashboard/program/' + encodeURIComponent(scope.programId) + '?' + queryMap[action.kind]
      break
    }
    case 'open_cohorts':
      href = scope.programId
        ? '/campus/counter/cohorts?programId=' + encodeURIComponent(scope.programId)
        : '/campus/counter/cohorts'
      break
    case 'open_certificates':
      href = '/dashboard?tab=certs'
      break
    case 'open_researcher':
      href = '/dashboard?tab=researcher'
      break
    case 'open_transcript':
      if (scope.kind === 'programme') {
        if (scope.enrollmentIds.length > 1) {
          return { status: 'clarify', message: 'يظهر أكثر من تسجيل لهذا البرنامج؛ حدّد التسجيل المقصود قبل فتح السجل الأكاديمي.' }
        }
        if (scope.enrollmentIds.length !== 1 || !scope.programId) {
          return { status: 'denied', message: 'لا يظهر تسجيل مملوك لهذا البرنامج في جلستك الحالية.' }
        }
        href =
          '/dashboard?tab=transcript&programId=' +
          encodeURIComponent(scope.programId) +
          '&enrollmentId=' +
          encodeURIComponent(scope.enrollmentIds[0])
      } else {
        href = '/dashboard?tab=transcript'
      }
      break
    case 'open_director':
      if (scope.role === 'SUPERVISOR' && context.supervisorDirectorAccess !== true) {
        return { status: 'denied', message: 'مكتب الدكتور محمد غير متاح من جلستك الحالية.' }
      }
      href = '/campus/director'
      break
    case 'open_supervisor_desk':
      if (action.section === 'office') {
        href = '/campus#office'
        label = 'فتح المكتب المباشر للإشراف داخل المقر'
      } else {
        href = action.section ? '/supervisor?section=' + action.section : '/supervisor'
      }
      break
    case 'open_admin_admissions':
      if (!scope.actorId || context.role !== 'ADMIN') {
        return { status: 'denied', message: 'هذه الخدمة الرسمية غير متاحة ضمن صلاحية جلستك الحالية.' }
      }
      href = '/admin?tab=admissions'
      break
    case 'open_admin_campus':
      href = action.section ? '/admin?tab=campus&section=' + action.section : '/admin?tab=campus'
      break
  }

  if (!href || (href !== '/campus#office' && !isAllowedCampusServiceHref(href))) {
    return { status: 'denied', message: 'تعذّر التحقق من مسار الخدمة الرسمية داخل المقر.' }
  }
  return {
    status: 'confirmation_required',
    action: { href, label, ...(planProgramId ? {programId: planProgramId} : {}) },
    message: 'لإكمال طلبك، افتح «' + label + '».' + confirmNote,
  }
}

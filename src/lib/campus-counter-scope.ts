import {
  campusAdminSelectedFields, type CampusAdminField,
} from './campus-admin-fields'
import { supervisorCountLabels, type CampusSupervisorField } from './campus-supervisor-fields'

/** Fixed scope of every official counter: {topic, state, period}.
 * Derived from the official readers (campus-admin-facts /
 * campus-supervisor-facts), never from the desk or the question.
 * The desk/role is a population filter only; it never supplies a
 * topic, a state, or a period. `state:'any'` / `period:'all'` are
 * the unrestricted values: leaving them unspecified assumes nothing.
 * Every other value is restrictive and must be specified by the
 * asker (semantically, by the model) or resolved by a valid
 * clarification hint before the counter may be read. */
export type CampusCounterScope = { topic: string; state: string; period: string }
export type CampusRequestedCounterScope = {
  topic: string | null; state: string | null; period: string | null
}

const s = (topic: string, state: string, period = 'all'): CampusCounterScope =>
  ({ topic, state, period })

export const campusAdminCounterScopes = {
  activeStudents: s('student_account', 'active'),
  activeSupervisors: s('supervisor_account', 'active'),
  graduatedEnrollments: s('enrollment', 'graduated'),
  openPrograms: s('program', 'open'),
  pendingAdmissions: s('admission_application', 'pending'),
  documentsNeedReplacement: s('admission_application', 'documents_need_replacement'),
  unassignedHumanAdmissions: s('admission_application', 'unassigned_human'),
  unpaidInvoices: s('invoice', 'unpaid'),
  pendingPaymentProofs: s('payment_proof', 'pending'),
  verifiedWaiversPendingApproval: s('invoice', 'verified_waiver_pending'),
  pendingRefundRequests: s('refund_request', 'pending'),
  pendingInstallmentAppeals: s('installment_appeal', 'pending'),
  pendingExtensionRequests: s('extension_request', 'pending'),
  pendingReopenAppeals: s('reopen_appeal', 'pending'),
  pendingUnitGradeReviews: s('unit_grade_review', 'pending'),
  pendingFinalGradeReviews: s('final_grade_review', 'pending'),
  submittedLearningPlans: s('learning_plan', 'submitted'),
  collectingCohorts: s('cohort', 'collecting'),
  activeThesisSubmissions: s('thesis_submission', 'active'),
  pendingResearchSubmissions: s('research_submission', 'pending'),
  openCampusTickets: s('campus_ticket', 'open'),
  activeCampusVisitors: s('campus_visitor', 'present', 'now'),
  activeDirectorBookings: s('director_booking', 'active'),
  pendingDirectorRecommendations: s('director_recommendation', 'pending'),
  thesisFinalStageQueue: s('thesis_submission', 'final_stage'),
  thesisSubmissionsNotResultApproved: s('thesis_submission', 'not_result_approved'),
  pendingPublicationResearchSubmissions: s('research_submission', 'publication_pending'),
  pendingPeerReviewResearchSubmissions: s('research_submission', 'peer_review_pending'),
  submittedApplicationsToday: s('application', 'any', 'today'),
  submittedAdmissionsToday: s('admission_application', 'any', 'today'),
  submittedServicesToday: s('service_application', 'any', 'today'),
  resubmittedDocumentsToday: s('admission_application', 'documents_resubmitted', 'today'),
  admissionsReviewReadyAfterFeeToday: s('admission_application', 'review_ready_after_fee', 'today'),
  invoicesCreatedToday: s('invoice', 'any', 'today'),
  paymentProofsReceivedToday: s('payment_proof', 'any', 'today'),
  refundRequestsReceivedToday: s('refund_request', 'any', 'today'),
  installmentAppealsReceivedToday: s('installment_appeal', 'any', 'today'),
  paidTransactions: s('payment', 'settled'),
  paymentsSettledToday: s('payment', 'settled', 'today'),
  paymentProofsReviewedToday: s('payment_proof', 'reviewed', 'today'),
  installmentAppealsDecidedToday: s('installment_appeal', 'decided', 'today'),
  extensionRequestsReceivedToday: s('extension_request', 'any', 'today'),
  reopenAppealsReceivedToday: s('reopen_appeal', 'any', 'today'),
  unitGradeReviewAppealsReceivedToday: s('unit_grade_review', 'any', 'today'),
  finalGradeReviewAppealsReceivedToday: s('final_grade_review', 'any', 'today'),
  extensionRequestsDecidedToday: s('extension_request', 'decided', 'today'),
  reopenAppealsDecidedToday: s('reopen_appeal', 'decided', 'today'),
  unitGradeReviewsCompletedToday: s('unit_grade_review', 'completed', 'today'),
  finalGradeReviewsCompletedToday: s('final_grade_review', 'completed', 'today'),
  campusTicketsReceivedToday: s('campus_ticket', 'any', 'today'),
  campusTicketsClosedToday: s('campus_ticket', 'closed', 'today'),
  directorBookingsCreatedToday: s('director_booking', 'any', 'today'),
  directorRecommendationsReceivedToday: s('director_recommendation', 'any', 'today'),
  directorRecommendationsDecidedToday: s('director_recommendation', 'decided', 'today'),
} as const satisfies Readonly<Record<CampusAdminField, CampusCounterScope>>

export const campusSupervisorCounterScopes = {
  currentStudents: s('student', 'current'),
  currentEnrollments: s('enrollment', 'current'),
  graduatedEnrollments: s('enrollment', 'graduated'),
  expiredEnrollments: s('enrollment', 'expired'),
  pendingAssignments: s('assignment', 'pending'),
  pendingUnitGradeReviews: s('unit_grade_review', 'pending'),
  pendingFinalGradeReviews: s('final_grade_review', 'pending'),
  pendingReopenAppeals: s('reopen_appeal', 'pending'),
  pendingOfficeRequests: s('office_request', 'pending'),
  pendingAppointmentRequests: s('office_request', 'requested'),
  waitingOfficeRequests: s('office_request', 'waiting'),
  assignedTheses: s('thesis_submission', 'any'),
  submittedTheses: s('thesis_submission', 'submitted'),
  scheduledTheses: s('thesis_submission', 'scheduled'),
  approvedTheses: s('thesis_submission', 'result_approved'),
  revisionTheses: s('thesis_submission', 'needs_revision'),
  upcomingLectures: s('lecture', 'upcoming'),
  unpaidInvoices: s('invoice', 'unpaid'),
} as const satisfies Readonly<Record<CampusSupervisorField, CampusCounterScope>>

const DIMS = ['topic', 'state', 'period'] as const
type Dim = (typeof DIMS)[number]
const UNRESTRICTED: Record<Dim, string> = { topic: '', state: 'any', period: 'all' }

/** Closed vocabularies the model may report. `state:'any'` and
 * `period:'all'` are explicit total requests, distinct from null
 * (unspecified). Null is never a value and never assumed. */
function vocabulary(scopes: Readonly<Record<string, CampusCounterScope>>) {
  const values = Object.values(scopes)
  return {
    topic: new Set(values.map(v => v.topic)),
    state: new Set([...values.map(v => v.state), 'any']),
    period: new Set([...values.map(v => v.period), 'all']),
  }
}
const ADMIN_VOCAB = vocabulary(campusAdminCounterScopes)
const SUPERVISOR_VOCAB = vocabulary(campusSupervisorCounterScopes)

/** Parse the model's semantic report of what the asker specified.
 * Absent means nothing was reported specified: every dimension is
 * null, so the guard clarifies instead of assuming. A malformed
 * report is invalid, never repaired by guessing. */
export function parseCampusRequestedCounterScope(
  value: unknown, service: 'admin.transactions' | 'supervisor.students',
): CampusRequestedCounterScope | undefined | 'invalid' {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'invalid'
  const keys = Object.keys(value)
  if (keys.some(k => !(DIMS as readonly string[]).includes(k))) return 'invalid'
  const vocab = service === 'admin.transactions' ? ADMIN_VOCAB : SUPERVISOR_VOCAB
  const out = {} as Record<Dim, string | null>
  for (const dim of DIMS) {
    const v = (value as Record<string, unknown>)[dim]
    if (v === undefined || v === null) { out[dim] = null; continue }
    if (typeof v !== 'string' || !vocab[dim].has(v)) return 'invalid'
    out[dim] = v
  }
  return out
}

export type CampusCounterScopeVerdict =
  | { ok: true }
  | { ok: false; dimension: 'counter' | 'state' | 'period'; options: string[]; reason: string; scopeUnavailable?: true }

function optionsFor(
  scopes: Readonly<Record<string, CampusCounterScope>>,
  chosen: string, dimension: Dim,
  requested: CampusRequestedCounterScope,
): string[] {
  // Never invent alternatives in unrelated domains just because topic
  // is absent. Offer only official projections for the proposed or
  // explicitly requested topic; otherwise fall back to neutral clarification.
  const topic = requested.topic ?? scopes[chosen].topic
  const candidates = Object.keys(scopes).filter(field => scopes[field].topic === topic)
  const score = (field: string) => DIMS.reduce((n, dim) =>
    n + (requested[dim] !== null && scopes[field][dim] === requested[dim] ? 1 : 0), 0)
  const ranked = candidates.sort((a, b) => score(b) - score(a) ||
    Number(b === chosen) - Number(a === chosen))
  // For an omitted state/period, choose distinct actual projections,
  // not three variants of the same value, when available.
  const ordered = dimension === 'topic' ? ranked : [
    ...ranked.filter((f, i) => ranked.findIndex(g => scopes[g][dimension] === scopes[f][dimension]) === i),
    ...ranked,
  ]
  return [...new Set(ordered)].slice(0, 3)
}

// Only assert an unsupported projection when the topic is explicit and
// no official counter matches every specified dimension. This says
// nothing about whether records exist, and never authorizes a read.
function unsupportedCounterScope(
  scopes: Readonly<Record<string, CampusCounterScope>>,
  requested: CampusRequestedCounterScope,
): {scopeUnavailable?:true} {
  if (requested.topic === null) return {}
  return Object.values(scopes).some(candidate =>
    DIMS.every(dim => requested[dim] === null || candidate[dim] === requested[dim]))
    ? {} : {scopeUnavailable:true}
}

function guardOne(
  scopes: Readonly<Record<string, CampusCounterScope>>,
  requested: CampusRequestedCounterScope, chosen: string,
): CampusCounterScopeVerdict {
  const counter = scopes[chosen]
  // 1. Contradiction: a specified dimension the counter does not
  // match. Never drop the dimension silently. An explicit total
  // (any/all) against a subset counter is substitution, not a match.
  for (const dim of DIMS) {
    const want = requested[dim]
    if (want === null || want === counter[dim]) continue
    const dimension = dim === 'topic' ? 'counter' : dim
    return { ok: false, dimension, options: optionsFor(scopes, chosen, dim, requested),
      reason: `specified_${dim}`, ...unsupportedCounterScope(scopes,requested) }
  }
  // 2. Underspecification: a restrictive value the asker never
  // specified, where a sibling counter for the same topic differs
  // in that dimension (or, for topic, any other topic exists), would
  // rest the number on an assumption. A unique counter may answer,
  // with its scope named by the existing field label.
  for (const dim of DIMS) {
    if (requested[dim] !== null) continue
    if (dim !== 'topic' && counter[dim] === UNRESTRICTED[dim]) continue
    const siblings = Object.keys(scopes).filter(field => field !== chosen &&
      (dim === 'topic'
        ? scopes[field].topic !== counter.topic
        : scopes[field].topic === counter.topic && scopes[field][dim] !== counter[dim]))
    if (!siblings.length) continue
    const dimension = dim === 'topic' ? 'counter' : dim
    return { ok: false, dimension, options: optionsFor(scopes, chosen, dim, requested),
      reason: `assumed_${dim}` }
  }
  return { ok: true }
}

/** Deterministic pre-read guard. It only vetoes an assumed or
 * contradicted counter scope and names the qualitative dimension;
 * it never selects a counter, reads a record, or answers. */
export function campusCounterScopeGuard(
  service: 'admin.transactions' | 'supervisor.students',
  selection: string, requested: CampusRequestedCounterScope,
): CampusCounterScopeVerdict {
  if (service === 'supervisor.students') {
    if (!Object.hasOwn(supervisorCountLabels, selection)) return { ok: true }
    return guardOne(campusSupervisorCounterScopes, requested, selection)
  }
  const fields = campusAdminSelectedFields(selection)
  if (!fields) return { ok: true }
  if (fields.length === 1) return guardOne(campusAdminCounterScopes, requested, fields[0])
  // A work-queue group is a labeled set, not one assumed counter:
  // underspecification is honest there, contradiction is not. Every
  // member must match each specified dimension; an explicit total
  // still cannot be answered by a queue subset.
  for (const dim of DIMS) {
    const want = requested[dim]
    if (want === null) continue
    if (fields.every(field => campusAdminCounterScopes[field][dim] === want)) continue
    // Topic may span the queue's own subjects only when unspecified;
    // a specified topic outside the queue, or a state/period the
    // queue does not uniformly carry, must clarify, not narrow.
    const first = fields[0]
    return { ok: false, dimension: dim === 'topic' ? 'counter' : dim,
      options: optionsFor(campusAdminCounterScopes, first, dim, requested),
      reason: `group_specified_${dim}`, ...unsupportedCounterScope(campusAdminCounterScopes,requested) }
  }
  return { ok: true }
}

export function campusCounterScopeOf(
  service: 'admin.transactions' | 'supervisor.students', field: string,
): CampusCounterScope | undefined {
  const scopes: Readonly<Record<string, CampusCounterScope>> =
    service === 'admin.transactions' ? campusAdminCounterScopes : campusSupervisorCounterScopes
  return Object.hasOwn(scopes, field) ? scopes[field] : undefined
}

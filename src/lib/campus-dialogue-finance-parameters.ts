import type { CampusFinanceFocus } from './campus-intents'
import type { CampusReadBinding } from './campus-read-binding'
import {
  isCampusProgrammeRef,
  resolveCampusStudentProgrammeScope,
  type CampusProgrammeRef,
  type CampusProgrammeTarget,
  type CampusStudentScopeResolution,
} from './campus-dialogue-programme-scope'

export type CampusFinanceParameterService =
  | 'finance.invoices'
  | 'finance.installments'
  | 'admissions.status'
  | 'admissions.cohort_launch'
export type CampusInvoicePurpose = 'application_fee' | 'tuition' | 'accreditation'
export type CampusInvoiceField = 'current_invoice' | 'invoice_overview' | 'payment_status' | 'due_date'
export type CampusInstallmentField = 'requests' | 'plan_remaining' | 'plan_paid'
export type CampusAdmissionField = 'status' | 'documents' | 'study_mode' | 'overview'

export type CampusFinanceParameters =
  | { service: 'finance.invoices'; field: CampusInvoiceField; purpose?: CampusInvoicePurpose; programmeRef?: CampusProgrammeRef }
  | { service: 'finance.installments'; field: CampusInstallmentField; programmeRef?: CampusProgrammeRef }
  | { service: 'admissions.status'; field: CampusAdmissionField; programmeRef?: CampusProgrammeRef }
  | { service: 'admissions.cohort_launch'; programmeRef?: CampusProgrammeRef }

export const CAMPUS_INVOICE_PURPOSES = ['application_fee', 'tuition', 'accreditation'] as const
export const CAMPUS_ADMISSION_FIELDS = ['status', 'documents', 'study_mode', 'overview'] as const

export const CAMPUS_FINANCE_PARAMETER_GUIDE = {
  'finance.invoices': {
    field: ['current_invoice', 'invoice_overview', 'payment_status', 'due_date'],
    optionalPurpose: CAMPUS_INVOICE_PURPOSES,
  },
  'finance.installments': {
    field: ['requests', 'plan_remaining', 'plan_paid'],
  },
  'admissions.status': {
    field: CAMPUS_ADMISSION_FIELDS,
  },
  'admissions.cohort_launch': {},
} as const

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)

export const isCampusFinanceParameterService = (service: string): service is CampusFinanceParameterService =>
  Object.hasOwn(CAMPUS_FINANCE_PARAMETER_GUIDE, service)

export function parseCampusFinanceParameters(
  service: CampusFinanceParameterService,
  scope: unknown,
  value: unknown,
): CampusFinanceParameters | undefined {
  if ((scope !== 'account' && scope !== 'programme') || (service === 'admissions.cohort_launch' && scope !== 'programme') || !isRecord(value)) {
    return undefined
  }
  const hasField = service === 'finance.invoices' || service === 'finance.installments' || service === 'admissions.status'
  const required = [...(scope === 'programme' ? ['programmeRef'] : []), ...(hasField ? ['field'] : [])]
  const optional = service === 'finance.invoices' ? ['purpose'] : []
  if (!required.every(k => Object.hasOwn(value, k))) return undefined
  if (Object.keys(value).some(k => !required.includes(k) && !optional.includes(k))) return undefined
  if (scope === 'programme' && !isCampusProgrammeRef(value.programmeRef)) return undefined
  const programmeRef = scope === 'programme' ? (value.programmeRef as CampusProgrammeRef) : undefined
  const base = programmeRef ? { programmeRef } : {}

  if (service === 'finance.invoices') {
    const field = value.field as CampusInvoiceField
    if (!(CAMPUS_FINANCE_PARAMETER_GUIDE[service].field as readonly unknown[]).includes(field)) return undefined
    if (Object.hasOwn(value, 'purpose')) {
      if (typeof value.purpose !== 'string' || !(CAMPUS_INVOICE_PURPOSES as readonly string[]).includes(value.purpose)) {
        return undefined
      }
      return { service, field, purpose: value.purpose as CampusInvoicePurpose, ...base }
    }
    return { service, field, ...base }
  }
  if (service === 'finance.installments') {
    const field = value.field as CampusInstallmentField
    return (CAMPUS_FINANCE_PARAMETER_GUIDE[service].field as readonly unknown[]).includes(field)
      ? { service, field, ...base }
      : undefined
  }
  if (service === 'admissions.status') {
    const field = value.field as CampusAdmissionField
    return (CAMPUS_ADMISSION_FIELDS as readonly unknown[]).includes(field)
      ? { service, field, ...base }
      : undefined
  }
  return { service, ...base }
}

/**
 * Programme wording is only a target, never a service classifier. No IDs
 * in the model schema; resolve after minimal binding, then mint the original
 * registry token. Delegates to the shared student programme-scope resolver.
 */
export function resolveCampusFinanceScope(
  params: CampusFinanceParameters,
  scope: 'account' | 'programme',
  binding: CampusReadBinding,
  programmes: readonly CampusProgrammeTarget[],
  currentText: string,
  previousText: string | undefined,
  selectedId: string | undefined,
): CampusStudentScopeResolution {
  return resolveCampusStudentProgrammeScope(scope, params.programmeRef, binding, programmes, currentText, previousText, selectedId)
}

export function campusFinanceParameterFocus(
  params: CampusFinanceParameters,
): Exclude<CampusFinanceFocus, 'clarify'> | undefined {
  if (params.service === 'finance.invoices') {
    return ({
      current_invoice: 'invoice',
      invoice_overview: 'invoice-overview',
      payment_status: 'payment-status',
      due_date: 'due-date',
    } as const)[params.field]
  }
  if (params.service === 'finance.installments') {
    return params.field === 'requests' ? 'installments' : 'plan'
  }
  return undefined
}

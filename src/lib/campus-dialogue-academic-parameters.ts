import { isCampusProgrammeRef, type CampusProgrammeRef } from './campus-dialogue-programme-scope'
import type { CampusAssignmentParameters } from './campus-assignment-projection'

export type CampusAcademicParameterService =
  | 'program.progress'
  | 'program.units'
  | 'training.plan'
  | 'academic-record.transcript'
  | 'account.context'

export type CampusUnitSemesterFilter = 'any' | 1 | 2
export type CampusUnitStatusFilter = 'all' | 'completed' | 'remaining'
export type CampusTrainingSection = 'all' | 'reading' | 'assignments' | 'exams'
export type CampusTranscriptFocus = 'summary' | 'grade' | 'status'
export type CampusAccountContextFocus = 'identity' | 'programs' | 'study_state' | 'waiting_duration'

export type CampusAcademicParameters =
  | CampusAssignmentParameters
  | { service: 'program.progress'; programmeRef?: CampusProgrammeRef }
  | { service: 'program.units'; semester: CampusUnitSemesterFilter; status: CampusUnitStatusFilter; programmeRef?: CampusProgrammeRef }
  | { service: 'training.plan'; section: CampusTrainingSection; programmeRef: CampusProgrammeRef }
  | { service: 'academic-record.transcript'; focus: CampusTranscriptFocus; programmeRef?: CampusProgrammeRef }
  | { service: 'account.context'; focus: CampusAccountContextFocus; programmeRef?: CampusProgrammeRef }

const unitSemesters = ['any', 1, 2] as const
const unitStatuses = ['all', 'completed', 'remaining'] as const
const trainingSections = ['all', 'reading', 'assignments', 'exams'] as const
const transcriptFocuses = ['summary', 'grade', 'status'] as const
const accountFocuses = ['identity', 'programs', 'study_state', 'waiting_duration'] as const

export const CAMPUS_ACADEMIC_PARAMETER_GUIDE = {
  'program.progress': {
    programmeRef: 'required for scope programme only; omit for scope account',
  },
  'program.units': {
    semester: unitSemesters,
    status: unitStatuses,
    programmeRef: 'required for scope programme only; omit for scope account',
  },
  'training.plan': {
    scope: 'programme only',
    section: trainingSections,
    programmeRef: ['selected', 'named', 'prior', 'only'],
  },
  'academic-record.transcript': {
    focus: transcriptFocuses,
    programmeRef: 'required for scope programme only; omit for scope account',
  },
  'account.context': {
    focus: accountFocuses,
    constraints: 'public scope for GUEST/VISITOR/UNVERIFIED/DISABLED; account scope for ADMIN/SUPERVISOR; account or programme for STUDENT',
  },
} as const

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)

export const isCampusAcademicParameterService = (service: string): service is CampusAcademicParameterService =>
  Object.hasOwn(CAMPUS_ACADEMIC_PARAMETER_GUIDE, service)

export function parseCampusAcademicParameters(
  role: string,
  service: CampusAcademicParameterService,
  scope: unknown,
  value: unknown,
): CampusAcademicParameters | undefined {
  if (!isRecord(value)) return undefined
  if (service === 'account.context') {
    const publicRole = ['GUEST', 'VISITOR', 'UNVERIFIED', 'DISABLED'].includes(role)
    const staffRole = role === 'ADMIN' || role === 'SUPERVISOR'
    if (publicRole && scope !== 'public') return undefined
    if (staffRole && scope !== 'account') return undefined
    if (!publicRole && !staffRole && scope !== 'account' && scope !== 'programme') return undefined
    const required = scope === 'programme' ? ['focus', 'programmeRef'] : ['focus']
    if (!required.every(k => Object.hasOwn(value, k)) || Object.keys(value).length !== required.length) return undefined
    if (typeof value.focus !== 'string' || !(accountFocuses as readonly string[]).includes(value.focus)) return undefined
    if (scope === 'programme' && !isCampusProgrammeRef(value.programmeRef)) return undefined
    return {
      service,
      focus: value.focus as CampusAccountContextFocus,
      ...(scope === 'programme' ? { programmeRef: value.programmeRef as CampusProgrammeRef } : {}),
    }
  }

  if (role !== 'STUDENT') return undefined
  if (service === 'training.plan') {
    if (scope !== 'programme') return undefined
    if (Object.keys(value).length !== 2 || !Object.hasOwn(value, 'section') || !Object.hasOwn(value, 'programmeRef')) {
      return undefined
    }
    if (typeof value.section !== 'string' || !(trainingSections as readonly string[]).includes(value.section)) return undefined
    if (!isCampusProgrammeRef(value.programmeRef)) return undefined
    return { service, section: value.section as CampusTrainingSection, programmeRef: value.programmeRef }
  }

  if (scope !== 'account' && scope !== 'programme') return undefined
  const refRequired = scope === 'programme'
  if (refRequired && !isCampusProgrammeRef(value.programmeRef)) return undefined

  if (service === 'program.progress') {
    const required = refRequired ? ['programmeRef'] : []
    if (Object.keys(value).length !== required.length || !required.every(k => Object.hasOwn(value, k))) return undefined
    return { service, ...(refRequired ? { programmeRef: value.programmeRef as CampusProgrammeRef } : {}) }
  }

  if (service === 'program.units') {
    const required = ['semester', 'status', ...(refRequired ? ['programmeRef'] : [])]
    if (Object.keys(value).length !== required.length || !required.every(k => Object.hasOwn(value, k))) return undefined
    if (!(unitSemesters as readonly unknown[]).includes(value.semester)) return undefined
    if (typeof value.status !== 'string' || !(unitStatuses as readonly string[]).includes(value.status)) return undefined
    return {
      service,
      semester: value.semester as CampusUnitSemesterFilter,
      status: value.status as CampusUnitStatusFilter,
      ...(refRequired ? { programmeRef: value.programmeRef as CampusProgrammeRef } : {}),
    }
  }

  // academic-record.transcript
  const required = ['focus', ...(refRequired ? ['programmeRef'] : [])]
  if (Object.keys(value).length !== required.length || !required.every(k => Object.hasOwn(value, k))) return undefined
  if (typeof value.focus !== 'string' || !(transcriptFocuses as readonly string[]).includes(value.focus)) return undefined
  return {
    service,
    focus: value.focus as CampusTranscriptFocus,
    ...(refRequired ? { programmeRef: value.programmeRef as CampusProgrammeRef } : {}),
  }
}

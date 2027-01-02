import { extractExplicitAdmissionReferences } from './campus-explicit-references'
// Shared strict navigation contract. IDs in URLs are requests, never grants.
export type SupervisorServiceTarget = { studentId: string; programId: string; admissionId: string }
export const supervisorNavigationFields = { openStudentRecord: 'فتح بطاقة طالب معيّن', openStudentAppeals: 'فتح مراجعة/التماس طالب معيّن' } as const
export type CampusSupervisorNavigationField = keyof typeof supervisorNavigationFields
export const validSupervisorId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value)
export function parseSupervisorTarget(values: { studentId?: unknown; programId?: unknown; admissionId?: unknown }): SupervisorServiceTarget | null {
  return validSupervisorId(values.studentId) && validSupervisorId(values.programId) && validSupervisorId(values.admissionId) ? { studentId: values.studentId, programId: values.programId, admissionId: values.admissionId } : null
}
export function supervisorTargetFromParams(params: URLSearchParams) {
  const requested = params.has('studentId') || params.has('programId')
  const target = requested && ['studentId','programId','admissionId'].every(key=>params.getAll(key).length===1)
    ? parseSupervisorTarget({ studentId: params.get('studentId'), programId: params.get('programId'), admissionId: params.get('admissionId') }) : null
  return { requested, target }
}
export function supervisorTargetQuery(target: SupervisorServiceTarget): string {
  return new URLSearchParams({ studentId: target.studentId, programId: target.programId, admissionId: target.admissionId }).toString()
}
export function supervisorServiceHref(target: SupervisorServiceTarget, section: 'students' | 'review') {
  return '/campus/counter/supervisor?section=' + section + '&' + supervisorTargetQuery(target)
}
export function isSupervisorServiceHref(href: string): boolean {
  return /^\/campus\/counter\/supervisor\?section=(?:students|review)&studentId=[a-zA-Z0-9_-]{1,128}&programId=[a-zA-Z0-9_-]{1,128}&admissionId=[a-zA-Z0-9_-]{1,128}$/.test(href)
}
export type SupervisorTargetCandidate = SupervisorServiceTarget & { fullName: string; reference: string; programTitle: string }
export const normalizeSupervisorTargetText = (text: string) => text.normalize('NFKC').replace(/[أإآٱ]/g,'ا').replace(/[ً-ْـٰ]/g,'').replace(/ة/g,'ه').replace(/ى/g,'ي').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim()
/** A supplied code must not silently become a name-only search. The
 * official reference parser accepts AACT/ADM/APP; also recognize a code
 * supplied after an explicit marker, or a structured number-bearing code.
 * Even a legacy format is checked only against the exact authorized row.
 */
export function explicitSupervisorReferences(question: string): string[] {
  const text = question.normalize('NFKC').replace(/[٠-٩]/g, ch => String('٠١٢٣٤٥٦٧٨٩'.indexOf(ch)))
  const known = new Set(extractExplicitAdmissionReferences(text))
  const tokens = [
    ...Array.from(text.matchAll(/\b[A-Z][A-Z0-9]{0,15}[-_][A-Z0-9_-]*\d[A-Z0-9_-]*\b/gi), m => m[0]),
    ...Array.from(text.matchAll(/(?:رقم\s*(?:الطلب|المرجع|القبول)|مرجع\s*(?:الطلب|القبول)?|(?:الطلب|المرجع)\s*(?:رقم|#)|reference|application\s*(?:no\.?|#))\s*[:#]?\s*([A-Z0-9][A-Z0-9_-]{1,40})(?![A-Z0-9_-])/gi), m => m[1]),
  ]
  return [...new Set([...known, ...tokens.map(token => token.toUpperCase())])]
}
/** Only exact full-name/reference evidence from the user's own words.
 * A partial name, duplicate name/programme, or conflicting references fail closed. */
export function exactSupervisorTarget(question: string, candidates: readonly SupervisorTargetCandidate[], programId?: string): SupervisorTargetCandidate | null {
  const text = ' ' + normalizeSupervisorTargetText(question) + ' '
  const scoped = candidates.filter(row => !programId || row.programId === programId)
  const mentions = (value: string) => Boolean(value) && (text.includes(' '+value+' ') || text.includes(' و'+value+' '))
  const names = scoped.filter(row => {
    const name = normalizeSupervisorTargetText(row.fullName)
    return name.split(' ').length >= 2 && mentions(name)
  })
  const supplied = explicitSupervisorReferences(question).map(normalizeSupervisorTargetText)
  const known = candidates.map(row => normalizeSupervisorTargetText(row.reference)).filter(ref => ref.length >= 3 && mentions(ref))
  const references = [...new Set([...supplied, ...known])]
  if (references.length > 1) return null
  const hits = references.length === 1
    ? scoped.filter(row => normalizeSupervisorTargetText(row.reference) === references[0])
    : names
  const unique = [...new Map(hits.map(row => [JSON.stringify([row.studentId,row.programId,row.admissionId]),row])).values()]
  if (unique.length !== 1) return null
  if (references.length && names.length && !names.some(row => row.admissionId === unique[0].admissionId)) return null
  return unique[0]
}

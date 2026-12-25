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
const normalize = (text: string) => text.normalize('NFKC').replace(/[أإآٱ]/g,'ا').replace(/[ً-ْـٰ]/g,'').replace(/ة/g,'ه').replace(/ى/g,'ي').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim()
/** Only exact full-name/reference evidence from the user's own words.
 * A partial name, duplicate name/programme, or conflicting references fail closed. */
export function exactSupervisorTarget(question: string, candidates: readonly SupervisorTargetCandidate[], programId?: string): SupervisorTargetCandidate | null {
  const text = ' ' + normalize(question) + ' '
  const explicitCodes = [...question.normalize('NFKC').matchAll(/\b(?:AACT|ADM|APP)-[A-Z0-9][A-Z0-9_-]{2,36}\b/gi)]
    .map(m => normalize(m[0]))
  const hits = candidates.filter(row => !programId || row.programId === programId).filter(row => {
    const name = normalize(row.fullName), ref = normalize(row.reference)
    const mentions=(value:string)=>text.includes(' '+value+' ')||text.includes(' و'+value+' ')
    if (explicitCodes.length && !explicitCodes.includes(ref)) return false
    return (name.split(' ').length >= 2 && mentions(name)) || (ref.length >= 3 && mentions(ref))
  })
  const unique = [...new Map(hits.map(row => [JSON.stringify([row.studentId,row.programId,row.admissionId]),row])).values()]
  return unique.length === 1 ? unique[0] : null
}

import type {CampusBoundScope} from '@/lib/campus-read-binding'
import {campusStudentScopeAllows,campusAdmissionIdWhere} from '@/lib/campus-record-scope'
import { getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { isVerifiedStudent, studentAdmissionOwnershipWhere } from '@/lib/student-record-ownership'
import { isStudyAdmission } from '@/lib/admission-stats'
import { extractAdmissionDocumentReplacement } from '@/lib/admission-document-replacement'
import type { AdmissionDocumentOption } from '@/lib/admission-required-documents'
import { resolveProgramAdmissionDocumentRequirements } from '@/lib/admission-document-requirements'
import { pendingAdmissionUploadDocuments } from '@/lib/admission-upload-recovery'
import { parseStudentStudyMode, type StudentStudyMode } from '@/lib/study-mode-choice'

const LIMIT = 10
const documentStatuses = new Set(['UPLOADING_DOCUMENTS','STAGED','PENDING','DOCUMENTS_NEED_REPLACEMENT'])
const knownApplicationStatuses = new Set([
  ...documentStatuses, 'AWAITING_FEE', 'UNDER_REVIEW', 'AWAITING_TUITION', 'SUPERVISOR_ASSIGNED', 'THESIS',
  'SCHEDULED', 'RESULT_APPROVED', 'CERTIFIED', 'REJECTED',
])
type ApplicationDocuments =
  | { state: 'NOT_APPLICABLE' } | { state: 'UNAVAILABLE' }
  | { state: 'VERIFIED'; missing: AdmissionDocumentOption[]; replacements: AdmissionDocumentOption[]; savedReplacements?: AdmissionDocumentOption[] }
type AdmissionFact = Readonly<{
  reference?: string | null
  programId: string | null; programTitle: string; status: string
  studyMode: StudentStudyMode | null; documents: ApplicationDocuments
}>
export type CampusAdmissionRead =
  | { status: 'ok'; scope: 'account' | 'program'; applications: AdmissionFact[]; truncated: boolean }
  | { status: 'not_accessible' } | { status: 'unavailable' }

type ApplicationEvidence = {
  status: string; files: { docType: string; createdAt: Date }[]
  programRef: { slug: string; category: string; admissionRules: unknown } | null
}

function applicationDocuments(application: ApplicationEvidence, replacementNotes?: string | null): ApplicationDocuments {
  if (!documentStatuses.has(application.status)) return { state: 'NOT_APPLICABLE' }
  if (!application.programRef) return { state: 'UNAVAILABLE' }

  // Match the same official checklist as tracking and finalization; the
  // timestamps are used here for comparison only, never returned as facts.
  const { missingDocs, allKnownDocs } = resolveProgramAdmissionDocumentRequirements(
    application.programRef, application.files.map(file => file.docType),
  )
  const requested = application.status === 'DOCUMENTS_NEED_REPLACEMENT'
    ? extractAdmissionDocumentReplacement(replacementNotes, { requireRecordedTimestamp: true }) : null
  if (application.status === 'DOCUMENTS_NEED_REPLACEMENT' &&
      (!requested?.docTypes.length || !Number.isFinite(new Date(requested.requestedAt).getTime())))
    return { state: 'UNAVAILABLE' }
  const known = new Map(allKnownDocs.map(doc => [doc.type, doc]))
  const requestedDocs = requested?.docTypes.flatMap(type => {
    const doc = known.get(type)
    return doc ? [{ type: doc.type, label: doc.label }] : []
  }) ?? []
  if (requested && requestedDocs.length !== requested.docTypes.length) return { state: 'UNAVAILABLE' }
  const pending = new Set(pendingAdmissionUploadDocuments(
    missingDocs, allKnownDocs, application.files, requested,
  ).map(doc => doc.type))
  const requestedTypes = new Set(requestedDocs.map(doc => doc.type))
  // A missing original that was also requested for replacement is shown
  // once. A freshly saved replacement is not a submitted or accepted one.
  return { state: 'VERIFIED',
    missing: missingDocs.filter(doc => !requestedTypes.has(doc.type)).map(doc => ({type:doc.type,label:doc.label})),
    replacements: requestedDocs.filter(doc => pending.has(doc.type)),
    ...(requested ? { savedReplacements: requestedDocs.filter(doc => !pending.has(doc.type)) } : {}),
  }
}

/** Same verified account ownership as the applicant portal, without its
 * legacy ownership repair or tracking by typed email/reference. Read only
 * the application state and official document labels. Decode only a current
 * replacement request server-side; never return its note or attachment.
 * Program choice is a filter, never a claim that admission has activated.
 */
export async function readCampusAdmissionFacts(programId?: string, boundScope?:CampusBoundScope): Promise<CampusAdmissionRead> {
  if (programId !== undefined && !/^[a-zA-Z0-9_-]{1,120}$/.test(programId)) return { status: 'not_accessible' }
  try {
    const user = await getCurrentUser()
    if (!user || user.status !== 'ACTIVE' || !isVerifiedStudent(user)) return { status: 'not_accessible' }
    if(!campusStudentScopeAllows(boundScope,user,programId))return {status:'not_accessible'}

    if(boundScope?.kind==='programme'&&!boundScope.admissionIds.length)return {status:'not_accessible'}
    const ownership = { ...studentAdmissionOwnershipWhere(user), ...campusAdmissionIdWhere(boundScope), ...(programId ? { programId } : {}) }
    const records = await db.admissionApplication.findMany({
      where: ownership,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: LIMIT + 1,
      select: {
        id: true, reference: true, programId: true, program: true, status: true, studyModeChoice: true,
        programRef: { select: { slug: true, category: true, admissionRules: true } },
        files: { select: { docType: true, createdAt: true } },
      },
    })
    if (programId && records.length === 0) return { status: 'not_accessible' }
    const visible = records.slice(0, LIMIT)
    const replacementIds = visible.filter(record => record.status === 'DOCUMENTS_NEED_REPLACEMENT').map(record => record.id)
    const replacementNotes = replacementIds.length ? await db.admissionApplication.findMany({
      where: { ...ownership, id: { in: replacementIds }, status: 'DOCUMENTS_NEED_REPLACEMENT' },
      select: { id: true, notes: true },
    }) : []
    const notesById = new Map(replacementNotes.map(record => [record.id, record.notes]))
    return {
      status: 'ok', scope: programId ? 'program' : 'account', truncated: records.length > LIMIT,
      applications: visible.map(record => ({
        ...(record.reference ? { reference: record.reference } : {}),
        programId: record.programId, programTitle: record.program,
        status: knownApplicationStatuses.has(record.status) ? record.status : 'OTHER',
        studyMode: record.programRef && isStudyAdmission(record) ? parseStudentStudyMode(record.studyModeChoice) : null,
        documents: applicationDocuments(record, notesById.get(record.id)),
      })),
    }
  } catch {
    return { status: 'unavailable' }
  }
}

export async function verifyCampusAdmissionFacts(
  snapshot: string,
  programId?: string,
  boundScope?: CampusBoundScope,
): Promise<'ok' | 'denied' | 'changed' | 'unavailable'> {
  const fresh = await readCampusAdmissionFacts(programId, boundScope)
  if (fresh.status === 'not_accessible') return 'denied'
  if (fresh.status !== 'ok') return 'unavailable'
  return JSON.stringify(fresh.applications) === snapshot ? 'ok' : 'changed'
}

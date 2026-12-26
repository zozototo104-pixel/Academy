import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { appendAdmissionDocumentReplacement } from '@/lib/admission-document-replacement'
import { createAdmissionUploadToken } from '@/lib/admission-upload-token'
import { pendingAdmissionUploadDocuments } from '@/lib/admission-upload-recovery'

const owner = { id: 'qa-owner', role: 'STUDENT', name: 'QA owner', email: 'owner@example.test', emailVerifiedAt: new Date() }
const supervisor = { id: 'qa-supervisor', role: 'SUPERVISOR', email: 'supervisor@example.test' }
let actor: any = owner
let files: any[] = []
let payments: any[] = []
let app: any
let writes = 0
let storageFailure = false
let databaseFailure = false
let stateChangesDuringStorage = false
let loseCommitReply = false
let notifications = 0
let submittedEmails = 0
let feeReads = 0
let failFeeRead = false
let auditRows: any[] = []
let lockTail: Promise<void> = Promise.resolve()
let createdApplications = 0
let selectedProgram: any
let closeProgramAtLock = false
let programLockReads = 0
const deleted: string[] = []
const programRef = { id: 'qa-program', titleAr: 'برنامج اصطناعي', slug: 'qa-program', category: 'MASTERS', active: true, registrationStatus: 'OPEN', admissionRules: { requiredDocuments: ['ID', 'CV'] } }
const appRow = () => ({ ...app, files: [...files], payments: [...payments], programRef: selectedProgram, user: owner })
const docData = (type: string, when = new Date()) => ({ id: 'qa-doc-' + type, docType: type, createdAt: when, size: 120, fileName: type + '.pdf', storageKey: 'test/' + type })
const dbMock: any = {
  admissionApplication: {
    findFirst: async ({ where }: any) => {
      if (where.programId) {
        return where.programId === app.programId && where.status?.in?.includes(app.status) &&
          where.OR?.some((identity: any) => identity.userId === app.userId || identity.email === app.email)
          ? appRow() : null
      }
      return where.id === app.id || where.reference === app.reference ? appRow() : null
    },
    create: async ({ data }: any) => { createdApplications++; return { ...data, id: 'qa-duplicate' } },
    findUnique: async ({ where }: any) => where.id === app.id ? appRow() : null,
    update: async ({ data }: any) => { Object.assign(app, data); return appRow() },
  },
  admissionDocument: {
    create: async ({ data }: any) => { if (databaseFailure) throw new Error('synthetic DB failure'); const created = { ...data, id: 'qa-doc-' + writes, createdAt: new Date() }; files.push(created); return created },
    findFirst: async ({ where }: any) => files.find(doc => doc.storageKey === where.storageKey) || null,
    findMany: async ({ where }: any) => files.filter(doc => (!where.docType || where.docType === doc.docType) && (!where.id?.not || doc.id !== where.id.not)),
    deleteMany: async ({ where }: any) => { files = files.filter(doc => doc.docType !== where.docType || doc.id === where.id.not); return { count: 1 } },
  },
  user: { findUnique: async () => owner },
  program: { findFirst: async ({ where }: any) => where.id === selectedProgram.id && where.active === true ? selectedProgram : null },
  payment: {
    findFirst: async () => payments.find(p => p.purpose === 'APPLICATION_FEE') || null,
    create: async ({ data }: any) => { const row = { ...data, id: 'qa-invoice', status: 'UNPAID' }; payments.push(row); return row },
  },
  notification: { create: async ({ data }: any) => { notifications++; return data } },
  auditLog: {
    create: async ({ data }: any) => { const row = { ...data, id: 'audit-' + auditRows.length }; auditRows.push(row); return row },
    findFirst: async ({ where }: any) => auditRows.find(row =>
      row.entity === where.entity && row.entityId === where.entityId &&
      (where.action?.in ? where.action.in.includes(row.action) : row.action === where.action) &&
      (!where.details?.endsWith || row.details?.endsWith(where.details.endsWith))) || null,
  },
  $queryRaw: async () => [],
  $executeRaw: async () => 0,
  $transaction: async (fn: any) => {
    let release: (() => void) | undefined
    if(closeProgramAtLock){closeProgramAtLock=false;selectedProgram={...selectedProgram,registrationStatus:'CLOSED'}}
    // Model the row-lock boundary, not entry to the transaction. A read
    // before $queryRaw still races and would reproduce the original bug.
    const tx = { ...dbMock, $queryRaw: async (sql: TemplateStringsArray) => {
      const programLock=sql.join('').includes('FROM "Program"')
      if(programLock)programLockReads++
      if (release) return programLock?[selectedProgram]:[]
      const previous = lockTail
      lockTail = new Promise<void>(resolve => { release = resolve })
      await previous
      return programLock?[selectedProgram]:[]
    } }
    try {
      const result = await fn(tx)
      if (loseCommitReply) throw new Error('synthetic lost commit response')
      return result
    } finally { release?.() }
  },
}
mock.module('@/lib/db', () => ({ db: dbMock }))
mock.module('@/lib/auth', () => ({ getCurrentUser: async () => actor }))
mock.module('@/lib/notify', () => ({ notify: async () => { notifications++ }, audit: async () => {} }))
mock.module('@/lib/settings', () => ({ getSetting: async () => null, getSettings: async () => ({}), getSettingNum: async (_key: string, tx?: any) => { feeReads++; if (failFeeRead) throw new Error('synthetic settings DB unavailable'); if (tx && !tx.$queryRaw) throw new Error('fee must use the locked connection'); return 30 }, getSettingJson: async (_key: string, fallback: any) => fallback, getHomeStats: async () => ({}), getOfficialContact: async () => ({}), nextInvoiceNo: async () => 'QA-INVOICE' }))
mock.module('@/lib/mailer', () => ({ emailAdminNewAdmissionRequest: async () => {}, emailAdmissionSubmitted: async () => { submittedEmails++ }, emailServiceRequestSubmitted: async () => { submittedEmails++ } }))
mock.module('@/lib/storage', () => ({
  storeFileBuffer: async (input: any) => {
    if (storageFailure) throw new Error('synthetic storage failure')
    writes++
    if (stateChangesDuringStorage) app.status = 'AWAITING_FEE'
    return { provider: 'qa', key: 'qa-storage/' + writes, url: null, size: input.buffer.length, mimeType: input.mimeType }
  },
  deleteStoredFile: async (key: string) => { deleted.push(key); return true },
  storageErrorMessage: (error: Error) => error.message,
  getStorageDownloadPathForKey: (key: string) => '/api/files/' + key,
  getPublicStorageUrlForKey: () => null, createSignedStorageUrlForKey: () => null,
  readStoredFile: async () => null, getFileBufferFromStorageOrBase64: async () => null, getFileStreamFromStorageOrBase64: async () => null,
  storeFileBufferAtKey: async () => ({}), signLocalStorageDownloadPath: () => '', verifyLocalStorageDownloadSignature: () => false,
  configuredAllowedStorageHosts: () => [], isPrivateIp: () => false, externalStoredFile: (url: string, fileName: string) => ({ key: url, url, fileName }),
}))
const { POST: submitAdmission } = await import('@/app/api/admissions/route')
const { POST: upload } = await import('@/app/api/admissions/files/route')
const { POST: finalize } = await import('@/app/api/admissions/finalize/route')
const pdf = () => new File([Buffer.from('%PDF-1.4 synthetic body')], 'synthetic.pdf', { type: 'application/pdf' })
const postFile = (type: string, file = pdf(), token = '') => {
  const fd = new FormData()
  fd.set('applicationId', app.id); fd.set('reference', app.reference)
  fd.set('docType', type); fd.set('file', file); fd.set('uploadToken', token)
  return upload(new NextRequest('http://localhost/api/admissions/files', { method: 'POST', body: fd }))
}
const complete = (token = '', resume = true) => finalize(new NextRequest('http://localhost/api/admissions/finalize', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ applicationId: app.id, reference: app.reference, uploadToken: token, resume }),
}))
beforeEach(() => {
  closeProgramAtLock=false; programLockReads=0; actor = owner; files = []; payments = []; notifications = 0; submittedEmails = 0; feeReads = 0; failFeeRead = false; auditRows = []; lockTail = Promise.resolve(); createdApplications = 0; selectedProgram = { ...programRef }; writes = 0; storageFailure = false; databaseFailure = false; stateChangesDuringStorage = false; loseCommitReply = false; deleted.length = 0
  app = { id: 'qa-application', reference: 'QA-REFERENCE', userId: owner.id, email: owner.email, fullName: owner.name, country: 'الأردن', program: programRef.titleAr, programId: programRef.id, createdAt: new Date(), status: 'UPLOADING_DOCUMENTS', notes: null }
})

describe('official admission upload recovery', () => {
  test('a programme closed after the optimistic lookup cannot resume or create a draft under the write lock', async () => {
    app.status='ABANDONED'
    closeProgramAtLock=true
    const response=await submitAdmission(new NextRequest('http://localhost/api/admissions', {
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({fullName:'طالب اختبار اصطناعي',email:owner.email,phone:'+970599000000',country:'فلسطين',
        program:selectedProgram.titleAr,programId:selectedProgram.id,nationalId:'AUDIT-123456',
        birthDate:'1995-01-01',education:'BACHELOR',acknowledged:'true',stagedUpload:'true'}),
    }))
    expect(response.status).toBe(403)
    expect((await response.json()).code).toBe('REGISTRATION_CLOSED')
    expect(createdApplications).toBe(0)
    expect(payments).toHaveLength(0)
  })

  test.each(['MASTERS', 'SERVICE'])('legacy STAGED %s application is resumed rather than recreated by POST', async (category) => {
    selectedProgram = { ...programRef, category }
    app.status = 'STAGED'
    files = [docData('ID')]
    const response = await submitAdmission(new NextRequest('http://localhost/api/admissions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fullName: 'طالب اختبار اصطناعي', email: owner.email, phone: '+970599000000', country: 'فلسطين',
        program: selectedProgram.titleAr, programId: selectedProgram.id, nationalId: 'AUDIT-123456',
        birthDate: '1995-01-01', education: 'BACHELOR', acknowledged: 'true', stagedUpload: 'true',
      }),
    }))
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.existingOpen).toBe(true)
    expect(body.staged).toBe(true)
    expect(body.status).toBe('STAGED')
    expect(body.applicationId).toBe(app.id)
    expect(body.reference).toBe(app.reference)
    expect(typeof body.uploadToken).toBe('string')
    expect(createdApplications).toBe(0)
    expect(files.map(doc => doc.docType)).toEqual(['ID'])
    expect(payments).toHaveLength(0)
    expect(notifications).toBe(0)
  })

  test.each([true, false])('simultaneous study completion (resume=%s) commits one invoice, audit, and notification', async (resume) => {
    files = [docData('ID'), docData('CV')]
    const replies = await Promise.all([complete('', resume), complete('', resume)])
    expect(replies.map(response => response.status)).toEqual([200, 200])
    const bodies = await Promise.all(replies.map(response => response.json()))
    expect(bodies[0].invoice.invoiceNo).toBe(bodies[1].invoice.invoiceNo)
    expect(bodies.map(body => body.newStudySubmission).sort()).toEqual([false, true])
    expect(app.status).toBe('AWAITING_FEE')
    expect(payments).toHaveLength(1)
    expect(auditRows.map(row => row.action)).toEqual(['SUBMIT_ADMISSION'])
    expect(notifications).toBe(1)
    expect(submittedEmails).toBe(1)
  })

  test('simultaneous recovery of an existing fee notifies only the winner', async () => {
    files = [docData('ID'), docData('CV')]
    payments = [{ id: 'qa-invoice', invoiceNo: 'QA-ONE', purpose: 'APPLICATION_FEE', status: 'UNPAID', amount: 30 }]
    const replies = await Promise.all([complete(), complete()])
    expect(replies.map(response => response.status)).toEqual([200, 200])
    expect((await Promise.all(replies.map(response => response.json()))).map(body => body.newStudySubmission).sort()).toEqual([false, true])
    expect(payments).toHaveLength(1)
    expect(auditRows).toHaveLength(1)
    expect(notifications).toBe(1)
    expect(submittedEmails).toBe(1)
  })

  test('simultaneous service completion enters UNDER_REVIEW once without billing', async () => {
    selectedProgram = { ...programRef, category: 'SERVICE' }
    files = [docData('ID'), docData('CV')]
    const replies = await Promise.all([complete(), complete()])
    expect(replies.map(response => response.status)).toEqual([200, 200])
    expect((await Promise.all(replies.map(response => response.json()))).map(body => body.newStudySubmission)).toEqual([false, false])
    expect(app.status).toBe('UNDER_REVIEW')
    expect(payments).toHaveLength(0)
    expect(auditRows.map(row => row.action)).toEqual(['SUBMIT_SERVICE_REQUEST'])
    expect(notifications).toBe(1)
    expect(submittedEmails).toBe(1)
    expect(feeReads).toBe(0)
  })

  test('simultaneous replacement restoring PENDING keeps that state and does not submit again', async () => {
    app.status = 'DOCUMENTS_NEED_REPLACEMENT'
    app.notes = appendAdmissionDocumentReplacement(null, { note: 'QA replacement', docTypes: ['ID'], previousStatus: 'PENDING' })
    files = [docData('ID'), docData('CV')]
    const replies = await Promise.all([complete(), complete()])
    expect(replies.map(response => response.status)).toEqual([200, 200])
    expect((await Promise.all(replies.map(response => response.json()))).map(body => body.newStudySubmission)).toEqual([false, false])
    expect(app.status).toBe('PENDING')
    expect(payments).toHaveLength(1)
    expect(auditRows.map(row => row.action)).toEqual(['RESUBMIT_ADMISSION_DOCUMENTS'])
    expect(notifications).toBe(1)
    expect(submittedEmails).toBe(0)
  })

  test('an unauthorized applicant does not acquire a programme lock for finalize', async () => {
    actor=supervisor
    const response=await complete()
    expect(response.status).toBe(403)
    expect(programLockReads).toBe(0)
  })

  test('an existing requested document replacement can complete after registration closes', async () => {
    selectedProgram={...selectedProgram,registrationStatus:'CLOSED'}
    app.status='DOCUMENTS_NEED_REPLACEMENT'
    app.notes=appendAdmissionDocumentReplacement(null,{note:'QA replacement',docTypes:['ID'],previousStatus:'PENDING'})
    files=[docData('ID'),docData('CV')]
    const response=await complete()
    expect(response.status).toBe(200)
    expect((await response.json()).newStudySubmission).toBe(false)
    expect(app.status).toBe('PENDING')
    expect(auditRows.map(row=>row.action)).toEqual(['RESUBMIT_ADMISSION_DOCUMENTS'])
    expect(notifications).toBe(1)
  })

  test('lost commit reply preserves the in-platform notification; email attempt is not claimed', async () => {
    files = [docData('ID'), docData('CV')]
    loseCommitReply = true
    const lost = await complete()
    expect(lost.status).toBe(500)
    expect((await lost.json()).newStudySubmission).toBeUndefined()
    expect(app.status).toBe('AWAITING_FEE')
    expect(payments).toHaveLength(1)
    expect(auditRows).toHaveLength(1)
    expect(notifications).toBe(1)
    expect(submittedEmails).toBe(0)
    loseCommitReply = false
    const retry = await complete()
    expect(retry.status).toBe(200)
    expect((await retry.json()).newStudySubmission).toBe(false)
    expect(payments).toHaveLength(1)
    expect(auditRows).toHaveLength(1)
    expect(notifications).toBe(1)
    expect(submittedEmails).toBe(0)
  })

  test('settings outage is a generic source failure, not a missing fee; service makes no fee read', async () => {
    files = [docData('ID'), docData('CV')]
    failFeeRead = true
    const failed = await complete()
    expect(failed.status).toBe(500)
    expect((await failed.json()).error).toBe('تعذر إكمال تقديم الطلب، حاول مرة أخرى')
    expect(app.status).toBe('UPLOADING_DOCUMENTS')
    expect(payments).toHaveLength(0)
    expect(notifications).toBe(0)
    feeReads = 0
    selectedProgram = { ...programRef, category: 'SERVICE' }
    expect((await complete()).status).toBe(200)
    expect(feeReads).toBe(0)
    expect(app.status).toBe('UNDER_REVIEW')
  })

  test('synthetic aact.test account is excluded from in-platform notices', async () => {
    const originalEmail = owner.email
    try {
      owner.email = 'qa.notice@aact.test'
      app.email = owner.email
      files = [docData('ID'), docData('CV')]
      expect((await complete()).status).toBe(200)
      expect(notifications).toBe(0)
      expect(auditRows).toHaveLength(1)
    } finally { owner.email = originalEmail }
  })

  test('zero bytes and storage failure cannot create a document or finalize; same admission resumes', async () => {
    expect((await postFile('ID', new File([], 'empty.pdf', { type: 'application/pdf' }))).status).toBe(400)
    expect(files).toHaveLength(0)
    storageFailure = true
    expect((await postFile('ID')).status).toBe(500)
    expect((await complete()).status).toBe(400)
    expect(files).toHaveLength(0)
    expect(notifications).toBe(0)
    expect(payments).toHaveLength(0)
    storageFailure = false
    expect((await postFile('ID')).status).toBe(200)
    const incomplete = await complete()
    expect(incomplete.status).toBe(400)
    expect((await incomplete.json()).newStudySubmission).toBeUndefined()
    expect(files.map(doc => doc.docType)).toEqual(['ID'])
    expect(JSON.parse(app.documents)).toEqual(['ID'])
    expect((await postFile('CV')).status).toBe(200)
    expect((await complete()).status).toBe(200)
    expect(app.status).toBe('AWAITING_FEE')
    expect(files.map(doc => doc.docType)).toEqual(['ID', 'CV'])
    expect(JSON.parse(app.documents)).toEqual(['ID', 'CV'])
    expect(payments).toHaveLength(1)
    expect(notifications).toBe(1)
    expect((await complete()).status).toBe(200)
    expect(payments).toHaveLength(1)
    expect(notifications).toBe(1)
  })

  test('storage success followed by database failure cleans only the unlinked upload; late state changes reject attachment', async () => {
    files = [docData('ID')]
    databaseFailure = true
    expect((await postFile('CV')).status).toBe(500)
    expect(files.map(doc => doc.docType)).toEqual(['ID'])
    expect(deleted).toEqual(['qa-storage/1'])
    databaseFailure = false
    stateChangesDuringStorage = true
    expect((await postFile('CV')).status).toBe(409)
    expect(files.map(doc => doc.docType)).toEqual(['ID'])
    expect(deleted).toEqual(['qa-storage/1', 'qa-storage/2'])
  })

  test('lost response after committed file keeps its linked bytes and completes without uploading again', async () => {
    files = [docData('ID')]
    loseCommitReply = true
    expect((await postFile('CV')).status).toBe(500)
    expect(files.map(doc => doc.docType).sort()).toEqual(['CV', 'ID'])
    expect(files.find(doc => doc.docType === 'CV').storageKey).toBe('qa-storage/1')
    expect(deleted).not.toContain('qa-storage/1')
    expect(JSON.parse(app.documents).sort()).toEqual(['CV', 'ID'])
    loseCommitReply = false
    expect((await complete()).status).toBe(200)
    expect(writes).toBe(1)
    expect(payments).toHaveLength(1)
  })

  test('replacement permits truly missing required type and refuses a saved unrequested type', async () => {
    app.status = 'DOCUMENTS_NEED_REPLACEMENT'
    app.notes = appendAdmissionDocumentReplacement(null, { note: 'QA requested replacement', docTypes: ['ID'], previousStatus: 'UPLOADING_DOCUMENTS' })
    files = [docData('ID', new Date(Date.now() - 60000)), docData('PHOTO')]
    expect((await postFile('PHOTO')).status).toBe(400)
    expect((await postFile('UNRELATED')).status).toBe(400)
    expect((await postFile('CV')).status).toBe(200)
    expect((await complete()).status).toBe(400)
    expect((await postFile('ID')).status).toBe(200)
    expect((await complete()).status).toBe(200)
    expect(app.status).toBe('AWAITING_FEE')
    expect(files.map(doc => doc.docType).sort()).toEqual(['CV', 'ID', 'PHOTO'])
    expect(payments).toHaveLength(1)
  })

  test('a signed-in unrelated viewer cannot elevate with an old bearer token; verified guest replacement remains usable', async () => {
    app.status = 'DOCUMENTS_NEED_REPLACEMENT'
    app.notes = appendAdmissionDocumentReplacement(null, { note: 'QA', docTypes: ['ID'], previousStatus: 'UPLOADING_DOCUMENTS' })
    const token = createAdmissionUploadToken(app)
    actor = supervisor
    const deniedUpload = await postFile('ID', pdf(), token)
    const deniedFinalize = await complete(token)
    for (const denied of [deniedUpload, deniedFinalize]) {
      expect(denied.status).toBe(403)
      const body = await denied.json()
      expect(body.error).toContain('الطلب نفسه لاستكماله')
      expect(body.error).not.toContain('أرسل الطلب من جديد')
      expect(body.newStudySubmission).toBeUndefined()
    }
    actor = { ...owner, id: 'qa-other', email: 'other@example.test' }
    expect((await postFile('ID', pdf(), token)).status).toBe(403)
    expect(files).toHaveLength(0)
    actor = null
    expect((await postFile('ID', pdf(), token)).status).toBe(200)
    actor = owner
    expect((await postFile('CV')).status).toBe(200)
    expect((await complete()).status).toBe(200)
  })

  test('existing under-review record with missing mandatory documents must not return false successful finalize', async () => {
    app.status = 'UNDER_REVIEW'
    payments = [{ id: 'qa-paid', invoiceNo: 'QA-PAID', purpose: 'APPLICATION_FEE', status: 'PAID', amount: 30 }]
    expect((await complete()).status).toBe(400)
    expect(notifications).toBe(0)
    expect(payments).toHaveLength(1)
  })

  test('pending list retains saved documents, unions mandatory missing and stale replacement', () => {
    const known = [{ type: 'ID', label: 'هوية' }, { type: 'CV', label: 'سيرة' }, { type: 'PHOTO', label: 'صورة' }]
    const time = new Date().toISOString()
    expect(pendingAdmissionUploadDocuments([known[1]], known, [{ docType: 'ID', createdAt: time }], { docTypes: ['ID', 'PHOTO'], requestedAt: time })).toEqual([known[1], known[2]])
  })
})

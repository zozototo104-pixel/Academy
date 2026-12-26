import { expect, test } from 'bun:test'
import { adminCountLabels, campusAdminOverviewFields } from '../../src/lib/campus-admin-fields'

test('thesis and scientific-research counters keep narrow and official meanings separate', () => {
  const result = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    mock.module('@prisma/client',()=>({Prisma:{JsonNull:null,DbNull:null},PrismaClient:class{}}))
    const calls=[]
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>({id:'adm',status:'ACTIVE',role:'ADMIN'})}))
    mock.module('@/lib/admission-stats',()=>({pendingAdmissionStatuses:[],isStudyAdmission:()=>true}))
    mock.module('@/lib/db',()=>({db:{
      thesisSubmission:{count:async args=>{calls.push(['thesis',args]);return calls.length}},
      academicResearchSubmission:{count:async args=>{calls.push(['research',args]);return calls.length}},
    }}))
    const {readCampusAdminFields}=await import('./src/lib/campus-admin-facts.ts')
    const fields=['activeThesisSubmissions','thesisFinalStageQueue','thesisSubmissionsNotResultApproved','pendingResearchSubmissions','pendingPublicationResearchSubmissions','pendingPeerReviewResearchSubmissions']
    const read=await readCampusAdminFields(fields)
    assert.equal(read.status,'ok')
    assert.deepEqual(calls,[
      ['thesis',{where:{status:{in:['SUBMITTED','NEEDS_REVISION','SCHEDULED']}}}],
      ['thesis',{where:{status:{in:['SUBMITTED','FINAL_NEEDS_REVISION','SCHEDULED']}}}],
      ['thesis',{where:{status:{not:'RESULT_APPROVED'}}}],
      ['research',{where:{status:{in:['SUBMITTED','IN_REVIEW']}}}],
      ['research',{where:{track:'PUBLICATION',status:'SUBMITTED'}}],
      ['research',{where:{track:'PEER_REVIEW',status:{in:['AWAITING_REVIEW_FEE','IN_REVIEW','REVISIONS_REQUIRED']}}}],
    ])
  `], { cwd: process.cwd(), stderr: 'pipe' })
  expect({ exit: result.exitCode, error: result.stderr.toString() }).toEqual({ exit: 0, error: '' })
  expect(adminCountLabels.activeThesisSubmissions).toBe('تسليم بحث تخرج مسلّم نهائيًا أو في حالة تعديل الخطة القديمة أو مجدول')
  expect(adminCountLabels.pendingResearchSubmissions).toBe('تسليم بحث علمي مسلّم أو قيد المراجعة')
  expect(adminCountLabels.thesisSubmissionsNotResultApproved).toContain('عدا اعتماد النتيجة')
  expect(adminCountLabels.pendingPublicationResearchSubmissions).toContain('مسار النشر')
  expect(adminCountLabels.pendingPeerReviewResearchSubmissions).toContain('مسار التحكيم')
  expect(adminCountLabels.thesisFinalStageQueue).toContain('تعديل البحث النهائي')
  expect(campusAdminOverviewFields).not.toContain('thesisFinalStageQueue')
  expect(campusAdminOverviewFields).not.toContain('thesisSubmissionsNotResultApproved')
  expect(campusAdminOverviewFields).not.toContain('pendingPublicationResearchSubmissions')
  expect(campusAdminOverviewFields).not.toContain('pendingPeerReviewResearchSubmissions')
})

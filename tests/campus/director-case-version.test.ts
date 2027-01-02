import { expect, test } from 'bun:test'

// Real reader on a restricted scope: a booking case outside the selected
// programme is invisible to readDirectorCases, so otherFileBooking must be
// proven by the targeted case-version check alone — without reading the
// account's other files or widening the bound scope.
test('targeted case version proves other programme, rejects superseded/foreign', () => {
  const run = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    const decidedAt=new Date('2026-12-01T08:00:00Z')
    const actor={id:'owner',role:'STUDENT',status:'ACTIVE',email:'q@x.invalid',emailVerifiedAt:new Date()}
    let latestId='case-p1', admissionOwner='owner', latestStatus='REJECTED'
    const admissions=[{id:'adm-p1',programId:'p1',userId:'owner'},{id:'adm-p2',programId:'p2',userId:'owner'}]
    const appeals=[{id:'case-p1',userId:'owner',admissionId:'adm-p1',programId:'p1',status:'REJECTED',decidedAt,createdAt:decidedAt}]
    const match=(row,where)=>Object.entries(where??{}).every(([k,v])=>
      v&&typeof v==='object'&&'in' in v ? v.in.includes(row[k]) : row[k]===v)
    mock.module('@/lib/db',()=>({db:{}}))
    mock.module('@/lib/student-record-ownership',()=>({
      studentAdmissionOwnershipWhere:a=>({userId:a.id}),isVerifiedStudent:()=>true}))
    mock.module('@/lib/campus-director-eligibility',()=>({
      directorPreviewEnabled:()=>true,
      directorCases:(installments,appeals2,adms,enrs)=>installments
        .filter(r=>adms.some(a=>a.id===r.admissionId))
        .map(r=>({caseId:r.id,type:'INSTALLMENT_REJECTED',programId:r.programId,decidedAt:r.decidedAt.toISOString()}))}))
    const db={
      admissionApplication:{
        findMany:async q=>admissions.filter(r=>match(r,q.where)),
        findFirst:async q=>admissions.map(r=>({...r,userId:admissionOwner})).find(r=>match(r,q.where))??null},
      enrollment:{findMany:async()=>[],findFirst:async()=>null},
      tuitionInstallmentAppeal:{
        findMany:async q=>appeals.filter(r=>match(r,q.where)),
        findFirst:async q=>q.orderBy?{id:latestId,status:latestStatus,decidedAt,programId:'p1'}:(appeals.find(r=>match(r,q.where))??null)},
      reopenAppeal:{findMany:async()=>[],findFirst:async()=>null},
    }
    const {readDirectorCases,readDirectorCaseVersion}=await import('./src/lib/campus-director-read')
    const boundP2={kind:'programme',actorId:'owner',role:'STUDENT',programId:'p2',enrollmentIds:[],admissionIds:['adm-p2']}
    // Restricted scope hides the p1 case entirely.
    assert.deepEqual(await readDirectorCases(actor,db,boundP2),[])
    // Targeted version check proves its programme without widening scope.
    const booking={caseId:'case-p1',caseType:'INSTALLMENT_REJECTED',caseDecidedAt:decidedAt}
    assert.deepEqual(await readDirectorCaseVersion(actor,booking,db),{programId:'p1'})
    // Superseded by a newer decision in the same scope: unproven.
    latestId='newer-case'
    assert.equal(await readDirectorCaseVersion(actor,booking,db),null)
    latestId='case-p1';latestStatus='APPROVED';assert.equal(await readDirectorCaseVersion(actor,booking,db),null);latestStatus='REJECTED'
    // Admission not owned by the actor: unproven, never "other".
    admissionOwner='someone-else'
    assert.equal(await readDirectorCaseVersion(actor,booking,db),null)
    admissionOwner='owner'
    // Wrong version (decidedAt) or unknown type: unproven.
    assert.equal(await readDirectorCaseVersion(actor,{...booking,caseDecidedAt:new Date()},db),null)
    assert.equal(await readDirectorCaseVersion(actor,{...booking,caseType:'OTHER'},db),null)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (run.exitCode) throw Error(run.stderr.toString())
  expect(run.exitCode).toBe(0)
})

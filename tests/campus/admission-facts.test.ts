import { expect, test } from 'bun:test'

test('admissions facts stick to the verified account, scoped program, document policy and latest replacement', () => {
  const p = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let actor={id:'student-a',role:'STUDENT',status:'ACTIVE',email:'A@EXAMPLE.TEST',emailVerifiedAt:new Date()}
    let query, details, calls=0, failed=false, unknownDocs=false, truncated=false
    const rows = [
      { id:'request-private',programId:'p1',program:'Public programme',status:'DOCUMENTS_NEED_REPLACEMENT',
        studyModeChoice:'HUMAN_LECTURER',programRef:{slug:'synthetic',category:'DIPLOMA',admissionRules:{requiredDocuments:['ID','CV']}},
        files:[{docType:'ID',createdAt:new Date('2026-12-19T00:00:00Z')}],notes:'PRIVATE ADMIN NOTE' },
      { id:'service-private',programId:'p2',program:'Public service',status:'AWAITING_FEE',
        studyModeChoice:'HUMAN_LECTURER',programRef:{slug:'synthetic-service',category:'SERVICE'},files:[],notes:null },
      { id:'pending-private',programId:'p1',program:'Public programme',status:'UNDER_REVIEW',
        studyModeChoice:'UNKNOWN_LEGACY',programRef:{slug:'synthetic',category:'DIPLOMA'},files:[],notes:null },
    ]
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
    mock.module('@/lib/db',()=>({db:{admissionApplication:{findMany:async spec=>{
      calls++
      if(failed)throw Error('PRIVATE DATABASE DETAIL')
      if(actor.id!=='student-a')return []
      if(spec.select.notes) {
        details=spec
        return [{id:'request-private',notes:'PRIVATE ADMIN NOTE'}]
      }
      query=spec
      return (truncated?Array.from({length:11},()=>rows[0]):rows)
        .filter(x=>!spec.where.programId || x.programId===spec.where.programId)
    }}}}))
    mock.module('@/lib/admission-document-replacement',()=>({extractAdmissionDocumentReplacement:()=>unknownDocs
      ? {docTypes:['INVENTED'],note:'PRIVATE REPLACEMENT NOTE'}
      : {docTypes:['ID'],requestedAt:'2026-12-20T00:00:00Z',note:'PRIVATE REPLACEMENT NOTE',requestedByName:'PRIVATE NAME'}}))
    const {readCampusAdmissionFacts}=await import('./src/lib/campus-admission-facts.ts')
    const result=await readCampusAdmissionFacts('p1')
    assert.equal(result.status,'ok')
    assert.equal(result.scope,'program')
    assert.deepEqual(query.where,{userId:'student-a',email:'a@example.test',programId:'p1'})
    assert.deepEqual(query.select.files.select,{docType:true,createdAt:true})
    assert.equal(query.select.notes,undefined)
    assert.deepEqual([...new Set(details.where.id.in)],['request-private'])
    assert.equal(details.where.status,'DOCUMENTS_NEED_REPLACEMENT')
    assert.equal(details.where.userId,'student-a')
    const [replace,pending]=result.applications
    assert.equal(replace.studyMode,'HUMAN_LECTURER')
    assert.equal(replace.status,'DOCUMENTS_NEED_REPLACEMENT')
    assert.equal(replace.documents.state,'VERIFIED')
    assert.deepEqual(replace.documents.missing.map(d=>d.type),['CV'])
    assert.deepEqual(replace.documents.replacements.map(d=>d.type),['ID'])
    assert.equal(pending.documents.state,'NOT_APPLICABLE')
    assert.equal(pending.studyMode,null)
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|student-a|request-private|service-private|pending-private|@/)
    assert.equal((await readCampusAdmissionFacts('p2')).applications[0].studyMode,null)
    unknownDocs=true
    assert.equal((await readCampusAdmissionFacts('p1')).applications[0].documents.state,'UNAVAILABLE')
    unknownDocs=false
    truncated=true
    const capped=await readCampusAdmissionFacts('p1')
    assert.equal(capped.truncated,true)
    assert.equal(capped.applications.length,10)
    truncated=false
    actor={...actor,id:'student-b',email:'b@example.test'}
    assert.deepEqual(await readCampusAdmissionFacts('p1'),{status:'not_accessible'})
    assert.deepEqual(await readCampusAdmissionFacts(),{status:'ok',scope:'account',applications:[],truncated:false})
    failed=true
    assert.deepEqual(await readCampusAdmissionFacts(),{status:'unavailable'})
    const before=calls
    actor={...actor,role:'VISITOR'}
    assert.deepEqual(await readCampusAdmissionFacts(),{status:'not_accessible'})
    assert.equal(calls,before)
  `], {cwd:process.cwd(),stderr:'pipe'})
  expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})

test('official replacement checklist distinguishes freshly saved files from outstanding uploads', () => {
  const p = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    import { appendAdmissionDocumentReplacement, extractAdmissionDocumentReplacement } from './src/lib/admission-document-replacement'
    const requestedAt = '2026-12-20T10:00:00.000Z'
    const epoch = Date.parse(requestedAt)
    const row = {id:'request-fixture',programId:'p1',program:'برنامج اختبار',status:'DOCUMENTS_NEED_REPLACEMENT',
      studyModeChoice:'HUMAN_LECTURER',programRef:{slug:'synthetic',category:'DIPLOMA',admissionRules:{requiredDocuments:['ID','CV','PHOTO']}},
      files:[{docType:'ID',createdAt:new Date(epoch+2000)},{docType:'CV',createdAt:new Date(epoch-2000)}]}
    let actor={id:'student-a',role:'STUDENT',status:'ACTIVE',email:'a@example.invalid',emailVerifiedAt:new Date()}
    let notes=appendAdmissionDocumentReplacement(null,{note:'PRIVATE REVIEW NOTE',previousStatus:'UNDER_REVIEW',docTypes:['ID','CV'],requestedAt})
    let query
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
    mock.module('@/lib/db',()=>({db:{admissionApplication:{findMany:async spec=>{
      if(actor.id!=='student-a'||(spec.where.programId&&spec.where.programId!=='p1'))return []
      if(spec.select.notes)return [{id:row.id,notes}]
      query=spec
      return [row]
    }}}}))
    const {readCampusAdmissionFacts,verifyCampusAdmissionFacts}=await import('./src/lib/campus-admission-facts.ts')
    const get=async()=> (await readCampusAdmissionFacts('p1')).applications[0].documents
    const first=await get()
    assert.deepEqual(first.replacements.map(d=>d.type),['CV'])
    assert.deepEqual(first.missing.map(d=>d.type),['PHOTO'])
    assert.deepEqual(first.savedReplacements.map(d=>d.type),['ID'])
    assert.deepEqual(query.select.files.select,{docType:true,createdAt:true})
    assert.doesNotMatch(JSON.stringify(first),/PRIVATE|2026|request-fixture/)
    const base=JSON.stringify((await readCampusAdmissionFacts('p1')).applications)
    row.files[1].createdAt=new Date(epoch-1000)
    assert.deepEqual((await get()).replacements,[])
    assert.deepEqual((await get()).savedReplacements.map(d=>d.type),['ID','CV'])
    assert.equal(await verifyCampusAdmissionFacts(base,'p1'),'changed')
    row.files[1].createdAt=new Date(epoch-1001)
    assert.deepEqual((await get()).replacements.map(d=>d.type),['CV'])
    row.files=row.files.filter(f=>f.docType!=='CV')
    const absent=await get()
    assert.deepEqual(absent.missing.map(d=>d.type),['PHOTO'])
    assert.deepEqual(absent.replacements.map(d=>d.type),['CV'])
    row.files.push({docType:'CV',createdAt:new Date(epoch+2000)},{docType:'PHOTO',createdAt:new Date(epoch+2000)})
    assert.deepEqual((await get()).replacements,[])
    assert.deepEqual((await get()).missing,[])
    assert.equal((await readCampusAdmissionFacts('p1')).applications[0].status,'DOCUMENTS_NEED_REPLACEMENT')
    notes=appendAdmissionDocumentReplacement(null,{note:'PRIVATE',previousStatus:'UNDER_REVIEW',docTypes:['ID'],requestedAt:'invalid'})
    assert.equal((await get()).state,'UNAVAILABLE')
    // A legacy marker without a recorded time must not substitute now and
    // incorrectly classify the saved file as newly outstanding.
    notes='---AACT_DOCUMENT_REPLACEMENT_REQUEST---\n'+JSON.stringify({note:'PRIVATE',previousStatus:'UNDER_REVIEW',docTypes:['ID']})+'\n---END_AACT_DOCUMENT_REPLACEMENT_REQUEST---'
    const legacy=extractAdmissionDocumentReplacement(notes)
    assert.equal(legacy.docTypes[0],'ID')
    assert.ok(Number.isFinite(Date.parse(legacy.requestedAt)))
    assert.equal(extractAdmissionDocumentReplacement(notes,{requireRecordedTimestamp:true}),null)
    assert.equal((await get()).state,'UNAVAILABLE')
    assert.deepEqual(await readCampusAdmissionFacts('foreign'),{status:'not_accessible'})
    actor={...actor,id:'student-b',email:'b@example.invalid'}
    assert.deepEqual(await readCampusAdmissionFacts('p1'),{status:'not_accessible'})
  `], {cwd:process.cwd(),stderr:'pipe'})
  expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})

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
        files:[{docType:'ID'}],notes:'PRIVATE ADMIN NOTE' },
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
      : {docTypes:['ID'],note:'PRIVATE REPLACEMENT NOTE',requestedByName:'PRIVATE NAME'}}))
    const {readCampusAdmissionFacts}=await import('./src/lib/campus-admission-facts.ts')
    const result=await readCampusAdmissionFacts('p1')
    assert.equal(result.status,'ok')
    assert.equal(result.scope,'program')
    assert.deepEqual(query.where,{userId:'student-a',email:'a@example.test',programId:'p1'})
    assert.deepEqual(query.select.files.select,{docType:true})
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

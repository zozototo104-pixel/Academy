import { expect, test } from 'bun:test'

test('guest catalogue projects only public required documents and keeps opening explicit', () => {
  // Isolate the read-only database double from other suites.
  const result = Bun.spawnSync([process.execPath, '-e', `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    for (const name of ['ocr','document-extract','supervisor-ai','storage','notify','certificate-identity','platform-agent'])
      mock.module('@/lib/'+name, () => ({updateStudentAcademicMemory(){},
        readDocumentImage(){}, DOC_TYPE_AR:{}, inferMimeFromFileName(){}, isVisualFile(){}, extractDocumentText(){},
        getFileBufferFromStorageOrBase64(){}, audit(){}, notify(){}, createCertificateQrToken(){}, nextCertificateSerial(){}}))
    mock.module('@/lib/text-ai', () => ({ textAiCompleteJson(){throw Error('unexpected AI')}, textAiComplete: async ({history}) =>
      JSON.stringify({nonce:history[0].text.slice(3,23),parts:[{index:1,text:'تفضل '+history[0].text.match(/[{][{]F[0-9]+[}][}]/g).join(' و')}]}) }))
    const rules = {minEducation:'MASTER', customRules:'PRIVATE', requiredDocuments:['CUSTOM'],
      customDocuments:[{type:'CUSTOM',label:'وثيقة تجريبية'},{type:'OTHER',label:'OPTIONAL'}]}
    const row = {slug:'fixture',titleAr:'إدارة المشاريع',category:'MASTERS',active:true,registrationStatus:'OPEN',admissionRules:rules}
    const rows = [row, {...row,registrationStatus:'CLOSED'}, {...row,active:false},
      {...row,slug:'qa-full-journey-hidden'}, {...row,titleAr:'علوم الحاسوب',admissionRules:{requiredDocuments:['OTHER']}}]
    mock.module('@/lib/db', () => ({db:{program:{findMany:async ({where}) => {
      assert.equal(where.active,true)
      assert.equal(where.registrationStatus,'OPEN')
      return rows
    }}}}))
    const {resolveRules} = await import('@/lib/admission-ai')
    const {parseAdmissionRules, resolveAdmissionRequiredDocuments: resolve} = await import('@/lib/admission-required-documents')
    const {readCampusCatalogFacts} = await import('@/lib/campus-catalog-facts')
    const {catalogFactsToTypedFacts,composeCampusVerifiedClauses} = await import('@/lib/campus-agent')
    const {selectCampusSharedUnderstanding} = await import('@/lib/campus-shared-understanding')
    const form = resolve({...row,admissionRules:resolveRules(row.category,rules,true)})
    assert.deepEqual(form.requiredDocs,resolve(row).requiredDocs)
    const read = await readCampusCatalogFacts({aspect:'requirements',focusTitles:[row.titleAr]})
    assert.equal(read.status,'ok')
    assert.deepEqual(read.programs.map(p=>p.title),[row.titleAr])
    const facts = catalogFactsToTypedFacts(read,{tools:[{name:'programs.catalog'}],excluded:[]},'requirements')
    const wrong = await readCampusCatalogFacts({aspect:'requirements',focusTitles:['تقنيات البحار']})
    assert.deepEqual(wrong.programs,[])
    const question = 'ما وثائق القبول المنشورة لبرنامج إدارة المشاريع؟'
    const reply = await composeCampusVerifiedClauses({desk:'admissions-officer',question},
      [{index:1,question,outcome:'answer',facts,actions:[],identityPrograms:[]}],{askerRole:'GUEST',privateValues:[],deadlineMs:Date.now()+5000})
    assert.equal(reply.outcome,'answer',JSON.stringify(reply))
    assert.deepEqual(reply.parts[0].actions,[])
    const answer = reply.answer
    assert.match(answer,/المؤهل الأدنى الماجستير/)
    assert.doesNotMatch(JSON.stringify([read,facts]),/PRIVATE|OPTIONAL|OTHER|CUSTOM|admissionRules/)
    assert.ok(answer.includes(form.requiredDocs[0].label),'missing required public label')
    assert.doesNotMatch(answer,/تم (فتح|حفظ|إرسال|تقديم)|فتحت|حفظت|أرسلت|apply_program|[/]apply/)
    for (const raw of [null, {minEducation:'MASTER'}, JSON.stringify(rules)]) {
      row.admissionRules = raw
      const normalized = resolveRules(row.category,parseAdmissionRules(raw),true)
      const expected = resolve({...row,admissionRules:normalized}).requiredDocs
      assert.ok(expected.length)
      assert.deepEqual(expected,resolve(row).requiredDocs)
      const result = await readCampusCatalogFacts({aspect:'requirements',focusTitles:[row.titleAr]})
      assert.equal(result.status,'ok')
      const projected = result.programs[0].publishedAdmissionRequirements
      assert.deepEqual(projected.requiredDocumentLabels,expected.map(doc=>doc.label))
      assert.equal(projected.minEducation,normalized.minEducation)
      assert.doesNotMatch(JSON.stringify(result),/PRIVATE|OPTIONAL|OTHER|CUSTOM|admissionRules/)
      if (typeof raw === 'string') assert.deepEqual(projected.requiredDocumentLabels,['وثيقة تجريبية'])
    }
    const ask = (question,decision) => selectCampusSharedUnderstanding([{index:1,operationText:question}], 'GUEST',
      async ({system}) => {
        assert.match(system,/published required application documents/)
        return JSON.stringify({mode:'tools',decisions:[{index:1,text:question,owner:'public',scope:'public',polarity:'positive',...decision}]})
      })
    const reading = await ask(question,{service:'programs.catalog',parameters:{aspect:'requirements',searchTitles:[row.titleAr]}})
    assert.equal(reading.clauseDecisions[0].service,'programs.catalog')
    assert.equal(reading.clauseDecisions[0].action,undefined)
    const open = await ask('افتح نموذج الالتحاق',{action:{kind:'apply_program'}})
    assert.equal(open.clauseDecisions[0].action.kind,'apply_program')
    assert.equal(open.clauseDecisions[0].service,undefined)
  `], {stderr:'pipe'})
  expect(result.exitCode, result.stderr.toString()).toBe(0)
})

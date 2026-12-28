import {expect,test} from 'bun:test'
test('actual talk route executes bound independent clauses in order, calls platform provider once and excludes refused or denied readers',()=>{
 const child=Bun.spawnSync([process.execPath,'-e',String.raw`
  import assert from 'node:assert/strict'
  import {mock} from 'bun:test'
  let user={id:'owner',role:'STUDENT',status:'ACTIVE',email:'owner@example.test',emailVerifiedAt:new Date()}
  let planReads=0,proofPending=false,profileMode='enabled',calls=0,understanding=0,reads=[],revokeAfterRead=false,revokeDuringPhrasing=false,amountA=11100,libraryLocked=false,lockDuringPhrasing=false,lockAfterRead=false,frameCount=0,reviewVersion=7,reviewChangeDuringPhrasing=false,transcriptScopeValid=true,transcriptChangeDuringPhrasing=false,transcriptGrade=0,transcriptGradeChangeDuringPhrasing=false,cohortStart='2027-01-15T11:00:00.000Z',cohortChangeDuringPhrasing=false,accountChanged=false,accountChangeDuringPhrasing=false,trainingChange=false,trainingLinkChange=false,trainingLink='/dashboard/program/p-b?section=units',trainingState='QA training B unit',directorChange=false,directorState='QA director recommendation B pending',financeChangeDuringPhrasing=false,ticketChangeDuringPhrasing=false,todayChangeDuringPhrasing=false,ticketValue='QA ticket in progress',todayValue='QA personal agenda'
  const context={name:'PRIVATE NAME',role:'STUDENT',cards:[],programs:[
    {id:'p-a',title:'إدارة المشاريع والقيادة',state:'active',study:true,supervisor:null},
    {id:'p-b',title:'التدريب والقيادة',state:'active',study:true,supervisor:null}],grantStatus:'verified'}
  const binding={actorId:'owner',role:'STUDENT',publicProgramIds:[],enrolled:[{programId:'p-a',enrollmentId:'e-a'},{programId:'p-b',enrollmentId:'e-b'}],admissions:[{programId:'p-a',admissionId:'a-a'},{programId:'p-b',admissionId:'a-b'}],certificates:[{programId:'p-a',certificateId:'cert-a'},{programId:'p-b',certificateId:'cert-b'}]}
  mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
  mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
  mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>{if(profileMode==='error')throw Error('settings unavailable');return profileMode==='default'?undefined:{ai:profileMode==='enabled',voice:false,faq:[],instructions:''}},countCampus:async()=>null}))
  mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(_req,q,_old,bind)=>{bind?.(binding);return {context,reply:{desk:q.desk,intent:'unknown',answer:'STALE RAW',actions:[]}}}}))
  mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(session,services)=>{assert.ok(session?.id);assert.ok(services.length>0);return {context,binding,minimalBinding:true}}}))
  mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>user,getCurrentUser:async()=>user}))
  mock.module('@/lib/campus-access',()=>({accessUser:async()=>user,libraryAllowedForUser:async()=>true}))
  const readLibrary=async(input,scope)=>{
      assert.equal(scope.kind,'account');assert.equal(scope.actorId,'owner')
      assert.equal(input.programId,'p-a');reads.push('library:p-a')
      const result=libraryLocked?{status:'exam_locked'}:{status:'ok',mode:'search',libraryEntitled:true,items:[{kind:'book',title:'QA library book',programTitle:'QA A',semester:1,readable:true,downloadable:false}],truncated:false}
      if(lockAfterRead)libraryLocked=true
      return result
  }
  mock.module('@/lib/campus-library-facts',()=>({
    hasActiveCampusExamLock:async()=>libraryLocked,
    readCampusLibraryFacts:readLibrary,
    verifyCampusLibraryRead:async(snapshot,options,scope)=>{
      const fresh=await readLibrary(options,scope)
      if(fresh.status==='exam_locked')return 'exam_locked'
      if(fresh.status==='not_accessible')return 'denied'
      if(fresh.status!=='ok')return 'unavailable'
      return JSON.stringify(fresh.items)===snapshot?'ok':'changed'
    }
  }))
  const readMeeting=async(p,kind,scope)=>{
    assert.equal(scope.actorId,'owner')
    if(scope.kind==='programme'){
      assert.equal(p,'p-b');assert.equal(kind,'advisor')
      reads.push('meeting:p-b')
      return {status:'ok',advisor:{appointments:[{programTitle:'QA advisor B',startsAt:'2099-01-01T00:00:00Z',state:'confirmed'}],truncated:false}}
    }
    assert.equal(scope.kind,'account');assert.equal(p,undefined);assert.equal(kind,'personal')
    reads.push('meeting:account')
    return {status:'ok',personal:{meetings:[{title:'QA invitation',startsAt:'2099-01-01T00:00:00Z',endsAt:'2099-01-01T01:00:00Z',state:'SCHEDULED'}],truncated:false}}
  }
  mock.module('@/lib/campus-meeting-facts',()=>({readCampusMeetingFacts:readMeeting,
    verifyCampusMeetingFacts:async(snapshot,p,kind,scope)=>{
      const fresh=await readMeeting(p,kind,scope)
      if(fresh.status==='not_accessible')return 'denied'
      if(fresh.status!=='ok')return 'unavailable'
      return JSON.stringify({personal:fresh.personal?.meetings??null,advisor:fresh.advisor?.appointments??null})===snapshot?'ok':'changed'
    }}))
  mock.module('@/lib/campus-today-reader',()=>({campusTodayResponse:async(_req,scope)=>{
    assert.equal(scope.actorId,'owner')
    reads.push('today:'+scope.kind+':'+(scope.programId||'all'))
    const observedAt=Date.now(),checkedAt=new Date(observedAt).toISOString(),dueAt=new Date(observedAt+20*60_000).toISOString()
    return Response.json({accountId:'owner',checkedAt,tasks:scope.kind==='programme'?
      [{kind:'assignment',programId:scope.programId,programTitle:'QA agenda B',resourceId:'task-b',title:'QA task B',dueAt}]:
      [{kind:'meeting',scope:'general',programId:null,programName:'دعوة شخصية',resourceId:'invite',title:todayValue,dueAt,endsAt:new Date(observedAt+3600000).toISOString()}]})
  }}))
  mock.module('@/lib/campus-finance-facts',()=>({readCampusFinanceFacts:async(p,scope)=>{
    reads.push('invoice:'+p);if(revokeAfterRead)user={...user,id:'another'};assert.equal(scope.actorId,'owner');assert.deepEqual(scope.admissionIds,[p==='p-a'?'a-a':'a-b'])
    return {status:'ok',scope:'program',truncated:false,invoices:[{invoiceNo:'QA-'+p,purpose:'TUITION',paymentStatus:proofPending?'PENDING':'PAID',proofStatus:proofPending?'PENDING':null,amountCents:p==='p-a'?amountA:22200,currency:'USD',refundStatus:null}]}
  }}))
  const readAdmission=async(p,scope)=>{
    reads.push('admission:'+p);assert.equal(scope.actorId,'owner');assert.deepEqual(scope.admissionIds,[p==='p-a'?'a-a':'a-b'])
    return {status:'ok',scope:'program',truncated:false,applications:[{programId:p,programTitle:'QA admission '+p,status:'UNDER_REVIEW',studyMode:null,documents:{state:'NOT_APPLICABLE'}}]}
  }
  mock.module('@/lib/campus-admission-facts',()=>({readCampusAdmissionFacts:readAdmission,
    verifyCampusAdmissionFacts:async(snapshot,p,scope)=>{
      const fresh=await readAdmission(p,scope)
      if(fresh.status==='not_accessible')return 'denied'
      if(fresh.status!=='ok')return 'unavailable'
      return JSON.stringify(fresh.applications)===snapshot?'ok':'changed'
    }}))
  mock.module('@/lib/tuition-installments',()=>({getAdmissionTuitionPlan:async(id,bound)=>{
    assert.equal(id,'a-a');assert.equal(bound.scope.programId,'p-a');assert.equal(bound.email,'owner@example.test');planReads++
    return {admissionId:id,program:'QA plan',paidTuition:125,totalTuition:500,remainingTuition:375}
  }}))
  const readStudy=async(p,units,scope)=>{
    assert.equal(p,'p-a');assert.deepEqual(scope.enrollmentIds,['e-a']);reads.push('study:'+p)
    return {status:'ok',scope:'program',truncated:false,programs:[{programTitle:'QA study A',studyState:'CURRENT',progress:{completed:3,total:8,percent:37.5}}]}
  }
  mock.module('@/lib/campus-study-facts',()=>({readCampusStudyFacts:readStudy,
    verifyCampusStudyFacts:async(snapshot,p,units,scope)=>{
      const fresh=await readStudy(p,units,scope)
      if(fresh.status==='not_accessible')return 'denied'
      if(fresh.status!=='ok')return 'unavailable'
      return JSON.stringify(fresh.programs)===snapshot?'ok':'changed'
    }}))
  const readCertificate=async(p,scope)=>{
    assert.equal(p,'p-b');assert.deepEqual(scope.certificateIds,['cert-b']);reads.push('certificate:'+p)
    return {status:'ok',scope:'program',truncated:false,certificates:[{programTitle:'QA certificate B',type:'PROGRAM_COMPLETION',status:'AVAILABLE',issuedAt:null,serial:null}],pending:[]}
  }
  mock.module('@/lib/campus-certificate-facts',()=>({readCampusCertificateFacts:readCertificate,
    verifyCampusCertificateFacts:async(snapshot,p,scope,serials)=>{
      const fresh=await readCertificate(p,scope,serials)
      if(fresh.status==='not_accessible')return 'denied'
      if(fresh.status!=='ok')return 'unavailable'
      return JSON.stringify({certificates:fresh.certificates,pending:fresh.pending})===snapshot?'ok':'changed'
    }}))
  const ticketId='c'+'a'.repeat(24)
  mock.module('@/lib/campus-support-ticket-facts',()=>({
    readCampusSupportTicketFacts:async(target,scope)=>{
      assert.equal(scope.kind,'account');assert.equal(scope.actorId,'owner');assert.deepEqual(target.references,[ticketId])
      reads.push('ticket');return {status:'ok'}
    },
    supportTicketFactsToTypedFacts:()=>[{type:'support_status',source:'official-support-ticket',tool:{name:'support.status'},value:ticketValue,outcome:'answer'}]
  }))
  mock.module('@/lib/campus-review-facts',()=>({readCampusStudentReviewTarget:async(target,scope)=>{
    assert.deepEqual(target,{family:'extension',semester:2});assert.equal(scope.programId,'p-b');assert.deepEqual(scope.enrollmentIds,['e-b'])
    reads.push('review:p-b');return {status:'ok',facts:['QA extension B: '+reviewVersion+' days']}
  }}))
  const readTranscript=async(scope)=>{
    assert.equal(scope.programId,'p-b');assert.deepEqual(scope.enrollmentIds,['e-b']);reads.push('transcript:p-b')
    return {facts:[{type:'academic_transcript',source:'official-transcript',value:'QA transcript B grade '+transcriptGrade}],
      actions:[{label:'السجل الأكاديمي B',href:'/dashboard?tab=transcript&programId=p-b&enrollmentId=e-b'}]}
  }
  mock.module('@/lib/campus-academic-record-reader',()=>({
    readBoundAcademicRecord:readTranscript,
    verifyBoundAcademicRecordScope:async()=>transcriptScopeValid?'allowed':'unavailable',
    verifyBoundAcademicRecordRead:async(scope,_url,snapshot)=>{
      if(!transcriptScopeValid)return 'unavailable'
      const current=await readTranscript(scope)
      return JSON.stringify(current.facts)===snapshot?'ok':'changed'
    },
  }))
  mock.module('@/lib/campus-bound-cohort',()=>({
    readBoundCohortLaunch:async(scope)=>{assert.equal(scope.programId,'p-b');assert.deepEqual(scope.admissionIds,['a-b']);reads.push('cohort:p-b');return {status:'approved',startsAt:cohortStart}},
    boundCohortLaunchToFacts:read=>[{type:'admission_cohort_launch',source:'official-cohort-reservation',value:'QA cohort B '+read.startsAt.slice(0,10),outcome:'answer'}]
  }))
  mock.module('@/lib/campus-account-status',()=>({
    campusAccountInquiry:q=>/^شو وضعي$|^مين انا$/.test(q),
    readBoundCampusAccount:async(scope)=>{assert.equal(scope.kind,'account');reads.push('account');return [{type:'account_context',source:'official-account-status',value:'QA account states A and B',outcome:'answer'}]},
    verifyCampusAccountScope:async()=> accountChanged?'unavailable':'allowed',
  }))
  mock.module('@/lib/campus-study-plan',()=>({
    readCampusStudyPlanResult:async(p,scope)=>{assert.equal(p,'p-b');assert.deepEqual(scope.enrollmentIds,['e-b']);reads.push('training:p-b');return {status:'ok',plan:{title:'QA training B',reading:[{title:trainingState,href:'/unit/private'}],assignments:[],exams:[],unitsHref:trainingLink,assignmentsHref:'/dashboard/program/p-b?section=assignments',examsHref:'/dashboard/program/p-b?section=exams'}}}
  }))
  mock.module('@/lib/campus-bound-director',()=>({
    readBoundDirectorFacts:async(scope,kind)=>{assert.equal(scope.programId,'p-b');assert.deepEqual(scope.admissionIds,['a-b']);assert.equal(kind,'recommendation');reads.push('director:p-b');return [{type:'director_case',source:'official-director-record',value:directorState,outcome:'answer'}]}
  }))
  mock.module('@/lib/campus-installment-facts',()=>({readCampusInstallmentFacts:async()=>{throw Error('should not read refused')}}))
  // Simulated platform-AI understanding: one decision per clause, in
  // question order, text copied exactly from the clause (including
  // its named programme), before any reader or composition.
  const decide=(question,previous)=>{
    const d=(text,service,polarity='positive')=>({index:1,text,polarity,owner:'self',...(service?{service}:{}),...(service==='today.tasks'?{scope:/برنامج/.test(text)?'programme':'account'}:{}),confidence:0.95})
    const invA='كم فاتورتي في برنامج إدارة المشاريع والقيادة'
    const admB='شو صار بقبولي في برنامج التدريب والقيادة'
    const table={
      ['كم فاتورتي في برنامج إدارة المشاريع والقيادة، وشو صار بقبولي في برنامج التدريب والقيادة، بلا أقساط']:[d(invA,'finance.invoices'),d(admB,'admissions.status'),d('بلا أقساط','finance.installments','negative')],
      ['شو صار بطلب التمديد للفصل الثاني في برنامج التدريب والقيادة، وكم فاتورتي في برنامج إدارة المشاريع والقيادة؟']:[d('شو صار بطلب التمديد للفصل الثاني في برنامج التدريب والقيادة','reviews.status'),d(invA,'finance.invoices')],
      ['شو سجلي الأكاديمي في برنامج التدريب والقيادة، وكم فاتورتي في برنامج إدارة المشاريع والقيادة؟']:[d('شو سجلي الأكاديمي في برنامج التدريب والقيادة','academic-record.transcript'),d(invA,'finance.invoices')],
      ['متى تبدأ دفعتي في برنامج التدريب والقيادة، وكم فاتورتي في برنامج إدارة المشاريع والقيادة؟']:[d('متى تبدأ دفعتي في برنامج التدريب والقيادة','admissions.cohort_launch'),d(invA,'finance.invoices')],
      ['شو أنشطة التدريب في برنامج التدريب والقيادة، وكم فاتورتي في برنامج إدارة المشاريع والقيادة؟']:[d('شو أنشطة التدريب في برنامج التدريب والقيادة','training.plan'),d(invA,'finance.invoices')],
      ['شو صار بتوصية الدكتور محمد في برنامج التدريب والقيادة، وكم فاتورتي في برنامج إدارة المشاريع والقيادة؟']:[{...d('شو صار بتوصية الدكتور محمد في برنامج التدريب والقيادة','director.case'),qualifier:{kind:'recommendation'}},d(invA,'finance.invoices')],
      ['طيب شو صار بالتوصية؟']:[{...d(question,'director.case'),qualifier:{kind:'recommendation'}}],
      ['شو وضعي، وكم فاتورتي؟']:[d('شو وضعي','account.context'),d('كم فاتورتي','finance.invoices')],
      ['كم المتبقي من خطة الرسوم، وشو صار بقبولي في برنامج التدريب والقيادة']:[d('كم المتبقي من خطة الرسوم','finance.installments'),d(admB,'admissions.status')],
      ['كم فاتورتي، وشو صار بقبولي']:[d('كم فاتورتي','finance.invoices'),d('شو صار بقبولي','admissions.status')],
      ['كم فاتورتي، وشو امتحاناتي؟']:[d('كم فاتورتي','finance.invoices'),d('شو امتحاناتي','exams.list')],
      ['شو تقدمي في برنامج إدارة المشاريع والقيادة، وشو شهادتي في برنامج التدريب والقيادة؟']:[d('شو تقدمي في برنامج إدارة المشاريع والقيادة','program.progress'),d('شو شهادتي في برنامج التدريب والقيادة','certificates.status')],
      ['من دون فاتورة أو قسط، مش طالب الكشف المالي.']:[d(question,'finance.invoices','negative')],
      ['ممكن مبلغ فاتورتي الحالية، بشكل مختصر لو تكرمت؟']:[d(question,'finance.invoices')],
      ['بلا فاتورة أو قسط، بس بدي حالة قبولي']:[d('بلا فاتورة','finance.invoices','negative'),d('قسط','finance.installments','negative'),d('بس بدي حالة قبولي','admissions.status')],
      ['ممكن مبلغ فاتورتي الحالية؟']:[d(question,'finance.invoices')],
      ['شو صار بتذكرة الدعم '+ticketId+'، وكم فاتورتي؟']:[{...d('شو صار بتذكرة الدعم '+ticketId,'support.status'),qualifier:{kind:'specific',reference:{source:'current',slots:[1]}}},d('كم فاتورتي','finance.invoices')],
      ['ابحث عن كتاب بالمكتبة، وكم فاتورتي؟']:[{...d('ابحث عن كتاب بالمكتبة','library.search'),parameters:{kind:'book',programmeFilter:'selected'}},d('كم فاتورتي','finance.invoices')],
      ['ابحث عن كتاب بالمكتبة، ابحث عن كتاب بالمكتبة، وكم فاتورتي؟']:[{...d('ابحث عن كتاب بالمكتبة','library.search'),parameters:{kind:'book',programmeFilter:'selected'}},{...d('ابحث عن كتاب بالمكتبة','library.search'),parameters:{kind:'book',programmeFilter:'selected'}},d('كم فاتورتي','finance.invoices')],
      ['شو دعواتي الشخصية، وكم فاتورتي؟']:[{...d('شو دعواتي الشخصية','meetings.schedule'),qualifier:{kind:'personal'}},d('كم فاتورتي','finance.invoices')],
      ['شو علي اليوم، وكم فاتورتي؟']:[d('شو علي اليوم','today.tasks'),d('كم فاتورتي','finance.invoices')],
      ['شو علي اليوم في برنامج التدريب والقيادة، وكم فاتورتي؟']:[d('شو علي اليوم في برنامج التدريب والقيادة','today.tasks'),d('كم فاتورتي','finance.invoices')],
      ['متى موعدي مع مشرفي في برنامج التدريب والقيادة، وكم فاتورتي؟']:[{...d('متى موعدي مع مشرفي في برنامج التدريب والقيادة','meetings.schedule'),scope:'programme',qualifier:{kind:'advisor'}},d('كم فاتورتي','finance.invoices')],
      ['قديش قيمة الفاتورة اللي لسه ما اعتمدوها وقديش باقي علي من رسوم البرنامج كله؟']:[d('قديش قيمة الفاتورة اللي لسه ما اعتمدوها','finance.invoices'),d('قديش باقي علي من رسوم البرنامج كله','finance.installments')],
      ['إثبات التحويل اللي رفعته، هل لازم أدفع مرة ثانية ولا أستنى؟']:[d(question,'finance.invoices')],
      ['كم المتبقي من خطة الرسوم؟']:[d(question,'finance.installments')],
      ['قديش قيمة فاتورتي؟']:[d(question,'finance.invoices')],
    }
    if(question==='طيب قديش؟'){
      if(previous&&previous.includes('فاتورتي')&&!previous.includes('قبولي'))return [d(question,'finance.invoices')]
      return [{index:1,text:question,polarity:'unknown',owner:'unknown',confidence:0.95}]
    }
    if(table[question])return table[question]
    if(['ايش المفروض انجز هسا؟','اعطيني اولوياتي اليوم','شو لازم انهي قبل نهاية اليوم؟','شو المطلوب مني هالنهار؟','شو الشغل اللي علي اخلصه هلا','ايه اللي مفروض اكمله اليوم'].includes(question))return [d(question,'today.tasks')]
    throw Error('no understanding decision for: '+question)
  }
  mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
    if(opts.system.includes('عقل فهم واحد')){
      understanding++
      const input=JSON.parse(opts.history[0].text)
      assert.equal(input.askerRole,'STUDENT')
      return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({selectedProgrammePresent:input.selectedProgrammePresent,previous:input.previous,decisions:decide(input.question,input.previous)})
    }
    calls++;if(financeChangeDuringPhrasing)amountA=98700;if(ticketChangeDuringPhrasing)ticketValue='QA ticket resolved';if(todayChangeDuringPhrasing)todayValue='QA changed agenda';if(trainingLinkChange)trainingLink='/dashboard/program/p-a?section=units';if(trainingChange)trainingState='QA new training unit';if(directorChange)directorState='QA director recommendation B approved';if(accountChangeDuringPhrasing)accountChanged=true;if(cohortChangeDuringPhrasing)cohortStart='2027-01-15T13:00:00.000Z';if(transcriptChangeDuringPhrasing)transcriptScopeValid=false;if(transcriptGradeChangeDuringPhrasing)transcriptGrade=82;if(reviewChangeDuringPhrasing)reviewVersion=9;if(lockDuringPhrasing)libraryLocked=true;if(revokeDuringPhrasing)user={...user,id:'another'}; const payload=JSON.stringify(opts)
    for(const privateText of ['PRIVATE NAME','QA-p-a','111.00','QA admission p-b','STALE RAW','a-a'])assert.ok(!payload.includes(privateText),privateText)
    const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
    frameCount=frames.length
    return frames.map(f=>f[1]+'\nبحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')+'\n'+f[5]).join('\n')
  }}))
  const {POST}=await import('./src/app/api/campus/talk/route')
  const ask=async (question,previous,followUpContext)=>{const response=await POST(new Request('http://localhost/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'finance-scholarships',programId:'p-a',question,previous,followUpContext})}));assert.equal(response.status,200);return response.json()}
  const first=await ask('كم فاتورتي في برنامج إدارة المشاريع والقيادة، وشو صار بقبولي في برنامج التدريب والقيادة، بلا أقساط')
  assert.deepEqual(first.parts.map(p=>[p.index,p.outcome]),[[1,'answer'],[2,'answer']])
  assert.match(first.parts[0].answer,/111.00/);assert.doesNotMatch(first.parts[0].answer,/222.00|QA admission/)
  assert.match(first.parts[1].answer,/QA admission p-b/)
  assert.deepEqual(reads.sort(),['admission:p-b','admission:p-b','admission:p-b','invoice:p-a','invoice:p-a','invoice:p-a'])
  assert.equal(calls,1);assert.equal(first.actions.length,0);assert.deepEqual(first.parts[0].actions,[]);assert.deepEqual(first.parts[1].actions,[])
  const priorCalls=calls;reads=[]
  const review=await ask('شو صار بطلب التمديد للفصل الثاني في برنامج التدريب والقيادة، وكم فاتورتي في برنامج إدارة المشاريع والقيادة؟')
  assert.deepEqual(review.parts.map(p=>p.outcome),['answer','answer'])
  assert.match(review.parts[0].answer,/QA extension B/);assert.doesNotMatch(review.parts[0].answer,/111.00/)
  assert.match(review.parts[1].answer,/111.00/);assert.deepEqual(reads.sort(),['invoice:p-a','invoice:p-a','invoice:p-a','review:p-b','review:p-b','review:p-b'])
  assert.equal(calls,priorCalls+1);calls=priorCalls;reads=[]
  reviewChangeDuringPhrasing=true
  const changed=await ask('شو صار بطلب التمديد للفصل الثاني في برنامج التدريب والقيادة، وكم فاتورتي في برنامج إدارة المشاريع والقيادة؟')
  assert.deepEqual(changed.parts.map(p=>p.outcome),['unavailable','answer'])
  assert.doesNotMatch(changed.parts[0].answer,/QA extension|7 days|9 days/)
  assert.match(changed.parts[1].answer,/111.00/)
  assert.equal(calls,priorCalls+1);calls=priorCalls;reads=[];reviewChangeDuringPhrasing=false;reviewVersion=7
  const transcript=await ask('شو سجلي الأكاديمي في برنامج التدريب والقيادة، وكم فاتورتي في برنامج إدارة المشاريع والقيادة؟')
  assert.deepEqual(transcript.parts.map(p=>p.outcome),['answer','answer'])
  assert.match(transcript.parts[0].answer,/QA transcript B grade 0/);assert.match(transcript.parts[1].answer,/111.00/)
  assert.ok(transcript.parts[0].actions.some(a=>a.href==='/dashboard?tab=transcript&programId=p-b&enrollmentId=e-b'))
  assert.deepEqual(reads.sort(),['invoice:p-a','invoice:p-a','invoice:p-a','transcript:p-b','transcript:p-b','transcript:p-b']);assert.equal(calls,priorCalls+1);calls=priorCalls;reads=[]
  transcriptChangeDuringPhrasing=true
  const oldRecord=await ask('شو سجلي الأكاديمي في برنامج التدريب والقيادة، وكم فاتورتي في برنامج إدارة المشاريع والقيادة؟')
  assert.deepEqual(oldRecord.parts.map(p=>p.outcome),['unavailable','answer']);assert.deepEqual(oldRecord.parts[0].actions,[])
  assert.doesNotMatch(oldRecord.parts[0].answer,/QA transcript/);assert.match(oldRecord.parts[1].answer,/111.00/)
  assert.equal(calls,priorCalls+1);calls=priorCalls;reads=[];transcriptChangeDuringPhrasing=false;transcriptScopeValid=true
  transcriptGradeChangeDuringPhrasing=true
  const staleGrade=await ask('شو سجلي الأكاديمي في برنامج التدريب والقيادة، وكم فاتورتي في برنامج إدارة المشاريع والقيادة؟')
  assert.deepEqual(staleGrade.parts.map(p=>p.outcome),['unavailable','answer'])
  assert.deepEqual(staleGrade.parts[0].actions,[])
  assert.doesNotMatch(staleGrade.parts[0].answer,/QA transcript|grade 0|grade 82/)
  assert.match(staleGrade.parts[1].answer,/111.00/)
  assert.deepEqual(reads.sort(),['invoice:p-a','invoice:p-a','invoice:p-a','transcript:p-b','transcript:p-b','transcript:p-b'])
  assert.equal(calls,priorCalls+1);calls=priorCalls;reads=[];transcriptGradeChangeDuringPhrasing=false;transcriptGrade=0
  const cohort=await ask('متى تبدأ دفعتي في برنامج التدريب والقيادة، وكم فاتورتي في برنامج إدارة المشاريع والقيادة؟')
  assert.deepEqual(cohort.parts.map(p=>p.outcome),['answer','answer'])
  assert.match(cohort.parts[0].answer,/QA cohort B/);assert.match(cohort.parts[1].answer,/111.00/)
  assert.deepEqual(reads.sort(),['cohort:p-b','cohort:p-b','cohort:p-b','invoice:p-a','invoice:p-a','invoice:p-a'])
  assert.equal(calls,priorCalls+1);calls=priorCalls;reads=[]
  cohortChangeDuringPhrasing=true
  const shifted=await ask('متى تبدأ دفعتي في برنامج التدريب والقيادة، وكم فاتورتي في برنامج إدارة المشاريع والقيادة؟')
  assert.deepEqual(shifted.parts.map(p=>p.outcome),['unavailable','answer'])
  assert.doesNotMatch(shifted.parts[0].answer,/2027|QA cohort/)
  assert.match(shifted.parts[1].answer,/111.00/)
  assert.equal(calls,priorCalls+1);calls=priorCalls;reads=[];cohortChangeDuringPhrasing=false;cohortStart='2027-01-15T11:00:00.000Z'

  const training=await ask('شو أنشطة التدريب في برنامج التدريب والقيادة، وكم فاتورتي في برنامج إدارة المشاريع والقيادة؟')
  assert.deepEqual(training.parts.map(p=>p.outcome),['answer','answer'])
  assert.match(training.parts[0].answer,/QA training B unit/);assert.match(training.parts[1].answer,/111.00/)
  assert.equal(training.parts[0].actions.length,3);assert.ok(training.parts[0].actions.every(a=>a.href.startsWith('/dashboard/program/p-b?section=')))
  assert.deepEqual(reads.sort(),['invoice:p-a','invoice:p-a','invoice:p-a','training:p-b','training:p-b','training:p-b'])
  assert.equal(calls,priorCalls+1);calls=priorCalls;reads=[]
  trainingChange=true
  const changedTraining=await ask('شو أنشطة التدريب في برنامج التدريب والقيادة، وكم فاتورتي في برنامج إدارة المشاريع والقيادة؟')
  assert.deepEqual(changedTraining.parts.map(p=>p.outcome),['unavailable','answer']);assert.deepEqual(changedTraining.parts[0].actions,[])
  assert.doesNotMatch(changedTraining.parts[0].answer,/QA training/);assert.match(changedTraining.parts[1].answer,/111.00/)
  assert.equal(calls,priorCalls+1);calls=priorCalls;reads=[];trainingChange=false;trainingState='QA training B unit'
  trainingLinkChange=true
  const replacedLink=await ask('شو أنشطة التدريب في برنامج التدريب والقيادة، وكم فاتورتي في برنامج إدارة المشاريع والقيادة؟')
  assert.deepEqual(replacedLink.parts.map(p=>p.outcome),['unavailable','answer']);assert.deepEqual(replacedLink.parts[0].actions,[])
  assert.match(replacedLink.parts[1].answer,/111.00/)
  assert.equal(calls,priorCalls+1);calls=priorCalls;reads=[];trainingLinkChange=false;trainingLink='/dashboard/program/p-b?section=units'
  const director=await ask('شو صار بتوصية الدكتور محمد في برنامج التدريب والقيادة، وكم فاتورتي في برنامج إدارة المشاريع والقيادة؟')
  assert.deepEqual(director.parts.map(p=>p.outcome),['answer','answer'])
  assert.match(director.parts[0].answer,/QA director recommendation B pending/);assert.match(director.parts[1].answer,/111.00/)
  assert.deepEqual(reads.sort(),['director:p-b','director:p-b','director:p-b','invoice:p-a','invoice:p-a','invoice:p-a'])
  assert.equal(calls,priorCalls+1);calls=priorCalls;reads=[]
  directorChange=true
  const changedDirector=await ask('شو صار بتوصية الدكتور محمد في برنامج التدريب والقيادة، وكم فاتورتي في برنامج إدارة المشاريع والقيادة؟')
  assert.deepEqual(changedDirector.parts.map(p=>p.outcome),['unavailable','answer'])
  assert.doesNotMatch(changedDirector.parts[0].answer,/QA director/);assert.match(changedDirector.parts[1].answer,/111.00/)
  assert.equal(calls,priorCalls+1);calls=priorCalls;reads=[];directorChange=false;directorState='QA director recommendation B pending'
  const directorFollow=await ask('طيب شو صار بالتوصية؟','راجعت الدكتور محمد بخصوص قضيتي في برنامج التدريب والقيادة')
  assert.match(directorFollow.answer,/QA director recommendation B pending/)
  assert.deepEqual(reads.sort(),['director:p-b','director:p-b','director:p-b'])
  assert.equal(calls,priorCalls+1);calls=priorCalls;reads=[]
  const identity=await ask('شو وضعي، وكم فاتورتي؟')
  assert.deepEqual(identity.parts.map(p=>p.outcome),['answer','answer'])
  assert.match(identity.parts[0].answer,/QA account states A and B/);assert.match(identity.parts[1].answer,/111.00/)
  assert.deepEqual(reads.sort(),['account','invoice:p-a','invoice:p-a','invoice:p-a'])
  assert.equal(calls,priorCalls+1);calls=priorCalls;reads=[]
  accountChangeDuringPhrasing=true
  const newIdentity=await ask('شو وضعي، وكم فاتورتي؟')
  assert.deepEqual(newIdentity.parts.map(p=>p.outcome),['unavailable','answer'])
  assert.doesNotMatch(newIdentity.parts[0].answer,/QA account states/);assert.match(newIdentity.parts[1].answer,/111.00/)
  assert.equal(calls,priorCalls+1);calls=priorCalls;reads=[];accountChangeDuringPhrasing=false;accountChanged=false

  reads=[]
  const scopedPlan=await ask('كم المتبقي من خطة الرسوم، وشو صار بقبولي في برنامج التدريب والقيادة')
  assert.deepEqual(scopedPlan.parts.map(p=>p.outcome),['answer','answer'])
  assert.match(scopedPlan.parts[0].answer,/375/)
  assert.deepEqual(scopedPlan.parts[0].actions,[{label:'فتح خطة الرسوم المحددة داخل المقر',href:'/dashboard?tab=payments&plan=a-a',programId:'p-a'}])
  assert.equal(scopedPlan.parts[1].actions.length,0)
  assert.equal(calls,2)
  reads=[];user={...user,id:'another'}
  const revoked=await ask('كم فاتورتي، وشو صار بقبولي')
  assert.deepEqual(revoked.parts.map(p=>p.outcome),['denied','denied'])
  assert.equal(calls,2);assert.equal(reads.length,0)
  user={...user,id:'owner'};revokeAfterRead=true
  const duringRead=await ask('كم فاتورتي، وشو صار بقبولي')
  assert.ok(duringRead.parts.every(p=>p.outcome==='denied'));assert.equal(calls,2)
  assert.doesNotMatch(duringRead.answer,/111.00|QA admission/)
  user={...user,id:'owner'};revokeAfterRead=false
  const mixed=await ask('كم فاتورتي، وشو امتحاناتي؟')
  assert.deepEqual(mixed.parts.map(p=>p.outcome),['answer','unavailable'])
  assert.match(mixed.parts[0].answer,/111.00/)
  assert.equal(calls,3)
  revokeDuringPhrasing=true
  const duringPhrasing=await ask('كم فاتورتي، وشو صار بقبولي')
  assert.ok(duringPhrasing.parts.every(p=>p.outcome==='denied'))
  assert.doesNotMatch(duringPhrasing.answer,/111.00|QA admission/)
  assert.equal(calls,4)
  revokeDuringPhrasing=false
  user={...user,id:'owner'};reads=[]
  const study=await ask('شو تقدمي في برنامج إدارة المشاريع والقيادة، وشو شهادتي في برنامج التدريب والقيادة؟')
  assert.deepEqual(study.parts.map(p=>p.outcome),['answer','answer'])
  assert.match(study.parts[0].answer,/QA study A/)
  assert.match(study.parts[1].answer,/QA certificate B/)
  assert.deepEqual(reads.sort(),['certificate:p-b','certificate:p-b','certificate:p-b','study:p-a','study:p-a','study:p-a'])
  assert.equal(calls,5)
  reads=[]
  const refusal=await ask('من دون فاتورة أو قسط، مش طالب الكشف المالي.')
  assert.equal(refusal.outcome,'answer');assert.equal(refusal.contextAmbiguous,true);assert.deepEqual(refusal.actions,[])
  assert.equal(reads.length,0);assert.equal(calls,5)
  const styled=await ask('ممكن مبلغ فاتورتي الحالية، بشكل مختصر لو تكرمت؟')
  assert.deepEqual(styled.parts.map(p=>p.outcome),['answer'])
  assert.match(styled.parts[0].answer,/111.00/);assert.deepEqual(reads,['invoice:p-a','invoice:p-a','invoice:p-a']);assert.equal(calls,6)
  reads=[]
  const mixedNegation=await ask('بلا فاتورة أو قسط، بس بدي حالة قبولي')
  assert.deepEqual(mixedNegation.parts.map(p=>p.outcome),['answer'])
  assert.deepEqual(reads,['admission:p-a','admission:p-a','admission:p-a']);assert.equal(calls,7)
  reads=[]
  const plain=await ask('ممكن مبلغ فاتورتي الحالية؟')
  assert.deepEqual(plain.parts.map(p=>[p.outcome,p.answer,p.actions]),styled.parts.map(p=>[p.outcome,p.answer,p.actions]))
  assert.deepEqual(reads,['invoice:p-a','invoice:p-a','invoice:p-a']);assert.equal(calls,8)
  reads=[];amountA=34500
  const fresh=await ask('طيب قديش؟','ممكن مبلغ فاتورتي الحالية، بشكل مختصر لو تكرمت؟')
  assert.match(fresh.parts[0].answer,/345.00/);assert.deepEqual(reads,['invoice:p-a','invoice:p-a','invoice:p-a']);assert.equal(calls,9)
  reads=[]
  const otherProgram=await ask('طيب قديش؟','كم فاتورتي في برنامج التدريب والقيادة؟')
  assert.match(otherProgram.parts[0].answer,/222.00/);assert.deepEqual(reads,['invoice:p-b','invoice:p-b','invoice:p-b']);assert.equal(calls,10)
  reads=[]
  const ambiguousFollow=await ask('طيب قديش؟','كم فاتورتي، وشو صار بقبولي؟')
  assert.equal(ambiguousFollow.outcome,'clarify');assert.equal(reads.length,0);assert.equal(calls,10)
  const switched=await ask('طيب قديش؟','كم فاتورتي؟','ambiguous')
  assert.equal(switched.outcome,'clarify');assert.equal(calls,10)
  reads=[]
  const support=await ask('شو صار بتذكرة الدعم '+ticketId+'، وكم فاتورتي؟')
  assert.deepEqual(support.parts.map(p=>p.outcome),['answer','answer'])
  assert.match(support.parts[0].answer,/QA ticket in progress/)
  assert.deepEqual(reads.sort(),['invoice:p-a','invoice:p-a','invoice:p-a','ticket','ticket','ticket']);assert.equal(calls,11)
  reads=[]
  const library=await ask('ابحث عن كتاب بالمكتبة، وكم فاتورتي؟')
  assert.deepEqual(library.parts.map(p=>p.outcome),['answer','answer'])
  assert.match(library.parts[0].answer,/QA library book/)
  assert.deepEqual(reads.sort(),['invoice:p-a','invoice:p-a','invoice:p-a','library:p-a','library:p-a','library:p-a']);assert.equal(calls,12)
  reads=[];lockDuringPhrasing=true
  const locked=await ask('ابحث عن كتاب بالمكتبة، وكم فاتورتي؟')
  assert.deepEqual(locked.parts.map(p=>p.outcome),['denied','answer'])
  assert.doesNotMatch(locked.answer,/QA library book/);assert.match(locked.parts[0].answer,/امتحانك الجاري/)
  assert.match(locked.parts[1].answer,/345.00/)
  assert.equal(calls,13)
  libraryLocked=false;lockDuringPhrasing=false;reads=[]
  const meeting=await ask('شو دعواتي الشخصية، وكم فاتورتي؟')
  assert.deepEqual(meeting.parts.map(p=>p.outcome),['answer','answer'])
  assert.match(meeting.parts[0].answer,/QA invitation/)
  assert.deepEqual(reads.sort(),['invoice:p-a','invoice:p-a','invoice:p-a','meeting:account','meeting:account','meeting:account']);assert.equal(calls,14)
  reads=[]
  const agenda=await ask('شو علي اليوم، وكم فاتورتي؟')
  assert.deepEqual(agenda.parts.map(p=>p.outcome),['answer','answer'])
  assert.match(agenda.parts[0].answer,/QA personal agenda/)
  assert.deepEqual(reads.sort(),['invoice:p-a','invoice:p-a','invoice:p-a','today:account:all','today:account:all','today:account:all']);assert.equal(calls,15)
  reads=[]
  const agendaB=await ask('شو علي اليوم في برنامج التدريب والقيادة، وكم فاتورتي؟')
  assert.deepEqual(agendaB.parts.map(p=>p.outcome),['answer','answer'])
  assert.match(agendaB.parts[0].answer,/QA task B/)
  assert.deepEqual(reads.sort(),['invoice:p-a','invoice:p-a','invoice:p-a','today:programme:p-b','today:programme:p-b','today:programme:p-b']);assert.equal(calls,16)
  reads=[];lockDuringPhrasing=true
  const repeated='ابحث عن كتاب بالمكتبة، ابحث عن كتاب بالمكتبة، وكم فاتورتي؟'
  const duplicateAfter=await ask(repeated)
  assert.deepEqual(duplicateAfter.parts.map(p=>p.outcome),['denied','denied','answer'])
  assert.doesNotMatch(duplicateAfter.answer,/QA library book/)
  assert.match(duplicateAfter.parts[2].answer,/345.00/)
  assert.deepEqual(reads.sort(),['invoice:p-a','invoice:p-a','invoice:p-a','library:p-a','library:p-a','library:p-a']);assert.equal(calls,17)
  reads=[];libraryLocked=false;lockDuringPhrasing=false;lockAfterRead=true
  const duplicateBefore=await ask(repeated)
  assert.deepEqual(duplicateBefore.parts.map(p=>p.outcome),['denied','denied','answer'])
  assert.equal(frameCount,1);assert.doesNotMatch(duplicateBefore.answer,/QA library book/)
  assert.match(duplicateBefore.parts[2].answer,/345.00/)
  assert.deepEqual(reads.sort(),['invoice:p-a','invoice:p-a','invoice:p-a','library:p-a','library:p-a','library:p-a']);assert.equal(calls,18)
  lockAfterRead=false;libraryLocked=false
  reads=[]
  const advisor=await ask('متى موعدي مع مشرفي في برنامج التدريب والقيادة، وكم فاتورتي؟')
  assert.deepEqual(advisor.parts.map(p=>p.outcome),['answer','answer'])
  assert.match(advisor.parts[0].answer,/QA advisor B/);assert.doesNotMatch(advisor.parts[0].answer,/QA invitation/)
  assert.deepEqual(reads.sort(),['invoice:p-a','invoice:p-a','invoice:p-a','meeting:p-b','meeting:p-b','meeting:p-b']);assert.equal(calls,19)
  const {planCampusOrderedRequest}=await import('./src/lib/campus-ordered-request.ts')
  const missingMeetingProgram=planCampusOrderedRequest({desk:'advisor',question:'شو اجتماعاتي في برنامجي؟'},context,binding,Date.now()+5000)
  assert.equal(missingMeetingProgram.immediate.get(1),'clarify');assert.equal(missingMeetingProgram.invocations.size,0)
  missingMeetingProgram.registry.dispose()
  const onlyProgramMeeting=planCampusOrderedRequest({desk:'advisor',question:'شو اجتماعاتي في برنامجي؟'},
    {...context,programs:[context.programs[1]]},binding,Date.now()+5000)
  assert.equal(onlyProgramMeeting.work.length,1)
  const sole=[...onlyProgramMeeting.invocations.values()][0]
  assert.equal(sole.query.programId,'p-b');assert.equal(onlyProgramMeeting.registry.verified(sole.operation.scope).kind,'programme')
  onlyProgramMeeting.registry.dispose()
  reads=[];calls=0;profileMode='default'
  const combined=await ask('قديش قيمة الفاتورة اللي لسه ما اعتمدوها وقديش باقي علي من رسوم البرنامج كله؟')
  assert.deepEqual(combined.parts.map(p=>p.outcome),['answer','answer'])
  assert.match(combined.parts[0].answer,/345.00/);assert.doesNotMatch(combined.parts[0].answer,/375/)
  assert.match(combined.parts[1].answer,/375/);assert.doesNotMatch(combined.parts[1].answer,/345.00/)
  assert.deepEqual(reads,['invoice:p-a','invoice:p-a','invoice:p-a']);assert.equal(calls,1)
  // A bound invoice source is not authority to read the independent
  // tuition ledger merely because a new proof phrasing was selected.
  const beforeProofPlan=planReads;proofPending=true;reads=[];calls=0
  const proof=await ask('إثبات التحويل اللي رفعته، هل لازم أدفع مرة ثانية ولا أستنى؟')
  assert.equal(proof.outcome,'answer');assert.match(proof.answer,/بانتظار مراجعة الإدارة/)
  assert.doesNotMatch(proof.answer,/375|QA plan|خطة رسوم «/)
  assert.equal(planReads,beforeProofPlan);assert.deepEqual(reads,['invoice:p-a','invoice:p-a','invoice:p-a']);assert.equal(calls,1)
  assert.ok(!proof.parts[0].actions?.some(a=>a.href.includes('&plan=')))
  // A separately requested plan still has its own official reader.
  proofPending=false;reads=[];calls=0
  const remaining=await ask('كم المتبقي من خطة الرسوم؟')
  assert.equal(remaining.outcome,'answer');assert.match(remaining.answer,/375/)
  assert.equal(planReads,beforeProofPlan+3);assert.deepEqual(reads,[]);assert.equal(calls,1) // initial plan read + guard re-reads
  for(const mode of ['disabled','error']){
    profileMode=mode;calls=0;reads=[]
    const stopped=await ask('قديش قيمة فاتورتي؟')
    assert.notEqual(stopped.outcome,'answer');assert.equal(calls,0);assert.deepEqual(reads,[])
  }
  profileMode='enabled'
  // New natural near-term agenda questions: one authorized account
  // reader, no ambient selected programme and one existing AI call.
  for(const q of ['ايش المفروض انجز هسا؟','اعطيني اولوياتي اليوم','شو لازم انهي قبل نهاية اليوم؟','شو المطلوب مني هالنهار؟','شو الشغل اللي علي اخلصه هلا','ايه اللي مفروض اكمله اليوم']){
    reads=[];calls=0
    const answer=await ask(q)
    assert.equal(answer.source,'ai',JSON.stringify(answer));assert.match(answer.answer,/QA personal agenda/)
    assert.deepEqual(reads,['today:account:all','today:account:all','today:account:all']);assert.equal(calls,1)
  }
  // Real talk-route orchestration: a changed source blocks its own old
  // clause after the model call while independent verified siblings survive.
  reads=[];calls=0;financeChangeDuringPhrasing=true;amountA=34500
  const changedInvoice=await ask('كم فاتورتي في برنامج إدارة المشاريع والقيادة، وشو صار بقبولي في برنامج التدريب والقيادة، بلا أقساط')
  assert.deepEqual(changedInvoice.parts.map(p=>p.outcome),['unavailable','answer'])
  assert.doesNotMatch(changedInvoice.parts[0].answer,/345.00|987.00/);assert.match(changedInvoice.parts[1].answer,/QA admission p-b/)
  assert.deepEqual(reads.sort(),['admission:p-b','admission:p-b','admission:p-b','invoice:p-a','invoice:p-a','invoice:p-a'])
  financeChangeDuringPhrasing=false;amountA=34500
  reads=[];calls=0;ticketChangeDuringPhrasing=true
  const changedTicket=await ask('شو صار بتذكرة الدعم '+ticketId+'، وكم فاتورتي؟')
  assert.deepEqual(changedTicket.parts.map(p=>p.outcome),['unavailable','answer'])
  assert.doesNotMatch(changedTicket.parts[0].answer,/QA ticket/);assert.match(changedTicket.parts[1].answer,/345.00/)
  assert.deepEqual(reads.sort(),['invoice:p-a','invoice:p-a','invoice:p-a','ticket','ticket','ticket'])
  ticketChangeDuringPhrasing=false;ticketValue='QA ticket in progress'
  reads=[];calls=0;todayChangeDuringPhrasing=true
  const changedAgenda=await ask('شو علي اليوم، وكم فاتورتي؟')
  assert.deepEqual(changedAgenda.parts.map(p=>p.outcome),['unavailable','answer'])
  assert.doesNotMatch(changedAgenda.parts[0].answer,/QA personal agenda|QA changed agenda/);assert.match(changedAgenda.parts[1].answer,/345.00/)
  assert.deepEqual(reads.sort(),['invoice:p-a','invoice:p-a','invoice:p-a','today:account:all','today:account:all','today:account:all'])
  todayChangeDuringPhrasing=false;todayValue='QA personal agenda'
  for(const q of ['شو امتحاناتي؟','شو امتحاناتي، بشكل مختصر لو تكرمت؟']){
    const plan=planCampusOrderedRequest({desk:'exams-appeals',question:q,programId:'p-a'},context,binding,Date.now()+5000)
    assert.ok(plan&&!plan.overflow);assert.equal(plan.invocations.size,1)
    const invocation=[...plan.invocations.values()][0];assert.equal(invocation.tool.name,'exams.list');assert.equal(invocation.query.programId,'p-a');assert.deepEqual(plan.registry.verified(invocation.operation.scope).enrollmentIds,['e-a']);plan.registry.dispose()
  }
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(child.exitCode)throw Error(child.stderr.toString())
 expect(child.exitCode).toBe(0)
})

test('a public visitor asking about their supervisor or lecture gets safe service navigation, not a private read',()=>{
 const child=Bun.spawnSync([process.execPath,'-e',String.raw`
  import {mock} from 'bun:test'
  import assert from 'node:assert/strict'
  let reads=0,model=0,understanding=0,legacy=0
  let role='GUEST',forcedDecisions
  const actor=()=>role==='GUEST'?null:{id:'synthetic-'+role,role:role==='UNVERIFIED'?'STUDENT':role,status:role==='DISABLED'?'SUSPENDED':'ACTIVE',email:'fixture@example.test',emailVerifiedAt:role==='UNVERIFIED'?null:new Date()}
  mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
  mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
  mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
  mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>actor(),getCurrentUser:async()=>actor()}))
  mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async()=>{legacy++;throw Error('no legacy record read')}}))
  mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
    assert.equal(user?.id??null,actor()?.id??null)
    assert.ok(services.every(service=>['supervisor.notes','lectures.schedule'].includes(service)),JSON.stringify(services))
    const context={name:null,role,programs:[],cards:[]}
    const binding={actorId:user?.id??null,role,publicProgramIds:[],enrolled:[],admissions:[]}
    return {context,binding,minimalBinding:true}
  }}))
  mock.module('@/lib/campus-supervision-facts',()=>({readCampusSupervisionFacts:async()=>{reads++;throw Error('private read')}}))
  mock.module('@/lib/campus-lecture-facts',()=>({readCampusLectureFacts:async()=>{reads++;throw Error('private read')}}))
  mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
    if(opts.system.includes('عقل فهم واحد')){
      understanding++
      const input=JSON.parse(opts.history[0].text)
      assert.equal(input.askerRole,role)
      const service=/مشرف|متابعتي/.test(input.question)?'supervisor.notes':'lectures.schedule'
      return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({selectedProgrammePresent:input.selectedProgrammePresent,previous:input.previous,decisions:forcedDecisions??[{index:1,text:input.question,polarity:'positive',owner:'self',service,confidence:0.95}]})
    }
    model++;throw Error('composition not needed for access condition')
  }}))
  const {POST}=await import('./src/app/api/campus/talk/route')
  async function ask(question,extra={}){
    const response=await POST(new Request('http://localhost/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'reception',question,...extra})}))
    assert.equal(response.status,200)
    return response.json()
  }
  const positiveCases=[
    ['من مشرفي؟','advisor',/يظهر اسم المشرف بعد القبول والتعيين/],
    ['متى محاضرتي؟','lecturer',/تظهر محاضرات الدفعة بعد تفعيل الدراسة/],
    ['يا ريت تعرفني مين مشرفي لو سمحت؟','advisor',/يظهر اسم المشرف بعد القبول والتعيين/],
    ['بدي أعرف كيف أحضر محاضرتي، لو سمحت؟','lecturer',/تظهر محاضرات الدفعة بعد تفعيل الدراسة/],
    ['مين الشخص المسؤول عن متابعتي الأكاديمية؟','advisor',/يظهر اسم المشرف بعد القبول والتعيين/],
    ['وين اللقاء الدراسي اللي مفروض أحضره؟','lecturer',/تظهر محاضرات الدفعة بعد تفعيل الدراسة/],
  ]
  for(role of ['GUEST','VISITOR'])for(const [question,desk,condition] of positiveCases){
    const body=await ask(question)
    assert.equal(body.desk,desk);assert.equal(body.outcome,'denied');assert.equal(body.contextAmbiguous,true)
    assert.match(body.publicAccessCondition,condition)
    assert.deepEqual(body.actions,[{label:'البرامج والتقديم',href:'/apply'}])
    assert.equal(body.parts,undefined)
  }
  assert.equal(understanding,12)
  const decision=(text,service,polarity='positive',owner='self')=>({index:1,text,service,polarity,owner,confidence:0.95})
  role='GUEST'
  for(const [question,decisions,extra] of [
    ['ما بدي أعرف مين مشرفي',[decision('ما بدي أعرف مين مشرفي','supervisor.notes','negative')]],
    ['مين مشرف أختي؟',[decision('مين مشرف أختي؟','supervisor.notes','positive','other')]],
    ['من مشرفي؟ وكيف أحضر محاضرتي؟',[decision('من مشرفي؟','supervisor.notes'),decision('وكيف أحضر محاضرتي؟','lectures.schedule')]],
    ['من مشرفي؟ بس لا تفتح المكتب',[decision('من مشرفي؟','supervisor.notes')]],
    ['من مشرفي؟',[decision('من مشرفي؟','supervisor.notes','unknown')]],
    ['من مشرفي؟',[decision('من مشرفي؟','supervisor.notes')],{programId:'foreign-program'}],
  ]){
    forcedDecisions=decisions
    const body=await ask(question,extra)
    assert.equal(body.publicAccessCondition,undefined,question)
    assert.ok(!body.actions?.some(action=>action.href==='/apply'),question)
    if(question==='مين مشرف أختي؟'){
      assert.equal(body.outcome,'denied')
      assert.equal(body.recordStatus,'not-read')
      assert.match(body.answer,/صلاحيات حسابك/)
      assert.doesNotMatch(body.answer,/طلبت عدم عرضها/)
    }
    if(question==='ما بدي أعرف مين مشرفي'){
      assert.equal(body.outcome,'answer');assert.match(body.answer,/لن أعرض/)
    }
  }
  forcedDecisions=undefined
  // Existing account-verification and disabled/staff policies are not
  // relaxed by a positive navigation decision.
  for(role of ['UNVERIFIED','DISABLED','ADMIN','SUPERVISOR']){
    const body=await ask('من مشرفي؟')
    assert.equal(body.publicAccessCondition,undefined,role)
    assert.ok(!body.actions?.some(action=>action.href==='/apply'),role)
  }
  assert.equal(reads,0);assert.equal(model,0);assert.equal(legacy,0)
  assert.equal(understanding,23)
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(child.exitCode)throw Error(child.stderr.toString())
 expect(child.exitCode).toBe(0)
})

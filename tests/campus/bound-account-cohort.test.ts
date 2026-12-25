import {expect,test} from 'bun:test'
test('account state and cohort date derive from verified roles and frozen authoritative pair/reservation, never another programme',()=>{
 const p=Bun.spawnSync([process.execPath,'-e',String.raw`
 import {mock} from 'bun:test'
 import assert from 'node:assert/strict'
 let actor={id:'owner',role:'STUDENT',status:'ACTIVE',email:'qa@example.invalid',emailVerifiedAt:new Date()}
 let active=false,approved=true,ambiguous=false,changed=false,graduated=true,multiApplications=false,overrideStatus=null,noRecords=false,dbDown=false,reads=[],overrideAppStatus=null
 const res={userId:'owner',programId:'b',activatedAt:null,releasedAt:null,
   plan:{revision:2,status:'APPROVED',teachingMode:'HUMAN',program:{active:true},supervisor:{role:'SUPERVISOR',status:'ACTIVE'}},
   cohort:{programId:'b',planRevision:2,status:'SCHEDULE_APPROVED',scheduledStartAt:new Date('2027-01-15T11:00:00Z'),activatedAt:null}}
 mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor,getSessionUserForStatus:async()=>actor}))
 mock.module('@/lib/db',()=>({db:{
   enrollment:{findFirst:async q=>{assert.equal(q.where.programId,'b');return active?{id:'new'}:null},findMany:async q=>{reads.push(['enrollment',q.select]);if(dbDown)throw Error('db down');return changed||noRecords?[]:[{id:'ea',programId:'a',status:overrideStatus??(graduated?'CERTIFIED':'ACTIVE'),studyMode:'AI_SELF_STUDY',program:{titleAr:'QA A'},createdAt:new Date()}].filter(r=>!q.where.programId||q.where.programId===r.programId)}},
   admissionApplication:{findMany:async q=>{
     reads.push(['admission',q.select]);if(noRecords)return [];assert.equal(q.where.userId,'owner');if(q.where.email)assert.equal(q.where.email,'qa@example.invalid')
     if(q.where.programId==='b'){
       assert.equal(q.where.programId,'b')
       const app={id:'ab',programId:'b',program:'QA B',status:overrideAppStatus??'AWAITING_TUITION',studyModeChoice:'HUMAN_LECTURER',learningWaitingRegistration:{...res,cohort:{...res.cohort,planRevision:approved?2:3}}}
       return multiApplications?[app,{...app,id:'ab2',status:'REJECTED',learningWaitingRegistration:null}]:ambiguous?[app,{...app,id:'ab2'}]:[app]
     }
     return q.where.learningWaitingRegistration===null?[]:[{id:'ab',programId:'b',program:'QA B',status:'AWAITING_TUITION',studyModeChoice:'HUMAN_LECTURER',learningWaitingRegistration:res}]
   }}
 }}))
 const {readBoundCohortLaunch,boundCohortLaunchToFacts}=await import('./src/lib/campus-bound-cohort')
 const {readBoundCampusAccount,verifyCampusAccountScope,readCampusAccountContext}=await import('./src/lib/campus-account-status')
 const b={kind:'programme',actorId:'owner',role:'STUDENT',programId:'b',enrollmentIds:[],enrollmentPairs:[],admissionIds:['ab']}
 assert.deepEqual(await readBoundCohortLaunch(b),{status:'approved',startsAt:'2027-01-15T11:00:00.000Z'})
 approved=false;assert.deepEqual(await readBoundCohortLaunch(b),{status:'none'});approved=true
 ambiguous=true;assert.deepEqual(await readBoundCohortLaunch(b),{status:'unavailable'});assert.deepEqual(await readBoundCohortLaunch({...b,admissionIds:['ab','ab2']}),{status:'ambiguous'})
 // The portal intentionally asks which request when several current
 // waiting requests exist even if neither has an approved date.
 approved=false;assert.deepEqual(await readBoundCohortLaunch({...b,admissionIds:['ab','ab2']}),{status:'ambiguous'});approved=true;ambiguous=false
 active=true;assert.deepEqual(await readBoundCohortLaunch(b),{status:'none'});active=false
 assert.equal(boundCohortLaunchToFacts({status:'ambiguous'})[0].outcome,'clarify')
 const account={kind:'account',actorId:'owner',role:'STUDENT',enrollmentIds:['ea'],enrollmentPairs:[{enrollmentId:'ea',programId:'a'}],admissionIds:['ab']}
 const context={role:'STUDENT',name:'PRIVATE NAME',programs:[{id:'a',title:'QA A',state:'GRADUATED',supervisor:null},{id:'b',title:'QA B',state:'waiting',studyMode:'HUMAN_LECTURER',supervisor:null}],cards:[]}
 let facts=await readBoundCampusAccount(account,context)
 assert.match(facts[1].value,/خريج/);assert.match(facts[2].value,/بانتظار إطلاق الدفعة/)
 assert.doesNotMatch(facts[1].value,/لا تُحتسب فترة الانتظار/)
 assert.match(facts[2].value,/لا تُحتسب فترة الانتظار قبل التفعيل من مدة الدراسة/)
 assert.doesNotMatch(JSON.stringify(facts),/PRIVATE NAME/)
 const expected=facts.map(f=>f.value);graduated=false;assert.equal(await verifyCampusAccountScope(account,expected),'unavailable');graduated=true;assert.equal(await verifyCampusAccountScope(account,expected),'allowed')
 for(const [status,label] of [['ACTIVE','تسجيل نشط'],['PENDING_PAYMENT','بانتظار السداد'],['WAITING_HUMAN_COHORT','بانتظار إطلاق الدفعة البشرية'],['SUPERVISOR_ASSIGNED','تم تعيين المشرف'],['THESIS','مرحلة إعداد بحث التخرج'],['COMPLETED','دون شهادة'],['CERTIFIED','خريج'],['EXPIRED','انتهت مدة الدراسة'],['LEGACY_CUSTOM','حالة التسجيل غير معروفة']]){
   overrideStatus=status;assert.match((await readBoundCampusAccount(account,context))[1].value,new RegExp(label))
 }
 overrideStatus='WAITING_HUMAN_COHORT';reads=[]
 const waiting=await readBoundCampusAccount(account,context,'waiting_duration')
 assert.match(waiting[0].value,/QA A.*لم يبدأ التسجيل الدراسي/);assert.match(waiting[1].value,/QA B.*لم يبدأ التسجيل الدراسي/)
 assert.deepEqual(reads.map(([source,select])=>[source,Object.keys(select).sort()]),[['enrollment',['id','program','programId','status']],['admission',['id','learningWaitingRegistration','program','programId','status','studyModeChoice']]])
 overrideStatus=null;reads=[];dbDown=true
 assert.match((await readBoundCampusAccount(account,context,'identity'))[0].value,/طالب/)
 assert.equal((await readCampusAccountContext('identity')).context.programs.length,0);assert.deepEqual(reads,[])
 dbDown=false;reads=[]
 const projected=await readCampusAccountContext('programs')
 assert.deepEqual(projected.context.programs.map(p=>p.title),['QA A','QA B'])
 assert.ok(projected.context.programs.every(p=>!('state' in p)))
 assert.deepEqual(reads.map(([source,select])=>[source,Object.keys(select).sort()]),[['enrollment',['id','program','programId']],['admission',['id','program','programId']]])
 reads=[];const titles=await readBoundCampusAccount(account,context,'programs');assert.match(titles[0].value,/QA A/);assert.match(titles[1].value,/QA B/)
 assert.doesNotMatch(JSON.stringify(titles),/خريج|انتظار|تسجيل نشط/)
 assert.deepEqual(reads.map(([source,select])=>[source,Object.keys(select).sort()]),[['enrollment',['id','program','programId']],['admission',['id','program','programId']]])
 reads=[];await assert.rejects(readCampusAccountContext('programs',{actorId:'changed-actor',role:'STUDENT'}));assert.deepEqual(reads,[])
 changed=true;assert.equal((await readBoundCampusAccount(account,context,'programs'))[0].outcome,'unavailable');changed=false
 reads=[];assert.match((await readBoundCampusAccount(b,context,'identity'))[0].value,/طالب/)
 assert.deepEqual(reads.map(([source,select])=>[source,Object.keys(select).sort()]),[['enrollment',['id','program','programId']],['admission',['id','program','programId']]])
 changed=true;assert.equal((await readBoundCampusAccount(account,context))[0].outcome,'unavailable');changed=false
 const bFacts=await readBoundCampusAccount({...b,admissionIds:['ab']},context)
 assert.match(bFacts[1].value,/QA B/);assert.doesNotMatch(JSON.stringify(bFacts),/QA A/)
 assert.match(bFacts[1].value,/لا تُحتسب فترة الانتظار قبل التفعيل من مدة الدراسة/)
 multiApplications=true
 const mixedApps=await readBoundCampusAccount({...b,admissionIds:['ab','ab2']},context)
 assert.match(mixedApps[1].value,/طلب التحاق: بانتظار إطلاق الدفعة/)
 assert.match(mixedApps[1].value,/طلب التحاق: طلب مرفوض/)
 multiApplications=false
 overrideAppStatus='DOCUMENTS_NEED_REPLACEMENT';const replacement=await readBoundCampusAccount(b,context,'study_state');assert.match(replacement[1].value,/مطلوب استبدال مستندات/);assert.doesNotMatch(replacement[1].value,/قيد المعالجة/)
 overrideAppStatus='CERTIFIED';const certified=await readBoundCampusAccount(b,context,'study_state');assert.match(certified[1].value,/تم إصدار الشهادة/);assert.match(certified[1].value,/حالة الطلب لا حالة التسجيل الدراسي/);overrideAppStatus=null
 dbDown=true;assert.equal((await readBoundCampusAccount(account,context))[0].outcome,'unavailable');dbDown=false
 noRecords=true
 const emptyAccount={...account,enrollmentIds:[],enrollmentPairs:[],admissionIds:[]}
 const emptyFacts=await readBoundCampusAccount(emptyAccount,context)
 assert.match(emptyFacts[1].value,/لا يظهر برنامج/);assert.equal(await verifyCampusAccountScope(emptyAccount,emptyFacts.map(f=>f.value)),'allowed')
 noRecords=false
 for(const role of ['ADMIN','SUPERVISOR','VISITOR']){
   actor={...actor,role}
   const scope={kind:role==='VISITOR'?'public':'account',actorId:'owner',role,enrollmentIds:[],admissionIds:[]}
   const r=await readBoundCampusAccount(scope,{...context,role})
   assert.equal(r.length,1);assert.notEqual(r[0].outcome,'denied');assert.doesNotMatch(JSON.stringify(r),/QA A|QA B/)
 }
 actor={...actor,role:'STUDENT',emailVerifiedAt:null}
 assert.match((await readBoundCampusAccount({kind:'public',actorId:'owner',role:'UNVERIFIED',enrollmentIds:[],admissionIds:[]},{...context,role:'UNVERIFIED'}))[0].value,/توثيق البريد/)
 actor={...actor,emailVerifiedAt:new Date()}
 actor={...actor,status:'DISABLED'}
 facts=await readBoundCampusAccount({kind:'public',actorId:'owner',role:'DISABLED',enrollmentIds:[],admissionIds:[]},{role:'DISABLED',name:'PRIVATE',programs:[],cards:[]})
 assert.match(facts[0].value,/غير نشط أو مقيّد/)
 assert.equal((await readBoundCampusAccount(account,context))[0].outcome,'denied')
 actor=null
 facts=await readBoundCampusAccount({kind:'public',actorId:null,role:'GUEST',enrollmentIds:[],admissionIds:[]},{role:'GUEST',name:null,programs:[],cards:[]})
 assert.match(facts[0].value,/زائر بلا تسجيل/)
 `],{cwd:process.cwd(),stderr:'pipe'})
 expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})

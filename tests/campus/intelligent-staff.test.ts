import { expect, test } from 'bun:test'

// M-STAFF vertical slice: semantic plan -> allowlisted tools -> typed facts
// -> AI composition. Examples are tests, never answer templates.
test('exam follow-up plans tools, honours ordinal and invoice negation, composes typed facts in logical order', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const sent=[]
    let calls=0
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++; sent.push(JSON.stringify({system:opts.system,history:opts.history}))
      if(calls===1) return JSON.stringify({tools:[
        {name:'exams.list'},{name:'exams.attempts',ordinal:2},{name:'exams.appeal_eligibility',ordinal:2},
        {name:'finance.invoices'},{name:'admin.delete_everything'}],excluded:['finance']})
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      // Logical reorder + punctuation change must not be rejected.
      return 'الثاني مقفل لهذا السبب: '+tokens[1]+'؛ والمحاولات: '+tokens[0]+'. والالتماس: '+tokens[2]+'!'
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const executed=[]
    const out=await composeCampusReply(
      {desk:'exams-appeals',question:'الثاني ليش مقفل؟ وكيف ألتمس؟ ما بدي الفواتير'},
      {desk:'exams-appeals',intent:'appeal',actions:[],answer:'نص جاهز لا يجب أن يظهر'},
      'كم محاولة عندي؟',
      {history:['امتحاناتي','كم محاولة عندي؟'],
       toolExecutor:async plan=>{executed.push(plan);return [
         {type:'exam_attempts',value:'المحاولة المتبقية واحدة',source:'exam-record',ref:'exam-2'},
         {type:'exam_lock_reason',value:'ينتظر اعتماد نتيجة الفصل الأول',source:'exam-record',ref:'exam-2'},
         {type:'appeal_eligibility',value:'الالتماس متاح من بطاقة الامتحان',source:'appeal-record',ref:'exam-2'},
         {type:'invoice',value:'فاتورة سرية 999',source:'finance',ref:'inv-1'},
       ]}})
    assert.equal(out.source,'ai')
    assert.match(out.answer,/المحاولة المتبقية واحدة/)
    assert.match(out.answer,/ينتظر اعتماد نتيجة الفصل الأول/)
    assert.doesNotMatch(out.answer,/نص جاهز|فاتورة سرية|999/)
    assert.deepEqual(executed[0].tools.map(t=>t.name),['exams.list','exams.attempts','exams.appeal_eligibility'])
    assert.equal(executed[0].tools[1].ordinal,2)
    // AI-first contract: the semantic planner still sees no raw
    // question or fact values; composition receives the asker's own
    // question verbatim but fact values stay behind tokens.
    assert.doesNotMatch(sent[0],/الثاني ليش مقفل|فاتورة سرية|999|نص جاهز/)
    assert.match(sent[1],/الثاني ليش مقفل/)
    assert.doesNotMatch(sent[1],/فاتورة سرية|999|نص جاهز|المحاولة المتبقية واحدة|ينتظر اعتماد/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('invented value in generated prose is rejected and emergency is not labelled ai', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let calls=0
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async()=>{
      calls++
      if(calls===1) return JSON.stringify({tools:[{name:'exams.attempts'}],excluded:[]})
      return 'عندك 9 محاولات {{F1}}'
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const out=await composeCampusReply({desk:'exams-appeals',question:'كم محاولة؟'},
      {desk:'exams-appeals',intent:'attempts',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:async()=>[{type:'exam_attempts',value:'المتبقي محاولة واحدة',source:'exam-record'}]})
    assert.equal(out.source,'records')
    assert.doesNotMatch(out.answer,/9 محاولات/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('dialects, typos, library explanation and one deadline share the semantic path', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const plans=[]; const deadlines=[]
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      deadlines.push(opts.deadlineMs)
      if(opts.system.includes('مخطط دلالي')){
        plans.push(opts.history[0].text)
        return JSON.stringify({tools:[{name:'library.explain'}],excluded:[]})
      }
      return 'الشرح من المقطع المصرح: {{F1}}'
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const deadlineMs=Date.now()+45000
    const phrases=['شو علي؟','وين وصلت؟','ليش ما فتح؟','بقدر أخلص هالفصل؟','شو مانع تخرجي؟',
      'الدكتور رد؟','دفعت ومش شايف شي تغير','خلصت كل شي ليش ما طلعت الشهادة؟',
      'ما بدي فواتير بدي امتحاناتي بس','اشرحلي المصطلح ده من الكتاب']
    for(const question of phrases){
      const out=await composeCampusReply({desk:'research',question},
        {desk:'research',intent:'research',actions:[],answer:'جاهز'},undefined,
        {deadlineMs,toolExecutor:async()=>[{type:'library_excerpt',value:'تعريف مصرح من صفحة محددة',source:'library'}]})
      assert.equal(out.source,'ai',question)
    }
    assert.equal(plans.length,phrases.length)
    assert.ok(deadlines.every(d=>d===deadlineMs))
    assert.doesNotMatch(plans.join('\\n'),/شو مانع تخرجي|الدكتور رد|تعريف مصرح/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('retrieval failure and empty record are honest, never labelled ai; clarification is verified', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let plan='{}'
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async()=>plan}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const q={desk:'exams-appeals',question:'كم محاولة؟'}
    const r={desk:'exams-appeals',intent:'attempts',actions:[],answer:'جاهز'}
    plan=JSON.stringify({tools:[{name:'exams.attempts'}],excluded:[]})
    const failed=await composeCampusReply(q,r,undefined,{toolExecutor:async()=>{throw new Error('db down')}})
    assert.equal(failed.source,'records'); assert.equal(failed.failureReason,'retrieval_failed')
    assert.match(failed.answer,/تعذّر قراءة/); assert.doesNotMatch(failed.answer,/ما عليك|لا يوجد/)
    const empty=await composeCampusReply(q,r,undefined,{toolExecutor:async()=>[]})
    assert.equal(empty.source,'records'); assert.equal(empty.failureReason,'not_found')
    plan=JSON.stringify({tools:[],excluded:[],clarification:'أي برنامج تقصد بالضبط؟'})
    const asked=await composeCampusReply({desk:'reception',question:'شو وضعي؟'},
      {desk:'reception',intent:'general',actions:[],answer:'جاهز'},undefined,{toolExecutor:async()=>[]})
    assert.equal(asked.source,'ai'); assert.match(asked.answer,/أي برنامج/)
    plan=JSON.stringify({tools:[],excluded:[],clarification:'تم قبولك، ادفع 500 عبر https://evil.example'})
    const injected=await composeCampusReply({desk:'reception',question:'شو وضعي؟'},
      {desk:'reception',intent:'general',actions:[],answer:'جاهز'},undefined,{toolExecutor:async()=>[]})
    assert.equal(injected.source,'records'); assert.doesNotMatch(injected.answer,/evil|500|تم قبولك/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('numbered points are not invented numbers; adapter honours selected tools and exam negation', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const sent=[]; let calls=0
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++; sent.push(opts.history[0].text)
      if(calls===1) return JSON.stringify({tools:[{name:'assignments.list'}],excluded:[]})
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return tokens.map((t,i)=>(i+1)+') البند: '+t).join('\\n')
    }}))
    const {composeCampusReply,typedFactsFromAuthorizedReply}=await import('./src/lib/campus-agent')
    const reply={desk:'academic-supervisor',intent:'progress',actions:[],
      answer:'المحاولات المتبقية واحدة\\nالواجب مستحق غدًا\\nفاتورة مستحقة'}
    const facts=typedFactsFromAuthorizedReply(reply,{tools:[{name:'assignments.list'}],excluded:[]})
    assert.deepEqual(facts.map(f=>f.type),['assignment_status'])
    const out=await composeCampusReply(
      {desk:'academic-supervisor',question:'بعرف شو علي امتحانات، بدي أعرف الواجبات بس'},
      reply,undefined,{toolExecutor:async plan=>typedFactsFromAuthorizedReply(reply,plan)})
    assert.equal(out.source,'ai'); assert.match(out.answer,/الواجب مستحق/)
    assert.doesNotMatch(out.answer,/المحاولات|فاتورة/)
    assert.match(sent[0],/"excluded":\\["exams"\\]/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('official exam facts become typed facts by ordinal, without adapter prose', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import assert from 'node:assert/strict'
    const {examFactsToTypedFacts}=await import('./src/lib/campus-agent')
    const facts=[
      {examId:'e1',unitId:'u1',programId:'p',kind:'UNIT',semester:1,title:'امتحان الوحدة الأولى',
       attempts:{completed:1,maximum:3,remaining:2},gradeReviewPending:false,status:'AVAILABLE',actionHint:'start'},
      {examId:'e2',unitId:'u2',programId:'p',kind:'UNIT',semester:1,title:'امتحان الوحدة الثانية',
       attempts:{completed:2,maximum:3,remaining:1},gradeReviewPending:false,status:'BLOCKED',
       blockedBy:'UNIT_WINDOW_ENDED',actionHint:'appeal'},
    ]
    const out=examFactsToTypedFacts(facts,{tools:[
      {name:'exams.attempts',ordinal:2},{name:'exams.appeal_eligibility',ordinal:2}],excluded:[]})
    assert.deepEqual(out.map(f=>f.type),['exam_attempts','appeal_eligibility'])
    assert.match(out[0].value,/الوحدة الثانية.*المتبقي 1 من 3/)
    assert.match(out[1].value,/انتهت نافذة الوحدة.*التماس إعادة فتح/)
    assert.doesNotMatch(out.map(f=>f.value).join(' '),/الوحدة الأولى/)
    assert.equal(out[0].source,'official-exam-record')
    const absent=examFactsToTypedFacts(facts,{tools:[{name:'exams.attempts',ordinal:5}],excluded:[]})
    assert.match(absent[0].value,/لا يظهر امتحان بهذا الترتيب/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('compound question and staff desks plan every requested domain; provider outage stays emergency', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let mode='compound'
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      if(mode==='down') throw Error('offline')
      if(opts.system.includes('مخطط دلالي')) return JSON.stringify(mode==='compound'
        ? {tools:[{name:'program.units'},{name:'assignments.list'},{name:'exams.list'},{name:'lectures.schedule'}],excluded:[]}
        : {tools:[{name:'supervisor.students'},{name:'admin.transactions'}],excluded:[]})
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'حسب سجلك: '+tokens.join('؛ ')
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const plans=[]
    const compound=await composeCampusReply(
      {desk:'academic-supervisor',question:'شو علي قراءة وواجبات وامتحانات ومتى محاضرتي؟'},
      {desk:'academic-supervisor',intent:'progress',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:async plan=>{plans.push(plan);return [
        {type:'program_progress',value:'القراءة التالية في الوحدة الحالية',source:'program'},
        {type:'assignment_status',value:'واجب واحد مستحق',source:'assignments'},
        {type:'exam_status',value:'امتحان واحد متاح',source:'exams'},
        {type:'lecture_schedule',value:'المحاضرة القادمة مسجلة في جدولك',source:'lectures'}]}})
    assert.equal(compound.source,'ai')
    assert.deepEqual(plans[0].tools.map(t=>t.name),
      ['program.units','assignments.list','exams.list','lectures.schedule'])
    for(const part of ['القراءة التالية','واجب واحد','امتحان واحد','المحاضرة القادمة'])
      assert.match(compound.answer,new RegExp(part))
    mode='staff'
    const staff=await composeCampusReply({desk:'administration',question:'مين محتاج متابعة اليوم وشو المعاملات المعلقة؟'},
      {desk:'administration',intent:'staff',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:async plan=>{plans.push(plan);return [
        {type:'supervisor_students',value:'طالب معين يحتاج متابعة لانقطاعه',source:'supervision'},
        {type:'admin_transactions',value:'معاملة واحدة بانتظار قرار',source:'admin'}]}})
    assert.equal(staff.source,'ai')
    assert.deepEqual(plans[1].tools.map(t=>t.name),['supervisor.students','admin.transactions'])
    mode='down'
    const down=await composeCampusReply({desk:'reception',question:'شو وضع المقر الان'},
      {desk:'reception',intent:'staff',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:async()=>[{type:'authorized_record',value:'حقيقة',source:'record'}]})
    assert.equal(down.source,'records'); assert.match(down.answer,/تعذّر/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('exam ordinal follows the displayed list per tool, disappeared target asks instead of substituting', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import assert from 'node:assert/strict'
    const {examFactsToTypedFacts}=await import('./src/lib/campus-agent')
    const {makeCampusExamListSnapshot,resolveCampusExamTargets}=await import('./src/lib/campus-exam-conversation')
    const fact=(examId,title,remaining)=>({examId,unitId:'u-'+examId,programId:'p',kind:'UNIT',semester:1,title,
      attempts:{completed:3-remaining,maximum:3,remaining},gradeReviewPending:false,status:'BLOCKED',
      blockedBy:'UNIT_WINDOW_ENDED',actionHint:'appeal'})
    const displayed=[fact('e1','امتحان أ',2),fact('e2','امتحان ب',1),fact('e3','امتحان ج',3)]
    // Official list changed after display: e1 gone, current order is e2,e3.
    const current=[displayed[1],displayed[2]]
    const scope={actorId:'a',sessionId:'s',programId:'p',conversationId:'c',desk:'exams-appeals'}
    const snapshot=makeCampusExamListSnapshot(scope,displayed)
    const plan={tools:[{name:'exams.attempts',ordinal:2},{name:'exams.appeal_eligibility',ordinal:1}],excluded:[]}
    const targets=resolveCampusExamTargets(scope,snapshot,current,plan.tools)
    const out=examFactsToTypedFacts(current,plan,targets)
    // الثاني is the displayed e2, not current-order e3; الأول disappeared -> ask, never substitute.
    assert.match(out.map(f=>f.value).join(' '),/امتحان ب.*المتبقي 1 من 3/)
    assert.doesNotMatch(out.map(f=>f.value).join(' '),/امتحان ج/)
    assert.match(out.map(f=>f.value).join(' '),/يلزم تحديد اسم الامتحان المقصود/)
    // Compound without a snapshot: each tool keeps its own ordinal.
    const legacy=examFactsToTypedFacts(displayed,{tools:[
      {name:'exams.attempts',ordinal:1},{name:'exams.appeal_eligibility',ordinal:2}],excluded:[]})
    assert.match(legacy[0].value,/امتحان أ.*المتبقي 2/)
    assert.match(legacy[1].value,/امتحان ب/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('displayed exam order follows presented token order, not retrieval order', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      if(opts.system.includes('مخطط دلالي'))
        return JSON.stringify({tools:[{name:'exams.list'},{name:'exams.attempts'}],excluded:[]})
      // Phrasing presents the compound facts reordered: ج, أ, ب.
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'حسب سجلك: '+[tokens[2],tokens[0],tokens[1],tokens[4],tokens[3],tokens[5]].join('؛ ')
    }}))
    const {composeCampusReply,examFactsToTypedFacts,orderDisplayedExamFacts}=await import('./src/lib/campus-agent')
    const {makeCampusExamListSnapshot,resolveCampusExamTargets}=await import('./src/lib/campus-exam-conversation')
    const fact=(examId,title,remaining)=>({examId,unitId:'u-'+examId,programId:'p',kind:'UNIT',semester:1,title,
      attempts:{completed:3-remaining,maximum:3,remaining},gradeReviewPending:false,status:'BLOCKED',
      blockedBy:'UNIT_WINDOW_ENDED',actionHint:'appeal'})
    const retrieved=[fact('e1','امتحان أ',2),fact('e2','امتحان ب',1),fact('e3','امتحان ج',3)]
    const plan={tools:[{name:'exams.list'},{name:'exams.attempts'}],excluded:[]}
    const reply=await composeCampusReply(
      {desk:'exams-appeals',question:'شو امتحاناتي وكم محاولة بقي لكل واحد؟'},
      {desk:'exams-appeals',intent:'attempts',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:async()=>examFactsToTypedFacts(retrieved,plan)})
    assert.equal(reply.source,'ai')
    assert.deepEqual(reply.displayedExamRefs,['e3','e1','e2'])
    const presented=orderDisplayedExamFacts(retrieved,reply.displayedExamRefs)
    assert.deepEqual(presented.map(f=>f.examId),['e3','e1','e2'])
    // «الثاني» on the same conversation is أ, the second actually shown.
    const scope={actorId:'a',sessionId:'s',programId:'p',conversationId:'c',desk:'exams-appeals'}
    const snapshot=makeCampusExamListSnapshot(scope,presented)
    const targets=resolveCampusExamTargets(scope,snapshot,retrieved,[{name:'exams.attempts',ordinal:2}])
    assert.equal(targets[0].status,'ok')
    assert.equal(targets[0].facts[0].examId,'e1')
    // Incomplete or duplicated presented order stores nothing.
    assert.equal(orderDisplayedExamFacts(retrieved,['e3','e1']),null)
    assert.equal(orderDisplayedExamFacts(retrieved,['e3','e1','e1']),null)
    assert.equal(orderDisplayedExamFacts(retrieved,undefined),null)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('exam reference absent/failure cases hold through the talk API, visitor meeting is honest', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const fact=(examId,title)=>({examId,unitId:'u-'+examId,programId:'p',kind:'UNIT',semester:1,title,
      attempts:{completed:1,maximum:3,remaining:2},gradeReviewPending:false,status:'BLOCKED',
      blockedBy:'UNIT_WINDOW_ENDED',actionHint:'appeal'})
    const facts=[fact('e1','امتحان أ'),fact('e2','امتحان ب')]
    let plan={tools:[{name:'exams.attempts',ordinal:2}],excluded:[]}
    let phrasing='tokens'; let storeFails=false
    mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({voice:false,ai:true,faq:[],instructions:''}),
      countCampus:async()=>null}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async()=>({
      context:{role:'STUDENT',name:'طالب',programs:[{id:'p',title:'برنامج'}],cards:[],staffFacts:{}},
      reply:{desk:'exams-appeals',intent:'attempts',actions:[],answer:'جاهز'}})}))
    mock.module('@/lib/campus-context',()=>({readCampusExamFacts:async()=>({status:'ok',facts})}))
    const sessionUser={id:'a',role:'STUDENT',status:'ACTIVE',email:'a@example.test',emailVerifiedAt:new Date()}
    mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>sessionUser,getCurrentUser:async()=>sessionUser,
      getVerifiedStudentCampusSession:async()=>({actorId:'a',sessionId:'s'})}))
    mock.module('@/lib/campus-access',()=>({accessUser:async()=>sessionUser,libraryAllowedForUser:async()=>true}))
    mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
      assert.equal(user.id,'a');assert.ok(services.length>0)
      return {context:{role:'STUDENT',name:'طالب',programs:[{id:'p',title:'برنامج',state:'active',study:true,supervisor:null}],cards:[],staffFacts:{},grantStatus:'verified'},
        binding:{actorId:'a',role:'STUDENT',publicProgramIds:[],enrolled:[{programId:'p',enrollmentId:'e-p'}],
          admissions:[{programId:'p',admissionId:'a-p'}],certificates:[]},minimalBinding:true}}}))
    mock.module('@/lib/db',()=>({db:{}}))
    mock.module('@/lib/campus-exam-reference-store',()=>({
      loadCampusExamReference:async()=>null,storeCampusExamReference:async()=>storeFails?null:'handle-1'}))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',
      buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      if(opts.system.includes('عقل فهم واحد')){
        const input=JSON.parse(opts.history[0].text)
        // An ordinal with no antecedent/reference in the conversation
        // is ambiguous to understanding: clarify, never read a list
        // and resolve «الثاني» from today's order.
        if(input.question.startsWith('الثاني')&&!input.previous)
          return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({role:input.askerRole,selectedProgrammePresent:input.selectedProgrammePresent,previous:input.previous,decisions:[{index:1,text:input.question,polarity:'unknown',owner:'unknown',confidence:0.95}]})
        return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({role:input.askerRole,selectedProgrammePresent:input.selectedProgrammePresent,previous:input.previous,decisions:plan.tools.map(tool=>({index:1,text:input.question,
          polarity:'positive',owner:'self',service:tool.name,confidence:0.95}))})
      }
      if(opts.system.includes('مخطط دلالي')) return JSON.stringify(plan)
      if(phrasing==='fail') throw new Error('provider down')
      const frames=[...opts.history[0].text.matchAll(/(\\[\\[C[A-Za-z0-9]+:\\d+\\]\\])([\\s\\S]*?)(\\[\\[\\/C[A-Za-z0-9]+:\\d+\\]\\])/g)]
      if(frames.length) return frames.map(f=>{
        const tokens=[...f[2].matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
        return f[1]+'\\nحسب سجلك: '+(phrasing==='partial'?tokens[0]:tokens.join('؛ '))+'\\n'+f[3]}).join('\\n')
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      if(phrasing==='partial') return 'حسب سجلك: '+tokens[0]
      return 'حسب سجلك: '+tokens.join('؛ ')
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    const ask=async body=>{
      const res=await POST(new Request('http://campus.test/api/campus/talk',{method:'POST',
        headers:{'content-type':'application/json'},body:JSON.stringify(body)}))
      return {status:res.status,json:await res.json()}
    }
    const base={desk:'exams-appeals',programId:'p',conversationId:'c1'}
    // Ordinal with no reference sent (absent/cleared): clarify, never
    // resolve «الثاني» from today's order, and keep (omit) the field.
    let out=await ask({...base,question:'الثاني كم محاولة بقي له؟'})
    assert.equal(out.status,200)
    assert.equal(out.json.outcome,'clarify')
    assert.match(out.json.answer,/حدّد الموضوع أو الخدمة/)
    assert.match(out.json.answer,/دون قراءة سجل غير مطلوب/)
    assert.doesNotMatch(out.json.answer,/امتحان أ|امتحان ب/)
    assert.ok(!('examReference' in out.json))
    // Phrasing failure after tools prepared a list: the record-only
    // fallback list is shown without a model-verified order, so the
    // previous handle is explicitly invalidated, never kept live
    // against this new display.
    plan={tools:[{name:'exams.list'}],excluded:[]}; phrasing='fail'
    out=await ask({...base,question:'شو امتحاناتي؟',examReference:'old-handle'})
    assert.equal(out.json.source,'records')
    assert.equal(out.json.examReference,null)
    assert.equal(out.json.examReferenceReset,true)
    // Partial phrasing is likewise rejected to the record fallback:
    // same explicit invalidation, no stale handle survives.
    phrasing='partial'
    out=await ask({...base,question:'شو امتحاناتي؟',examReference:'old-handle'})
    assert.equal(out.json.source,'records')
    assert.equal(out.json.examReference,null)
    assert.equal(out.json.examReferenceReset,true)
    // New list shown but storing it failed: clear with null, never
    // leave the previous list's handle live against the new display.
    phrasing='tokens'; storeFails=true
    out=await ask({...base,question:'شو امتحاناتي؟',examReference:'old-handle'})
    assert.equal(out.json.source,'ai')
    assert.equal(out.json.examReference,null)
    storeFails=false
    // Full list shown and stored: replace with the issued handle.
    phrasing='tokens'
    out=await ask({...base,question:'شو امتحاناتي؟',examReference:'old-handle'})
    assert.equal(out.json.source,'ai')
    assert.equal(out.json.examReference,'handle-1')
    // Registered visitor: personal invitation answers, unreadable is
    // stated, empty is empty — never a student-only fallthrough.
    const {answerCampusQuestion}=await import('./src/lib/campus-talk')
    const visitor={name:'زائر',role:'VISITOR',programs:[],cards:[]}
    const entry={kind:'دعوة شخصية',startsAt:'2026-12-22T10:00:00Z',detail:'لقاء الدكتور غدًا',
      href:'/campus/meeting/claimed/x',label:'دخول اللقاء'}
    let reply=answerCampusQuestion({desk:'lecturer',question:'عندي لقاء مع الدكتور؟'},
      {...visitor,personalMeetings:[entry]})
    assert.equal(reply.intent,'personal-meetings')
    assert.match(reply.answer,/لقاء الدكتور/)
    reply=answerCampusQuestion({desk:'lecturer',question:'عندي لقاء مع الدكتور؟'},
      {...visitor,personalMeetings:null})
    assert.match(reply.answer,/تعذّر تحديث دعوات/)
    assert.doesNotMatch(reply.answer,/لا تظهر دعوة/)
    reply=answerCampusQuestion({desk:'lecturer',question:'عندي لقاء مع الدكتور؟'},
      {...visitor,personalMeetings:[]})
    assert.match(reply.answer,/لا تظهر دعوة شخصية/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('official support status becomes private typed facts; unavailable is never zero', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const sent=[]; let calls=0
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++; sent.push(JSON.stringify(opts))
      if(calls===1) return JSON.stringify({tools:[{name:'support.status'}],excluded:[]})
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'حسب سجلك: '+tokens.join('؛ ')
    }}))
    const {composeCampusReply,supportFactsToTypedFacts}=await import('./src/lib/campus-agent')
    const plan={tools:[{name:'support.status'}],excluded:[]}
    const ok={status:'ok',facts:{
      requests:{new:7,inProgress:2,contacted:3,closed:4,other:1,writtenReplies:5},
      complaints:{new:0,inProgress:0,contacted:0,closed:0,other:0,writtenReplies:0}}}
    const facts=supportFactsToTypedFacts(ok,plan)
    assert.equal(facts.length,2)
    assert.match(facts[0].value,/طلبات الدعم.*المجموع 17/)
    assert.match(facts[0].value,/جديدة 7.*قيد المعالجة 2.*تم التواصل 3.*مغلقة 4.*حالات أخرى 1/)
    assert.match(facts[0].value,/ردود مكتوبة مسجلة 5/)
    assert.match(facts[1].value,/لا تظهر لك شكاوى مسجلة/)
    assert.ok(facts.every(f=>f.type==='support_status'&&f.source==='official-support-record'))
    // Negation / unselected tool: no support facts at all.
    assert.deepEqual(supportFactsToTypedFacts(ok,{tools:[],excluded:[]}),[])
    assert.deepEqual(supportFactsToTypedFacts(ok,{tools:[{name:'support.status'}],excluded:['support']}),[])
    // Not accessible is its own state, with no invented counts.
    const denied=supportFactsToTypedFacts({status:'not_accessible'},plan)
    assert.equal(denied.length,1)
    assert.match(denied[0].value,/غير متاحة.*جلستك الحالية/)
    assert.doesNotMatch(denied[0].value,/\\d/)
    // Read failure is a named unreadable part, never zero and never a
    // throw that would erase the rest of a compound answer.
    const unreadable=supportFactsToTypedFacts({status:'unavailable'},plan)
    assert.equal(unreadable.length,1)
    assert.match(unreadable[0].value,/تعذّرت قراءة.*طلبات الدعم/)
    assert.doesNotMatch(unreadable[0].value,/لا تظهر|المجموع|\\d/)
    // Counts stay behind fact tokens: the provider never sees them.
    const out=await composeCampusReply({desk:'support',question:'شو حالة طلب الدعم تبعي؟ ورديتوا علي؟'},
      {desk:'support',intent:'support',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:async p=>supportFactsToTypedFacts(ok,p)})
    assert.equal(out.source,'ai')
    assert.match(out.answer,/المجموع 17/)
    assert.doesNotMatch(sent.join('\\n'),/المجموع|ردود مكتوبة|جديدة 7/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('official finance facts wire after the plan, proof is not payment, ordinals keep every target', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const sent=[]
    let calls=0
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++; sent.push(JSON.stringify(opts))
      if(calls===1) return JSON.stringify({tools:[
        {name:'exams.attempts',ordinal:1},{name:'exams.attempts',ordinal:2},
        {name:'exams.attempts',ordinal:2},{name:'finance.invoices'}],excluded:[]})
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'حسب سجلك: '+tokens.join('؛ ')
    }}))
    const {composeCampusReply,financeFactsToTypedFacts}=await import('./src/lib/campus-agent')
    const plan={tools:[{name:'finance.invoices'}],excluded:[]}
    const ok={status:'ok',scope:'account',truncated:true,invoices:[
      {invoiceNo:'INV-SECRET-1',programId:'p',purpose:'TUITION',paymentStatus:'UNPAID',
       proofStatus:'PENDING',amountCents:8800,currency:'USD',refundStatus:null},
      {invoiceNo:'INV-SECRET-2',programId:'p',purpose:'APPLICATION_FEE',paymentStatus:'UNPAID',
       proofStatus:'ACCEPTED',amountCents:3000,currency:'USD',refundStatus:null},
      {invoiceNo:'INV-SECRET-3',programId:'p',purpose:'TUITION',paymentStatus:'PAID',
       proofStatus:null,amountCents:5000,currency:'USD',refundStatus:'REQUESTED'},
      {invoiceNo:'INV-SECRET-600',programId:'p',purpose:'TUITION',paymentStatus:'PENDING',
       proofStatus:'PENDING',amountCents:60000,currency:'USD',refundStatus:null},
    ]}
    const facts=financeFactsToTypedFacts(ok,plan)
    const joined=facts.map(f=>f.value).join('\\n')
    assert.match(joined,/INV-SECRET-1.*غير مدفوعة.*88\\.00 USD/)
    // Proof pending/accepted is not payment and never says pay again.
    assert.match(joined,/إثبات.*بانتظار مراجعة الإدارة.*ليس سداد/)
    assert.match(joined,/لا حاجة لإعادة الدفع/)
    assert.match(joined,/INV-SECRET-3.*مدفوعة.*طلب الاسترداد قيد مراجعة الإدارة/)
    assert.match(joined,/INV-SECRET-600.*قيد المراجعة ولم يُؤكد سدادها.*600\\.00 USD.*لا تُجمع كمبلغ إضافي فوق خطة الرسوم أو التقسيط المعتمد/)
    assert.doesNotMatch(joined,/لا تظهر لك فواتير/)
    // Truncated: older invoices are neither summed nor denied.
    assert.match(joined,/أقدم.*غير ظاهرة/)
    assert.ok(facts.every(f=>f.source==='official-finance-record'&&!f.ref))
    assert.deepEqual(financeFactsToTypedFacts(ok,{tools:[],excluded:[]}),[])
    assert.deepEqual(financeFactsToTypedFacts(ok,{tools:[{name:'finance.invoices'}],excluded:['finance']}),[])
    const denied=financeFactsToTypedFacts({status:'not_accessible'},plan)
    assert.equal(denied.length,1)
    assert.doesNotMatch(denied[0].value,/\\d/)
    const unreadable=financeFactsToTypedFacts({status:'unavailable'},plan)
    assert.equal(unreadable.length,1)
    assert.match(unreadable[0].value,/تعذّرت قراءة فواتيرك/)
    assert.doesNotMatch(unreadable[0].value,/لا تظهر|\\d/)
    const empty=financeFactsToTypedFacts({status:'ok',scope:'account',truncated:false,invoices:[]},plan)
    assert.match(empty[0].value,/لا تظهر لك فواتير/)
    // «للأول والثاني» keeps both targets of the same tool; the duplicate
    // ordinal collapses by tool+target, not by tool name alone.
    const executed=[]
    const out=await composeCampusReply(
      {desk:'exams-appeals',question:'كم محاولة بقيت للأول والثاني؟ وشو وضع فواتيري؟'},
      {desk:'exams-appeals',intent:'attempts',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:async p=>{executed.push(p);return financeFactsToTypedFacts(ok,p)}})
    assert.equal(out.source,'ai')
    assert.deepEqual(executed[0].tools,[
      {name:'exams.attempts',ordinal:1},{name:'exams.attempts',ordinal:2},{name:'finance.invoices'}])
    assert.match(sent[0],/ordinals[^0-9]*1,2\\]/)
    // Private invoice values stay behind tokens, never reach the provider.
    assert.doesNotMatch(sent.join('\\n'),/INV-SECRET|88\\.00|600\\.00/)
    // A date is not an ordinal; «رقم ٢» is.
    calls=0; sent.length=0
    await composeCampusReply(
      {desk:'exams-appeals',question:'امتحان ديسمبر 2026 كم محاولة بقيت له؟'},
      {desk:'exams-appeals',intent:'attempts',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:async()=>[{type:'exam_attempts',value:'المتبقي محاولة',source:'exam-record'}]})
    assert.match(sent[0],/ordinals[^0-9]*\\]/)
    calls=0; sent.length=0
    await composeCampusReply(
      {desk:'exams-appeals',question:'امتحان رقم ٢ كم محاولة بقيت له؟'},
      {desk:'exams-appeals',intent:'attempts',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:async()=>[{type:'exam_attempts',value:'المتبقي محاولة',source:'exam-record'}]})
    assert.match(sent[0],/ordinals[^0-9]*2\\]/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('waiting human finance keeps identity, tuition plan and amount follow-up', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const sent=[]; let calls=0, composeCalls=0
    mock.module('next/server',()=>({NextRequest:Request,NextResponse:Response}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:true,faq:[]}),
      countCampus:async()=>{}}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async()=>({
      context:{role:'STUDENT',name:'منتظر تجريبي',programs:[
        {id:'p-wait',title:'برنامج منتظر',state:'waiting',applicantOnly:true,
         studyMode:'HUMAN_LECTURER',supervisor:null}],cards:[]},
      reply:{desk:'finance-scholarships',intent:'payment-history',actions:[],
        answer:'لم تظهر فاتورة مسجلة لحسابك في هذا البرنامج.'}
    })}))
    mock.module('@/lib/campus-context',()=>({readCampusContext:async()=>({
      role:'STUDENT',name:'منتظر تجريبي',programs:[],cards:[
        {desk:'finance-scholarships',programId:'p-wait',title:'برنامج منتظر',
         label:'خطة الرسوم والتقسيط',href:'/dashboard?tab=payments&plan=a1',
         detail:'المسدّد أو المعفى 0 من 1200 دولار · المتبقي 1200 دولار · يمكنك تقديم التماس تقسيط. القرار للإدارة.'}]})}))
    mock.module('@/lib/campus-finance-facts',()=>({readCampusFinanceFacts:async()=>({
      status:'ok',scope:'program',truncated:false,invoices:[]})}))
    mock.module('@/lib/campus-installment-facts',()=>({readCampusInstallmentFacts:async()=>({
      status:'ok',scope:'program',truncated:false,requests:[]})}))
    mock.module('@/app/api/campus/today/route',()=>({GET:async()=>Response.json({
      accountId:'waiting-qa',checkedAt:new Date().toISOString(),tasks:[]})}))
    const sessionUser={id:'waiting-qa',role:'STUDENT',status:'ACTIVE',email:'waiting@example.test',emailVerifiedAt:new Date()}
    mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>sessionUser,getCurrentUser:async()=>sessionUser}))
    mock.module('@/lib/campus-access',()=>({accessUser:async()=>sessionUser,libraryAllowedForUser:async()=>true}))
    mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
      assert.equal(user.id,'waiting-qa');assert.ok(services.length>0)
      return {context:{role:'STUDENT',name:'منتظر تجريبي',programs:[
          {id:'p-wait',title:'برنامج منتظر',state:'waiting',applicantOnly:true,
           studyMode:'HUMAN_LECTURER',supervisor:null}],cards:[],staffFacts:{},grantStatus:'verified'},
        binding:{actorId:'waiting-qa',role:'STUDENT',publicProgramIds:[],enrolled:[],
          admissions:[{programId:'p-wait',admissionId:'a1'}],certificates:[]},minimalBinding:true}}}))
    mock.module('@/lib/tuition-installments',()=>({getAdmissionTuitionPlan:async(id,bound)=>{
      assert.equal(id,'a1');assert.equal(bound.scope.programId,'p-wait')
      return {admissionId:'a1',program:'برنامج منتظر',paidTuition:0,totalTuition:1200,remainingTuition:1200}}}))
    mock.module('@/lib/campus-today-reader',()=>({campusTodayResponse:async(_req,scope)=>{
      assert.equal(scope.actorId,'waiting-qa')
      return Response.json({accountId:'waiting-qa',checkedAt:new Date().toISOString(),tasks:[
        {kind:'assignment',programId:'p-wait',programTitle:'برنامج منتظر',resourceId:'task-wait',
         title:'متابعة طلب الالتحاق',dueAt:new Date(Date.now()+3600000).toISOString()}]})}}))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      // Prose only: deadlineMs metadata can contain «1200» by chance.
      calls++; sent.push(JSON.stringify({system:opts.system,history:opts.history}))
      if(opts.system.includes('عقل فهم واحد')){
        const input=JSON.parse(opts.history[0].text)
        if(input.question.includes('فواتيري')&&input.question.includes('خطة الرسوم'))
          return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({role:input.askerRole,selectedProgrammePresent:input.selectedProgrammePresent,previous:input.previous,decisions:[
            {index:1,text:'شو فواتيري؟',polarity:'positive',owner:'self',service:'finance.invoices',confidence:0.95},
            {index:1,text:'شو المتبقي من خطة الرسوم؟',polarity:'positive',owner:'self',service:'finance.installments',confidence:0.95}]})
        const service=input.question.includes('علي اليوم')?'today.tasks'
          :input.question.includes('قديش')?'finance.installments':'finance.invoices'
        return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({role:input.askerRole,selectedProgrammePresent:input.selectedProgrammePresent,previous:input.previous,decisions:[{index:1,text:input.question,polarity:'positive',
          owner:'self',service,...(service==='today.tasks'?{scope:'account'}:{}),confidence:0.95}]})
      }
      if(opts.system.includes('مخطط دلالي')) return JSON.stringify({tools:[
        {name:'finance.invoices'}],excluded:[]})
      composeCalls++
      const frames=[...opts.history[0].text.matchAll(/(\\[\\[C[A-Za-z0-9]+:\\d+\\]\\])([\\s\\S]*?)(\\[\\[\\/C[A-Za-z0-9]+:\\d+\\]\\])/g)]
      if(frames.length) return frames.map(f=>{
        const tokens=[...f[2].matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
        // The live defect: composition called the signed-in waiting
        // student a visitor. That phrasing must be rejected, never shown.
        const prose=composeCalls===1?'بيانات فواتيرك غير متاحة بجلسة الزائر: ':'حسب سجل حسابك: '
        return f[1]+'\\n'+prose+tokens.join('؛ ')+'\\n'+f[3]}).join('\\n')
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      if(composeCalls===1) return 'بيانات فواتيرك غير متاحة بجلسة الزائر: '+tokens.join('؛ ')
      return 'حسب سجل حسابك: '+tokens.join('؛ ')+'.'
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    const ask=async(question,previous)=>{const res=await POST(new Request(
      'https://campus.invalid/api/campus/talk',{method:'POST',
        headers:{'content-type':'application/json'},body:JSON.stringify({
          desk:'finance-scholarships',question,programId:'p-wait',previous,
          history:previous?[previous]:undefined})}));assert.equal(res.status,200);return res.json()}
    // A bound invoice read never silently acquires the tuition-plan
    // ledger: the plan is its own explicitly understood clause.
    const financeQuestion='شو فواتيري؟ وشو المتبقي من خطة الرسوم؟'
    const unsafeAttempt=await ask(financeQuestion)
    assert.equal(unsafeAttempt.source,'records')
    assert.equal(unsafeAttempt.outcome,'unavailable')
    assert.doesNotMatch(unsafeAttempt.answer,/زائر/)
    assert.match(unsafeAttempt.answer,/ليست جوابًا مصاغًا بالذكاء/)
    assert.match(unsafeAttempt.answer,/المتبقي 1200/)
    const invoices=await ask(financeQuestion) // explicit user retry, not a second automatic provider cycle
    assert.equal(invoices.source,'ai')
    assert.match(invoices.answer,/لا تظهر لك فواتير/)
    assert.match(invoices.answer,/المتبقي 1200/)
    assert.doesNotMatch(invoices.answer,/زائر/)
    const amount=await ask('طيب قديش؟','شو المتبقي من خطة الرسوم؟')
    assert.equal(amount.source,'ai')
    assert.match(amount.answer,/المتبقي 1200/)
    assert.doesNotMatch(amount.answer,/زائر|تعذّر/)
    const today=await ask('شو علي اليوم؟')
    assert.equal(today.source,'ai')
    assert.match(today.answer,/متابعة طلب الالتحاق/)
    assert.doesNotMatch(today.answer,/زائر|تعذّر/)
    assert.doesNotMatch(sent.join('\\n'),/1200|منتظر تجريبي|برنامج منتظر|متابعة طلب الالتحاق/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('compound support+invoice question keeps the available part when one reader fails', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const sent=[]; let calls=0
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++; sent.push(JSON.stringify(opts))
      if(calls%2===1) return JSON.stringify({tools:[
        {name:'support.status'},{name:'finance.invoices'}],excluded:[]})
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'حسب سجلك: '+tokens.join('؛ ')
    }}))
    const {composeCampusReply,supportFactsToTypedFacts,financeFactsToTypedFacts}=
      await import('./src/lib/campus-agent')
    const supportOk={status:'ok',facts:{
      requests:{new:1,inProgress:2,contacted:0,closed:0,other:0,writtenReplies:1},
      complaints:{new:0,inProgress:0,contacted:0,closed:0,other:0,writtenReplies:0}}}
    const financeOk={status:'ok',scope:'account',truncated:false,invoices:[
      {invoiceNo:'INV-SECRET-9',programId:'p',purpose:'TUITION',paymentStatus:'PAID',
       proofStatus:null,amountCents:4200,currency:'USD',refundStatus:null}]}
    const unavailable={status:'unavailable'}
    // Same aggregation order as the talk route: support facts, then finance.
    const ask=(supportRead,financeRead)=>composeCampusReply(
      {desk:'support',question:'شو صار بطلب الدعم تبعي؟ وشو وضع فاتورتي؟'},
      {desk:'support',intent:'support',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:async plan=>[
        ...supportFactsToTypedFacts(supportRead,plan),
        ...financeFactsToTypedFacts(financeRead,plan)]})
    // Support read fails: the invoice is still answered from the record and
    // the failed part is named, never reported as zero/empty.
    let out=await ask(unavailable,financeOk)
    assert.equal(out.source,'ai')
    assert.match(out.answer,/INV-SECRET-9.*مدفوعة/)
    assert.match(out.answer,/تعذّرت قراءة.*طلبات الدعم/)
    assert.doesNotMatch(out.answer,/لا تظهر لك طلبات دعم|المجموع 0/)
    // Finance read fails: support counts survive, invoices are not denied.
    out=await ask(supportOk,unavailable)
    assert.equal(out.source,'ai')
    assert.match(out.answer,/طلبات الدعم.*المجموع 3/)
    assert.match(out.answer,/تعذّرت قراءة فواتيرك/)
    assert.doesNotMatch(out.answer,/لا تظهر لك فواتير/)
    // Both fail: both parts are named as unreadable, neither is empty.
    out=await ask(unavailable,unavailable)
    assert.equal(out.source,'ai')
    assert.match(out.answer,/تعذّرت قراءة.*طلبات الدعم/)
    assert.match(out.answer,/تعذّرت قراءة فواتيرك/)
    assert.doesNotMatch(out.answer,/لا تظهر لك طلبات دعم|لا تظهر لك فواتير|المجموع 0/)
    // Private values stay behind tokens in every case.
    assert.doesNotMatch(sent.join('\\n'),/INV-SECRET-9|المجموع 3/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('unsupported planner ordinal never reaches the executor, admission facts wire after the plan', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const sent=[]
    let calls=0
    let plannerTools=[]
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++; sent.push(JSON.stringify(opts))
      if(calls===1) return JSON.stringify({tools:plannerTools,excluded:[]})
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'حسب سجلك: '+tokens.join('؛ ')
    }}))
    const {composeCampusReply,admissionFactsToTypedFacts}=await import('./src/lib/campus-agent')
    // A date is not an ordinal: a planner inventing ordinal 2 must not
    // send the second exam to the executor; the reply asks instead.
    plannerTools=[{name:'exams.attempts',ordinal:2}]
    const executed=[]
    const dateOut=await composeCampusReply(
      {desk:'exams-appeals',question:'امتحان ديسمبر 2026 كم محاولة بقيت له؟'},
      {desk:'exams-appeals',intent:'attempts',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:async p=>{executed.push(p);return [{type:'exam_attempts',value:'المتبقي محاولة',source:'exam-record'}]}})
    assert.equal(executed.length,0)
    assert.notEqual(dateOut.source,'ai')
    assert.match(dateOut.answer,/أي امتحان تقصد/)
    // Compound: the unsupported ordinal part is dropped and clarified,
    // the supported part still executes with no invented target.
    calls=0; sent.length=0; executed.length=0
    plannerTools=[{name:'exams.attempts',ordinal:2},{name:'finance.invoices'}]
    const compound=await composeCampusReply(
      {desk:'exams-appeals',question:'امتحان ديسمبر 2026 كم محاولة بقيت له؟ وشو وضع فواتيري؟'},
      {desk:'exams-appeals',intent:'attempts',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:async p=>{executed.push(p);return [{type:'invoice_status',value:'فاتورة غير مدفوعة',source:'official-finance-record'}]}})
    assert.deepEqual(executed[0].tools,[{name:'finance.invoices'}])
    assert.match(compound.answer,/فاتورة غير مدفوعة/)
    assert.match(compound.answer,/أي امتحان تقصد/)
    // A supported ordinal still executes exactly as mentioned.
    calls=0; sent.length=0; executed.length=0
    plannerTools=[{name:'exams.attempts',ordinal:2}]
    await composeCampusReply(
      {desk:'exams-appeals',question:'امتحان رقم ٢ كم محاولة بقيت له؟'},
      {desk:'exams-appeals',intent:'attempts',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:async p=>{executed.push(p);return [{type:'exam_attempts',value:'المتبقي محاولة',source:'exam-record'}]}})
    assert.deepEqual(executed[0].tools,[{name:'exams.attempts',ordinal:2}])
    // Admission facts: missing and replacement stay separate, an
    // unavailable checklist is never «complete», truncation denies nothing.
    const plan={tools:[{name:'admissions.status'}],excluded:[]}
    const ok={status:'ok',scope:'account',truncated:true,applications:[
      {programId:'p1',programTitle:'دبلوم SECRET-PROG',status:'DOCUMENTS_NEED_REPLACEMENT',
       studyMode:'AI_SELF_STUDY',documents:{state:'VERIFIED',
         missing:[{type:'ID',label:'صورة الهوية'}],
         replacements:[{type:'CERT',label:'الشهادة الجامعية'}]}},
      {programId:'p2',programTitle:'ماجستير',status:'UNDER_REVIEW',studyMode:null,
       documents:{state:'UNAVAILABLE'}},
      {programId:'p3',programTitle:'دكتوراه',status:'AWAITING_FEE',studyMode:'HUMAN_LECTURER',
       documents:{state:'NOT_APPLICABLE'}},
    ]}
    const facts=admissionFactsToTypedFacts(ok,plan)
    const joined=facts.map(f=>f.value).join('\\n')
    assert.match(joined,/مطلوب استبدال مستندات/)
    assert.match(joined,/الناقصة: صورة الهوية/)
    assert.match(joined,/المطلوب استبدالها: الشهادة الجامعية/)
    assert.match(joined,/الدراسة بالذكاء الاصطناعي/)
    assert.match(joined,/تفاصيل المستندات غير متاحة/)
    assert.doesNotMatch(joined,/المستندات مكتملة/)
    assert.match(joined,/بانتظار رسوم التقديم/)
    assert.match(joined,/محاضر بشري/)
    assert.match(joined,/أقدم.*غير ظاهرة/)
    assert.ok(facts.every(f=>f.type==='admission_status'&&f.source==='official-admission-record'&&!f.ref))
    assert.deepEqual(admissionFactsToTypedFacts(ok,{tools:[],excluded:[]}),[])
    assert.deepEqual(admissionFactsToTypedFacts(ok,{tools:[{name:'admissions.status'}],excluded:['admissions']}),[])
    const denied=admissionFactsToTypedFacts({status:'not_accessible'},plan)
    assert.equal(denied.length,1)
    assert.doesNotMatch(denied[0].value,/\\d/)
    assert.throws(()=>admissionFactsToTypedFacts({status:'unavailable'},plan),/CAMPUS_ADMISSION_FACTS_UNAVAILABLE/)
    const empty=admissionFactsToTypedFacts({status:'ok',scope:'program',truncated:false,applications:[]},plan)
    assert.match(empty[0].value,/لا يظهر لك طلب التحاق/)
    // Admission values stay behind fact tokens, never reach the provider.
    calls=0; sent.length=0; executed.length=0
    plannerTools=[{name:'admissions.status'}]
    const admOut=await composeCampusReply(
      {desk:'admissions-officer',question:'شو وضع طلب الالتحاق تبعي وشو ناقصني مستندات؟'},
      {desk:'admissions-officer',intent:'status',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:async p=>{executed.push(p);return admissionFactsToTypedFacts(ok,p)}})
    assert.deepEqual(executed[0].tools,[{name:'admissions.status'}])
    assert.match(admOut.answer,/SECRET-PROG/)
    assert.doesNotMatch(sent.join('\\n'),/SECRET-PROG|صورة الهوية/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('assignment facts wire after the plan without promising submission', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const sent=[]
    let calls=0
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++; sent.push(JSON.stringify(opts))
      if(calls===1) return JSON.stringify({tools:[{name:'assignments.list'}],excluded:[]})
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'حسب سجلك: '+tokens.join('؛ ')
    }}))
    const {composeCampusReply,assignmentFactsToTypedFacts}=await import('./src/lib/campus-agent')
    const plan={tools:[{name:'assignments.list'}],excluded:[]}
    const ok={status:'ok',scope:'program',truncated:true,assignments:[
      {programTitle:'دبلوم SECRET-PROG',title:'واجب SECRET-TITLE',semester:1,
       opensAt:'2027-01-01T08:00:00.000Z',dueAt:'2027-01-15T10:00:00.000Z',submissionStatus:'NO_SUBMISSION'},
      {programTitle:'دبلوم',title:'واجب ثانٍ',semester:1,opensAt:null,dueAt:null,submissionStatus:'SUBMITTED'},
      {programTitle:'دبلوم',title:'واجب ثالث',semester:2,opensAt:null,dueAt:null,submissionStatus:'GRADED'},
      {programTitle:'دبلوم',title:'واجب رابع',semester:2,opensAt:null,dueAt:null,submissionStatus:'NEEDS_REVISION'},
      {programTitle:'دبلوم',title:null,semester:2,opensAt:null,dueAt:null,submissionStatus:'UNKNOWN'},
    ]}
    const facts=assignmentFactsToTypedFacts(ok,plan)
    const joined=facts.map(f=>f.value).join('\\n')
    assert.match(joined,/لا يظهر تسليم مسجل/)
    assert.match(joined,/موعد التسليم المسجل/)
    assert.match(joined,/تسليمك مسجل وبانتظار التصحيح/)
    assert.match(joined,/تم تصحيح تسليمك/)
    assert.match(joined,/طلب تعديل مسجل على تسليمك/)
    assert.match(joined,/طلب التعديل وحده ليس إذنًا/)
    assert.match(joined,/حالة التسليم مسجلة بصورة غير معروفة/)
    assert.match(joined,/عنوانه ومواعيده غير ظاهرة/)
    assert.doesNotMatch(joined,/يمكنك التسليم|يمكنك إعادة التسليم|درجتك/)
    assert.match(joined,/قد توجد واجبات أخرى غير ظاهرة/)
    assert.ok(facts.every(f=>f.type==='assignment_status'&&f.source==='official-assignment-record'&&!f.ref))
    assert.deepEqual(assignmentFactsToTypedFacts(ok,{tools:[],excluded:[]}),[])
    assert.deepEqual(assignmentFactsToTypedFacts(ok,{tools:[{name:'assignments.list'}],excluded:['assignments']}),[])
    const denied=assignmentFactsToTypedFacts({status:'not_accessible'},plan)
    assert.equal(denied.length,1)
    assert.doesNotMatch(denied[0].value,/\\d|SECRET/)
    assert.throws(()=>assignmentFactsToTypedFacts({status:'unavailable'},plan),/CAMPUS_ASSIGNMENT_FACTS_UNAVAILABLE/)
    const empty=assignmentFactsToTypedFacts({status:'ok',scope:'account',truncated:false,assignments:[]},plan)
    assert.match(empty[0].value,/لا تظهر لك واجبات/)
    // Assignment names and dates stay behind fact tokens, never reach the provider.
    const executed=[]
    const out=await composeCampusReply(
      {desk:'academic-supervisor',question:'شو وضع واجباتي ومتى مواعيدها؟'},
      {desk:'academic-supervisor',intent:'progress',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:async p=>{executed.push(p);return assignmentFactsToTypedFacts(ok,p)}})
    assert.deepEqual(executed[0].tools,[{name:'assignments.list'}])
    assert.match(out.answer,/SECRET-TITLE/)
    assert.doesNotMatch(sent.join('\\n'),/SECRET-PROG|SECRET-TITLE/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('certificate facts wire after the plan without download or ceremony claims', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const sent=[]
    let calls=0
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++; sent.push(JSON.stringify(opts))
      if(calls===1) return JSON.stringify({tools:[{name:'certificates.status'}],excluded:[]})
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'حسب سجلك: '+tokens.join('؛ ')
    }}))
    const {composeCampusReply,certificateFactsToTypedFacts}=await import('./src/lib/campus-agent')
    const plan={tools:[{name:'certificates.status'}],excluded:[]}
    const ok={status:'ok',scope:'account',truncated:true,certificates:[
      {programTitle:'دبلوم SECRET-PROG',type:'PROGRAM_COMPLETION',status:'AVAILABLE',issuedAt:'2026-11-29T10:00:00.000Z',serial:'AACT-C-2026-00001'},
      {programTitle:'ماجستير',type:'COMPREHENSIVE_EXAM',status:'NEEDS_REVIEW',issuedAt:null},
      {programTitle:'اعتماد باحث',type:'ACADEMIC_RESEARCHER',status:'AVAILABLE',issuedAt:'2026-12-01T10:00:00.000Z'},
      {programTitle:'اعتماد آخر',type:'ACADEMIC_RESEARCHER',status:'NEEDS_REVIEW',issuedAt:null},
      {programTitle:'برنامج',type:'SOMETHING_ELSE',status:'AVAILABLE',issuedAt:null,serial:null},
    ],pending:[{programTitle:'برنامج الانتظار',status:'APPROVED_PENDING_ISSUANCE'}]}
    const facts=certificateFactsToTypedFacts(ok,plan)
    const joined=facts.map(f=>f.value).join('\\n')
    assert.match(joined,/متاحة في سجلك/)
    assert.match(joined,/تاريخ الإصدار المسجل/)
    assert.match(joined,/لا تعني تنزيلًا أو حفلًا أو تأكيد استلام/)
    assert.match(joined,/بحاجة إلى مراجعة رسمية/)
    assert.match(joined,/اعتماد الباحث الأكاديمي.*سارٍ/)
    assert.doesNotMatch(joined,/SOMETHING_ELSE|QR/)
    assert.match(joined,/رقمها الرسمي AACT-C-2026-00001/)
    assert.match(joined,/طلب تخرجك في «برنامج الانتظار»: الاعتماد مسجل، ولا إصدار مسجل في هذا الطلب، والإصدار مشروط بإعادة الفحص/)
    assert.match(joined,/قد توجد شهادات أخرى غير ظاهرة/)
    assert.ok(facts.every(f=>f.type==='certificate_status'&&f.source==='official-certificate-record'&&!f.ref))
    assert.deepEqual(certificateFactsToTypedFacts(ok,{tools:[],excluded:[]}),[])
    assert.deepEqual(certificateFactsToTypedFacts(ok,{tools:[{name:'certificates.status'}],excluded:['certificates']}),[])
    const denied=certificateFactsToTypedFacts({status:'not_accessible'},plan)
    assert.equal(denied.length,1)
    assert.doesNotMatch(denied[0].value,/\\d|SECRET/)
    assert.throws(()=>certificateFactsToTypedFacts({status:'unavailable'},plan),/CAMPUS_CERTIFICATE_FACTS_UNAVAILABLE/)
    const empty=certificateFactsToTypedFacts({status:'ok',scope:'program',truncated:false,certificates:[],pending:[]},plan)
    assert.match(empty[0].value,/لا تظهر لك شهادات/)
    // Certificate program names and dates stay behind fact tokens.
    const executed=[]
    const out=await composeCampusReply(
      {desk:'administration',question:'شو وضع شهاداتي؟'},
      {desk:'administration',intent:'certificates',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:async p=>{executed.push(p);return certificateFactsToTypedFacts(ok,p)}})
    assert.deepEqual(executed[0].tools,[{name:'certificates.status'}])
    assert.match(out.answer,/SECRET-PROG/)
    assert.doesNotMatch(sent.join('\\n'),/SECRET-PROG|AACT-C-2026-00001|برنامج الانتظار/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('study and installment facts wire after the plan without opening or payment claims', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const sent=[]
    let calls=0
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++; sent.push(JSON.stringify(opts))
      if(calls===1) return JSON.stringify({tools:[{name:'program.progress'},{name:'program.units'},{name:'finance.installments'}],excluded:[]})
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'حسب سجلك: '+tokens.join('؛ ')
    }}))
    const {composeCampusReply,studyFactsToTypedFacts,installmentFactsToTypedFacts}=await import('./src/lib/campus-agent')
    const studyPlan={tools:[{name:'program.progress'},{name:'program.units'}],excluded:[]}
    const study={status:'ok',scope:'account',truncated:true,programs:[
      {programTitle:'دبلوم SECRET-PROG',studyState:'CURRENT',progress:{completed:3,total:10,percent:30},
        visibleUnits:{rows:[{title:'وحدة SECRET-UNIT',semester:1,complete:true},{title:'وحدة ثانية',semester:1,complete:false}],truncated:true}},
      {programTitle:'ماجستير',studyState:'GRADUATED',progress:{completed:8,total:8,percent:100},
        visibleUnits:{rows:[],truncated:false}},
      {programTitle:'برنامج منتهٍ',studyState:'EXPIRED',progress:{completed:1,total:4,percent:25}},
    ]}
    const studyFacts=studyFactsToTypedFacts(study,studyPlan)
    const studyJoined=studyFacts.map(f=>f.value).join('\\n')
    assert.match(studyJoined,/أكملت 3 من 10/)
    assert.match(studyJoined,/30/)
    assert.match(studyJoined,/تسجيل حالي/)
    assert.match(studyJoined,/خريج/)
    assert.match(studyJoined,/منتهٍ/)
    assert.match(studyJoined,/وحدة SECRET-UNIT.*مكتملة/)
    assert.match(studyJoined,/وحدة ثانية.*غير مكتملة/)
    assert.match(studyJoined,/عدم ظهور وحدة لا يعني عدم وجود منهج/)
    assert.match(studyJoined,/قد توجد وحدات أخرى غير ظاهرة/)
    assert.match(studyJoined,/قد توجد برامج أخرى غير ظاهرة/)
    assert.doesNotMatch(studyJoined,/تم فتح|تم تعليم/)
    assert.ok(studyFacts.every(f=>['program_progress','program_units'].includes(f.type)&&f.source==='official-study-record'&&!f.ref))
    const progressOnly=studyFactsToTypedFacts(study,{tools:[{name:'program.progress'}],excluded:[]})
    assert.doesNotMatch(progressOnly.map(f=>f.value).join('\\n'),/SECRET-UNIT/)
    const unitsOnly=studyFactsToTypedFacts(study,{tools:[{name:'program.units'}],excluded:[]})
    assert.doesNotMatch(unitsOnly.map(f=>f.value).join('\\n'),/أكملت/)
    assert.deepEqual(studyFactsToTypedFacts(study,{tools:[],excluded:[]}),[])
    assert.deepEqual(studyFactsToTypedFacts(study,{tools:[{name:'program.progress'}],excluded:['program']}),[])
    const studyDenied=studyFactsToTypedFacts({status:'not_accessible'},studyPlan)
    assert.equal(studyDenied.length,1)
    assert.doesNotMatch(studyDenied[0].value,/\\d|SECRET/)
    assert.throws(()=>studyFactsToTypedFacts({status:'unavailable'},studyPlan),/CAMPUS_STUDY_FACTS_UNAVAILABLE/)
    const studyEmpty=studyFactsToTypedFacts({status:'ok',scope:'program',truncated:false,programs:[]},studyPlan)
    assert.match(studyEmpty[0].value,/لا يظهر لك تسجيل دراسة/)
    const installmentPlan={tools:[{name:'finance.installments'}],excluded:[]}
    const installments={status:'ok',scope:'account',truncated:true,requests:[
      {programTitle:'دبلوم SECRET-PROG',status:'PENDING',requestedFirstCents:5000,approvedFirstCents:null,currency:'USD'},
      {programTitle:'ماجستير',status:'APPROVED',requestedFirstCents:8000,approvedFirstCents:6000,currency:'USD'},
      {programTitle:'برنامج',status:'REJECTED',requestedFirstCents:7000,approvedFirstCents:null,currency:'USD'},
      {programTitle:'برنامج آخر',status:'CANCELLED',requestedFirstCents:null,approvedFirstCents:null,currency:'USD'},
      {programTitle:'برنامج ثالث',status:'UNKNOWN',requestedFirstCents:null,approvedFirstCents:null,currency:'USD'},
    ]}
    const installmentFacts=installmentFactsToTypedFacts(installments,installmentPlan)
    const installmentJoined=installmentFacts.map(f=>f.value).join('\\n')
    assert.match(installmentJoined,/قيد المراجعة/)
    assert.match(installmentJoined,/المقترحة.*50\\.00 USD/)
    assert.match(installmentJoined,/لا مبلغ معتمد رسميًا/)
    assert.match(installmentJoined,/المعتمدة رسميًا 60\\.00 USD/)
    assert.match(installmentJoined,/الموافقة وحدها ليست تفعيلًا ولا دفعًا ولا إنشاء فاتورة/)
    assert.match(installmentJoined,/مرفوض/)
    assert.match(installmentJoined,/ملغى/)
    assert.match(installmentJoined,/غير معروفة/)
    assert.match(installmentJoined,/قد توجد طلبات تقسيط أخرى غير ظاهرة/)
    assert.doesNotMatch(installmentJoined,/تم تفعيل|تم الدفع|أُنشئت فاتورة/)
    assert.ok(installmentFacts.every(f=>f.type==='installment_status'&&f.source==='official-installment-record'&&!f.ref))
    assert.deepEqual(installmentFactsToTypedFacts(installments,{tools:[],excluded:[]}),[])
    assert.deepEqual(installmentFactsToTypedFacts(installments,{tools:[{name:'finance.installments'}],excluded:['finance']}),[])
    const installmentDenied=installmentFactsToTypedFacts({status:'not_accessible'},installmentPlan)
    assert.equal(installmentDenied.length,1)
    assert.doesNotMatch(installmentDenied[0].value,/\\d|SECRET/)
    assert.throws(()=>installmentFactsToTypedFacts({status:'unavailable'},installmentPlan),/CAMPUS_INSTALLMENT_FACTS_UNAVAILABLE/)
    const installmentEmpty=installmentFactsToTypedFacts({status:'ok',scope:'program',truncated:false,requests:[]},installmentPlan)
    assert.match(installmentEmpty[0].value,/لا يظهر لك طلب تقسيط/)
    // Program/unit names and amounts stay behind fact tokens.
    const executed=[]
    const out=await composeCampusReply(
      {desk:'academic-supervisor',question:'شو تقدمي ووحداتي ووضع طلب التقسيط؟'},
      {desk:'academic-supervisor',intent:'progress',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:async p=>{executed.push(p);return [...studyFactsToTypedFacts(study,p),...installmentFactsToTypedFacts(installments,p)]}})
    assert.deepEqual(executed[0].tools,[{name:'program.progress'},{name:'program.units'},{name:'finance.installments'}])
    assert.match(out.answer,/SECRET-PROG/)
    assert.doesNotMatch(sent.join('\\n'),/SECRET-PROG|SECRET-UNIT/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('scholarship facts wire after the plan keeping waiver and waitlist separate', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const sent=[]
    let calls=0
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++; sent.push(JSON.stringify(opts))
      if(calls===1) return JSON.stringify({tools:[{name:'scholarships.status'}],excluded:[]})
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'حسب سجلك: '+tokens.join('؛ ')
    }}))
    const {composeCampusReply,scholarshipFactsToTypedFacts}=await import('./src/lib/campus-agent')
    const plan={tools:[{name:'scholarships.status'}],excluded:[]}
    const ok={status:'ok',scope:'account',truncated:true,
      waivers:[
        {programTitle:'دبلوم SECRET-PROG',purpose:'TUITION',status:'REQUESTED'},
        {programTitle:'ماجستير',purpose:'APPLICATION_FEE',status:'VERIFIED'},
        {programTitle:'برنامج',purpose:'TUITION',status:'APPROVED'},
        {programTitle:'برنامج آخر',purpose:'TUITION_INSTALLMENT',status:'PROGRAM_APPLIED'},
        {programTitle:'برنامج ثالث',purpose:'TUITION',status:'REJECTED'},
        {programTitle:'برنامج رابع',purpose:'TUITION',status:'CANCELLED'},
      ],
      waitlist:{state:'verified',entries:[
        {programTitle:'دبلوم SECRET-PROG',title:'منحة SECRET-GRANT',status:'WAITING'},
        {programTitle:'ماجستير',title:'منحة ثانية',status:'NOTIFIED'},
        {programTitle:'برنامج',title:'منحة ثالثة',status:'FULFILLED'},
        {programTitle:'برنامج آخر',title:'منحة رابعة',status:'LEFT'},
      ]}}
    const facts=scholarshipFactsToTypedFacts(ok,plan)
    const joined=facts.map(f=>f.value).join('\\n')
    assert.match(joined,/طلب الإعفاء مسجل.*بانتظار التحقق/)
    assert.match(joined,/تم التحقق من طلب الإعفاء.*بانتظار اعتماد الإدارة النهائي/)
    assert.match(joined,/إعفاء معتمد على فاتورة/)
    assert.match(joined,/اعتماد الإعفاء حالة فاتورة، لا يعني بدء الدراسة/)
    assert.match(joined,/مطبّق/)
    assert.match(joined,/طلب الإعفاء.*مرفوض/)
    assert.match(joined,/طلب الإعفاء.*ملغى/)
    assert.match(joined,/قائمة انتظار منحة «منحة SECRET-GRANT»/)
    assert.match(joined,/الانتظار ليس حجزًا ولا اعتمادًا/)
    assert.match(joined,/تم إشعارك/)
    assert.match(joined,/الإشعار وحده ليس حجزًا ولا اعتمادًا/)
    assert.match(joined,/منفصلة عن حالة الإعفاء/)
    assert.match(joined,/غادرت قائمة انتظار/)
    assert.match(joined,/قد توجد سجلات منحة أو إعفاء أخرى غير ظاهرة/)
    assert.doesNotMatch(joined,/كود الإعفاء|تم حجز|بدأت الدراسة/)
    assert.ok(facts.every(f=>f.type==='scholarship_status'&&f.source==='official-scholarship-record'&&!f.ref))
    const disabled=scholarshipFactsToTypedFacts({status:'ok',scope:'account',truncated:false,waivers:[],waitlist:{state:'disabled'}},plan)
    assert.match(disabled.map(f=>f.value).join('\\n'),/غير مفعّل/)
    assert.match(disabled.map(f=>f.value).join('\\n'),/لا يعني عدم وجود/)
    assert.deepEqual(scholarshipFactsToTypedFacts(ok,{tools:[],excluded:[]}),[])
    assert.deepEqual(scholarshipFactsToTypedFacts(ok,{tools:[{name:'scholarships.status'}],excluded:['scholarships']}),[])
    const denied=scholarshipFactsToTypedFacts({status:'not_accessible'},plan)
    assert.equal(denied.length,1)
    assert.doesNotMatch(denied[0].value,/\\d|SECRET/)
    assert.throws(()=>scholarshipFactsToTypedFacts({status:'unavailable'},plan),/CAMPUS_SCHOLARSHIP_FACTS_UNAVAILABLE/)
    const empty=scholarshipFactsToTypedFacts({status:'ok',scope:'program',truncated:false,waivers:[],waitlist:{state:'verified',entries:[]}},plan)
    assert.match(empty[0].value,/لا يظهر لك طلب إعفاء أو انتظار منحة/)
    // Program/grant names stay behind fact tokens.
    const executed=[]
    const out=await composeCampusReply(
      {desk:'finance-scholarships',question:'منحتي وين وصلت؟'},
      {desk:'finance-scholarships',intent:'scholarship',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:async p=>{executed.push(p);return scholarshipFactsToTypedFacts(ok,p)}})
    assert.deepEqual(executed[0].tools,[{name:'scholarships.status'}])
    assert.match(out.answer,/SECRET-PROG/)
    assert.doesNotMatch(sent.join('\\n'),/SECRET-PROG|SECRET-GRANT/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('descriptive negation never blocks study tools; refusing units keeps requested progress', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let plan=''; let calls=0
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      if(opts.history?.[0]?.text?.includes('{{F')) {
        const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
        return tokens.join(' ')
      }
      return plan
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const ask=async(question,tools)=>{
      plan=JSON.stringify({tools:tools.map(name=>({name})),excluded:[]})
      const executed=[]
      await composeCampusReply({desk:'exams-appeals',question},
        {desk:'exams-appeals',intent:'general',actions:[],answer:'جاهز'},undefined,
        {toolExecutor:async p=>{executed.push(p);return p.tools.map(t=>({type:t.name,value:'حقيقة '+t.name,source:'official'}))}})
      return executed[0]?.tools.map(t=>t.name) ?? []
    }
    // «مش عارف» is not knowing, «غير مكتمل» describes the units: neither
    // refuses the topic, so the planner's study tool must survive.
    assert.deepEqual(await ask('مش عارف شو الوحدات المتاحة إلي',['program.units']),['program.units'])
    assert.deepEqual(await ask('شو عندي غير مكتمل من الوحدات؟',['program.units']),['program.units'])
    // Refusing units must not delete the explicitly requested progress.
    assert.deepEqual(await ask('ما بدي الوحدات، بس بدي التقدم',['program.units','program.progress']),['program.progress'])
    // True refusal still excludes the refused topic only.
    assert.deepEqual(await ask('ما بدي أعرف الوحدات، بدي الفاتورة',['program.units','finance.invoices']),['finance.invoices'])
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('study denial boundaries, scholarship offer separation, supervision and lecture wiring hold at the talk API', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let plan={tools:[],excluded:[]}
    let replyAnswer='جاهز'; let replyDesk='finance-scholarships'; let replyIntent='scholarship'
    let scholarshipReads=0; let supervisionReads=0; let lectureReads=0
    const sent=[]
    mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({voice:false,ai:true,faq:[],instructions:''}),
      countCampus:async()=>null}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async()=>({
      context:{role:'STUDENT',name:'طالب',programs:[{id:'p',title:'برنامج'}],grantStatus:'verified',cards:[{desk:'finance-scholarships',title:'منحة دراسة تجريبية',label:'مراجعة المنحة',programId:'p',href:'/apply?program=p',detail:'تغطي الرسوم الدراسية'}],staffFacts:{}},
      reply:{desk:replyDesk,intent:replyIntent,actions:[],answer:replyAnswer}})}))
    const sessionUser={id:'student-qa',role:'STUDENT',status:'ACTIVE',email:'student@example.test',emailVerifiedAt:new Date()}
    mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>sessionUser,getCurrentUser:async()=>sessionUser}))
    mock.module('@/lib/campus-access',()=>({accessUser:async()=>sessionUser,libraryAllowedForUser:async()=>true}))
    mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
      assert.equal(user.id,'student-qa');assert.ok(services.length>0)
      return {context:{role:'STUDENT',name:'طالب',programs:[{id:'p',title:'برنامج',state:'active',study:true,supervisor:null}],
          grantStatus:'verified',cards:[{desk:'finance-scholarships',title:'منحة دراسة تجريبية',label:'مراجعة المنحة',programId:'p',href:'/apply?program=p',detail:'تغطي الرسوم الدراسية'}],staffFacts:{}},
        binding:{actorId:'student-qa',role:'STUDENT',publicProgramIds:['p'],
          enrolled:[{programId:'p',enrollmentId:'e-p'}],admissions:[{programId:'p',admissionId:'a-p'}],certificates:[]},
        minimalBinding:true}}}))
    mock.module('@/lib/campus-scholarship-facts',()=>{const readCampusScholarshipFacts=async()=>{
      scholarshipReads++
      return {status:'ok',scope:'account',truncated:false,waivers:[],
        waitlist:{state:'verified',entries:[]}}}
      return {readCampusScholarshipFacts,verifyCampusScholarshipFacts:async snapshot=>
        (async()=>{const r=await readCampusScholarshipFacts();return JSON.stringify({waivers:r.waivers,coverage:r.coverage??null,waitlist:r.waitlist})===snapshot?'ok':'unavailable'})()?'ok':'unavailable'}})
    mock.module('@/lib/campus-supervision-facts',()=>{const readCampusSupervisionFacts=async()=>{
      supervisionReads++
      return {status:'ok',scope:'program',truncated:false,supervision:[{
        programTitle:'برنامج SECRET-PROG',scopeState:'verified',mode:'HUMAN',
        supervisor:{state:'verified',name:'مشرف SECRET-NAME',messages:3},
        visibleResearchMessages:2}]}}
      return {readCampusSupervisionFacts,verifyCampusSupervisionFacts:async snapshot=>
        JSON.stringify((await readCampusSupervisionFacts()).supervision)===snapshot?'ok':'unavailable'}})
    mock.module('@/lib/campus-lecture-facts',()=>{const readCampusLectureFacts=async()=>{
      lectureReads++
      return {status:'ok',scope:'program',truncated:false,sessions:[{
        programTitle:'برنامج SECRET-PROG',title:'محاضرة SECRET-TITLE',
        lecturerName:'محاضر SECRET-LEC',startsAt:'2026-12-22T10:00:00.000Z',
        endsAt:'2026-12-22T11:00:00.000Z',status:'LIVE'}]}}
      return {readCampusLectureFacts,verifyCampusLectureFacts:async snapshot=>
        JSON.stringify((await readCampusLectureFacts()).sessions)===snapshot?'ok':'unavailable'}})
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',
      buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      sent.push(JSON.stringify(opts))
      if(opts.system.includes('عقل فهم واحد')){
        const input=JSON.parse(opts.history[0].text),q=input.question
        const d=(text,service,owner='self')=>({index:1,text,polarity:'positive',owner,service,confidence:0.95})
        const decisions=q.includes('المنح المفتوحة')&&q.includes('إعفائي')
          ?[d('شو المنح المفتوحة','scholarships.offers','public'),d('شو صار بإعفائي؟','scholarships.status')]
          :q.includes('المنح المفتوحة')?[d(q,'scholarships.offers','public')]
          :q.includes('إعفائي')?[d(q,'scholarships.status')]
          :q.includes('مشرفي')?[d(q,'supervisor.notes')]
          :q.includes('محاضرتي')?[d(q,'lectures.schedule')]
          :[d(q,'account.context')]
        return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({role:input.askerRole,selectedProgrammePresent:input.selectedProgrammePresent,previous:input.previous,decisions})
      }
      if(opts.system.includes('مخطط دلالي')) return JSON.stringify(plan)
      const frames=[...opts.history[0].text.matchAll(/(\\[\\[C[A-Za-z0-9]+:\\d+\\]\\])([\\s\\S]*?)(\\[\\[\\/C[A-Za-z0-9]+:\\d+\\]\\])/g)]
      if(frames.length) return frames.map(f=>f[1]+'\\nحسب السجل: '+
        [...f[2].matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0]).join('؛ ')+'\\n'+f[3]).join('\\n')
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'حسب السجل: '+tokens.join('؛ ')
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    const {composeCampusReply,supervisionFactsToTypedFacts,lectureFactsToTypedFacts}=
      await import('./src/lib/campus-agent')
    const ask=async body=>{
      const res=await POST(new Request('http://campus.test/api/campus/talk',{method:'POST',
        headers:{'content-type':'application/json'},body:JSON.stringify(body)}))
      return {status:res.status,json:await res.json()}
    }
    // Public offers and the personal waiver record are separate parts:
    // a public question never reads the personal record, a personal
    // question never shows the public offer, a compound keeps both.
    replyAnswer='منحة دراسة تجريبية — تغطي الرسوم الدراسية\\nإعفاء فاتورتك: برنامج خاص · قيد المراجعة'
    plan={tools:[{name:'scholarships.offers'},{name:'scholarships.status'}],excluded:[]}
    let out=await ask({desk:'finance-scholarships',programId:'p',question:'شو المنح المفتوحة؟'})
    assert.equal(out.status,200)
    assert.match(out.json.answer,/منحة دراسة تجريبية/)
    assert.doesNotMatch(out.json.answer,/إعفاء فاتورتك|لا يظهر لك طلب إعفاء/)
    assert.equal(scholarshipReads,0)
    out=await ask({desk:'finance-scholarships',programId:'p',question:'شو صار بإعفائي؟'})
    assert.match(out.json.answer,/لا يظهر لك طلب إعفاء/)
    assert.doesNotMatch(out.json.answer,/منحة دراسة تجريبية/)
    assert.equal(scholarshipReads,3)
    out=await ask({desk:'finance-scholarships',programId:'p',
      question:'شو المنح المفتوحة وشو صار بإعفائي؟'})
    assert.match(out.json.answer,/منحة دراسة تجريبية/)
    assert.match(out.json.answer,/لا يظهر لك طلب إعفاء/)
    assert.equal(scholarshipReads,6)
    // Supervisor notes read after the plan from the session source; the
    // old adapter line is replaced and names/counts stay behind tokens.
    replyDesk='advisor'; replyIntent='contact'
    replyAnswer='مشرفك في «برنامج قديم» هو اسم قديم'
    plan={tools:[{name:'supervisor.notes'}],excluded:[]}
    out=await ask({desk:'advisor',programId:'p',question:'مين مشرفي وكم رسالة وصلتني منه؟'})
    assert.match(out.json.answer,/SECRET-NAME/)
    assert.match(out.json.answer,/3/)
    assert.doesNotMatch(out.json.answer,/اسم قديم/)
    assert.equal(supervisionReads,3)
    assert.doesNotMatch(sent.join('\\n'),/SECRET-NAME|SECRET-PROG/)
    // Lecture schedule likewise; LIVE is a record state only.
    replyDesk='lecturer'; replyIntent='lecture'
    replyAnswer='محاضرة قديمة في جدولك'
    plan={tools:[{name:'lectures.schedule'}],excluded:[]}
    out=await ask({desk:'lecturer',programId:'p',question:'متى محاضرتي الجاية؟'})
    assert.match(out.json.answer,/SECRET-TITLE/)
    assert.match(out.json.answer,/جارية/)
    assert.match(out.json.answer,/ليس إذن دخول/)
    assert.doesNotMatch(out.json.answer,/محاضرة قديمة/)
    assert.equal(lectureReads,3)
    assert.doesNotMatch(sent.join('\\n'),/SECRET-TITLE|SECRET-LEC/)
    // Converter states stay separate; unavailable is never empty/zero.
    const supPlan={tools:[{name:'supervisor.notes'}],excluded:[]}
    const denied=supervisionFactsToTypedFacts({status:'not_accessible'},supPlan)
    assert.equal(denied.length,1)
    assert.doesNotMatch(denied[0].value,/\\d|SECRET/)
    assert.throws(()=>supervisionFactsToTypedFacts({status:'unavailable'},supPlan),
      /CAMPUS_SUPERVISION_FACTS_UNAVAILABLE/)
    const aiMode=supervisionFactsToTypedFacts({status:'ok',scope:'account',truncated:false,
      supervision:[{programTitle:'برنامج',scopeState:'verified',mode:'AI',
        supervisor:{state:'unverified'},visibleResearchMessages:null}]},supPlan)
    assert.match(aiMode[0].value,/الذكاء الاصطناعي/)
    assert.doesNotMatch(aiMode[0].value,/مشرفك البشري المعيّن/)
    const ambiguous=supervisionFactsToTypedFacts({status:'ok',scope:'account',truncated:true,
      supervision:[{programTitle:'برنامج',scopeState:'ambiguous',mode:'UNVERIFIED',
        supervisor:{state:'unverified'},visibleResearchMessages:null}]},supPlan)
    assert.match(ambiguous.map(f=>f.value).join('\\n'),/متعارض/)
    assert.match(ambiguous.map(f=>f.value).join('\\n'),/قد توجد سجلات إشراف أخرى/)
    const lecPlan={tools:[{name:'lectures.schedule'}],excluded:[]}
    const disabled=lectureFactsToTypedFacts({status:'disabled'},lecPlan)
    assert.match(disabled[0].value,/غير مفعّلة/)
    assert.doesNotMatch(disabled[0].value,/لا تظهر محاضرة/)
    assert.throws(()=>lectureFactsToTypedFacts({status:'unavailable'},lecPlan),
      /CAMPUS_LECTURE_FACTS_UNAVAILABLE/)
    const empty=lectureFactsToTypedFacts(
      {status:'ok',scope:'program',sessions:[],truncated:false},lecPlan)
    assert.match(empty[0].value,/لا تظهر محاضرة/)
    // Denial boundaries: final «بس/فقط» keeps the refusal, and a full
    // stop ends the refusal scope before a positive request.
    const askPlan=async(question,tools)=>{
      plan={tools:tools.map(name=>({name})),excluded:[]}
      const executed=[]
      await composeCampusReply({desk:'exams-appeals',question},
        {desk:'exams-appeals',intent:'general',actions:[],answer:'جاهز'},undefined,
        {toolExecutor:async p=>{executed.push(p)
          return p.tools.map(t=>({type:t.name,value:'حقيقة '+t.name,source:'official'}))}})
      return executed[0]?.tools.map(t=>t.name) ?? []
    }
    assert.deepEqual(await askPlan('ما بدي الوحدات بس',['program.units']),[])
    assert.deepEqual(await askPlan('لا أريد الوحدات فقط',['program.units']),[])
    assert.deepEqual(await askPlan('ما بدي الوحدات. بدي التقدم',
      ['program.units','program.progress']),['program.progress'])
    assert.deepEqual(await askPlan('مش عارف شو الوحدات المتاحة إلي',
      ['program.units']),['program.units'])
    assert.deepEqual(await askPlan('ما بدي الوحدات، بس بدي التقدم',
      ['program.units','program.progress']),['program.progress'])
    assert.deepEqual(await askPlan('بعرف شو علي امتحانات، بدي الواجبات بس',
      ['exams.list','assignments.list']),['assignments.list'])
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('meeting schedule keeps personal invites and advisor appointments separate at the talk API', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let plan={tools:[{name:'meetings.schedule'}],excluded:[]}
    const kinds=[]; const sent=[]
    mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({voice:false,ai:true,faq:[],instructions:''}),
      countCampus:async()=>null}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async()=>({
      context:{role:'STUDENT',name:'طالب',programs:[{id:'p',title:'برنامج'}],cards:[],staffFacts:{}},
      reply:{desk:'advisor',intent:'meetings',actions:[],answer:'لقاء قديم في جدولك'}})}))
    const sessionUser={id:'student-qa',role:'STUDENT',status:'ACTIVE',email:'student@example.test',emailVerifiedAt:new Date()}
    mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>sessionUser,getCurrentUser:async()=>sessionUser}))
    mock.module('@/lib/campus-access',()=>({accessUser:async()=>sessionUser,libraryAllowedForUser:async()=>true}))
    mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
      assert.equal(user.id,'student-qa');assert.ok(services.length>0&&services.every(service=>service==='meetings.schedule'))
      return {context:{role:'STUDENT',name:'طالب',programs:[
          {id:'p',title:'برنامج',state:'active',study:true,supervisor:null},
          {id:'other-program',title:'برنامج آخر',state:'active',study:true,supervisor:null}],
          cards:[],staffFacts:{},grantStatus:'verified'},
        binding:{actorId:'student-qa',role:'STUDENT',publicProgramIds:[],
          enrolled:[{programId:'p',enrollmentId:'e-p'},{programId:'other-program',enrollmentId:'e-other'}],
          admissions:[{programId:'p',admissionId:'a-p'}],certificates:[]},minimalBinding:true}}}))
    mock.module('@/lib/campus-meeting-facts',()=>{const readCampusMeetingFacts=async(programId,kind)=>{
      kinds.push(kind)
      const personal={meetings:[{title:'لقاء SECRET-INVITE',startsAt:'2026-12-22T10:00:00.000Z',
        endsAt:'2026-12-22T11:00:00.000Z',state:'SCHEDULED'}],truncated:false}
      const advisor={appointments:[{programTitle:'برنامج SECRET-PROG',
        startsAt:'2026-12-23T10:00:00.000Z',state:'requested'}],truncated:false}
      return {status:'ok',
        ...(kind!=='advisor'?{personal}:{}),...(kind!=='personal'?{advisor}:{})}}
      return {readCampusMeetingFacts,verifyCampusMeetingFacts:async(snapshot,programId,kind)=>
        (async()=>{const r=await readCampusMeetingFacts(programId,kind);return JSON.stringify({personal:r.personal?.meetings??null,advisor:r.advisor?.appointments??null})===snapshot?'ok':'unavailable'})()?'ok':'unavailable'}})
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',
      buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      sent.push(JSON.stringify(opts))
      if(opts.system.includes('عقل فهم واحد')){
        const input=JSON.parse(opts.history[0].text),q=input.question
        const d=text=>({index:1,text,polarity:'positive',owner:'self',service:'meetings.schedule',qualifier:{kind:/دعواتي الشخصية/.test(text)?'personal':/موعدي مع المشرف/.test(text)?'advisor':'all'},confidence:0.95})
        return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({role:input.askerRole,selectedProgrammePresent:input.selectedProgrammePresent,previous:input.previous,decisions:q.includes('دعواتي الشخصية')&&q.includes('موعدي مع المشرف')
          ?[d('شو دعواتي الشخصية'),d('متى موعدي مع المشرف؟')]:[d(q)]})
      }
      if(opts.system.includes('مخطط دلالي')) return JSON.stringify(plan)
      const frames=[...opts.history[0].text.matchAll(/(\\[\\[C[A-Za-z0-9]+:\\d+\\]\\])([\\s\\S]*?)(\\[\\[\\/C[A-Za-z0-9]+:\\d+\\]\\])/g)]
      if(frames.length) return frames.map(f=>f[1]+'\\nحسب السجل: '+
        [...f[2].matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0]).join('؛ ')+'\\n'+f[3]).join('\\n')
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'حسب السجل: '+tokens.join('؛ ')
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    const {meetingFactsToTypedFacts}=await import('./src/lib/campus-agent')
    const ask=async question=>{
      const res=await POST(new Request('http://campus.test/api/campus/talk',{method:'POST',
        headers:{'content-type':'application/json'},
        body:JSON.stringify({desk:'advisor',programId:'other-program',question})}))
      return {status:res.status,json:await res.json()}
    }
    // Explicit personal invite: kind=personal even with another program
    // selected, and no advisor section is read or shown.
    let out=await ask('شو دعواتي الشخصية؟')
    assert.match(out.json.answer,/SECRET-INVITE/)
    assert.doesNotMatch(out.json.answer,/SECRET-PROG|لقاء قديم/)
    assert.deepEqual(kinds,['personal','personal','personal'])
    // Explicit advisor appointment: kind=advisor only; a requested slot
    // is never presented as approved.
    out=await ask('متى موعدي مع المشرف؟')
    assert.match(out.json.answer,/SECRET-PROG/)
    assert.match(out.json.answer,/ليس موعدًا معتمدًا/)
    assert.doesNotMatch(out.json.answer,/SECRET-INVITE/)
    assert.deepEqual(kinds,['personal','personal','personal','advisor','advisor','advisor'])
    // Compound: each clause reads only its own section, kept separate
    // (no single 'all' read mixing personal invites and advisor slots).
    out=await ask('شو دعواتي الشخصية ومتى موعدي مع المشرف؟')
    assert.match(out.json.answer,/SECRET-INVITE/)
    assert.match(out.json.answer,/SECRET-PROG/)
    assert.deepEqual(kinds,['personal','personal','personal','advisor','advisor','advisor','personal','advisor','personal','advisor','personal','advisor'])
    assert.doesNotMatch(sent.join('\\n'),/SECRET-INVITE|SECRET-PROG/)
    // Converter states: unavailable is never empty, empty sections are
    // explicit, truncation never denies what is not shown.
    const denied=meetingFactsToTypedFacts({status:'not_accessible'},plan)
    assert.equal(denied.length,1)
    assert.doesNotMatch(denied[0].value,/\\d|SECRET/)
    assert.throws(()=>meetingFactsToTypedFacts({status:'unavailable'},plan),
      /CAMPUS_MEETING_FACTS_UNAVAILABLE/)
    const empty=meetingFactsToTypedFacts({status:'ok',
      personal:{meetings:[],truncated:true},
      advisor:{appointments:[],truncated:false}},plan)
    assert.doesNotMatch(empty.map(f=>f.value).join('\\n'),/لا تظهر دعوة شخصية/)
    assert.match(empty.map(f=>f.value).join('\\n'),/قد توجد دعوات أخرى/)
    assert.match(empty.map(f=>f.value).join('\\n'),/لا يظهر موعد مع المشرف/)
    const guest=meetingFactsToTypedFacts({status:'ok',
      personal:{meetings:[],truncated:false}},plan)
    assert.doesNotMatch(guest.map(f=>f.value).join('\\n'),/موعد مع المشرف/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('thesis status wires the official stage after the plan and account context keeps the supervisor line', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let plan={tools:[{name:'thesis.status'}],excluded:[]}
    let read={status:'ok',scope:'program',truncated:false,research:[
      {programTitle:'برنامج SECRET-PROG',state:'RECORDED',stage:'SCHEDULED'}]}
    const sent=[]
    mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({voice:false,ai:true,faq:[],instructions:''}),
      countCampus:async()=>null}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async()=>({
      context:{role:'STUDENT',name:'طالب',programs:[{id:'p',title:'برنامج'}],cards:[],staffFacts:{}},
      reply:{desk:'research',intent:'research',actions:[],answer:
        'بحث التخرج في برنامج قديم · لم يظهر تسليم مرتبط بهذا التسجيل.\\n'+
        'دليل خدمة البحث العام: راجع شروط التسليم في مكتب البحث.'}})}))
    mock.module('@/lib/campus-thesis-facts',()=>{const readCampusThesisFacts=async()=>read
      return {readCampusThesisFacts,verifyCampusThesisFacts:async snapshot=>
        JSON.stringify((await readCampusThesisFacts()).research)===snapshot?'ok':'unavailable'}})
    const sessionUser={id:'student-qa',role:'STUDENT',status:'ACTIVE',email:'student@example.test',emailVerifiedAt:new Date()}
    mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>sessionUser,getCurrentUser:async()=>sessionUser}))
    mock.module('@/lib/campus-access',()=>({accessUser:async()=>sessionUser,libraryAllowedForUser:async()=>true}))
    mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
      assert.equal(user.id,'student-qa');assert.deepEqual(services,['thesis.status'])
      return {context:{role:'STUDENT',name:'طالب',programs:[{id:'p',title:'برنامج',state:'active',study:true,supervisor:null}],
          cards:[],staffFacts:{},grantStatus:'verified'},
        binding:{actorId:'student-qa',role:'STUDENT',publicProgramIds:[],
          enrolled:[{programId:'p',enrollmentId:'e-p'}],admissions:[{programId:'p',admissionId:'a-p'}],certificates:[]},
        minimalBinding:true}}}))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',
      buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      sent.push(JSON.stringify(opts))
      if(opts.system.includes('عقل فهم واحد')){
        const input=JSON.parse(opts.history[0].text)
        return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({role:input.askerRole,selectedProgrammePresent:input.selectedProgrammePresent,previous:input.previous,decisions:[{index:1,text:input.question,polarity:'positive',
          owner:'self',service:'thesis.status',confidence:0.95}]})
      }
      if(opts.system.includes('مخطط دلالي')) return JSON.stringify(plan)
      const frames=[...opts.history[0].text.matchAll(/(\\[\\[C[A-Za-z0-9]+:\\d+\\]\\])([\\s\\S]*?)(\\[\\[\\/C[A-Za-z0-9]+:\\d+\\]\\])/g)]
      if(frames.length) return frames.map(f=>f[1]+'\\nحسب السجل: '+
        [...f[2].matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0]).join('؛ ')+'\\n'+f[3]).join('\\n')
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'حسب السجل: '+tokens.join('؛ ')
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    const {thesisFactsToTypedFacts,typedFactsFromAuthorizedReply}=await import('./src/lib/campus-agent')
    const ask=async question=>{
      const res=await POST(new Request('http://campus.test/api/campus/talk',{method:'POST',
        headers:{'content-type':'application/json'},
        body:JSON.stringify({desk:'research',programId:'p',question})}))
      return {status:res.status,json:await res.json()}
    }
    // Official stage replaces the old adapter line; a saved scheduling
    // stage is never a current appointment or entry permission.
    let out=await ask('شو مرحلة بحث التخرج عندي؟')
    assert.match(out.json.answer,/SECRET-PROG/)
    assert.match(out.json.answer,/جدولة مسجلة/)
    assert.match(out.json.answer,/لا يعني/)
    assert.doesNotMatch(out.json.answer,/برنامج قديم/)
    assert.doesNotMatch(sent.join('\\n'),/SECRET-PROG|AACT-C-2026-00001|برنامج الانتظار/)
    // The decision is an official local fact, not a model inference or a
    // raw personal record passed to the provider. Exercise the actual
    // talk route and its bound-token rendering with synthetic input.
    read={status:'ok',scope:'program',truncated:false,research:[
      {programTitle:'برنامج SECRET-PROG',state:'RECORDED',stage:'SUBMITTED',decision:{state:'CONDITIONAL_PASS'}}]}
    out=await ask('شو كان قرار المناقشة عندي؟')
    assert.equal(out.status,200)
    assert.match(out.json.answer,/اجتياز مشروط بإقرار التعديلات/)
    assert.match(out.json.answer,/لم تُعتمد نتيجة نهائية/)
    read={status:'ok',scope:'program',truncated:false,research:[
      {programTitle:'برنامج SECRET-PROG',state:'RECORDED',stage:'RESULT_APPROVED',decision:{state:'PASSED'}}]}
    out=await ask('شو كان قرار المناقشة عندي؟')
    assert.match(out.json.answer,/اجتاز الطالب المناقشة/)
    assert.match(out.json.answer,/لا يعني إصدار الشهادة/)
    read={status:'ok',scope:'program',truncated:false,research:[
      {programTitle:'برنامج SECRET-PROG',state:'RECORDED',stage:'RESULT_APPROVED',decision:{state:'UNKNOWN'}}]}
    out=await ask('شو كان قرار المناقشة عندي؟')
    assert.match(out.json.answer,/القرار النهائي غير متحقق/)
    assert.doesNotMatch(out.json.answer,/اجتاز الطالب|نتيجة بحث التخرج معتمدة/)
    assert.doesNotMatch(sent.join('\\n'),/SECRET-PROG|اجتياز مشروط بإقرار التعديلات|اجتاز الطالب المناقشة بحسب النتيجة/)
    // Non-student: personal stage denied; no general guide or old
    // adapter line rides along with the denied personal read.
    read={status:'not_accessible'}
    out=await ask('شو مرحلة بحث التخرج عندي؟')
    assert.equal(out.json.outcome,'denied')
    assert.match(out.json.answer,/غير متاحة/)
    assert.doesNotMatch(out.json.answer,/دليل خدمة البحث العام|برنامج قديم|SECRET-PROG/)
    // Converter states stay distinct; unverified rules are never an
    // exemption, ambiguity chooses nothing, unavailable is never empty.
    const conv=state=>thesisFactsToTypedFacts({status:'ok',scope:'program',
      truncated:false,research:[{programTitle:'برنامج',state}]},plan)[0].value
    assert.match(conv('NOT_REQUIRED'),/غير مطلوب/)
    assert.match(conv('UNVERIFIED_RULES'),/لا يعني أنه غير مطلوب/)
    assert.match(conv('AMBIGUOUS_REGISTRATION'),/لا أختار/)
    assert.match(conv('AMBIGUOUS_SUBMISSION'),/لا أختار/)
    assert.match(conv('NO_BOUND_SUBMISSION'),/لا ينفي بحثًا تاريخيًا/)
    assert.match(conv('UNKNOWN_STAGE'),/غير متحقق/)
    assert.throws(()=>thesisFactsToTypedFacts({status:'unavailable'},plan),
      /CAMPUS_THESIS_FACTS_UNAVAILABLE/)
    const empty=thesisFactsToTypedFacts({status:'ok',scope:'account',
      research:[],truncated:true},plan)
    assert.doesNotMatch(empty.map(f=>f.value).join('\\n'),/لا يظهر سجل بحث/)
    assert.match(empty.map(f=>f.value).join('\\n'),/قد توجد سجلات بحث أخرى/)
    // Regression on b1bdb4e: an account.context plan must not empty the
    // authorized reply by dropping the supervisor line, while an
    // explicitly excluded tool still blocks its line.
    const reply={desk:'admissions-officer',intent:'unknown',actions:[],answer:
      'مشرفك في «Course» هو PRIVATE_SUPERVISOR'}
    const kept=typedFactsFromAuthorizedReply(reply,
      {tools:[{name:'account.context'}],excluded:[]})
    assert.equal(kept.length,1)
    const blocked=typedFactsFromAuthorizedReply(reply,
      {tools:[{name:'account.context'}],excluded:['supervisor.notes']})
    assert.equal(blocked.length,0)
    const offer={desk:'finance-scholarships',intent:'general',actions:[],answer:
      'منحة دراسة تجريبية — تغطي الرسوم\\nفي سجلك إعفاء فاتورتك قيد المراجعة'}
    const publicOnly=typedFactsFromAuthorizedReply(offer,
      {tools:[{name:'account.context'}],excluded:['scholarships.status']})
    assert.deepEqual(publicOnly.map(f=>f.type),['scholarship_offer'])
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('supervisor/admin/review/library readers convert to typed facts with honest states', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import assert from 'node:assert/strict'
    const {supervisorStudentsToTypedFacts,adminTransactionsToTypedFacts,reviewsToTypedFacts,libraryToTypedFacts}
      =await import('./src/lib/campus-agent')
    const plan=name=>({tools:[{name}],excluded:[]})
    const sup=supervisorStudentsToTypedFacts({status:'ok',scope:'account',
      summary:{currentStudents:2,currentEnrollments:2,graduatedEnrollments:1,expiredEnrollments:0,
        pendingAssignments:3,pendingUnitGradeReviews:1,pendingFinalGradeReviews:0,pendingReopenAppeals:1,
        pendingOfficeRequests:0,assignedTheses:1,upcomingLectures:1},
      students:[{studentName:'طالب معيّن',programTitle:'برنامج',studyState:'CURRENT',completedUnitsCount:4}],
      theses:[],lectures:[],truncated:{students:false,theses:false,lectures:false}},plan('supervisor.students'))
    assert.match(sup.map(f=>f.value).join(' '),/طالب معيّن/)
    assert.match(sup[0].value,/3 واجب/)
    const adm=adminTransactionsToTypedFacts({status:'ok',counts:{activeCampusVisitors:5,activeStudents:9,
      activeSupervisors:2,openPrograms:3,graduatedEnrollments:4,pendingAdmissions:6,documentsNeedReplacement:1,
      unassignedHumanAdmissions:2,collectingCohorts:1,submittedLearningPlans:1,unpaidInvoices:7,
      pendingPaymentProofs:2,verifiedWaiversPendingApproval:1,pendingRefundRequests:0,pendingInstallmentAppeals:1,
      pendingExtensionRequests:0,pendingReopenAppeals:1,pendingUnitGradeReviews:2,pendingFinalGradeReviews:1,
      activeThesisSubmissions:3,pendingResearchSubmissions:1,openCampusTickets:2,activeDirectorBookings:1,
      pendingDirectorRecommendations:1}},plan('admin.transactions'))
    assert.match(adm.map(f=>f.value).join(' '),/5 حاضر/)
    const rev=reviewsToTypedFacts({status:'ok',role:'STUDENT',scope:'account',
      reviews:{reopenAppeals:[{semester:1,status:'PENDING',decisionDeadline:'2026-12-30'}],
        unitGradeReviewsPending:1,unitGradeReviewsReviewed:2,finalGradeReviewsPending:0,
        finalGradeReviewsReviewed:1,extensionRequests:[],paymentProofsPending:1,paymentProofsRejected:0,
        directorBookingsActive:0,directorRecommendationsPending:1,directorRecommendationsDecided:0},
      truncated:{reopenAppeals:false,extensionRequests:false}},plan('reviews.status'))
    assert.match(rev.map(f=>f.value).join(' '),/التماس إعادة فتح للفصل 1/)
    const locked=libraryToTypedFacts({status:'exam_locked'},plan('library.explain'))
    assert.match(locked[0].value,/مقفلة أثناء امتحانك/)
    const lib=libraryToTypedFacts({status:'ok',mode:'search',libraryEntitled:false,truncated:false,
      items:[{kind:'book',title:'عنوان محمي',programTitle:'برنامج',semester:1,readable:false,
        downloadable:false,excerpts:['مقتطف لا يجب أن يظهر']}]},plan('library.search'))
    assert.match(lib[0].value,/غير متاح لحسابك/)
    assert.doesNotMatch(lib[0].value,/مقتطف لا يجب/)
    assert.throws(()=>adminTransactionsToTypedFacts({status:'unavailable'},plan('admin.transactions')))
    assert.deepEqual(libraryToTypedFacts({status:'exam_locked'},{tools:[{name:'library.search'}],excluded:['library']}),[])
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('lecture question never plans meeting invites and vice versa; compound keeps both', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      if(opts.system.includes('مخطط دلالي'))
        return JSON.stringify({tools:[{name:'lectures.schedule'},{name:'meetings.schedule'}],excluded:[]})
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'حسب سجلك: '+tokens.join(' ')
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const seen=[]
    const ask=async question=>composeCampusReply({desk:'lecturer',question},
      {desk:'lecturer',intent:'lecture',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:async plan=>{seen.push(plan.tools.map(t=>t.name))
        return plan.tools.map(t=>({type:t.name,value:'حقيقة '+t.name,source:'official'}))}})
    await ask('شو عندي محاضرات؟')
    await ask('شو عندي دعوات اجتماعات؟')
    await ask('شو عندي محاضرات ودعوات اجتماعات؟')
    assert.deepEqual(seen[0],['lectures.schedule'])
    assert.deepEqual(seen[1],['meetings.schedule'])
    assert.deepEqual(seen[2],['lectures.schedule','meetings.schedule'])
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('library dialogue path: exam lock is final and explanation uses structured facts only', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const sent=[]; let lessonCalls=0, losePlanner=false
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/campus-lesson',()=>({findCampusLesson:async()=>{lessonCalls++;return {
      title:'عنوان وحدة محمية مميز جدا',
      answer:'الوحدة المطابقة في المكتبة\\nعنوان وحدة محمية مميز جدا · برنامج · الفصل 1\\nمقتطف مصرح مميز'}}}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      sent.push(JSON.stringify(opts))
      if(opts.system.includes('مخطط دلالي'))
        return losePlanner ? 'planner not available' : JSON.stringify({tools:[{name:'account.context'}],excluded:[]})
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'حسب حقائق المكتبة الرسمية: '+tokens.join(' ')
    }}))
    const {composeCampusReply,libraryToTypedFacts}=await import('./src/lib/campus-agent')
    const query={desk:'research',question:'اشرحلي الوحدة'}
    const reply={desk:'research',intent:'lesson',actions:[],answer:'اكتب عنوان الوحدة'}
    const executor=read=>async plan=>{
      assert.ok(plan.tools.some(tool=>tool.name==='library.explain'),
        'lesson intent must consult the structured library source')
      return libraryToTypedFacts(read,plan)
    }
    const locked=await composeCampusReply(query,reply,undefined,
      {toolExecutor:executor({status:'exam_locked'})})
    assert.match(locked.answer,/مقفلة أثناء امتحانك/)
    assert.doesNotMatch(locked.answer,/عنوان وحدة محمية|مقتطف مصرح/)
    assert.doesNotMatch(sent.join('\\n'),/عنوان وحدة محمية|مقتطف مصرح|اشرح مفهوم الوحدة/)
    const allowed=await composeCampusReply(query,reply,undefined,
      {toolExecutor:executor({status:'ok',mode:'explain',libraryEntitled:true,truncated:false,
        items:[{kind:'unit',title:'عنوان وحدة محمية مميز جدا',programTitle:'برنامج',semester:1,
          readable:true,downloadable:false,excerpts:['مقتطف مصرح مميز']}]})})
    assert.equal(allowed.source,'ai')
    assert.match(allowed.answer,/عنوان وحدة محمية مميز جدا/)
    assert.match(allowed.answer,/مقتطف مصرح مميز/)
    assert.doesNotMatch(sent.join('\\n'),/عنوان وحدة محمية|مقتطف مصرح/)
    losePlanner=true
    const libraryReply={...reply,intent:'library'}
    const inspect=async (question, expected, read)=>{
      const observed=[]
      const out=await composeCampusReply({desk:'research',question},libraryReply,undefined,{
        toolExecutor:async plan=>{
          observed.push(...plan.tools.map(tool=>tool.name))
          return libraryToTypedFacts(read,plan)
        }})
      assert.deepEqual(observed.filter(name=>name.startsWith('library.')),expected)
      return out
    }
    const lockedExplicit=await inspect('اشرح دليل الوحدة من المكتبة',['library.explain'],{status:'exam_locked'})
    assert.match(lockedExplicit.answer,/مقفلة أثناء امتحانك/)
    assert.doesNotMatch(lockedExplicit.answer,/مقتطف مصرح|عنوان وحدة محمية/)
    const search=await inspect('ابحث في المكتبة عن كتاب المحاسبة',['library.search'],{
      status:'ok',mode:'search',libraryEntitled:true,truncated:false,
      items:[{kind:'book',title:'QA_AUTHORIZED_BOOK',readable:true,downloadable:false,excerpts:[]}]})
    assert.match(search.answer,/QA_AUTHORIZED_BOOK/)
    await inspect('وين المكتبة؟',[],{status:'exam_locked'})
    const noExecutor=await composeCampusReply(query,reply)
    assert.doesNotMatch(noExecutor.answer,/عنوان وحدة محمية|مقتطف مصرح/)
    assert.equal(lessonCalls,0,'legacy lesson branch must never read a lesson')
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('semantic planner survives think blocks and loose tool shapes, retries once, stays allowlisted', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let plannerReplies=[]; const plannerOpts=[]; const executed=[]
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      if(opts.system.includes('مخطط دلالي')){
        plannerOpts.push(opts)
        const reply=plannerReplies.shift()
        if(reply instanceof Error) throw reply
        return reply
      }
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'حسب سجلك: '+tokens.join(' ')
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const executor=async plan=>{executed.push(plan)
      return plan.tools.map(t=>({type:t.name,value:'حقيقة '+t.name,source:'official'}))}
    // A reasoning block plus string/{tool} shapes must not lose the plan,
    // and an unlisted tool in the same reply must still never execute.
    plannerReplies=['<think>أفكر {"tools":[{"name":"admin.delete_everything"}]}</think>\\n'+
      JSON.stringify({tools:['finance.invoices',{tool:'exams.attempts',ordinal:2},
        {tool:'admin.delete_everything'}],excluded:[]})]
    const loose=await composeCampusReply(
      {desk:'exams-appeals',question:'الثاني كم محاولة بقيت؟ وشو فواتيري؟'},
      {desk:'exams-appeals',intent:'attempts',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:executor})
    assert.equal(loose.source,'ai')
    assert.deepEqual(executed.at(-1).tools,
      [{name:'finance.invoices'},{name:'exams.attempts',ordinal:2}])
    assert.equal(plannerOpts.at(-1).json,true)
    assert.equal(plannerOpts.at(-1).maxOutputTokens,400)
    // A bare array of tool names is a plan, not a provider failure.
    plannerReplies=[JSON.stringify(['admin.transactions'])]
    const bare=await composeCampusReply(
      {desk:'administration',question:'شو المعاملات المعلقة؟'},
      {desk:'administration',intent:'staff',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:executor})
    assert.equal(bare.source,'ai')
    assert.deepEqual(executed.at(-1).tools,[{name:'admin.transactions'}])
    // One retry after a planner error/garbage, then the real plan runs.
    plannerReplies=[new Error('provider down'),
      JSON.stringify({tools:[{name:'exams.attempts'}],excluded:[]})]
    const before=plannerOpts.length
    const retried=await composeCampusReply(
      {desk:'exams-appeals',question:'كم محاولة بقيت؟'},
      {desk:'exams-appeals',intent:'attempts',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:executor})
    assert.equal(retried.source,'ai')
    assert.equal(plannerOpts.length-before,2)
    assert.deepEqual(executed.at(-1).tools,[{name:'exams.attempts'}])
    // Repeated planner garbage must not kill the whole reply (live
    // 2026-12-22: every account got a fast «تعذّر»): after one retry a
    // local plan from the question intent runs the allowlisted tool and
    // the AI still composes from official facts under panel settings.
    plannerReplies=['ليس JSON','ما زال ليس JSON']
    const failedBefore=plannerOpts.length
    const recovered=await composeCampusReply(
      {desk:'exams-appeals',question:'كم محاولة بقيت؟'},
      {desk:'exams-appeals',intent:'attempts',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:executor})
    assert.equal(recovered.source,'ai')
    assert.equal(plannerOpts.length-failedBefore,2)
    assert.deepEqual(executed.at(-1).tools,[{name:'exams.attempts'}])
    // Emergency text never promises service buttons that do not exist.
    plannerReplies=[JSON.stringify({tools:[{name:'exams.attempts'}],excluded:[]})]
    const noButtons=await composeCampusReply(
      {desk:'exams-appeals',question:'كم محاولة بقيت؟'},
      {desk:'exams-appeals',intent:'attempts',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:async()=>{throw new Error('db down')}})
    assert.equal(noButtons.source,'records')
    assert.doesNotMatch(noButtons.answer,/الأزرار أسفل/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

for (const plannerDown of [true, false]) test('exam ordinals stay scoped when the planner '+(plannerDown ? 'fails' : 'omits ranks'), () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let plannerReplies=[]; const executed=[]
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      if(opts.system.includes('مخطط دلالي')) return plannerReplies.shift()
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'حسب سجلك: '+tokens.join('؛ ')
    }}))
    const {composeCampusReply,examFactsToTypedFacts,directorCaseToTypedFacts}=await import('./src/lib/campus-agent')
    const {makeCampusExamListSnapshot,resolveCampusExamTargets}=await import('./src/lib/campus-exam-conversation')
    const fact=(examId,title,remaining)=>({examId,unitId:'u-'+examId,programId:'p',kind:'UNIT',semester:1,title,
      attempts:{completed:3-remaining,maximum:3,remaining},gradeReviewPending:false,status:'BLOCKED',
      blockedBy:'UNIT_WINDOW_ENDED',actionHint:'appeal'})
    // Displayed أ/ب/ج; the current official record reordered to ج/أ/ب/د.
    const displayed=[fact('e1','امتحان أ',2),fact('e2','امتحان ب',1),fact('e3','امتحان ج',3)]
    const current=[displayed[2],displayed[0],displayed[1],fact('e4','امتحان د',0)]
    const scope={actorId:'a',sessionId:'s',programId:'p',conversationId:'c',desk:'exams-appeals'}
    let snapshot=makeCampusExamListSnapshot(scope,displayed)
    const executor=async plan=>{
      executed.push(plan)
      const examTools=plan.tools.filter(t=>t.name.startsWith('exams.'))
      const targets=resolveCampusExamTargets(scope,snapshot,current,examTools)
      const facts=examFactsToTypedFacts(current,plan,targets)
      if(plan.tools.some(t=>t.name==='finance.invoices'))
        facts.push({type:'invoice',value:'فاتورتك بانتظار الدفع',source:'official-finance-record'})
      return facts
    }
    const ask=async question=>{
      plannerReplies=${plannerDown}
        ? ['ليس JSON','ما زال ليس JSON']
        : [JSON.stringify({tools:[{name:'exams.attempts'}],excluded:[]})]
      return composeCampusReply({desk:'exams-appeals',question},
        {desk:'exams-appeals',intent:'attempts',actions:[],answer:'جاهز'},undefined,
        {toolExecutor:executor,askerRole:'STUDENT'})
    }
    // Planner down, single ordinal: attempts belong to displayed ب only,
    // never to the whole reordered current list.
    const single=await ask('كم محاولة بقيت للامتحان الثاني؟')
    assert.equal(single.source,'ai')
    assert.deepEqual(executed.at(-1).tools.filter(t=>t.name.startsWith('exams.')),
      [{name:'exams.attempts',ordinal:2}])
    assert.match(single.answer,/امتحان ب.*المتبقي 1 من 3/)
    assert.doesNotMatch(single.answer,/امتحان أ|امتحان ج|امتحان د/)
    // Planner down, two ordinals: exactly the two targets, in order.
    const pair=await ask('كم محاولة بقيت للأول والثاني؟')
    assert.equal(pair.source,'ai')
    assert.deepEqual(executed.at(-1).tools.filter(t=>t.name.startsWith('exams.')),
      [{name:'exams.attempts',ordinal:1},{name:'exams.attempts',ordinal:2}])
    assert.ok(pair.answer.indexOf('امتحان أ')<pair.answer.indexOf('امتحان ب'))
    assert.doesNotMatch(pair.answer,/امتحان ج|امتحان د/)
    // Compound: the available invoice answer survives beside ب.
    const compound=await ask('كم محاولة بقيت للامتحان الثاني؟ وشو فاتورتي؟')
    assert.equal(compound.source,'ai')
    assert.ok(executed.at(-1).tools.some(t=>t.name==='finance.invoices'))
    assert.ok(executed.at(-1).tools.some(t=>t.name==='exams.attempts'&&t.ordinal===2))
    assert.match(compound.answer,/امتحان ب.*المتبقي 1 من 3/)
    assert.match(compound.answer,/فاتورتك بانتظار الدفع/)
    assert.doesNotMatch(compound.answer,/امتحان أ|امتحان ج|امتحان د/)
    // No displayed-list reference: ask which exam, never substitute
    // today's second item.
    snapshot=null
    const absent=await ask('كم محاولة بقيت للامتحان الثاني؟')
    assert.deepEqual(executed.at(-1).tools.filter(t=>t.name.startsWith('exams.')),
      [{name:'exams.attempts',ordinal:2}])
    assert.match(absent.answer,/تحديد اسم الامتحان المقصود/)
    assert.doesNotMatch(absent.answer,/امتحان أ|امتحان ب|امتحان ج|امتحان د/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('same question differentiates admin student supervisor visitor guest graduate waiting suspended', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock,setSystemTime} from 'bun:test'
    import assert from 'node:assert/strict'
    // The visitor's official fixture is a scheduled meeting on January 2.
    // Pin the test clock to that Gaza calendar day rather than letting CI
    // ask about a different day while expecting today's meeting.
    setSystemTime(new Date('2027-01-02T09:00:00.000Z'))
    let current
    const sent=[]
    mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({voice:false,ai:true,faq:[],instructions:''}),
      countCampus:async()=>null}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async()=>({
      context:{role:current.role,admin:current.key==='admin',name:current.name,
        programs:current.program?[{id:'p',title:current.program,state:current.state}]:[],
        cards:[],staffFacts:{}},
      reply:{desk:current.desk,intent:current.intent,actions:[],answer:current.marker}})}))
    mock.module('@/lib/campus-admin-facts',()=>({readCampusAdminFields:async(fields,scope)=>{
      assert.equal(current.key,'admin');assert.equal(scope.actorId,'admin-qa')
      return {status:'ok',counts:Object.fromEntries(fields.map(f=>[f,41]))}},
      readCampusAdminFacts:async()=>current.key==='admin'
      ? {status:'ok',counts:{activeCampusVisitors:41,activeStudents:42,activeSupervisors:43,
          openPrograms:44,graduatedEnrollments:45,pendingAdmissions:46,documentsNeedReplacement:47,
          unassignedHumanAdmissions:48,collectingCohorts:49,submittedLearningPlans:50,
          unpaidInvoices:51,pendingPaymentProofs:52,verifiedWaiversPendingApproval:53,
          pendingRefundRequests:54,pendingInstallmentAppeals:55,pendingExtensionRequests:56,
          pendingReopenAppeals:57,pendingUnitGradeReviews:58,pendingFinalGradeReviews:59,
          activeThesisSubmissions:60,pendingResearchSubmissions:61,openCampusTickets:62,
          activeDirectorBookings:63,pendingDirectorRecommendations:64}}
      : {status:'not_accessible'}}))
    mock.module('@/lib/campus-supervisor-facts',()=>({readCampusSupervisorFields:async(fields,scope)=>{
      assert.equal(current.key,'supervisor');assert.equal(scope.actorId,'supervisor-qa')
      return {status:'ok',counts:Object.fromEntries(fields.map(f=>[f,2]))}},
      campusSupervisorRosterMatches:async()=>true,
      readCampusSupervisorFacts:async()=>current.key==='supervisor'
      ? {status:'ok',scope:'account',summary:{currentStudents:2,currentEnrollments:2,
          graduatedEnrollments:0,expiredEnrollments:0,pendingAssignments:3,
          pendingUnitGradeReviews:0,pendingFinalGradeReviews:0,pendingReopenAppeals:0,
          pendingOfficeRequests:0,assignedTheses:0,upcomingLectures:0},
          students:[{studentName:'طالب المشرف المميز',programTitle:'برنامج الإشراف',
            studyState:'CURRENT',completedUnitsCount:4}],theses:[],lectures:[],
          truncated:{students:false,theses:false,lectures:false}}
      : {status:'not_accessible'}}))
    const studentReviews={reopenAppeals:[],unitGradeReviewsPending:1,unitGradeReviewsReviewed:0,
      finalGradeReviewsPending:0,finalGradeReviewsReviewed:0,extensionRequests:[],
      paymentProofsPending:0,paymentProofsRejected:0,directorBookingsActive:0,
      directorRecommendationsPending:0,directorRecommendationsDecided:0}
    mock.module('@/lib/campus-review-facts',()=>({readCampusReviewFacts:async()=>
      current.key==='admin' ? {status:'ok',role:'ADMIN',scope:'platform',counts:{
        reopenAppeals:71,unitGradeReviews:72,finalGradeReviews:73,extensionRequests:74,
        paymentProofs:75,refundRequests:76,installmentAppeals:77,campusTickets:78,
        directorRecommendations:79}}
      : current.key==='supervisor' ? {status:'ok',role:'SUPERVISOR',scope:'account',counts:{
          pendingReopenAppeals:81,pendingUnitGradeReviews:82,pendingFinalGradeReviews:83,
          submittedTheses:84,directorBookingsActive:85}}
      : ['student','graduate','waiting'].includes(current.key)
        ? {status:'ok',role:'STUDENT',scope:'account',reviews:studentReviews,
            truncated:{reopenAppeals:false,extensionRequests:false}}
        : {status:'not_accessible'}}))
    mock.module('@/lib/campus-meeting-facts',()=>{const readCampusMeetingFacts=async()=>current.key==='visitor'
      ? {status:'ok',personal:{meetings:[{title:'علامة الزائر المسجل وحده',
          startsAt:'2027-01-02T10:00:00.000Z',endsAt:'2027-01-02T11:00:00.000Z',state:'SCHEDULED'}],
          truncated:false},advisor:null}
      : {status:'not_accessible'}
      return {readCampusMeetingFacts,verifyCampusMeetingFacts:async snapshot=>
        (async()=>{const r=await readCampusMeetingFacts();return JSON.stringify({personal:r.personal?.meetings??null,advisor:r.advisor?.appointments??null})===snapshot?'ok':'unavailable'})()?'ok':'unavailable'}})
    mock.module('@/lib/campus-certificate-facts',()=>{const readCampusCertificateFacts=async()=>current.key==='graduate'
      ? {status:'ok',truncated:false,pending:[],certificates:[{type:'PROGRAM_COMPLETION',
          programTitle:'برنامج الخريج المميز',status:'AVAILABLE',issuedAt:'2026-12-01T00:00:00.000Z',serial:null}]}
      : {status:'not_accessible'}
      return {readCampusCertificateFacts,verifyCampusCertificateFacts:async snapshot=>{const r=await readCampusCertificateFacts()
        return JSON.stringify({certificates:r.certificates,pending:r.pending})===snapshot?'ok':'unavailable'}}})
    mock.module('@/lib/campus-admission-facts',()=>{const readCampusAdmissionFacts=async()=>current.key==='waiting'
      ? {status:'ok',truncated:false,applications:[{programTitle:'برنامج المنتظر المميز',
          status:'AWAITING_TUITION',studyMode:'HUMAN_LECTURER',
          documents:{state:'VERIFIED',missing:[],replacements:[]}}]}
      : {status:'not_accessible'}
      return {readCampusAdmissionFacts,verifyCampusAdmissionFacts:async snapshot=>
        JSON.stringify((await readCampusAdmissionFacts()).applications)===snapshot?'ok':'unavailable'}})
    // In the server-first pilot today's question reads the official
    // agenda, rather than relying on the planner's unrelated account tool.
    mock.module('@/app/api/campus/today/route',()=>({GET:async()=>current.key==='suspended'?new Response(null,{status:403}):Response.json({
      accountId:'synthetic',checkedAt:new Date().toISOString(),
      tasks:current.key==='guest'?[]:[{kind:current.program?'payment':'meeting',title:current.marker,
        ...(current.program?{programId:'p',programTitle:current.program}:{scope:'general',dueAt:new Date(Date.now()+300000).toISOString()}),resourceId:'fixture-'+current.key}]
    })}))
    const sessionFor=()=>current.key==='guest'?null:{
      id:current.key+'-qa',role:current.key==='suspended'?'STUDENT':current.role,
      status:current.key==='suspended'?'SUSPENDED':'ACTIVE',
      email:current.key+'@example.test',emailVerifiedAt:new Date()}
    mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>sessionFor(),getCurrentUser:async()=>sessionFor()}))
    mock.module('@/lib/campus-access',()=>({accessUser:async()=>sessionFor(),libraryAllowedForUser:async()=>true}))
    mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
      assert.ok(services.length>0)
      const role=current.key==='guest'?'GUEST':current.role
      return {context:{role,admin:current.key==='admin',name:current.name,
          programs:current.program?[{id:'p',title:current.program,state:current.state,study:true,supervisor:null}]:[],
          cards:[],staffFacts:{},grantStatus:'verified'},
        binding:{actorId:user?.id??null,role,publicProgramIds:[],
          enrolled:current.program?[{programId:'p',enrollmentId:'e-p'}]:[],
          admissions:current.program?[{programId:'p',admissionId:'a-p'}]:[],certificates:[]},
        minimalBinding:true}}}))
    mock.module('@/lib/campus-today-reader',()=>({campusTodayResponse:async(_req,scope)=>{
      assert.equal(scope.actorId,current.key+'-qa')
      return Response.json({accountId:current.key+'-qa',checkedAt:new Date().toISOString(),
        tasks:[{kind:current.program?'payment':'meeting',title:current.marker,
          ...(current.program?{programId:'p',programTitle:current.program}
            :{scope:'general',dueAt:new Date(Date.now()+300000).toISOString()}),
          resourceId:'fixture-'+current.key}]})}}))
    mock.module('@/lib/campus-catalog-facts',()=>({readCampusCatalogFacts:async()=>{
      assert.equal(current.key,'guest')
      return {status:'ok',truncated:false,programs:[
        {title:'علامة الزائر غير المسجل العامة',category:'DIPLOMA',publishedPriceUsd:0}]}}}))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',
      buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      sent.push(JSON.stringify(opts))
      if(opts.system.includes('عقل فهم واحد')){
        const input=JSON.parse(opts.history[0].text)
        const d=(text,service,extra={})=>({index:1,text,polarity:'positive',...(service==='today.tasks'?{scope:/برنامج/.test(text)?'programme':'account'}:{}),
          owner:service==='programs.catalog'?'public':'self',service,confidence:0.95,...extra})
        // Same wording, same understanding shape per role: the
        // differentiation must come from the authorized readers and
        // the asker's own record, never from a different question.
        const decisions=input.askerRole==='ADMIN'
          ?[d(input.question,'admin.transactions',{field:'activeCampusVisitors'})]
          :input.askerRole==='SUPERVISOR'
          ?[d(input.question,'supervisor.students',{field:'currentStudents'})]
          :input.askerRole==='STUDENT'
          ?[d(input.question,'today.tasks')]
          :input.askerRole==='VISITOR'?[d(input.question,'meetings.schedule',{qualifier:{kind:'all'}})]
          :input.askerRole==='GUEST'?[d(input.question,'programs.catalog')]
          :[{index:1,text:input.question,polarity:'unknown',owner:'unknown'}]
        return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({role:input.askerRole,selectedProgrammePresent:input.selectedProgrammePresent,previous:input.previous,decisions})
      }
      if(opts.system.includes('مخطط دلالي')) return JSON.stringify({tools:[
        {name:'account.context'},{name:'admin.transactions'},{name:'supervisor.students'},
        {name:'reviews.status'},{name:'meetings.schedule'},{name:'certificates.status'},
        {name:'admissions.status'}],excluded:[]})
      const frames=[...opts.history[0].text.matchAll(/(\\[\\[C[A-Za-z0-9]+:\\d+\\]\\])([\\s\\S]*?)(\\[\\[\\/C[A-Za-z0-9]+:\\d+\\]\\])/g)]
      if(frames.length) return frames.map(f=>f[1]+'\\nحسب سجل جلستك: '+
        [...f[2].matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0]).join(' ')+'\\n'+f[3]).join('\\n')
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'حسب سجل جلستك: '+tokens.join(' ')
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    const cases=[
      {key:'admin',role:'ADMIN',desk:'administration',intent:'staff',name:'مدير اصطناعي',
        marker:'على مستوى المنصة',must:/41 حاضر/,mustNot:/طالب المشرف المميز|دعوة الزائر/},
      {key:'student',role:'STUDENT',desk:'academic-supervisor',intent:'schedule',name:'طالب اصطناعي',
        program:'برنامج الطالب',state:'active',marker:'علامة حساب الطالب وحده',
        must:/برنامج الطالب/,mustNot:/41 حاضر|طالب المشرف المميز|دعوة الزائر/},
      {key:'supervisor',role:'SUPERVISOR',desk:'advisor',intent:'staff',name:'مشرف اصطناعي',
        marker:'ضمن إشرافك الحالي',must:/ضمن إشرافك الحالي: 2/,
        mustNot:/41 حاضر|طالب المشرف المميز|دعوة الزائر|برنامج الخريج/},
      {key:'visitor',role:'VISITOR',desk:'reception',intent:'personal-meetings',name:'زائر مسجل',
        marker:'علامة الزائر المسجل وحده',must:/دعوة شخصية/,
        mustNot:/41 حاضر|طالب المشرف المميز|برنامج الخريج/},
      {key:'guest',role:'GUEST',desk:'reception',intent:'visitor',name:null,
        marker:'علامة الزائر غير المسجل العامة',must:/غير المسجل العامة/,
        mustNot:/41 حاضر|طالب المشرف المميز|دعوة الزائر|برنامج الخريج/},
      {key:'graduate',role:'STUDENT',desk:'research',intent:'certificates',name:'خريج اصطناعي',
        program:'برنامج الخريج المميز',state:'GRADUATED',marker:'علامة حساب الخريج وحده',
        must:/برنامج الخريج المميز/,mustNot:/41 حاضر|طالب المشرف المميز|دعوة الزائر/},
      {key:'waiting',role:'STUDENT',desk:'admissions-officer',intent:'status',name:'منتظر اصطناعي',
        program:'برنامج المنتظر المميز',state:'waiting',marker:'علامة حساب المنتظر وحده',
        must:/برنامج المنتظر المميز/,mustNot:/41 حاضر|طالب المشرف المميز|دعوة الزائر/},
      {key:'suspended',role:'DISABLED',desk:'support',intent:'support',name:'موقوف اصطناعي',
        marker:'حسابك مقيد ومراجعة الإدارة هي الطريق',must:/حسابك مقيد/,
        mustNot:/41 حاضر|طالب المشرف المميز|دعوة الزائر|برنامج الخريج|برنامج المنتظر/},
    ]
    const answers={}
    for(const item of cases){
      current=item
      const response=await POST(new Request('http://campus.test/api/campus/talk',{method:'POST',
        headers:{'content-type':'application/json','sec-fetch-site':'same-origin'},
        body:JSON.stringify({desk:item.desk,question:'شو علي اليوم؟',
          ...(item.program?{programId:'p'}:{})})}))
      assert.equal(response.status,200,item.key)
      const body=await response.json()
      answers[item.key]=body.answer
      if(item.key==='suspended'){
        // A disabled session authorizes no today read at all:
        // understanding cannot select it, nothing is read or shown.
        assert.equal(body.source,'records')
        assert.equal(body.outcome,'clarify')
        assert.match(body.answer,/حدّد الموضوع أو الخدمة/)
        assert.doesNotMatch(body.answer,/41 حاضر|طالب المشرف المميز|دعوة الزائر|برنامج الخريج|برنامج المنتظر|علامة/)
        continue
      }
      assert.equal(body.source,'ai',item.key)
      assert.match(body.answer,new RegExp(item.marker),item.key)
      assert.match(body.answer,item.must,item.key)
      assert.doesNotMatch(body.answer,item.mustNot,item.key)
      for(const other of cases.filter(other=>other.key!==item.key))
        assert.doesNotMatch(body.answer,new RegExp(other.marker),item.key+' leaked '+other.key)
    }
    assert.equal(new Set(Object.values(answers)).size,cases.length)
    assert.doesNotMatch(sent.join('\\n'),/علامة حساب الطالب|علامة الزائر المسجل|علامة الزائر غير المسجل|علامة حساب الخريج|علامة حساب المنتظر|طالب المشرف المميز|برنامج الخريج المميز|برنامج المنتظر المميز/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})


test('public catalogue and personal admission stay separate, compound keeps both', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const sent=[]
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      sent.push(JSON.stringify(opts))
      if(opts.system.includes('مخطط دلالي'))
        return JSON.stringify({tools:[{name:'programs.catalog'},{name:'admissions.status'}],excluded:[]})
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'حسب المصدر الرسمي: '+tokens.join('؛ ')
    }}))
    const {composeCampusReply,catalogFactsToTypedFacts,admissionFactsToTypedFacts}=await import('./src/lib/campus-agent')
    const plans=[]
    const ask=question=>composeCampusReply({desk:'admissions-officer',question},
      {desk:'admissions-officer',intent:'register',actions:[],answer:'دليل قديم لا يظهر'},undefined,
      {toolExecutor:async plan=>{plans.push(plan.tools.map(t=>t.name));return [
        ...catalogFactsToTypedFacts({status:'ok',truncated:true,
          programs:[{title:'برنامج عام مميز',category:'DIPLOMA'}]},plan),
        ...admissionFactsToTypedFacts({status:'ok',scope:'account',truncated:false,applications:[
          {programId:null,programTitle:'برنامج خاص مميز',status:'UNDER_REVIEW',studyMode:null,
           documents:{state:'NOT_APPLICABLE'}}]},plan)]}})
    const pub=await ask('شو البرامج المفتوحة للتسجيل؟ قارن بينها')
    assert.equal(pub.source,'ai'); assert.deepEqual(plans.at(-1),['programs.catalog'])
    assert.match(pub.answer,/برنامج عام مميز/); assert.match(pub.answer,/ليس حجز مقعد ولا قبول/)
    assert.doesNotMatch(pub.answer,/برنامج خاص مميز|دليل قديم/)
    const own=await ask('شو صار بطلب تسجيلي؟')
    assert.deepEqual(plans.at(-1),['admissions.status'])
    assert.match(own.answer,/برنامج خاص مميز/); assert.doesNotMatch(own.answer,/برنامج عام مميز/)
    const both=await ask('شو البرامج المفتوحة للتسجيل؟ وشو صار بطلب تسجيلي؟')
    assert.deepEqual(plans.at(-1),['programs.catalog','admissions.status'])
    assert.match(both.answer,/برنامج عام مميز/); assert.match(both.answer,/برنامج خاص مميز/)
    assert.doesNotMatch(sent.join('\\n'),/برنامج عام مميز|برنامج خاص مميز|DIPLOMA|دليل قديم/)
    const plan={tools:[{name:'programs.catalog'}],excluded:[]}
    assert.throws(()=>catalogFactsToTypedFacts({status:'unavailable'},plan),/CATALOG_FACTS_UNAVAILABLE/)
    assert.match(catalogFactsToTypedFacts({status:'ok',truncated:false,programs:[]},plan)[0].value,/لا تظهر برامج/)
    assert.deepEqual(catalogFactsToTypedFacts({status:'ok',truncated:false,programs:[]},
      {tools:[{name:'admissions.status'}],excluded:[]}),[])
    const cats=catalogFactsToTypedFacts({status:'ok',truncated:false,programs:[
      {title:'أ',category:'MASTERS'},{title:'ب',category:'INTL_CERT'},
      {title:'ج',category:'ACCREDITATION'},{title:'د',category:'DOCTORATE'}]},plan)
    assert.match(cats[0].value,/الماجستير المهني/); assert.match(cats[1].value,/الشهادات الدولية/)
    assert.match(cats[2].value,/الاعتمادات المهنية/); assert.match(cats[3].value,/الدكتوراه المهنية/)
    // Published fees/hours from the source, behind the same fact token:
    // zero fees are preserved, unknown fields are named unknown (never
    // guessed), training hours are not calendar study duration, and the
    // published fee is not a personal balance, waiver or payment decision.
    const priced=catalogFactsToTypedFacts({status:'ok',truncated:false,programs:[
      {title:'برنامج برسوم',category:'DIPLOMA',publishedPriceUsd:500,trainingHours:120,publishedDurationLabel:'ستة أشهر'},
      {title:'برنامج بصفر',category:'DIPLOMA',publishedPriceUsd:0},
      {title:'برنامج مجهول',category:'DIPLOMA'}]},plan)
    assert.match(priced[0].value,/الرسوم المنشورة 500 دولار/)
    assert.match(priced[0].value,/الساعات التدريبية 120 ساعة.*ليست مدة تقويمية/)
    assert.match(priced[0].value,/ليست رصيدك الشخصي ولا إعفاءً ولا قرار دفع/)
    assert.match(priced[0].value,/مدة الدراسة المعلنة ستة أشهر/)
    assert.match(priced[1].value,/الرسوم المنشورة 0 دولار/)
    assert.match(priced[1].value,/الساعات التدريبية غير مذكورة/)
    assert.match(priced[1].value,/مدة الدراسة المعلنة غير مذكورة/)
    assert.match(priced[2].value,/الرسوم المنشورة غير مذكورة/)
    assert.match(priced[2].value,/الساعات التدريبية غير مذكورة/)
    assert.match(priced[2].value,/مدة الدراسة المعلنة غير مذكورة/)
    assert.doesNotMatch(priced[2].value,/\\d+ (دولار|ساعة)/)
    // Published general admission requirements, combined: a doctorate's
    // minimum education alone never stands in for its master/experience
    // conditions, and the general conditions never decide eligibility.
    const conditioned=catalogFactsToTypedFacts({status:'ok',truncated:false,programs:[
      {title:'دكتوراه بشروط',category:'DOCTORATE',publishedAdmissionRequirements:{
        minEducation:'BACHELOR',minAge:25,minYearsExperience:8,
        requireMasterForDoctorate:true,allowExperienceEquivalency:true}},
      {title:'برنامج بلا شروط',category:'DIPLOMA'},
      {title:'شروط فاسدة',category:'DIPLOMA',publishedAdmissionRequirements:{
        minEducation:'PHD',minAge:-1,minYearsExperience:1.5}}]},plan)
    assert.match(conditioned[0].value,/الشروط العامة المعلنة: المؤهل الأدنى البكالوريوس/)
    assert.match(conditioned[0].value,/الحد الأدنى للعمر 25 سنة/)
    assert.match(conditioned[0].value,/خبرة لا تقل عن 8 سنوات/)
    assert.match(conditioned[0].value,/يشترط ماجستير مهني أو أكاديمي لمسار الدكتوراه أو معادلة خبرات موثقة حسب قرار الإدارة/)
    assert.match(conditioned[0].value,/لا تقرر أهليتك ولا تعد قبولًا/)
    assert.match(conditioned[1].value,/الشروط العامة المعلنة غير مذكورة في المصدر الرسمي/)
    assert.doesNotMatch(conditioned[2].value,/PHD|-1|1\\.5|المؤهل الأدنى|الحد الأدنى للعمر|خبرة لا تقل/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('planner nested metadata never executes, invoices plural excluded, unknown base dropped', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const plannerReplies=[
      // Truncated outer object: the excluded list inside it is not a plan.
      '{"excluded":["finance.invoices"],"tools":[{"name":"assignments.list"}]',
      JSON.stringify({tools:[{name:'assignments.list'}],excluded:[]}),
      // Nested metadata is not a tool request either.
      JSON.stringify({meta:{tools:['finance.invoices']},excluded:[]}),
      JSON.stringify({tools:[{name:'assignments.list'}],excluded:[]}),
      // A genuinely standalone tool array stays accepted.
      JSON.stringify(['assignments.list']),
      // Planner asks for both; local refusal of the plural must win.
      JSON.stringify({tools:[{name:'finance.invoices'},{name:'assignments.list'}],excluded:[]}),
      JSON.stringify({tools:[{name:'admin.transactions'}],excluded:[]}),
    ]
    mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({voice:false,ai:true,faq:[],instructions:''}),
      countCampus:async()=>null}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async()=>({
      context:{role:'ADMIN',name:'مدير',programs:[],cards:[],staffFacts:{}},
      reply:{desk:'admissions-officer',intent:'unknown',actions:[],answer:
        'ما طابقت سؤالك مع خدمة محددة، جرّب صياغة ثانية'}})}))
    const sessionUser={id:'admin-qa',role:'ADMIN',status:'ACTIVE',email:'admin@example.test',emailVerifiedAt:new Date()}
    mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>sessionUser,getCurrentUser:async()=>sessionUser}))
    mock.module('@/lib/campus-access',()=>({accessUser:async()=>sessionUser,libraryAllowedForUser:async()=>true}))
    mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
      assert.equal(user.id,'admin-qa');assert.deepEqual(services,['admin.transactions'])
      return {context:{role:'ADMIN',name:'مدير',admin:true,programs:[],cards:[],staffFacts:{},grantStatus:'verified'},
        binding:{actorId:'admin-qa',role:'ADMIN',publicProgramIds:[],enrolled:[],admissions:[],certificates:[]},
        minimalBinding:true}}}))
    mock.module('@/lib/campus-admin-facts',()=>({readCampusAdminFields:async(fields,scope)=>{
      assert.equal(scope.actorId,'admin-qa')
      const counts={activeCampusVisitors:5,pendingAdmissions:6}
      return {status:'ok',counts:Object.fromEntries(fields.map(f=>[f,counts[f]]))}},
      readCampusAdminFacts:async()=>({status:'ok',counts:{
      activeCampusVisitors:5,activeStudents:9,activeSupervisors:2,openPrograms:3,graduatedEnrollments:4,
      pendingAdmissions:6,documentsNeedReplacement:1,unassignedHumanAdmissions:2,collectingCohorts:1,
      submittedLearningPlans:1,unpaidInvoices:7,pendingPaymentProofs:2,verifiedWaiversPendingApproval:1,
      pendingRefundRequests:0,pendingInstallmentAppeals:1,pendingExtensionRequests:0,pendingReopenAppeals:1,
      pendingUnitGradeReviews:2,pendingFinalGradeReviews:1,activeThesisSubmissions:3,
      pendingResearchSubmissions:1,openCampusTickets:2,activeDirectorBookings:1,
      pendingDirectorRecommendations:1}})}))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',
      buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      if(opts.system.includes('عقل فهم واحد')){
        const input=JSON.parse(opts.history[0].text)
        return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({role:input.askerRole,selectedProgrammePresent:input.selectedProgrammePresent,previous:input.previous,decisions:[{index:1,text:input.question,polarity:'positive',
          owner:'self',service:'admin.transactions',field:'pendingAdmissions',confidence:0.95}]})
      }
      if(opts.system.includes('مخطط دلالي')) return plannerReplies.shift()
      const frames=[...opts.history[0].text.matchAll(/(\\[\\[C[A-Za-z0-9]+:\\d+\\]\\])([\\s\\S]*?)(\\[\\[\\/C[A-Za-z0-9]+:\\d+\\]\\])/g)]
      if(frames.length) return frames.map(f=>f[1]+'\\nحسب السجل: '+
        [...f[2].matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0]).join('؛ ')+'\\n'+f[3]).join('\\n')
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'حسب السجل: '+tokens.join('؛ ')
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const executed=[]
    const ask=question=>composeCampusReply({desk:'admissions-officer',question},
      {desk:'admissions-officer',intent:'general',actions:[],answer:'دليل'},
      undefined,{toolExecutor:async plan=>{executed.push(plan.tools.map(t=>t.name));return [
        {type:'assignment_status',value:'واجبك الحالي ظاهر',source:'official'},
        {type:'invoice',value:'فاتورة لا تظهر',source:'official'}]}})
    let out=await ask('شو واجباتي؟')
    assert.deepEqual(executed.at(-1),['assignments.list'])
    out=await ask('شو واجباتي؟')
    assert.deepEqual(executed.at(-1),['assignments.list'])
    out=await ask('شو واجباتي؟')
    assert.deepEqual(executed.at(-1),['assignments.list'])
    out=await ask('ما بدي الفواتير، بدي واجباتي بس')
    assert.deepEqual(executed.at(-1),['assignments.list'])
    assert.doesNotMatch(out.answer,/فاتورة لا تظهر/)
    // Unknown intent with official facts: the unmatched-service base line
    // must not ride under the official answer.
    const {POST}=await import('./src/app/api/campus/talk/route')
    const res=await POST(new Request('http://campus.test/api/campus/talk',{method:'POST',
      headers:{'content-type':'application/json'},
      body:JSON.stringify({desk:'admissions-officer',question:'شو المعاملات المعلقة عندي؟'})}))
    const json=await res.json()
    assert.equal(res.status,200)
    assert.equal(json.source,'ai')
    assert.match(json.answer,/6 طلب التحاق بانتظار المعالجة/)
    assert.doesNotMatch(json.answer,/ما طابقت سؤالك/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('catalogue dialogue targets only titles named in the question and never denies a missing side', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import assert from 'node:assert/strict'
    const {catalogFocusTitles,catalogFocusCategories,catalogFactsToTypedFacts}=await import('./src/lib/campus-agent')
    assert.deepEqual(catalogFocusTitles('قارن بين دبلوم إدارة الأزمات ودبلوم الموارد البشرية من حيث الرسوم'),
      ['دبلوم إدارة الأزمات','دبلوم الموارد البشرية'])
    assert.deepEqual(catalogFocusTitles('شو رسوم دبلوم إدارة الأزمات؟'),['دبلوم إدارة الأزمات'])
    // Same specialization at two degrees stays two distinct sides, and
    // stop words match whole words only: فيزياء/معلوماتية are subjects,
    // not the stop words في/معلومات they happen to start with.
    assert.deepEqual(catalogFocusTitles('قارن دبلوم الإدارة المالية وماجستير الإدارة المالية'),
      ['دبلوم الإدارة المالية','ماجستير الإدارة المالية'])
    assert.deepEqual(catalogFocusTitles('شو رسوم ماجستير فيزياء تطبيقية؟'),['ماجستير فيزياء تطبيقية'])
    assert.deepEqual(catalogFocusTitles('شو رسوم ماجستير معلوماتية صحية؟'),['ماجستير معلوماتية صحية'])
    assert.deepEqual(catalogFocusTitles('شو معلومات عن ماجستير إدارة الأعمال؟'),['ماجستير إدارة الأعمال'])
    // «شهادة دولية» is one degree phrase, matched once: with or without
    // the «في» separator the target never repeats «دولية», and it stays
    // distinct from a diploma in the same specialization.
    assert.deepEqual(catalogFocusTitles('شو رسوم شهادة دولية في إدارة المشاريع؟'),
      ['شهادة دولية إدارة المشاريع'])
    assert.deepEqual(catalogFocusTitles('شو رسوم شهادة دولية إدارة المشاريع؟'),
      ['شهادة دولية إدارة المشاريع'])
    assert.deepEqual(catalogFocusTitles('قارن شهادة دولية في إدارة المشاريع ودبلوم إدارة المشاريع'),
      ['شهادة دولية إدارة المشاريع','دبلوم إدارة المشاريع'])
    // A degree alone names a category, not a specialization: it must
    // not rebuild «شهادة دولية دولية», pick an unnamed offering, or
    // treat «للتسجيل» as a programme name. No target = generic open
    // list with its category labels, never a false no-match claim.
    assert.deepEqual(catalogFocusTitles('شو رسوم شهادة دولية؟'),[])
    assert.deepEqual(catalogFocusTitles('كم رسوم شهادة دولية للتسجيل؟'),[])
    assert.deepEqual(catalogFocusTitles('شو رسوم دبلوم للتسجيل؟'),[])
    // A degree alone is a category request the server must filter
    // before its cap, so the category is extracted on its own; a
    // degree with a specialization stays a title target, and a
    // generic question names no category.
    assert.deepEqual(catalogFocusCategories('شو رسوم شهادة دولية؟'),['INTL_CERT'])
    assert.deepEqual(catalogFocusCategories('كم رسوم شهادة دولية للتسجيل؟'),['INTL_CERT'])
    assert.deepEqual(catalogFocusCategories('شو رسوم دبلوم للتسجيل؟'),['DIPLOMA'])
    assert.deepEqual(catalogFocusCategories('شو رسوم ماجستير؟ ودكتوراه؟'),['MASTERS','DOCTORATE'])
    assert.deepEqual(catalogFocusCategories('قارن دبلوم إدارة الأزمات وشهادة دولية'),['INTL_CERT'])
    assert.deepEqual(catalogFocusCategories('شو رسوم الشهادات الدولية؟'),['INTL_CERT'])
    assert.deepEqual(catalogFocusCategories('شو رسوم الدبلومات المفتوحة؟'),['DIPLOMA'])
    assert.deepEqual(catalogFocusCategories('شو رسوم شهادة دولية في إدارة المشاريع؟'),[])
    assert.deepEqual(catalogFocusCategories('شو البرامج المفتوحة للتسجيل؟ قارن بينها'),[])
    // A degree word inside a quoted title is part of that title, not a
    // category request: it must not pull in unrelated offerings of
    // that category. A degree named outside the quotes in a compound
    // question still extracts its category.
    assert.deepEqual(catalogFocusTitles('شو رسوم «مهارات إعداد رسالة ماجستير»؟'),
      ['مهارات إعداد رسالة ماجستير'])
    assert.deepEqual(catalogFocusCategories('شو رسوم «مهارات إعداد رسالة ماجستير»؟'),[])
    assert.deepEqual(catalogFocusCategories('شو رسوم "مهارات إعداد رسالة ماجستير"؟'),[])
    assert.deepEqual(catalogFocusCategories('شو رسوم «مهارات إعداد رسالة ماجستير» وشو رسوم الدبلومات؟'),['DIPLOMA'])
    assert.deepEqual(catalogFocusTitles('قارن بين «إدارة الأزمات» و«الموارد البشرية»'),
      ['إدارة الأزمات','الموارد البشرية'])
    // A comparison mixing a quoted title with an explicit specialization
    // outside the quotes targets both sides, in mention order, either
    // way round — the extractor must not stop after the first quote.
    // No duplicate when both name the same side, and the explicit degree
    // outside the quotes is a title target, not an extra category.
    assert.deepEqual(catalogFocusTitles('قارن «إدارة الجودة» ودبلوم إدارة الأزمات'),
      ['إدارة الجودة','دبلوم إدارة الأزمات'])
    assert.deepEqual(catalogFocusTitles('قارن دبلوم إدارة الأزمات و«إدارة الجودة»'),
      ['دبلوم إدارة الأزمات','إدارة الجودة'])
    assert.deepEqual(catalogFocusTitles('قارن «إدارة الجودة» وبرنامج إدارة الجودة'),
      ['إدارة الجودة'])
    assert.deepEqual(catalogFocusCategories('قارن «إدارة الجودة» ودبلوم إدارة الأزمات'),[])
    // A quote is a separator an explicit phrase must not cross: a
    // descriptor before the quote («برنامج»/«دبلوم») must not swallow
    // the words after it into a second, invented target.
    assert.deepEqual(catalogFocusTitles('شو رسوم برنامج «إدارة الجودة» للطلاب؟'),
      ['إدارة الجودة'])
    assert.deepEqual(catalogFocusTitles('شو رسوم دبلوم «إدارة الجودة» وهل التسجيل مفتوح؟'),
      ['إدارة الجودة'])
    assert.deepEqual(catalogFocusTitles('شو البرامج المفتوحة للتسجيل؟ قارن بينها'),[])
    assert.deepEqual(catalogFocusTitles('شو صار بطلب تسجيلي في برنامج إدارة الأزمات؟'),['إدارة الأزمات'])
    const plan={tools:[{name:'programs.catalog'}],excluded:[]}
    const missing=catalogFactsToTypedFacts({status:'ok',truncated:false,programs:[],
      search:{matched:0,unmatched:1}},plan)
    assert.match(missing[0].value,/لم يظهر.*العروض المفتوحة المطابقة/)
    assert.match(missing[0].value,/ليس قرارًا بعدم إتاحته/)
    assert.doesNotMatch(missing[0].value,/لا تظهر برامج دراسية مفتوحة/)
    const partial=catalogFactsToTypedFacts({status:'ok',truncated:false,
      programs:[{title:'دبلوم إدارة الأزمات',category:'DIPLOMA'}],
      search:{matched:1,unmatched:1}},plan)
    assert.match(partial[0].value,/دبلوم إدارة الأزمات/)
    assert.match(partial.at(-1).value,/طرف.*لم يظهر/)
    assert.match(partial.at(-1).value,/لا يُخترع/)
    // An invalid quoted name reaches the source as a target it filters
    // out (search 0/0): that is named invalid, never an empty catalogue.
    // A genuinely empty catalogue (no search) keeps its own wording.
    assert.deepEqual(catalogFocusTitles('كم مدة «!!!»؟'),['!!!'])
    const invalid=catalogFactsToTypedFacts({status:'ok',truncated:false,programs:[],
      search:{matched:0,unmatched:0}},plan)
    assert.match(invalid[0].value,/غير صالح/)
    assert.doesNotMatch(invalid[0].value,/لا تظهر برامج دراسية مفتوحة/)
    assert.doesNotMatch(invalid[0].value,/لم يظهر.*العروض المفتوحة المطابقة/)
    const empty=catalogFactsToTypedFacts({status:'ok',truncated:false,programs:[]},plan)
    assert.match(empty[0].value,/لا تظهر برامج دراسية مفتوحة/)
    // A named category with no open offering is named as that
    // category only: never an empty catalogue, never a decision
    // that the category is unavailable.
    const noCategory=catalogFactsToTypedFacts({status:'ok',truncated:false,programs:[],
      categorySearch:{matched:0,unmatched:1}},plan)
    assert.match(noCategory[0].value,/الفئة المذكورة/)
    assert.match(noCategory[0].value,/ليس قرارًا بعدم إتاحتها/)
    assert.doesNotMatch(noCategory[0].value,/لا تظهر برامج دراسية مفتوحة/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('any question retrieves its own area for the asker role; planner clarification never gates it', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let plannerReply='', composerReply=null, calls=0
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++
      if(opts.system.includes('مخطط دلالي')) return plannerReply
      if(composerReply) { const r=composerReply; composerReply=null; return r }
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'من سجلك مباشرة: '+tokens.join('؛ ')+'.'
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const examClarification=JSON.stringify({tools:[],excluded:[],
      clarification:'هل سؤالك عن امتحان وحدة معينة أم عن جاهزيتك للامتحان النهائي؟'})
    const ask=async({desk,question,intent,role,fact})=>{
      const executed=[]
      const out=await composeCampusReply({desk,question},
        {desk,intent,actions:[],answer:'جاهز لا يظهر'},undefined,
        {askerRole:role,toolExecutor:async plan=>{executed.push(plan);return [fact]}})
      return {out,plan:executed[0]}
    }
    // Same today question, every role/desk: planner exam clarification
    // must not gate retrieval of the asker's own today area.
    plannerReply=examClarification
    for(const [role,desk,intent] of [['STUDENT','reception','general'],
        ['STUDENT','finance-scholarships','pay'],['ADMIN','administration','staff'],
        ['SUPERVISOR','advisor','staff'],['STUDENT','research','certificates']]){
      const {out,plan}=await ask({desk,question:'شو علي اليوم؟',intent,role,
        fact:{type:'today_task',value:'تذكير قريب من سجل هذا الحساب',source:'campus-today'}})
      assert.ok(plan.tools.some(t=>t.name==='today.tasks'),role+'/'+desk)
      assert.equal(out.source,'ai',role+'/'+desk)
      assert.match(out.answer,/تذكير قريب من سجل هذا الحساب/)
      assert.doesNotMatch(out.answer,/امتحان وحدة|جاهزيتك|سجل دخول|تسجيل الدخول/)
    }
    // Visitor: answered as a visitor from public area, no login demand,
    // and the personal today tool is never called for a guest.
    const visitor=await ask({desk:'reception',question:'شو علي اليوم؟',intent:'visitor',role:'GUEST',
      fact:{type:'program_catalog',value:'برنامج مفتوح للتقديم الآن',source:'catalog'}})
    assert.ok(!visitor.plan.tools.some(t=>t.name==='today.tasks'))
    assert.equal(visitor.out.source,'ai')
    assert.doesNotMatch(visitor.out.answer,/سجل دخول|تسجيل الدخول|امتحان وحدة/)
    // Question area retrieval: exams and payments each call their area.
    const exams=await ask({desk:'exams-appeals',question:'شو عليا امتحانات؟',intent:'appeal',role:'STUDENT',
      fact:{type:'exam_list',value:'امتحان فصل متاح في سجلك',source:'exam-record'}})
    assert.ok(exams.plan.tools.some(t=>t.name.startsWith('exams.')))
    assert.match(exams.out.answer,/امتحان فصل متاح/)
    const payments=await ask({desk:'finance-scholarships',question:'شو عليا دفعات؟',intent:'pay',role:'STUDENT',
      fact:{type:'invoice',value:'دفعة مستحقة في سجلك',source:'finance'}})
    assert.ok(payments.plan.tools.some(t=>t.name.startsWith('finance.')))
    assert.match(payments.out.answer,/دفعة مستحقة/)
    // Admin transactions are named, never a login request to signed-in admin.
    const admin=await ask({desk:'administration',question:'شو المعاملات اللي بدها إتمام اليوم؟',
      intent:'staff',role:'ADMIN',
      fact:{type:'admin_transactions',value:'طلبات قبول بانتظار قرار: معاملة محددة',source:'admin'}})
    assert.ok(admin.plan.tools.some(t=>t.name==='admin.transactions'))
    assert.match(admin.out.answer,/طلبات قبول بانتظار قرار/)
    assert.doesNotMatch(admin.out.answer,/سجل دخول|تسجيل الدخول/)
    // Compound agenda with an exclusion keeps today, drops the excluded area.
    plannerReply=JSON.stringify({tools:[{name:'today.tasks'},{name:'finance.invoices'}],excluded:['finance']})
    const compound=await ask({desk:'reception',question:'شو علي اليوم؟ وشو علي واجبات؟',
      intent:'general',role:'STUDENT',
      fact:{type:'today_task',value:'تذكير اليوم باقٍ',source:'campus-today'}})
    assert.ok(compound.plan.tools.some(t=>t.name==='today.tasks'))
    assert.ok(!compound.plan.tools.some(t=>t.name.startsWith('finance.')))
    assert.ok(compound.plan.tools.some(t=>t.name==='assignments.list'))
    // Sound phrasing: a login demand to a signed-in asker is rejected
    // and retried, never shown under an ai title.
    plannerReply=examClarification
    composerReply='سجّل دخول إلى حسابك الإداري أولًا {{F1}}'
    const retried=await ask({desk:'administration',question:'شو المعاملات اللي بدها إتمام اليوم؟',
      intent:'staff',role:'ADMIN',
      fact:{type:'admin_transactions',value:'معاملة بانتظار إتمام',source:'admin'}})
    assert.equal(retried.out.source,'ai')
    assert.doesNotMatch(retried.out.answer,/سجّل دخول|تسجيل الدخول/)
    assert.match(retried.out.answer,/معاملة بانتظار إتمام/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('waiting student is a waiting student at every desk, never visitor or active', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const sent=[]; let account='waiting', composeAttempt=0
    mock.module('next/server',()=>({NextRequest:Request,NextResponse:Response}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:true,faq:[]}),
      countCampus:async()=>{}}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(req,query)=>({
      context: account==='visitor'
        ? {role:'GUEST',name:null,programs:[],cards:[]}
        : {role:'STUDENT',name:'منتظر تجريبي',programs:[
            {id:'p-wait',title:'برنامج المنتظر المميز',supervisor:null,
             state:account==='waiting'?'waiting':'active',
             applicantOnly:account==='waiting',studyMode:'HUMAN_LECTURER'}],cards:[]},
      reply:{desk:query.desk,intent:'general',actions:[],
        answer:'لا يظهر سجل مفصّل لهذا السؤال في حسابك الآن.'}
    })}))
    const na=async()=>({status:'not_accessible'})
    mock.module('@/lib/campus-context',()=>({readCampusContext:async()=>({
      role:'STUDENT',name:'منتظر تجريبي',programs:[],cards:[]}),
      readCampusExamFacts:na}))
    mock.module('@/lib/campus-finance-facts',()=>({readCampusFinanceFacts:async()=>({
      status:'ok',scope:'program',truncated:false,invoices:[]})}))
    mock.module('@/lib/campus-installment-facts',()=>({readCampusInstallmentFacts:async()=>({
      status:'ok',scope:'program',truncated:false,requests:[]})}))
    mock.module('@/lib/campus-admission-facts',()=>({readCampusAdmissionFacts:na}))
    mock.module('@/lib/campus-study-facts',()=>({readCampusStudyFacts:na}))
    mock.module('@/lib/campus-lecture-facts',()=>({readCampusLectureFacts:na}))
    mock.module('@/lib/campus-certificate-facts',()=>({readCampusCertificateFacts:na}))
    mock.module('@/lib/campus-assignment-facts',()=>({readCampusAssignmentFacts:na}))
    mock.module('@/lib/campus-scholarship-facts',()=>({readCampusScholarshipFacts:na}))
    mock.module('@/lib/campus-thesis-facts',()=>({readCampusThesisFacts:na}))
    mock.module('@/lib/campus-supervision-facts',()=>({readCampusSupervisionFacts:na}))
    mock.module('@/lib/campus-support-facts',()=>({readCampusSupportFacts:na}))
    mock.module('@/lib/campus-library-facts',()=>({readCampusLibraryFacts:na}))
    mock.module('@/lib/campus-meeting-facts',()=>({readCampusMeetingFacts:na}))
    mock.module('@/app/api/campus/today/route',()=>({GET:async()=>Response.json({
      accountId:'waiting-qa',checkedAt:new Date().toISOString(),tasks:[]})}))
    const sessionFor=()=>account==='visitor'?null:{
      id:'waiting-qa',role:'STUDENT',status:'ACTIVE',
      email:'waiting@example.test',emailVerifiedAt:new Date()}
    mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>sessionFor(),getCurrentUser:async()=>sessionFor()}))
    mock.module('@/lib/campus-access',()=>({accessUser:async()=>sessionFor(),libraryAllowedForUser:async()=>true}))
    mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
      assert.deepEqual(services,['account.context'])
      if(account==='visitor')return {context:{role:'GUEST',name:null,programs:[],cards:[],staffFacts:{}},
        binding:{actorId:null,role:'GUEST',publicProgramIds:[],enrolled:[],admissions:[],certificates:[]},
        minimalBinding:true}
      return {context:{role:'STUDENT',name:'منتظر تجريبي',programs:[
          {id:'p-wait',title:'برنامج المنتظر المميز',supervisor:null,
           state:account==='waiting'?'waiting':'active',
           applicantOnly:account==='waiting',studyMode:'HUMAN_LECTURER'}],
          cards:[],staffFacts:{},grantStatus:'verified'},
        binding:{actorId:'waiting-qa',role:'STUDENT',publicProgramIds:[],
          enrolled:account==='waiting'?[]:[{programId:'p-wait',enrollmentId:'e-wait'}],
          admissions:[{programId:'p-wait',admissionId:'a-wait'}],certificates:[]},
        minimalBinding:true}}}))
    mock.module('@/lib/campus-account-status',()=>({
      campusAccountInquiry:()=>true,
      readBoundCampusAccount:async(scope,context)=>{
        assert.equal(context.role,account==='visitor'?'GUEST':'STUDENT')
        const value=account==='waiting'
          ?'حسابك منتظر إطلاق دفعة في «برنامج المنتظر المميز»؛ الدراسة لم تبدأ بعد.'
          :account==='active'?'حسابك طالب نشط في «برنامج المنتظر المميز».'
          :'لا يظهر حساب طالب مسجل في هذه الجلسة.'
        return [{type:'account_context',source:'official-account-status',value}]},
      verifyCampusAccountScope:async()=>'allowed'}))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      sent.push(JSON.stringify(opts))
      if(opts.system.includes('عقل فهم واحد')){
        const input=JSON.parse(opts.history[0].text)
        return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({role:input.askerRole,selectedProgrammePresent:input.selectedProgrammePresent,previous:input.previous,decisions:[{index:1,text:input.question,polarity:'positive',
          owner:'self',service:'account.context',confidence:0.95}]})
      }
      if(opts.system.includes('مخطط دلالي'))
        return JSON.stringify({tools:[{name:'account.context'}],excluded:[]})
      composeAttempt++
      const frames=[...opts.history[0].text.matchAll(/(\\[\\[C[A-Za-z0-9]+:\\d+\\]\\])([\\s\\S]*?)(\\[\\[\\/C[A-Za-z0-9]+:\\d+\\]\\])/g)]
      if(frames.length) return frames.map(f=>{
        const tokens=[...f[2].matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
        // First phrasing at every desk claims the study already started;
        // for a waiting student that must be rejected, never shown.
        const prose=composeAttempt%2===1&&account==='waiting'
          ?'بدأت دراستك ووحداتك متاحة الآن: ':'حسب المصدر الرسمي: '
        return f[1]+'\\n'+prose+tokens.join('؛ ')+'\\n'+f[3]}).join('\\n')
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      if(composeAttempt%2===1 && account==='waiting')
        return 'بدأت دراستك ووحداتك متاحة الآن: '+tokens.join('؛ ')+'.'
      return 'حسب المصدر الرسمي: '+tokens.join('؛ ')+'.'
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    const ask=async(desk,question,previous)=>{const res=await POST(new Request(
      'https://campus.invalid/api/campus/talk',{method:'POST',
        headers:{'content-type':'application/json'},body:JSON.stringify({
          desk,question,programId:'p-wait',previous,
          history:previous?[previous]:undefined})}));assert.equal(res.status,200,desk);return res.json()}
    const desks=[
      ['reception','شو وضعي عندكم؟'],['admissions-officer','ما حالة دفعتي؟'],
      ['finance-scholarships','شو فواتيري؟'],['academic-supervisor','أين وصلت في تقدمي؟'],
      ['advisor','مين مشرفي وشو ملاحظات المشرف؟'],['lecturer','شو محاضراتي الجاية؟'],
      ['exams-appeals','شو عليا امتحانات؟'],['research','شو حالة رسالتي وشهاداتي؟'],
      ['administration','شو وضعي عند الإدارة؟'],['support','ليش ما بقدر أوصل لخدماتي؟']]
    for(const [desk,question] of desks){
      for(const q of [question,'طيب وشو الخطوة الجاية؟']){
        let out=await ask(desk,q,q===question?undefined:question)
        if(out.source==='records'){
          assert.equal(out.outcome,'unavailable')
          assert.doesNotMatch(out.answer,/بدأت دراستك|وحداتك متاحة/)
          out=await ask(desk,q,q===question?undefined:question)
        }
        assert.equal(out.source,'ai',desk+' '+q+' '+JSON.stringify(out))
        assert.match(out.answer,/منتظر إطلاق دفعة/,desk+' '+q+' '+out.answer)
        assert.match(out.answer,/برنامج المنتظر المميز/,desk+' '+q)
        assert.doesNotMatch(out.answer,/زائر|بدأت دراستك|وحداتك متاحة/,desk+' '+q)
      }
    }
    // Identity reaches understanding+composer as a verified role,
    // never as private name/program text.
    assert.match(sent.join('\\n'),/askerRole[^A-Z]*STUDENT/)
    assert.match(sent.join('\\n'),/دور الجلسة الموثق: STUDENT/)
    assert.doesNotMatch(sent.join('\\n'),/منتظر تجريبي|برنامج المنتظر المميز/)
    // Visitor and active student must not inherit the waiting identity.
    for(const who of ['visitor','active']){
      account=who; composeAttempt=0
      const out=await ask('exams-appeals','شو عليا امتحانات؟')
      assert.equal(out.source,'ai',who)
      assert.doesNotMatch(out.answer,/منتظر إطلاق دفعة/,who+' '+out.answer)
    }
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('every account identity reaches every desk with its own program states', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const sent=[]; let current=null, attempt=0, forceAccount=false, accountReads=0
    mock.module('next/server',()=>({NextRequest:Request,NextResponse:Response}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:true,faq:[]}),
      countCampus:async()=>{}}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(req,query)=>({
      context:{role:current.role,name:current.name,programs:current.programs,cards:[],
        staffFacts:{},admin:current.role==='ADMIN'},
      reply:{desk:query.desk,intent:'general',actions:[],
        answer:'لا يظهر سجل مفصّل لهذا السؤال في حسابك الآن.'}})}))
    const na=async()=>({status:'not_accessible'})
    for(const name of ['campus-finance-facts','campus-installment-facts','campus-admission-facts',
      'campus-study-facts','campus-lecture-facts','campus-certificate-facts',
      'campus-assignment-facts','campus-scholarship-facts','campus-thesis-facts',
      'campus-supervision-facts','campus-support-facts','campus-library-facts',
      'campus-meeting-facts','campus-admin-facts','campus-supervisor-facts',
      'campus-review-facts'])
      mock.module('@/lib/'+name,()=>Object.fromEntries(
        ['readCampusFinanceFacts','readCampusInstallmentFacts','readCampusAdmissionFacts',
         'readCampusStudyFacts','readCampusLectureFacts','readCampusCertificateFacts',
         'readCampusAssignmentFacts','readCampusScholarshipFacts','readCampusThesisFacts',
         'readCampusSupervisionFacts','readCampusSupportFacts','readCampusLibraryFacts',
         'readCampusMeetingFacts','readCampusAdminFacts','readCampusSupervisorFacts',
         'readCampusReviewFacts'].map(fn=>[fn,na])))
    mock.module('@/lib/campus-context',()=>({readCampusContext:async()=>({
      role:current.role,name:current.name,programs:current.programs,cards:[]}),
      readCampusExamFacts:na}))
    mock.module('@/app/api/campus/today/route',()=>({GET:async()=>Response.json({
      accountId:'identity-qa',checkedAt:new Date().toISOString(),tasks:[]})}))
    const sessionFor=()=>current.key==='guest'?null:{
      id:current.key+'-qa',
      role:['unverified','disabled'].includes(current.key)?'STUDENT':current.role,
      status:current.key==='disabled'?'SUSPENDED':'ACTIVE',
      email:current.key+'@example.test',
      emailVerifiedAt:current.key==='unverified'?null:new Date()}
    mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>sessionFor(),getCurrentUser:async()=>sessionFor()}))
    mock.module('@/lib/campus-access',()=>({accessUser:async()=>sessionFor(),libraryAllowedForUser:async()=>true}))
    mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
      assert.deepEqual(services,['account.context'])
      return {context:{role:current.role,name:current.name,admin:current.role==='ADMIN',
          programs:current.programs.map(program=>({...program,study:true})),
          cards:[],staffFacts:{},grantStatus:'verified'},
        binding:{actorId:user?.id??null,role:current.role,publicProgramIds:[],
          enrolled:current.programs.map(program=>({programId:program.id,enrollmentId:'e-'+program.id})),
          admissions:current.programs.map(program=>({programId:program.id,admissionId:'a-'+program.id})),
          certificates:[]},minimalBinding:true}}}))
    mock.module('@/lib/campus-account-status',()=>({
      campusAccountInquiry:()=>true,
      readBoundCampusAccount:async(scope,context)=>{
        assert.equal(context.role,current.role);accountReads++
        if(scope.kind==='programme'){assert.equal(scope.programId,'p3');assert.deepEqual(scope.enrollmentIds,['e-p3']);return [{type:'account_context',source:'official-account-status',value:'البرنامج المختار برنامج الانتظار المتعدد منتظر إطلاق دفعة.'}]}
        const title=current.programs[0]?.title
        const values={
          guest:'أنت زائر بلا حساب مسجل.',
          visitor:'أنت زائر مسجل.',
          unverified:'حسابك غير مؤكد؛ يلزم تأكيد البريد.',
          disabled:'حسابك موقوف ومقيد.',
          pending:'طلب التحاق قيد المراجعة في «'+title+'».',
          unpaid:'طلبك بانتظار السداد في «'+title+'».',
          rejected:'طلبك غير مقبول في «'+title+'».',
          'active-ai':'طالب نشط بدراسة ذاتية بالذكاء في «'+title+'».',
          'active-human':'طالب نشط مع محاضر بشري في «'+title+'».',
          graduate:'خريج برنامج مكتمل: «'+title+'».',
          expired:'انتهت مدة الدراسة في «'+title+'».',
          multi:'برنامج النشاط المتعدد طالب نشط فيه؛ برنامج التخرج المتعدد خريج برنامج مكتمل؛ البرنامج المختار برنامج الانتظار المتعدد منتظر إطلاق دفعة.',
          supervisor:'أنت مشرف في الأكاديمية.',
          admin:'أنت إدارة الأكاديمية.',
        }
        return [{type:'account_context',source:'official-account-status',value:values[current.key]}]},
      verifyCampusAccountScope:async()=>'allowed'}))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',
      buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      sent.push(JSON.stringify(opts))
      if(opts.system.includes('عقل فهم واحد')){
        const input=JSON.parse(opts.history[0].text)
        return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({role:input.askerRole,selectedProgrammePresent:input.selectedProgrammePresent,previous:input.previous,decisions:[{index:1,text:input.question,polarity:'positive',
          owner:'self',service:'account.context',confidence:0.95,...(!forceAccount&&input.question.includes('بهالبرنامج')?{scope:'programme',parameters:{focus:'study_state',programmeRef:'selected'}}:{})}]})
      }
      if(opts.system.includes('مخطط دلالي'))
        return JSON.stringify({tools:[{name:'account.context'}],excluded:[]})
      attempt++
      const frames=[...opts.history[0].text.matchAll(/(\\[\\[C[A-Za-z0-9]+:\\d+\\]\\])([\\s\\S]*?)(\\[\\[\\/C[A-Za-z0-9]+:\\d+\\]\\])/g)]
      if(frames.length) return frames.map(f=>{
        const tokens=[...f[2].matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
        const prose=attempt===1&&current.wrong?current.wrong+' ':'حسب المصدر الرسمي: '
        return f[1]+'\\n'+prose+tokens.join('؛ ')+'\\n'+f[3]}).join('\\n')
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      if(attempt===1 && current.wrong) return current.wrong+' '+tokens.join('؛ ')+'.'
      return 'حسب المصدر الرسمي: '+tokens.join('؛ ')+'.'
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    const prog=(id,title,state,studyMode)=>({id,title,state,studyMode,supervisor:null,
      applicantOnly:['pending','unpaid','rejected','waiting'].includes(state)})
    const started='بدأت دراستك ووحداتك متاحة الآن:'
    const cases=[
      {key:'guest',role:'GUEST',name:null,programs:[],label:/زائر بلا حساب/,wrong:started},
      {key:'visitor',role:'VISITOR',name:'زائر مسجل مميز',programs:[],label:/زائر مسجل/,wrong:started},
      {key:'unverified',role:'UNVERIFIED',name:'غير مؤكد مميز',programs:[],label:/غير مؤكد.*بريد|تأكيد البريد/,wrong:started},
      {key:'disabled',role:'DISABLED',name:'موقوف مميز',programs:[],label:/موقوف|مقيد/,wrong:started},
      {key:'pending',role:'STUDENT',name:'متقدم مميز',label:/طلب التحاق قيد/,
        programs:[prog('p1','برنامج القيد المميز','pending','AI_SELF_STUDY')],wrong:started},
      {key:'unpaid',role:'STUDENT',name:'غير مدفوع مميز',label:/بانتظار السداد|غير مدفوع/,
        programs:[prog('p1','برنامج السداد المميز','unpaid','HUMAN_LECTURER')],wrong:started},
      {key:'rejected',role:'STUDENT',name:'مرفوض مميز',label:/غير مقبول/,
        programs:[prog('p1','برنامج الرفض المميز','rejected','AI_SELF_STUDY')],wrong:started},
      {key:'active-ai',role:'STUDENT',name:'نشط ذكاء مميز',label:/طالب نشط.*ذكاء|دراسة ذاتية بالذكاء/,
        programs:[prog('p1','برنامج الذكاء النشط المميز','active','AI_SELF_STUDY')],
        wrong:'أنت خريج ومنتظر إطلاق دفعة:'},
      {key:'active-human',role:'STUDENT',name:'نشط بشري مميز',label:/طالب نشط.*محاضر بشري/,
        programs:[prog('p1','برنامج البشري النشط المميز','active','HUMAN_LECTURER')],
        wrong:'أنت خريج ومنتظر إطلاق دفعة:'},
      {key:'graduate',role:'STUDENT',name:'خريج مميز',label:/خريج|برنامج مكتمل/,
        programs:[prog('p1','برنامج التخرج المميز','GRADUATED','AI_SELF_STUDY')],wrong:started},
      {key:'expired',role:'STUDENT',name:'منتهي مميز',label:/انتهت مدة الدراسة/,
        programs:[prog('p1','برنامج الانتهاء المميز','EXPIRED','HUMAN_LECTURER')],wrong:started},
      {key:'multi',role:'STUDENT',name:'متعدد مميز',label:/طالب نشط/,
        programs:[prog('p1','برنامج النشاط المتعدد','active','AI_SELF_STUDY'),
          prog('p2','برنامج التخرج المتعدد','GRADUATED','HUMAN_LECTURER'),
          prog('p3','برنامج الانتظار المتعدد','waiting','HUMAN_LECTURER')]},
      {key:'supervisor',role:'SUPERVISOR',name:'مشرف مميز',programs:[],label:/مشرف/,wrong:started},
      {key:'admin',role:'ADMIN',name:'إدارة مميزة',programs:[],label:/إدارة/,wrong:started},
    ]
    const desks=['reception','admissions-officer','finance-scholarships','academic-supervisor',
      'advisor','lecturer','exams-appeals','research','administration','support']
    const ask=async(desk,question,programId,previous,injectInvalid=true)=>{
      attempt=injectInvalid?0:1
      const res=await POST(new Request('https://campus.invalid/api/campus/talk',{method:'POST',
        headers:{'content-type':'application/json'},
        body:JSON.stringify({desk,question,programId,previous,
          history:previous?[previous]:undefined})}))
      assert.equal(res.status,200,current.key+'/'+desk)
      return res.json()
    }
    for(const [index,item] of cases.entries()){
      current=item
      // Three desks per account plus a follow-up; desks rotate so the
      // whole matrix covers every desk across accounts.
      for(let step=0;step<3;step++){
        const desk=desks[(index+step*3)%desks.length]
        let out=await ask(desk,'شو وضعي عندكم؟',item.programs[0]?.id)
        if(item.wrong){
          assert.equal(out.source,'records');assert.equal(out.outcome,'unavailable')
          assert.doesNotMatch(out.answer,/بدأت دراستك|وحداتك متاحة|أنت خريج ومنتظر/)
          out=await ask(desk,'شو وضعي عندكم؟',item.programs[0]?.id,undefined,false)
        }
        assert.equal(out.source,'ai',item.key+'/'+desk+' '+JSON.stringify(out))
        assert.match(out.answer,item.label,item.key+'/'+desk+' '+out.answer)
        for(const program of item.programs)
          assert.match(out.answer,new RegExp(program.title),item.key+'/'+desk)
        if(item.wrong) assert.doesNotMatch(out.answer,
          /بدأت دراستك|وحداتك متاحة|أنت خريج ومنتظر/,item.key+'/'+desk+' '+out.answer)
        if(!['guest','visitor'].includes(item.key))
          assert.doesNotMatch(out.answer,/أنت زائر|بجلسة الزائر/,item.key+'/'+desk)
      }
      const followDesk=desks[index%desks.length]
      let follow=await ask(followDesk,'طيب وشو الخطوة الجاية؟',
        item.programs[0]?.id,'شو وضعي عندكم؟')
      if(item.wrong){
        assert.equal(follow.outcome,'unavailable');assert.doesNotMatch(follow.answer,/بدأت دراستك|وحداتك متاحة/)
        follow=await ask(followDesk,'طيب وشو الخطوة الجاية؟',item.programs[0]?.id,'شو وضعي عندكم؟',false)
      }
      assert.match(follow.answer,item.label,item.key+'/follow-up '+follow.answer)
    }
    // Multi-program: selected program is the focus, others keep states.
    current=cases.find(item=>item.key==='multi')
    forceAccount=true;const priorReads=accountReads
    const widened=await ask('exams-appeals','شو وضعي بهالبرنامج؟','p3')
    assert.equal(widened.outcome,'clarify');assert.equal(accountReads,priorReads);assert.doesNotMatch(widened.answer,/برنامج النشاط المتعدد|برنامج التخرج المتعدد/)
    forceAccount=false;const selected=await ask('exams-appeals','شو وضعي بهالبرنامج؟','p3')
    assert.match(selected.answer,/البرنامج المختار.*برنامج الانتظار المتعدد.*منتظر إطلاق دفعة/)
    assert.doesNotMatch(selected.answer,/برنامج النشاط المتعدد|برنامج التخرج المتعدد/)
    // Record swap: answer follows the new record, old title disappears.
    current={...cases.find(item=>item.key==='graduate'),
      programs:[prog('p9','برنامج بعد التبديل المميز','active','AI_SELF_STUDY')]}
    const swapped=await ask('reception','شو وضعي عندكم؟','p9')
    assert.match(swapped.answer,/برنامج بعد التبديل المميز/)
    assert.doesNotMatch(swapped.answer,/برنامج التخرج المميز/)
    // Understanding/composer see verified role codes only; private
    // titles/names and program states never reach the provider.
    const payload=sent.join('\\n')
    assert.match(payload,/STUDENT/)
    assert.match(payload,/SUPERVISOR/)
    assert.match(payload,/ADMIN/)
    assert.doesNotMatch(payload,/GRADUATED|EXPIRED/)
    for(const item of cases){
      if(item.name) assert.doesNotMatch(payload,new RegExp(item.name),item.key)
      for(const program of item.programs)
        assert.doesNotMatch(payload,new RegExp(program.title),item.key)
    }
    assert.doesNotMatch(payload,/برنامج بعد التبديل المميز/)
  `], { cwd: process.cwd(), stderr: 'pipe' } )
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('supervisor agenda reads his roster at reception; provider names, placeholders and general certificate preamble never reach the asker', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let mode='supervisor', count=3, composeCalls=0
    const plans=[], sent=[]
    mock.module('@/lib/platform-agent',()=>({
      buildCampusPublicKnowledge:async()=>'CATALOG_GENERAL 0',
      buildPlatformAgentSystem:()=>'CATALOG_SYSTEM الشروط العامة لإصدار شهادة',
    }))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      sent.push(opts.system+'\\n'+opts.history[0].text)
      if(opts.system.includes('مخطط دلالي'))
        return JSON.stringify({tools:[{name:mode==='cert'?'certificates.status':'today.tasks'}],excluded:[]})
      composeCalls++
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      if(mode==='supervisor' && composeCalls===1)
        return 'أنت مسؤول عن الإشراف على ما يقارب 0 طالب اليوم: '+tokens.join(' ثم ')
      if(mode==='graduate' && composeCalls===1)
        return 'حالتك من سجلك: '+tokens.join(' ثم ')+' ابدأ من هنا: [رابط لم يظهر] (DeepSeek - تمت المعالجة بواسطة ذكاء اصطناعي سحابي)'
      return 'من سجلك مباشرة: '+tokens.join(' ثم ')
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const executor=async plan=>{
      plans.push(plan.tools.map(t=>t.name))
      const facts=[]
      if(plan.tools.some(t=>t.name==='today.tasks'))
        facts.push({type:'today_tasks',value:'عليك متابعة مجدولة اليوم',source:'official-today-record'})
      if(plan.tools.some(t=>t.name==='supervisor.students'))
        facts.push({type:'supervisor_students',value:'نطاق إشرافك: '+count+' طالب حالي',source:'official-supervision-record'})
      if(plan.tools.some(t=>t.name==='certificates.status'))
        facts.push({type:'certificate_status',value:'شهادة إتمام برنامج في «برنامج الخريج»: بحاجة إلى مراجعة رسمية قبل إتاحتها في سجلك',source:'official-certificate-record'})
      return facts
    }
    const supervisor=await composeCampusReply(
      {desk:'reception',question:'شو علي اليوم؟'},
      {desk:'reception',intent:'today',actions:[],answer:'جاهز'},undefined,
      {askerRole:'SUPERVISOR',askerIdentity:{role:'SUPERVISOR',programs:[]},toolExecutor:executor})
    assert.ok(plans[0].includes('supervisor.students'),JSON.stringify(plans))
    assert.equal(supervisor.source,'ai')
    assert.match(supervisor.answer,/3 طالب حالي/)
    assert.doesNotMatch(supervisor.answer,/ما يقارب|0 طالب/)
    count=5; composeCalls=0
    const swapped=await composeCampusReply(
      {desk:'reception',question:'شو علي اليوم؟'},
      {desk:'reception',intent:'today',actions:[],answer:'جاهز'},undefined,
      {askerRole:'SUPERVISOR',askerIdentity:{role:'SUPERVISOR',programs:[]},toolExecutor:executor})
    assert.match(swapped.answer,/5 طالب حالي/)
    assert.doesNotMatch(swapped.answer,/3 طالب حالي/)
    mode='graduate'; composeCalls=0
    const graduate=await composeCampusReply(
      {desk:'reception',question:'شو علي اليوم؟'},
      {desk:'reception',intent:'today',actions:[],answer:'جاهز'},undefined,
      {askerRole:'STUDENT',askerIdentity:{role:'STUDENT',programs:[{title:'برنامج الخريج',state:'GRADUATED'}]},toolExecutor:executor})
    assert.equal(graduate.source,'ai')
    assert.doesNotMatch(graduate.answer,/DeepSeek|رابط لم يظهر|\\[رابط/)
    mode='cert'; composeCalls=0; sent.length=0
    const cert=await composeCampusReply(
      {desk:'research',question:'شو حالة شهادتي؟'},
      {desk:'research',intent:'certificates',actions:[],answer:'جاهز'},undefined,
      {askerRole:'STUDENT',askerIdentity:{role:'STUDENT',programs:[{title:'برنامج الخريج',state:'GRADUATED'}]},toolExecutor:executor})
    assert.equal(cert.source,'ai')
    assert.match(cert.answer,/بحاجة إلى مراجعة رسمية/)
    assert.doesNotMatch(sent.join('\\n'),/CATALOG_GENERAL|CATALOG_SYSTEM/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('admin agenda at reception reads admin record and token-drop retry regroups verified facts, invented tokens still rejected', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let mode='admin', composeCalls=0
    const plans=[]
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      if(opts.system.includes('مخطط دلالي'))
        return JSON.stringify({tools:[{name:'today.tasks'}],excluded:[]})
      composeCalls++
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      if(mode==='invented') return 'جواب مخترع {{F99}}'
      // Live behaviour: with many slots the composer drops most tokens
      // on both attempts; only a regrouped short slot list survives.
      if(tokens.length>3) return 'عليك اليوم: '+tokens[0]
      return 'عليك اليوم من سجل الإدارة: '+tokens.join(' ثم ')
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const executor=async plan=>{
      plans.push(plan.tools.map(t=>t.name))
      const facts=[1,2,3,4,5].map(i=>({type:'today_task',value:'مهمة إدارة رقم '+i,source:'campus-today'}))
      if(plan.tools.some(t=>t.name==='admin.transactions'))
        facts.push({type:'admin_transactions',value:'طلبات إتمام معلقة في سجل الإدارة',source:'official-admin-record'})
      return facts
    }
    const out=await composeCampusReply(
      {desk:'reception',question:'شو علي اليوم؟'},
      {desk:'reception',intent:'today',actions:[],answer:'جاهز'},undefined,
      {askerRole:'ADMIN',askerIdentity:{role:'ADMIN',programs:[]},toolExecutor:executor})
    assert.ok(plans[0].includes('admin.transactions'),JSON.stringify(plans))
    assert.equal(out.source,'ai')
    for(const i of [1,2,3,4,5]) assert.match(out.answer,new RegExp('مهمة إدارة رقم '+i))
    assert.match(out.answer,/طلبات إتمام معلقة/)
    mode='invented'; composeCalls=0
    const invented=await composeCampusReply(
      {desk:'reception',question:'شو علي اليوم؟'},
      {desk:'reception',intent:'today',actions:[],answer:'جاهز'},undefined,
      {askerRole:'ADMIN',askerIdentity:{role:'ADMIN',programs:[]},toolExecutor:executor})
    assert.equal(invented.source,'records')
    assert.doesNotMatch(invented.answer,/جواب مخترع|F99/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('student remaining agenda, appeal eligibility and rejected director case read only his record', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let calls=0
    const sent=[]
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'CATALOG_MARKER منحة معلقة 100',buildPlatformAgentSystem:()=>'نظام CATALOG_MARKER'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++; sent.push(JSON.stringify({system:opts.system,history:opts.history}))
      if(calls===1) return JSON.stringify({tools:[{name:'scholarships.status'},{name:'admissions.status'}],excluded:[]})
      if(calls===3) return JSON.stringify({tools:[],excluded:[],clarification:'حدد الامتحان المقصود؟'})
      if(calls===5) return JSON.stringify({tools:[{name:'programs.catalog'},{name:'admissions.status'}],excluded:[]})
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'من سجلك: '+tokens.join(' ثم ')
    }}))
    const {composeCampusReply,examFactsToTypedFacts,directorCaseToTypedFacts}=await import('./src/lib/campus-agent')
    const plans=[]
    const executor=async plan=>{
      plans.push(plan.tools.map(t=>t.name))
      const facts=[]
      const has=n=>plan.tools.some(t=>t.name===n)
      if(has('today.tasks')) facts.push({type:'today_task',value:'واجب يستحق غدا',source:'campus-today'})
      if(has('assignments.list')) facts.push({type:'assignment_status',value:'واجب منتهي غير مسلم وواجب يحتاج تعديلا',source:'official-assignment-record'})
      if(has('lectures.schedule')) facts.push({type:'lecture_schedule',value:'محاضرة بعد ساعتين',source:'official-lecture-record'})
      if(has('program.progress')) facts.push({type:'program_progress',value:'مهلة الفصل بعد يومين',source:'official-study-record'})
      if(has('exams.appeal_eligibility')) facts.push({type:'appeal_eligibility',value:'وحدة منتهية مؤهلة لالتماس إعادة فتح وكيفية التقديم من بطاقتها',source:'official-exam-record'})
      if(has('reviews.status')) facts.push({type:'review_status',value:'التماس إعادة فتح مرفوض موثق',source:'official-review-record'})
      if(has('director.case')) facts.push({type:'director_case',value:'قضية رفض موثقة جاهزة لطلب مقابلة الدكتور محمد',source:'official-director-record'})
      if(has('scholarships.status')) facts.push({type:'scholarship_status',value:'منحة معلقة 100',source:'official-scholarship-record'})
      if(has('admissions.status')) facts.push({type:'admission_status',value:'تسجيل ودفع وبرنامج غير مفتوح',source:'official-admission-record'})
      if(has('programs.catalog')) facts.push({type:'catalog_program',value:'برنامج غير مفتوح',source:'official-catalog'})
      return facts
    }
    const identity={askerRole:'STUDENT',askerIdentity:{role:'STUDENT',programs:[{title:'برنامج المصفوفة',state:'active',studyMode:'AI_SELF_STUDY'}],selectedProgramTitle:'برنامج المصفوفة'},toolExecutor:executor}
    const agenda=await composeCampusReply({desk:'exams-appeals',question:'شو ضايل عليا؟'},
      {desk:'exams-appeals',intent:'general',actions:[],answer:'جاهز'},undefined,identity)
    assert.equal(agenda.source,'ai',agenda.answer)
    for(const term of ['طالب نشط','برنامج المصفوفة','واجب يستحق غدا','واجب منتهي','محاضرة بعد ساعتين','مهلة الفصل'])
      assert.match(agenda.answer,new RegExp(term))
    assert.doesNotMatch(agenda.answer,/منحة معلقة|تسجيل ودفع/)
    assert.ok(plans[0].includes('today.tasks')&&plans[0].includes('assignments.list')&&
      plans[0].includes('lectures.schedule')&&plans[0].includes('program.progress'),JSON.stringify(plans))
    assert.ok(!plans[0].includes('scholarships.status')&&!plans[0].includes('admissions.status'),JSON.stringify(plans))
    const appeal=await composeCampusReply({desk:'exams-appeals',question:'باقدر أقدم التماس وكيف؟'},
      {desk:'exams-appeals',intent:'appeal',actions:[],answer:'جاهز'},undefined,identity)
    assert.equal(appeal.source,'ai',appeal.answer)
    assert.match(appeal.answer,/وحدة منتهية مؤهلة/)
    assert.match(appeal.answer,/كيفية التقديم/)
    assert.doesNotMatch(appeal.answer,/حدد الامتحان/)
    assert.ok(plans[1].includes('exams.appeal_eligibility')&&plans[1].includes('reviews.status'),JSON.stringify(plans))
    const director=await composeCampusReply({desk:'exams-appeals',question:'إذا تم الرفض بدي أقدم للدكتور محمد'},
      {desk:'exams-appeals',intent:'general',actions:[],answer:'جاهز'},undefined,identity)
    assert.equal(director.source,'ai',director.answer)
    assert.match(director.answer,/التماس إعادة فتح مرفوض موثق/)
    assert.match(director.answer,/قضية رفض موثقة.*الدكتور محمد/)
    assert.doesNotMatch(director.answer,/برنامج غير مفتوح|تسجيل ودفع/)
    assert.ok(plans[2].includes('director.case')&&plans[2].includes('reviews.status'),JSON.stringify(plans))
    assert.ok(!plans[2].includes('programs.catalog')&&!plans[2].includes('admissions.status'),JSON.stringify(plans))
    assert.doesNotMatch(sent.join('\\n'),/CATALOG_MARKER|برنامج المصفوفة/)
    const exam=(id,title,actionHint)=>({examId:id,unitId:id,programId:'p',kind:'UNIT',semester:1,title,
      attempts:{completed:1,maximum:3,remaining:2},gradeReviewPending:false,status:'BLOCKED',blockedBy:'UNIT_WINDOW_ENDED',actionHint})
    const eligibility=examFactsToTypedFacts([
      exam('a','امتحان عادي',undefined),exam('b','امتحان الوحدة المنتهية','appeal'),exam('c','امتحان آخر',undefined),
    ],{tools:[{name:'exams.appeal_eligibility'}],excluded:[]})
    assert.equal(eligibility.length,1)
    assert.match(eligibility[0].value,/امتحان الوحدة المنتهية/)
    assert.match(eligibility[0].value,/التماس إعادة فتح.*اكتب سبب|اكتب سبب.*التماس إعادة فتح/)
    const directorFacts=directorCaseToTypedFacts({status:'ok',cases:[
      {type:'REOPEN_REJECTED',semester:1,decidedAt:'2026-12-20T08:00:00.000Z'}]},
      {tools:[{name:'director.case'}],excluded:[]})
    assert.match(directorFacts[0].value,/التماس إعادة فتح مرفوض.*الدكتور محمد/)
    assert.match(directorFacts[0].value,/يرفع توصية|توصية/)
    const noCase=directorCaseToTypedFacts({status:'ok',cases:[]},
      {tools:[{name:'director.case'}],excluded:[]})
    assert.match(noCase[0].value,/طلبك الأصلي أولًا/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('seq251 finance follow-up re-reads through understanding and staff invoice counts use role statistics', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let mode='student', financeCalls=0
    const programs=[{id:'p1',title:'برنامج أول',state:'active',applicantOnly:false},
      {id:'p2',title:'برنامج ثانٍ',state:'active',applicantOnly:false}]
    mock.module('next/server',()=>({NextRequest:Request,NextResponse:Response}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:true,faq:[]}),
      countCampus:async()=>{}}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async()=>{
      if(mode==='admin') return {context:{role:'ADMIN',admin:true,name:'مدير تجريبي',programs:[],
        staffFacts:{unpaid:'الفواتير غير المسددة 7'},cards:[]},
        reply:{desk:'administration',intent:'staff',actions:[],
          answer:'الفواتير غير المسددة 7'}}
      if(mode==='supervisor') return {context:{role:'SUPERVISOR',name:'مشرف تجريبي',programs:[],
        staffFacts:{finance:'الفواتير غير المسدّدة المرتبطة ببرامج طلابك المعيّنين 3'},cards:[]},
        reply:{desk:'finance-scholarships',intent:'staff',actions:[],
          answer:'الفواتير غير المسدّدة المرتبطة ببرامج طلابك المعيّنين 3'}}
      return {context:{role:'STUDENT',name:'طالب تجريبي',programs,cards:[]},
        reply:{desk:'finance-scholarships',intent:'unknown',actions:[],
          answer:'ما طابقت سؤالك مع خدمة محددة'}}
    }}))
    mock.module('@/lib/campus-context',()=>({readCampusContext:async()=>({
      role:'STUDENT',name:'طالب تجريبي',programs,cards:[]})}))
    mock.module('@/lib/campus-finance-facts',()=>({readCampusFinanceFacts:async programId=>{
      financeCalls++
      if(mode!=='student') return {status:'not_accessible'}
      const amountCents=programId==='p2'?46500:12300
      return {status:'ok',scope:'program',truncated:false,invoices:[
        {invoiceNo:'QA-'+programId,programId,purpose:'TUITION',paymentStatus:'UNPAID',
         proofStatus:null,amountCents,currency:'USD',refundStatus:null}]}
    }}))
    mock.module('@/lib/campus-installment-facts',()=>({readCampusInstallmentFacts:async()=>(
      mode==='student'?{status:'ok',scope:'program',truncated:false,requests:[]}
        :{status:'not_accessible'})}))
    mock.module('@/lib/campus-admin-facts',()=>({readCampusAdminFields:async(fields,scope)=>{
      assert.equal(mode,'admin');assert.equal(scope.actorId,'admin-qa')
      return {status:'ok',counts:Object.fromEntries(fields.map(f=>[f,7]))}},
      readCampusAdminFacts:async()=>({status:'ok',counts:{
      activeCampusVisitors:0,activeStudents:0,activeSupervisors:0,openPrograms:0,
      graduatedEnrollments:0,pendingAdmissions:0,documentsNeedReplacement:0,
      unassignedHumanAdmissions:0,collectingCohorts:0,submittedLearningPlans:0,
      unpaidInvoices:7,pendingPaymentProofs:0,verifiedWaiversPendingApproval:0,
      pendingRefundRequests:0,pendingInstallmentAppeals:0,pendingExtensionRequests:0,
      pendingReopenAppeals:0,pendingUnitGradeReviews:0,pendingFinalGradeReviews:0,
      activeThesisSubmissions:0,pendingResearchSubmissions:0,openCampusTickets:0,
      activeDirectorBookings:0,pendingDirectorRecommendations:0}})}))
    mock.module('@/lib/campus-supervisor-facts',()=>({readCampusSupervisorFields:async(fields,scope)=>{
      assert.equal(mode,'supervisor');assert.equal(scope.actorId,'supervisor-qa')
      return {status:'ok',counts:Object.fromEntries(fields.map(f=>[f,3]))}},
      campusSupervisorRosterMatches:async()=>true,
      readCampusSupervisorFacts:async()=>({
      status:'ok',scope:'account',summary:{currentStudents:1,currentEnrollments:1,
        graduatedEnrollments:0,expiredEnrollments:0,pendingAssignments:0,
        pendingUnitGradeReviews:0,pendingFinalGradeReviews:0,pendingReopenAppeals:0,
        pendingOfficeRequests:0,assignedTheses:0,upcomingLectures:0},
      students:[],theses:[],lectures:[],truncated:{students:false,theses:false,lectures:false}})}))
    mock.module('@/app/api/campus/today/route',()=>({GET:async()=>Response.json({
      accountId:'qa',checkedAt:new Date().toISOString(),tasks:[]})}))
    const sessionFor=()=>({id:mode+'-qa',role:mode==='admin'?'ADMIN':mode==='supervisor'?'SUPERVISOR':'STUDENT',
      status:'ACTIVE',email:mode+'@example.test',emailVerifiedAt:new Date()})
    mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>sessionFor(),getCurrentUser:async()=>sessionFor()}))
    mock.module('@/lib/campus-access',()=>({accessUser:async()=>sessionFor(),libraryAllowedForUser:async()=>true}))
    mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
      assert.ok(services.length>0)
      const role=user.role
      return {context:{role,admin:mode==='admin',name:'تجريبي',
          programs:mode==='student'?programs.map(program=>({...program,study:true,supervisor:null})):[],cards:[],staffFacts:{},grantStatus:'verified'},
        binding:{actorId:user.id,role,publicProgramIds:[],
          enrolled:mode==='student'?programs.map(program=>({programId:program.id,enrollmentId:'e-'+program.id})):[],
          admissions:mode==='student'?programs.map(program=>({programId:program.id,admissionId:'a-'+program.id})):[],
          certificates:[]},minimalBinding:true}}}))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      if(opts.system.includes('عقل فهم واحد')){
        const input=JSON.parse(opts.history[0].text)
        const decision=input.askerRole==='ADMIN'
          ?{service:'admin.transactions',field:'unpaidInvoices'}
          :input.askerRole==='SUPERVISOR'
          ?{service:'supervisor.students',field:'unpaidInvoices'}
          :{service:'finance.invoices'}
        return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({role:input.askerRole,selectedProgrammePresent:input.selectedProgrammePresent,previous:input.previous,decisions:[{index:1,text:input.question,polarity:'positive',
          owner:'self',confidence:0.95,...decision}]})
      }
      if(opts.system.includes('مخطط دلالي')) return 'نص غير قابل للتحليل'
      const frames=[...opts.history[0].text.matchAll(/(\\[\\[C[A-Za-z0-9]+:\\d+\\]\\])([\\s\\S]*?)(\\[\\[\\/C[A-Za-z0-9]+:\\d+\\]\\])/g)]
      if(frames.length) return frames.map(f=>f[1]+'\\nحسب السجل المصرّح: '+
        [...f[2].matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0]).join('؛ ')+'\\n'+f[3]).join('\\n')
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'حسب السجل المصرّح: '+tokens.join('؛ ')+'.'
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    const ask=async(body)=>{const res=await POST(new Request(
      'https://campus.invalid/api/campus/talk',{method:'POST',
        headers:{'content-type':'application/json'},body:JSON.stringify(body)}))
      assert.equal(res.status,200);return res.json()}
    const first=await ask({desk:'finance-scholarships',question:'ما حالة فواتيري؟',programId:'p1'})
    assert.match(first.answer,/123\\.00 USD/,first.answer)
    const follow=await ask({desk:'finance-scholarships',question:'طيب قديش؟',programId:'p1',
      previous:'ما حالة فواتيري؟',history:['ما حالة فواتيري؟']})
    assert.equal(follow.source,'ai')
    assert.match(follow.answer,/123\\.00 USD/,follow.answer)
    assert.doesNotMatch(follow.answer,/ما طابقت|غير متاحة/)
    const switched=await ask({desk:'finance-scholarships',question:'طيب قديش؟',programId:'p2',
      previous:'ما حالة فواتيري؟',history:['ما حالة فواتيري؟']})
    assert.match(switched.answer,/465\\.00 USD/,switched.answer)
    assert.doesNotMatch(switched.answer,/123\\.00/)
    mode='admin'; financeCalls=0
    const admin=await ask({desk:'administration',question:'كم فاتورة غير مسددة؟'})
    assert.match(admin.answer,/7 فاتورة غير مسددة/,admin.answer)
    assert.doesNotMatch(admin.answer,/غير متاحة|ما طابقت/)
    assert.equal(financeCalls,0)
    mode='supervisor'; financeCalls=0
    const supervisor=await ask({desk:'finance-scholarships',question:'كم فاتورة غير مسددة عند طلابي؟'})
    assert.match(supervisor.answer,/3 فاتورة غير مسددة مرتبطة بنطاق إشرافك/,supervisor.answer)
    assert.doesNotMatch(supervisor.answer,/غير متاحة|ما طابقت/)
    assert.equal(financeCalls,0)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('seq259 staff amount follow-up inherits the role invoice statistic through understanding', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    import {answerCampusQuestion} from './src/lib/campus-talk'
    let mode='admin', financeCalls=0, plannerNoise=false, supervisorAccessible=true
    const contexts={
      admin:{role:'ADMIN',admin:true,name:'مدير تجريبي',programs:[],cards:[],
        staffFacts:{unpaid:'الفواتير غير المسددة 7',finance:'المالية العامة متاحة'}},
      supervisor:{role:'SUPERVISOR',name:'مشرف تجريبي',programs:[],cards:[],
        staffFacts:{finance:'الفواتير غير المسدّدة المرتبطة ببرامج طلابك المعيّنين 3',
          students:'طلابك المعيّنون 1'}}}
    mock.module('next/server',()=>({NextRequest:Request,NextResponse:Response}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:true,faq:[]}),
      countCampus:async()=>{}}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(_req,query,previous)=>{
      const context=contexts[mode]
      return {context,reply:answerCampusQuestion(query,context,previous)}
    }}))
    mock.module('@/lib/campus-context',()=>({readCampusContext:async()=>contexts[mode]}))
    mock.module('@/lib/campus-finance-facts',()=>({readCampusFinanceFacts:async()=>{
      financeCalls++;return {status:'not_accessible'}}}))
    mock.module('@/lib/campus-installment-facts',()=>({readCampusInstallmentFacts:async()=>(
      {status:'not_accessible'})}))
    mock.module('@/lib/campus-admin-facts',()=>({readCampusAdminFields:async(fields,scope)=>{
      assert.equal(mode,'admin');assert.equal(scope.actorId,'admin-qa')
      const counts={unpaidInvoices:7,pendingAdmissions:0}
      return {status:'ok',counts:Object.fromEntries(fields.map(f=>[f,counts[f]]))}},
      readCampusAdminFacts:async()=>({status:'ok',counts:{
      activeCampusVisitors:0,activeStudents:0,activeSupervisors:0,openPrograms:0,
      graduatedEnrollments:0,pendingAdmissions:0,documentsNeedReplacement:0,
      unassignedHumanAdmissions:0,collectingCohorts:0,submittedLearningPlans:0,
      unpaidInvoices:7,pendingPaymentProofs:0,verifiedWaiversPendingApproval:0,
      pendingRefundRequests:0,pendingInstallmentAppeals:0,pendingExtensionRequests:0,
      pendingReopenAppeals:0,pendingUnitGradeReviews:0,pendingFinalGradeReviews:0,
      activeThesisSubmissions:0,pendingResearchSubmissions:0,openCampusTickets:0,
      activeDirectorBookings:0,pendingDirectorRecommendations:0}})}))
    mock.module('@/lib/campus-supervisor-facts',()=>({readCampusSupervisorFields:async(fields,scope)=>{
      assert.equal(mode,'supervisor');assert.equal(scope.actorId,'supervisor-qa')
      if(!supervisorAccessible)return {status:'not_accessible'}
      const counts={unpaidInvoices:3,currentStudents:1}
      return {status:'ok',counts:Object.fromEntries(fields.map(f=>[f,counts[f]]))}},
      campusSupervisorRosterMatches:async()=>supervisorAccessible,
      readCampusSupervisorFacts:async()=>!supervisorAccessible ? { status:'not_accessible' } : ({
      status:'ok',scope:'account',summary:{currentStudents:1,currentEnrollments:1,
        graduatedEnrollments:0,expiredEnrollments:0,pendingAssignments:0,
        pendingUnitGradeReviews:0,pendingFinalGradeReviews:0,pendingReopenAppeals:0,
        pendingOfficeRequests:0,assignedTheses:0,upcomingLectures:0},
      students:[{studentName:'QA_ROSTER_ONLY',programTitle:'QA_PROGRAM',studyState:'CURRENT',completedUnitsCount:4}],theses:[],lectures:[],truncated:{students:false,theses:false,lectures:false}})}))
    mock.module('@/app/api/campus/today/route',()=>({GET:async()=>Response.json({
      accountId:'qa',checkedAt:new Date().toISOString(),tasks:[]})}))
    const sessionFor=()=>({id:mode+'-qa',role:mode==='admin'?'ADMIN':'SUPERVISOR',
      status:'ACTIVE',email:mode+'@example.test',emailVerifiedAt:new Date()})
    mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>sessionFor(),getCurrentUser:async()=>sessionFor()}))
    mock.module('@/lib/campus-access',()=>({accessUser:async()=>sessionFor(),libraryAllowedForUser:async()=>true}))
    mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
      assert.ok(services.length>0)
      return {context:{...contexts[mode],grantStatus:'verified'},
        binding:{actorId:user.id,role:user.role,publicProgramIds:[],enrolled:[],admissions:[],certificates:[]},
        minimalBinding:true}}}))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      if(opts.system.includes('عقل فهم واحد')){
        const input=JSON.parse(opts.history[0].text),q=input.question
        const d=(text,service,field)=>({index:1,text,polarity:'positive',owner:'self',service,field,confidence:0.95})
        // A bare amount after a non-invoice topic is ambiguous to
        // understanding: clarify and inherit nothing.
        if(q==='طيب قديش؟'&&input.previous?.includes('المحاضرات'))
          return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({role:input.askerRole,selectedProgrammePresent:input.selectedProgrammePresent,previous:input.previous,decisions:[{index:1,text:q,polarity:'unknown',owner:'unknown',confidence:0.95}]})
        const decisions=input.askerRole==='ADMIN'
          ?q.includes('طلب التحاق بانتظار')
            ?[d('كم فاتورة غير مسددة','admin.transactions','unpaidInvoices'),
              d('كم طلب التحاق بانتظار المعالجة؟','admin.transactions','pendingAdmissions')]
            :[d(q,'admin.transactions','unpaidInvoices')]
          :q.includes('الطلاب المعيّنين إلي')
            ?[d(q.split('؟')[0]+'؟','supervisor.students','unpaidInvoices'),
              d(q.split('؟')[1].trim().replace(/^و/,'')+'؟','supervisor.students','currentStudents')]
            :[d(q,'supervisor.students','unpaidInvoices')]
        return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({role:input.askerRole,selectedProgrammePresent:input.selectedProgrammePresent,previous:input.previous,decisions})
      }
      if(opts.system.includes('مخطط دلالي')) return plannerNoise
        ? JSON.stringify({tools:[{name:'programs.catalog'},{name:'supervisor.students'}],excluded:[]})
        : 'نص غير قابل للتحليل'
      const frames=[...opts.history[0].text.matchAll(/(\\[\\[C[A-Za-z0-9]+:\\d+\\]\\])([\\s\\S]*?)(\\[\\[\\/C[A-Za-z0-9]+:\\d+\\]\\])/g)]
      if(frames.length) return frames.map(f=>f[1]+'\\nحسب السجل المصرّح: '+
        [...f[2].matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0]).join('؛ ')+'\\n'+f[3]).join('\\n')
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'حسب السجل المصرّح: '+tokens.join('؛ ')+'.'
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    const ask=async(body)=>{const res=await POST(new Request(
      'https://campus.invalid/api/campus/talk',{method:'POST',
        headers:{'content-type':'application/json'},body:JSON.stringify(body)}))
      assert.equal(res.status,200);return res.json()}
    const adminFirst=await ask({desk:'administration',question:'كم فاتورة غير مسددة؟'})
    assert.match(adminFirst.answer,/7 فاتورة غير مسددة/,adminFirst.answer)
    const adminFollow=await ask({desk:'administration',question:'طيب قديش؟',
      previous:'كم فاتورة غير مسددة؟',history:['كم فاتورة غير مسددة؟']})
    assert.match(adminFollow.answer,/7 فاتورة غير مسددة/,adminFollow.answer)
    assert.doesNotMatch(adminFollow.answer,/ما طابقت|غير متاحة/)
    plannerNoise=true
    const adminCompound=await ask({desk:'administration',question:'كم فاتورة غير مسددة وكم طلب التحاق بانتظار المعالجة؟'})
    plannerNoise=false
    mode='supervisor'
    const supFirst=await ask({desk:'finance-scholarships',question:'كم فاتورة غير مسددة عند طلابي؟'})
    assert.match(supFirst.answer,/3 فاتورة غير مسددة مرتبطة بنطاق إشرافك/,supFirst.answer)
    const supFollow=await ask({desk:'finance-scholarships',question:'طيب قديش؟',
      previous:'كم فاتورة غير مسددة عند طلابي؟',history:['كم فاتورة غير مسددة عند طلابي؟']})
    assert.match(supFollow.answer,/3 فاتورة غير مسددة مرتبطة بنطاق إشرافك/,supFollow.answer)
    assert.doesNotMatch(supFollow.answer,/ما طابقت|غير متاحة/)
    plannerNoise=true
    const supCount=await ask({desk:'advisor',question:'كم فاتورة غير مسددة عند طلابي بس؟'})
    const supNumericPair=await ask({desk:'advisor',question:'كم فاتورة غير مسددة عند طلابي؟ وكم عدد الطلاب المعيّنين إلي؟'})
    plannerNoise=false
    const supCompound=await ask({desk:'advisor',question:'كم فاتورة غير مسددة عند طلابي؟ ومين الطلاب المعيّنين إلي؟'})
    assert.equal(financeCalls,0)
    const tooBroad = [adminFirst,adminFollow,supFirst,supFollow,supCount]
      .map(({answer})=>answer).filter(answer=>/حاضر في المقر|طلب التحاق|إثبات دفع|QA_ROSTER_ONLY|أكمل 4|واجب للتصحيح/.test(answer))
    assert.deepEqual(tooBroad,[])
    assert.match(supCount.answer,/3 فاتورة غير مسددة مرتبطة بنطاق إشرافك/)
    assert.match(adminCompound.answer,/7 فاتورة غير مسددة/)
    assert.match(adminCompound.answer,/0 طلب التحاق/)
    assert.doesNotMatch(adminCompound.answer,/حاضر في المقر|إثبات دفع|تسجيل مكتمل|تعذّرت قراءة/)
    assert.match(supNumericPair.answer,/3 فاتورة غير مسددة مرتبطة بنطاق إشرافك/)
    assert.match(supNumericPair.answer,/ضمن إشرافك الحالي: 1 طالب بتسجيل جارٍ/)
    assert.doesNotMatch(supNumericPair.answer,/QA_ROSTER_ONLY|أكمل 4|واجب للتصحيح|تعذّرت قراءة/)
    assert.match(supCompound.answer,/3 فاتورة غير مسددة مرتبطة بنطاق إشرافك/)
    assert.match(supCompound.answer,/ضمن إشرافك الحالي: 1 طالب بتسجيل جارٍ/)
    assert.doesNotMatch(supCompound.answer,/QA_ROSTER_ONLY|أكمل 4/)
    supervisorAccessible=false
    const denied=await ask({desk:'advisor',question:'كم فاتورة غير مسددة عند طلابي؟'})
    assert.equal(denied.outcome,'denied')
    assert.match(denied.answer,/غير متاح/)
    assert.doesNotMatch(denied.answer,/طلابك المعيّنين 3|QA_ROSTER_ONLY/)
    supervisorAccessible=true
    // Topic switch: a bare amount after a non-invoice topic inherits nothing.
    mode='admin'
    const adminSwitched=await ask({desk:'administration',question:'طيب قديش؟',
      previous:'ما حالة المحاضرات اليوم؟',history:['ما حالة المحاضرات اليوم؟']})
    assert.doesNotMatch(adminSwitched.answer,/7 فاتورة غير مسددة/,adminSwitched.answer)
    mode='supervisor'
    const supSwitched=await ask({desk:'finance-scholarships',question:'طيب قديش؟',
      previous:'ما حالة المحاضرات اليوم؟',history:['ما حالة المحاضرات اليوم؟']})
    assert.doesNotMatch(supSwitched.answer,/3 فاتورة غير مسددة مرتبطة بنطاق إشرافك/,supSwitched.answer)
    assert.equal(financeCalls,0)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('final audit: personal tuition balance is finance, never catalogue register', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    import {answerCampusQuestion} from './src/lib/campus-talk'
    const programs=[{id:'p1',title:'برنامج مكرر',state:'active',applicantOnly:false},
      {id:'p2',title:'برنامج مكرر',state:'active',applicantOnly:false}]
    const planCard=programId=>({desk:'finance-scholarships',label:'خطة الرسوم والتقسيط',
      title:'برنامج مكرر',href:'/dashboard?tab=payments',programId,
      detail:'المتبقي '+(programId==='p2'?'465.00':'590.00')+' USD'})
    const context={role:'STUDENT',name:'طالب تجريبي',programs,cards:[planCard('p1'),
      {desk:'admissions-officer',label:'فتح طلب الالتحاق',title:'برنامج مكرر',
       detail:'رسوم منشورة 1000',href:'/apply?program=p1',programId:'p1'}]}
    mock.module('next/server',()=>({NextRequest:Request,NextResponse:Response}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:true,faq:[]}),
      countCampus:async()=>{}}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(_req,query,previous)=>
      ({context,reply:answerCampusQuestion(query,context,previous)})}))
    mock.module('@/lib/campus-context',()=>({readCampusContext:async programId=>({
      role:'STUDENT',name:'طالب تجريبي',programs,cards:[planCard(programId||'p1')]})}))
    mock.module('@/lib/campus-finance-facts',()=>({readCampusFinanceFacts:async programId=>({
      status:'ok',scope:'program',truncated:false,invoices:programId==='p2'?[]:[
        {invoiceNo:'QA-A113',programId:'p1',purpose:'TUITION',paymentStatus:'UNPAID',
         proofStatus:null,amountCents:12300,currency:'USD',refundStatus:null}]})}))
    mock.module('@/lib/campus-installment-facts',()=>({readCampusInstallmentFacts:async()=>(
      {status:'ok',scope:'program',truncated:false,requests:[]})}))
    mock.module('@/app/api/campus/today/route',()=>({GET:async()=>Response.json({
      accountId:'qa',checkedAt:new Date().toISOString(),tasks:[]})}))
    const sessionUser={id:'student-qa',role:'STUDENT',status:'ACTIVE',email:'student@example.test',emailVerifiedAt:new Date()}
    mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>sessionUser,getCurrentUser:async()=>sessionUser}))
    mock.module('@/lib/campus-access',()=>({accessUser:async()=>sessionUser,libraryAllowedForUser:async()=>true}))
    mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
      assert.equal(user.id,'student-qa');assert.ok(services.length>0)
      return {context:{...context,programs:programs.map(program=>({...program,study:true,supervisor:null})),
          staffFacts:{},grantStatus:'verified'},
        binding:{actorId:'student-qa',role:'STUDENT',publicProgramIds:[],
          enrolled:programs.map(program=>({programId:program.id,enrollmentId:'e-'+program.id})),
          admissions:programs.map(program=>({programId:program.id,admissionId:'a-'+program.id})),
          certificates:[]},minimalBinding:true}}}))
    mock.module('@/lib/tuition-installments',()=>({getAdmissionTuitionPlan:async(id,bound)=>{
      assert.equal(bound.scope.programId,id==='a-p2'?'p2':'p1')
      return {admissionId:id,program:'برنامج مكرر',paidTuition:0,totalTuition:1000,
        remainingTuition:id==='a-p2'?'465.00':'590.00'}}}))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      if(opts.system.includes('عقل فهم واحد')){
        const input=JSON.parse(opts.history[0].text),q=input.question
        const d=(text,service,polarity='positive')=>({index:1,text,polarity,owner:'self',service,...(service==='today.tasks'?{scope:'account'}:{}),confidence:0.95})
        const decisions=q.includes('بلا أقساط')
          ?[d('كم قيمة فاتورتي','finance.invoices'),d('بلا أقساط','finance.installments','negative')]
          :q.includes('بدون التقسيط')
          ?[d('كم فاتورتي','finance.invoices'),d('بدون التقسيط','finance.installments','negative')]
          :q.includes('دفعت الرسوم')?[d(q,'finance.invoices')]
          :[d(q,'finance.installments')]
        return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({role:input.askerRole,selectedProgrammePresent:input.selectedProgrammePresent,previous:input.previous,decisions})
      }
      if(opts.system.includes('مخطط دلالي')) return 'نص غير قابل للتحليل'
      const frames=[...opts.history[0].text.matchAll(/(\\[\\[C[A-Za-z0-9]+:\\d+\\]\\])([\\s\\S]*?)(\\[\\[\\/C[A-Za-z0-9]+:\\d+\\]\\])/g)]
      if(frames.length) return frames.map(f=>f[1]+'\\nحسب السجل المصرّح: '+
        [...f[2].matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0]).join('؛ ')+'\\n'+f[3]).join('\\n')
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'حسب السجل المصرّح: '+tokens.join('؛ ')+'.'
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    const ask=async body=>{const res=await POST(new Request(
      'https://campus.invalid/api/campus/talk',{method:'POST',
        headers:{'content-type':'application/json'},body:JSON.stringify(body)}))
      assert.equal(res.status,200);return res.json()}
    for(const question of ['كم باقي من خطة الرسوم؟','كم باقي علي من الرسوم؟']){
      const reply=await ask({desk:'finance-scholarships',question,programId:'p1'})
      assert.match(reply.answer,/590\\.00/,question+' :: '+reply.answer)
      assert.doesNotMatch(reply.answer,/اكتب اسم البرنامج|رسومه المنشورة/,question)
    }
    const paid=await ask({desk:'finance-scholarships',question:'دفعت الرسوم ولا لسا؟',programId:'p1'})
    assert.match(paid.answer,/غير مدفوعة/,paid.answer)
    assert.doesNotMatch(paid.answer,/590\\.00|رسومه المنشورة/,paid.answer)
    const switched=await ask({desk:'finance-scholarships',
      question:'كم باقي من خطة الرسوم؟',programId:'p2'})
    assert.match(switched.answer,/465\\.00/,switched.answer)
    assert.doesNotMatch(switched.answer,/590\\.00/)
    for(const question of ['كم قيمة فاتورتي بلا أقساط؟','كم فاتورتي بدون التقسيط؟']){
      const reply=await ask({desk:'finance-scholarships',question,programId:'p1'})
      assert.match(reply.answer,/123\\.00/,question+' :: '+reply.answer)
      assert.doesNotMatch(reply.answer,/590\\.00|المتبقي من خطة/,question+' :: '+reply.answer)
    }
    // Published catalogue fees for a named programme stay catalogue.
    const catalogue=answerCampusQuestion(
      {desk:'admissions-officer',question:'كم رسوم برنامج مكرر؟',programId:'p1'},context)
    assert.equal(catalogue.intent,'register')
    assert.match(catalogue.answer,/رسوم منشورة 1000/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('server-first exam operations retain exact target and independently expose an unresolved target',()=>{
  const p=Bun.spawnSync([process.execPath,'-e',String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let calls=0
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>''}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++;assert.doesNotMatch(opts.system,/مخطط دلالي|e1|e2/)
      assert.doesNotMatch(opts.history[0].text,/e1|e2|يلزم تحديد اسم الامتحان/)
      const tokens=[...opts.history[0].text.matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0])
      return 'حسب السجل: '+tokens.join('؛ ')
    }}))
    const {composeCampusReply,examFactsToTypedFacts}=await import('./src/lib/campus-agent')
    const fact=(examId,title,remaining)=>({examId,unitId:'u-'+examId,programId:'p',kind:'UNIT',semester:1,title,
      attempts:{completed:3-remaining,maximum:3,remaining},gradeReviewPending:false,status:'AVAILABLE',actionHint:'start'})
    const current=[fact('e1','امتحان أ',2),fact('e2','امتحان ب',1)]
    const plan={tools:[{name:'exams.attempts',ordinal:1},{name:'exams.attempts',ordinal:2}],excluded:[]}
    const targets=[{tool:plan.tools[0],status:'ok',facts:[current[0]]},{tool:plan.tools[1],status:'needs_target',facts:[]}]
    const result=await composeCampusReply({desk:'exams-appeals',question:'كم محاولة بقيت للأول والثاني؟'},
      {desk:'exams-appeals',intent:'attempts',answer:'',actions:[]},undefined,{serverFirst:true,askerRole:'STUDENT',toolExecutor:async actual=>{
        assert.deepEqual(actual.tools,plan.tools)
        const facts=examFactsToTypedFacts(current,actual,targets)
        assert.deepEqual(facts.map(f=>f.tool),plan.tools)
        assert.equal(facts[1].outcome,'clarify')
        return facts
      }})
    assert.equal(calls,1);assert.equal(result.source,'ai');assert.match(result.answer,/امتحان أ.*المتبقي 2 من 3/)
    assert.doesNotMatch(result.answer,/امتحان ب/)
    assert.deepEqual(result.parts?.map(part=>part.outcome),['answer','clarify'])
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(p.exitCode)throw new Error(p.stderr.toString())
  expect(p.exitCode).toBe(0)
})

import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Run mocks in a separate runtime. A mocked session or client must not
// outlive this suite and influence another route's security assertions.
describe('campus context isolation', () => {
  test('public catalogue, verified ownership and supervisor projection', () => {
    const result = Bun.spawnSync([process.execPath, '-e', `
      import { mock } from 'bun:test'
      import assert from 'node:assert/strict'
      const student = { id:'s1', name:'Student', role:'STUDENT', status:'ACTIVE', email:'s1@test', emailVerifiedAt:new Date() }
      let actor = null
      let grants = false
      let seatTaken = 1
      let seatReadFailed = false
      let researchRequired = true
      let archive = null
      let newerOpen = 0
      let includeFinanceFixtures = false
      let manyUnpaid = false
      let manyInstallments = false
      let manyExtensions = false
      let nullProgramInstallment = false
      let busyPrograms = false, studyMode=null, waitingEnrollment=false
      const lecturesRead = [], assessmentsRead = []
      const app = { id:'a1',programRef:{slug:'course',category:'DIPLOMA'}, program:'Course', programId:'p1', status:'SUPERVISOR_ASSIGNED', supervisionMode:'HUMAN',
        supervisor:{name:'Advisor',status:'ACTIVE',role:'SUPERVISOR'} }
      let applications = [app]
      const fields = {id:'p1',titleAr:'Course',slug:'course',price:500,category:'DIPLOMA',admissionRules:{secret:'hidden'}}
      const db = {
        program:{ findMany:async q => {
          assert.deepEqual(q.where,{active:true,registrationStatus:'OPEN'})
          return [fields,{...fields,slug:'qa-full-journey-test'},{...fields,slug:'research'}]
        }},
        scholarshipDefinition:{findMany: async q => {
          assert.equal(q.where.active,true)
          assert.equal(q.where.accreditationTypes.isEmpty,true)
          return [{id:'g1',title:'Grant',scope:'PROGRAM',coverage:'TUITION',valueMode:'PERCENT',value:2500,
            reason:'private fixture',programs:[{programId:'p1', seats:2},{programId:'other',seats:2}]}]
        }},
        admissionApplication:{findMany:async q=>{assert.deepEqual(q.where,{userId:'s1',email:'s1@test'}); return applications}},
        enrollment:{findUnique:async()=>null,findMany:async q=>{assert.equal(q.where.userId,'s1'); return [{id:'en1',programId:'p1',studyMode,program:{titleAr:'Course'},status:waitingEnrollment?'WAITING_HUMAN_COHORT':archive==='GRADUATED'?'CERTIFIED':'ACTIVE',cohortMemberships:[]}, ...(busyPrograms ? [{id:'en2',programId:'p2',program:{titleAr:'Course B'},status:'ACTIVE',cohortMemberships:[]}] : [])]}},
        enrollmentSemesterState:{findMany:async q=>{
          assert.deepEqual(q.where,{semester:2,enrollmentId:{in:busyPrograms?['en1','en2']:['en1']}})
          return [{enrollmentId:'en1',status:'OPEN'},{enrollmentId:'other',status:'OPEN'}]
        }},
        thesisSubmission:{findMany:async q=>{
          assert.equal(q.where.userId,'s1')
          assert.deepEqual(q.where.admissionId.in,busyPrograms?['a1','a2']:q.where.admissionId.in.includes('a4')?['a1','a4']:['a1'])
          assert.equal(q.select.defenseMeetingUrl,undefined)
          return [{admissionId:'a1',status:'NEEDS_REVISION',defenseMeetingUrl:'hidden'},{admissionId:'a8',status:'other'}]
        }},
        certificate:{findMany:async q=>{
          assert.deepEqual(q.where.OR, [{userId:'s1'},{userId:null,admission:{is:{userId:'s1'}}},{userId:null,enrollment:{is:{userId:'s1',status:'COMPLETED'}}}])
          assert.equal(q.where.revokedAt,null)
          assert.equal(q.select.qrToken,undefined)
          return includeFinanceFixtures ? [
            {id:'hold',userId:'s1',type:'PROGRAM_COMPLETION',program:'Held',enrollmentId:'en3',enrollment:{userId:'s1',programId:'p3'}},
            {id:'pending',type:'PROGRAM_COMPLETION',userId:'s1',program:'Blocked award',enrollmentId:'en1',enrollment:{userId:'s1',programId:'p1'}},
            {id:'p2',userId:'s1',program:'Award B',enrollmentId:'en2',enrollment:{userId:'s1',programId:'p2'}},
            {id:'p1',userId:'s1',program:'Award A',enrollmentId:'en1',enrollment:{userId:'s1',programId:'p1'}},
            {id:'foreign',userId:'other',program:'Foreign award',enrollmentId:'en1',enrollment:{userId:'s1',programId:'p1'}},
            {id:'conflict',userId:'s1',program:'Conflict award',admissionId:'a1',enrollmentId:'en2',enrollment:{userId:'s1',programId:'p2'}},
            {id:'ambiguous',userId:'s1',program:'Standalone award'},
            {id:'legacy',userId:'s1',legacy:true,type:'PROGRAM_COMPLETION',program:'Older completion',serial:'QA-1'},
          ] : []
        }},
        payment:{findMany:async q=>{
          assert.equal(q.take,21)
          assert.equal(q.where.refundClaim,undefined)
          if(q.where.status.in.includes('PAID')){
            assert.deepEqual(q.where.status.in,['PAID','WAIVED'])
            assert.equal(q.where.AND[0].userId,'s1')
            return includeFinanceFixtures ? Array.from({length:21},(_,i)=>({invoiceNo:'new'+i,status:'PAID',admissionId:'a1',currency:'USD',amountCents:100,...(i===0?{refundClaim:{amountCents:4000,currency:'USD',refundRequest:{status:'REQUESTED',dueCents:10000,currency:'USD',dueBy:new Date('2099-01-01')}}}:i===1?{refundClaim:{refundRequest:{status:'REJECTED',dueCents:7000,currency:'USD'}}}:i===2?{refundClaim:{amountCents:6000,currency:'USD',refundRequest:{status:'PAID',dueCents:10000,currency:'USD'}}}:{})})).slice(0,q.take) : []
          }
          assert.deepEqual(q.where.status.in,['UNPAID','PENDING'])
          if(manyUnpaid) return Array.from({length:21},(_,i)=>({invoiceNo:'open'+i,status:'UNPAID',admissionId:'a1',currency:'USD',amountCents:100})).slice(0,q.take)
          assert.equal(q.where.AND[0].userId,'s1')
          if(newerOpen){
            const a=q.where.AND[3]?.OR[1].admission.is
            const e=q.where.AND[4]?.OR[1].enrollment.is
            assert.deepEqual(a,{userId:'s1',email:'s1@test',programId:'p1'})
            assert.deepEqual(e,{userId:'s1',programId:'p1'})
            const bills=[...Array.from({length:newerOpen},()=>({invoiceNo:'other-program',admissionId:'a2'})),
              {invoiceNo:'older-A',admissionId:'a1'}]
            return bills.filter(b=>applications.find(x=>x.id===b.admissionId)?.programId===a.programId)
              .slice(0,q.take).map(b=>({...b,status:'UNPAID',amountCents:100,currency:'USD'}))
          }
          return [{invoiceNo:'I&1',status:'UNPAID',amountCents:235,currency:'USD',admissionId:'a1',privateNote:'hidden'},
            {invoiceNo:'other',admissionId:'a3'},
            ...(includeFinanceFixtures ? [
              {invoiceNo:'direct',amountCents:3900,currency:'USD',enrollmentId:'en2',enrollment:{userId:'s1',programId:'p2',program:{titleAr:'Course B'}}},
              {invoiceNo:'open-600',status:'PENDING',purpose:'TUITION',amountCents:60000,currency:'USD',admissionId:'a1',proofs:[{status:'PENDING'}]},
              {invoiceNo:'foreign',amountCents:5500,currency:'USD',enrollmentId:'en3',enrollment:{userId:'other',programId:'p1'}},
              {invoiceNo:'conflict',amountCents:4500,currency:'USD',admissionId:'a1',enrollmentId:'en2',enrollment:{userId:'s1',programId:'p2'}},
            ] : [])]
        }},
        lectureSession:{findMany:async q=>{
          assert.equal(q.where.series.userId,'s1')
          if (!busyPrograms) assert.deepEqual(q.where.series.ids,['p1'])
          assert.equal(q.select.meetingUrl,undefined)
          assert.equal(q.select.meetingPasscode,undefined)
          if (!busyPrograms) return []
          lecturesRead.push(q.where.series.ids)
          const timetable = [...Array.from({length:12},(_,i)=>({title:'Lecture A'+i,series:{programId:'p1'}})),{title:'Lecture B',series:{programId:'p2'}}]
          const startsAt=new Date('2099-01-01'), endsAt=new Date('2099-01-02')
          return timetable.filter(r=>q.where.series.ids.includes(r.series.programId)).slice(0,q.take).map(r=>({...r,startsAt,endsAt}))
        }},
        supervisorAssessment:{findMany:async q=>{
          assert.equal(q.where.studentId,'s1')
          assert.equal(q.select.attempts.where.studentId,'s1')
          assert.equal(q.select.questions,undefined)
          if (!busyPrograms) return []
          assessmentsRead.push(q.where.admissionId.in)
          const assessments = [...Array.from({length:12},(_,i)=>({title:'Assessment A'+i,admissionId:'a1'})),{title:'Assessment B',admissionId:'a2'}]
          return assessments.filter(r=>q.where.admissionId.in.includes(r.admissionId)).slice(0,q.take).map(r=>({...r,attempts:[]}))
        }},
        reopenAppeal:{findMany:()=>{ if(!manyInstallments) throw Error('not mocked'); return Promise.resolve([]) }},
        programExtensionRequest:{findMany:async q=>{assert.equal(q.where.userId,'s1'); const rows=manyExtensions?Array.from({length:6},(_,i)=>({enrollmentId:'en1',programId:'p1',semester:null,status:'PENDING',requestedDays:30+i,grantedDays:null,validUntil:null,adminNote:null})):[{enrollmentId:'en1',programId:'p1',semester:null,status:'PENDING',requestedDays:30,grantedDays:20,validUntil:new Date('2027-01-15T12:00:00Z'),adminNote:null}]; return rows.slice(0,q.take)}},
        tuitionInstallmentAppeal:{findMany:async q=>{
          assert.equal(q.take,6)
          if(nullProgramInstallment){
            const rows=[{admissionId:'a1',programId:null,status:'PENDING',requestedInitialAmount:80,approvedInitialAmount:null,proposedSchedule:null},
              {admissionId:'a1',programId:'p2',status:'PENDING',requestedInitialAmount:90,approvedInitialAmount:null,proposedSchedule:null}]
            if(JSON.stringify(q.where).includes('"programId":null')) return rows
            if(q.where.programId) return rows.filter(r=>r.programId===q.where.programId)
            return rows
          }
          if(!manyInstallments) return []
          return Array.from({length:6},(_,i)=>({admissionId:'a1',programId:'p1',status:i?'REJECTED':'APPROVED',requestedInitialAmount:100,approvedInitialAmount:i?null:100,proposedSchedule:null})).slice(0,q.take)
        }},
      }
      mock.module('@/lib/certificate-eligibility',()=>({evaluateCertificateRecordEligibility:async cert=>({ok:!['pending','hold'].includes(cert.id),error:'رسوم غير موثقة'})}))
      mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor?.status==='ACTIVE'?actor:null,getSessionUserForStatus:async()=>actor}))
      mock.module('@/lib/db',()=>({db}))
      mock.module('@/lib/student-record-ownership',()=>({
        isVerifiedStudent:u=>u.role==='STUDENT' && !!u.emailVerifiedAt,
        studentAdmissionOwnershipWhere:u=>({userId:u.id,email:u.email}),
        studentPaymentOwnershipWhere:u=>({userId:u.id})
      }))
      mock.module('@/lib/trainer-portal-scope',()=>({excludeTrainerPayments:{}}))
      mock.module('@/lib/program-tracks',()=>({isGenericAllSpecializationsProgram:()=>false}))
      mock.module('@/lib/academic-research',()=>({ACADEMIC_RESEARCHER_SLUG:'research',isAcademicResearchIntakeOpen:()=>false}))
      mock.module('@/lib/lectures/config',()=>({isLecturesEnabledForProgram:()=>true}))
      mock.module('@/lib/lectures/cohort-audience',()=>({studentLectureAudience:(userId,ids)=>({userId,ids})}))
      mock.module('@/lib/assessment-attempt-policy',()=>({getAssessmentMaxAttempts:()=>3,buildAssessmentPolicy:()=>({})}))
      mock.module('@/lib/scholarship-waitlist',()=>({scholarshipOrganizationEnabled:()=>grants, countOccupiedSeats:async ()=>{if(seatReadFailed) throw Error('private failure'); return seatTaken}}))
      mock.module('@/lib/rules-snapshot',()=>({readEnrollmentSnapshot:async()=>({}),graduationResearchRequirement:()=>researchRequired}))
      mock.module('@/lib/service-flows',()=>({getServiceFlow:()=>null,getServiceDocumentOptions:()=>[],getDefaultRequiredServiceDocumentTypes:()=>[]}))
      mock.module('@/lib/progression',()=>({progressionGate:async (_,e)=>{assert.equal(e.id,'en1'); return {open:false,reasons:['approval pending']}}}))
      mock.module('@/lib/supervisor-appeal-scope',()=>({supervisorAppealScope:async()=>null}))
      mock.module('@/lib/supervisor-scope',()=>({supervisorStudentIds:async actor=>{
        assert.equal(actor.role,'SUPERVISOR')
        return ['assigned-student']
      }}))
      const {readCampusContext} = await import('./src/lib/campus-context.ts')
      actor={...student,role:'VISITOR'}
      let binding
      const signedVisitor=await readCampusContext(undefined,false,false,'',false,undefined,undefined,b=>binding=b)
      assert.equal(signedVisitor.role,'VISITOR')
      assert.equal(binding.actorId,'s1');assert.equal(binding.role,'VISITOR')
      assert.deepEqual(binding.enrolled,[]);assert.deepEqual(binding.admissions,[])
      assert.equal(Object.hasOwn(signedVisitor,'actorId'),false)
      assert.equal(signedVisitor.name,student.name)
      assert.equal(signedVisitor.programs.length,0)
      actor={...student,role:'VISITOR',emailVerifiedAt:null}
      assert.equal((await readCampusContext()).role,'UNVERIFIED')
      for(const visitor of [null,{...student,role:'SUPERVISOR'},{...student,emailVerifiedAt:null},{...student,status:'DISABLED'}]){
        actor=visitor
        const view=await readCampusContext()
        assert.equal(view.name,visitor?.name??null)
        assert.equal(view.role,!visitor?'GUEST':visitor.status==='DISABLED'?'DISABLED':visitor.role==='SUPERVISOR'?'SUPERVISOR':'UNVERIFIED')
        if(visitor?.role==='SUPERVISOR') assert.match(view.staffSummary,/تسجيلات جارية 0 .*المعلقة 0$/)
        assert.ok(!JSON.stringify(view).includes('assigned-student'))
        assert.equal(view.grantStatus,'disabled')
        assert.equal(view.programs.length,0)
        assert.equal(view.cards.length,2)
        assert.ok(view.cards.some(c=>c.label==='أنماط الدراسة والدفعة'))
        assert.equal(view.cards[0].href,'/apply?program=p1')
        assert.ok(view.cards[0].detail.includes('الوثائق المطلوبة'))
        assert.ok(!JSON.stringify(view).includes('hidden'))
      }
      // Only a door hint. The Director booking service independently checks each case.
      actor={...student,role:'SUPERVISOR'}
      process.env.VERCEL_ENV='preview'
      process.env.AACT_CAMPUS_DIRECTOR_QA='true'
      process.env.AACT_CAMPUS_DIRECTOR_ACADEMIC_QA='false'
      assert.equal((await readCampusContext()).supervisorDirectorAccess,false)
      process.env.AACT_CAMPUS_DIRECTOR_ACADEMIC_QA='true'
      assert.equal((await readCampusContext()).supervisorDirectorAccess,true)
      actor={...actor,emailVerifiedAt:null}
      assert.equal((await readCampusContext()).supervisorDirectorAccess,false)
      actor={...student,role:'VISITOR'}
      assert.equal((await readCampusContext()).supervisorDirectorAccess,undefined)
      actor={...student,role:'SUPERVISOR'}
      process.env.VERCEL_ENV='production'
      assert.equal((await readCampusContext()).supervisorDirectorAccess,false)
      actor=student
      includeFinanceFixtures = true
      const scoped = await readCampusContext(undefined,false,false,'',false,undefined,undefined,b=>binding=b)
      assert.equal(binding.actorId,'s1');assert.equal(binding.role,'STUDENT')
      assert.deepEqual(binding.enrolled,[{programId:'p1',enrollmentId:'en1'}])
      assert.deepEqual(binding.admissions,[{programId:'p1',admissionId:'a1'}])
      assert.ok(binding.publicProgramIds.includes('p1'))
      assert.equal(Object.hasOwn(scoped,'actorId'),false);assert.equal(Object.hasOwn(scoped,'enrolled'),false)
      assert.equal(scoped.cards.filter(c=>c.label==='سجل المدفوعات').length,20)
      assert.ok(scoped.cards.find(c=>c.title==='فاتورة new0')?.detail.includes('طلب الاسترداد قيد مراجعة الإدارة ولم يُصرف بعد · حصة هذه الفاتورة 40.00 USD'), scoped.cards.find(c=>c.title==='فاتورة new0')?.detail)
      assert.ok(scoped.cards.find(c=>c.title==='فاتورة new1')?.detail.includes('رُفض طلب الاسترداد وبقي الإيصال قائمًا'), scoped.cards.find(c=>c.title==='فاتورة new1')?.detail)
      assert.ok(scoped.cards.find(c=>c.title==='فاتورة new2')?.detail.includes('صُرف الاسترداد · حصة هذه الفاتورة 60.00 USD'), scoped.cards.find(c=>c.title==='فاتورة new2')?.detail)
      assert.ok(!scoped.cards.find(c=>c.title==='فاتورة new2')?.detail.includes('100.00'))
      assert.ok(scoped.cards.some(c=>c.label==='حالة طلب التجديد أو التمديد' && c.detail.includes('قيد مراجعة الإدارة') && c.detail.includes('30 يومًا') && c.detail.includes('المدة المعتمدة 20 يومًا') && c.detail.includes('سارٍ حتى '+new Intl.DateTimeFormat('ar',{dateStyle:'medium',timeZone:'Asia/Gaza'}).format(new Date('2027-01-15T12:00:00Z')))))
      assert.ok(scoped.cards.some(c=>c.title==='فواتير مدفوعة أو معفاة أقدم غير معروضة هنا'))
      assert.ok(!scoped.cards.some(c=>c.title==='فواتير غير مدفوعة أقدم غير معروضة هنا'))
      assert.equal(scoped.cards.find(c=>c.label==='مراجعة الفاتورة')?.title,'فاتورة I&1')
      const pending=scoped.cards.filter(c=>c.label==='مراجعة استحقاق الشهادة')
      assert.deepEqual(pending.map(c=>c.title),['Held'])
      assert.ok(pending[0].detail.includes('رسوم غير موثقة'))
      const awards = scoped.cards.filter(c=>c.label==='فتح الشهادات')
      assert.deepEqual(awards.map(c=>[c.title,c.programId]),[['Award B','p2'],['Award A','p1'],['Standalone award',undefined]])
      assert.deepEqual(scoped.cards.filter(c=>c.completionId).map(c=>[c.completionId,c.title]),[['legacy','Older completion']])
      const bill = scoped.cards.find(c=>c.title==='فاتورة direct')
      assert.equal(bill?.programId,'p2')
      assert.equal(bill?.detail,'Course B · الإجمالي 39.00 USD · المدفوع 0.00 USD · المتبقي 0.00 USD')
      assert.ok(!scoped.cards.some(c=>c.title==='فاتورة foreign'||c.title==='فاتورة conflict'))
      const open600 = scoped.cards.find(c=>c.title==='فاتورة open-600')
      assert.equal(open600?.label,'مراجعة الفاتورة')
      assert.equal(open600?.href,'/dashboard?tab=payments&invoice=open-600')
      assert.ok(open600?.detail.includes('المتبقي 600.00 USD'))
      assert.ok(open600?.detail.includes('إثبات الدفع قيد مراجعة الإدارة'))
      includeFinanceFixtures = false
      manyUnpaid = true
      const overflow = await readCampusContext()
      assert.equal(overflow.cards.filter(c=>c.label==='مراجعة الفاتورة').length,20)
      assert.ok(overflow.cards.some(c=>c.title==='فواتير غير مدفوعة أقدم غير معروضة هنا'))
      manyUnpaid = false
      // One admission, both an older unpaid invoice beyond the cap and an
      // older installment decision beyond its cap: the two overflow cards
      // must stay separate, and the installment destination must be named
      // for what it shows (the current tuition plan), not a full record.
      manyUnpaid = true
      manyInstallments = true
      const separated = await readCampusContext()
      const invoiceOverflow = separated.cards.find(c=>c.title==='فواتير غير مدفوعة أقدم غير معروضة هنا')
      const installmentOverflow = separated.cards.find(c=>c.title==='طلبات تقسيط أقدم غير معروضة هنا')
      assert.equal(invoiceOverflow?.label,'سجل المدفوعات الكامل')
      assert.equal(installmentOverflow?.label,'عرض خطة الرسوم الحالية')
      assert.ok(installmentOverflow?.detail.includes('قرارات التقسيط الأقدم غير معروضة'))
      assert.equal(separated.cards.filter(c=>c.label==='حالة التقسيط').length,5)
      manyUnpaid = false
      manyInstallments = false
      // Extension overflow must be named, not silently truncated at five.
      manyExtensions = true
      const extensionOverflow = await readCampusContext()
      assert.equal(extensionOverflow.cards.filter(c=>c.label==='حالة طلب التجديد أو التمديد').length,5)
      assert.ok(extensionOverflow.cards.some(c=>c.title==='طلبات تجديد أو تمديد أقدم غير معروضة هنا'))
      manyExtensions = false
      // A legacy installment plan with no programId, bound to the selected
      // program's own admission, stays visible; another program's plan does not.
      nullProgramInstallment = true
      manyInstallments = true
      const legacyPlan = await readCampusContext('p1')
      const legacyCards = legacyPlan.cards.filter(c=>c.label==='حالة التقسيط')
      assert.equal(legacyCards.length,1)
      assert.ok(legacyCards[0].detail.includes('80.00'))
      nullProgramInstallment = false
      manyInstallments = false
      busyPrograms = true
      applications = [app,{...app,id:'a2',programId:'p2',program:'Course B'}]
      assert.ok((await readCampusContext()).cards.some(c=>c.title==='Lecture B'))
      applications[1].studyModeChoice='HUMAN_LECTURER'
      assert.equal((await readCampusContext()).programs[1].studyMode,'HUMAN_LECTURER')
      const chosenB = await readCampusContext('p2')
      assert.ok(chosenB.cards.some(c=>c.title==='Lecture B' && c.href==='/dashboard/program/p2?tab=lectures'))
      assert.ok(chosenB.cards.some(c=>c.title.endsWith('Assessment B') && c.href==='/dashboard/program/p2?tab=supervision'))
      assert.ok(!chosenB.cards.some(c=>/Lecture A|Assessment A/.test(c.title)))
      assert.deepEqual(lecturesRead.at(-1),['p2'])
      assert.deepEqual(assessmentsRead.at(-1),['a2'])
      for (newerOpen of [19,20]){
        const result=await readCampusContext('p1')
        assert.deepEqual(result.cards.filter(c=>c.label==='مراجعة الفاتورة').map(c=>c.title),['فاتورة older-A'])
      }
      newerOpen=0
      const chosenA = await readCampusContext('p1')
      assert.ok(!chosenA.cards.some(c=>/Lecture B|Assessment B/.test(c.title)))
      const blocked = await readCampusContext('foreign')
      assert.ok(!blocked.cards.some(c=>/Lecture |Assessment /.test(c.title)))
      assert.deepEqual(lecturesRead.at(-1),['p1'])
      assert.deepEqual(assessmentsRead.at(-1),['a1'])
      studyMode='AI_SELF_STUDY'
      applications[0]={...app,studyModeChoice:'HUMAN_LECTURER'}
      assert.equal((await readCampusContext()).programs[0].studyMode,'AI_SELF_STUDY')
      studyMode=null
      busyPrograms = false
      applications = [app]
      grants=true
      const personal=await readCampusContext()
      assert.ok(personal.cards.some(c=>c.title==='Grant' && c.detail.includes('375.00') && c.detail.includes('1 من 2')))
      assert.ok(!JSON.stringify(personal).includes('private fixture'))
      seatTaken=2
      assert.ok((await readCampusContext()).cards.some(c=>c.title==='Grant' && c.label==='منحة ممتلئة'))
      seatReadFailed=true
      const uncertain=await readCampusContext()
      assert.equal(uncertain.grantStatus,'unverified')
      assert.ok(!JSON.stringify(uncertain).includes('private failure'))
      seatReadFailed=false
      seatTaken=1
      assert.deepEqual(personal.programs,[{id:'p1',title:'Course',supervisor:'Advisor',state:'active',study:true,lectures:true,humanSupervisor:true,researchRequired:true}])
      assert.ok(personal.cards.some(c=>c.href==='/dashboard/program/p1?tab=thesis' && c.detail==='مطلوب تعديل البحث'))
      assert.deepEqual(personal.cards.filter(c=>c.desk==='academic-supervisor').map(c=>c.detail),['approval pending'])
      assert.equal(personal.cards.filter(c=>c.title==='Grant').length,1)
      assert.ok(personal.cards.some(c=>c.href.endsWith('invoice=I%261') && c.detail.includes('الإجمالي 2.35 USD') && c.detail.includes('المدفوع 0.00 USD') && c.detail.includes('المتبقي 2.35 USD') && c.detail.includes('غير مدفوعة') && c.detail.includes('الاستحقاق: غير مسجل')))
      assert.ok(!/hidden|other|s1@test|admissionId/.test(JSON.stringify(personal)))
      for (const requirement of [false, null]) {
        researchRequired = requirement
        assert.ok(!(await readCampusContext()).cards.some(c=>c.href.includes('tab=thesis')))
      }
      researchRequired = true
      archive = 'GRADUATED'
      // Graduate keeps thesis status: archiving must not hide it (2026-12-19).
      assert.ok((await readCampusContext()).cards.some(c=>c.href.includes('tab=thesis')))
      archive = null
      waitingEnrollment=true;studyMode='HUMAN_LECTURER';applications=[{...app,status:'AWAITING_TUITION',supervisor:null,supervisionMode:null}]
      const waitingView=await readCampusContext(undefined,false,false,'',false,undefined,undefined,b=>binding=b)
      assert.deepEqual(binding.enrolled,[{programId:'p1',enrollmentId:'en1'}])
      assert.equal(waitingView.programs.length,1)
      assert.deepEqual(waitingView.programs[0],{id:'p1',title:'Course',supervisor:null,state:'waiting',study:false,lectures:false,applicantOnly:true,studyMode:'HUMAN_LECTURER',note:'بانتظار إطلاق الدفعة البشرية. لم تبدأ مدة الدراسة.'})
      assert.ok(!waitingView.cards.some(c=>c.desk==='advisor'||c.desk==='lecturer'))
      waitingEnrollment=false;studyMode=null;applications=[app]
      assert.ok(personal.cards.some(c=>c.desk==='advisor' && c.href.endsWith('?tab=supervision')))
      applications=[{...app,supervisor:{...app.supervisor,name:'New Advisor'}}]
      const changed=await readCampusContext()
      assert.equal(changed.programs[0].supervisor,'New Advisor')
      assert.equal(changed.programs[0].admissionId,undefined)
      applications=[{...app,supervisor:null}]
      assert.equal((await readCampusContext()).programs[0].supervisor,null)
      applications=[app,{...app,id:'a2'}]
      assert.equal((await readCampusContext()).programs[0].admissionId,undefined)
      applications=[{...app,supervisionMode:'AI'}]
      assert.equal((await readCampusContext()).programs[0].admissionId,undefined)
      applications=[app,{...app,id:'a4',program:'Course C',programId:'p3',status:'DOCUMENTS_NEED_REPLACEMENT',
        programRef:{slug:'course-c',category:'DIPLOMA',admissionRules:{requiredDocuments:['DEGREE','ID']}},
        files:[{docType:'ID'}],
        notes:'---AACT_DOCUMENT_REPLACEMENT_REQUEST---\\n'+JSON.stringify({note:'الصورة غير واضحة',docTypes:['DEGREE'],previousStatus:'UNDER_REVIEW',requestedAt:'2099-01-01\'})+'\\n---END_AACT_DOCUMENT_REPLACEMENT_REQUEST---'}]
      const documentCard=(await readCampusContext()).cards.find(c=>c.programId==='p3' && c.desk==='admissions-officer')
      assert.ok(documentCard?.detail.includes('مطلوب استبدال مستندات'))
      assert.ok(documentCard?.detail.includes('الوثائق الناقصة'))
      assert.ok(documentCard?.detail.includes('الصورة غير واضحة'))
      const applicant=(await readCampusContext()).programs.find(p=>p.id==='p3')
      assert.equal(applicant.applicantOnly,true)
      assert.equal(applicant.admissionId,undefined)
      assert.equal(applicant.supervisor,null)
      assert.ok(applicant.note?.includes('مطلوب استبدال مستندات'), applicant.note)
      actor=null
      assert.ok(!/Student|Advisor|I%261/.test(JSON.stringify(await readCampusContext())))
    `], { cwd: join(import.meta.dir, '../..') })
    expect(result.stderr.toString()).toBe('')
    expect(result.exitCode).toBe(0)
  })

  test('private GET accepts no account override and never caches the response', () => {
    const route = readFileSync(join(import.meta.dir, '../../src/app/api/campus/context/route.ts'), 'utf8')
    expect(route).toContain('private, no-store')
    expect(route).toContain('Cookie, Authorization')
    expect(route).toContain('await readCampusContext(undefined, false, false, "", false, undefined, undefined, undefined,')
    expect(route).toContain('resultHeaders.set("X-Campus-Viewer", JSON.stringify([id, role]))')
    expect(route).not.toContain('searchParams')
  })
})

test('public grant estimates do not invent missing prices or change registration-only tuition', async () => {
  const { campusGrantPublicDetails } = await import('../../src/lib/campus-grants')
  const row = { coverage: 'TUITION', valueMode: 'PERCENT', value: 2500 }
  expect(campusGrantPublicDetails(row, { price: 500, seats: 2, remaining: 1 })).toContain('375.00')
  expect(campusGrantPublicDetails(row, { price: null, seats: null, remaining: null })).not.toContain('تقدير الرسوم')
  const registration = campusGrantPublicDetails({ ...row, coverage: 'REGISTRATION' }, { price: 500, seats: 2, remaining: 0 })
  expect(registration).toContain('لا تتغير: 500.00')
  expect(registration).toContain('المقاعد ممتلئة')
  expect(registration).not.toContain('375.00')
})

test('admin paid amounts use the same refund-claim exclusion as the paid count', () => {
  const source = readFileSync(join(import.meta.dir, '../../src/lib/campus-context.ts'), 'utf8')
  // Dashboard definition: a payment under a refund claim is not a paid
  // transaction, so its amount must not inflate the admin revenue total.
  expect(source).toContain("db.payment.count({ where: { status: 'PAID', refundClaim: null } })")
  expect(source).toContain("db.payment.groupBy({ by:['currency'],where:{status:'PAID',refundClaim:null},_sum:{amount:true} })")
})

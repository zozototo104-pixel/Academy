import { expect, test } from 'bun:test'

// Delivery-time role gate. The role verified at delivery decides whether an
// offered link is delivered; the facts beside it are untouched. Arms:
//   guest      - stable guest keeps the published form
//   student    - stable active student keeps it
//   admin      - guest -> ADMIN before delivery: the form is dropped
//   supervisor - guest -> SUPERVISOR before delivery: the form is dropped
//   inactive   - student whose account is no longer active: the form is dropped
//   unknown    - a role this rule does not know: the link is dropped
//   failed     - the fresh verification fails: every link is dropped, facts stay
type Arm = 'guest' | 'student' | 'admin' | 'supervisor' | 'inactive' | 'unknown' | 'failed'
const arms: Arm[] = ['guest', 'student', 'admin', 'supervisor', 'inactive', 'unknown', 'failed']

for (const arm of arms) {
  test('delivered link vs role at delivery (' + arm + ')', () => {
    const child = Bun.spawnSync([process.execPath, '--no-install', '-e', String.raw`
      import {mock} from 'bun:test'
      import assert from 'node:assert/strict'
      const arm=${JSON.stringify(arm)}
      const unexpected=[]; const forbid=key=>{unexpected.push(String(key));throw Error(String(key))}
      globalThis.fetch=async()=>forbid('network')
      const program=(id,titleAr,label)=>({id,slug:id,titleAr,titleEn:null,credentialType:null,category:'MASTERS',active:true,
        registrationStatus:'OPEN',admissionRules:{requiredDocuments:['CUSTOM'],customDocuments:[{type:'CUSTOM',label},{type:'OTHER',label:'OPTIONAL'}]}})
      const a=program('prog-A','إدارة المشاريع','وثيقة الخبرة الإدارية')
      const b=program('prog-B','علوم الحاسوب','وثيقة البرمجة')
      const rows=[b,a], before=structuredClone(rows), reads=[]
      const readOnly=obj=>new Proxy(obj,{get(target,key){ if(Object.hasOwn(target,key))return target[key]; return forbid(key) }})
      const db=readOnly({program:readOnly({findMany:async({where,select})=>{
        reads.push({where,select})
        return rows.filter(p=>!where.id||p.id===where.id).map(p=>
          structuredClone(Object.fromEntries(Object.keys(select).filter(k=>select[k]).map(k=>[k,p[k]]))))
      }})})
      mock.module('@prisma/client',()=>({ Prisma:{ PrismaClientKnownRequestError:class extends Error{}, sql:()=>({}) }, PrismaClient:class{} }))
      mock.module('@/lib/db',()=>({db}))
      mock.module('next/server',()=>({NextRequest:Request,NextResponse:Response,after:()=>{}}))
      const studentUser={id:'stu-1',role:'STUDENT',status:'ACTIVE',email:'stu@example.invalid',emailVerifiedAt:new Date()}
      let delivered=false
      const sessionFor=()=>{
        if(arm==='student') return studentUser
        if(!delivered) return null
        if(arm==='failed') throw new Error('lookup failed')
        if(arm==='admin') return {id:'a-9',role:'ADMIN',status:'ACTIVE',email:'a@example.invalid'}
        if(arm==='supervisor') return {id:'s-9',role:'SUPERVISOR',status:'ACTIVE',email:'s@example.invalid'}
        if(arm==='inactive') return {id:'stu-1',role:'STUDENT',status:'DISABLED',email:'stu@example.invalid'}
        if(arm==='unknown') return {id:'u-9',role:'AUDITOR',status:'ACTIVE',email:'u@example.invalid'}
        return null
      }
      mock.module('@/lib/auth',()=>({ getSessionUserForStatus:async()=>sessionFor(), getCurrentUser:async()=>sessionFor() }))
      mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
      mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,instructions:'',faq:[]}),countCampus:async()=>null}))
      mock.module('@/lib/supervisor-records',()=>({supervisorRecords:()=>forbid('private records')}))
      for(const name of ['ocr','document-extract','supervisor-ai','storage','notify','certificate-identity','platform-agent'])
        mock.module('@/lib/'+name,()=>({DOC_TYPE_AR:{},updateStudentAcademicMemory:forbid,readDocumentImage:forbid,
          inferMimeFromFileName:forbid,isVisualFile:forbid,extractDocumentText:forbid,getFileBufferFromStorageOrBase64:forbid,
          audit:forbid,notify:forbid,createCertificateQrToken:forbid,nextCertificateSerial:forbid}))
      const read='ما الوثائق المطلوبة للتقديم لبرنامج إدارة المشاريع؟'
      const open='وافتح نموذج الالتحاق ببرنامج إدارة المشاريع'
      const question=read+' '+open
      let understanding=0, composition=0
      mock.module('@/lib/text-ai',()=>({textAiCompleteJson:()=>forbid('extra AI'),textAiComplete:async opts=>{
        const prompt=opts.history[0].text
        if(opts.system.includes('عقل فهم واحد')){
          understanding++
          const input=JSON.parse(prompt)
          assert.equal(input.question,question)
          const pub={owner:'public',scope:'public',polarity:'positive'}
          return JSON.stringify({mode:'tools',decisions:[
            {...pub,index:1,text:read,service:'programs.catalog',parameters:{aspect:'requirements',searchTitles:[a.titleAr]}},
            {...pub,index:1,text:open,action:{kind:'apply_program',programmeRef:'named'}}
          ]})
        }
        composition++
        delivered=true
        const nonce=prompt.match(/\[\[C([a-zA-Z0-9]+):/)[1]
        const tokens=prompt.match(/\{\{F\d+\}\}/g)
        return JSON.stringify({nonce,parts:[{index:1,text:'حسب المصدر الرسمي '+tokens.join(' و')}]})
      }}))
      const {resolveRules}=await import('@/lib/admission-ai')
      const {resolveAdmissionRequiredDocuments:resolve}=await import('@/lib/admission-required-documents')
      const labels=p=>resolve({...p,admissionRules:resolveRules(p.category,p.admissionRules,true)}).requiredDocs.map(d=>d.label)
      assert.deepEqual(labels(a),['وثيقة الخبرة الإدارية'])
      mock.module('@/lib/campus-account-status',()=>({readCampusAccountContext:()=>forbid('private account')}))
      const {POST}=await import('./src/app/api/campus/talk/route')
      const response=await POST(new Request('https://fixture.invalid/api/campus/talk',{method:'POST',
        headers:{'content-type':'application/json'},body:JSON.stringify({desk:'admissions-officer',question})}))
      const reply=await response.json(), detail=JSON.stringify(reply)
      assert.equal(response.status,200,detail)
      assert.deepEqual(unexpected,[])
      assert.deepEqual(rows,before)
      assert.deepEqual([understanding,composition],[1,1],detail)
      const [answer,action]=reply.parts
      const href='/apply?program='+a.id
      const links=reply.parts.flatMap(p=>p.actions||[]).map(x=>x.href)
      console.error('ARM='+arm+' OUT='+JSON.stringify(reply.parts.map(p=>p.outcome))+' LINKS='+JSON.stringify(links))
      // The public fact survives in every arm.
      assert.equal(answer.outcome,'answer',detail)
      assert.ok(answer.answer.includes(a.titleAr)&&labels(a).every(l=>answer.answer.includes(l)),detail)
      assert.doesNotMatch(detail,/وثيقة البرمجة|علوم الحاسوب|prog-B|OPTIONAL/)
      if(arm==='guest'||arm==='student'){
        // A stable guest and a stable active student keep the published form.
        assert.equal(action.outcome,'confirmation_required',detail)
        assert.ok(links.includes(href),detail)
      }else{
        // Staff, inactive, unknown-role and failed-verification deliveries keep
        // the fact but not the form: an unknown role is not a role.
        assert.equal(links.includes(href),false,detail)
      }
    `],{stderr:'pipe'})
    expect(child.exitCode,child.stderr.toString()).toBe(0)
  })
}

// The student-only family: an academic service link is offered while the session
// is a verified student, and the delivery check must use the same effective role
// the portal doors use.
type StudentArm = 'verified' | 'unverified' | 'expired' | 'unknownRole'
const studentArms: StudentArm[] = ['verified', 'unverified', 'expired', 'unknownRole']

for (const arm of studentArms) {
  test('student-only link vs effective role at delivery (' + arm + ')', () => {
    const child = Bun.spawnSync([process.execPath, '--no-install', '-e', String.raw`
      import assert from 'node:assert/strict'
      import { mock } from 'bun:test'
      const arm=${JSON.stringify(arm)}
      let delivered=false
      const verified={ id:'stu-1', role:'STUDENT', status:'ACTIVE', email:'stu@example.invalid', emailVerifiedAt:new Date() }
      const unverified={ id:'stu-1', role:'STUDENT', status:'ACTIVE', email:'stu@example.invalid', emailVerifiedAt:null }
      const unknownRole={ id:'stu-1', role:'AUDITOR', status:'ACTIVE', email:'stu@example.invalid', emailVerifiedAt:new Date() }
      const sessionFor=()=>{
        if(!delivered) return verified
        if(arm==='expired') return null
        if(arm==='unverified') return unverified
        if(arm==='unknownRole') return unknownRole
        return verified
      }
      const context={ role:'STUDENT', name:'طالب اختبار', cards:[
        { desk:'admissions-officer', title:'إدارة المشاريع', programId:'p-1', detail:'', href:'/apply?program=p-1', label:'فتح طلب الالتحاق' } ],
        programs:[ { id:'p-1', title:'إدارة المشاريع', state:'active', study:true, supervisor:null } ] }
      const binding={ actorId:'stu-1', role:'STUDENT', publicProgramIds:['p-1'],
        enrolled:[{ programId:'p-1', enrollmentId:'enr-1' }], admissions:[{ programId:'p-1', admissionId:'adm-1' }] }
      const program=(id,titleAr,label)=>({ id,slug:id,titleAr,titleEn:null,credentialType:null,category:'MASTERS',active:true,
        registrationStatus:'OPEN',admissionRules:{ requiredDocuments:['CUSTOM'],customDocuments:[{ type:'CUSTOM',label }] } })
      const progs=[program('p-1','إدارة المشاريع','وثيقة الخبرة الإدارية')]
      mock.module('@prisma/client',()=>({ Prisma:{ PrismaClientKnownRequestError:class extends Error{}, sql:()=>({}) }, PrismaClient:class{} }))
      mock.module('next/server',()=>({ NextResponse:Response, NextRequest:class extends Request{ get nextUrl(){ return new URL(this.url) } }, after:()=>{} }))
      mock.module('@/lib/campus-rate-limit',()=>({ campusRateLimitResponse:async()=>null }))
      mock.module('@/lib/campus-hub',()=>({ deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}), countCampus:async()=>null }))
      mock.module('@/lib/auth',()=>({ getSessionUserForStatus:async()=>sessionFor(), getCurrentUser:async()=>sessionFor() }))
      mock.module('@/lib/db',()=>({ db:{
        admissionApplication:{ findMany:async()=>[] },
        program:{ findMany:async({where,select})=>progs.filter(p=>!where?.id||p.id===where.id)
          .map(p=>structuredClone(Object.fromEntries(Object.keys(select).filter(k=>select[k]).map(k=>[k,p[k]])))) },
      } }))
      mock.module('@/lib/campus-minimal-binding',()=>({ readCampusMinimalBinding:async()=>({ context, binding, minimalBinding:true }) }))
      mock.module('@/lib/campus-finance-facts',()=>({ readCampusFinanceFacts:async()=>({ status:'ok', scope:'program', truncated:false,
        invoices:[{ invoiceNo:'INV-PM-1', purpose:'TUITION', paymentStatus:'UNPAID', proofStatus:null, amountCents:20000, currency:'USD', refundStatus:null }] }) }))
      mock.module('@/lib/platform-agent',()=>({ buildCampusPublicKnowledge:async()=>'', buildPlatformAgentSystem:()=>'نظام' }))
      const question='ما الوثائق المطلوبة للتقديم لبرنامج إدارة المشاريع؟ وكم فاتورتي في إدارة المشاريع؟ وافتحلي صفحة الاعتراضات'
      const decisions=[
        { index:1, text:'ما الوثائق المطلوبة للتقديم لبرنامج إدارة المشاريع؟', polarity:'positive', owner:'public', scope:'public', service:'programs.catalog', parameters:{ aspect:'requirements', searchTitles:['إدارة المشاريع'] } },
        { index:1, text:'كم فاتورتي في إدارة المشاريع؟', polarity:'positive', owner:'self', scope:'programme', service:'finance.invoices', parameters:{ field:'current_invoice', programmeRef:'named' } },
        { index:1, text:'افتحلي صفحة الاعتراضات', polarity:'positive', owner:'self', scope:'programme', action:{ kind:'open_appeals', programmeRef:'selected' } },
      ]
      mock.module('@/lib/text-ai',()=>({ textAiCompleteJson:async()=>{throw Error('Unexpected JSON provider call')}, textAiComplete:async opts=>{
        if(opts.system.includes('عقل فهم واحد مشترك')){
          const raw=JSON.stringify({ mode:'tools', decisions }); opts.validate?.(raw); return raw
        }
        delivered=true
        const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\/C\2:\3\]\])/g)]
        return JSON.stringify({ nonce:frames[0][2], parts:frames.map(f=>({ index:Number(f[3]),
          text:'بحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' ') })) })
      } }))
      const { POST }=await import('@/app/api/campus/talk/route')
      const response=await POST(new Request('https://fixture.invalid/api/campus/talk',{ method:'POST',
        headers:{'content-type':'application/json'}, body:JSON.stringify({ desk:'advisor', question, programId:'p-1' }) }))
      const body=await response.json(), detail=JSON.stringify(body)
      assert.equal(response.status,200,detail)
      const serviceHref='/dashboard/program/p-1?section=appeals'
      const links=(body.parts||[]).flatMap(p=>p.actions||[]).map(x=>x.href)
      console.error('SARM='+arm+' OUT='+JSON.stringify(body.parts.map(p=>p.outcome))+' SERVICE='+links.includes(serviceHref))
      // The public catalogue fact always survives.
      assert.equal(body.parts[0].outcome,'answer',detail)
      if(arm==='verified'){
        assert.equal(links.includes(serviceHref),true,detail)
      }else{
        // UNVERIFIED (lost verification or an unknown raw role) and an expired
        // session are not an active verified student: the academic link drops.
        assert.equal(links.includes(serviceHref),false,detail)
      }
    `],{stderr:'pipe'})
    expect(child.exitCode,child.stderr.toString()).toBe(0)
  })
}

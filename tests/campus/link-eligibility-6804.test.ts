import { expect, test } from 'bun:test'

// Stable-role, read-only public programme catalogue delivery.
// Reuses v4's isolated synthetic reader; unlike the existing role-change test,
// no explicit application action and no session switch is requested.
// Public facts stay available even when the form must not be offered.
type Arm = 'guest' | 'admin' | 'supervisor'
const arms: Arm[] = ['guest', 'admin', 'supervisor']

for (const arm of arms) {
  test('read-only public programme link for stable role (' + arm + ')', () => {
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
      const sessionFor=()=>{
        if(arm==='admin') return {id:'a-9',role:'ADMIN',status:'ACTIVE',email:'a@example.invalid'}
        if(arm==='supervisor') return {id:'s-9',role:'SUPERVISOR',status:'ACTIVE',email:'s@example.invalid'}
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
      const question=read
      let understanding=0, composition=0
      mock.module('@/lib/text-ai',()=>({textAiCompleteJson:()=>forbid('extra AI'),textAiComplete:async opts=>{
        const prompt=opts.history[0].text
        if(opts.system.includes('عقل فهم واحد')){
          understanding++
          const input=JSON.parse(prompt)
          assert.equal(input.question,question)
          const pub={owner:'public',scope:'public',polarity:'positive'}
          return JSON.stringify({mode:'tools',decisions:[
            {...pub,index:1,text:read,service:'programs.catalog',parameters:{aspect:'requirements',searchTitles:[a.titleAr]}}
          ]})
        }
        composition++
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
      const {campusReplyActionVisible,campusReplyActionScopeUnchanged}=await import('@/components/campus/campus-reply-action-scope')
      const role=arm==='guest'?'GUEST':arm.toUpperCase()
      const context={role,name:null,programs:[],cards:[]}
      const apply='/apply?program=prog-A'
      assert.equal(campusReplyActionVisible(apply,context),arm==='guest')
      if(arm==='guest'){
        assert.equal(campusReplyActionVisible('/dashboard?tab=payments',context),false)
        assert.equal(campusReplyActionScopeUnchanged('/dashboard?tab=payments',context,context),false)
        assert.equal(campusReplyActionVisible(apply,context),true)
        const visitor={...context,role:'VISITOR'}
        assert.equal(campusReplyActionVisible('/dashboard?tab=payments',visitor),false)
        assert.equal(campusReplyActionScopeUnchanged('/dashboard?tab=payments',visitor,visitor),false)
        assert.equal(campusReplyActionVisible(apply,visitor),true)
      }
      const staffCtx={role:arm==='guest'?'GUEST':role,name:null,programs:[],cards:[]}
      assert.equal(campusReplyActionScopeUnchanged(apply,staffCtx,staffCtx),arm==='guest')

      assert.equal(response.status,200,detail)
      assert.deepEqual(unexpected,[])
      assert.deepEqual(rows,before)
      assert.deepEqual([understanding,composition],[1,1],detail)
      const [answer]=reply.parts
      const href='/apply?program='+a.id
      const links=reply.parts.flatMap(p=>p.actions||[]).map(x=>x.href)
      console.error('ARM='+arm+' OUT='+JSON.stringify(reply.parts.map(p=>p.outcome))+' LINKS='+JSON.stringify(links))
      // The public fact survives in every arm.
      assert.equal(answer.outcome,'answer',detail)
      assert.ok(answer.answer.includes(a.titleAr)&&labels(a).every(l=>answer.answer.includes(l)),detail)
      assert.doesNotMatch(detail,/وثيقة البرمجة|علوم الحاسوب|prog-B|OPTIONAL/)
      if(arm==='guest'){
        // A stable guest keeps the public programme form.

        assert.ok(links.includes(href),detail)
      }else{
        // Staff keep public facts but not the student application form.
        assert.equal(links.includes(href),false,detail)
      }
    `],{stderr:'pipe'})
    expect(child.exitCode,child.stderr.toString()).toBe(0)
  })
}

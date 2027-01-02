import { expect, mock, test } from 'bun:test'

// Run with bun test --isolate. Only session, persistence and QR generation are replaced.
const base = { id:'cert', serial:'PRIVATE-SERIAL', qrToken:'PRIVATE-QR', holderName:'PRIVATE-HOLDER',
  type:'PROGRAM_COMPLETION', valid:true, issuedAt:new Date(0), userId:'a', enrollmentId:null,
  admissionId:null, agentId:null, admission:null, agent:null }
const enrollment = { id:'e', userId:'a', programId:'p', admissionId:null }
const agency = { id:'g', kind:'AGENCY', userId:'b' }
const linked = { type:'AGENCY', agentId:'g', agent:agency }
const account = { id:'a', role:'STUDENT' }
type Change = () => void
let cert:Record<string,unknown>, user:typeof account|null, course:typeof enrollment|null
let agent:typeof agency|null, change:Change, afterRead:Change = ()=>{}
mock.module('@/lib/auth',()=>({ getCurrentUser:async()=>user }))
mock.module('@/lib/db',()=>({db:{
  certificate:{findFirst:async()=>structuredClone(cert),findUnique:async(opts: { select?: Record<string,unknown> }) => { const row=structuredClone(cert); if(opts?.select?.qrToken)afterRead(); return row }},
  enrollment:{findUnique:async()=>course},
  admissionApplication:{findUnique:async()=>cert.admission},
  agentApplication:{findUnique:async()=>agent},
}}))
mock.module('qrcode',()=>({default:{toDataURL:async()=>{change();return 'PRIVATE-IMAGE'}}}))
const { default:page } = await import('../src/app/pdf/certificates/[id]/page')
const { AccessDeniedPdf, OfficialPdfDocument } = await import('../src/app/pdf/_components/OfficialDocument')

function check(name:string, allowed:boolean, fields:Record<string,unknown>={}, actor:typeof account|null=account,
  during:Change=()=>{}, setup:Change=()=>{}) {
  test(name,async()=>{
    user=actor
    cert={...base,...fields}
    course=enrollment
    agent=agency
    change=during
    afterRead=()=>{}
    setup()
    const result=await page({params:Promise.resolve({id:'PRIVATE-QR'}),searchParams:Promise.resolve({print:'1'})})
    expect(result.type).toBe(allowed?OfficialPdfDocument:AccessDeniedPdf)
    if(allowed) {
      expect(result.props.reference).toBe(base.serial)
      expect(result.props.autoPrint).toBe(true)
      expect(result.props.status).toBe(fields.valid===false?'ملغاة':'صالحة')
    } else expect(JSON.stringify(result.props)).not.toContain('PRIVATE-')
  })
}
const only={userId:null,enrollmentId:'e'}
const other={...account,id:'b'}
check('enrollment alone',true,only)
check('contradictory direct owner',false,{enrollmentId:'e',userId:'b'},other)
check('contradictory programs',false,{enrollmentId:'e',admissionId:'d',admission:{userId:'a',programId:'q'}})
check('missing enrollment',false,{enrollmentId:'e'},account,undefined,()=>{course=null})
check('agency application controls',true,linked,other)
check('agency unrelated account',false,linked)
check('missing official agency',false,linked,other,undefined,()=>{agent=null})
check('agency wrong kind',false,linked,other,undefined,()=>{agent={...agency,kind:'OTHER'}})
check('unlinked agency direct',true,{type:'AGENCY'})
check('guest with QR',false,{},null)
check('unrelated account with QR',false,{},other)
check('admin conflicting links',true,{enrollmentId:'e',userId:'b'},{id:'root',role:'ADMIN'})
check('revoked status retained',true,{valid:false})
check('session unavailable during QR',false,{},account,()=>{user=null})
check('session changed',false,{},account,()=>{user=other})
check('revoked during QR',false,{},account,()=>{cert.valid=false})
check('enrollment reassigned',false,{enrollmentId:'e'},account,()=>{course={...enrollment,userId:'b'}})
check('agency reassigned',false,{...linked,userId:null},other,()=>{agent={...agency,userId:'a'}})
check('legacy direct',true,{legacy:true})
check('serial alone never binds',false,{userId:null})
check('accreditation admission',true,{type:'ACCREDITATION',userId:null,admissionId:'d',admission:{userId:'a'}})
check('accreditation conflicting owners',false,{type:'ACCREDITATION',admissionId:'d',admission:{userId:'b'}})
check('admission reassigned',false,{type:'ACCREDITATION',userId:null,admissionId:'d',admission:{userId:'a'}},account,()=>{cert.admission={userId:'b'}})

check('agency owner changes during final cert snapshot',false,{...linked,userId:null},other,undefined,()=>{afterRead=()=>{agent={...agency,userId:'a'}}})
check('admission owner changes during final cert snapshot',false,{type:'ACCREDITATION',userId:null,admissionId:'d',admission:{userId:'a'}},account,undefined,()=>{afterRead=()=>{cert.admission={userId:'b'}}})

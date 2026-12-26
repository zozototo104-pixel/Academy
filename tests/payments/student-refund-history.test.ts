import { expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

type Row = Record<string, unknown>
function matches(row:Row,where:Row):boolean {
  return Object.entries(where).every(([k,v])=>{
    if(k==='AND')return (v as Row[]).every(w=>matches(row,w))
    if(k==='OR')return (v as Row[]).some(w=>matches(row,w))
    if(v===null||typeof v!=='object')return row[k]===v
    const obj=v as Row
    if('in' in obj)return (obj.in as unknown[]).includes(row[k])
    if('not' in obj)return row[k]!==obj.not
    if('is' in obj)return !!row[k]&&matches(row[k] as Row,obj.is as Row)
    if('isNot' in obj)return !!row[k]&&!matches(row[k] as Row,obj.isNot as Row)
    if('equals' in obj)return row[k]===obj.equals
    throw new Error('Unhandled predicate '+k)
  })
}

const owner={id:'owner',role:'STUDENT',status:'ACTIVE',email:'owner@example.test',emailVerifiedAt:new Date(0)}
const other={...owner,id:'other',email:'other@example.test'}
let actor:Omit<typeof owner,"emailVerifiedAt">&{emailVerifiedAt:Date|null}=owner
const admissions=[
  {id:'a1',userId:owner.id,email:owner.email,programId:'p1',program:'Program One',reference:'QA1',enrollment:{id:'e1',userId:owner.id,programId:'p1'}},
  {id:'a2',userId:owner.id,email:owner.email,programId:'p2',program:'Program Two',reference:'QA2',enrollment:null},
  {id:'a3',userId:other.id,email:other.email,programId:'p1',program:'Program One',reference:'OTHER',enrollment:{id:'e3',userId:other.id,programId:'p1'}},
  {id:'a4',userId:owner.id,email:owner.email,programId:'p1',program:'Program One',reference:'WRONG',enrollment:{id:'e3',userId:other.id,programId:'p1'}},
]
const enrollments=[
  {id:'e1',userId:owner.id,programId:'p1',admissionId:'a1'},
  {id:'e2',userId:owner.id,programId:'p2',admissionId:null},
  {id:'e3',userId:other.id,programId:'p1',admissionId:'a3'},
]
const invoices=[
  {id:'invoice1',invoiceNo:'QA1',userId:owner.id,payerEmail:owner.email,admissionId:'a1',admission:admissions[0],agent:null,agentId:null,enrollmentId:null,comprehensiveExamCandidateId:null,purpose:'TUITION',amount:500,status:'PAID'},
  {id:'invoice2',invoiceNo:'QA2',userId:owner.id,payerEmail:owner.email,admissionId:'a2',admission:admissions[1],agent:null,agentId:null,enrollmentId:null,comprehensiveExamCandidateId:null,purpose:'TUITION',amount:200,status:'PAID'},
]
const row=(id:string,userId:string,programId:string,admissionId:string|null,enrollmentId:string|null,status:string,dueCents=50000)=>({
  id,userId,programId,admissionId,enrollmentId,cohortId:null,cohort:null,status,dueCents,currency:'USD',dueBy:dueCents?new Date('2027-01-10'):null,
  createdAt:new Date(2026,11,Number(id.split('-').pop())||1),updatedAt:new Date('2026-12-26'),reason:'internal reason',requestedById:'admin',payoutReference:'PRIVATE-REFERENCE',zeroClaimKey:'private-key',
})
const refunds=[
  row('r-1','owner','p1','a1',null,'REQUESTED'),
  row('r-2','owner','p1','a1','e1','APPROVED'),
  row('r-3','owner','p2','a2','e2','PAID'),
  row('r-4','owner','p2','a2',null,'REJECTED'),
  row('r-5','owner','p2','a2',null,'REQUESTED',0),
  row('r-6','owner','p1',null,'e1','REJECTED'),
  row('r-7','owner','p2',null,'e2','REJECTED'),
  row('bad-8','owner','p1','a1','e3','PAID'),
  row('bad-9','owner','p2','a2','e1','PAID'),
  row('bad-10','owner','p1','a3',null,'PAID'),
  row('bad-11','owner','p2','a1',null,'PAID'),
  row('other-12','other','p1','a3','e3','APPROVED'),
  row('bad-13','owner','p1','a4',null,'PAID'),
  {...row('bad-14','owner','p1','a1',null,'PAID'),cohortId:'wrong-cohort',cohort:{programId:'p2'}},
]
let failRefunds=false
const selectRows=(rows:Row[],select?:Row)=>select?rows.map(r=>Object.fromEntries(Object.keys(select).map(k=>[k,r[k]]))):rows
mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
mock.module('@/lib/db',()=>({db:{
  admissionApplication:{findMany:async({where,select}:{where:Row;select?:Row})=>selectRows(admissions.filter(r=>matches(r,where)),select),updateMany:async()=>({count:0})},
  enrollment:{findMany:async({where,select}:{where:Row;select?:Row})=>selectRows(enrollments.filter(r=>matches(r,where)),select)},
  program:{findMany:async({where,select}:{where:Row;select?:Row})=>selectRows([{id:'p1',titleAr:'البرنامج الأول'},{id:'p2',titleAr:'البرنامج الثاني'}].filter(r=>matches(r,where)),select)},
  payment:{findMany:async({where}:{where:Row})=>invoices.filter(r=>matches(r,where)),findFirst:async()=>null,updateMany:async()=>({count:0})},
  learningCohortRefundRequest:{findMany:async({where,select,take}:{where:Row;select?:Row;take:number})=>{
    if(failRefunds)throw Error('isolated test read failure')
    return selectRows(refunds.filter(r=>matches(r,where)).sort((a,b)=>b.createdAt.getTime()-a.createdAt.getTime()||b.id.localeCompare(a.id)).slice(0,take),select)
  }}
}}))
mock.module('@/lib/settle-payment',()=>({markInvoicePaid:()=>{throw Error('GET must not settle')}}))
mock.module('@/lib/tuition-installments',()=>({getAdmissionTuitionPlan:async(admissionId:string)=>({admissionId})}))
const {GET}=await import('@/app/api/payments/route')
const get=async(query='')=>{const res=await GET(new NextRequest('http://localhost/api/payments'+query));return {status:res.status,data:await res.json()}}

test('student sees exact owned refund history independently of current invoice claims and no private payout metadata',async()=>{
  actor=owner;failRefunds=false
  const {status,data}=await get()
  expect(status).toBe(200)
  expect(data.payments.map((x:{id:string})=>x.id)).toEqual(['invoice1','invoice2'])
  expect(data.refundHistory.ownerId).toBe(owner.id)
  expect(data.refundHistory.rows.map((x:{id:string})=>x.id)).toEqual(['r-7','r-6','r-5','r-4','r-3','r-2','r-1'])
  expect(data.refundHistory.rows.find((x:{id:string})=>x.id==='r-5')).toMatchObject({status:'REQUESTED',dueCents:0,dueBy:null})
  expect(JSON.stringify(data.refundHistory)).not.toContain('PRIVATE-REFERENCE')
  expect(JSON.stringify(data.refundHistory)).not.toContain('internal reason')
  expect(JSON.stringify(data.refundHistory)).not.toContain('private-key')
  expect(data.refundHistory.rows.find((x:{id:string})=>x.id==='r-3').programName).toBe('البرنامج الثاني')
  const scoped=(await get('?plan=a1')).data
  expect(scoped.refundHistory.rows.map((x:{id:string})=>x.id)).toEqual(['r-6','r-2','r-1'])
  expect((await get('?plan=a3')).status).toBe(404)
  actor=other
  expect((await get()).data.refundHistory.rows.map((x:{id:string})=>x.id)).toEqual(['other-12'])
})
test('trainer does not receive academic refund history; refund read failure does not erase invoices',async()=>{
  actor=owner;failRefunds=true
  const trainer=await get('?scope=trainer&request=synthetic')
  expect(trainer.status).toBe(200)
  expect(trainer.data.refundHistory).toBeUndefined()
  const {status,data}=await get()
  expect(status).toBe(200)
  expect(data.payments.map((x:{id:string})=>x.id)).toEqual(['invoice1','invoice2'])
  expect(data.refundHistory).toEqual({ownerId:owner.id,rows:[],truncated:false,unavailable:true})
  failRefunds=false
  actor={...owner,emailVerifiedAt:null}
  expect((await get()).data.refundHistory).toBeUndefined()
})
test('limit is applied to eligible request rows and the history explicitly reports truncation',async()=>{
  actor=owner;failRefunds=false
  const original=refunds.length
  try {
    for(let i=0;i<51;i++)refunds.push(row('bulk-'+(100+i),'owner','p1','a1',null,'REJECTED'))
    const {data}=await get()
    expect(data.refundHistory.rows).toHaveLength(50)
    expect(data.refundHistory.truncated).toBe(true)
    expect(data.refundHistory.rows.every((r:{id:string})=>!r.id.startsWith('bad-'))).toBe(true)
    expect(data.payments).toHaveLength(2)
  } finally {refunds.splice(original)}
})

import { expect, test } from 'bun:test'
import { paymentProofView, visibleOnStudentInvoiceList } from '../../src/lib/payment-proof-view'

test('official invoice visibility preserves active waivers but hides unpaid full tuition superseded by approved installments', () => {
  const invoice = { purpose:'TUITION',status:'UNPAID',admissionId:'a1' }
  const approved = new Set(['a1'])
  expect(visibleOnStudentInvoiceList(invoice,approved)).toBe(false)
  expect(visibleOnStudentInvoiceList({...invoice,status:'PAID'},approved)).toBe(true)
  expect(visibleOnStudentInvoiceList({...invoice,waiverStatus:'REQUESTED'},approved)).toBe(true)
  expect(visibleOnStudentInvoiceList({...invoice,waiverCodes:[{status:'VERIFIED'}]},approved)).toBe(true)
  expect(visibleOnStudentInvoiceList({...invoice,waiverStatus:'REJECTED'},approved)).toBe(false)
  expect(visibleOnStudentInvoiceList({...invoice,admissionId:null},approved)).toBe(true)
  expect(visibleOnStudentInvoiceList({...invoice,admissionId:null,enrollment:{admissionId:'a1'}},approved)).toBe(false)
  // A dashboard-visible open invoice whose settlement is still pending is
  // not the superseded UNPAID full-tuition bill: its proof workflow remains
  // part of the student's official record even beside an approved plan.
  expect(visibleOnStudentInvoiceList({...invoice,status:'PENDING'},approved)).toBe(true)
  expect(paymentProofView({status:'PENDING',proofs:[{status:'PENDING'}]})?.status).toBe('PENDING')
})

test('finance tools use only official owned invoices and distinguish proof, settlement, ambiguity and outage', () => {
  const result = Bun.spawnSync([process.execPath,'-e',String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let user = { id:'student-a',role:'STUDENT',status:'ACTIVE',email:'a@example.test',emailVerifiedAt:new Date() }
    let visibilityFails=false, bulk=false, reads=0, query
    const row = (no, fields={}) => ({invoiceNo:no,purpose:'TUITION',status:'UNPAID',currency:'USD',
      amountCents:12000,amount:120,admissionId:'open',admission:{programId:'p1'},enrollmentId:null,enrollment:null,
      proofs:[{status:'PENDING'}],waiverCodes:[],waiverStatus:null,refundClaim:null,...fields})
    const rows=[
      row('private-pending'),
      row('private-paid',{status:'PAID',proofs:[{status:'PENDING'}],refundClaim:{refundRequest:{status:'REQUESTED'}}}),
      row('private-accepted',{proofs:[{status:'ACCEPTED'}]}),
      row('private-superseded',{admissionId:'split'}),
      row('private-waiver',{admissionId:'split',waiverCodes:[{status:'ISSUED'}]}),
      row('private-open-600',{status:'PENDING',amountCents:60000,amount:600,admissionId:'split'}),
    ]
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>user}))
    mock.module('@/lib/db',()=>({db:{
      admissionApplication:{findFirst:async ({where})=>where.programId==='p1'?{id:'open'}:null},
      enrollment:{findFirst:async()=>null},
      payment:{findMany:async spec=>{
        reads++; query=spec
        if(user.id==='student-b')return []
        if(bulk) return spec.where.status.in.includes('UNPAID') ? Array.from({length:21},(_,i)=>row('bulk-'+i,{purpose:'OTHER'})) : []
        return rows.filter(row=>spec.where.status.in.includes(row.status))
      }},
    }}))
    mock.module('@/lib/tuition-installments',()=>({readActiveTuitionInstallmentAppeal:async(id,options)=>{
      assert.equal(options.requireVerifiedRead,true)
      if(visibilityFails)throw Error('private database error')
      return id==='split'?{status:'APPROVED'}:null
    }}))
    const {readCampusFinanceFacts}=await import('./src/lib/campus-finance-facts.ts')
    const result=await readCampusFinanceFacts('p1')
    assert.equal(result.status,'ok')
    assert.deepEqual(result.invoices.map(f=>[f.invoiceNo,f.paymentStatus,f.proofStatus]),[
      ['private-pending','UNPAID','PENDING'],['private-accepted','UNPAID','ACCEPTED'],
      ['private-waiver','UNPAID','PENDING'],['private-open-600','PENDING','PENDING'],
      ['private-paid','PAID',null],
    ])
    assert.equal(result.invoices[0].amountCents,12000)
    assert.equal(result.invoices.find(f=>f.invoiceNo==='private-open-600')?.amountCents,60000)
    assert.equal(result.invoices.find(f=>f.invoiceNo==='private-paid')?.refundStatus,'REQUESTED')
    assert.equal(result.scope,'program')
    assert.equal(result.truncated,false)
    assert(query.where.AND.some(clause=>clause.OR?.some(p=>p.userId==='student-a'&&p.payerEmail==='a@example.test')))
    assert(query.where.AND.some(clause=>clause.OR?.some(p=>p.admission?.is?.programId==='p1'&&p.admission.is.userId==='student-a')))
    for(const forbidden of ['payerEmail','note','checkoutUrl','storageKey','providerRef','description','receiptNo'])
      assert.equal(query.select[forbidden],undefined)
    assert.equal(query.select.proofs.select.status,true)
    assert.equal(await readCampusFinanceFacts('foreign').then(x=>x.status),'not_accessible')
    visibilityFails=true
    assert.deepEqual(await readCampusFinanceFacts('p1'),{status:'unavailable'})
    visibilityFails=false
    bulk=true
    const bounded=await readCampusFinanceFacts('p1')
    assert.equal(bounded.invoices.length,20)
    assert.equal(bounded.truncated,true)
    bulk=false
    user={...user,id:'student-b',email:'b@example.test'}
    const b=await readCampusFinanceFacts()
    assert.deepEqual(b,{status:'ok',scope:'account',invoices:[],truncated:false})
    assert(query.where.AND.some(clause=>clause.OR?.some(p=>p.userId==='student-b'&&p.payerEmail==='b@example.test')))
    const previously=reads
    user={...user,role:'VISITOR'}
    assert.equal(await readCampusFinanceFacts().then(x=>x.status),'not_accessible')
    assert.equal(reads,previously)
  `],{cwd:process.cwd(),stderr:'pipe'})
  expect({exit:result.exitCode,error:result.stderr.toString()}).toEqual({exit:0,error:''})
})

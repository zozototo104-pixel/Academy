import { expect, test } from 'bun:test'
import { mergeExplicitAdmissionPayments, readExplicitAdmissionLedger, TuitionCollectionOriginConflict, LINKED_ADMISSION_PAYMENT_SELECT } from '../../src/lib/tuition-admission-ledger'

const row=(id:string,admissionId:string|null,enrollmentId:string|null,userId:string|null='user1')=>({id,admissionId,enrollmentId,userId,purpose:'TUITION',status:'PAID',amount:100,amountCents:10000,currency:'USD',receiptNo:'receipt-'+id})
const scope={userId:'user1',programId:'program1',expectedEnrollmentId:'enr1'}
const app={id:'adm1',userId:'user1',programId:'program1',payments:[row('fee','adm1',null)],enrollment:{id:'enr1',admissionId:'adm1',userId:'user1',programId:'program1',payments:[row('linked',null,'enr1')]}}
function fixture(record:any) {
  let query:any
  return { tx:{admissionApplication:{findUnique:async(q:any)=>{query=q;return record}}} as any, getQuery:()=>query }
}
test('one canonical ledger deduplicates admission and enrollment and preserves receipt currency',()=>{
  const both=row('both','adm1','enr1')
  const merged=mergeExplicitAdmissionPayments({...app,payments:[...app.payments,both],enrollment:{...app.enrollment,payments:[...app.enrollment.payments,both]}})
  expect(merged.map(r=>r.id)).toEqual(['fee','both','linked'])
  expect(merged[2]).toMatchObject({receiptNo:'receipt-linked',currency:'USD'})
})
test('switch scope reads one exact admission relation under caller tx',async()=>{
  const {tx,getQuery}=fixture(app)
  const result=await readExplicitAdmissionLedger(tx,'adm1',scope)
  expect(getQuery()).toEqual({where:{id:'adm1'},select:LINKED_ADMISSION_PAYMENT_SELECT})
  expect(result?.payments.map(r=>r.id)).toEqual(['fee','linked'])
})
test('new admission without enrollment retains its admission payments only',async()=>{
  const {tx}=fixture({...app,enrollment:null})
  expect((await readExplicitAdmissionLedger(tx,'adm1',{...scope,expectedEnrollmentId:null}))?.payments.map(r=>r.id)).toEqual(['fee'])
})
test('foreign admission, enrollment, owner, program or unbound receipt refuses the same canonical ledger',async()=>{
  for(const record of [
    {...app,enrollment:{...app.enrollment,payments:[row('bad','adm2','enr1')]}},
    {...app,enrollment:{...app.enrollment,payments:[row('bad',null,'enr2')]}},
    {...app,enrollment:{...app.enrollment,payments:[row('bad',null,'enr1','user2')]}},
    {...app,enrollment:{...app.enrollment,userId:'user2'}},
    {...app,enrollment:{...app.enrollment,programId:'program2'}},
    {...app,enrollment:{...app.enrollment,id:'enr2'}},
    {...app,userId:'user2'},
    {...app,programId:'program2'},
  ]) await expect(readExplicitAdmissionLedger(fixture(record).tx,'adm1',scope)).rejects.toBeInstanceOf(TuitionCollectionOriginConflict)
  await expect(readExplicitAdmissionLedger(fixture({...app,enrollment:null,payments:[row('bad','adm1','enr2')]}).tx,'adm1',{...scope,expectedEnrollmentId:null})).rejects.toBeInstanceOf(TuitionCollectionOriginConflict)
})


test('all callers refuse a direct payment naming an unproved enrollment even without switch scope',async()=>{
  const invalid={...app,enrollment:null,payments:[row('bad','adm1','enr2')]}
  await expect(readExplicitAdmissionLedger(fixture(invalid).tx,'adm1')).rejects.toBeInstanceOf(TuitionCollectionOriginConflict)
  expect(()=>mergeExplicitAdmissionPayments({...app,enrollment:null,payments:[row('bad','adm2',null)]})).toThrow(TuitionCollectionOriginConflict)
})


test('historical direct dual-link invoice needs actual legacy enrollment proof, never a guessed relation',async()=>{
  const dual=row('dual','adm1','enr1'),linked=row('linked',null,'enr1')
  const record={...app,enrollment:null,payments:[dual]}
  const source=fixture(record).tx
  source.enrollment={findUnique:async()=>({id:'enr1',admissionId:null,userId:'user1',programId:'program1',payments:[dual,linked]})}
  expect((await readExplicitAdmissionLedger(source,'adm1'))?.payments.map(r=>r.id)).toEqual(['dual'])
  for(const change of [{userId:'wrong'},{programId:'wrong'},{admissionId:'other'},{payments:[row('foreign','adm2','enr1')]}]){
    source.enrollment.findUnique=async()=>({id:'enr1',admissionId:null,userId:'user1',programId:'program1',payments:[dual,linked],...change})
    await expect(readExplicitAdmissionLedger(source,'adm1')).rejects.toBeInstanceOf(TuitionCollectionOriginConflict)
  }
})

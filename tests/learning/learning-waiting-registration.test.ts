import {describe,expect,test} from 'bun:test'
import {projectWithoutPaidRefundClaims,waitingFinanceReady} from '../../src/lib/learning-waiting-registration'
const fee={id:'fee-1',purpose:'APPLICATION_FEE',status:'PAID',amount:30}
const tuition={id:'tui-1',purpose:'TUITION',status:'PAID',amount:350}
describe('financial eligibility for deferred enrollment',()=>{
  test('requires fee and tuition, including a fully settled bill',()=>{
    expect(waitingFinanceReady([fee],350,null)).toBe(false)
    expect(waitingFinanceReady([tuition],350,null)).toBe(false)
    expect(waitingFinanceReady([fee,tuition],350,null)).toBe(true)
    expect(waitingFinanceReady([fee,{...tuition,status:'UNPAID'}],350,null)).toBe(false)
  })
  test('uses the approved installment and waiver rules, not applications or unapproved waivers',()=>{
    const rows=[fee,{...tuition,status:'UNPAID',amount:250,originalAmount:350},{purpose:'TUITION_INSTALLMENT',status:'PAID',amount:100}]
    expect(waitingFinanceReady(rows,350,{status:'PENDING',approvedInitialAmount:100})).toBe(false)
    expect(waitingFinanceReady(rows,350,{status:'APPROVED',approvedInitialAmount:100})).toBe(true)
    expect(waitingFinanceReady([fee,{...tuition,status:'WAIVED',amount:0,originalAmount:350,waiverType:'FULL_SCHOLARSHIP',waiverStatus:'APPROVED',waivedAmount:350}],350,null)).toBe(true)
    expect(waitingFinanceReady([fee,{...tuition,status:'WAIVED',amount:0,originalAmount:350}],350,null)).toBe(false)
  })
  test('drops partial waiver attached to a PAID-refunded single row so full $100 replacement or approved installment is required',()=>{
    const mixed={id:'mix-1',purpose:'TUITION',status:'PAID',amount:70,originalAmount:100,waiverType:'PARTIAL_TUITION',waiverStatus:'APPROVED',waivedAmount:30}
    const refunded=new Set(['mix-1'])
    const projected=projectWithoutPaidRefundClaims([fee,mixed],refunded)
    expect(waitingFinanceReady(projected,100,null)).toBe(false)
    expect(waitingFinanceReady(projected,100,{status:'APPROVED',approvedInitialAmount:30})).toBe(false)
    expect(waitingFinanceReady([...projected,{id:'rep-70',purpose:'TUITION_INSTALLMENT',status:'PAID',amount:70}],100,null)).toBe(false)
    expect(waitingFinanceReady([...projected,{id:'rep-70',purpose:'TUITION_INSTALLMENT',status:'PAID',amount:70}],100,{status:'APPROVED',approvedInitialAmount:30})).toBe(true)
    expect(waitingFinanceReady([...projected,{id:'rep-100',purpose:'TUITION_INSTALLMENT',status:'PAID',amount:100}],100,null)).toBe(true)
  })
})

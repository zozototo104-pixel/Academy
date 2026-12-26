import {expect,test} from 'bun:test'
import {canRemindPayment,isExamDueToday,isLectureDueToday,orderTodayTasks} from '../../src/lib/campus-today'
const now=new Date('2026-12-20T14:00:00.000Z')
const time=(mins:number)=>new Date(now.getTime()+mins*60_000)
test('a payment waiting for proof review or waiver approval is not a payment reminder',()=>{
  expect(canRemindPayment({status:'UNPAID'})).toBe(true)
  for(const status of ['PAID','WAIVED'])expect(canRemindPayment({status})).toBe(false)
  for(const status of ['PENDING','ACCEPTED'])expect(canRemindPayment({status:'UNPAID',proofs:[{status}]})).toBe(false)
  for(const waiverStatus of ['REQUESTED','VERIFIED'])expect(canRemindPayment({status:'UNPAID',waiverStatus})).toBe(false)
})
test('exams need a real future close within 24 hours',()=>{
  expect(isExamDueToday(time(1440).toISOString(),now)).toBe(true)
  expect(isExamDueToday(time(1441).toISOString(),now)).toBe(false)
  expect(isExamDueToday(time(0).toISOString(),now)).toBe(false)
  expect(isExamDueToday('',now)).toBe(false)
})
test('postponed and cancelled sessions never become lecture reminders',()=>{
  const row={startsAt:time(30),endsAt:time(95),status:'SCHEDULED'}
  expect(isLectureDueToday(row,now)).toBe(true)
  expect(isLectureDueToday({...row,startsAt:time(31)},now)).toBe(false)
  for(const status of ['CANCELLED','RESCHEDULED','ENDED'])expect(isLectureDueToday({...row,status},now)).toBe(false)
})
test('ordering retains different programs and does not invent a deadline for reading',()=>{
  const read={kind:'reading' as const,programId:'a',resourceId:'a1',title:'اقرأ'}
  const exam={kind:'exam' as const,programId:'b',resourceId:'b1',title:'اختبار',dueAt:time(10).toISOString()}
  expect(orderTodayTasks([read,exam,read],[{id:'a',title:'أ'},{id:'b',title:'ب'}])).toEqual([
    {...exam,programTitle:'ب'},{...read,programTitle:'أ'},
  ])
})

test('assignments only remind the open, visible, outstanding work for this program',async()=>{
  const {assignmentReminders}=await import('../../src/lib/campus-today')
  const a={id:'w1',title:'واجب',programId:'p1',dueAt:time(60),opensAt:time(-60),promptVisible:true,submission:null}
  const tasks=assignmentReminders([a,{...a,programId:'p2'},{...a,promptVisible:false},{...a,opensAt:time(10)},
    {...a,dueAt:null},{...a,dueAt:time(-1)},{...a,dueAt:time(72*60+1)},{...a,submission:{status:'SUBMITTED'}},
    {...a,id:'w2',submission:{status:'NEEDS_REVISION'}}],'p1',now)
  expect(tasks.map(t=>t.resourceId)).toEqual(['w1','w2'])
  expect(tasks[0].dueAt).toBe(time(60).toISOString())
  expect(tasks[0]).not.toHaveProperty('submission')
})

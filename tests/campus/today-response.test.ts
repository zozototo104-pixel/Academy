import {expect,test} from 'bun:test'
import {decodeTodaySnapshot,recheckTodayArrival} from '../../src/components/campus/campus-today-response'

const now=Date.parse('2026-12-20T14:00:00.000Z')
const checkedAt=new Date(now).toISOString()
const row={kind:'exam',programId:'p1',programTitle:'نفس الاسم',resourceId:'e1',title:'امتحان',dueAt:new Date(now+60_000).toISOString()}
const snapshot=(accountId='student-one',tasks=[row])=>decodeTodaySnapshot({accountId,checkedAt,tasks},now)

test('a failed or malformed read is not an empty task list',()=>{
  expect(decodeTodaySnapshot({code:'TODAY_UNAVAILABLE'},now)).toBeNull()
  expect(snapshot('student-one',[])?.tasks).toEqual([])
})

test('arrival cannot use another account or another identically named program',()=>{
  const initial=snapshot()
  if(!initial) throw Error('missing fixture')
  const selection={accountId:initial.accountId,task:initial.tasks[0],destination:'faculty-exams'}
  expect(recheckTodayArrival(selection,snapshot(),now)?.programId).toBe('p1')
  expect(recheckTodayArrival(selection,snapshot('student-two'),now)).toBeNull()
  expect(recheckTodayArrival(selection,snapshot('student-one',[{...row,programId:'p2'}]),now)).toBeNull()
  expect(recheckTodayArrival(selection,snapshot('student-one',[]),now)).toBeNull()
})

test('a changed destination after deadline never opens the old hall',()=>{
  const initial=snapshot()
  if(!initial) throw Error('missing fixture')
  const selection={accountId:initial.accountId,task:initial.tasks[0],destination:'faculty-exams'}
  expect(recheckTodayArrival(selection,initial,now+61_000)).toBeNull()
})

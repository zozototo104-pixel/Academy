import {expect,test} from 'bun:test'
import {decodeTodaySnapshot,fetchTodaySnapshot,recheckTodayArrival} from '../../src/components/campus/campus-today-response'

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

test('arrival re-read cannot resolve a snapshot after a cancellation, even during response JSON',async()=>{
  const action=new AbortController()
  const resp=new Response(JSON.stringify({accountId:'new',checkedAt,tasks:[]}))
  resp.json=async()=>{
    action.abort()
    return {accountId:'new',checkedAt,tasks:[]}
  }
  const read=await fetchTodaySnapshot(action.signal,async(url,options)=>{
    expect(url).toBe('/api/campus/today')
    expect(options?.cache).toBe('no-store')
    expect(options?.credentials).toBe('same-origin')
    expect(options?.signal).toBe(action.signal)
    return resp
  })
  expect(read).toBeNull()
})

test('failed fetch cannot look like a valid empty result',async()=>{
  const signal=new AbortController().signal
  expect(await fetchTodaySnapshot(signal,async()=>new Response(null,{status:503}))).toBeNull()
  expect(await fetchTodaySnapshot(signal,async()=>new Response(JSON.stringify({accountId:'owned',checkedAt,tasks:[]})))).toEqual({accountId:'owned',checkedAt,tasks:[]})
})

test('an extended exam deadline invalidates the old journey',()=>{
  const initial=snapshot()
  if(!initial) throw Error('missing fixture')
  const selection={accountId:initial.accountId,task:initial.tasks[0],destination:'faculty-exams'}
  const moved=snapshot('student-one',[{...row,dueAt:new Date(now+120_000).toISOString()}])
  expect(recheckTodayArrival(selection,moved,now)).toBeNull()
})


test('a rescheduled supervisor appointment requires a fresh selection in either direction',()=>{
  const appointment={...row,kind:'meeting',title:'موعد إشراف',dueAt:new Date(now+600_000).toISOString()}
  const initial=snapshot('student-one',[appointment])
  if(!initial)throw Error('missing appointment')
  const selected={accountId:initial.accountId,task:initial.tasks[0],destination:'meetings'}
  expect(recheckTodayArrival(selected,initial,now)?.kind).toBe('meeting')
  for(const delta of [300_000,900_000]){
    const moved=snapshot('student-one',[{...appointment,dueAt:new Date(now+delta).toISOString()}])
    expect(recheckTodayArrival(selected,moved,now)).toBeNull()
  }
})

test('a changed lecture end or ended session cancels the arrival',()=>{
  const lecture={...row,kind:'lecture',endsAt:new Date(now+3600000).toISOString()}
  const at=(end:number)=>decodeTodaySnapshot({accountId:"student-one",checkedAt,tasks:[{...lecture,endsAt:new Date(now+end).toISOString()}]},now)
  const initial=at(3600000)!
  const selected={accountId:initial.accountId,task:initial.tasks[0],destination:'lecture-hall'}
  expect(recheckTodayArrival(selected,at(3500000),now)).toBeNull()
  expect(recheckTodayArrival(selected,at(0),now)).toBeNull()
})

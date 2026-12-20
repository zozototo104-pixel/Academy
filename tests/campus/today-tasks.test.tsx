import {expect,test} from 'bun:test'
import {readFileSync} from 'node:fs'
import {renderToStaticMarkup} from 'react-dom/server'
import {HallTodayTasks,TodayTasksBadge} from '../../src/components/campus/TodayTasksBadge'
import {shortPhrase,taskKey,todayTaskDestination,validTodayTasks} from '../../src/components/campus/campus-today-tasks'

const noop=()=>{}
const soon=(ms:number)=>new Date(Date.now()+ms).toISOString()
const tasks=[
  {kind:'exam',programId:'p1',programName:'دبلوم إدارة الأزمات',title:'امتحان الوحدة',dueAt:soon(2*3600_000),resourceId:'exam-1'},
  {kind:'payment',programId:'p2',programName:'ماجستير إدارة الأعمال',title:'فاتورة',dueAt:soon(26*3600_000),resourceId:'AACT-INV-2026-0065'},
] as const
const render=(props:object)=>renderToStaticMarkup(
  <TodayTasksBadge viewer="student" state={{status:'ready',tasks:[...tasks] as never}} onWalkSelf={noop} onWalkAuto={noop} {...props}/>)

test('one simple badge: few words about the top task, rest counted inside',()=>{
  const html=render({})
  expect(html).toContain('امتحان قرب يغلق')
  expect(html).toContain('باقي 2 ساعة')
  expect(html).toContain('و1 غيرها')
  expect(html).not.toContain('فاتورة قرب سدادها')
  expect(html).toContain('animate-pulse')
  expect(html).toContain('motion-reduce:animate-none')
  expect(html).toContain('pointer-events-auto')
  expect(render({viewer:'guest'})).toBe('')
  expect(render({viewer:'admin'})).toContain('امتحان قرب يغلق')
  expect(render({viewer:'supervisor'})).toContain('امتحان قرب يغلق')
  expect(render({state:{status:'ready',tasks:[]}})).toBe('')
})
test('read failure never claims there are no tasks',()=>{
  const failed=render({state:{status:'error'}})
  expect(failed).toContain('تعذّر التحقق من مهامك')
  expect(failed).not.toContain('لا مهام')
})
test('bounded type keeps programId/joinOpensAt, invoice ids and explicit general scope',()=>{
  const cleaned=validTodayTasks([
    {kind:'lecture',programId:'p1',programTitle:'برنامج',title:'محاضرة',dueAt:soon(10*60_000),joinOpensAt:soon(0),resourceId:'s1'},
    {kind:'payment',programId:'p1',programName:'برنامج',title:'فاتورة',dueAt:soon(3600_000),resourceId:'AACT-INV-2026-0065'},
    {kind:'review',scope:'general',title:'مراجعة عامة',dueAt:soon(3600_000),resourceId:'r1'},
    {kind:'exam',programName:'بلا هوية برنامج',title:'امتحان',dueAt:soon(3600_000),resourceId:'e1'},
    {kind:'exam',programId:'p1',programName:'برنامج',title:'رابط',dueAt:soon(3600_000),resourceId:'https://outside.invalid'},
    {kind:'admin',programId:'p1',programName:'برنامج',title:'مجهول',dueAt:soon(3600_000),resourceId:'x'},
    null,'junk',
  ])
  expect(cleaned).toHaveLength(3)
  expect(cleaned[0].joinOpensAt).toBeTruthy()
  expect(cleaned[0].programId).toBe('p1')
  expect(cleaned.find(t=>t.kind==='review')?.scope).toBe('general')
})
test('same program name, two programs: stable distinct selection keys',()=>{
  const cleaned=validTodayTasks([
    {kind:'exam',programId:'pa',programName:'نفس الاسم',title:'امتحان',dueAt:soon(3600_000),resourceId:'e1'},
    {kind:'exam',programId:'pb',programName:'نفس الاسم',title:'امتحان',dueAt:soon(3600_000),resourceId:'e1'},
  ])
  expect(cleaned).toHaveLength(2)
  expect(taskKey(cleaned[0])).not.toBe(taskKey(cleaned[1]))
  const source=readFileSync(new URL('../../src/components/campus/TodayTasksBadge.tsx',import.meta.url),'utf8')
  expect(source).not.toContain('chosen===task')
  expect(source).toContain('chosenKey===key')
  expect(source).not.toContain('href=')
  expect(source).not.toContain('fetch(')
})
test('near-dated only; expired first and routed to the appeals desk',()=>{
  const now=Date.now()
  const at=(ms:number)=>new Date(now+ms).toISOString()
  const cleaned=validTodayTasks([
    {kind:'payment',programId:'p',programName:'p',title:'far',dueAt:at(30*86400_000),resourceId:'a'},
    {kind:'payment',programId:'p',programName:'p',title:'undated',resourceId:'b'},
    {kind:'reading',programId:'p',programName:'p',title:'later',dueAt:at(10*3600_000),resourceId:'d'},
    {kind:'meeting',programId:'p',programName:'p',title:'soon',dueAt:at(10*60_000),resourceId:'e'},
    {kind:'reading',programId:'p',programName:'p',title:'واجب منتهٍ',dueAt:at(-3600_000),resourceId:'f'},
  ],now)
  expect(cleaned.map(t=>t.title)).toEqual(['واجب منتهٍ','soon','later','undated'])
  expect(todayTaskDestination(cleaned[0],now)).toBe('exams-appeals')
  const html=render({state:{status:'ready',tasks:cleaned}})
  expect(html).toContain('انتهى موعد واجب منتهٍ — راجع موظفة الالتماسات')
})
test('undated unpaid invoice shows as awaiting payment, after dated tasks, no invented date',()=>{
  const now=Date.now()
  const cleaned=validTodayTasks([
    {kind:'payment',programId:'p2',programName:'برنامج ثانٍ',title:'مراجعة فاتورة AACT-INV-1',resourceId:'AACT-INV-1'},
    {kind:'reading',programId:'p1',programName:'برنامج أول',title:'قراءة',dueAt:new Date(now+3600_000).toISOString(),resourceId:'r1'},
    {kind:'exam',programId:'p1',programName:'برنامج أول',title:'امتحان بلا تاريخ',resourceId:'e1'},
    {kind:'payment',programId:'p1',programName:'برنامج أول',title:'فاتورة بتاريخ فاسد',dueAt:'junk',resourceId:'AACT-INV-2'},
  ],now)
  expect(cleaned.map(t=>t.title)).toEqual(['قراءة','مراجعة فاتورة AACT-INV-1'])
  const invoice=cleaned[1]
  expect(invoice.dueAt).toBeNull()
  expect(invoice.programId).toBe('p2')
  expect(shortPhrase(invoice,now)).toBe('فاتورة بانتظار الدفع')
  expect(todayTaskDestination(invoice,now)).toBe('finance-scholarships')
  const html=render({state:{status:'ready',tasks:[invoice]}})
  expect(html).toContain('فاتورة بانتظار الدفع')
  expect(html).not.toContain('باقي')
  expect(html).not.toContain('تجاوز الموعد')
  // Revalidation on arrival/hall keeps the undated invoice.
  expect(validTodayTasks(cleaned,now).map(t=>t.title)).toEqual(['قراءة','مراجعة فاتورة AACT-INV-1'])
})
test('hall context shows that place tasks only',()=>{
  const cleaned=validTodayTasks([...tasks] as never)
  const html=renderToStaticMarkup(<HallTodayTasks tasks={cleaned} destination="faculty-exams" programId="p1"/>)
  expect(html).toContain('مهامك هنا')
  expect(html).toContain('امتحان الوحدة')
  expect(html).not.toContain('فاتورة')
})
test('arrival recheck: multi-program identity and a due time changed mid-walk',async()=>{
  const {decodeTodaySnapshot,recheckTodayArrival}=await import('../../src/components/campus/campus-today-response')
  const now=Date.parse('2026-12-20T14:00:00.000Z')
  const checkedAt=new Date(now).toISOString()
  const row=(programId:string,dueMs:number)=>({kind:'exam',programId,programTitle:'نفس الاسم',
    resourceId:'e1',title:'امتحان',dueAt:new Date(now+dueMs).toISOString()})
  const snap=(rows:unknown[],accountId='student-one')=>decodeTodaySnapshot({accountId,checkedAt,tasks:rows},now)
  const initial=snap([row('pa',3600_000),row('pb',7200_000)])
  if(!initial)throw Error('missing fixture')
  const chosen=initial.tasks.find(task=>task.programId==='pb')
  if(!chosen)throw Error('missing pb task')
  const selection={accountId:initial.accountId,task:chosen,destination:'faculty-exams'}
  // Same name and resource in two programs: arrival opens pb, never pa.
  expect(recheckTodayArrival(selection,snap([row('pa',3600_000),row('pb',7200_000)]),now)?.programId).toBe('pb')
  // pb resolved mid-walk: pa remaining must not substitute for it.
  expect(recheckTodayArrival(selection,snap([row('pa',3600_000)]),now)).toBeNull()
  // Due extended beyond the near window or expired mid-walk: old hall stays shut.
  expect(recheckTodayArrival(selection,snap([row('pb',48*3600_000)]),now)).toBeNull()
  expect(recheckTodayArrival(selection,snap([row('pb',-60_000)]),now)).toBeNull()
  // Due moved earlier but still open: fresh task is returned, hall may open.
  expect(recheckTodayArrival(selection,snap([row('pb',300_000)]),now)?.dueAt)
    .toBe(new Date(now+300_000).toISOString())
  // Expired task routed to appeals, then extended back: appeals walk is void.
  const expired=snap([row('pb',-60_000)])
  if(!expired)throw Error('missing expired fixture')
  const appeals={accountId:expired.accountId,task:expired.tasks[0],destination:'exams-appeals'}
  expect(recheckTodayArrival(appeals,snap([row('pb',3600_000)]),now)).toBeNull()
  expect(recheckTodayArrival(appeals,snap([row('pb',-120_000)]),now)?.programId).toBe('pb')
})

test('start is not expiry: live classes, advisor appointments and personal invitations retain their own destinations',()=>{
  const now=Date.now()
  const task={programId:'p1',programTitle:'البرنامج',resourceId:'a1',title:'لقاء',dueAt:new Date(now-60_000).toISOString(),endsAt:new Date(now+60_000).toISOString()}
  for(const [kind,scope,desk] of [['lecture','program','lecture-hall'],['meeting','program','meetings'],['meeting','general','lecturer']]){
    const input=[{...task,kind,scope}]
    const [active]=validTodayTasks(input,now)
    expect(todayTaskDestination(active,now)).toBe(desk)
    expect(render({state:{status:'ready',tasks:[active]}})).not.toContain('الالتماسات')
    expect(validTodayTasks(input,now+60_000)).toEqual([])
  }
  const [bill]=validTodayTasks([{...task,kind:'payment'}],now)
  expect(todayTaskDestination(bill,now)).toBe('finance-scholarships')
})

test('a due assignment routes to study and disappears once expired or unscoped',()=>{
  const row={...tasks[0],kind:'assignment',resourceId:'assignment-1'}
  const todo=validTodayTasks([row,{...row,scope:'general'},{...row,dueAt:soon(-1000)}])
  expect(todo).toHaveLength(1)
  expect(todayTaskDestination(todo[0])).toBe('study-hall')
})

test('financial reminder without a date cannot trigger or inflate the red badge',()=>{
  const invoice={...tasks[1],dueAt:null}
  const alone=render({state:{status:'ready',tasks:[invoice]}})
  expect(alone).toContain('تذكير مالي')
  expect(alone).not.toContain('animate-pulse')
  expect(alone).not.toContain('عليك اليوم')
  const mixed=render({state:{status:'ready',tasks:[invoice,tasks[0]]}})
  expect(mixed).toContain('عليك اليوم')
  expect(mixed).not.toContain('غيرها')
})

test('room and office tasks stay in the selected program even with identical names and resource ids',()=>{
  for(const [kind,destination] of [['assignment','study-hall'],['lecture','lecture-hall'],['exam','faculty-exams'],['payment','finance-scholarships']]){
    const records=validTodayTasks(['first','second'].map(programId=>({
      kind,programId,programTitle:'نفس البرنامج',title:'work-'+programId,resourceId:'same',dueAt:soon(600000),
    })))
    expect(records).toHaveLength(2)
    const panel=(programId?:string)=>renderToStaticMarkup(<HallTodayTasks tasks={records} destination={destination} programId={programId}/>)
    expect(panel()).toBe('')
    expect(panel('first')).toContain('work-first')
    expect(panel('first')).not.toContain('work-second')
    expect(panel('second')).toContain('work-second')
    expect(panel('unrelated')).toBe('')
  }
})

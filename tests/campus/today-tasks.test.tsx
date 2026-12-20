import {expect,test} from 'bun:test'
import {readFileSync} from 'node:fs'
import {renderToStaticMarkup} from 'react-dom/server'
import {TodayTasksBadge} from '../../src/components/campus/TodayTasksBadge'
import {validTodayTasks} from '../../src/components/campus/campus-today-tasks'

const noop=()=>{}
const tasks=[
  {kind:'reading',programName:'دبلوم إدارة الأزمات',title:'قراءة الوحدة الأولى',dueAt:new Date(Date.now()+2*3600_000).toISOString(),resourceId:'unit-1'},
  {kind:'payment',programName:'ماجستير إدارة الأعمال',title:'فاتورة تستلزم السداد',dueAt:new Date(Date.now()+26*3600_000).toISOString(),resourceId:'inv-9'},
] as const
const render=(props:object)=>renderToStaticMarkup(
  <TodayTasksBadge viewer="student" state={{status:'ready',tasks:[...tasks]}} onWalkSelf={noop} onWalkAuto={noop} {...props}/>)

test('red badge only for a student, with program names and real due time',()=>{
  const html=render({})
  expect(html).toContain('عليك اليوم')
  expect(html).toContain('bg-red-600')
  expect(html).toContain('>2<')
  expect(html).toContain('دبلوم إدارة الأزمات')
  expect(html).toContain('ماجستير إدارة الأعمال')
  expect(render({viewer:'guest'})).toBe('')
  expect(render({viewer:'admin'})).toContain('عليك اليوم')
  expect(render({viewer:'supervisor'})).toContain('عليك اليوم')
})
test('read failure never claims there are no tasks; empty ready state may',()=>{
  const failed=render({state:{status:'error'}})
  expect(failed).toContain('تعذّر التحقق من مهام اليوم')
  expect(failed).not.toContain('لا مهام')
  expect(render({state:{status:'ready',tasks:[]}})).toContain('لا مهام قريبة الموعد')
  expect(render({state:{status:'loading'}})).toContain('جارٍ التحقق من مهام اليوم')
})
test('bounded task type drops unknown kinds, generated links and bad records',()=>{
  const cleaned=validTodayTasks([
    ...tasks,
    {kind:'admin',programName:'x',title:'y',resourceId:'z'},
    {kind:'exam',programName:'x',title:'y',resourceId:'https://outside.invalid'},
    {kind:'exam',programName:'',title:'y',resourceId:'e1'},
    {kind:'exam',programName:'x',title:'y',dueAt:'not-a-date',resourceId:'e2'},
    null,'junk',
  ])
  expect(cleaned).toHaveLength(2)
  expect(cleaned.map(t=>t.kind)).toEqual(['reading','payment'])
  // The task source landed with programTitle/programId; the badge accepts it.
  expect(validTodayTasks([{kind:'exam',programId:'p1',programTitle:'برنامج الملك',title:'امتحان',dueAt:new Date(Date.now()+3600_000).toISOString(),resourceId:'e9'}])[0].programName).toBe('برنامج الملك')
})
test('badge source offers both walks and generates no links or actions',()=>{
  const source=readFileSync(new URL('../../src/components/campus/TodayTasksBadge.tsx',import.meta.url),'utf8')
  expect(source).toContain('أمشي بنفسي')
  expect(source).toContain('امشِ تلقائيًا')
  expect(source).toContain('todayTaskDestination')
  expect(source).toContain('pointer-events-auto')
  expect(source).toContain('motion-reduce:animate-none')
  expect(source).toContain('backdrop-blur')
  expect(source).not.toContain('href=')
  expect(source).not.toContain('fetch(')
})

test('near-dated only, sorted nearest first; far or undated never appears',()=>{
  const now=Date.now()
  const cleaned=validTodayTasks([
    {kind:'payment',programName:'p',title:'far',dueAt:new Date(now+30*86400_000).toISOString(),resourceId:'a'},
    {kind:'payment',programName:'p',title:'undated',resourceId:'b'},
    {kind:'exam',programName:'p',title:'closed',dueAt:new Date(now-3600_000).toISOString(),resourceId:'c'},
    {kind:'reading',programName:'p',title:'later',dueAt:new Date(now+10*3600_000).toISOString(),resourceId:'d'},
    {kind:'meeting',programName:'p',title:'soon',dueAt:new Date(now+10*60_000).toISOString(),resourceId:'e'},
    {kind:'appeal',programName:'p',title:'reply',dueAt:new Date(now+3600_000).toISOString(),resourceId:'f'},
  ],now)
  expect(cleaned.map(t=>t.title)).toEqual(['soon','reply','later'])
})

import {expect,test} from 'bun:test'
import {readFileSync} from 'node:fs'
import {renderToStaticMarkup} from 'react-dom/server'
import {TodayTasksBadge} from '../../src/components/campus/TodayTasksBadge'
import {validTodayTasks} from '../../src/components/campus/campus-today-tasks'

const noop=()=>{}
const tasks=[
  {kind:'reading',programName:'دبلوم إدارة الأزمات',title:'قراءة الوحدة الأولى',dueAt:'2026-12-20T18:00:00+02:00',resourceId:'unit-1'},
  {kind:'payment',programName:'ماجستير إدارة الأعمال',title:'فاتورة تستلزم السداد',dueAt:null,resourceId:'inv-9'},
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
  expect(render({viewer:'admin'})).toBe('')
})
test('read failure never claims there are no tasks; empty ready state may',()=>{
  const failed=render({state:{status:'error'}})
  expect(failed).toContain('تعذّر التحقق من مهام اليوم')
  expect(failed).not.toContain('لا مهام')
  expect(render({state:{status:'ready',tasks:[]}})).toContain('لا مهام مستحقة اليوم')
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
  expect(validTodayTasks([{kind:'exam',programId:'p1',programTitle:'برنامج الملك',title:'امتحان',resourceId:'e9'}])[0].programName).toBe('برنامج الملك')
})
test('badge source offers both walks and generates no links or actions',()=>{
  const source=readFileSync(new URL('../../src/components/campus/TodayTasksBadge.tsx',import.meta.url),'utf8')
  expect(source).toContain('أمشي بنفسي')
  expect(source).toContain('امشِ تلقائيًا')
  expect(source).toContain('campusTaskDestination')
  expect(source).not.toContain('href=')
  expect(source).not.toContain('fetch(')
})

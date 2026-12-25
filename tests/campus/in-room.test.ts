import { expect, test } from 'bun:test'
import { canOpenService, counterTarget, serviceSource } from '../../src/components/campus/CampusService'

test('only local unit and lecture identifiers mount inside the room', () => {
  for (const base of ['/unit/', '/campus/lectures/']) {
    expect(canOpenService(base + 'program-A_2')).toBe(true)
    for (const invalid of ['', '../admin', 'id/extra', 'id?programId=other', '%2fadmin', 'id#fragment']) {
      expect(canOpenService(base + invalid)).toBe(false)
    }
    expect(canOpenService('https://example.org' + base + 'id')).toBe(false)
  }
  for (const section of ['units', 'assignments', 'exams']) {
    expect(canOpenService('/dashboard/program/program-A?section=' + section)).toBe(true)
  }
})

test('cashier keeps the exact selected invoice and waiver action',()=>{
  expect(counterTarget('/dashboard?tab=payments&invoice=A%2FB&waiver=1')?.src)
    .toBe('/campus/counter/payments?invoice=A%2FB&waiver=1')
  expect(counterTarget('/dashboard?tab=payments&invoice=X&target=Y')).toBeNull()
  expect(counterTarget('/dashboard?tab=certs')?.src).toBe('/campus/counter/certs')
  expect(counterTarget('/apply?program=P')?.src).toBe('/apply?program=P')
})

test('staff tools preserve the selected section and reject account overrides',()=>{
  expect(counterTarget('/admin?tab=campus')?.src).toBe('/campus/counter/admin')
  for(const section of ['students','lectures','review']){
    const href='/supervisor?section='+section
    expect(counterTarget(href)?.src).toBe('/campus/counter'+href)
    expect(counterTarget(href+'&userId=other')).toBeNull()
  }
  expect(canOpenService('/admin?tab=users')).toBe(false)
})

test('study desk and lecture screen keep the chosen program inside campus', () => {
  for (const activity of ['assignments', 'exams']) {
    expect(serviceSource('/dashboard/program/qa-2?section=' + activity)).toBe('/campus/work/qa-2/' + activity)
    expect(serviceSource('/dashboard/program/qa-2?section=' + activity + '&userId=other')).toBeNull()
  }
  expect(serviceSource('/dashboard/program/qa-2?tab=lectures')).toBe('/campus/lectures/qa-2')
  expect(serviceSource('/exam/a?kind=final')).toBe('/exam/a?kind=final')
  for (const bad of ['/exam/a?try=2','/exam/a?kind=final&userId=x','//evil.org/exam/a','/exam/..','/campus/work/user/exams']) {
    expect(serviceSource(bad)).toBeNull()
  }
})

test('admin office opens one campus section and never a different administration tab',()=>{
  for(const section of ['now','study','requests','staff','announcements','voice','library','prices','graduation']){
    expect(serviceSource('/admin?tab=campus&section='+section)).toBe('/campus/counter/admin?section='+section)
  }
  expect(serviceSource('/admin?tab=campus&section=users')).toBeNull()
  expect(serviceSource('/admin?tab=campus&section=study&userId=other')).toBeNull()
})

test('lecture hall mounts only the two supported views inside the campus', () => {
  const board = '/campus/lectures/qa-2'
  expect(serviceSource(board + '?view=meetings')).toBe(board + '?view=meetings')
  expect(serviceSource(board + '?view=recordings')).toBe(board + '?view=recordings')
  for (const query of ['view=other', 'view=recordings&programId=other', 'view=meetings&view=recordings']) {
    expect(serviceSource(board + '?' + query)).toBeNull()
  }
})

test('cohort waiting card opens the official counter scoped to the selected program', () => {
  const href = '/campus/counter/cohorts?programId=human-A'
  expect(serviceSource(href)).toBe(href)
  expect(counterTarget(href)?.title).toBe('القبول والدفعات')
  expect(serviceSource(href+'&userId=other')).toBeNull()
  expect(serviceSource(href+'&programId=other')).toBeNull()
})

test('admin queues are exact in-room destinations', () => {
  for (const tab of ['admissions','lectures','finance','certs','academic-research','thesis','attempts','supervisors']) {
    const href = '/admin?tab='+tab
    expect(canOpenService(href)).toBe(true)
    expect(canOpenService(href+'&tab=users')).toBe(false)
  }
})

test('research and thesis mount distinct services and accept only a single program',()=>{
  expect(serviceSource('/dashboard?tab=researcher')).toBe('/campus/counter/researcher')
  expect(serviceSource('/dashboard/program/A_2?tab=thesis')).toBe('/campus/counter/thesis?programId=A_2')
  for(const url of ['/dashboard/program/A?tab=thesis&programId=B','/dashboard?tab=researcher&userId=other','/dashboard/program/../A?tab=thesis'])
    expect(serviceSource(url)).toBeNull()
})

test('semester review stays in the official programme tab without recursing or starting an exam',()=>{
  const href='/dashboard/program/p1?section=exams'
  expect(serviceSource(href)).toBe('/campus/work/p1/exams')
  expect(serviceSource(href,true)).toBe(href+'&campusProgramScope=1')
  expect(serviceSource('https://example.org'+href,true)).toBeNull()
  expect(serviceSource('/dashboard/program/p1?section=assignments',true)).toBe('/campus/work/p1/assignments')
})

test('the cashier opens only the selected tuition plan and rejects mixed targets', () => {
  const href = '/dashboard?tab=payments&plan=app-2'
  expect(serviceSource(href)).toBe('/campus/counter/payments?plan=app-2')
  for (const extra of ['&invoice=A', '&plan=app-1', '&userId=other', '/other', '#other']) {
    expect(serviceSource(href + extra)).toBeNull()
  }
})

test('a task can open one assignment in the room without choosing an account or an external target',()=>{
  const path='/campus/work/p-1/assignments?item=w-1'
  expect(serviceSource(path)).toBe(path)
  for(const invalid of [path+'&userId=other',path+'/extra',path+'#fragment',path.replace('w-1','../other')]){
    expect(serviceSource(invalid)).toBeNull()
  }
})

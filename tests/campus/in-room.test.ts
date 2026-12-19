import { expect, test } from 'bun:test'
import { canOpenService, counterTarget } from '../../src/components/campus/CampusService'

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

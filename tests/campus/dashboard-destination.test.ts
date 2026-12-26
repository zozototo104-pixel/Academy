import { expect, test } from 'bun:test'
import { dashboardDestination } from '../../src/lib/dashboard-destination'
import { pathForView, routeStateFromLocation } from '../../src/lib/app-routes'

test('official service links select the requested program and tab', () => {
  for (const tab of ['lectures','supervision','payments','thesis','certs','messages','guide','transcript']) {
    const url = new URL(pathForView('dashboard', {programId:'program-b',tab}),'https://example.invalid')
    expect(routeStateFromLocation(url.pathname,url.search).activeProgramId).toBe('program-b')
    expect(dashboardDestination(url.search,url.pathname)?.tab).toBe(tab)
  }
})
test('academic links open the nested service and plain dashboard does not auto-scroll',()=>{
  for(const content of ['books','guides','units','assignments','exams'])
    expect(dashboardDestination('?section='+content)).toEqual({tab:'programs',section:'content',content})
  for(const section of ['schedule','appeals'])
    expect(dashboardDestination('?section='+section)?.section).toBe(section)
  expect(dashboardDestination('','/dashboard')).toBeNull()
  expect(dashboardDestination('?tab=random')).toBeNull()
  expect(dashboardDestination('?section=random')).toBeNull()
})

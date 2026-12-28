import { expect, test } from 'bun:test'
import { campusReplyActionVisible, campusReplyActionScopeUnchanged } from '../../src/components/campus/campus-reply-action-scope'
import type { CampusContext } from '../../src/lib/campus-context'

const student: CampusContext = { role:'STUDENT', name:'Synthetic', cards:[], programs:[] }
const own = '/dashboard?tab=supervision'
const other = '/supervisor?section=students'

test('mixed actions retain only the current role and known programme at presentation', () => {
  const links = [other, '/api/files/private', '/pdf/certificates/private', '/admin?tab=certs',
    '/dashboard/program/absent?tab=supervision', 'https://outside.invalid/private', own]
  expect(links.filter(href => campusReplyActionVisible(href, student))).toEqual([own])
  const supervisor: CampusContext = { ...student, role:'SUPERVISOR' }
  expect(links.filter(href => campusReplyActionVisible(href, supervisor))).toEqual([other])
  expect(campusReplyActionScopeUnchanged(own, student, supervisor)).toBe(false)
})

test('guest presentation keeps public verification without exposing a private dashboard', () => {
  const guest: CampusContext = { ...student, role:'GUEST', name:null }
  expect(campusReplyActionVisible('/verify', guest)).toBe(true)
  expect(campusReplyActionVisible(own, guest)).toBe(false)
  expect(campusReplyActionVisible(other, guest)).toBe(false)
})

test('public reply links follow the current role policy without a selected programme', () => {
  for (const role of ['GUEST','UNVERIFIED','VISITOR','DISABLED','ADMIN','SUPERVISOR','STUDENT']) {
    const data = { ...student, role }
    for (const href of ['/verify','/contact','/apply?tab=track']) {
      expect(campusReplyActionVisible(href, data)).toBe(role !== 'DISABLED')
    }
    expect(campusReplyActionVisible('/apply?program=demo', data)).toBe(!['DISABLED','ADMIN','SUPERVISOR'].includes(role))
  }
})

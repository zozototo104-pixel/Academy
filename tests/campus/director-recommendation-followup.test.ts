import {expect,test} from 'bun:test'
import {canFileDirectorRecommendation} from '../../src/lib/campus-director-recommendations'

const stamp=(value:string)=>new Date('2026-12-20T'+value+'Z')
const start=stamp('15:00:00'),end=stamp('15:20:00'),enter=stamp('15:01:00')
const base={state:'IN_SESSION',startsAt:start,endsAt:end,enteredAt:enter,closedAt:null}

test('visited slots can finish paperwork after end or expiry without reopening the room',()=>{
  expect(canFileDirectorRecommendation(base,stamp('15:22:00'))).toBe(true)
  expect(canFileDirectorRecommendation({...base,state:'ENDED',closedAt:stamp('15:05:00')},stamp('15:30:00'))).toBe(true)
  expect(canFileDirectorRecommendation({...base,state:'ENDED',closedAt:stamp('15:05:00')},new Date('2026-12-21T15:05:00Z'))).toBe(false)
})

test('unattended or cancelled appointments never grant filing permission',()=>{
  expect(canFileDirectorRecommendation({...base,enteredAt:null},stamp('15:25:00'))).toBe(false)
  expect(canFileDirectorRecommendation({...base,state:'CANCELLED'},stamp('15:25:00'))).toBe(false)
  expect(canFileDirectorRecommendation({...base,enteredAt:end},stamp('15:25:00'))).toBe(false)
  expect(canFileDirectorRecommendation(base,stamp('15:00:00'))).toBe(false)
})

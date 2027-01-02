import {expect,test} from 'bun:test'
import {directorOfferedSlots,directorBookingProposal,directorInterviewStage} from '../../src/lib/campus-director-booking'

const now=new Date('2026-12-20T14:00:00.000Z')
const confirmed=[{caseId:'p1',type:'REOPEN_REJECTED',decidedAt:'2026-12-19T08:00:00.000Z'}]
const startsAt='2026-12-20T14:15:00.000Z'
const offered=directorOfferedSlots(JSON.stringify([startsAt]),now)
const proposal={caseId:'p1',caseType:'REOPEN_REJECTED',decidedAt:confirmed[0].decidedAt,startsAt,summary:'مراجعة قرار الالتماس'}

test('closed until the owner supplies valid slots without overlaps or calendar rollover',()=>{
  expect(directorOfferedSlots(undefined,now)).toEqual([])
  expect(directorOfferedSlots(JSON.stringify([startsAt,'2026-12-20T14:25:00.000Z']),now)).toEqual([])
  expect(directorOfferedSlots(JSON.stringify(['2027-02-30T14:15:00Z']),now)).toEqual([])
  expect(directorOfferedSlots(JSON.stringify(['2026-12-20T14:00:00Z','2027-01-10T12:00:00Z']),now)).toEqual([])
  expect(offered[0].endsAt).toBe('2026-12-20T14:35:00.000Z')
})

test('proposal rejects an unowned or changed decision, or a fabricated slot',()=>{
  expect(directorBookingProposal(proposal,confirmed,offered)).toEqual(proposal)
  expect(directorBookingProposal(proposal,[],offered)).toBeNull()
  expect(directorBookingProposal({...proposal,decidedAt:'2026-12-18T08:00:00.000Z'},confirmed,offered)).toBeNull()
  expect(directorBookingProposal({...proposal,startsAt:'2026-12-20T14:16:00.000Z'},confirmed,offered)).toBeNull()
})

test('entry cannot be early or exactly at the end of the individual session',()=>{
  expect(directorInterviewStage(offered[0],new Date('2026-12-20T14:14:59.999Z'))).toBe('waiting')
  expect(directorInterviewStage(offered[0],new Date(startsAt))).toBe('ready')
  expect(directorInterviewStage(offered[0],new Date(offered[0].endsAt))).toBe('closed')
})

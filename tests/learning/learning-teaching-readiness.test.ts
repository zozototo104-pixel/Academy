import {describe,expect,test} from 'bun:test'
import {liveTeachingLinkValid,firstTeachingSessionErrors,teachingSessionFingerprint} from '../../src/lib/learning-teaching-readiness'
const now=new Date('2026-12-05T10:00:00Z'),start=new Date('2026-12-05T11:00:00Z'),end=new Date('2026-12-05T12:00:00Z')
const cohort={id:'c',programId:'p',scheduledStartAt:start}
const staff={id:'s',role:'SUPERVISOR',status:'ACTIVE',name:'Teacher'}
const session={id:'l',title:'First class',startsAt:start,endsAt:end,status:'SCHEDULED',provider:'ZOOM',deliveryMode:'EXTERNAL_LINK',meetingUrl:'https://us02web.zoom.us/j/12345678901',meetingPasscode:'example',lecturerId:null,updatedAt:now,series:{id:'series',active:true,programId:'p',cohortId:'c',supervisorId:'s',updatedAt:now},lecturer:null}
describe('first teaching session readiness',()=>{
  test('checks actual live teaching links, not marketing pages',()=>{
    expect(liveTeachingLinkValid('ZOOM',session.meetingUrl)).toBe(true)
    expect(liveTeachingLinkValid('ZOOM','https://zoom.us/pricing')).toBe(false)
    expect(liveTeachingLinkValid('OTHER','https://zoom.us/pricing')).toBe(false)
    expect(liveTeachingLinkValid('ZOOM','https://zoom.us/j/pricing')).toBe(false)
    expect(liveTeachingLinkValid('ZOOM','https://zoom.us.attacker.test/j/123456789')).toBe(false)
    expect(liveTeachingLinkValid('MEET','https://meet.google.com/abc-defg-hij')).toBe(true)
    expect(liveTeachingLinkValid('MEET','https://meet.google.com/')).toBe(false)
    expect(liveTeachingLinkValid('OTHER','http://example.test/meeting')).toBe(false)
  })
  test('rejects wrong cohort, expired or cancelled meetings and inactive lecturer',()=>{
    expect(firstTeachingSessionErrors(session,staff,cohort,now)).toEqual([])
    expect(firstTeachingSessionErrors(null,staff,cohort,now)).toContain('firstLectureMissing')
    expect(firstTeachingSessionErrors({...session,status:'CANCELLED'},staff,cohort,now)).toContain('lectureTime')
    expect(firstTeachingSessionErrors(session,staff,{...cohort,id:'other'},now)).toContain('lectureScope')
    expect(firstTeachingSessionErrors(session,{...staff,status:'SUSPENDED'},cohort,now)).toContain('lecturerInactive')
    expect(firstTeachingSessionErrors(session,staff,cohort,end)).toContain('lectureTime')
  })
  test('protected Zoom requires the original passcode and a numeric join URL',()=>{
    const protectedSession={...session,meetingUrl:session.meetingUrl+'?pwd=encrypted-invitation-token'}
    expect(firstTeachingSessionErrors({...protectedSession,meetingPasscode:null},staff,cohort,now)).toContain('lecturePasscode')
    expect(firstTeachingSessionErrors({...protectedSession,meetingPasscode:'   '},staff,cohort,now)).toContain('lecturePasscode')
    expect(firstTeachingSessionErrors(protectedSession,staff,cohort,now)).toEqual([])
    expect(firstTeachingSessionErrors({...protectedSession,provider:'OTHER',meetingPasscode:null},staff,cohort,now)).toContain('lecturePasscode')
    expect(firstTeachingSessionErrors({...protectedSession,provider:'OTHER'},staff,cohort,now)).toEqual([])
    expect(firstTeachingSessionErrors({...session,provider:'OTHER',meetingUrl:'https://example.test/meeting',meetingPasscode:null},staff,cohort,now)).toEqual([])
    expect(firstTeachingSessionErrors({...session,meetingPasscode:null},staff,cohort,now)).toEqual([])
    expect(liveTeachingLinkValid('ZOOM','https://zoom.us/my/teacher')).toBe(false)
    expect(liveTeachingLinkValid('ZOOM','https://zoom.us/wc/join/123456789')).toBe(false)
    expect(teachingSessionFingerprint({...session,meetingPasscode:'changed'},staff)).not.toBe(teachingSessionFingerprint(session,staff))
  })
  test('any change in link, dates or instructor invalidates a previous approval',()=>{
    const before=teachingSessionFingerprint(session,staff)
    expect(before).toHaveLength(64)
    expect(teachingSessionFingerprint({...session,meetingUrl:'https://zoom.us/j/123456789'},staff)).not.toBe(before)
    expect(teachingSessionFingerprint({...session,endsAt:new Date(end.getTime()+1000)},staff)).not.toBe(before)
    expect(teachingSessionFingerprint(session,{...staff,id:'other'})).not.toBe(before)
  })
})

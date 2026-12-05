import {describe,expect,test} from 'bun:test'
import {launchErrors} from '../../src/lib/learning-launch-policy'
const now=new Date('2026-12-05T10:00:00Z')
const c={status:'SCHEDULE_APPROVED',activatedAt:null,scheduledStartAt:new Date('2026-12-05T09:00:00Z'),plannedStartAt:null,startPolicy:'MINIMUM' as const,planRevision:2,minimumStudents:2,maximumStudents:5}
const p={revision:2,status:'APPROVED',deferredEnrollmentEnabled:true,programActive:true,academicApproved:true,supervisorActive:true}
describe('deferred cohort launch guards',()=>{
  test('requires due approved cohort and current opted-in academic plan',()=>{
    expect(launchErrors(c,p,2,2,0,now)).toEqual([])
    expect(launchErrors({...c,scheduledStartAt:new Date('2026-12-06')},p,2,2,0,now)).toContain('scheduledStartAt')
    expect(launchErrors(c,{...p,deferredEnrollmentEnabled:false},2,2,0,now)).toContain('planRevision')
    expect(launchErrors(c,{...p,revision:3},2,2,0,now)).toContain('planRevision')
    expect(launchErrors(c,{...p,academicApproved:false},2,2,0,now)).toContain('academicReadiness')
    expect(launchErrors({...c,activatedAt:now},p,2,2,0,now)).toContain('invalidCohortState')
  })
  test('requires eligible members and never reactivates existing studies',()=>{
    expect(launchErrors(c,p,1,2,0,now)).toContain('ineligibleRegistration')
    expect(launchErrors(c,p,6,6,0,now)).toContain('maximumStudents')
    expect(launchErrors(c,p,2,2,1,now)).toContain('existingStudyMembers')
  })
})

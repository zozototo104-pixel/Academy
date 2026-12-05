import {describe,expect,test} from 'bun:test'
import {launchErrors} from '../../src/lib/learning-launch-policy'
const now=new Date('2026-12-05T10:00:00Z')
const c={status:'SCHEDULE_APPROVED',activatedAt:null,scheduledStartAt:new Date('2026-12-05T09:00:00Z'),plannedStartAt:null,startPolicy:'MINIMUM' as const,planRevision:2,minimumStudents:2,maximumStudents:5}
const p={revision:2,status:'APPROVED',deferredEnrollmentEnabled:true,programActive:true,academicApproved:true,supervisorActive:true,teachingMode:'SELF_STUDY',contentPolicy:'PRELOADED',firstTeachingApproved:false}
describe('deferred cohort launch guards',()=>{
  test('requires due approved cohort and current opted-in academic plan',()=>{
    expect(launchErrors(c,p,2,2,0,now)).toEqual([])
    expect(launchErrors({...c,scheduledStartAt:new Date('2026-12-06')},p,2,2,0,now)).toContain('scheduledStartAt')
    expect(launchErrors(c,{...p,deferredEnrollmentEnabled:false},2,2,0,now)).toContain('planRevision')
    expect(launchErrors(c,{...p,revision:3},2,2,0,now)).toContain('planRevision')
    expect(launchErrors(c,{...p,academicApproved:false},2,2,0,now)).toContain('academicReadiness')
    expect(launchErrors({...c,activatedAt:now},p,2,2,0,now)).toContain('invalidCohortState')
  })
  test('only opted-in progressive human or hybrid study uses current first-lecture approval',()=>{
    for(const teachingMode of ['HUMAN_LED','HYBRID'])for(const contentPolicy of ['PROGRESSIVE','LECTURER_MATERIALS','MIXED']){
      const flexible={...p,teachingMode,contentPolicy,academicApproved:false,firstTeachingApproved:true}
      expect(launchErrors(c,flexible,2,2,0,now)).toEqual([])
      expect(launchErrors(c,{...flexible,firstTeachingApproved:false},2,2,0,now)).toContain('teachingReadiness')
      expect(launchErrors(c,{...flexible,academicApproved:true,firstTeachingApproved:false},2,2,0,now)).toContain('teachingReadiness')
      expect(launchErrors(c,{...flexible,programActive:false},2,2,0,now)).toContain('academicReadiness')
      expect(launchErrors(c,{...flexible,supervisorActive:false},2,2,0,now)).toContain('academicReadiness')
      expect(launchErrors(c,{...flexible,deferredEnrollmentEnabled:false},2,2,0,now)).toContain('planRevision')
    }
    for(const plan of [{...p,teachingMode:'HUMAN_LED'},{...p,teachingMode:'HYBRID'},{...p,contentPolicy:'PROGRESSIVE'}]){
      expect(launchErrors(c,{...plan,academicApproved:false,firstTeachingApproved:true},2,2,0,now)).toContain('academicReadiness')
      expect(launchErrors(c,plan,2,2,0,now)).toEqual([])
    }
  })
  test('requires eligible members and never reactivates existing studies',()=>{
    expect(launchErrors(c,p,1,2,0,now)).toContain('ineligibleRegistration')
    expect(launchErrors(c,p,6,6,0,now)).toContain('maximumStudents')
    expect(launchErrors(c,p,2,2,1,now)).toContain('existingStudyMembers')
  })
})

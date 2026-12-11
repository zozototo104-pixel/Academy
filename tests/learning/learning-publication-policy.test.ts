import {describe,expect,test} from 'bun:test'
import {earlyPublicationErrors} from '../../src/lib/learning-publication-policy'
const actor={id:'a',role:'ADMIN'}
const plan={supervisorId:'s',status:'APPROVED' as const,teachingMode:'HUMAN_LED' as const,contentPolicy:'PROGRESSIVE' as const,startPolicy:'MINIMUM' as const,minimumStudents:10,maximumStudents:20,plannedStartAt:null,outline:'Lecturer syllabus and hours',assessmentPlan:'Current academic rules',deferredEnrollmentEnabled:false}
const program={category:'DIPLOMA',active:false,registrationStatus:'CLOSED',description:'A detailed approved description of the academic program.',admissionRules:{minEducation:'HIGH_SCHOOL'},semestersCount:2,hours:90,price:350,academicApproved:false,academicReadinessStatus:'NEEDS_PREPARATION'}
describe('early registration publication',()=>{
  test('a new approved human plan may open applications without books or academic approval',()=>{
    expect(earlyPublicationErrors(actor,plan,program,true,0,0)).toEqual([])
  })
  test('never converts an existing program population or the legacy delivery mode',()=>{
    expect(earlyPublicationErrors(actor,plan,program,true,1,0)).toContain('existingStudents')
    expect(earlyPublicationErrors(actor,plan,program,true,0,1)).toContain('existingStudents')
    expect(earlyPublicationErrors(actor,plan,{...program,active:true,registrationStatus:'OPEN'},true,0,0)).toContain('alreadyOpen')
    expect(earlyPublicationErrors(actor,{...plan,teachingMode:'SELF_STUDY'},program,true,0,0)).toContain('progressivePlan')
    expect(earlyPublicationErrors(actor,{...plan,status:'DRAFT'},program,true,0,0)).toContain('approvedPlan')
    expect(earlyPublicationErrors({id:'s',role:'SUPERVISOR'},plan,program,true,0,0)).toContain('admin')
  })
  test('requires complete advertised programme conditions, without marking the curriculum ready',()=>{
    expect(earlyPublicationErrors(actor,plan,{...program,admissionRules:{},semestersCount:null,hours:null,price:null},true,0,0)).toEqual(['admissionRules','semesters','hours','price'])
  })
})

import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { exactSupervisorTarget, isSupervisorServiceHref, parseSupervisorTarget, supervisorServiceHref, supervisorTargetFromParams } from '../../src/lib/supervisor-service-target'
import { canOpenService, serviceSource } from '../../src/components/campus/CampusService'
const student = { studentId:'qa-a',programId:'p-one',admissionId:'adm-one',fullName:'طالب اختبار',programTitle:'برنامج أول',reference:'AA-QA-1' }
const otherProgram = { ...student,programId:'p-two',admissionId:'adm-two',programTitle:'برنامج ثان',reference:'AA-QA-2' }
const otherStudent = { ...student,studentId:'qa-b',admissionId:'adm-three',fullName:'طالب آخر',reference:'AA-QA-3' }
describe('supervisor navigation never selects a guessed student or program',()=>{
 test('exact current name or public reference only; no first-match fallback',()=>{
  expect(exactSupervisorTarget('افتح بطاقة طالب اختبار', [student,otherStudent])).toEqual(student)
  expect(exactSupervisorTarget('افتح بطاقة طالب', [student,otherStudent])).toBeNull()
  expect(exactSupervisorTarget('افتح بطاقة طالب اختبار', [student,otherProgram])).toBeNull()
  expect(exactSupervisorTarget('افتح بطاقة طالب اختبار', [student,otherProgram],'p-two')).toEqual(otherProgram)
  expect(exactSupervisorTarget('افتح الطلب AA-QA-1', [student,otherProgram])).toEqual(student)
  expect(exactSupervisorTarget('افتح طالب اختبار وطالب آخر', [student,otherStudent])).toBeNull()
  expect(exactSupervisorTarget('افتح طالب اختبار', [student],'foreign-program')).toBeNull()
 })
 test('official scoped link is strictly allowlisted; unknown/duplicate fields fail closed',()=>{
  const href=supervisorServiceHref(student,'review')
  expect(canOpenService(href)).toBe(true);expect(isSupervisorServiceHref(href)).toBe(true);expect(serviceSource(href)).toBe(href)
  expect(canOpenService(href+'&action=APPROVE')).toBe(false);expect(canOpenService(href+'&programId=p-two')).toBe(false);expect(canOpenService('https://evil.example'+href)).toBe(false)
  expect(parseSupervisorTarget({...student,studentId:'//evil'})).toBeNull()
  expect(supervisorTargetFromParams(new URLSearchParams('studentId=a&programId=p&admissionId=x&studentId=b'))).toEqual({requested:true,target:null})
 })
 test('AI understands the closed action and server owns target resolution + guards before returning action',()=>{
  const intent=readFileSync('src/lib/campus-shared-understanding.ts','utf8'),route=readFileSync('src/app/api/campus/talk/route.ts','utf8'),counter=readFileSync('src/app/campus/counter/[desk]/page.tsx','utf8')
  expect(intent).toContain('openStudentRecord أو openStudentAppeals')
  expect(route).toContain('readBoundSupervisorServiceTarget(scope,invocation.operationText,field)')
  expect(route).toContain('fresh.href!==target.href')
  expect(route).toContain('operationActions.set(JSON.stringify(operation),[{href:target.href,label:target.label}])')
  expect(counter).toContain('!await verifySupervisorServiceTarget(user,target)')
  expect(counter).toContain('<SupervisorGradeReviewTab key={target.admissionId} target={target}/>');expect(counter).toContain('<SupervisorView key={target.admissionId} target={target}/>')
  const view=readFileSync('src/components/aact/SupervisorView.tsx','utf8')
  expect(view).toContain("filter(s=>!target||s.key==='students'||s.key==='review')")
  expect(view).toContain('{!target && <TabsTrigger value="lectures"')
  expect(view).toContain('if(target)return\n    setRosterLoading(true)')
  expect(view).toContain('target.admissionId && s.userId===target.studentId && s.programId===target.programId')
 })
})

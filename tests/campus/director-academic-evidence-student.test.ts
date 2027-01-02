import { expect, test } from 'bun:test'
import type { AcademicCase } from '../../src/lib/campus-director-academic-evidence'
import { readDirectorAcademicEvidence, unsupportedAcademicSources } from '../../src/lib/campus-director-academic-evidence'

const now = new Date(5000)
const item: AcademicCase = { ownerId: 'student', programId: 'p', source: 'UNIT', caseId: 'a', semester: 1, enrollmentId: 'e' }
function fixture() {
  const student = { id: 'student', email:'test@example.invalid', role:'STUDENT', status:'ACTIVE', emailVerifiedAt: now as Date|null }
  const enrollment = {
    id:'e', userId:'student', programId:'p', cohortCurriculumVersionId:'v',
    cohortCurriculumVersion:{ id:'v', activatedAt:new Date(1), cohort:{ id:'group', activatedAt:new Date(2), programId:'p', status:'SCHEDULE_APPROVED' } },
    cohortMemberships:[{cohortId:'group',createdAt:new Date(3)}],
  }
  let status = 'PENDING'
  let note = 'رفض'
  function attempt(where: any) {
    if (where.id!=='a'||where.userId!=='student'||where.status!=='GRADED') return null
    const target = where.exam.unit ?? where.exam
    if (target.programId!=='p'||target.semester!==1) return null
    if (where.exam.unit) {
      if (target.id!==undefined && target.id!=='unit') return null
      if (target.cohortCurriculumVersion && target.cohortCurriculumVersion.cohortId!=='group') return null
      if (!(target.OR??[target]).some((entry:any)=>entry.cohortCurriculumVersionId==='v')) return null
    }
    return { appealStatus:status, appealResponse:note, score:22, finalScore:97 }
  }
  const reader = {
    user:{ findUnique:async({where}:any)=>where.id===student.id?student:null },
    enrollment:{ findUnique:async({where}:any)=>where.userId_programId.programId==='p'&&where.userId_programId.userId===student.id?enrollment:null },
    examAttempt:{ findFirst:async({where}:any)=>attempt(where) },
    programExamAttempt:{ findFirst:async({where}:any)=>attempt(where) },
    exceptionalReview:{ findFirst:async({where}:any)=>where.id==='a'&&where.enrollmentId==='e'&&where.semester===1&&where.userId==='student'&&where.programId==='p'
      ? { status, decidedById:'admin', decidedAt:new Date(4000), createdAt:new Date(1000), decisionNote:note } : null },
  } as unknown as Parameters<typeof readDirectorAcademicEvidence>[1]
  return {
    student,enrollment,
    read:(changes:Partial<AcademicCase>={})=>readDirectorAcademicEvidence({...item,...changes},reader,now),
    set:(value:string,response='')=>{status=value;note=response},
  }
}

for (const source of ['UNIT','SEMESTER'] as const) {
  test(source+' reads the official status without inferring an outcome from score or text',async()=>{
    const {read,set,student}=fixture()
    for (const status of ['PENDING','REVIEWED'] as const) {
      for (const text of ['تم رفض الالتماس','تم قبول الالتماس واعتماد الدرجة']) {
        set(status,text)
        expect(await read({source})).toEqual({source,state:status,rejection:null,execution:null})
      }
    }
    for (const patch of [{ownerId:'other'},{programId:'other'},{semester:2},{enrollmentId:'other'},{caseId:'other'},
      {caseDecidedAt:now},{cohortId:'other'},{unitId:'other'}]) expect(await read({source,...patch})).toBeNull()
    for (const state of ['NONE','REJECTED','APPROVED']) {
      set(state)
      expect(await read({source})).toBeNull()
    }
    set('REVIEWED')
    student.status='DISABLED'
    expect(await read({source})).toBeNull()
    student.status='ACTIVE'
    student.emailVerifiedAt=null
    expect(await read({source})).toBeNull()
  })
}
test('a released cohort cannot expose the previous version, even on the same program',async()=>{
  const {read,enrollment}=fixture()
  expect((await read({cohortId:'group',unitId:'unit'}))?.state).toBe('PENDING')
  enrollment.cohortMemberships=[]
  expect(await read({cohortId:'group'})).toBeNull()
  expect(await read()).toBeNull()
})
test('exceptional decisions are notes only, unsupported claims are not appeals',async()=>{
  const {read,set}=fixture()
  set('DECIDED','تم تغيير الدرجة')
  expect(await read({source:'EXCEPTIONAL'})).toEqual({source:'EXCEPTIONAL',state:'DECIDED',execution:null,rejection:null})
  expect(await read({source:'EXCEPTIONAL',semester:2})).toBeNull()
  for (const source of unsupportedAcademicSources) expect(await read({source})).toBeNull()
})

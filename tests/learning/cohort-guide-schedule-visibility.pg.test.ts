import { beforeAll, afterAll, expect, mock, test } from 'bun:test'
import { PrismaClient, type StudyScheduleItemType } from '@prisma/client'
import { NextRequest } from 'next/server'

// Only disposable, loopback CI databases. No external requests or notifications.
const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url && (new URL(url).hostname !== '127.0.0.1' || new URL(url).pathname !== '/flexible_ci')) throw Error('Dedicated local flexible_ci required')
const pg = url ? test : test.skip
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const prefix = 'guide-schedule-' + crypto.randomUUID() + '-'
const key = (s: string) => prefix + s
let actor = key('studentA')
mock.module('@/lib/auth', () => ({ requireUser: async () => ({ id: actor }) }))
mock.module('@/lib/db', () => ({ db }))
const guideRoute = await import('../../src/app/api/study-guides/route')
const scheduleRoute = await import('../../src/app/api/study-schedule/route')
const program = key('progressive'), plain = key('plain')
const createdAt = new Date('2026-01-01T12:00:00Z')
const generic = { title: 'خطة التعلم', overview: 'دليل دراسي منظم للقراءة.' }
const guide = (name: string, unit: string | null, top: string[], section: string[], programId = program) => ({
  ...generic, id: key(name), programId, unitId: unit && key(unit), semester: 1, status: 'PUBLISHED',
  sourceKnowledgeIds: JSON.stringify(top.map(key)),
  sections: JSON.stringify([{ title: 'القراءة', summary: 'قراءة النص المقرر.', sourceKnowledgeIds: section.map(key) }]),
})
const schedule = (name: string, type: StudyScheduleItemType, ref: { unitId?: string; studyGuideId?: string; assignmentId?: string; examId?: string } = {}, programId = program) => ({
  id: key(name), programId, semester: 1, week: 1, type, title: generic.title, status: 'PUBLISHED' as const,
  ...Object.fromEntries(Object.entries(ref).map(([k,v]) => [k,key(v)])),
})

beforeAll(async () => {
  if (!url) return
  const users = ['studentA','studentB','legacy','ai','teacher']
  await db.user.createMany({ data: users.map(s => ({ id: key(s), name: 'QA fixture', email: key(s)+'@example.test', password: 'fixture', role: s==='teacher' ? 'SUPERVISOR':'STUDENT' })) })
  await db.program.createMany({ data: [program,plain].map(id => ({ id, slug: id, titleAr: id, description:'QA', category:'DIPLOMA' })) })
  await db.programLearningPlan.create({ data: { programId:program, supervisorId:key('teacher'), teachingMode:'HUMAN_LED', progressiveMaterialsEnabled:true, contentPolicy:'PROGRESSIVE', approvedAt:createdAt, status:'APPROVED' } })
  await db.learningCohort.createMany({ data:['A','B'].map(s => ({ id:key(s), programId:program, title:s, planRevision:1, startPolicy:'MANUAL' as const, status:'SCHEDULE_APPROVED' as const, scheduledStartAt:createdAt, activatedAt:createdAt })) })
  for (const s of ['studentA','studentB','legacy','ai']) {
    const enrollment = await db.enrollment.create({ data: { userId:key(s), programId:program, createdAt, status:s==='legacy' ? 'CERTIFIED':'ACTIVE',
      legacyBookAccess:s==='legacy', studyMode:s==='ai' ? 'AI_SELF_STUDY' : s==='legacy' ? null:'HUMAN_LECTURER' } })
    if (s==='studentA' || s==='studentB') await db.learningCohortMember.create({ data:{ enrollmentId:enrollment.id, cohortId:key(s.slice(-1)) } })
  }
  await db.enrollment.create({ data:{ userId:key('studentA'), programId:plain, createdAt } })
  for (const s of ['A','B','legacy']) {
    await db.book.create({ data:{ id:key('book'+s), programId:program, title:'كتاب تجريبي', availableToLegacyStudents:s==='legacy' } })
    await db.bookKnowledgeItem.create({ data:{ id:key('k'+s), programId:program, bookId:key('book'+s), title:'موضوع', summary:'موضوع دراسي' } })
    await db.unit.create({ data:{ id:key('unit'+s), programId:program, semester:1, order:1, title:'وحدة', content:'[]', sourceBookId:key('book'+s), status:'APPROVED' } })
    if (s!=='legacy') await db.learningMaterialMilestone.create({ data:{ id:key('release'+s), programId:program, title:'مواد', semester:1, dueAt:createdAt,
      releasedAt:createdAt, status:'CONFIRMED', bookId:key('book'+s), releaseCohortId:key(s) } })
  }
  await db.unit.createMany({ data: ['mixedUnit','missingUnit','malformedUnit'].map((id,index) => ({
    id:key(id), programId:program, semester:1, order:4+index, title:'وحدة', content:'[]', sourceBookId:key('bookA'), status:'APPROVED',
  })) })
  await db.programStudyGuide.createMany({ data:[
    guide('guideA','unitA',[],[]), guide('guideB','unitB',[],[]), guide('aggregate',null,['kA'],['kA']),
    guide('mixed','mixedUnit',['kA'],['kB']), guide('missing','missingUnit',[],['nonexistent']),
    {...guide('noSectionEvidence',null,['kA'],[]),semester:2}, {...guide('noSource',null,[],[]),semester:3}, guide('legacyGuide','unitlegacy',[],[]),
    guide('unrestricted',null,[],[],plain),
    {...guide('malformed','malformedUnit',[],[]),sourceKnowledgeIds:'not-json'},
  ] })
  await db.programAssignment.createMany({ data:[
    { id:key('assignmentA'), programId:program, unitId:key('unitA'), title:'واجب', description:'تدريب', sourceKnowledgeIds:[key('kA')] },
    { id:key('assignmentMixed'), programId:program, unitId:key('unitA'), title:'واجب', description:'تدريب', sourceKnowledgeIds:[key('kB')] },
  ] })
  await db.programExam.create({ data:{ id:key('exam'), programId:program, title:'امتحان فصلي', status:'READY' } })
  await db.studyScheduleItem.createMany({ data:[
    schedule('sUnitA','UNIT',{unitId:'unitA'}), {...schedule('sUnitB','UNIT',{unitId:'unitB'}),week:3},
    schedule('sGuide','STUDY_GUIDE',{studyGuideId:'aggregate'}),
    schedule('sMixed','READING',{unitId:'unitA',studyGuideId:'mixed'}),
    schedule('sAssignment','ASSIGNMENT',{assignmentId:'assignmentA'}),
    schedule('sAssignmentMixed','ASSIGNMENT',{assignmentId:'assignmentMixed'}),
    schedule('sNoSource','READING'), schedule('plainSchedule','READING',{},plain),
    {...schedule('sExam','EXAM',{examId:'exam'}),semester:2},
  ] })
})
afterAll(async () => {
  if (url) {
    await db.learningMaterialMilestone.deleteMany({ where:{programId:program} })
    await db.learningCohortMember.deleteMany({ where:{cohortId:{in:[key('A'),key('B')]}} })
    await db.enrollment.deleteMany({ where:{programId:{in:[program,plain]}} })
    await db.program.deleteMany({ where:{id:{in:[program,plain]}} })
    await db.user.deleteMany({ where:{id:{in:['studentA','studentB','legacy','ai','teacher'].map(key)}} })
  }
  await db.$disconnect()
})
async function payload(type: 'guides'|'items', user: string, p?: string, semester?: number) {
  actor=key(user)
  const route = type==='guides' ? guideRoute : scheduleRoute
  const response = await route.GET(new NextRequest('http://localhost/api/test'+(p ? '?programId='+p : '')+(semester ? '&semester='+semester : '')))
  expect(response.status).toBe(200)
  return (await response.json())[type] as { id:string;targetDate?:string }[]
}
function ids(rows: {id:string}[]) { return rows.map(r => r.id.slice(prefix.length)).sort() }
pg('published guides follow current book audience; a mixed, missing or malformed source makes the entire derived guide unavailable', async () => {
  expect(ids(await payload('guides','studentA'))).toEqual(['aggregate','guideA','unrestricted'])
  expect(ids(await payload('guides','studentB',program))).toEqual(['guideB'])
})
pg('archived legacy and direct self-study enrollments retain their explicitly available books without exposing cohort materials', async () => {
  expect(ids(await payload('guides','legacy',program))).toEqual(['legacyGuide'])
  expect(ids(await payload('guides','ai',program))).toEqual(['legacyGuide'])
  expect(ids(await payload('guides','studentA',plain))).toEqual(['unrestricted'])
})
pg('timetable checks every linked resource; ordinary READY semester exam and timing remain unchanged', async () => {
  const a=await payload('items','studentA',program)
  expect(ids(a)).toEqual(['sAssignment','sExam','sGuide','sUnitA'])
  const nextSemester = new Date(createdAt); nextSemester.setDate(nextSemester.getDate()+21)
  expect(a.find(i=>i.id===key('sExam'))?.targetDate).toBe(nextSemester.toISOString())
  expect(ids(await payload('items','studentB',program))).toEqual(['sExam','sUnitB'])
  for (const who of ['studentA', 'studentB']) {
    const only = await payload('items', who, program, 2)
    expect(only.map(r => r.id)).toEqual([key('sExam')])
    expect(only[0]?.targetDate).toBe(nextSemester.toISOString())
    expect((await payload('items', who, program, 3))).toEqual([])
  }
  expect(ids(await payload('items','studentA',plain))).toEqual(['plainSchedule'])
  await db.studyScheduleItem.create({ data: {
    ...schedule('ordinarySecondSemester', 'READING', {}, plain), semester: 2,
  } })
  try {
    const ordinary = await payload('items', 'studentA', plain)
    const only = await payload('items', 'studentA', plain, 2)
    const expected = new Date(createdAt); expected.setDate(expected.getDate()+7)
    expect(only.map(r => r.id)).toEqual([key('ordinarySecondSemester')])
    expect(only[0]?.targetDate).toBe(expected.toISOString())
    expect(ordinary.find(i => i.id === key('ordinarySecondSemester'))?.targetDate).toBe(expected.toISOString())
  } finally {
    await db.studyScheduleItem.delete({ where: { id: key('ordinarySecondSemester') } })
  }
})
pg('a withdrawn release immediately removes its material rows without removing independent exam dates', async () => {
  await db.learningMaterialMilestone.update({ where:{id:key('releaseA')},data:{releasedAt:null} })
  try {
    expect(await payload('guides','studentA',program)).toHaveLength(0)
    expect(ids(await payload('items','studentA',program))).toEqual(['sExam'])
  } finally {
    await db.learningMaterialMilestone.update({ where:{id:key('releaseA')},data:{releasedAt:createdAt} })
  }
})

pg('same-book guides and schedule references still follow the pinned version and leave other calendar dates unchanged', async () => {
  const versions = ['versionA', 'versionB', 'versionStage']
  const unitNames = ['versionUnitA', 'versionUnitB', 'versionUnitStage']
  const guideNames = ['versionGuideA', 'versionGuideB', 'versionGuideStage']
  const assignmentNames = ['versionAssignmentA', 'versionAssignmentB', 'versionAssignmentStage']
  const scheduleNames = ['versionScheduleA', 'versionScheduleB', 'versionScheduleStage', 'versionLinkedA', 'versionAssignmentsB', 'versionMixed']
  const userA = key('studentA'), userB = key('studentB')
  const enrolledA = await db.enrollment.findUniqueOrThrow({ where: { userId_programId: { userId: userA, programId: program } } })
  const membership = await db.learningCohortMember.findFirstOrThrow({ where: { enrollmentId: enrolledA.id, cohortId: key('A') } })
  const examTime = async (who: string) => (await payload('items', who, program)).find(i => i.id === key('sExam'))?.targetDate
  const adds = (days: number) => { const d = new Date(createdAt); d.setDate(d.getDate() + days); return d.toISOString() }
  const original = await examTime('studentA')
  const selection = (rows: { id: string }[], set: string[]) => ids(rows).filter(id => set.includes(id))
  try {
    await db.book.create({ data: { id: key('sharedVersionBook'), programId: program, title: 'كتاب مقرر لكلا الدفعتين' } })
    await db.learningMaterialMilestone.create({ data: { id: key('sharedVersionRelease'), programId: program,
      title: 'مادة مشتركة بين الدفعات', semester: 1, status: 'CONFIRMED', dueAt: createdAt,
      releasedAt: createdAt, releaseCohortId: null, bookId: key('sharedVersionBook') } })
    await db.cohortCurriculumVersion.createMany({ data: versions.map((id, i) => ({
      id: key(id), cohortId: key(i === 1 ? 'B' : 'A'), revision: i === 2 ? 2 : 1, planRevision: 1, manifest: [],
      createdById: key('teacher'), activatedAt: i === 2 ? null : createdAt,
    })) })
    await db.unit.createMany({ data: unitNames.map((id, i) => ({
      id: key(id), title: 'درس نسخة معتمدة', content: '[]', programId: program, semester: 1, order: 8 + i,
      cohortCurriculumVersionId: key(versions[i]), sourceBookId: key('sharedVersionBook'), status: 'APPROVED',
    })) })
    await db.programStudyGuide.createMany({ data: guideNames.map((name, i) => guide(name, unitNames[i], [], [])) })
    await db.programAssignment.createMany({ data: assignmentNames.map((id, i) => ({
      id: key(id), programId: program, title: 'تقرير مقرر خاص بالدفعة', description: 'تمرين تحليلي',
      cohortCurriculumVersionId: key(versions[i]), ...(i === 1 ? {} : { unitId: key(unitNames[i]) }),
    })) })
    await db.studyScheduleItem.createMany({ data: [
      { ...schedule('versionScheduleA', 'UNIT', { unitId: unitNames[0] }), week: 6 },
      { ...schedule('versionScheduleB', 'STUDY_GUIDE', { studyGuideId: guideNames[1] }), week: 9 },
      { ...schedule('versionScheduleStage', 'UNIT', { unitId: unitNames[2] }), week: 19 },
      schedule('versionLinkedA', 'ASSIGNMENT', { assignmentId: assignmentNames[0] }),
      schedule('versionAssignmentsB', 'ASSIGNMENT', { assignmentId: assignmentNames[1] }),
      { ...schedule('versionMixed', 'STUDY_GUIDE', { unitId: unitNames[0], studyGuideId: guideNames[1] }), week: 24 },
    ] })
    expect(original).toBe(adds(21))
    expect(await examTime('studentA')).toBe(original)
    expect(selection(await payload('guides', 'studentA', program), guideNames)).toEqual([])
    expect(selection(await payload('items', 'studentA', program), scheduleNames)).toEqual([])

    await db.enrollment.updateMany({ where: { programId: program, userId: userA }, data: { cohortCurriculumVersionId: key(versions[0]) } })
    await db.enrollment.updateMany({ where: { programId: program, userId: userB }, data: { cohortCurriculumVersionId: key(versions[1]) } })
    expect(selection(await payload('guides', 'studentA', program), guideNames)).toEqual([guideNames[0]])
    expect(selection(await payload('guides', 'studentB', program), guideNames)).toEqual([guideNames[1]])
    expect(selection(await payload('items', 'studentA', program), scheduleNames)).toEqual(['versionLinkedA', 'versionScheduleA'])
    expect(selection(await payload('items', 'studentB', program), scheduleNames)).toEqual(['versionAssignmentsB', 'versionScheduleB'])
    expect(await examTime('studentA')).toBe(adds(42))
    expect(await examTime('studentB')).toBe(adds(63))
    expect((await payload('items', 'studentA', program, 2))[0]?.targetDate).toBe(adds(42))
    expect((await payload('items', 'studentB', program, 2))[0]?.targetDate).toBe(adds(63))

    await db.learningMaterialMilestone.update({ where: { id: key('sharedVersionRelease') }, data: { releasedAt: null } })
    expect(selection(await payload('guides', 'studentA', program), guideNames)).toEqual([])
    expect(selection(await payload('items', 'studentA', program), scheduleNames)).toEqual([])
    expect(await examTime('studentA')).toBe(adds(42))
    await db.learningMaterialMilestone.update({ where: { id: key('sharedVersionRelease') }, data: { releasedAt: createdAt } })
    await db.learningCohortMember.update({ where: { id: membership.id }, data: { releasedAt: new Date() } })
    expect(selection(await payload('guides', 'studentA', program), guideNames)).toEqual([])
    expect(selection(await payload('items', 'studentA', program), scheduleNames)).toEqual([])
    expect(await examTime('studentA')).toBe(adds(42))
    expect(await examTime('studentB')).toBe(adds(63))
  } finally {
    await db.learningCohortMember.update({ where: { id: membership.id }, data: { releasedAt: null } })
    await db.enrollment.updateMany({ where: { programId: program, userId: { in: [userA, userB] } }, data: { cohortCurriculumVersionId: null } })
    await db.studyScheduleItem.deleteMany({ where: { id: { in: scheduleNames.map(key) } } })
    await db.programStudyGuide.deleteMany({ where: { id: { in: guideNames.map(key) } } })
    await db.programAssignment.deleteMany({ where: { id: { in: assignmentNames.map(key) } } })
    await db.unit.deleteMany({ where: { id: { in: unitNames.map(key) } } })
    await db.cohortCurriculumVersion.deleteMany({ where: { id: { in: versions.map(key) } } })
    await db.learningMaterialMilestone.deleteMany({ where: { id: key('sharedVersionRelease') } })
    await db.book.deleteMany({ where: { id: key('sharedVersionBook') } })
  }
})

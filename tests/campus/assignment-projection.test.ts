import { expect, test } from 'bun:test'
import { assignmentWindowFromText, explicitAssignmentWindow, gazaDay, parseCampusAssignmentParameters, projectAssignments, type AssignmentProjectionRow } from '@/lib/campus-assignment-projection'
import { assignmentFactsToTypedFacts } from '@/lib/campus-agent'
const row=(title:string|null,dueAt:string|null,submissionStatus:AssignmentProjectionRow['submissionStatus']='NO_SUBMISSION'):AssignmentProjectionRow =>
  ({programTitle:'برنامج تجريبي',title,semester:1,opensAt:null,dueAt,submissionStatus})
const params={focus:'due_range',state:'unsubmitted',fromDay:'2027-01-01',toDay:'2027-01-07',nearestAfter:true,programmeRef:'selected'} as const
const question='هل عندي واجب من ١ إلى ٧ يناير ٢٠٢٧؟ وإذا لا فأقرب موعد بعدها؟'
const plan={tools:[{name:'assignments.list' as const}],excluded:[],strictSource:true}
test('typed explicit date window is grounded to actual prose and authorized scope',()=>{
  expect(explicitAssignmentWindow(question)).toEqual({fromDay:'2027-01-01',toDay:'2027-01-07'})
  expect(explicitAssignmentWindow('8 إلى 15 شباط 2028')).toEqual({fromDay:'2028-02-08',toDay:'2028-02-15'})
  expect(explicitAssignmentWindow('1/3/2027 إلى 7/3/2027')).toEqual({fromDay:'2027-03-01',toDay:'2027-03-07'})
  expect(explicitAssignmentWindow('من 2027-06-01 إلى 2027-06-03')).toEqual({fromDay:'2027-06-01',toDay:'2027-06-03'})
  expect(parseCampusAssignmentParameters('STUDENT','programme',params,question)).toMatchObject({service:'assignments.list',...params})
  expect(parseCampusAssignmentParameters('SUPERVISOR','programme',params,question)).toBeUndefined()
  expect(parseCampusAssignmentParameters('STUDENT','account',params,question)).toBeUndefined()
  expect(parseCampusAssignmentParameters('STUDENT','programme',{...params,toDay:'2027-01-09'},question)).toBeUndefined()
  expect(parseCampusAssignmentParameters('STUDENT','programme',{...params,extra:true},question)).toBeUndefined()
  expect(explicitAssignmentWindow('من 28 إلى 30 فبراير 2027')).toBeUndefined()
})
test('source projection selects nearest visible pending deadline after explicit empty window',()=>{
  const typed=parseCampusAssignmentParameters('STUDENT','programme',params,question)!
  const rows=[row('لاحق','2027-01-23T12:00:00Z'),row('مصحح','2027-01-08T12:00:00Z','GRADED'),
    row('قريب','2027-01-11T14:36:00Z'),row('متأخر','2026-12-30T14:36:00Z'),row('نفس الموعد','2027-01-11T14:36:00Z')]
  const projection=projectAssignments(rows,typed,'2027-01-01')!
  expect(projection.complete).toBe(true)
  expect(projection.matches).toEqual([])
  expect(projection.nearest.map(r=>r.title).sort()).toEqual(['قريب','نفس الموعد'].sort())
  const facts=assignmentFactsToTypedFacts({status:'ok',scope:'program',truncated:false,assignments:rows,projection},plan)
  expect(facts).toHaveLength(1)
  expect(facts[0].value).toContain('لا يظهر موعد تسليم مسجل')
  expect(facts[0].value).toContain('أقرب موعد مسجل بعد هذا النطاق')
  expect(facts[0].value).toContain('قريب')
  expect(facts[0].value).not.toContain('لاحق')
  expect(facts[0].value).not.toContain('مصحح')
})
test('Gaza civil boundaries, hidden/unknown/undated rows and output limits remain truthful',()=>{
  const typed=parseCampusAssignmentParameters('STUDENT','programme',params,question)!
  expect(gazaDay(new Date('2026-12-31T22:00:00Z'))).toBe('2027-01-01')
  expect(gazaDay(new Date('2027-01-07T22:00:00Z'))).toBe('2027-01-08')
  const rows=[row('أول','2026-12-31T22:00:00Z'),row('آخر','2027-01-07T21:59:59Z'),row('خارج','2027-01-07T22:00:00Z'),row(null,null),row('مفقود',null),row('مجهول','2027-01-02T00:00:00Z','UNKNOWN')]
  const p=projectAssignments(rows,typed,'2027-01-01',1)!
  expect(p.complete).toBe(false)
  expect(p.matchCount).toBe(2)
  expect(p.matchesTruncated).toBe(true)
  expect(p.matches[0].title).toBe('أول')
  const f=assignmentFactsToTypedFacts({status:'ok',scope:'program',truncated:true,assignments:rows,projection:p},plan)[0].value
  expect(f).toContain('ما ظهر')
  expect(f).toContain('لا يُستنتج')
  expect(f).not.toContain('خارج')
})
test('legacy ordinary list unchanged; no access expansion and no inferred permission',()=>{
  const rows=[row('واجب','2027-01-01T10:00:00Z')]
  expect(assignmentFactsToTypedFacts({status:'ok',scope:'program',truncated:false,assignments:rows},plan)[0].value).toContain('واجب')
  expect(assignmentFactsToTypedFacts({status:'not_accessible'},plan)[0].outcome).toBe('denied')
  expect(assignmentFactsToTypedFacts({status:'ok',scope:'program',truncated:false,assignments:rows},{...plan,excluded:['assignments']})).toEqual([])
})

test('next due uses captured instant, not morning deadlines, and rejects unsupported filtered list',()=>{
  const next=parseCampusAssignmentParameters('STUDENT','programme',{focus:'next_due',state:'unsubmitted',programmeRef:'selected'},'شو أقرب واجب لازم أسلّمه؟')!
  expect(next).toBeDefined()
  const p=projectAssignments([row('مضى صباحًا','2027-01-01T06:00:00Z'),row('لاحق اليوم','2027-01-01T14:00:00Z')],next,'2027-01-01T10:00:00Z')!
  expect(p.referenceAt).toBe('2027-01-01T10:00:00.000Z')
  expect(p.matches.map(x=>x.title)).toEqual(['لاحق اليوم'])
  expect(parseCampusAssignmentParameters('STUDENT','programme',{focus:'list',state:'unsubmitted',programmeRef:'selected'},'الواجبات')).toBeUndefined()
  expect(parseCampusAssignmentParameters('STUDENT','programme',params,'هل عندي واجب من 1 إلى 7 يناير 2027؟')).toMatchObject({nearestAfter:false})
  expect(parseCampusAssignmentParameters('STUDENT','programme',{...params,nearestAfter:false},question)).toMatchObject({nearestAfter:true})
})


test('explicit date windows survive omitted or ordinary typed focus without applying other-service dates',()=>{
  const raw=assignmentWindowFromText(question)!
  expect(raw).toMatchObject({focus:'due_range',fromDay:'2027-01-01',toDay:'2027-01-07',nearestAfter:true})
  const normalized=parseCampusAssignmentParameters('STUDENT','programme',{focus:'list',state:'all',programmeRef:'selected'},question)
  expect(normalized).toMatchObject({focus:'due_range',fromDay:'2027-01-01',toDay:'2027-01-07',nearestAfter:true,programmeRef:'selected'})
  expect(assignmentWindowFromText('موعد اجتماع من 1 إلى 7 يناير 2027؟')).toBeUndefined()
  expect(parseCampusAssignmentParameters('STUDENT','programme',{...params,state:'all'},'ما هي الواجبات التي لم أسلمها من 1 إلى 7 يناير 2027؟')).toMatchObject({state:'unsubmitted',nearestAfter:false})
})

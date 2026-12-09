import {describe,expect,test} from 'bun:test'
import {academicSemesterReport,examDiagnostics,monitorPages,hasObjectives,type AcademicExam} from '../../src/lib/learning-academic-monitor'
const book={id:'b',title:'book',semester:null,linkReadStatus:'FILE_EXTRACTED',hasStoredText:true,knowledgeItems:3,pages:null}
const unit={id:'u',title:'unit',semester:1,status:'APPROVED',objectives:'["Explain the framework"]',exam:{id:'e',status:'READY',questionCount:3,needsReview:false}}
const ready:AcademicExam={id:'e',title:'Exam',semester:1,status:'READY',questionCount:5,publishedQuestions:5,pendingQuestions:0,publicationChecksMet:true,createdAt:new Date('2026-11-02')}
const assignment={id:'a',title:'Case',semester:1,status:'PUBLISHED',points:10,weight:0,hasRubric:true}
describe('read-only academic monitor',()=>{
  test('uses existing results without treating receipt as academic approval',()=>{
    const report=academicSemesterReport(1,{books:[book],units:[unit],exams:[ready],assignments:[assignment],materials:[{id:'m',semester:1,status:'CONFIRMED',sourcePresent:true,overdue:false}]})
    expect(report.issues).toEqual([])
    expect(report.counts.readySemesterExams).toBe(1)
    expect(report.counts.analyzedBooks).toBe(1)
    expect(report).not.toHaveProperty('academicApproved')
  })
  test('flags an approved manual package without its exam, not every unit without an exam',()=>{
    const missing={...unit,hasManualPackageGuide:true,exam:null}
    const report=(units:Parameters<typeof academicSemesterReport>[1]['units'])=>
      academicSemesterReport(1,{books:[book],units,exams:[ready],assignments:[],materials:[]})
    const result=report([missing,unit])
    expect(result.issues).toEqual(['unitExams'])
    // Counts describe actual rows, never a synthetic exam.
    expect(result.counts.unitExams).toBe(1)
    expect(result.counts.readyUnitExams).toBe(1)
    expect(report([{...missing,hasManualPackageGuide:false}]).issues).toEqual([])
    expect(report([{...missing,status:'DRAFT'}]).issues).toEqual(['unitReview'])
    expect(report([unit,{...missing,semester:2}]).issues).toEqual([])
    expect(report([{...missing,exam:unit.exam}]).issues).toEqual([])
  })
  test('uses displayable objectives and does not treat broken serialized data as unit readiness',()=>{
    const report=(objectives:string)=>academicSemesterReport(1,{books:[book],units:[{...unit,objectives}],exams:[ready],assignments:[],materials:[]})
    const broken=report('["حلّل المفاهيم الأساسية",')
    expect(broken.counts.approvedUnitsWithObjectives).toBe(0)
    expect(broken.units[0].hasObjectives).toBe(false)
    expect(broken.issues).toContain('unitReview')
    for(const valid of ['["حلّل المفاهيم الأساسية"]','"حلّل المفاهيم الأساسية"','[تمهيد] قارن بين المفاهيم']){
      expect(report(valid).counts.approvedUnitsWithObjectives).toBe(1)
      expect(report(valid).issues).not.toContain('unitReview')
    }
  })
  test('flags missing text, draft units, empty published exams and absent rubrics',()=>{
    const report=academicSemesterReport(1,{books:[{...book,hasStoredText:false}],units:[{...unit,status:'DRAFT',exam:{...unit.exam,questionCount:0}}],exams:[{...ready,publishedQuestions:0}],assignments:[{...assignment,hasRubric:false}],materials:[{id:'m',semester:1,status:'CONFIRMED',sourcePresent:false,overdue:true}]})
    expect(report.issues).toEqual(['sourceAnalysis','unitReview','unitExams','semesterExams','assignmentRubric','materialReceipt'])
    expect(report.counts.overdueMaterials).toBe(1)
  })
  test('does not confuse older abandoned drafts or another semester with designated exams',()=>{
    const old={...ready,id:'old',status:'FAILED',createdAt:new Date('2026-11-01')}
    const next={...ready,id:'next',status:'REVIEW',createdAt:new Date('2026-11-03')}
    const other={...ready,id:'other',semester:2}
    const input={books:[book],units:[unit],exams:[old,ready,other],assignments:[assignment],materials:[]}
    expect(academicSemesterReport(1,input).counts.semesterExams).toBe(1)
    expect(academicSemesterReport(1,{...input,exams:[...input.exams,next]}).issues).toContain('semesterExams')
    expect(academicSemesterReport(2,input).counts.units).toBe(0)
    expect(hasObjectives('[]')).toBe(false)
  })
})

describe('published questions and page/material evidence',()=>{
  const questions=Array.from({length:5},(_,i)=>({text:'Unique question '+i,type:'SHORT',status:'PUBLISHED',points:2,modelAnswer:'Observed answer',sourceEvidence:'source',sourceBookTitle:'book',sourceLocator:'p2',cognitiveSkill:'APPLY',difficulty:'MEDIUM',correctRationale:'because',distractorRationales:null}))
  test('same published set satisfies bank policy but not full program policy; pending or incomplete is not ready',()=>{
    expect(examDiagnostics(questions,'DIPLOMA','QUESTION_BANK').publicationChecksMet).toBe(true)
    expect(examDiagnostics(questions,'DIPLOMA','AI').publicationChecksMet).toBe(false)
    expect(examDiagnostics(questions.slice(0,1),'DIPLOMA','QUESTION_BANK').publicationChecksMet).toBe(false)
    for(const patch of [{modelAnswer:' '},{sourceLocator:''},{text:' '},{status:'PENDING_REVIEW'},{points:0}]){
      expect(examDiagnostics([{...questions[0],...patch},...questions.slice(1)],'DIPLOMA','QUESTION_BANK').publicationChecksMet).toBe(false)
    }
    const history={...questions[0],status:'REJECTED'}
    expect(examDiagnostics([...questions,history],'DIPLOMA','QUESTION_BANK').publicationChecksMet).toBe(true)
    expect(examDiagnostics([...questions,{...history,status:'PENDING_REVIEW'}],'DIPLOMA','QUESTION_BANK').publicationChecksMet).toBe(false)
    const report=academicSemesterReport(1,{books:[],units:[],exams:[{...ready,publicationChecksMet:false}],assignments:[],materials:[]})
    expect(report.counts.readySemesterExams).toBe(0)
    const marked={...unit,exam:{...unit.exam,needsReview:true}}
    expect(academicSemesterReport(1,{books:[],units:[marked],exams:[],assignments:[],materials:[]}).counts.readyUnitExams).toBe(0)
  })
  test('does not mark an exam ready when an extra published question has invalid points',()=>{
    for(const points of [0,-1,Number.NaN,Number.POSITIVE_INFINITY]){
      const invalid={...questions[0],text:'Additional published question',points}
      const result=examDiagnostics([...questions,invalid],'DIPLOMA','QUESTION_BANK')
      expect(result.publishedQuestions).toBe(5)
      expect(result.pendingQuestions).toBe(0)
      expect(result.publicationChecksMet).toBe(false)
    }
    const rejected={...questions[0],text:'Rejected historical question',points:0,status:'REJECTED'}
    expect(examDiagnostics([...questions,rejected],'DIPLOMA','QUESTION_BANK').publicationChecksMet).toBe(true)
  })
  test('separates an advanced cursor and stored text from unresolved or unprocessed source pages',()=>{
    const latest={totalPages:3,pagesDone:3,lastError:'PRIVATE DETAIL\nBOOK_PAGE_ISSUES:'+JSON.stringify([{page:2,kind:'PARTIAL',reason:'private internal details'}])}
    const pages=monitorPages(latest)
    expect(pages).toEqual({total:3,processed:3,failedOrPartial:1})
    const report=(value:ReturnType<typeof monitorPages>)=>academicSemesterReport(1,{books:[{...book,pages:value}],units:[],assignments:[],exams:[],materials:[]})
    expect(report(pages).issues).toContain('partialBookPages')
    expect(report(monitorPages({...latest,pagesDone:1,lastError:null})).issues).toContain('partialBookPages')
    expect(report(monitorPages({...latest,lastError:null})).issues).not.toContain('partialBookPages')
    expect(monitorPages(undefined)).toBeNull()
    expect(monitorPages({...latest,totalPages:0})).toBeNull()
  })
  test('progressive plan displays future milestones without false missing-book or delivery alerts',()=>{
    const input={books:[],units:[],assignments:[],exams:[],progressiveMaterials:true}
    const future={id:'m',semester:1,status:'EXPECTED',sourcePresent:false,overdue:false}
    const report=(m:typeof future)=>academicSemesterReport(1,{...input,materials:[m]})
    expect(report(future).counts.scheduledMaterials).toBe(1)
    expect(report(future).issues).not.toContain('missingBooks')
    expect(report(future).issues).not.toContain('materialReceipt')
    expect(report({...future,overdue:true}).issues).toContain('materialReceipt')
    expect(report({...future,status:'RECEIVED'}).issues).toContain('materialReceipt')
    expect(report({...future,status:'RECEIVED',sourcePresent:true}).counts.pendingConfirmation).toBe(1)
    expect(academicSemesterReport(1,{...input,progressiveMaterials:false,materials:[future]}).issues).toContain('missingBooks')
  })
})

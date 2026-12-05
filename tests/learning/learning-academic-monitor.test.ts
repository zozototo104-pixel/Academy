import {describe,expect,test} from 'bun:test'
import {academicSemesterReport,hasObjectives,type AcademicExam} from '../../src/lib/learning-academic-monitor'
const book={id:'b',title:'book',semester:null,linkReadStatus:'FILE_EXTRACTED',hasStoredText:true,knowledgeItems:3}
const unit={id:'u',title:'unit',semester:1,status:'APPROVED',objectives:'["Explain the framework"]',exam:{id:'e',status:'READY',questionCount:3}}
const ready:AcademicExam={id:'e',title:'Exam',semester:1,status:'READY',questionCount:4,publishedQuestions:4,createdAt:new Date('2026-11-02')}
const assignment={id:'a',title:'Case',semester:1,status:'PUBLISHED',points:10,weight:0,hasRubric:true}
describe('read-only academic monitor',()=>{
  test('uses existing results without treating receipt as academic approval',()=>{
    const report=academicSemesterReport(1,{books:[book],units:[unit],exams:[ready],assignments:[assignment],materials:[{id:'m',semester:1,status:'CONFIRMED',sourcePresent:true,overdue:false}]})
    expect(report.issues).toEqual([])
    expect(report.counts.readySemesterExams).toBe(1)
    expect(report.counts.analyzedBooks).toBe(1)
    expect(report).not.toHaveProperty('academicApproved')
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

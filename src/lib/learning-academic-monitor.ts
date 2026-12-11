// Read-only operational diagnostics, not an academic approval or a student
// progression/grade calculation. All official engines remain unchanged.
import { parseBookPageReadIssues } from './book-read-job-control'
import { studentUnitObjectives } from './student-unit-objectives'
import { validateProgramExamPublicationReadiness } from './program-exam-publication-readiness'

type PageLedger = {pagesDone:number;totalPages:number;lastError:string|null}
export function monitorPages(job:PageLedger|undefined){
  if(!job||job.totalPages<1) return null
  const failedOrPartial=new Set(parseBookPageReadIssues(job.lastError).map(i=>i.page)).size
  // A cursor includes partial/unreadable pages. Never expose job errors or reasons.
  return {total:job.totalPages,processed:job.pagesDone,failedOrPartial}
}
type MonitorQuestion={status:string;type:string;text:string;points:number;modelAnswer:string|null;sourceEvidence:string|null;sourceBookTitle:string|null;sourceLocator:string|null;cognitiveSkill:string|null;difficulty:string|null;correctRationale:string|null;distractorRationales:string|null}
export function examDiagnostics(questions:MonitorQuestion[],category:string,generatedBy:string){
  const publishedRows=questions.filter(q=>q.status==='PUBLISHED')
  const published=publishedRows.filter(q=>Number.isFinite(q.points)&&q.points>0)
  const pendingQuestions=questions.filter(q=>q.status!=='PUBLISHED'&&q.status!=='REJECTED').length
  // A malformed published question is still part of the exam; excluding it
  // from the usable count must not allow the remaining questions to pass.
  const incomplete=publishedRows.length!==published.length||published.some(q=>!q.text.trim()||(['SHORT','ESSAY'].includes(q.type)&&!q.modelAnswer?.trim()))
  const criteria=validateProgramExamPublicationReadiness(published,category,generatedBy)
  return {publishedQuestions:published.length,pendingQuestions,publicationChecksMet:!incomplete&&criteria.length===0&&pendingQuestions===0}
}
export type AcademicBook = {id:string;title:string;semester:number|null;linkReadStatus:string|null;hasStoredText:boolean;knowledgeItems:number;pages:ReturnType<typeof monitorPages>}
export type AcademicUnit = {id:string;title:string;semester:number;status:string;objectives:string|null;hasManualPackageGuide?:boolean;exam:{id:string;status:string;questionCount:number;needsReview:boolean}|null}
export type AcademicExam = {id:string;title:string;semester:number;status:string;questionCount:number;publishedQuestions:number;pendingQuestions:number;publicationChecksMet:boolean;createdAt:Date}
export type AcademicAssignment = {id:string;title:string;semester:number;status:string;weight:number;points:number;hasRubric:boolean}
export type AcademicMaterial = {id:string;semester:number;status:string;sourcePresent:boolean;overdue:boolean}
export function hasObjectives(value:string|null){
  // Base the diagnostic on objectives the learner can actually read.
  return studentUnitObjectives(value).some(objective=>objective.trim().length>6)
}
export function academicSemesterReport(semester:number,input:{books:AcademicBook[];units:AcademicUnit[];exams:AcademicExam[];assignments:AcademicAssignment[];materials:AcademicMaterial[];progressiveMaterials?:boolean}){
  const books=input.books.filter(b=>b.semester===null||b.semester===semester)
  const units=input.units.filter(u=>u.semester===semester)
  const exams=input.exams.filter(e=>e.semester===semester).sort((a,b)=>b.createdAt.getTime()-a.createdAt.getTime()||a.id.localeCompare(b.id))
  const designated=exams.filter((e,i)=>i===0||e.status==='READY')
  const assignments=input.assignments.filter(a=>a.semester===semester)
  const materials=input.materials.filter(m=>m.semester===semester)
  const unitReady=units.filter(u=>u.status==='APPROVED'&&hasObjectives(u.objectives))
  const bookAnalyzed=books.filter(b=>b.hasStoredText&&b.knowledgeItems>0)
  const unitExams=units.filter(u=>u.exam)
  const usableUnitExams=unitExams.filter(u=>u.exam?.status==='READY'&&u.exam.questionCount>0&&!u.exam.needsReview)
  const publishedExams=designated.filter(e=>e.status==='READY'&&e.publishedQuestions>0&&e.publicationChecksMet)
  const publishedAssignments=assignments.filter(a=>a.status==='PUBLISHED')
  const scheduledMaterials=materials.filter(m=>m.status==='EXPECTED'&&!m.overdue)
  const pendingConfirmation=materials.filter(m=>m.status==='RECEIVED'&&m.sourcePresent)
  const partialBooks=books.filter(b=>b.pages&&(b.pages.failedOrPartial>0||b.pages.processed!==b.pages.total))
  const issues:string[]=[]
  if(!books.length&&!(input.progressiveMaterials&&materials.length>0&&scheduledMaterials.length===materials.length))issues.push('missingBooks')
  else if(bookAnalyzed.length<books.length)issues.push('sourceAnalysis')
  if(partialBooks.length)issues.push('partialBookPages')
  if(!units.length||unitReady.length!==units.length)issues.push('unitReview')
  // A current manual unit package includes an exam by contract; an absent row
  // is not evidence that every legacy or special unit requires an exam.
  const missingPackageExam=units.some(u=>u.status==='APPROVED'&&u.hasManualPackageGuide&&!u.exam)
  if(missingPackageExam||unitExams.length!==usableUnitExams.length)issues.push('unitExams')
  if(!designated.length||publishedExams.length!==designated.length)issues.push('semesterExams')
  if(publishedAssignments.some(a=>!a.hasRubric))issues.push('assignmentRubric')
  if(materials.some(m=>m.overdue||(m.status!=='EXPECTED'&&!m.sourcePresent)))issues.push('materialReceipt')
  return {semester,counts:{books:books.length,booksWithText:books.filter(b=>b.hasStoredText).length,analyzedBooks:bookAnalyzed.length,partialBooks:partialBooks.length,scheduledMaterials:scheduledMaterials.length,pendingConfirmation:pendingConfirmation.length,units:units.length,approvedUnitsWithObjectives:unitReady.length,unitExams:unitExams.length,readyUnitExams:usableUnitExams.length,semesterExams:designated.length,readySemesterExams:publishedExams.length,assignments:assignments.length,publishedAssignments:publishedAssignments.length,confirmedMaterials:materials.filter(m=>m.status==='CONFIRMED'&&m.sourcePresent).length,materials:materials.length,overdueMaterials:materials.filter(m=>m.overdue).length},issues,
    books,units:units.map(({objectives,...u})=>({...u,hasObjectives:hasObjectives(objectives)})),exams:exams.map(e=>({...e,designated:designated.some(d=>d.id===e.id)})),assignments}
}

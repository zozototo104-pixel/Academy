// Read-only operational diagnostics, not an academic approval or a student
// progression/grade calculation. All official engines remain unchanged.
export type AcademicBook = {id:string;title:string;semester:number|null;linkReadStatus:string|null;hasStoredText:boolean;knowledgeItems:number}
export type AcademicUnit = {id:string;title:string;semester:number;status:string;objectives:string|null;exam:{id:string;status:string;questionCount:number}|null}
export type AcademicExam = {id:string;title:string;semester:number;status:string;questionCount:number;publishedQuestions:number;createdAt:Date}
export type AcademicAssignment = {id:string;title:string;semester:number;status:string;weight:number;points:number;hasRubric:boolean}
export type AcademicMaterial = {id:string;semester:number;status:string;sourcePresent:boolean;overdue:boolean}
export function hasObjectives(value:string|null){
  if(!value?.trim())return false
  try{
    const list:unknown=JSON.parse(value)
    return Array.isArray(list)&&list.some(v=>typeof v==='string'&&v.trim().length>6)
  }catch{return value.trim().length>10}
}
export function academicSemesterReport(semester:number,input:{books:AcademicBook[];units:AcademicUnit[];exams:AcademicExam[];assignments:AcademicAssignment[];materials:AcademicMaterial[]}){
  const books=input.books.filter(b=>b.semester===null||b.semester===semester)
  const units=input.units.filter(u=>u.semester===semester)
  const exams=input.exams.filter(e=>e.semester===semester).sort((a,b)=>b.createdAt.getTime()-a.createdAt.getTime()||a.id.localeCompare(b.id))
  const designated=exams.filter((e,i)=>i===0||e.status==='READY')
  const assignments=input.assignments.filter(a=>a.semester===semester)
  const materials=input.materials.filter(m=>m.semester===semester)
  const unitReady=units.filter(u=>u.status==='APPROVED'&&hasObjectives(u.objectives))
  const bookAnalyzed=books.filter(b=>b.hasStoredText&&b.knowledgeItems>0)
  const unitExams=units.filter(u=>u.exam)
  const usableUnitExams=unitExams.filter(u=>u.exam?.status==='READY'&&u.exam.questionCount>0)
  const publishedExams=designated.filter(e=>e.status==='READY'&&e.publishedQuestions>0)
  const publishedAssignments=assignments.filter(a=>a.status==='PUBLISHED')
  const issues:string[]=[]
  if(!books.length)issues.push('missingBooks')
  else if(bookAnalyzed.length<books.length)issues.push('sourceAnalysis')
  if(!units.length||unitReady.length!==units.length)issues.push('unitReview')
  if(unitExams.length!==usableUnitExams.length)issues.push('unitExams')
  if(!designated.length||publishedExams.length!==designated.length)issues.push('semesterExams')
  if(publishedAssignments.some(a=>!a.hasRubric))issues.push('assignmentRubric')
  if(materials.some(m=>m.status!=='CONFIRMED'||!m.sourcePresent))issues.push('materialReceipt')
  return {semester,counts:{books:books.length,booksWithText:books.filter(b=>b.hasStoredText).length,analyzedBooks:bookAnalyzed.length,units:units.length,approvedUnitsWithObjectives:unitReady.length,unitExams:unitExams.length,readyUnitExams:usableUnitExams.length,semesterExams:designated.length,readySemesterExams:publishedExams.length,assignments:assignments.length,publishedAssignments:publishedAssignments.length,confirmedMaterials:materials.filter(m=>m.status==='CONFIRMED'&&m.sourcePresent).length,materials:materials.length,overdueMaterials:materials.filter(m=>m.overdue).length},issues,
    books,units:units.map(({objectives,...u})=>({...u,hasObjectives:hasObjectives(objectives)})),exams:exams.map(e=>({...e,designated:designated.some(d=>d.id===e.id)})),assignments}
}

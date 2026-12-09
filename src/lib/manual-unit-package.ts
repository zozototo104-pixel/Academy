import { z } from 'zod'
import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import type { SupervisorActor } from './supervisor-scope'

const text = (max: number) => z.string().trim().min(1).max(max)
const id = z.string().trim().min(1).max(128)
const list = (max: number, count: number) => z.array(text(max)).min(1).max(count)
const question = z.object({
  id: id.optional(),
  type: z.enum(['MCQ','TF','SHORT','ESSAY']),
  text: text(3000),
  options: z.array(text(500)).max(10).default([]),
  correctAnswer: z.string().nullable().optional(),
  modelAnswer: z.string().trim().max(4000).nullable().optional(),
  rubric: z.string().trim().max(2000).nullable().optional(),
  points: z.number().int().min(1).max(50),
}).superRefine((q,ctx)=>{
  const choice = q.type==='MCQ'||q.type==='TF'
  if(choice && (q.options.length<2 || (q.type==='TF'&&q.options.length!==2) ||
      q.correctAnswer==null || !/^[0-9]+$/.test(q.correctAnswer) || Number(q.correctAnswer)>=q.options.length ||
      new Set(q.options).size!==q.options.length)) {
    ctx.addIssue({code:'custom',message:'حدد خيارات متميزة وإجابة صحيحة لكل سؤال موضوعي'})
  }
  if(!choice && (!q.modelAnswer || !q.rubric)) ctx.addIssue({code:'custom',message:'الإجابة النموذجية ومعايير التصحيح مطلوبة للسؤال المقالي والقصير'})
})
export const manualUnitGuide = z.object({
    title:text(220),overview:text(4000),objectives:list(240,12),keyTerms:list(260,30),
    sections:z.array(z.object({title:text(160),summary:text(3000),outcomes:list(240,12),pageRefs:z.array(text(80)).max(20).optional()})).min(1).max(20),
    activities:list(500,20),discussionQuestions:list(500,20),
    sourceKnowledgeIds:z.array(id).max(250).default([]),
  })

const manualUnitFields = z.object({
  programId:id,
  unitId:id.optional(),
  expectedRevision:z.string().max(128).optional(),
  title:text(220), summary:text(2500), semester:z.number().int().min(1).max(12),
  sourceBookId:id.nullable().optional(),
  objectives:list(240,12),
  content:z.array(z.object({heading:text(160),body:text(16000),pageRefs:z.array(text(80)).max(20).optional()})).min(1).max(12),
  guide:manualUnitGuide,
  exam:z.object({title:text(220),passScore:z.number().int().min(1).max(100),questions:z.array(question).min(3).max(20)}),
  reviewedExam:z.boolean(),
})
function checkCompletePackage(p:z.infer<typeof manualUnitFields>,ctx:z.RefinementCtx){
  if(p.unitId&&!p.expectedRevision)ctx.addIssue({code:'custom',message:'حدّث الوحدة قبل تعديلها'})
  if(!p.reviewedExam)ctx.addIssue({code:'custom',message:'راجع امتحان الوحدة وأكد مطابقته للمحتوى والأهداف قبل الحفظ'})
  const keys=p.exam.questions.map(q=>q.text.trim().replace(/\s+/g,' '))
  if(new Set(keys).size!==keys.length)ctx.addIssue({code:'custom',message:'لا يجوز تكرار سؤال الامتحان'})
  const questionIds=p.exam.questions.map(q=>q.id).filter(Boolean)
  if(new Set(questionIds).size!==questionIds.length)ctx.addIssue({code:'custom',message:'معرّف سؤال مكرر'})
}
export const manualUnitPackage = manualUnitFields.extend({acknowledgeShared:z.literal(true),cohortId:z.never().optional(),acknowledgeCohort:z.never().optional()}).superRefine(checkCompletePackage)
export type ManualUnitPackage=z.infer<typeof manualUnitPackage>

// Reuse the identical authoring validation without granting shared-program rights.
export const cohortManualUnitPackage = manualUnitFields.extend({
  cohortId:id, planRevision:z.number().int().positive(), requestId:z.string().uuid(),
  acknowledgeCohort:z.literal(true), acknowledgeShared:z.never().optional(),
}).superRefine(checkCompletePackage)
export type CohortManualUnitPackage=z.infer<typeof cohortManualUnitPackage>

// Program-level appointment only. A cohort assignment is never permission
// to mutate the shared program curriculum (including the self-study track).
// Do not widen the legacy supervisor-scope helper.
export function manualUnitProgramScope(actor:SupervisorActor):Prisma.ProgramWhereInput {
  if(actor.role==='ADMIN')return {category:{not:'SERVICE'}}
  if(actor.role!=='SUPERVISOR')return {id:{in:[]}}
  return {category:{not:'SERVICE'},OR:[
    // Individual student supervision is not a delegation to edit the shared curriculum.
    {learningPlan:{is:{supervisorId:actor.id}}},
    {learningPlan:{is:{teachingMode:{in:['HUMAN_LED','HYBRID']},lecturers:{some:{lecturerId:actor.id,active:true}}}}},
  ]}
}

export const manualUnitInclude = {
  exam:{include:{questions:{orderBy:[{order:'asc'},{id:'asc'}]},_count:{select:{attempts:true}}}},
  studyGuides:{orderBy:[{updatedAt:'desc'},{id:'asc'}]},
} satisfies Prisma.UnitInclude
export type ManualUnitRow=Prisma.UnitGetPayload<{include:typeof manualUnitInclude}>
export function unitPackageRevision(row:ManualUnitRow) {
  return createHash('sha256').update(JSON.stringify(row)).digest('hex')
}
export function manualUnitView(row:ManualUnitRow) {
  return {...row,revision:unitPackageRevision(row)}
}
export function manualExamData(q:ManualUnitPackage['exam']['questions'][number],order:number) {
  const choice=q.type==='MCQ'||q.type==='TF'
  return {order,type:q.type,text:q.text,options:choice?JSON.stringify(q.options):null,
    correctAnswer:choice?String(Number(q.correctAnswer)):null,modelAnswer:q.modelAnswer||null,rubric:q.rubric||null,points:q.points}
}
export function sameExamQuestions(unit:ManualUnitRow, input:ManualUnitPackage) {
  const existing=unit.exam
  if(!existing||existing.title!==input.exam.title||existing.passScore!==input.exam.passScore||existing.questions.length!==input.exam.questions.length)return false
  return existing.questions.every((q,i)=>{
    const n=input.exam.questions[i]
    return n.id===q.id&&q.type===n.type&&q.text===n.text&&q.points===n.points&&
      (q.correctAnswer??'')===(n.correctAnswer??'')&& (q.modelAnswer??'')===(n.modelAnswer??'')&&
      (q.rubric??'')===(n.rubric??'')&&
      JSON.stringify(safeArray(q.options))===JSON.stringify(n.options)
  })
}
export function safeArray(value:unknown):unknown[] {
  if(Array.isArray(value))return value
  if(typeof value==='string')try{const parsed=JSON.parse(value);return Array.isArray(parsed)?parsed:[]}catch{/* Invalid legacy JSON has no usable list entries. */}
  return []
}

import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { academicSemesterReport, examDiagnostics, monitorPages } from '@/lib/learning-academic-monitor'
import { UNIT_EXAM_REVIEW_LABEL } from '@/lib/unit-exam-policy'
import { materialBookMatches, materialOverdue } from '@/lib/learning-material-policy'

export const dynamic='force-dynamic'
export async function GET(req:NextRequest){
  try{
    const actor=await requireUser()
    if(!['ADMIN','SUPERVISOR'].includes(actor.role))return NextResponse.json({error:'غير مصرح'},{status:403})
    const programId=req.nextUrl.searchParams.get('programId')?.trim()
    if(!programId||programId.length>100)return NextResponse.json({error:'معرف البرنامج مطلوب'},{status:400})
    const report=await db.$transaction(async tx=>{
      const plan=await tx.programLearningPlan.findFirst({where:{programId,...(actor.role==='SUPERVISOR'?{supervisorId:actor.id}:{})},select:{status:true,assessmentPlan:true,revision:true,progressiveMaterialsEnabled:true,program:{select:{category:true,semestersCount:true,academicApproved:true,academicReadinessStatus:true}}}})
      if(!plan)return null
      const [bookRows,textRows,sourceRows,unitRows,examRows,assignmentRows,rubricRows,materialRows,generationRows,recheckRows]=await Promise.all([
        tx.book.findMany({where:{programId},select:{id:true,title:true,semester:true,linkReadStatus:true,readJobs:{take:1,orderBy:[{createdAt:'desc'},{id:'desc'}],select:{totalPages:true,pagesDone:true,lastError:true}},_count:{select:{knowledgeItems:true}}},orderBy:{title:'asc'}}),
        // Return only IDs, never the stored text or private source URLs.
        tx.book.findMany({where:{programId,textContent:{not:''}},select:{id:true}}),
        tx.book.findMany({where:{programId,OR:[{link:{not:''}},{storageKey:{not:''}},{fileUrl:{not:''}},{data:{not:''}}]},select:{id:true,programId:true,semester:true}}),
        tx.unit.findMany({where:{programId},select:{id:true,title:true,semester:true,status:true,objectives:true,exam:{select:{id:true,status:true,questions:{where:{text:{contains:UNIT_EXAM_REVIEW_LABEL}},take:1,select:{id:true}},_count:{select:{questions:{where:{points:{gt:0}}}}}}}},orderBy:{order:'asc'}}),
        tx.programExam.findMany({where:{programId},select:{id:true,title:true,semester:true,status:true,createdAt:true,generatedBy:true,_count:{select:{questions:true}},questions:{where:{status:{not:'REJECTED'}},select:{type:true,status:true,text:true,points:true,modelAnswer:true,sourceEvidence:true,sourceBookTitle:true,sourceLocator:true,cognitiveSkill:true,difficulty:true,correctRationale:true,distractorRationales:true}}},orderBy:[{createdAt:'desc'},{id:'asc'}]}),
        tx.programAssignment.findMany({where:{programId},select:{id:true,title:true,semester:true,status:true,weight:true,points:true}}),
        tx.programAssignment.findMany({where:{programId,rubric:{not:''}},select:{id:true}}),
        tx.learningMaterialMilestone.findMany({where:{programId},select:{id:true,semester:true,status:true,bookId:true,dueAt:true}}),
        tx.questionBankGenerationJob.groupBy({by:['status'],where:{programId},_count:{_all:true}}),
        tx.questionRecheckTask.groupBy({by:['status'],where:{question:{programId}},_count:{_all:true}}),
      ])
      const textIds=new Set(textRows.map(b=>b.id))
      const rubricIds=new Set(rubricRows.map(a=>a.id))
      const sources=new Map(sourceRows.map(b=>[b.id,b]))
      const now=new Date()
      const input={
        progressiveMaterials:plan.progressiveMaterialsEnabled,
        books:bookRows.map(({_count,readJobs,...b})=>({...b,pages:monitorPages(readJobs[0]),hasStoredText:textIds.has(b.id),knowledgeItems:_count.knowledgeItems})),
        units:unitRows.map(({exam,...u})=>({...u,exam:exam?{id:exam.id,status:exam.status,questionCount:exam._count.questions,needsReview:exam.questions.length>0}:null})),
        exams:examRows.map(({_count,questions,generatedBy,...e})=>({...e,questionCount:_count.questions,...examDiagnostics(questions,plan.program.category,generatedBy)})),
        assignments:assignmentRows.map(a=>({...a,hasRubric:rubricIds.has(a.id)})),
        materials:materialRows.map(m=>{
          const b=m.bookId?sources.get(m.bookId):undefined
          const sourcePresent=!!b&&materialBookMatches(b,programId,m.semester)
          return {id:m.id,semester:m.semester,status:m.status,sourcePresent,overdue:materialOverdue(m.status,sourcePresent,m.dueAt,now)}
        }),
      }
      const declaredCount=plan.program.semestersCount
      const count=Number.isInteger(declaredCount)&&declaredCount!>=1&&declaredCount!<=12?declaredCount!:Math.max(1,Math.min(12,Math.max(2,...unitRows.map(u=>u.semester),...examRows.map(e=>e.semester),...materialRows.map(m=>m.semester),...bookRows.map(b=>b.semester??0),...assignmentRows.map(a=>a.semester))))
      return {questionGeneration:Object.fromEntries(generationRows.map(r=>[r.status,r._count._all])),rechecks:Object.fromEntries(recheckRows.map(r=>[r.status,r._count._all])),planStatus:plan.status,revision:plan.revision,assessmentPlan:plan.assessmentPlan,officialApproval:plan.program.academicApproved&&plan.program.academicReadinessStatus==='APPROVED',officialStatus:plan.program.academicReadinessStatus,semestersDeclared:declaredCount,semesters:Array.from({length:count},(_,i)=>academicSemesterReport(i+1,input)),generatedAt:now}
    },{isolationLevel:'RepeatableRead'})
    if(!report)return NextResponse.json({error:'الخطة غير موجودة'},{status:404})
    return NextResponse.json(report,{headers:{'Cache-Control':'private, no-store'}})
  }catch(e){
    if(e instanceof Error&&e.message==='UNAUTHORIZED')return NextResponse.json({error:'غير مصرح'},{status:401})
    console.error('learning academic monitor',e)
    return NextResponse.json({error:'تعذر تحميل الرقابة الأكاديمية'},{status:500})
  }
}

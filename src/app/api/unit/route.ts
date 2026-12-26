import { readWork, saveWork, workScope } from '@/lib/private-study-work'
import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { studentUnitObjectives } from '@/lib/student-unit-objectives'
import { visibleStudyBooks, canReadStudyUnitSource } from '@/lib/learning-material-policy'
import { requireUser } from '@/lib/auth'
import { getStudentTuitionPlan } from '@/lib/tuition-installments'
import { canReadEnrollmentStudy, enrollmentArchiveMode, studyPeriodFields } from '@/lib/enrollment-status'
import { getCurrentCohortContentScope } from '@/lib/cohort-curriculum-scope'

const privateResponse = { 'Cache-Control': 'private, no-store' }
const unitNotFound = () => NextResponse.json({ error: 'الوحدة غير موجودة' }, { status: 404, headers: privateResponse })

// GET /api/unit?id=xxx — محتوى الوحدة التدريبية للمسجلين فقط
export async function GET(req: NextRequest) { return unitRequest(req,false) }
export async function PUT(req: NextRequest) { return unitRequest(req,true) }
async function unitRequest(req: NextRequest, bookmark:boolean) {
  try {
    const user = await requireUser()
    const unitId = req.nextUrl.searchParams.get('id')
    if (!unitId) return NextResponse.json({ error: 'معرف الوحدة مطلوب' }, { status: 400 })

    const unit = await db.unit.findUnique({
      where: { id: unitId },
      include: {
        program: { select: { id: true, titleAr: true, slug: true, category: true } },
        exam: { select: { id: true, title: true, status: true, passScore: true } },
      },
    })
    if (!unit) return unitNotFound()

    const enrollment = await db.enrollment.findUnique({
      include: { program: { select: { ...studyPeriodFields, learningPlan: { select: { progressiveMaterialsEnabled: true } } } } },
      where: { userId_programId: { userId: user.id, programId: unit.programId } },
    })
    // Shared units keep the legacy access rules. Cohort units are visible only
    // in the exact currently entitled version; a historical pin is not access.
    if (unit.cohortCurriculumVersionId !== null) {
      if (!enrollment || !canReadEnrollmentStudy(enrollment) || unit.status !== 'APPROVED') return unitNotFound()
      const scope = await getCurrentCohortContentScope(db, user.id, unit.programId)
      if (scope.versionId !== unit.cohortCurriculumVersionId) return unitNotFound()
    }
    if (!enrollment) {
      return NextResponse.json({ error: 'يجب التسجيل في البرنامج أولاً' }, { status: 403 })
    }
    if (!canReadEnrollmentStudy(enrollment)) {
      if (enrollment.status === 'PENDING_PAYMENT') {
        return NextResponse.json(
          { error: 'تسجيلك بانتظار سداد الفاتورة — أكمل الدفع لفتح محتوى الوحدات', code: 'PENDING_PAYMENT' },
          { status: 402 }
        )
      }
      return NextResponse.json({ error: 'محتوى الوحدة غير متاح قبل بدء الدراسة رسميًا', code: 'ENROLLMENT_NOT_ACTIVE' }, { status: 403 })
    }
    if (enrollment.status === 'PENDING_PAYMENT') {
      return NextResponse.json(
        { error: 'تسجيلك بانتظار سداد الفاتورة — أكمل الدفع لفتح محتوى الوحدات', code: 'PENDING_PAYMENT' },
        { status: 402 }
      )
    }
    if (!await canReadStudyUnitSource(db, user.id, unit, enrollment.program.learningPlan)) {
      return NextResponse.json({ error: 'الوحدة ليست ضمن المواد المتاحة لك حاليًا', code: 'UNIT_SOURCE_NOT_RELEASED' }, { status: 403 })
    }
    // بوابة الانتقال (المرحلة 5): محتوى فصل ٢+ مغلق كليًا حتى نجاح
    // الفصول السابقة بنتائج معتمدة — حجب خادمي على المحتوى نفسه.
    const unitSemester = Number((unit as any).semester || 1)
    if (unitSemester > 1) {
      const { progressionGate } = await import('@/lib/progression')
      const gate = await progressionGate(
        db as any,
        { id: enrollment.id, userId: user.id, programId: unit.programId },
        unitSemester,
        (unit as any).program?.category,
      ).catch(() => ({ open: false, reasons: ['تعذر التحقق من فتح الفصل؛ أعد المحاولة لاحقًا'] }))
      if (!gate.open) {
        return NextResponse.json(
          { error: `هذا المحتوى من الفصل ${unitSemester} وهو غير مفتوح بعد: ${gate.reasons[0] || 'نتيجة الفصل السابق غير معتمدة ناجحة'}.`, code: 'PROGRESSION_LOCKED', reasons: gate.reasons },
          { status: 403 }
        )
      }
    }

    // The response may have waited on other official readers. Re-bind to the
    // same actor, enrollment, content version and source before exposing it.
    const changed=()=>NextResponse.json({error:'تغيرت صلاحية الوحدة أو محتواها. أعد المحاولة.',code:'UNIT_ACCESS_CHANGED'},{status:503,headers:privateResponse})
    const stillPermitted=async()=>{
      const currentUser=await requireUser().catch(()=>null)
      if(!currentUser||currentUser.id!==user.id||currentUser.role!==user.role)return false
      const current=await db.unit.findUnique({where:{id:unitId},select:{programId:true,cohortCurriculumVersionId:true,status:true,semester:true,sourceBookId:true,title:true,summary:true,content:true,objectives:true,order:true}})
      if(!current||current.programId!==unit.programId||current.cohortCurriculumVersionId!==unit.cohortCurriculumVersionId||current.status!==unit.status||current.semester!==unit.semester||current.sourceBookId!==unit.sourceBookId||current.content!==unit.content||current.title!==unit.title||current.summary!==unit.summary||current.objectives!==unit.objectives||current.order!==unit.order)return false
      const fresh=await db.enrollment.findUnique({where:{userId_programId:{userId:user.id,programId:unit.programId}},include:{program:{select:{...studyPeriodFields,learningPlan:{select:{progressiveMaterialsEnabled:true}}}}}})
      if(!fresh||fresh.id!==enrollment.id||!canReadEnrollmentStudy(fresh)||enrollmentArchiveMode(fresh)!==enrollmentArchiveMode(enrollment))return false
      if(current.cohortCurriculumVersionId!==null){
        const pinned=await getCurrentCohortContentScope(db,user.id,unit.programId,new Date(),enrollment.id)
        if(current.status!=='APPROVED'||pinned.versionId!==current.cohortCurriculumVersionId)return false
      }
      if(!await canReadStudyUnitSource(db,user.id,current,fresh.program.learningPlan))return false
      if(unitSemester>1){
        const {progressionGate}=await import('@/lib/progression')
        if(!(await progressionGate(db as any,{id:fresh.id,userId:user.id,programId:unit.programId},unitSemester,unit.program?.category).catch(()=>({open:false}))).open)return false
      }
      return true
    }

    const scope=workScope(user.id,'unit',unit.id,unit.content || '')
    if(bookmark){
      if(req.headers.get('sec-fetch-site')!=='same-origin'||enrollmentArchiveMode(enrollment)||!canReadEnrollmentStudy(enrollment))
        return NextResponse.json({error:'تعذّر حفظ موضع القراءة لهذا التسجيل.'},{status:403})
      const pages=JSON.parse(unit.content || '[]').length
      const body=await req.json()
      if(!await stillPermitted())return changed()
      return await saveWork(user.id,scope,body,v=>/^\d{1,6}$/.test(v)&&Number(v)<pages)
    }
    // الكتب المقررة للبرنامج + امتحانات الفصول المبنية عليها (منشورة فقط)
    const [books, readyExams, tuitionPlan] = await Promise.all([
      db.book.findMany({
        where: { programId: unit.programId, ...visibleStudyBooks(user.id) },
        orderBy: { createdAt: 'asc' },
        select: { id: true, title: true, author: true, year: true, fileName: true, link: true, source: true },
      }),
      db.programExam.findMany({
        where: { programId: unit.programId, status: 'READY' },
        orderBy: [{ semester: 'asc' }, { createdAt: 'desc' }],
        select: { id: true, title: true, semester: true, durationMin: true, passScore: true },
      }),
      getStudentTuitionPlan(user.id, unit.programId),
    ])
    const semesterExams = await Promise.all(
      readyExams.map(async (e) => {
        const requiredAmount = e.semester >= 2 ? tuitionPlan?.finalRequired ?? 0 : tuitionPlan?.halfRequired ?? 0
        const allowed = !tuitionPlan || tuitionPlan.totalTuition <= 0 || (e.semester >= 2 ? tuitionPlan.secondSemesterAllowed : tuitionPlan.firstSemesterAllowed)
        return {
          id: e.id,
          title: e.title,
          semester: e.semester,
          durationMin: e.durationMin,
          passScore: e.passScore,
          questionCount: await db.programQuestion.count({ where: { examId: e.id, status: 'PUBLISHED' } }),
          tuitionGate: {
            allowed,
            code: allowed ? null : e.semester >= 2 ? 'TUITION_FULL_REQUIRED' : 'TUITION_HALF_REQUIRED',
            totalTuition: tuitionPlan?.totalTuition ?? 0,
            paidTuition: tuitionPlan?.paidTuition ?? 0,
            requiredAmount,
            remainingTuition: tuitionPlan?.remainingTuition ?? 0,
            message: allowed
              ? null
              : e.semester >= 2
              ? `لا يمكن فتح امتحان الفصل الثاني قبل سداد كامل الرسوم الدراسية. المسدد حالياً ${tuitionPlan?.paidTuition ?? 0}$ والمطلوب ${requiredAmount}$.`
              : `لا يمكن فتح امتحان الفصل الأول قبل سداد نصف الرسوم الدراسية على الأقل. المسدد حالياً ${tuitionPlan?.paidTuition ?? 0}$ والمطلوب ${requiredAmount}$.`,
          },
        }
      })
    )
    const finalExam = semesterExams.filter((e) => e.questionCount > 0)[0] || null

    const bookmarkValue=req.nextUrl.searchParams.get('bookmark')==='1' ? await readWork(user.id,scope) : undefined
    // Re-read the current source list as well; old links must not be returned.
    const currentBooks=await db.book.findMany({where:{programId:unit.programId,...visibleStudyBooks(user.id)},orderBy:{createdAt:'asc'},select:{id:true,title:true,author:true,year:true,fileName:true,link:true,source:true}})
    if(JSON.stringify(currentBooks)!==JSON.stringify(books)||!await stillPermitted())return changed()
    return NextResponse.json({
      archiveMode: enrollmentArchiveMode(enrollment),
      bookmark: bookmarkValue,
      unit: {
        id: unit.id,
        order: unit.order,
        title: unit.title,
        summary: unit.summary,
        content: JSON.parse(unit.content || '[]'),
        objectives: studentUnitObjectives(unit.objectives),
        exam: unit.exam?.status === 'READY' ? { id: unit.exam.id, title: unit.exam.title, passScore: unit.exam.passScore } : null,
      },
      program: unit.program,
      books: books.map((b) => ({ id: b.id, title: b.title, author: b.author, year: b.year, isUnitSource: b.id === unit.sourceBookId, hasFile: !!b.fileName, link: b.link, source: b.source })),
      finalExam,
      semesterExams: semesterExams.filter((e) => e.questionCount > 0),
    }, { headers: privateResponse })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 })
    }
    console.error('Unit error:', e)
    return NextResponse.json({ error: 'خطأ في تحميل الوحدة' }, { status: 500 })
  }
}

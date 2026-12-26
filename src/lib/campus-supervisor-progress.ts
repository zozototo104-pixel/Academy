import { db } from './db'

type Pair = { userId: string; programId: string }
type Counts = {
  unitsCompleted: number; unitsTotal: number
  unitExamsPassed: number; unitExamsTotal: number
  programExamsPassed: number; programExamsTotal: number
  assignmentsSubmitted: number; assignmentsTotal: number
}
type Preview = { studentName: string; programId: string; enrollment?: {programTitle:string}; counts?: Counts }

export function progressTopics(question: string) {
  const q = question.normalize('NFKC').replace(/[ً-ْـ]/g,'')
  if (!/طلابي|طلبتي/.test(q)) return []
  return [
    /تقدم|وحدات|قراءة/.test(q) && 'units',
    /امتحان|اختبار/.test(q) && 'exams',
    /واجب|تكليف/.test(q) && 'assignments',
  ].filter((s):s is string => !!s)
}

export function previewLine(preview: Preview | undefined, programId:string, topics:string[]) {
  if (preview?.programId !== programId || !preview?.enrollment || !preview.counts) return null
  const c = preview.counts
  return [preview.studentName, preview.enrollment.programTitle,
    topics.includes('units') && (c.unitsTotal ? 'الوحدات المكتملة '+c.unitsCompleted+' من '+c.unitsTotal : 'لا وحدات في البطاقة'),
    topics.includes('exams') && (c.unitExamsTotal ? 'اختبارات الوحدات المجتازة '+c.unitExamsPassed+' من '+c.unitExamsTotal : 'لا اختبارات وحدات في البطاقة'),
    topics.includes('exams') && (c.programExamsTotal ? 'امتحانات البرنامج المجتازة '+c.programExamsPassed+' من '+c.programExamsTotal : 'لا امتحانات برنامج في البطاقة'),
    topics.includes('assignments') && (c.assignmentsTotal ? 'الواجبات المسلّمة '+c.assignmentsSubmitted+' من '+c.assignmentsTotal : 'لا واجبات منشورة'),
  ].filter(Boolean).join(' · ')
}

// The caller supplies only current registrations from supervisorAppealScope.
// Recheck each student card using the portal's read-only handler in this session.
export async function supervisorProgress(supervisorId:string, current:Pair[], question:string) {
  const topics = progressTopics(question)
  if (!topics.length) return ''
  if (!current.length) return ' لا يوجد تسجيل جارٍ لعرض تقدّمه. راجع قائمة الطلاب المعيّنين.'
  const applications = await db.admissionApplication.findMany({
    where:{supervisorId,OR:current.map(({userId,programId})=>({userId,programId}))},
    orderBy:[{supervisorAt:'desc'},{createdAt:'desc'}],
    distinct:['userId','programId'],take:3,
    select:{id:true,programId:true},
  })
  const { GET } = await import('@/app/api/supervisor/students/route')
  const { NextRequest } = await import('next/server')
  const lines = await Promise.all(applications.map(async app=>{
    if (!app.programId) return null
    const url = new URL('https://campus.invalid/api/supervisor/students')
    url.searchParams.set('admissionId',app.id)
    const res = await GET(new NextRequest(url))
    return res.ok ? previewLine((await res.json()).preview,app.programId,topics) : null
  }))
  const visible = lines.filter(Boolean)
  if (!visible.length) return ' تعذّر عرض بطاقات التقدّم الآن. أعد المحاولة من قائمة طلابك.'
  return ' · من أحدث بطاقات طلابك ('+visible.length+'): '+visible.join(' | ')+
    (visible.length < current.length ? ' · افتح قائمة طلابك لبقية البطاقات.' : '')
}

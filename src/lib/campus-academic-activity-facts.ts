import type {CampusTypedFact} from './campus-agent'
import type {StudyPlan} from './campus-study-plan'
import {transcriptGradeFromRecord} from './transcript-grade'
import type { CampusTranscriptFocus } from './campus-dialogue-academic-parameters'

export function trainingPlanToFacts(
  plan:StudyPlan|null,
  absence:'denied'|'empty'|'unavailable'|'clarify'='empty',
  section:'all'|'reading'|'assignments'|'exams'='all',
):CampusTypedFact[]{
  const fact=(value:string,outcome?:CampusTypedFact['outcome']):CampusTypedFact=>({type:'training_plan',source:'official-campus-study-plan',tool:{name:'training.plan'},value,...(outcome?{outcome}:{})})
  if(!plan)return [fact(absence==='denied'?'خطة التدريب غير متاحة من صلاحية حسابك الحالية.':
    absence==='unavailable'?'تعذّر التحقق من خطة التدريب من المصدر الرسمي الآن.':absence==='clarify'?'يظهر أكثر من تسجيل لهذا البرنامج؛ حدّد التسجيل قبل قراءة خطة التدريب.':'لا تظهر خطة تدريب نشطة متاحة لهذا النطاق حاليًا.',absence)]
  const includeReading=section==='all'||section==='reading'
  const includeAssignments=section==='all'||section==='assignments'
  const includeExams=section==='all'||section==='exams'
  const rows=[
    ...(includeReading?(plan.reading??[]).map(r=>'قراءة: '+r.title+(r.href?' (متاحة)':' — '+(r.reason??'الإتاحة غير مثبتة'))):[]),
    ...(includeAssignments?(plan.assignments??[]).map(r=>'واجب: '+r):[]),
    ...(includeExams?(plan.exams??[]).map(r=>'امتحان: '+r):[]),
  ]
  const missing=[
    ...(includeReading&&plan.reading==null?[fact('تعذّر التحقق من قائمة القراءة في الخطة الحالية.','unavailable')]:[]),
    ...(includeAssignments&&plan.assignments==null?[fact('تعذّر التحقق من قائمة الواجبات في الخطة الحالية.','unavailable')]:[]),
    ...(includeExams&&!plan.examsHref&&!plan.exams?.length?[fact('تعذّر التحقق من قائمة الامتحانات في الخطة الحالية.','unavailable')]:[]),
  ]
  return [fact('خطة أنشطة البرنامج «'+plan.title+'»؛ فتح الخطة لا يبدأ محاولة ولا يسجل حضورًا أو درجة تدريب.'),
    ...rows.slice(0,8).map(row=>fact(row)),...(rows.length>8?[fact('هذه بعض الأنشطة في الخطة؛ افتح القاعة لعرض الباقي.')]:[]),
    ...missing,...(!rows.length&&!missing.length?[fact('لا تظهر أنشطة متبقية في '+(section==='all'?'القراءة الحالية للخطة':'هذا القسم من الخطة الحالية')+'؛ راجعها داخل قاعة التدريب.')]:[])]
}
export type TranscriptSummary={programs?:{programId:string;enrollmentId?:string;title:string;status:string;finalScore?:number|null;gradebook?:{score?:number|null}|null;gradeStatus?:unknown;completedUnits?:number;unitsCount?:number}[]}
export function academicTranscriptToFacts(
  data:TranscriptSummary,
  programId?:string,
  focus:CampusTranscriptFocus='summary',
):CampusTypedFact[]{
  const fact=(value:string,outcome?:CampusTypedFact['outcome']):CampusTypedFact=>({type:'academic_transcript',source:'official-transcript',tool:{name:'academic-record.transcript'},value,...(outcome?{outcome}:{})})
  if(!Array.isArray(data?.programs))return [fact('تعذّرت قراءة السجل الأكاديمي الآن.','unavailable')]
  const programs=data.programs.filter(p=>!programId||p.programId===programId)
  if(!programs.length)return [fact('لا يظهر تسجيل في السجل الأكاديمي لهذا النطاق.','empty')]
  const label:Record<string,string>={ACTIVE:'نشط',COMPLETED:'مكتمل',EXPIRED:'منتهٍ',SUSPENDED:'موقوف',WAITING_HUMAN_COHORT:'بانتظار إطلاق الدفعة البشرية',CERTIFIED:'تسجيل مكتمل (خريج)'}
  return [...programs.slice(0,8).flatMap(p=>{
    if(focus==='status'){
      return [fact('السجل الأكاديمي لبرنامج «'+p.title+'»؛ الحالة '+(label[p.status]??'حالة مسجلة')+'؛ هذا عرض للسجل، وليس إصدار شهادة أو قرار اعتماد جديد.')]
    }
    if(p.status==='WAITING_HUMAN_COHORT')return [fact('السجل الأكاديمي لبرنامج «'+p.title+'»؛ بانتظار إطلاق الدفعة البشرية، لم تبدأ الدراسة ولا توجد درجة نهائية بعد.')]
    const grade=transcriptGradeFromRecord(p)
    if(focus==='grade'){
      if(grade.status==='unavailable')return [fact('تعذّر التحقق من الدرجة النهائية لبرنامج «'+p.title+'» من المصدر الرسمي.','unavailable')]
      return [fact('الدرجة في السجل الأكاديمي لبرنامج «'+p.title+'»: '+(grade.score!==null?(grade.status==='historical'?'الدرجة التاريخية المسجلة ':'')+grade.score+'٪':'قيد الاكتمال')+'؛ هذا عرض للدرجة في السجل، وليس إصدار شهادة أو قرار اعتماد جديد.')]
    }
    const header='السجل الأكاديمي لبرنامج «'+p.title+'»؛ الحالة '+(label[p.status]??'حالة مسجلة')+'؛ هذا عرض للسجل، وليس إصدار شهادة أو قرار اعتماد جديد.'
    if(grade.status==='unavailable')return [fact(header),fact('تعذّر التحقق من الدرجة النهائية لهذا البرنامج من المصدر الرسمي.','unavailable')]
    return [fact(header+'؛ '+(grade.score!==null?'الدرجة '+(grade.status==='historical'?'التاريخية المسجلة ':'كما تظهر في السجل ')+grade.score+'٪':'الدرجة قيد الاكتمال'))]
  }),...(programs.length>8?[fact('هذه بعض البرامج المسجلة؛ افتح السجل الأكاديمي لعرض الباقي.')]:[])]
}

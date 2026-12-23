import type {CampusTypedFact} from './campus-agent'
import type {StudyPlan} from './campus-study-plan'

export function trainingPlanToFacts(plan:StudyPlan|null):CampusTypedFact[]{
  const fact=(value:string,outcome?:CampusTypedFact['outcome']):CampusTypedFact=>({type:'training_plan',source:'official-campus-study-plan',tool:{name:'training.plan'},value,...(outcome?{outcome}:{})})
  if(!plan)return [fact('لا يوجد تسجيل نشط متاح للتدريب على أنشطة هذا البرنامج من جلستك.','denied')]
  const rows=[...(plan.reading??[]).map(r=>'قراءة: '+r.title+(r.href?' (متاحة)':' — '+(r.reason??'الإتاحة غير مثبتة'))),
    ...(plan.assignments??[]).map(r=>'واجب: '+r),...(plan.exams??[]).map(r=>'امتحان: '+r)]
  return [fact('خطة أنشطة البرنامج «'+plan.title+'»؛ '+(plan.progress??'تعذّر تأكيد تقدم الوحدات من الخطة')+'؛ فتح الخطة لا يبدأ محاولة ولا يسجل حضورًا أو درجة تدريب.'),
    ...rows.slice(0,8).map(row=>fact(row)),...(rows.length>8?[fact('هذه بعض الأنشطة في الخطة؛ افتح القاعة لعرض الباقي.')]:[]),
    ...(!rows.length?[fact('لا تظهر أنشطة متبقية في القراءة الحالية للخطة؛ راجعها داخل قاعة التدريب.')]:[])]
}
export type TranscriptSummary={programs?:{programId:string;title:string;status:string;finalScore?:number|null;gradebook?:{score?:number|null};completedUnits?:number;unitsCount?:number}[]}
export function academicTranscriptToFacts(data:TranscriptSummary,programId?:string):CampusTypedFact[]{
  const fact=(value:string,outcome?:CampusTypedFact['outcome']):CampusTypedFact=>({type:'academic_transcript',source:'official-transcript',tool:{name:'academic-record.transcript'},value,...(outcome?{outcome}:{})})
  if(!Array.isArray(data?.programs))return [fact('تعذّرت قراءة السجل الأكاديمي الآن.','unavailable')]
  const programs=data.programs.filter(p=>!programId||p.programId===programId)
  if(!programs.length)return [fact('لا يظهر تسجيل في السجل الأكاديمي لهذا النطاق.','empty')]
  const label:Record<string,string>={ACTIVE:'نشط',COMPLETED:'مكتمل',EXPIRED:'منتهٍ',SUSPENDED:'موقوف'}
  return [...programs.slice(0,8).map(p=>{
    const grade=p.gradebook?.score??p.finalScore
    return fact('السجل الأكاديمي لبرنامج «'+p.title+'»؛ الحالة '+(label[p.status]??'حالة مسجلة')+'؛ '+
      (typeof grade==='number'&&Number.isFinite(grade)?'الدرجة كما تظهر في السجل '+grade+'٪':'الدرجة قيد الاكتمال')+
      (Number.isFinite(p.completedUnits)&&Number.isFinite(p.unitsCount)?'؛ الوحدات المكتملة '+p.completedUnits+' من '+p.unitsCount:'')+
      '؛ هذا عرض للسجل، وليس إصدار شهادة أو قرار اعتماد جديد.')
  }),...(programs.length>8?[fact('هذه بعض البرامج المسجلة؛ افتح السجل الأكاديمي لعرض الباقي.')]:[])]
}

export type CampusStudentReviewFamily='reopen'|'extension'|'unit-grade'|'final-grade'|'proof'
export type CampusStudentReviewTarget={family:CampusStudentReviewFamily;semester?:number|null;count?:true;collection?:true;state?:'PENDING'|'APPROVED'|'ACCEPTED'|'REJECTED'|'REVIEWED'|'ARCHIVED'}
/** Select a record family, never a prewritten response or a guessed
 * lifecycle state. Generic "appeal" needs the type of appeal first. */
export function campusStudentReviewTarget(question:string):CampusStudentReviewTarget|undefined{
  const q=question.normalize('NFKC').replace(/[أإآٱ]/g,'ا').replace(/[ً-ْـ]/g,'').replace(/ة/g,'ه').replace(/ى/g,'ي')
  if(/كيف (?:اقدم|ارفع|ارسل|اطلب)|بدي (?:اقدم|ارفع|ارسل|اطلب)/.test(q))return undefined
  const options:CampusStudentReviewFamily[]=[]
  if(/(?:التماس|اعتراض|طلب|مراجع|فتح).*(?:اعاده فتح|فتح الفصل|فتح الامتحان|فتح الوحده)/.test(q)||/اعاده فتح/.test(q))options.push('reopen')
  if(/تمديد|تجديد المده|طلب مده اضافيه/.test(q))options.push('extension')
  if(/التماس|اعتراض|مراجع|تصحيح/.test(q)&&/درجه|نتيجه|علامه|تصحيح/.test(q)){
    if(/وحده|الوحدات/.test(q))options.push('unit-grade')
    if(/فصل|شامل|نهائي/.test(q))options.push('final-grade')
  }
  if(/اثبات (?:دفع|سداد|تحويل)|اثباتات (?:الدفع|السداد)|ايصال الدفع/.test(q))options.push('proof')
  if(options.length!==1)return undefined
  const family=options[0]
  const normalized=q.replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632))
  const semesters=new Set<number>()
  if(/فصل\s+(?:ال)?اول|فصل\s+1(?:\D|$)/.test(normalized))semesters.add(1)
  if(/فصل\s+(?:ال)?(?:ثاني|تاني)|فصل\s+2(?:\D|$)/.test(normalized))semesters.add(2)
  if(/شامل/.test(normalized))semesters.add(3)
  if(/فصل\s+(?:ال)?(?:ثالث|رابع|خامس|سادس|سابع|ثامن|تاسع|عاشر|[3-9]|\d{2,})(?:\D|$)/.test(normalized))return undefined
  const wholeProgramme=family==='extension'&&/تمديد (?:مده )?(?:البرنامج|برنامجي)(?:\s+(?:كامل|كله|بالكامل)|(?=[؟?!. ]*$))|تمديد (?:مده )?الدراسه كامله|تمديد كامل البرنامج/.test(normalized)
  if(wholeProgramme&&semesters.size)return undefined
  // Specific units/attempts and invoice/proof identifiers must use their
  // exact dedicated source, not the count of other records.
  if(/وحده\s+(?:ال)?(?:اول|ثاني|تاني|ثالث|رابع|خامس|\d)|امتحان\s+(?:ال)?(?:اول|ثاني|تاني|ثالث|\d)|محاوله\s+(?:ال)?(?:اول|ثاني|تاني|\d)|فاتوره\s+رقم|اثبات\s+رقم/.test(normalized))return undefined
  if(/فصل.*(?:و|او)\s*(?:ال)?(?:اول|ثاني|تاني|[12])/.test(normalized))return undefined
  if(semesters.size>1||family==='proof'&&semesters.size||family!=='final-grade'&&semesters.has(3))return undefined
  const count=/كم|قديش|عدد|مجموع|اجمالي/.test(q)
  const collection=count||/جميع|كل |طلبات|التماسات|مراجعات|اثباتات/.test(q)
  const states:NonNullable<CampusStudentReviewTarget['state']>[]=[]
  if(collection){
    if(/معلق|بانتظار|قيد المراجع/.test(q))states.push('PENDING')
    if(/مرفوض/.test(q))states.push('REJECTED')
    if(/مقبول|معتمد/.test(q))states.push(family==='proof'?'ACCEPTED':'APPROVED')
    if(/تمت مراجع|تم تصحيح/.test(q))states.push('REVIEWED')
    if(/مؤرشف/.test(q))states.push('ARCHIVED')
    if(states.length>1)return undefined
    if(states[0]&&!(family==='proof'?['PENDING','ACCEPTED','REJECTED']:family==='unit-grade'||family==='final-grade'?['PENDING','REVIEWED']:family==='extension'?['PENDING','APPROVED','REJECTED']:['PENDING','APPROVED','REJECTED','ARCHIVED']).includes(states[0]))return undefined
  }
  return {family,...(wholeProgramme?{semester:null}:semesters.size?{semester:[...semesters][0]}:{}),...(count?{count:true}:{}),...(collection?{collection:true}:{}),...(states.length?{state:states[0]}:{})}


}

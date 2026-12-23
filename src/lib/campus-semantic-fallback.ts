import {projectCampusLanguage,type CampusLanguageSymbol} from './campus-semantic-language'
import type {CampusToolName} from './campus-agent'

type Request={index:number;operationText:string;contextUnit?:boolean}
type Choice={index:number;language:ReturnType<typeof projectCampusLanguage>;allowed:CampusToolName[]}
/** The fixed vocabulary selects possible *services*, never facts or
 * answers. The configured model may choose only among these services.
 * Unknown words, other-person references and raw identifiers never
 * become provider prompt text. */
function possibleServices(symbols:readonly CampusLanguageSymbol[],role:string):CampusToolName[]{
 const has=(...names:CampusLanguageSymbol[])=>names.some(n=>symbols.includes(n))
 if(has('PROTECTED','OTHER_PERSON','POSSESSIVE_OTHER','ACTION_CANCEL')||!has('WHAT','WHEN','HOW','WHY','WHERE','WHETHER','QUANTITY','STATUS','WANT','ACTION_READ','ACTION_EXPLAIN','MINE','POSSESSIVE_SELF','REMAINING','ELIGIBILITY'))return []
 const personal=has('POSSESSIVE_SELF','MINE')||has('LIABILITY_SELF')&&has('REMAINING')&&has('FEE'),general=has('GENERAL')
 const student=role==='STUDENT',staff=role==='ADMIN'||role==='SUPERVISOR'
 const allowed=new Set<CampusToolName>()
 const add=(...tools:CampusToolName[])=>tools.forEach(t=>allowed.add(t))
 if(has('ACCOUNT')&&has('STATUS','WHAT','POSSESSIVE_SELF','MINE')&&!(has('NOT')&&has('APPLICATION','PROCEDURE')&&!personal))add('account.context')
 if(has('SUPPORT')&&personal&&(student||role==='VISITOR'))add('support.status')
 if(has('PASSWORD')&&has('HOW','WHY','ACTION_READ'))add('support.access_help')
 if(has('PROGRAM')&&general&&!personal)add('programs.catalog')
 if(has('SCHOLARSHIP')&&general&&!personal)add('scholarships.offers')
 if(has('APPLICATION')&&has('HOW','ACTION_SUBMIT','PROCEDURE','WHERE','START')&&!personal)add('admissions.application_help')
 if(student){
   if(has('COHORT','BATCH_OR_PAYMENT')&&has('LAUNCH','START')&&personal)add('admissions.cohort_launch')
   else if(personal&&(has('INVOICE')||has('SETTLEMENT')&&has('BATCH_OR_PAYMENT')))add('finance.invoices')
   if(personal&&(has('INSTALLMENT')||has('PLAN')&&has('FEE')||has('PROGRAM')&&has('FEE')&&has('REMAINING')&&!has('INVOICE')))add('finance.installments')
   // A bare fee/balance may mean an invoice or the remaining tuition
   // plan. Do not infer which private ledger the asker intended.
   if(has('SCHOLARSHIP')&&personal)add('scholarships.status')
   if(has('APPLICATION','DOCUMENT')&&personal&&!has('ACTION_SUBMIT'))add('admissions.status')
   if(has('EXAM')&&personal&&!has('ACTION_EXPLAIN')){
     if(has('ATTEMPT'))add('exams.attempts')
     else if(has('APPEAL','ELIGIBILITY'))add('exams.appeal_eligibility')
     else add('exams.list')
   }
   if(has('ASSIGNMENT')&&personal)add('assignments.list')
   if(has('UNIT','STUDY')&&personal)add(has('UNIT')?'program.units':'program.progress')
   if(has('TRAINING')&&personal)add('training.plan')
   if(has('LECTURE')&&personal)add('lectures.schedule')
   if(has('SUPERVISION')&&personal)add('supervisor.notes')
   if(has('THESIS')&&personal)add('thesis.status')
   if(has('CERTIFICATE')&&personal)add('certificates.status')
 }
 if((student||role==='VISITOR'||staff)&&has('MEETING')&&personal)add('meetings.schedule')
 if(has('LIBRARY')&&has('ACTION_READ','WHAT','WANT')&&!has('ACTION_EXPLAIN'))add('library.search')
 if(has('LIBRARY')&&has('ACTION_EXPLAIN'))add('library.explain')
 // Administrative counters need their dedicated local field reader, not
 // inferred private rows or a guessed statistic. The existing planner
 // supplies those tools only when a concrete official field is known.
 return [...allowed]
}
export function campusSemanticFallbackCandidates(requests:readonly Request[],role:string,privateValues:readonly string[]):Choice[]{
 return requests.flatMap(r=>{
   const language=projectCampusLanguage(r.operationText,privateValues)
   if(language.overflow||!language.parts.length||language.parts.length!==1&&!r.contextUnit)return []
   const symbols=language.parts.flatMap(part=>part.symbols)
   if(symbols.length>64)return []
   const allowed=possibleServices(symbols,role).filter(tool=>!r.contextUnit||tool!=='account.context'||language.parts.at(-1)?.symbols.includes('ACCOUNT')||!symbols.includes('APPLICATION'))
   return allowed.length?[{index:r.index,language,allowed}]:[]
 })
}
export async function chooseCampusSemanticFallback(requests:readonly Request[],role:string,privateValues:readonly string[],deadlineMs:number,
 model?:typeof import('./text-ai').textAiComplete):Promise<{attempted:boolean;selections:Map<string,CampusToolName>}>{
 const choices=campusSemanticFallbackCandidates(requests,role,privateValues)
 const selections=new Map<string,CampusToolName>()
 if(!choices.length)return {attempted:false,selections}
 if(Date.now()>=deadlineMs)return {attempted:true,selections}
 try{
   const complete=model??(await import('./text-ai')).textAiComplete
   const raw=await complete({system:[
     'أنت مخطط طلب جامعي، لا تجيب السؤال ولا تقرر الصلاحيات ولا تبدأ إجراءً.',
     'لكل موضع اختر خدمة واحدة فقط من allowed إن كانت الرموز اللغوية تدل بوضوح عليها؛ وإلا null. UNKNOWN لا يجوز تخمينه.',
     'لا توسع نطاق حساب أو تعوّض سجلًا بآخر، لا تتبع طلبًا عن شخص آخر، ولا تستخدم خدمة عامة بدل طلب خاص.',
     'أعد JSON فقط: {"choices":[{"index":1,"tool":"account.context"}]} أو tool:null.'
   ].join('\n'),history:[{role:'user',text:JSON.stringify({role,choices})}],purpose:'CHAT',taskLevel:'GENERAL',
     preserveDbSettingsConnectionError:true,temperature:0,maxOutputTokens:400,json:true,deadlineMs})
   const parsed=JSON.parse(raw.trim().replace(/^\x60\x60\x60(?:json)?\s*/i,'').replace(/\s*\x60\x60\x60$/,''))
   if(!parsed||!Array.isArray(parsed.choices)||parsed.choices.length!==choices.length)return {attempted:true,selections}
   const seen=new Set<number>()
   const byOperation=new Map<string,CampusToolName|null>()
   for(const row of parsed.choices){
     if(!row||!Number.isInteger(row.index)||seen.has(row.index))return {attempted:true,selections:new Map()}
     const choice=choices.find(c=>c.index===row.index)
     if(!choice||row.tool!==null&&!choice.allowed.includes(row.tool))return {attempted:true,selections:new Map()}
     seen.add(row.index)
     const operation=requests.find(r=>r.index===row.index)!.operationText
     if(byOperation.has(operation)&&byOperation.get(operation)!==row.tool)return {attempted:true,selections:new Map()}
     byOperation.set(operation,row.tool)
   }
   for(const [operation,tool] of byOperation){
     if(tool)selections.set(operation,tool)
   }
 }catch{/* honest clarification, never a fabricated source */}
 return {attempted:true,selections}
}

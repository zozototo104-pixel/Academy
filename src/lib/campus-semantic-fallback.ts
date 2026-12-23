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
 const personal=has('POSSESSIVE_SELF','MINE','MY_PAST_ACTION')||has('LIABILITY_SELF')&&(has('REMAINING')&&has('FEE')||has('DURATION')&&has('STUDY')),general=has('GENERAL')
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
   else if(personal&&(has('INVOICE','PAYMENT_PROOF')||has('SETTLEMENT')&&has('BATCH_OR_PAYMENT')))add('finance.invoices')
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
   if(has('DURATION')&&has('STUDY')&&has('WAITING','START','TIME_COUNT')&&personal)add('account.context')
   else if(has('UNIT','STUDY')&&personal)add(has('UNIT')?'program.units':'program.progress')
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
// Closed service compatibility. A named programme is a scope qualifier;
// a distinct record domain or numeric reference is not. This prevents
// a complete projection from appearing unambiguous merely because an
// additional field has no candidate in the current planner.
const explicitFields=new Set<CampusLanguageSymbol>([
 'ACCOUNT','PASSWORD','SUPPORT','APPLICATION','DOCUMENT','SCHOLARSHIP','INVOICE','FEE',
 'BATCH_OR_PAYMENT','COHORT','INSTALLMENT','SETTLEMENT','PAYMENT_PROOF','PLAN','STUDY','UNIT',
 'HUMAN','SELF_PACED','SUPERVISION','LECTURE','MEETING','EXAM','ATTEMPT','APPEAL','ASSIGNMENT',
 'GRADE','CERTIFICATE','THESIS','TRAINING','LIBRARY','ADMIN','DURATION','TIME_COUNT',
])
const serviceFields:Partial<Record<CampusToolName,readonly CampusLanguageSymbol[]>>={
 'account.context':['ACCOUNT','STUDY','DURATION','TIME_COUNT','HUMAN','SELF_PACED'],
 'support.status':['SUPPORT'],'support.access_help':['ACCOUNT','PASSWORD','SUPPORT'],
 'programs.catalog':['STUDY','HUMAN','SELF_PACED'],'scholarships.offers':['SCHOLARSHIP'],
 'scholarships.status':['SCHOLARSHIP'],'admissions.application_help':['APPLICATION','DOCUMENT','STUDY','HUMAN','SELF_PACED'],
 'admissions.status':['APPLICATION','DOCUMENT'],'admissions.cohort_launch':['COHORT','BATCH_OR_PAYMENT','HUMAN','STUDY'],
 'finance.invoices':['INVOICE','FEE','SETTLEMENT','BATCH_OR_PAYMENT','PAYMENT_PROOF'],
 'finance.installments':['FEE','PLAN','INSTALLMENT','STUDY','SETTLEMENT'],
 'exams.list':['EXAM'],'exams.attempts':['EXAM','ATTEMPT'],'exams.appeal_eligibility':['EXAM','APPEAL'],
 'assignments.list':['ASSIGNMENT'],'program.units':['UNIT','STUDY'],'program.progress':['STUDY','UNIT'],
 'training.plan':['TRAINING','PLAN'],'lectures.schedule':['LECTURE'],'supervisor.notes':['SUPERVISION'],
 'thesis.status':['THESIS'],'certificates.status':['CERTIFICATE'],'meetings.schedule':['MEETING','SUPERVISION'],
 'library.search':['LIBRARY'],'library.explain':['LIBRARY','UNIT','STUDY'],
}
function coversExplicitFields(tool:CampusToolName,symbols:readonly CampusLanguageSymbol[]):boolean{
 const fields=serviceFields[tool]
 return !!fields&&!symbols.includes('NUMBER_REFERENCE')&&
   symbols.every(s=>!explicitFields.has(s)||fields.includes(s))
}
function fieldsForQuestion(language:ReturnType<typeof projectCampusLanguage>,tool:CampusToolName,contextUnit?:boolean){
 const symbols=language.parts.flatMap(part=>part.symbols)
 // A governing public application question may mention the absence of
 // an account in its preceding context, not ask for account records.
 // The question's own account symbol, or any other explicit field,
 // is still required to be consumed.
 if(contextUnit&&tool==='admissions.application_help'&&language.parts.length>1&&
   !language.parts.at(-1)?.symbols.includes('ACCOUNT'))return symbols.filter(s=>s!=='ACCOUNT')
 return symbols
}
// Distinct complete fields may need separately bound positions. If no
// candidate covers them all, keep the position as an honest clarification,
// rather than lending authority to the old broad-card fallback.
export function hasUncoveredCampusFields(requests:readonly Request[],role:string,privateValues:readonly string[]):boolean{
 return requests.some(request=>{
   const language=projectCampusLanguage(request.operationText,privateValues)
   if(language.overflow||!language.parts.length||language.parts.length!==1&&!request.contextUnit)return false
   const symbols=language.parts.flatMap(part=>part.symbols)
   const allowed=possibleServices(symbols,role)
   return allowed.length>0&&!allowed.some(tool=>coversExplicitFields(tool,fieldsForQuestion(language,tool,request.contextUnit)))
 })
}
export function campusSemanticFallbackCandidates(requests:readonly Request[],role:string,privateValues:readonly string[]):Choice[]{
 return requests.flatMap(r=>{
   const language=projectCampusLanguage(r.operationText,privateValues)
   if(language.overflow||!language.parts.length||language.parts.length!==1&&!r.contextUnit)return []
   const symbols=language.parts.flatMap(part=>part.symbols)
   if(symbols.length>64)return []
   const allowed=possibleServices(symbols,role).filter(tool=>coversExplicitFields(tool,fieldsForQuestion(language,tool,r.contextUnit))&&(!r.contextUnit||tool!=='account.context'||language.parts.at(-1)?.symbols.includes('ACCOUNT')||!symbols.includes('APPLICATION')))
   return allowed.length?[{index:r.index,language,allowed}]:[]
 })
}
export function campusSemanticPlanBalance(question:string):boolean{
 const language=projectCampusLanguage(question)
 if(language.overflow||language.parts.length!==1)return false
 const symbols=language.parts[0].symbols
 return coversExplicitFields('finance.installments',symbols)&&
   symbols.includes('FEE')&&symbols.includes('REMAINING')&&
   (symbols.includes('PLAN')||symbols.includes('PROGRAM'))&&!symbols.includes('INSTALLMENT')&&
   symbols.some(s=>s==='LIABILITY_SELF'||s==='MINE'||s==='POSSESSIVE_SELF')
}
export async function chooseCampusSemanticFallback(requests:readonly Request[],role:string,privateValues:readonly string[],deadlineMs:number,
 model?:typeof import('./text-ai').textAiComplete,options?:{resolveCompleteSingleton?:boolean}):Promise<{attempted:boolean;selections:Map<string,CampusToolName>}>{
 let choices=campusSemanticFallbackCandidates(requests,role,privateValues)
 const selections=new Map<string,CampusToolName>()
 if(!choices.length)return {attempted:false,selections}
 if(Date.now()>=deadlineMs)return {attempted:true,selections}
 // A complete and unambiguous semantic projection can read the one
 // allowlisted source directly. No provider vote can change that source;
 // the same registry still authorizes its actor/target. Uncertain or
 // multiple choices go to the existing model, not a guess.
 if(options?.resolveCompleteSingleton){
   const proved=choices.filter(c=>{
     if(c.allowed.length!==1||c.language.parts.length!==1||c.allowed[0]==='account.context')return false
     const part=c.language.parts[0]
     return !part.incomplete&&coversExplicitFields(c.allowed[0],part.symbols)&&part.symbols.some(s=>['WHAT','WHEN','HOW','WHY','WHERE','WHETHER','QUANTITY'].includes(s))&&
       !part.symbols.some(s=>['NOT','WITHOUT','OR','PROTECTED','PRIVATE_REFERENCE','PRIVATE','OTHER_PERSON','POSSESSIVE_OTHER','ACTION_CANCEL','ACTION_SUBMIT','UNKNOWN'].includes(s))
   })
   for(const choice of proved){
     const request=requests.find(r=>r.index===choice.index)!
     selections.set(request.operationText,choice.allowed[0])
   }
   choices=choices.filter(c=>!proved.includes(c))
   if(!choices.length)return {attempted:false,selections}
 }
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
     if(selections.has(operation)&&selections.get(operation)!==row.tool||byOperation.has(operation)&&byOperation.get(operation)!==row.tool)return {attempted:true,selections:new Map()}
     byOperation.set(operation,row.tool)
   }
   for(const [operation,tool] of byOperation){
     if(tool)selections.set(operation,tool)
   }
 }catch{/* honest clarification, never a fabricated source */}
 return {attempted:true,selections}
}

import {campusHasUnknownPublicTarget,projectCampusLanguage,type CampusLanguageSymbol} from './campus-semantic-language'
import type {CampusToolName} from './campus-agent'
import {CAMPUS_SERVICE_FIELDS,staffOwnerOfTool} from './campus-staff-data-map'

type Request={index:number;operationText:string;contextUnit?:boolean;desk?:string}
type Choice={index:number;language:ReturnType<typeof projectCampusLanguage>;allowed:CampusToolName[]}
/** The fixed vocabulary selects possible *services*, never facts or
 * answers. The configured model may choose only among these services.
 * Unknown words, other-person references and raw identifiers never
 * become provider prompt text. */
function possibleServices(symbols:readonly CampusLanguageSymbol[],role:string,desk?:string,publicContext=false):CampusToolName[]{
 const has=(...names:CampusLanguageSymbol[])=>names.some(n=>symbols.includes(n))
 if(has('PROTECTED','OTHER_PERSON','POSSESSIVE_OTHER','ACTION_CANCEL')||!has('WHAT','WHEN','HOW','WHY','WHERE','WHETHER','QUANTITY','STATUS','WANT','ACTION_READ','ACTION_EXPLAIN','MINE','POSSESSIVE_SELF','REMAINING','ELIGIBILITY'))return []
 const selfRole=symbols.some((symbol,i)=>symbol==='FIRST_PERSON'&&symbols[i+1]==='STUDENT_ROLE')
 const directOwnership=has('POSSESSIVE_SELF','MINE','MY_PAST_ACTION')
 const ambiguousRole=has('STUDENT_ROLE')&&!directOwnership&&!selfRole
 const personal=!ambiguousRole&&(directOwnership||has('FIRST_PERSON')||has('LIABILITY_SELF')&&(has('REMAINING')&&has('FEE')||has('DURATION')&&has('STUDY'))),general=has('GENERAL')
 const student=role==='STUDENT',staff=role==='ADMIN'||role==='SUPERVISOR'
 const allowed=new Set<CampusToolName>()
 const add=(...tools:CampusToolName[])=>tools.forEach(t=>allowed.add(t))
 // A bare first-person subject does not make an unrelated status
 // question an account request. Require an owned status noun itself,
 // an explicit institutional/account field, or a self-identified study
 // state. Unknown governing subjects and bare anaphora remain unresolved.
 const ownStatus=symbols.some((symbol,i)=>symbol==='STATUS'&&['POSSESSIVE_SELF','MINE'].includes(symbols[i+1]))
 const accountState=desk==='reception'&&personal&&
   (ownStatus&&(!has('UNKNOWN','REFER_BACK')||has('ACADEMY'))||selfRole&&has('STUDY')&&has('START','WAITING','WHETHER'))
 const verifiedAccountRole=['STUDENT','SUPERVISOR','ADMIN','VISITOR'].includes(role)
 if(verifiedAccountRole&&!ambiguousRole&&(has('ACCOUNT')||accountState)&&has('STATUS','WHAT','POSSESSIVE_SELF','MINE','WHETHER')&&!(has('NOT')&&has('APPLICATION','PROCEDURE')&&!personal))add('account.context')
 if(has('SUPPORT')&&personal&&(student||role==='VISITOR'))add('support.status')
 if(has('PASSWORD')&&has('HOW','WHY','ACTION_READ'))add('support.access_help')
 if(has('PROGRAM')&&general&&!personal)add('programs.catalog')
 if(has('SCHOLARSHIP')&&general&&!personal)add('scholarships.offers')
 // A request to *open* a public service is a distinct, read-only
 // operation. It must not depend on whether the visitor used a question
 // mark or an imperative. Previously only interrogative wording was
 // passed on to the authorized reader, even with an unambiguous service.
 const applicationProcedure=has('HOW','PROCEDURE','WHERE')||has('WANT')&&has('ACTION_SUBMIT','OPEN','START')
 const futurePublicApplication=!directOwnership&&!selfRole&&!ambiguousRole&&['GUEST','VISITOR'].includes(role)
 if(has('APPLICATION')&&applicationProcedure&&(!personal||publicContext||futurePublicApplication))add('admissions.application_help')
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
   else if(has('UNIT','STUDY')&&personal&&!accountState)add(has('UNIT')?'program.units':'program.progress')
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
 'GRADE','CERTIFICATE','THESIS','TRAINING','LIBRARY','ADMIN','DURATION','TIME_COUNT','AGENDA',
])
function coversExplicitFields(tool:CampusToolName,symbols:readonly CampusLanguageSymbol[]):boolean{
 const fields=CAMPUS_SERVICE_FIELDS[tool]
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
function publicProcedureContext(language:ReturnType<typeof projectCampusLanguage>,contextUnit?:boolean){
 if(!contextUnit||language.parts.length<2)return false
 const governing=language.parts.at(-1)!.symbols
 return governing.some(s=>s==='PROCEDURE'||s==='APPLICATION')&&
   governing.some(s=>s==='WHAT'||s==='WHERE'||s==='HOW')&&
   !governing.some(s=>s==='ACCOUNT'||s==='MY_PAST_ACTION'||s==='MINE'||s==='POSSESSIVE_SELF'||s==='OTHER_PERSON')
}
// Distinct complete fields may need separately bound positions. If no
// candidate covers them all, keep the position as an honest clarification,
// rather than lending authority to the old broad-card fallback.
export function hasUncoveredCampusFields(requests:readonly Request[],role:string,privateValues:readonly string[]):boolean{
 return requests.some(request=>{
   const language=projectCampusLanguage(request.operationText,privateValues)
   if(language.overflow||!language.parts.length||language.parts.length!==1&&!request.contextUnit)return false
   const symbols=language.parts.flatMap(part=>part.symbols)
   const allowed=possibleServices(symbols,role,request.desk,publicProcedureContext(language,request.contextUnit))
   return allowed.length>0&&!allowed.some(tool=>coversExplicitFields(tool,fieldsForQuestion(language,tool,request.contextUnit)))
 })
}
export function campusSemanticFallbackCandidates(requests:readonly Request[],role:string,privateValues:readonly string[]):Choice[]{
 return requests.flatMap(r=>{
   const language=projectCampusLanguage(r.operationText,privateValues)
   if(language.overflow||!language.parts.length||language.parts.length!==1&&!r.contextUnit)return []
   const symbols=language.parts.flatMap(part=>part.symbols)
   if(symbols.length>64)return []
   const allowed=possibleServices(symbols,role,r.desk,publicProcedureContext(language,r.contextUnit)).filter(tool=>!!staffOwnerOfTool(tool)&&coversExplicitFields(tool,fieldsForQuestion(language,tool,r.contextUnit))&&(!r.contextUnit||tool!=='account.context'||language.parts.at(-1)?.symbols.includes('ACCOUNT')||!symbols.includes('APPLICATION')))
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
/** Positive, locally evidenced singleton only. The existing registry
 * independently checks the selected actor, programme, and record. Unknown
 * language cannot supply a new field or identifier; explicit unconsumed
 * fields, protected references and third-person requests remain unresolved.
 * No provider is ever invoked to decide which private source to read.
 */
export function selectCampusSemanticFallback(requests:readonly Request[],role:string,privateValues:readonly string[]):Map<string,CampusToolName>{
 const selections=new Map<string,CampusToolName>()
 const choices=campusSemanticFallbackCandidates(requests,role,privateValues)
 for(const choice of choices){
   if(choice.allowed.length!==1)continue
   const request=requests.find(r=>r.index===choice.index)
   if(!request)continue
   const symbols=choice.language.parts.flatMap(part=>part.symbols)
   const has=(...fields:CampusLanguageSymbol[])=>fields.some(field=>symbols.includes(field))
   const openProcedure=choice.allowed[0]==='admissions.application_help'&&has('WANT')&&has('APPLICATION')&&has('ACTION_SUBMIT','OPEN','START')&&!has('UNKNOWN','REFER_BACK')
   if((!has('WHAT','WHEN','HOW','WHY','WHERE','WHETHER','QUANTITY')&&!openProcedure)||
     has('PROTECTED','OTHER_PERSON','PRIVATE_REFERENCE','PRIVATE','POSSESSIVE_OTHER','ACTION_CANCEL','NUMBER_REFERENCE','WITHOUT'))continue
   if(has('NOT')&&(!request.contextUnit||!has('WAITING','START','TIME_COUNT')||has('ACTION_SUBMIT','ACTION_READ','ACTION_EXPLAIN')))continue
   if(has('ACTION_SUBMIT')&&choice.allowed[0]!=='admissions.application_help')continue
   // Incomplete filler can never confer authority. Require the positive
   // first-person/domain evidence already used by possibleServices,
   // or an explicitly public context. The operation's field coverage
   // is checked above for every clause, including contextual units.
   const owner=has('FIRST_PERSON','MINE','POSSESSIVE_SELF','MY_PAST_ACTION','LIABILITY_SELF')
   const publicRequest=choice.allowed[0]==='admissions.application_help'||choice.allowed[0]==='programs.catalog'||choice.allowed[0]==='scholarships.offers'||choice.allowed[0]==='support.access_help'
   if(publicRequest&&campusHasUnknownPublicTarget(request.operationText))continue
   if((choice.allowed[0]==='account.context'||choice.language.parts.some(part=>part.incomplete))&&!owner&&!publicRequest)continue
   selections.set(request.operationText,choice.allowed[0])
 }
 return selections
}

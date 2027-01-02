import { campusIsRefusal } from './campus-request-plan'
import { projectCampusLanguage, type CampusLanguageSymbol } from './campus-semantic-language'
import type { CampusToolName } from './campus-agent'

/** Public semantic selection is local evidence, never authorization. The caller
 * binds the chosen reader to the already verified account/public scope. */
const services = {
  'admissions.application_help': { fields: ['APPLICATION','DOCUMENT','STUDY','HUMAN','SELF_PACED','PROGRAM','ELIGIBILITY'], meaning:'كيفية بدء طلب جديد واختيار البرنامج ومتطلبات النموذج العامة، لا حالة طلب شخصي' },
  'programs.catalog': { fields: ['PROGRAM','FEE','DURATION','ELIGIBILITY','STUDY','HUMAN','SELF_PACED','APPLICATION','DOCUMENT'], meaning:'دليل البرامج المنشورة والشروط والرسوم والمدد المعلنة والمقارنة بينها' },
  'scholarships.offers': { fields: ['SCHOLARSHIP','PROGRAM','FEE','ELIGIBILITY'], meaning:'عروض المنح العامة المنشورة، لا منحة أو إعفاء شخصي' },
  'support.access_help': { fields: ['ACCOUNT','PASSWORD','SUPPORT'], meaning:'طريقة الدخول واستعادة كلمة المرور لعموم زوار المنصة؛ لا قراءة حساب أو رمز' },
} as const satisfies Partial<Record<CampusToolName,{fields:readonly CampusLanguageSymbol[];meaning:string}>>
type PublicTool=keyof typeof services
const all=Object.keys(services) as PublicTool[]
const domains=new Set<CampusLanguageSymbol>(all.flatMap(t=>[...services[t].fields]))
// Fail closed on new, private or unrelated domains. UNKNOWN is a fixed
// marker (not the source word); it cannot establish a field by itself.
const benign=new Set<CampusLanguageSymbol>(['UNKNOWN','WHAT','HOW','WHERE','WHETHER','WHEN','QUANTITY','WANT','ACTION_READ','ACTION_SUBMIT','PROCEDURE','ELIGIBILITY','OPEN','START','FIRST_PERSON','ACADEMY','IN','ON','WITH','ABOUT','FROM','BEFORE','AFTER','NOW','GENERAL','NEXT','TODAY','TOMORROW','AND','OR','ONLY','PLURAL','RELATIVE','HESITATION','OBLIGATION','DISCOURSE','NEW','ACTIVITY_SELF'])

export type PublicMeaningRequest={index:number;operationText:string;nominalCompound?:boolean}
type Offer={index:number;symbols:CampusLanguageSymbol[];allowed:PublicTool[]}
const offeredFor=(r:PublicMeaningRequest,privateValues:readonly string[]):Offer|undefined=>{
  // Do not allow a greeting or unfamiliar discourse prefix to hide refusal.
  const words=r.operationText.trim().split(/\s+/u)
  if(words.some((_,i)=>campusIsRefusal(words.slice(i).join(' '))))return
  const language=projectCampusLanguage(r.operationText,privateValues)
  if(language.overflow||language.parts.length!==1)return
  const symbols=language.parts[0].symbols
  if(symbols.some(s=>!domains.has(s)&&!benign.has(s))||!symbols.some(s=>domains.has(s)))return
  // A negated complement or unknown target must not grant a new read.
  // "ما" can project as NOT; ambiguous negative semantics clarify.
  if(symbols.includes('UNKNOWN'))return
  if(!symbols.some(s=>['WANT','WHAT','HOW','WHERE','WHETHER','WHEN','QUANTITY','ACTION_READ','ACTION_SUBMIT','PROCEDURE','ELIGIBILITY','OPEN','START'].includes(s)))return
  const fields=symbols.filter(s=>domains.has(s))
  // Two coordinated names for one field can be one governing inquiry.
  // Independent questions or different requested fields stay separate.
  if(r.nominalCompound&&(symbols.filter(s=>['WHAT','HOW','WHERE','WHETHER','WHEN','QUANTITY'].includes(s)).length!==1||new Set(fields.filter(s=>s!=='ELIGIBILITY')).size!==1||symbols.some(s=>['WANT','ACTION_SUBMIT','OPEN','START'].includes(s))))return
  const allowed=all.filter(name=>fields.every(s=>(services[name].fields as readonly CampusLanguageSymbol[]).includes(s)))
  if(!allowed.length)return
  return {index:r.index,symbols,allowed}
}
/** Resolve a positive public speech act from its closed semantic fields.
 * No model call or secondary provider cycle precedes the official reader.
 * Unclear targets remain unresolved; the configured model formulates the
 * response only after the selected source is read and bound by the server.
 */
export function selectCampusPublicMeaning(requests:readonly PublicMeaningRequest[],role:string,privateValues:readonly string[]):Map<string,CampusToolName>{
 const result=new Map<string,CampusToolName>()
 if(!['GUEST','VISITOR'].includes(role))return result
 for(const request of requests){
  const offer=offeredFor(request,privateValues)
  if(!offer)continue
  const has=(...fields:CampusLanguageSymbol[])=>fields.some(s=>offer.symbols.includes(s))
  const procedure=has('HOW','PROCEDURE','WHERE','WANT','OPEN','START','ACTION_SUBMIT')||has('WHAT','ELIGIBILITY')&&has('ELIGIBILITY','DOCUMENT')
  const scope:PublicTool|undefined=
   has('SCHOLARSHIP')?'scholarships.offers':
   has('PASSWORD','SUPPORT','ACCOUNT')&&procedure?'support.access_help':
   (has('APPLICATION')&&procedure||has('DOCUMENT')&&has('WHAT','HOW','ELIGIBILITY','PROCEDURE'))&&!has('FEE','DURATION')?'admissions.application_help':
   has('PROGRAM','FEE','DURATION')&&!has('APPLICATION')?'programs.catalog':
   undefined
  if(scope&&offer.allowed.includes(scope))result.set(request.operationText,scope)
 }
 return result
}

/** Pilot the existing card idea only within one explicitly evidenced
 * public admission/eligibility family. No personal reader, new action or
 * unknown target enters the set. A general card or office location does
 * not justify a read. Keep the single-source path for clear questions. */
export function selectCampusPublicAlternatives(requests:readonly PublicMeaningRequest[],role:string,privateValues:readonly string[]):Map<string,readonly CampusToolName[]>{
 const selected=new Map<string,readonly CampusToolName[]>()
 if(!['GUEST','VISITOR'].includes(role))return selected
 for(const request of requests){
  const offer=offeredFor(request,privateValues)
  if(!offer||request.nominalCompound)continue
  const has=(...fields:CampusLanguageSymbol[])=>fields.some(s=>offer.symbols.includes(s))
  if(!has('PROGRAM')||!has('APPLICATION')||!has('ELIGIBILITY','DOCUMENT')||
    !has('WHAT','HOW','WHETHER')||has('WANT','ACTION_SUBMIT','OPEN','START','UNKNOWN','FEE','DURATION'))continue
  if(offer.allowed.includes('admissions.application_help')&&offer.allowed.includes('programs.catalog'))
    selected.set(request.operationText,['admissions.application_help','programs.catalog'])
 }
 return selected
}

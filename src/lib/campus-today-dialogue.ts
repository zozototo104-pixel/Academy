import {shortPhrase, validTodayTasks} from '../components/campus/campus-today-tasks'
import type {CampusTypedFact} from './campus-agent'
import {projectCampusLanguage,type CampusLanguageSymbol} from './campus-semantic-language'
import {campusIsRefusal} from './campus-request-plan'

// A standalone personal agenda, never "what happened today" or a request
// about someone else. Compound and domain-specific questions keep their plan.
const programmeSuffix = /\s+(?:(?:الخاصه |الخاص )?(?:(?:في |ضمن |على |ب |ل )?(?:هالبرنامج|هذا البرنامج|هادا البرنامج|البرنامج الحالي|البرنامج المحدد|البرنامج المختار)|[بل](?:هالبرنامج|هذا البرنامج|هادا البرنامج|برنامجي|البرنامج)|للبرنامج(?: المحدد| المختار| الحالي)?|(?:في |ضمن |على )?برنامجي(?: المختار| المحدد)?|(?:في|ضمن|على) (?:برنامج|البرنامج)))$/
function agendaWords(question:string) {
  return question.normalize('NFKC').replace(/[\p{M}\p{Cf}ـ]/gu,'')
    .replace(/[أإآٱ]/g,'ا').replace(/ى/g,'ي').replace(/ة/g,'ه')
    .replace(/[؟?!.,،]+/g,' ').trim().replace(/\s+/g,' ')
}
/** A personal near-term agenda is a semantic speech act, not a list
 * of complete questions. Require ownership or a self-directed activity,
 * a task/obligation signal, and near-term context where needed. Any new
 * domain, third-party reference, or unknown subject remains unresolved. */
function semanticPersonalAgenda(text:string):boolean {
  if(text.split(/\s+/u).some((_,i,words)=>campusIsRefusal(words.slice(i).join(' '))))return false
  const projection=projectCampusLanguage(text)
  if(projection.overflow||projection.parts.length!==1||projection.parts[0].incomplete)return false
  const symbols=projection.parts[0].symbols
  const allowed=new Set<CampusLanguageSymbol>(['WHAT','HOW','WHERE','WHEN','WHETHER','WANT','ACTION_READ','AGENDA','OBLIGATION','ACTIVITY_SELF','TODAY','NOW','NEXT','BEFORE','TIME_END','REMAINING','MINE','FIRST_PERSON','POSSESSIVE_SELF','LIABILITY_SELF','GENERAL','DISCOURSE','IN','ON','FROM','WITH','ONLY','PLURAL','RELATIVE'])
  if(symbols.some(s=>!allowed.has(s)))return false
  const has=(...fields:CampusLanguageSymbol[])=>fields.some(s=>symbols.includes(s))
  const owner=has('MINE','FIRST_PERSON','POSSESSIVE_SELF','LIABILITY_SELF','ACTIVITY_SELF')
  return owner&&(has('AGENDA') || has('OBLIGATION','REMAINING')&&has('TODAY','NOW','NEXT','REMAINING','ACTIVITY_SELF'))&&
    has('WHAT','HOW','WHERE','WHEN','WHETHER','WANT','ACTION_READ','AGENDA')
}
/** One canonical time qualifier for both intent and the official reader.
 * Do not reinterpret a recognized dialect day as an all-remaining-work
 * request merely because its spelling lacks the literal «اليوم». */
export function agendaHasNearTime(question:string):boolean{
  return projectCampusLanguage(question).parts.some(p=>p.symbols.some(s=>s==='TODAY'||s==='NOW'||s==='NEXT'))
}
export function asksPersonalAgenda(question:string) {
  const text = agendaWords(question).replace(programmeSuffix,'')
  return /^(?:طيب |ممكن |لو سمحت )?(?:اليوم )?(?:(?:شو|ايش|وش|ماذا|ايه|ما)(?: (?:في|باقي|ضايل|لازم|المطلوب|مطلوب))? (?:علي|عندي|مني|اعمل|اسوي|مهامي|وضعي)|مهامي|جدولي|شو لازم اعمله) (?:اليوم|هسا|هلا|الان|اليووم)$/.test(text) ||
    /^(?:اليوم (?:شو|ايش|وش) (?:علي|عندي)|(?:اعرض|ورجيني|فرجيني) (?:مهامي|جدولي) اليوم)$/.test(text) ||
    // «شو ضايل عليا؟» is the same personal remaining-work agenda
    // without the word today (live matrix-3 student, 2026-12-22):
    // it must read his assignments/lecture/semester record, never
    // fall through to scholarship/admission/catalogue areas.
    /^(?:طيب |ممكن |لو سمحت )?(?:(?:شو|ايش|وش|ماذا|ايه|ما) (?:ضايل|باقي|تبقي|المطلوب|مطلوب) (?:عليا|علي|عندي|مني)|ما (?:الذي )?(?:تبقي|بقي) علي|مهامي|جدولي|شو المطلوب مني)$/.test(text)||semanticPersonalAgenda(text)
}

// History can identify the subject of a follow-up, never its facts. A
// different intervening question ends an implicit agenda reference.
function agendaParts(text:string) {
  return text.split(/\s*[،,؛؟?]+\s*|\s+و(?=كم |شو |متي |متى |كيف |هل |ايش |ليش |وين )/)
    .map(part=>part.replace(/^و(?=كم |شو |متي |متى |كيف |هل |ايش |ليش |وين )/,'')).filter(Boolean)
}
export function agendaIntent(question:string, history:readonly string[] = []) {
  if (asksPersonalAgenda(question)) return 'personal'
  const normalized = question.normalize('NFKC').replace(/[\p{M}\p{Cf}ـ]/gu,'')
    .replace(/[أإآٱ]/g,'ا').replace(/\s+/g,' ').trim()
  if (/(?:بدون|بلا |ما بدي|مش |لا اريد|لا تعرض|ما تحكي|باستثناء|غير |فقط|بس |لطالب|للطالب)/.test(normalized)) return
  const refresh = /^(?:طيب )?(?:شو (?:بقي|ضل|تغير|باقي)|وبعدها|حدث(?:ها|لي القائمة)|لسا نفس المهام)[؟?!. ]*$/
  if (refresh.test(normalized) && asksPersonalAgenda(history.at(-1) ?? '')) return 'refresh'
  const parts = agendaParts(normalized)
  if (parts.length>1 && parts.some(asksPersonalAgenda) &&
      parts.every(part=>asksPersonalAgenda(part) || /^(?:كم|شو|متى|متي|كيف|هل|ايش|ليش|وين) .+/.test(part)))
    return 'compound'
}

// The desk's current programme also supports other tools (e.g. an invoice).
// It narrows the agenda only when the agenda clause itself says so.
export function agendaUsesProgramme(question:string, history:readonly string[] = []):boolean {
  const intent = agendaIntent(question,history)
  if (!intent) return false
  const explicitAgenda = (text:string) => asksPersonalAgenda(text) && programmeSuffix.test(agendaWords(text))
  if (intent === 'refresh') return explicitAgenda(history.at(-1) ?? '')
  return intent === 'compound' ? agendaParts(question).some(explicitAgenda) : explicitAgenda(question)
}

// Read only the session-authorized internal route. The response's account
// identifier and resource keys never become facts, even for staff.
export async function agendaFacts(read:()=>Promise<Response>, programId?:string|null,expectedActorId?:string|null):Promise<CampusTypedFact[]> {
  const response = await read()
  const fact = (type:string,value:string) => ({type,value,source:'campus-today'})
  if (response.status === 401 || response.status === 403)
    return [{...fact('today_access','عرض المهام غير متاح من جلستك الحالية؛ يلزم حساب مؤهل.'),outcome:'denied'}]
  if (!response.ok) throw new Error('today_unavailable')
  const data = await response.json()
  const at = Date.parse(data?.checkedAt)
  if (typeof data?.accountId !== 'string' || !data.accountId.trim() || expectedActorId&&data.accountId!==expectedActorId ||
      !Number.isFinite(at) || !Array.isArray(data.tasks)) throw new Error('today_invalid')
  const tasks = validTodayTasks(data.tasks, at)
  if (tasks.length !== data.tasks.length) throw new Error('today_incomplete')
  const visible = tasks.filter(task => !programId || task.programId === programId)
  if (!visible.length) return [{...fact('today_empty', programId
    ? 'لا تظهر تذكيرات قريبة لهذا البرنامج في قائمة مهام اليوم.'
    : 'لا تظهر تذكيرات قريبة في قائمة مهام اليوم لهذا الحساب.'),...(expectedActorId?{outcome:'empty' as const}:{})}]
  const facts = visible.slice(0,5).map(task => {
    const label = shortPhrase(task, at)
    return fact('today_task', [task.programName, label.includes(task.title) ? '' : task.title, label].filter(Boolean).join(' · '))
  })
  if (visible.length > 5) facts.push(fact('today_more','باقي التذكيرات في قائمة مهام اليوم: '+(visible.length-5)))
  return facts
}

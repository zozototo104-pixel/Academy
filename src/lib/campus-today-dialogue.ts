import {shortPhrase, validTodayTasks} from '../components/campus/campus-today-tasks'
import type {CampusTypedFact} from './campus-agent'

// A standalone personal agenda, never "what happened today" or a request
// about someone else. Compound and domain-specific questions keep their plan.
export function asksPersonalAgenda(question:string) {
  const text = question.normalize('NFKC').replace(/[\p{M}\p{Cf}ـ]/gu,'')
    .replace(/[أإآٱ]/g,'ا').replace(/ى/g,'ي').replace(/ة/g,'ه')
    .replace(/[؟?!.,،]+/g,' ').trim().replace(/\s+/g,' ')
  return /^(?:طيب |ممكن |لو سمحت )?(?:اليوم )?(?:(?:شو|ايش|وش|ماذا|ايه|ما)(?: (?:في|باقي|ضايل|لازم|المطلوب|مطلوب))? (?:علي|عندي|مني|اعمل|اسوي|مهامي|وضعي)|مهامي|جدولي|شو لازم اعمله) (?:اليوم|هسا|هلا|الان|اليووم)$/.test(text) ||
    /^(?:اليوم (?:شو|ايش|وش) (?:علي|عندي)|(?:اعرض|ورجيني|فرجيني) (?:مهامي|جدولي) اليوم)$/.test(text)
}

// History can identify the subject of a follow-up, never its facts. A
// different intervening question ends an implicit agenda reference.
export function agendaIntent(question:string, history:readonly string[] = []) {
  if (asksPersonalAgenda(question)) return 'personal'
  const normalized = question.normalize('NFKC').replace(/[\p{M}\p{Cf}ـ]/gu,'')
    .replace(/[أإآٱ]/g,'ا').replace(/\s+/g,' ').trim()
  if (/(?:بدون|بلا |ما بدي|مش |لا اريد|لا تعرض|ما تحكي|باستثناء|غير |فقط|بس |لطالب|للطالب)/.test(normalized)) return
  const refresh = /^(?:طيب )?(?:شو (?:بقي|ضل|تغير|باقي)|وبعدها|حدث(?:ها|لي القائمة)|لسا نفس المهام)[؟?!. ]*$/
  if (refresh.test(normalized) && asksPersonalAgenda(history.at(-1) ?? '')) return 'refresh'
  const parts = normalized.split(/\s*[،,؛؟?]+\s*|\s+و(?=كم |شو |متي |متى |كيف |هل |ايش |ليش |وين )/)
    .map(part=>part.replace(/^و(?=كم |شو |متي |متى |كيف |هل |ايش |ليش |وين )/,'')).filter(Boolean)
  if (parts.length>1 && parts.some(asksPersonalAgenda) &&
      parts.every(part=>asksPersonalAgenda(part) || /^(?:كم|شو|متى|متي|كيف|هل|ايش|ليش|وين) .+/.test(part)))
    return 'compound'
}

// Read only the session-authorized internal route. The response's account
// identifier and resource keys never become facts, even for staff.
export async function agendaFacts(read:()=>Promise<Response>, programId?:string|null):Promise<CampusTypedFact[]> {
  const response = await read()
  const fact = (type:string,value:string) => ({type,value,source:'campus-today'})
  if (response.status === 401 || response.status === 403)
    return [fact('today_access','عرض المهام يتطلب حسابًا مؤهلًا ومسجّل الدخول.')]
  if (!response.ok) throw new Error('today_unavailable')
  const data = await response.json()
  const at = Date.parse(data?.checkedAt)
  if (typeof data?.accountId !== 'string' || !data.accountId.trim() ||
      !Number.isFinite(at) || !Array.isArray(data.tasks)) throw new Error('today_invalid')
  const tasks = validTodayTasks(data.tasks, at)
  if (tasks.length !== data.tasks.length) throw new Error('today_incomplete')
  const visible = tasks.filter(task => !programId || task.programId === programId)
  if (!visible.length) return [fact('today_empty', programId
    ? 'لا تظهر تذكيرات قريبة لهذا البرنامج في قائمة مهام اليوم.'
    : 'لا تظهر تذكيرات قريبة في قائمة مهام اليوم لهذا الحساب.')]
  const facts = visible.slice(0,5).map(task => {
    const label = shortPhrase(task, at)
    return fact('today_task', [task.programName, label.includes(task.title) ? '' : task.title, label].filter(Boolean).join(' · '))
  })
  if (visible.length > 5) facts.push(fact('today_more','باقي التذكيرات في قائمة مهام اليوم: '+(visible.length-5)))
  return facts
}

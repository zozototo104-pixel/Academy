/** Local selector for the ID displayed by the existing CAMPUS hub. This
 * never grants access and never sends the reference to a language model. */
export type CampusSupportTarget = {kind:'none'|'aggregate'} | {kind:'specific';references:string[];day?:'today'|'yesterday';category?:'complaints'|'requests'} | {kind:'clarify'}
const normalize=(text:string)=>text.normalize('NFKC').replace(/[أإآٱ]/g,'ا').replace(/[ً-ْـٰ]/g,'').replace(/ة/g,'ه')
export function campusSupportTarget(question:string):CampusSupportTarget {
  const text=normalize(question)
  if(!/تذكر[هة]|تذكرت|تذاكر|(?:طلب|طلبات) (?:ال)?دعم|بلاغي|بلاغ الدعم|شكواي|شكوتي|شكو[يه]|شكاوي/.test(text))return {kind:'none'}
  const references=[...new Set((question.match(/(?<![a-z0-9])c[a-z0-9]{24}(?![a-z0-9])/gi)??[]))]
  if(references.length>3)return {kind:'clarify'}
  const today=/(?:اليوم|هاليوم)/.test(text),yesterday=/(?:مبارح|امس|البارحه)/.test(text)
  const category=/شكواي|شكوتي|شكوه|شكاوي/.test(text)?'complaints':/(?:طلب الدعم|طلب دعم)/.test(text)?'requests':undefined
  // Never silently ignore a temporal qualifier the authoritative reader
  // cannot resolve. Dates in the exact reference itself are not dates.
  if(today&&yesterday||/قبل امس|اول امبارح|قبل (?:يوم|اسبوع|شهر)|الاسبوع الماضي|الشهر الماضي|بتاريخ|يوم (?:الاحد|الاثنين|الثلاثاء|الاربعاء|الخميس|الجمعه|السبت)/.test(text))return {kind:'clarify'}
  const filters={...(today?{day:'today' as const}:yesterday?{day:'yesterday' as const}:{}),...(category?{category:category as 'complaints'|'requests'}:{})}
  if(references.length)return {kind:'specific',references,...filters}
  if(/تذاكر|طلبات|شكاوي|كم عدد|مجموع/.test(text))return today||yesterday?{kind:'clarify'}:{kind:'aggregate'}
  if(/تذكرتي|تذكره|طلبي|طلب الدعم|بلاغي|شكواي|شكوتي/.test(text)&&
     /حال[هة]|شو صار|ايش صار|وين وصل|شو وضع|رد|تابع|متابع|تذكرتي|شكواي|بلاغي/.test(text))
    return {kind:'specific',references:[],...filters}
  return {kind:'none'}
}

/** A general count may include both groups; a named group must stay independent. */
export function campusSupportAggregateKind(question:string):'requests'|'complaints'|'all' {
  const text=normalize(question)
  const complaints=/شكو[ىي]|شكواي|شكوتي|شكاو[ىي]/.test(text)
  const requests=/تذاكر|طلبات (?:ال)?دعم|طلباتي|بلاغات/.test(text)
  return complaints&&!requests?'complaints':requests&&!complaints?'requests':'all'
}

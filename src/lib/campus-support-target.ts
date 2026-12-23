/** Local selector for the ID displayed by the existing CAMPUS hub. This
 * never grants access and never sends the reference to a language model. */
export type CampusSupportTarget = {kind:'none'|'aggregate'} | {kind:'specific';references:string[]} | {kind:'clarify'}
const normalize=(text:string)=>text.normalize('NFKC').replace(/[أإآٱ]/g,'ا').replace(/[ً-ْـٰ]/g,'').replace(/ة/g,'ه')
export function campusSupportTarget(question:string):CampusSupportTarget {
  const text=normalize(question)
  if(!/تذكر[هة]|تذكرت|تذاكر|(?:طلب|طلبات) (?:ال)?دعم|بلاغي|بلاغ الدعم|شكواي|شكوتي|شكو[يه]|شكاوي/.test(text))return {kind:'none'}
  const references=[...new Set((question.match(/(?<![a-z0-9])c[a-z0-9]{24}(?![a-z0-9])/gi)??[]))]
  if(references.length>3)return {kind:'clarify'}
  if(references.length)return {kind:'specific',references}
  if(/تذاكر|طلبات|شكاوي|كم عدد|مجموع/.test(text))return {kind:'aggregate'}
  if(/تذكرتي|تذكره|طلبي|طلب الدعم|بلاغي|شكواي|شكوتي/.test(text)&&
     /حال[هة]|شو صار|ايش صار|وين وصل|شو وضع|رد|تابع|متابع|تذكرتي|شكواي|بلاغي/.test(text))
    return {kind:'specific',references:[]}
  return {kind:'none'}
}

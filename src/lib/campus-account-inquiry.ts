const normalize=(question:string)=>question.normalize('NFKC').replace(/[أإآٱ]/g,'ا').replace(/[ً-ْـ]/g,'').replace(/ة/g,'ه').replace(/ى/g,'ي').replace(/[؟?!.]/g,'').trim()
/** Positive reference to account identity, not a catch-all for an
 * unrecognized finance, study or admission question. */
export function campusAccountInquiry(question:string):boolean{
 const q=normalize(question)
 return /^(?:(?:طيب|ممكن|لو سمحت) )?(?:(?:شو|ايش|ما|ما هي|ما هو|كيف) (?:حالي|حالتي|وضعي|صفتي|حال[هة] حسابي|دوري|وضع حسابي|برامجي|برنامجي)|(?:مين|من) انا|(?:شو|ايش|ما) (?:حال|حاله|وضع) (?:برنامجي|برامجي|البرنامج))(?: (?:في|ضمن|بال) (?:برنامجي|هذا البرنامج|البرنامج المحدد|برنامج .+))?$/.test(q)
}

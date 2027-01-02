export function normalizeExamWording(question:string) {
  return String(question ?? '').replace(/(^|\s)اللمتحانات(?:لي|ي)?(?=[؟?!.،\s]|$)/g,'$1امتحاناتي')
}

export function asksProgramProgress(text:string) {
  const q=text.normalize('NFKC').replace(/[أإآٱ]/g,'ا').replace(/[ً-ْـ]/g,'')
  return /(?:ما الذي|ماذا|شو|ايش) انجزت(?:ه)? .{0,35}برنامجي/.test(q)
}

// Only dispatch personal record lookups. Teaching and help requests remain in chat.
export function isSupervisorRecordQuestion(question:string) {
  const text=normalizeExamWording(question).normalize('NFKC').replace(/[أإآٱ]/g,'ا').replace(/[ً-ْـ]/g,'').replace(/ى/g,'ي')
  if(text.length>500 || /اشرح|علمني|ساعد|شكوي|مشكلة|ادارة|موظف|بشري|الاجابة|حل |سؤال|لماذا|كيف /.test(text))return false
  if (asksProgramProgress(text)) return true
  if (/^كم محاول[ةه] (?:بقيت|باقي|بقي|ضايل|متبقي[ةه]?)(?:[؟?!. ]*$| (?:لي|الي|عندي|شو اخبار (?:ال)?امتحاناتي?)(?:[؟?!. ]|$))/.test(text)) return true
  return /^(?:شو|ايش|ماذا|ما|كم|وين|اين|هل|متي|عندي|باقي)/.test(text) &&
    /(?:علي[اّ]? |لي |بقيت لي|باقي لي|تبقي لي|محاولاتي|امتحاناتي|اختباراتي|وحداتي|دراستي|تقدمي|واجباتي|محاضراتي|رسالتي|شهادتي|مواعيدي|وصلت|ماذا عن المحاضرات والرسالة والشهادة)/.test(text) &&
    /محاول|امتحان|اختبار|قراء|اقرا|وحدات|دراستي|تقدمي|واجب|محاضر|رسالتي|شهادتي|مواعيدي|وصلت/.test(text)
}

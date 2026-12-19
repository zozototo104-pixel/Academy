// Only dispatch personal record lookups. Teaching and help requests remain in chat.
export function isSupervisorRecordQuestion(question:string) {
  const text=question.normalize('NFKC').replace(/[أإآٱ]/g,'ا').replace(/[ً-ْـ]/g,'').replace(/ى/g,'ي')
  if(text.length>500 || /اشرح|علمني|ساعد|شكوي|مشكلة|ادارة|موظف|بشري|الاجابة|حل |سؤال|لماذا|كيف /.test(text))return false
  return /^(?:شو|ايش|ماذا|ما|كم|وين|اين|هل|متي|عندي|باقي)/.test(text) &&
    /(?:علي[اّ]? |لي |بقيت لي|باقي لي|تبقي لي|محاولاتي|امتحاناتي|اختباراتي|وحداتي|دراستي|تقدمي|واجباتي|محاضراتي|رسالتي|شهادتي|مواعيدي|وصلت|ماذا عن المحاضرات والرسالة والشهادة)/.test(text) &&
    /محاول|امتحان|اختبار|قراء|اقرا|وحدات|دراستي|تقدمي|واجب|محاضر|رسالتي|شهادتي|مواعيدي|وصلت/.test(text)
}

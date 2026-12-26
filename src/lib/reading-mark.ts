export function readingMark(value:string) {
  if (value.length > 16000) return null
  try {
    const mark = JSON.parse(value)
    if (Number.isInteger(mark.page) && mark.page > 0 && mark.page <= 10000 &&
        typeof mark.star === 'boolean' && typeof mark.note === 'string' && mark.note.length <= 2500)
      return { page: mark.page as number, note: mark.note as string, star: mark.star as boolean }
  } catch { /* invalid or missing bookmark */ }
  return null
}

export function unitSection(value:string|undefined,count:number){
  const index=Number(value)
  return Number.isSafeInteger(index)&&index>=0&&index<count?index:0
}

export function readerPage(page:number,count:number){
  return Number.isSafeInteger(page)?Math.max(1,Math.min(page,count)):1
}

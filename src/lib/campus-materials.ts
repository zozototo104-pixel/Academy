import { db } from '@/lib/db'
import { books, guides, units } from './campus-publications'
import { bookKey, edition, hash, sourceSelect } from './campus-access'

export const materialKey = (kind:string,id:string) => kind==='book'?bookKey(id):'CAMPUS_'+kind.toUpperCase()+'_'+hash(id)
export const modeOf = (flag?:string|null) => {
  if (!flag) return 'private'
  if (/^[a-f0-9]{64}$/.test(flag)) return 'read'
  return /^(members|download|read):[a-f0-9]{64}$/.test(flag)?flag.split(':')[0]:'private'
}
export function rights(flag:string|undefined,paid:boolean) {
  const mode=modeOf(flag)
  const readable=mode==='download'||mode==='read'||(paid&&mode==='members')
  return {readable, downloadable:readable&&(paid||mode==='download')}
}
export const unitFields={title:true,summary:true,content:true,objectives:true} as const
export const guideFields={title:true,overview:true,objectives:true,sections:true,activities:true,discussionQuestions:true,keyTerms:true} as const
export function textEdition(row:object) {
  return hash(JSON.stringify(Object.entries(row).sort(([a],[b])=>a.localeCompare(b))))
}
export async function fingerprint(kind:string,id:string) {
  if (kind==='book') {
    const b=await db.book.findFirst({where:{...books,id},select:sourceSelect})
    return b && edition(b)
  }
  const row=kind==='unit'?await db.unit.findFirst({where:{...units,id},select:unitFields}):
    kind==='guide'?await db.programStudyGuide.findFirst({where:{...guides,id},select:guideFields}):null
  return row && textEdition(row)
}

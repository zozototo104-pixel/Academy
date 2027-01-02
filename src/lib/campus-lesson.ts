import { db } from '@/lib/db'
import { accessUser, allowed } from './campus-access'
import { hasActiveCampusExamLock } from './campus-library-facts'
import { materialKey, rights, textEdition } from './campus-materials'
import { units } from './campus-publications'

const normal = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[أإآٱ]/g, 'ا').replace(/[ً-ْـ]/g, '').replace(/ى/g, 'ي')
const filler = new Set('اشرحلي اشرح فهمني مثال اعطيني معني مفهوم مش فاهم الدرس درس الوحدة الوحده وحدة وحده المحاضرة المحاضره المادة الماده ممكن بدي كيف علي شو التي هذا هذه اكثر وضحلي'.split(' '))

// Only retrieve approved titles for the current edition, never during an active exam.
// Do not include course content in model requests.
export async function findCampusLesson(question: string, programId?: string) {
  try {
    const user = await accessUser()
    if (await hasActiveCampusExamLock(user)) return undefined
  } catch {
    return undefined
  }
  const words = [...new Set(question.match(/[\p{L}\p{M}]{3,}/gu)?.filter(w => !filler.has(normal(w))))].slice(0, 6)
  if (!words.length) return
  const rows = await db.unit.findMany({
    where: { ...units, ...(programId ? {programId} : {}),
      OR: words.map(word => ({title:{contains:word,mode:'insensitive' as const}})) },
    select: {
      id: true,
      title: true,
      summary: true,
      content: true,
      objectives: true,
      program: { select: { titleAr: true } },
      semester: true,
    },
    orderBy: [{semester:'asc'}, {order:'asc'}, {id:'asc'}], take: 24,
  })
  const flags=await db.setting.findMany({where:{key:{in:rows.map(r=>materialKey('unit',r.id))}},select:{key:true,value:true}})
  const paid=await allowed('library')
  const ranked = rows.filter(r => {
    const flag = flags.find(f => f.key === materialKey('unit', r.id))?.value
    if (!flag || !rights(flag, paid).readable) return false
    return flag.split(':').pop() === textEdition({
      title: r.title,
      summary: r.summary,
      content: r.content,
      objectives: r.objectives,
    })
  }).map(row => ({ row, score: words.filter(w => normal(row.title).includes(normal(w))).length +
    (normal(question).includes(normal(row.title)) ? 10 : 0) })).sort((a,b) => b.score-a.score)
  if (!ranked[0]) return
  const best = ranked.filter(r => r.score === ranked[0].score)
  const label = (row: typeof rows[number]) => row.title + ' · ' + row.program.titleAr + ' · الفصل ' + row.semester
  if (best.length > 1 || (words.length > 1 && best[0].score < 2)) {
    return { answer:'أي وحدة تقصد؟ اكتب العنوان كاملًا واختر البرنامج إن كنت مسجّلًا.\n' + best.slice(0,4).map(r => label(r.row)).join('\n') }
  }
  const row = best[0].row
  return { title:row.title, answer:'الوحدة المطابقة في المكتبة العامة\n' + label(row) +
    '\nاختر «شروح الوحدات» وابحث بالعنوان لقراءة الدرس كاملًا. إذا كان قصدك جزءًا آخر اذكر عنوانه.' }
}

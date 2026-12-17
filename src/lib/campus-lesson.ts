import { db } from '@/lib/db'
import { units, sections } from './campus-publications'

const normal = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[أإآٱ]/g, 'ا').replace(/[ً-ْـ]/g, '').replace(/ى/g, 'ي')
const filler = new Set('اشرحلي اشرح فهمني مثال اعطيني معني مفهوم مش فاهم الدرس درس الوحدة الوحده وحدة وحده المحاضرة المحاضره المادة الماده ممكن بدي كيف علي شو التي هذا هذه اكثر وضحلي'.split(' '))

// Only a published title may become an external topic. The matched paragraph
// is for the on-host tutor only. Never retrieve exams, grades or assignments.
export async function findCampusLesson(question: string, programId?: string) {
  const words = [...new Set(question.match(/[\p{L}\p{M}]{3,}/gu)?.filter(w => !filler.has(normal(w))))].slice(0, 6)
  if (!words.length) return
  const rows = await db.unit.findMany({
    where: { ...units, ...(programId ? {programId} : {}),
      OR: words.map(word => ({title:{contains:word,mode:'insensitive' as const}})) },
    select: { id:true, title:true, program:{select:{titleAr:true}}, semester:true },
    orderBy: [{semester:'asc'}, {order:'asc'}, {id:'asc'}], take: 24,
  })
  const ranked = rows.map(row => ({ row, score: words.filter(w => normal(row.title).includes(normal(w))).length +
    (normal(question).includes(normal(row.title)) ? 10 : 0) })).sort((a,b) => b.score-a.score)
  if (!ranked[0]) return
  const best = ranked.filter(r => r.score === ranked[0].score)
  const label = (row: typeof rows[number]) => row.title + ' · ' + row.program.titleAr + ' · الفصل ' + row.semester
  if (best.length > 1 || (words.length > 1 && best[0].score < 2)) {
    return { answer:'أي وحدة تقصد؟ اكتب العنوان كاملًا واختر البرنامج إن كنت مسجّلًا.\n' + best.slice(0,4).map(r => label(r.row)).join('\n') }
  }
  const row = best[0].row
  const lesson = await db.unit.findFirst({where:{...units,id:row.id,title:row.title,programId},select:{summary:true,content:true}})
  if (!lesson) return
  const context = [lesson.summary, ...sections(lesson.content)].filter(Boolean).join('\n').slice(0,3200)
  return { title:row.title, context, answer:'الوحدة المطابقة في المكتبة العامة\n' + label(row) +
    '\nاختر «شروح الوحدات» وابحث بالعنوان لقراءة الدرس كاملًا. إذا كان قصدك جزءًا آخر اذكر عنوانه.' }
}

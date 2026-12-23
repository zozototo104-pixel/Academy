import type { CampusTypedFact } from './campus-agent'

const sourceLabels = {
  support: 'طلبات الدعم',
  admissions: 'طلبات القبول',
  scholarships: 'المنح والإعفاءات',
  catalog: 'دليل البرامج المنشورة',
  assignments: 'الواجبات',
  certificates: 'الشهادات',
  study: 'التقدّم الدراسي',
  supervision: 'سجل الإشراف',
  lectures: 'جدول المحاضرات',
  meetings: 'المواعيد واللقاءات',
  admin: 'معاملات الإدارة',
  reviews: 'حالات المراجعة',
  director: 'سجل مكتب الدكتور محمد',
  library: 'سجل المكتبة',
} as const

/** A failed reader only changes that reader's outcome. Never turn a
 * thrown error into an empty result or send its internal text to the AI. */
export async function safeCampusSourceResult<T>(
  read: () => Promise<T>,
): Promise<T | { status: 'unavailable' }> {
  try {
    return await read()
  } catch {
    return { status: 'unavailable' }
  }
}

/** Some established typed adapters throw on an unavailable read.
 * Keep the failure at that boundary rather than discarding sibling facts. */
export async function readCampusFactSection(
  source: keyof typeof sourceLabels,
  read: () => Promise<CampusTypedFact[]>,
): Promise<CampusTypedFact[]> {
  try {
    return await read()
  } catch {
    return [{ type: 'record_source_unavailable', outcome:'unavailable', source: 'official-' + source + '-status',
      value: 'تعذّرت قراءة ' + sourceLabels[source] + ' الآن؛ لا أقدر أؤكد حالته من السجل.' }]
  }
}

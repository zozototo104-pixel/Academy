import { thesisScientificReportSchema, type ScientificEvidence, type ScientificGroup } from '@/lib/thesis-scientific-report'

const recommendations: Record<string, string> = {
  READY_FOR_HUMAN_REVIEW: 'يمكن عرضه على المراجع البشري',
  NEEDS_REVISION: 'يُوصى بمراجعة علمية وتعديل',
  INSUFFICIENT_EVIDENCE: 'الأدلة غير كافية لتوصية شاملة',
}
export function ThesisEvidence({ evidence }: { evidence: ScientificEvidence[] }) {
  return evidence.length ? <ul className="mt-1 list-disc space-y-1 pr-5 text-slate-600">{evidence.map((ref, i) =>
    <li key={ref.chunkIndex + ':' + i}>
      <span className="font-semibold">{ref.pageStart ? 'صفحة ' + ref.pageStart + (ref.pageEnd && ref.pageEnd !== ref.pageStart ? '–' + ref.pageEnd : '') : 'المقطع النصي ' + (ref.chunkIndex + 1)}: </span>
      «{ref.quote}»
    </li>
  )}</ul> : null
}
function Finding({ label, value }: { label: string; value: ScientificGroup['executiveSummary'] }) {
  return <div className="space-y-1 rounded border border-slate-100 p-2">
    <p className="font-bold">{label}</p>
    <p className="whitespace-pre-wrap break-words font-normal">{value.assessment}</p>
    <ThesisEvidence evidence={value.evidence} />
    {(!value.evidence.length || value.unmatchedEvidenceCount > 0) && <p className="text-amber-800">هذه ملاحظة تحتاج تحققاً بشرياً؛ {value.unmatchedEvidenceCount ? 'استُبعد ' + value.unmatchedEvidenceCount + ' استشهاد غير مطابق للنص.' : 'لا يوجد اقتباس مطابق يثبتها.'}</p>}
  </div>
}
export function ThesisScientificReport({ value }: { value: unknown }) {
  const parsed = thesisScientificReportSchema.safeParse(value)
  if (!parsed.success) return <p className="text-slate-500">التقرير العلمي الموسع غير متوفر لهذه النسخة التاريخية.</p>
  const report = parsed.data
  const coverage = report.sourceCoverage
  return <details className="space-y-2 rounded-lg border bg-white p-3" dir="rtl">
    <summary className="cursor-pointer font-bold">التقرير العلمي المفصل — النسخة {report.fileVersion}</summary>
    <p>{report.title}</p>
    <p>التغطية: {coverage.read}/{coverage.total} {coverage.unit === 'PDF_PAGES' ? 'صفحة' : 'مقطع نصي (DOCX بلا ترقيم صفحات موثوق)'}</p>
    {coverage.missingPages.length > 0 && <p className="font-bold text-red-700">الصفحات غير المقروءة: {coverage.missingPages.join('، ')}</p>}
    <p className="font-bold">التوصية الاستشارية: {recommendations[report.recommendation]}</p>
    <p className="font-normal text-slate-600">هذه قراءة تحليلية للمقاطع، وليست اعتماداً للبحث أو تقديراً للدرجة. تطابق الاقتباس مع النص المستخرج لا يثبت صحة تفسيره أو صحة المصدر الخارجي. فحص جودة الاستشهادات ليس كشفاً للانتحال.</p>
    {report.groups.map(group => <details key={group.from} className="space-y-2 rounded border p-2">
      <summary className="font-bold">التقييم العلمي للمقاطع {group.from + 1}–{group.to + 1}</summary>
      <Finding label="الملخص التنفيذي للمقاطع" value={group.executiveSummary} />
      <Finding label="ملاءمة المنهجية وأدوات البحث" value={group.methodologySuitability} />
      <Finding label="الأدبيات والدراسات السابقة" value={group.literatureEvaluation} />
      <Finding label="اتساق البيانات والنتائج والاستنتاجات" value={group.resultsAlignment} />
      <Finding label="اتساق المحتوى مع عنوان البحث" value={group.titleConsistency} />
      <Finding label="جودة التوثيق والاستشهادات" value={group.citationQuality} />
      <p className="font-bold">نقاط القوة</p>
      {group.strengths.length ? group.strengths.map((item, i) => <Finding key={i} label={'قوة ' + (i + 1)} value={item} />) : <p>لا توجد نقاط قوة محددة في هذا الجزء.</p>}
      <p className="font-bold">نقاط الضعف</p>
      {group.weaknesses.length ? group.weaknesses.map((item, i) => <Finding key={i} label={'ملاحظة ' + (i + 1)} value={item} />) : <p>لا توجد ملاحظات ضعف محددة في هذا الجزء.</p>}
      <Finding label={'التوصية: ' + recommendations[group.readiness.level]} value={group.readiness} />
    </details>)}
  </details>
}

import type { ThesisDigest } from '@/lib/thesis-digest'
import { ThesisScientificReport } from '@/components/aact/ThesisScientificReport'

export type ArchivedThesisFile = {
  version: number
  fileName: string | null
  downloadUrl: string
  uploadedAt: string | null
  archivedAt: string
  extractionStatus: string | null
  extractionError?: string | null
  digest: Partial<ThesisDigest> | null
  archivedTitle?: string | null
  archivedAbstract?: string | null
  titleChangeRequestId?: string | null
}

function Report({ digest }: { digest?: Partial<ThesisDigest> | null }) {
  if (!digest) return null
  const fields = [
    ['الإشكالية', digest.problem], ['الأهداف', digest.objectives], ['المنهجية', digest.methodology],
    ['العينة', digest.sample], ['الأدوات', digest.tools], ['النتائج', digest.keyFindings],
    ['الإسهامات', digest.contributions], ['الأدبيات', digest.literatureCoverage], ['نقاط الضعف', digest.weaknesses],
  ] as const
  return <details className="rounded-lg border bg-white p-2 text-slate-700">
    <summary className="cursor-pointer font-bold">تقرير تحليل البحث</summary>
    <dl>{fields.map(([label, value]) => {
      const text = Array.isArray(value) ? value.filter(v => typeof v === 'string').join('، ') : value
      return typeof text === 'string' && text ? <div key={label} className="mt-2"><dt className="font-bold">{label}</dt><dd>{text}</dd></div> : null
    })}</dl>
    {typeof digest.referencesCount === 'number' && <p>عدد المراجع (تقديري): {digest.referencesCount}</p>}
    <ThesisScientificReport value={digest.scientificReport} />
  </details>
}

export function ThesisFileReport({ digest, versions = [], fileVersion, extractionStatus, extractionError }: {
  digest?: Partial<ThesisDigest> | null
  versions?: ArchivedThesisFile[]
  fileVersion?: number
  extractionStatus?: string | null
  extractionError?: string | null
}) {
  return <div className="w-full min-w-0 max-w-full space-y-2 text-xs leading-6 [overflow-wrap:anywhere]">
    {!!fileVersion && <p>نسخة البحث الحالية {fileVersion}</p>}
    {extractionError && <p role="status" className="font-bold text-red-700">{extractionError}</p>}
    {digest && extractionStatus !== 'READY' && <p className="font-bold text-amber-700">تقرير جزئي — لا يُعد اعتماداً لاكتمال قراءة الملف.</p>}
    <Report digest={digest} />
    {versions.length > 0 && <details><summary className="cursor-pointer font-bold">النسخ السابقة ({versions.length})</summary>
      {versions.map(v => <div key={v.version} className="my-2 min-w-0 max-w-full rounded-lg border p-2">
        <a href={v.downloadUrl} className="block min-w-0 max-w-full whitespace-normal underline [overflow-wrap:anywhere]">النسخة {v.version} · <bdi>{v.fileName || 'ملف البحث'}</bdi></a>
        {v.titleChangeRequestId && <div className="space-y-1 rounded bg-slate-50 p-2">
          <p className="font-bold">نسخة مؤرشفة بسبب تغيير العنوان</p>
          <p>{v.archivedTitle}</p>
          {v.archivedAbstract && <details><summary>الخطة / الملخص السابق</summary><p className="whitespace-pre-wrap">{v.archivedAbstract}</p></details>}
        </div>}
        <p>{v.uploadedAt ? 'رُفعت ' : 'أُرشفت '}{new Date(v.uploadedAt || v.archivedAt).toLocaleDateString('ar-EG')}</p>
        {v.extractionError && <p className="font-bold text-red-700">{v.extractionError}</p>}
        {v.digest && v.extractionStatus !== 'READY' && <p className="font-bold text-amber-700">تقرير جزئي للنسخة السابقة.</p>}
        {v.digest ? <Report digest={v.digest} /> : <p>لم يكتمل تقرير هذه النسخة قبل استبدالها.</p>}
      </div>)}
    </details>}
  </div>
}

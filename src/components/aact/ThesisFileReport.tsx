import type { ThesisDigest } from '@/lib/thesis-digest'

export type ArchivedThesisFile = {
  version: number
  fileName: string | null
  downloadUrl: string
  uploadedAt: string | null
  archivedAt: string
  extractionStatus: string | null
  digest: Partial<ThesisDigest> | null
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
  </details>
}

export function ThesisFileReport({ digest, versions = [], fileVersion }: {
  digest?: Partial<ThesisDigest> | null
  versions?: ArchivedThesisFile[]
  fileVersion?: number
}) {
  return <div className="space-y-2 text-xs leading-6">
    {!!fileVersion && <p>نسخة البحث الحالية {fileVersion}</p>}
    <Report digest={digest} />
    {versions.length > 0 && <details><summary className="cursor-pointer font-bold">النسخ السابقة ({versions.length})</summary>
      {versions.map(v => <div key={v.version} className="my-2 rounded-lg border p-2">
        <a href={v.downloadUrl} className="underline">النسخة {v.version} · {v.fileName || 'ملف البحث'}</a>
        <p>{v.uploadedAt ? 'رُفعت ' : 'أُرشفت '}{new Date(v.uploadedAt || v.archivedAt).toLocaleDateString('ar-EG')}</p>
        {v.digest ? <Report digest={v.digest} /> : <p>لم يكتمل تقرير هذه النسخة قبل استبدالها.</p>}
      </div>)}
    </details>}
  </div>
}

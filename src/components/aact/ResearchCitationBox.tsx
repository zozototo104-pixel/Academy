'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Check, Copy, Quote } from 'lucide-react'

export interface AcademicCitations {
  apa: string
  mla: string
  chicago: string
}

export function ResearchCitationBox({
  citations,
  compact = false,
}: {
  citations: AcademicCitations
  compact?: boolean
}) {
  const [style, setStyle] = useState<'apa' | 'mla' | 'chicago'>('apa')
  const [copied, setCopied] = useState(false)

  const text = citations[style]

  const copyNow = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // Fallback for restricted clipboard contexts
      const el = document.createElement('textarea')
      el.value = text
      document.body.appendChild(el)
      el.select()
      document.execCommand('copy')
      el.remove()
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    }
  }

  return (
    <div className={`rounded-xl border border-[#0f2b46]/15 bg-slate-50/90 ${compact ? 'p-3' : 'p-4'} space-y-2.5`} dir="rtl">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-black text-[#0f2b46]">
          <Quote className="h-3.5 w-3.5 text-[#c9a227]" />
          التوثيق العلمي (Cite)
        </div>
        <div className="flex items-center gap-1">
          {(['apa', 'mla', 'chicago'] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setStyle(k)}
              className={`rounded-md px-2 py-0.5 text-[11px] font-black uppercase transition ${
                style === k ? 'bg-[#0f2b46] text-white' : 'bg-white text-slate-600 hover:bg-slate-200'
              }`}
            >
              {k}
            </button>
          ))}
        </div>
      </div>
      <p className="select-all rounded-lg border bg-white p-2.5 text-xs leading-6 text-slate-700">{text}</p>
      <div className="flex justify-end">
        <Button type="button" size="sm" variant="outline" onClick={() => void copyNow()} className="h-7 gap-1.5 text-[11px] font-black">
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? 'تم نسخ التوثيق ✓' : `نسخ بصيغة ${style.toUpperCase()}`}
        </Button>
      </div>
    </div>
  )
}

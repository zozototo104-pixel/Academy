'use client'

import { useEffect, useState, type ReactNode } from 'react'
import Image from 'next/image'
import { Download, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { agentDocumentFilename, loadAgentDocumentBlob } from '@/lib/agent-document-preview'

type PreviewState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; objectUrl: string; mime: string }

export function AgentDocumentPreviewButton({ url, name, className, children }: {
  url: string
  name: string
  className?: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [preview, setPreview] = useState<PreviewState>({ kind: 'loading' })

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    let objectUrl: string | undefined
    const timeout = window.setTimeout(() => {
      controller.abort()
      setPreview({ kind: 'error', message: 'انتهت مهلة تحميل المرفق. أعد المحاولة أو تحقق من الاتصال.' })
    }, 45000)
    fetch(url, { cache: 'no-store', credentials: 'same-origin', signal: controller.signal, redirect: 'error' })
      .then(loadAgentDocumentBlob)
      .then(({ blob, mime }) => {
        if (controller.signal.aborted) return
        objectUrl = URL.createObjectURL(blob)
        setPreview({ kind: 'ready', objectUrl, mime })
      })
      .catch(error => {
        if (controller.signal.aborted) return
        setPreview({
          kind: 'error',
          message: error instanceof TypeError ? 'انقطع الاتصال قبل اكتمال المعاينة. أعد المحاولة.' : (error instanceof Error ? error.message : 'تعذر تحميل المرفق.'),
        })
      })
      .finally(() => window.clearTimeout(timeout))
    return () => {
      window.clearTimeout(timeout)
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [open, url, attempt])

  return <Dialog open={open} onOpenChange={(value) => {
    setOpen(value)
    if (value) setPreview({ kind: 'loading' })
  }}>
    <DialogTrigger asChild>
      <button type="button" className={className}>{children}</button>
    </DialogTrigger>
    <DialogContent dir="rtl" className="max-h-[90dvh] w-[calc(100%_-_1rem)] max-w-3xl overflow-y-auto p-4 sm:p-6">
      <DialogHeader className="text-right">
        <DialogTitle>معاينة المرفق</DialogTitle>
        <DialogDescription className="break-all">{name}</DialogDescription>
      </DialogHeader>
      {preview.kind === 'loading' && <p role="status" className="flex items-center gap-2 py-8 text-sm">
        <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> جارٍ تحميل المرفق كاملاً…
      </p>}
      {preview.kind === 'error' && <div role="alert" className="space-y-3">
        <p className="text-sm text-red-700">{preview.message}</p>
        <Button type="button" variant="outline" onClick={() => { setPreview({ kind: 'loading' }); setAttempt(n => n + 1) }}>إعادة المحاولة</Button>
      </div>}
      {preview.kind === 'ready' && <div className="space-y-3">
        {preview.mime === 'application/pdf'
          ? <><iframe title="معاينة ملف PDF" src={url} className="h-[55dvh] w-full rounded-lg border" />
            <p className="text-xs text-slate-600">إذا لم يعرض المتصفح ملف PDF، نزّل النسخة المحمّلة كاملة.</p></>
          : <Image src={preview.objectUrl} alt={name} width={1200} height={1200} unoptimized
            className="mx-auto h-auto max-h-[60dvh] w-full rounded-lg object-contain"
            onError={() => setPreview({ kind: 'error', message: 'لم يتمكّن المتصفح من قراءة الصورة. تحقق من صيغة المرفق أو أعد المحاولة.' })} />}
        <Button variant="outline" asChild>
          <a href={preview.objectUrl} download={agentDocumentFilename(name)}><Download className="ml-1 h-4 w-4" /> تنزيل المرفق</a>
        </Button>
      </div>}
    </DialogContent>
  </Dialog>
}

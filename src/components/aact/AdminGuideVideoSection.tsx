'use client'

import { useEffect, useRef, useState } from 'react'
import { CheckCircle2, Loader2, Upload, Video, X } from 'lucide-react'
import { LecturePlayer } from '@/components/aact/LecturePlayer'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/hooks/use-toast'
import { api } from '@/lib/store'
import {
  DEFAULT_STUDENT_GUIDE_VIDEO_INTRO,
  STUDENT_GUIDE_VIDEO_TAB_LABEL,
  guideVideoDescriptor,
  type StudentGuideVideo,
} from '@/lib/student-guide-video-core'

// قسم إدارة فيديو دليل الطالب داخل تبويب الإعلانات: الرفع يمر بنفس مسار
// وسائط الإعلانات (/api/admin/announcements/media) — أقل من 4 MiB عبر
// الخادم، والأكبر برفع مباشر إلى حاوية R2 الخاصة برابط PUT مؤقت.
const GUIDE_VIDEO_MAX_BYTES = 500 * 1024 * 1024

type GuideForm = {
  introText: string
  videoUrl: string
  active: boolean
}

function defaultForm(): GuideForm {
  return { introText: DEFAULT_STUDENT_GUIDE_VIDEO_INTRO, videoUrl: '', active: false }
}

function formFromGuide(guide: StudentGuideVideo | null): GuideForm {
  return guide
    ? { introText: guide.introText || DEFAULT_STUDENT_GUIDE_VIDEO_INTRO, videoUrl: guide.videoUrl || '', active: guide.active }
    : defaultForm()
}

export function AdminGuideVideoSection() {
  const [form, setForm] = useState<GuideForm | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<number | null>(null)
  const [uploadStage, setUploadStage] = useState<'preparing' | 'uploading' | 'verifying'>('preparing')
  const uploadXhr = useRef<XMLHttpRequest | null>(null)
  // Only new, unsaved uploads belong to this editor; never delete media
  // already referenced by the saved guide.
  const pendingMedia = useRef(new Map<string, string>())
  const previewVideo = form?.videoUrl ? guideVideoDescriptor(form.videoUrl) : null

  // loading starts true (initial state) and is cleared only after the fetch
  // resolves, so no setState runs synchronously inside an effect body.
  const load = async () => {
    try {
      const data = await api<{ guide: StudentGuideVideo | null }>('/api/admin/guide-video')
      setForm(formFromGuide(data.guide))
    } catch {
      setForm(defaultForm())
    } finally {
      setLoading(false)
    }
  }

  // Same fetch as load(), but written as promise callbacks (the lectures-tab
  // pattern): calling load() directly from the effect trips the
  // set-state-in-effect rule, and the effect must not carry a stale
  // exhaustive-deps suppression.
  useEffect(() => {
    let cancelled = false
    api<{ guide: StudentGuideVideo | null }>('/api/admin/guide-video')
      .then((data) => {
        if (!cancelled) setForm(formFromGuide(data.guide))
      })
      .catch(() => {
        if (!cancelled) setForm(defaultForm())
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const cleanupMedia = async (url: string) => {
    const key = pendingMedia.current.get(url)
    if (!key) return
    pendingMedia.current.delete(url)
    await api(`/api/admin/announcements/media?key=${encodeURIComponent(key)}`, { method: 'DELETE' }).catch((error) => {
      console.warn('Guide video temporary media cleanup failed:', error)
    })
  }

  const updateForm = (patch: Partial<GuideForm>) => setForm((current) => ({ ...(current || defaultForm()), ...patch }))

  const uploadVideo = async (file: File) => {
    if (!form) return
    const mimeType = String(file.type || '')
      .split(';')[0]
      .trim()
      .toLowerCase()
    if (!mimeType.startsWith('video/')) {
      toast({ title: 'اختر ملف فيديو (mp4/webm/mov)', variant: 'destructive' })
      return
    }
    if (!file.size || file.size > GUIDE_VIDEO_MAX_BYTES) {
      toast({ title: 'الفيديو يجب ألا يتجاوز 500MB', variant: 'destructive' })
      return
    }

    try {
      setUploading(true)
      setUploadProgress(null)
      setUploadStage('preparing')
      let data: { url: string; key: string; mimeType: string }
      if (file.size <= 4 * 1024 * 1024) {
        const body = new FormData()
        body.append('file', file)
        setUploadStage('uploading')
        data = await api('/api/admin/announcements/media', { method: 'POST', body })
      } else {
        const init = await api<{ uploadUrl: string; key: string }>('/api/admin/announcements/media', {
          method: 'POST',
          body: JSON.stringify({ action: 'INIT', fileName: file.name, mimeType, size: file.size }),
        })
        setUploadProgress(0)
        setUploadStage('uploading')
        try {
          // Same direct upload mechanism as lecture and announcement videos, with real byte progress.
          await new Promise<void>((resolve, reject) => {
            const xhr = new XMLHttpRequest()
            uploadXhr.current = xhr
            xhr.open('PUT', init.uploadUrl)
            xhr.setRequestHeader('Content-Type', mimeType)
            xhr.upload.onprogress = (event) => {
              if (event.lengthComputable) setUploadProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)))
            }
            xhr.onload = () => {
              if (xhr.status >= 200 && xhr.status < 300) resolve()
              else reject(new Error(`فشل التخزين المباشر (HTTP ${xhr.status})`))
            }
            xhr.onerror = () => reject(new Error('تعذر الاتصال بالتخزين المباشر. تحقق من الشبكة وإعدادات التخزين.'))
            xhr.onabort = () => reject(new Error('تم إلغاء رفع الملف'))
            xhr.onloadend = () => {
              if (uploadXhr.current === xhr) uploadXhr.current = null
            }
            xhr.send(file)
          })
          setUploadProgress(100)
          setUploadStage('verifying')
          data = await api('/api/admin/announcements/media', {
            method: 'POST',
            body: JSON.stringify({ action: 'COMPLETE', key: init.key }),
          })
        } catch (error) {
          await api(`/api/admin/announcements/media?key=${encodeURIComponent(init.key)}`, { method: 'DELETE' }).catch(() => {})
          if (error instanceof TypeError) throw new Error('تعذر الاتصال بالتخزين المباشر. تحقق من الشبكة، وإن استمرت المشكلة افحص إعدادات التخزين.')
          throw error
        }
      }
      pendingMedia.current.set(data.url, data.key)
      if (form.videoUrl && form.videoUrl !== data.url) void cleanupMedia(form.videoUrl)
      setForm((current) => (current ? { ...current, videoUrl: data.url } : current))
      toast({ title: 'تم رفع الفيديو' })
    } catch (e: any) {
      if (e?.message === 'تم إلغاء رفع الملف') toast({ title: 'تم إلغاء رفع الملف' })
      else toast({ title: 'تعذر رفع الفيديو', description: e?.message || 'حدث خطأ غير متوقع', variant: 'destructive' })
    } finally {
      uploadXhr.current = null
      setUploadProgress(null)
      setUploadStage('preparing')
      setUploading(false)
    }
  }

  const save = async () => {
    if (!form) return
    try {
      setSaving(true)
      await api('/api/admin/guide-video', {
        method: 'PUT',
        body: JSON.stringify({ introText: form.introText, videoUrl: form.videoUrl || null, active: form.active }),
      })
      toast({ title: 'تم حفظ فيديو دليل الطالب', description: 'سيظهر التبويب لطلاب دبلوم إدارة الموارد البشرية المسجلين ويدرسون.' })
      pendingMedia.current.clear() // Saved media must never be cleaned as abandoned.
      await load()
    } catch (e: any) {
      toast({ title: 'تعذر حفظ فيديو دليل الطالب', description: e.message, variant: 'destructive' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card className="border-[#0f2b46]/10">
      <CardContent className="space-y-4 p-5">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-black text-[#0f2b46]">
            <Video className="h-5 w-5 text-[#c9a227]" /> فيديو دليل الطالب
          </h2>
          <p className="mt-1 text-xs font-bold text-slate-500">
            تبويب «{STUDENT_GUIDE_VIDEO_TAB_LABEL}» في صفحة الطالب: شرح كتابي مختصر + الفيديو. يظهر التبويب لطلاب دبلوم
            إدارة الموارد البشرية المسجلين ويدرسون فقط، ويختفي عند إيقاف الدليل أو عدم وجود فيديو.
          </p>
        </div>

        {loading || !form ? (
          <div className="flex h-24 items-center justify-center gap-2 text-sm font-black text-[#0f2b46]">
            <Loader2 className="h-5 w-5 animate-spin text-[#c9a227]" /> جاري تحميل فيديو الدليل...
          </div>
        ) : (
          <>
            <div className="space-y-1.5">
              <Label className="text-xs font-black text-[#0f2b46]">الشرح الكتابي المختصر ({form.introText.length}/5000)</Label>
              <Textarea
                value={form.introText}
                maxLength={5000}
                onChange={(e) => updateForm({ introText: e.currentTarget.value })}
                className="min-h-[150px] bg-white font-bold"
              />
            </div>
            <div className="space-y-3 rounded-xl border border-[#0f2b46]/10 bg-white p-4">
              <div className="space-y-1.5">
                <Label className="text-xs font-black text-[#0f2b46]">فيديو الدليل</Label>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-[#0f2b46] px-3 py-2 text-xs font-black text-[#f5f0e1] hover:bg-[#183c5f]">
                    {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                    ارفع فيديو جديد
                    <input
                      type="file"
                      accept="video/mp4,video/webm,video/quicktime"
                      className="hidden"
                      disabled={uploading}
                      onChange={(e) => {
                        const file = e.currentTarget.files?.[0]
                        e.currentTarget.value = ''
                        if (file) void uploadVideo(file)
                      }}
                    />
                  </label>
                  <span className="text-[11px] font-bold text-slate-500">فيديو حتى 500MB — الاستبدال يلغي الفيديو القديم من التبويب.</span>
                </div>
                {uploading && (
                  <div role="status" aria-live="polite" className="space-y-2 rounded-lg border border-[#0f2b46]/15 bg-slate-50 p-3">
                    <div className="flex items-center justify-between gap-3 text-xs font-bold text-[#0f2b46]">
                      <span>
                        {uploadStage === 'preparing'
                          ? 'جاري تجهيز الرفع...'
                          : uploadStage === 'verifying'
                            ? 'اكتمل نقل الملف، جاري التحقق منه...'
                            : 'جاري رفع الملف...'}
                      </span>
                      <span dir="ltr" className="shrink-0 tabular-nums">
                        {uploadProgress === null ? <Loader2 className="h-4 w-4 animate-spin" /> : `${uploadProgress}%`}
                      </span>
                    </div>
                    {uploadProgress === null ? (
                      <div className="h-2 overflow-hidden rounded-full bg-slate-200" aria-label="جاري رفع فيديو الدليل">
                        <div className="h-full w-1/3 animate-pulse rounded-full bg-[#c9a227]" />
                      </div>
                    ) : (
                      <div
                        role="progressbar"
                        aria-label="تقدم رفع فيديو الدليل"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={uploadProgress}
                        className="h-2 overflow-hidden rounded-full bg-slate-200"
                      >
                        <div className="h-full rounded-full bg-[#c9a227] transition-[width] duration-150" style={{ width: `${uploadProgress}%` }} />
                      </div>
                    )}
                    {uploadStage === 'uploading' && uploadProgress !== null && (
                      <Button type="button" size="sm" variant="outline" onClick={() => uploadXhr.current?.abort()} className="h-7 text-xs font-bold text-red-700">
                        إلغاء رفع الملف
                      </Button>
                    )}
                  </div>
                )}
                <Input
                  value={form.videoUrl}
                  onChange={(e) => {
                    if (form.videoUrl !== e.currentTarget.value) void cleanupMedia(form.videoUrl)
                    updateForm({ videoUrl: e.currentTarget.value })
                  }}
                  placeholder="أو الصق رابط فيديو (يوتيوب أو ملف mp4 مباشر)"
                  className="bg-white font-bold"
                  dir="ltr"
                />
                {form.videoUrl && (
                  <div className="relative overflow-hidden rounded-lg border border-[#0f2b46]/10">
                    {previewVideo ? (
                      <LecturePlayer descriptor={previewVideo} title="معاينة فيديو دليل الطالب" />
                    ) : (
                      <p className="p-4 text-xs font-bold text-red-700">رابط الفيديو غير مدعوم للمعاينة.</p>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        void cleanupMedia(form.videoUrl)
                        updateForm({ videoUrl: '' })
                      }}
                      className="absolute left-2 top-2 h-7 w-7 p-0 text-xs font-bold"
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2 rounded-xl border border-[#0f2b46]/10 bg-white px-3 py-2 text-xs font-black text-[#0f2b46]">
                <input type="checkbox" checked={form.active} onChange={(e) => updateForm({ active: e.currentTarget.checked })} /> فعال
              </label>
              <Button onClick={save} disabled={saving || uploading} className="bg-[#b22234] font-black text-white hover:bg-[#921b2a]">
                {saving ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <CheckCircle2 className="ml-2 h-4 w-4" />}
                حفظ فيديو الدليل
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}

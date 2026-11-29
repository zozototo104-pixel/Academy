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

function isSameMediaUrl(uploadUrl: string, savedUrl: string | null): boolean {
  if (!savedUrl) return false
  try {
    const upload = new URL(uploadUrl)
    const saved = new URL(savedUrl)
    return upload.origin === saved.origin && upload.pathname === saved.pathname
  } catch {
    return uploadUrl === savedUrl.trim()
  }
}

export function AdminGuideVideoSection() {
  const [form, setForm] = useState<GuideForm | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<number | null>(null)
  const [uploadStage, setUploadStage] = useState<'preparing' | 'uploading' | 'verifying'>('preparing')
  const uploadXhr = useRef<XMLHttpRequest | null>(null)
  // Lock synchronously, before React renders disabled controls or an await yields.
  const operationInFlight = useRef(false)
  // Only uploads never submitted for saving belong to this editor. An uncertain
  // save response may still commit, so its media must never be cleaned here.
  const pendingMedia = useRef(new Map<string, string>())
  const previewVideo = form?.videoUrl ? guideVideoDescriptor(form.videoUrl) : null

  // Explicit retry after a failed read. A failed read must never create an
  // editable default form that could overwrite an existing saved guide.
  const load = async () => {
    if (operationInFlight.current) return
    setLoading(true)
    setLoadError(null)
    try {
      const data = await api<{ guide: StudentGuideVideo | null }>('/api/admin/guide-video')
      setForm(formFromGuide(data.guide))
    } catch {
      setLoadError('تعذر تحميل إعدادات فيديو الدليل. أعد المحاولة قبل تعديلها.')
    } finally {
      setLoading(false)
    }
  }

  // Initial loading is already true; all effect state updates follow the request.
  useEffect(() => {
    let cancelled = false
    api<{ guide: StudentGuideVideo | null }>('/api/admin/guide-video')
      .then((data) => {
        if (!cancelled) setForm(formFromGuide(data.guide))
      })
      .catch(() => {
        if (!cancelled) setLoadError('تعذر تحميل إعدادات فيديو الدليل. أعد المحاولة قبل تعديلها.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const cleanupAbandonedMedia = async (savedUrl: string | null) => {
    for (const [url, key] of pendingMedia.current) {
      if (isSameMediaUrl(url, savedUrl)) {
        pendingMedia.current.delete(url)
        continue
      }
      try {
        await api(`/api/admin/announcements/media?key=${encodeURIComponent(key)}`, { method: 'DELETE' })
        pendingMedia.current.delete(url)
      } catch (error) {
        console.warn('Guide video temporary media cleanup failed:', error)
      }
    }
  }

  const updateForm = (patch: Partial<GuideForm>) => {
    if (operationInFlight.current || loading || loadError) return
    setForm((current) => (current ? { ...current, ...patch } : current))
  }

  const uploadVideo = async (file: File) => {
    if (!form || loading || loadError || operationInFlight.current) return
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

    operationInFlight.current = true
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
      operationInFlight.current = false
    }
  }

  const save = async () => {
    if (!form || loading || loadError || operationInFlight.current) return
    operationInFlight.current = true
    const snapshot = { ...form }
    // Even if the response is lost, this PUT can still persist its video.
    // Query strings and playback fragments do not change the uploaded file.
    for (const url of pendingMedia.current.keys()) {
      if (isSameMediaUrl(url, snapshot.videoUrl)) pendingMedia.current.delete(url)
    }
    try {
      setSaving(true)
      const data = await api<{ guide: StudentGuideVideo }>('/api/admin/guide-video', {
        method: 'PUT',
        body: JSON.stringify({ introText: snapshot.introText, videoUrl: snapshot.videoUrl || null, active: snapshot.active }),
      })
      setForm(formFromGuide(data.guide))
      toast({
        title: 'تم حفظ فيديو دليل الطالب',
        description: data.guide.active ? 'سيظهر التبويب لطلاب دبلوم إدارة الموارد البشرية المسجلين ويدرسون.' : 'الدليل غير مفعّل ولن يظهر للطلاب.',
      })
      // Defer deletion until the saved snapshot is known, while edits stay locked.
      await cleanupAbandonedMedia(data.guide.videoUrl)
    } catch (e: any) {
      toast({ title: 'تعذر حفظ فيديو دليل الطالب', description: e.message, variant: 'destructive' })
    } finally {
      setSaving(false)
      operationInFlight.current = false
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

        {loading ? (
          <div className="flex h-24 items-center justify-center gap-2 text-sm font-black text-[#0f2b46]">
            <Loader2 className="h-5 w-5 animate-spin text-[#c9a227]" /> جاري تحميل فيديو الدليل...
          </div>
        ) : loadError || !form ? (
          <div role="alert" className="space-y-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-bold text-red-800">
            <p>{loadError || 'تعذر تحميل إعدادات فيديو الدليل.'}</p>
            <Button type="button" variant="outline" onClick={() => void load()} className="font-bold">
              إعادة المحاولة
            </Button>
          </div>
        ) : (
          <>
            <div className="space-y-1.5">
              <Label className="text-xs font-black text-[#0f2b46]">الشرح الكتابي المختصر ({form.introText.length}/5000)</Label>
              <Textarea
                value={form.introText}
                maxLength={5000}
                disabled={saving || uploading}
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
                      disabled={saving || uploading}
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
                  disabled={saving || uploading}
                  onChange={(e) => updateForm({ videoUrl: e.currentTarget.value })}
                  placeholder="أو الصق رابط فيديو (يوتيوب أو ملف mp4 مباشر)"
                  className="bg-white font-bold"
                  dir="ltr"
                />
                {form.videoUrl && (
                  <div className="relative overflow-hidden rounded-lg border border-[#0f2b46]/10">
                    {previewVideo ? (
                      <LecturePlayer key={form.videoUrl} descriptor={previewVideo} title="معاينة فيديو دليل الطالب" />
                    ) : (
                      <p className="p-4 text-xs font-bold text-red-700">رابط الفيديو غير مدعوم للمعاينة.</p>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={saving || uploading}
                      aria-label="إزالة فيديو الدليل"
                      onClick={() => updateForm({ videoUrl: '' })}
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
                <input type="checkbox" checked={form.active} disabled={saving || uploading} onChange={(e) => updateForm({ active: e.currentTarget.checked })} /> فعال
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

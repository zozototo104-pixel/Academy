'use client'

import { BookOpen } from 'lucide-react'
import { LecturePlayer } from '@/components/aact/LecturePlayer'
import { Card, CardContent } from '@/components/ui/card'
import { STUDENT_GUIDE_VIDEO_TAB_LABEL, guideVideoDescriptor } from '@/lib/student-guide-video-core'

export function StudentGuideVideoTab({ introText, videoUrl }: { introText: string; videoUrl: string }) {
  const descriptor = guideVideoDescriptor(videoUrl)
  return (
    <div className="space-y-4">
      <Card className="border-[#0f2b46]/10 bg-white">
        <CardContent className="p-5">
          <h2 className="flex items-center gap-2 text-base font-black text-[#0f2b46]">
            <BookOpen className="h-5 w-5 text-[#c9a227]" /> {STUDENT_GUIDE_VIDEO_TAB_LABEL}
          </h2>
          {introText ? (
            <p className="mt-3 whitespace-pre-line text-sm font-bold leading-7 text-slate-600">{introText}</p>
          ) : null}
        </CardContent>
      </Card>
      {descriptor ? (
        <div className="overflow-hidden rounded-2xl border border-[#0f2b46]/10 bg-black">
          <LecturePlayer descriptor={descriptor} title={STUDENT_GUIDE_VIDEO_TAB_LABEL} />
        </div>
      ) : (
        <p className="rounded-2xl bg-slate-50 p-4 text-center text-xs font-bold text-slate-500">
          تعذر عرض الفيديو حاليًا.
        </p>
      )}
    </div>
  )
}

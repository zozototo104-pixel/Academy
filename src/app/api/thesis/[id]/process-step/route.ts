import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { processThesisStep } from '@/lib/thesis-processor'

export const runtime = 'nodejs'
export const maxDuration = 300

export async function POST(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser()
    const { id } = await context.params
    const thesis = await db.thesisSubmission.findUnique({ where: { id }, select: { userId: true, fileVersion: true } })
    if (!thesis) return NextResponse.json({ error: 'الأطروحة غير موجودة' }, { status: 404 })
    if (thesis.userId !== user.id && user.role !== 'ADMIN') return NextResponse.json({ error: 'غير مصرح' }, { status: 403 })
    const body = await _req.json().catch(() => null)
    if (body?.fileVersion !== undefined && body.fileVersion !== thesis.fileVersion) return NextResponse.json({ error: 'تغيّرت نسخة البحث؛ حدّث الصفحة' }, { status: 409 })
    const result = await processThesisStep(id, true, user.id, thesis.fileVersion)
    const updated = await db.thesisSubmission.findUnique({ where: { id }, select: { extractionStatus: true, extractionError: true, pageCount: true, wordCount: true, extractedAt: true, extractionPagesDone: true, extractionTotalPages: true } })
    return NextResponse.json({ ok: true, result, thesis: updated })
  } catch (error) {
    if (error instanceof Error && error.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'يجب تسجيل الدخول' }, { status: 401 })
    return NextResponse.json({ error: 'تعذر معالجة البحث' }, { status: 500 })
  }
}

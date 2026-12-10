import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { bankVerifierCoverage } from '@/lib/question-bank-review-provenance'
import { requireAdmin } from '@/lib/auth'
import { programExamAllowsCognitiveSkill } from '@/lib/program-exam-bank-policy'
import { detectDistractorRationaleContradictions } from '@/lib/distractor-rationale-consistency'

const privateHeaders = { 'Cache-Control': 'private, no-store' }

function storedVerifier(notes: string | null) {
  try {
    const verifier = JSON.parse(notes ?? 'null')?.verifier
    if (!verifier || typeof verifier !== 'object' || Array.isArray(verifier)) return null
    const text = (value: unknown) => typeof value === 'string' && value.trim() ? value : null
    const fields = {
      provider: text(verifier.provider), model: text(verifier.model),
      verifiedAt: text(verifier.verifiedAt), reason: text(verifier.reason),
      pending: verifier.pending === true, pendingReason: text(verifier.pendingReason),
    }
    return Object.values(fields).some(Boolean) ? fields : null
  } catch {
    // Legacy plain-text notes are not independent verifier results.
    return null
  }
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin()
    const { id } = await ctx.params
    const item = await db.questionBankItem.findUnique({ where: { id } })
    if (!item) return NextResponse.json({ error: 'السؤال غير موجود' }, { status: 404 })
    const linkedBook = !item.sourceBookTitle && item.bookId
      ? await db.book.findFirst({ where: { id: item.bookId, programId: item.programId }, select: { title: true } })
      : null
    return NextResponse.json({
      item: { ...item, verifierReason: item.reviewNotes || null, linkedBookTitle: linkedBook?.title ?? null,
        verification: storedVerifier(item.reviewNotes),
        verifierCoverage: bankVerifierCoverage(item),
        distractorRationaleIssues: detectDistractorRationaleContradictions(item).reasons,
        programExamCognitiveSkillAllowed: programExamAllowsCognitiveSkill(item.cognitiveSkill) },
    }, { headers: privateHeaders })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    console.error('question bank detail GET error:', e)
    return NextResponse.json({ error: 'تعذر تحميل تفاصيل السؤال' }, { status: 500 })
  }
}

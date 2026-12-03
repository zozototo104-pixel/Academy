import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { audit } from '@/lib/notify'
import {
  buildComprehensiveExamInviteUrl,
  checkComprehensiveInviteGateError,
  checkComprehensiveInviteGates,
  comprehensiveExamInviteExpiresAt,
  createComprehensiveExamInviteToken,
  ComprehensiveExamPhase2Error,
  resolveComprehensiveInviteCountry,
  comprehensiveInvitePendingWhere,
  dispatchComprehensiveExamInvite,
  comprehensiveInviteEmailKey,
  parseComprehensiveInviteEmailCheckpoint,
} from '@/lib/comprehensive-exam-phase2'

export const runtime = 'nodejs'

function phase2ErrorResponse(e: unknown, fallback: string) {
  if (e instanceof ComprehensiveExamPhase2Error) {
    return NextResponse.json({ error: e.message, code: e.code }, { status: e.status })
  }
  if (typeof e === 'object' && e !== null && 'code' in e && e.code === 'P2034') {
    return NextResponse.json({ error: 'تعارض تحديث الدعوة — حدّث القائمة وراجع النتيجة قبل أي إجراء آخر', code: 'INVITATION_CHANGED' }, { status: 409 })
  }
  console.error('comprehensive exam invitation action error:', e)
  return NextResponse.json({ error: fallback }, { status: 500 })
}

function invitationShape(inv: any, inviteUrl?: string) {
  return {
    id: inv.id,
    candidateId: inv.candidateId,
    status: inv.status,
    expiresAt: inv.expiresAt,
    emailStatus: inv.emailStatus,
    emailError: inv.emailError,
    whatsappStatus: inv.whatsappStatus,
    whatsappError: inv.whatsappError,
    lastSentAt: inv.lastSentAt,
    updatedAt: inv.updatedAt,
    createdAt: inv.createdAt,
    ...(inviteUrl && inv.status === 'PENDING' && new Date(inv.expiresAt).getTime() > Date.now() ? { inviteUrl } : {}),
  }
}

// POST {action: 'renew'|'revoke'}
// renew: الرابط القديم يتوقف فوراً (PENDING → REVOKED؛ المنتهي يبقى
// EXPIRED)، ورمز جديد بصلاحية 7 أيام جديدة ويُرسَل بالقناتين.
// revoke: PENDING → REVOKED. لا تجديد تلقائي.
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string; candidateId: string; invitationId: string }> }) {
  try {
    const admin = await requireAdmin()
    const { id, candidateId, invitationId } = await ctx.params
    const invitation = await db.comprehensiveExamInvitation.findFirst({
      where: { id: invitationId, candidateId },
      include: {
        candidate: {
          select: { id: true, fullName: true, email: true, phone: true, examId: true, submittedBy: true, admissionApplicationId: true, userId: true },
        },
      },
    })
    if (!invitation || invitation.candidate.examId !== id) {
      return NextResponse.json({ error: 'الدعوة غير موجودة' }, { status: 404 })
    }
    let body: any = {}
    try {
      body = await req.json()
    } catch {
      body = {}
    }
    const action = String(body?.action || '')
    if (action !== 'renew' && action !== 'revoke' && action !== 'reconcile-delivery' && action !== 'close-unattempted' && action !== 'restore-email-checkpoint') {
      return NextResponse.json({ error: 'الإجراء غير معروف — المسموح: renew أو revoke أو reconcile-delivery أو close-unattempted أو restore-email-checkpoint' }, { status: 400 })
    }

    if (action === 'restore-email-checkpoint') {
      // Restore only a durable RETURNED journal for this exact invitation.
      // Revocation fences the original worker from claiming WhatsApp.
      // Do not infer a result from a CLAIMED journal or set lastSentAt.
      const expected = typeof body?.expectedUpdatedAt === 'string' ? new Date(body.expectedUpdatedAt) : null
      if (!expected || !Number.isFinite(expected.getTime())) {
        return NextResponse.json({ error: 'حدّث سجل الدعوة قبل استعادة نتيجة البريد', code: 'INVITATION_REVISION_REQUIRED' }, { status: 400 })
      }
      const restored = await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "ComprehensiveExamCandidate" WHERE id = ${candidateId} FOR UPDATE`
        await tx.$queryRaw`SELECT id FROM "ComprehensiveExamInvitation" WHERE id = ${invitationId} FOR UPDATE`
        const current = await tx.comprehensiveExamInvitation.findFirst({ where: { id: invitationId, candidateId } })
        if (!current || current.updatedAt.getTime() !== expected.getTime()) {
          throw new ComprehensiveExamPhase2Error(409, 'INVITATION_CHANGED', 'تغيّرت الدعوة — حدّث سجلها')
        }
        if (!['REVOKED', 'EXPIRED', 'USED'].includes(current.status)) {
          throw new ComprehensiveExamPhase2Error(409, 'REVOKE_INVITATION_FIRST', 'ألغِ الرابط أولاً قبل استعادة نتيجة البريد')
        }
        if (current.emailStatus !== 'SENDING' || current.whatsappStatus !== 'NOT_ATTEMPTED') {
          throw new ComprehensiveExamPhase2Error(409, 'EMAIL_CHECKPOINT_NOT_PENDING', 'لا توجد نتيجة بريد قابلة للاستعادة في هذه الحالة')
        }
        const row = await tx.setting.findUnique({ where: { key: comprehensiveInviteEmailKey(current.id) } })
        const checkpoint = parseComprehensiveInviteEmailCheckpoint(row?.value)
        if (!checkpoint || checkpoint.candidateId !== candidateId || checkpoint.state !== 'RETURNED' || !checkpoint.outcome) {
          throw new ComprehensiveExamPhase2Error(409, 'DISPATCH_COMPLETION_UNVERIFIED', 'لا يوجد سجل موثوق لعودة مزود البريد؛ يبقى الحجز حتى التحقق التقني')
        }
        const updated = await tx.comprehensiveExamInvitation.update({
          where: { id: current.id, candidateId, updatedAt: current.updatedAt, status: current.status, emailStatus: 'SENDING', whatsappStatus: 'NOT_ATTEMPTED' },
          data: { emailStatus: checkpoint.outcome.status, emailError: checkpoint.outcome.error || null },
        })
        await tx.auditLog.create({ data: {
          actorId: admin.id, actorName: admin.name || 'Admin',
          action: 'RESTORE_COMPREHENSIVE_EXAM_EMAIL_CHECKPOINT', entity: 'ComprehensiveExamInvitation', entityId: current.id,
          details: JSON.stringify({ candidateId, claimId: checkpoint.claimId, outcome: checkpoint.outcome, invitationStatus: current.status }),
        } })
        return updated
      }, { isolationLevel: 'Serializable' })
      return NextResponse.json({ ok: true, invitation: invitationShape(restored) })
    }

    if (action === 'close-unattempted') {
      // A non-PENDING invitation cannot claim either untouched channel.
      // Never close a claimed channel, or interfere with an email checkpoint
      // while its sender is still running. No provider is called here.
      const expected = typeof body?.expectedUpdatedAt === 'string' ? new Date(body.expectedUpdatedAt) : null
      if (!expected || !Number.isFinite(expected.getTime())) {
        return NextResponse.json({ error: 'حدّث سجل الدعوة قبل إغلاق القنوات التي لم تبدأ', code: 'INVITATION_REVISION_REQUIRED' }, { status: 400 })
      }
      const closed = await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "ComprehensiveExamCandidate" WHERE id = ${candidateId} FOR UPDATE`
        await tx.$queryRaw`SELECT id FROM "ComprehensiveExamInvitation" WHERE id = ${invitationId} FOR UPDATE`
        const current = await tx.comprehensiveExamInvitation.findFirst({ where: { id: invitationId, candidateId } })
        if (!current || current.updatedAt.getTime() !== expected.getTime()) {
          throw new ComprehensiveExamPhase2Error(409, 'INVITATION_CHANGED', 'تغيّرت الدعوة — حدّث سجلها')
        }
        if (!['REVOKED', 'EXPIRED', 'USED'].includes(current.status)) {
          throw new ComprehensiveExamPhase2Error(409, 'REVOKE_INVITATION_FIRST', 'ألغِ الرابط أولاً قبل إغلاق القنوات التي لم تبدأ')
        }
        if (current.emailStatus === 'SENDING' || current.whatsappStatus === 'SENDING') {
          throw new ComprehensiveExamPhase2Error(409, 'DISPATCH_COMPLETION_UNVERIFIED', 'توجد قناة محجوزة للإرسال؛ يلزم التحقق من نتيجتها أولاً')
        }
        const channels = [current.emailStatus === 'NOT_ATTEMPTED' ? 'email' : null, current.whatsappStatus === 'NOT_ATTEMPTED' ? 'whatsapp' : null].filter(Boolean)
        if (!channels.length) throw new ComprehensiveExamPhase2Error(409, 'NO_UNATTEMPTED_CHANNEL', 'لا توجد قناة لم تبدأ')
        const reason = 'أُغلق الرابط قبل بدء إرسال هذه القناة — لم يُرسل أي طلب'
        const updated = await tx.comprehensiveExamInvitation.update({
          where: { id: current.id, candidateId, updatedAt: current.updatedAt, status: current.status, emailStatus: current.emailStatus, whatsappStatus: current.whatsappStatus },
          data: {
            ...(current.emailStatus === 'NOT_ATTEMPTED' ? { emailStatus: 'SKIPPED', emailError: reason } : {}),
            ...(current.whatsappStatus === 'NOT_ATTEMPTED' ? { whatsappStatus: 'SKIPPED', whatsappError: reason } : {}),
          },
        })
        await tx.auditLog.create({ data: {
          actorId: admin.id, actorName: admin.name || 'Admin',
          action: 'CLOSE_UNATTEMPTED_COMPREHENSIVE_EXAM_DELIVERY', entity: 'ComprehensiveExamInvitation', entityId: current.id,
          details: JSON.stringify({ candidateId, channels, invitationStatus: current.status, reason }),
        } })
        return updated
      }, { isolationLevel: 'Serializable' })
      return NextResponse.json({ ok: true, invitation: invitationShape(closed) })
    }

    if (action === 'reconcile-delivery') {
      // This is an audited reconciliation of an already-returned sender,
      // never a retry. A persisted UNKNOWN can establish the return of one channel;
      // a SENDING claim without completion evidence remains blocked.
      const channel = body?.channel
      const outcome = body?.outcome
      const provider = body?.provider
      const evidenceRef = typeof body?.evidenceRef === 'string' ? body.evidenceRef.trim() : ''
      const expected = typeof body?.expectedUpdatedAt === 'string' ? new Date(body.expectedUpdatedAt) : null
      const validProvider = channel === 'email' ? provider === 'RESEND' || provider === 'SMTP' : channel === 'whatsapp' && provider === 'META'
      if ((channel !== 'email' && channel !== 'whatsapp') ||
          (outcome !== 'ACCEPTED' && outcome !== 'REJECTED') || !validProvider ||
          body?.evidenceVerified !== true || !/^[A-Za-z0-9][A-Za-z0-9_.:@/+<>=-]{5,159}$/.test(evidenceRef) ||
          !expected || !Number.isFinite(expected.getTime())) {
        return NextResponse.json({ error: 'حدد القناة والمزود والنتيجة المؤكدة ومرجع دليل المزود وأقرّ بالتحقق منه بعد تحديث القائمة', code: 'DELIVERY_EVIDENCE_REQUIRED' }, { status: 400 })
      }
      const reconciled = await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "ComprehensiveExamCandidate" WHERE id = ${candidateId} FOR UPDATE`
        const current = await tx.comprehensiveExamInvitation.findFirst({ where: { id: invitationId, candidateId } })
        if (!current || current.updatedAt.getTime() !== expected.getTime()) {
          throw new ComprehensiveExamPhase2Error(409, 'INVITATION_CHANGED', 'تغيّرت الدعوة — حدّث سجلها قبل التسوية')
        }
        const previousStatus = channel === 'email' ? current.emailStatus : current.whatsappStatus
        const otherStatus = channel === 'email' ? current.whatsappStatus : current.emailStatus
        // A persisted UNKNOWN is a completed channel attempt, unlike an
        // interrupted SENDING claim. Without a final dispatch timestamp,
        // settle it only when the other transport is not still claimed.
        if (!current.lastSentAt && (previousStatus !== 'UNKNOWN' || otherStatus === 'SENDING')) {
          throw new ComprehensiveExamPhase2Error(409, 'DISPATCH_COMPLETION_UNVERIFIED', 'لم يُثبت انتهاء محاولة الإرسال؛ لا يمكن فك الحجز دون دليل مؤكد')
        }
        if (!['REVOKED', 'EXPIRED', 'USED'].includes(current.status)) {
          throw new ComprehensiveExamPhase2Error(409, 'REVOKE_INVITATION_FIRST', 'ألغِ الرابط غير المستخدم قبل تسوية نتيجة الإرسال')
        }
        const previousError = channel === 'email' ? current.emailError : current.whatsappError
        if (previousStatus !== 'SENDING' && previousStatus !== 'UNKNOWN') {
          throw new ComprehensiveExamPhase2Error(409, 'DELIVERY_NOT_UNRESOLVED', 'لا يجوز تغيير نتيجة قناة سبق حسمها')
        }
        const terminalStatus = outcome === 'ACCEPTED' ? 'SENT' : 'FAILED'
        const errorMessage = outcome === 'REJECTED' ? 'ثبت عدم قبول الطلب لدى مزود الإرسال — تسوية موثقة' : null
        const data = channel === 'email'
          ? { emailStatus: terminalStatus, emailError: errorMessage }
          : { whatsappStatus: terminalStatus, whatsappError: errorMessage }
        const updated = await tx.comprehensiveExamInvitation.update({
          where: {
            id: current.id, candidateId, updatedAt: current.updatedAt, status: current.status,
            emailStatus: current.emailStatus, whatsappStatus: current.whatsappStatus, lastSentAt: current.lastSentAt,
          },
          data,
        }).catch((error: unknown) => {
          if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2025') {
            throw new ComprehensiveExamPhase2Error(409, 'INVITATION_CHANGED', 'تغيّرت الدعوة أثناء التسوية — حدّث القائمة')
          }
          throw error
        })
        await tx.auditLog.create({ data: {
          actorId: admin.id, actorName: admin.name || 'Admin',
          action: 'RECONCILE_COMPREHENSIVE_EXAM_DELIVERY', entity: 'ComprehensiveExamInvitation', entityId: current.id,
          details: JSON.stringify({ candidateId, channel, provider, outcome, evidenceRef, previousStatus, previousError, terminalStatus, dispatchCompletedAt: current.lastSentAt, invitationStatus: current.status }),
        } })
        return updated
      }, { isolationLevel: 'Serializable' })
      return NextResponse.json({ ok: true, invitation: invitationShape(reconciled) })
    }

    if (action === 'revoke') {
      if (invitation.status !== 'PENDING') {
        return NextResponse.json({ error: 'لا يمكن إلغاء دعوة ليست سارية' }, { status: 409 })
      }
      const claim = await db.comprehensiveExamInvitation.updateMany({
        where: { id: invitation.id, status: 'PENDING' },
        data: { status: 'REVOKED' },
      })
      if (claim.count !== 1) {
        return NextResponse.json({ error: 'تغيرت حالة الدعوة أثناء الإلغاء — حدّث القائمة', code: 'INVITATION_CHANGED' }, { status: 409 })
      }
      const revoked = { ...invitation, status: 'REVOKED' }
      await audit(
        { id: admin.id, name: admin.name },
        'REVOKE_COMPREHENSIVE_EXAM_INVITATION',
        'ComprehensiveExamInvitation',
        invitation.id,
        `إلغاء دعوة الامتحان الشامل للمرشح ${invitation.candidate.fullName}`,
      )
      return NextResponse.json({ ok: true, invitation: invitationShape(revoked) })
    }

    // renew
    if (invitation.status === 'USED') {
      return NextResponse.json({ error: 'هذه الدعوة استُخدمت بالفعل — لا يمكن تجديدها' }, { status: 409 })
    }
    if (invitation.status === 'REVOKED') {
      return NextResponse.json({ error: 'هذه الدعوة ملغاة — أصدر دعوة جديدة بدلاً من تجديدها' }, { status: 409 })
    }
    const exam = await db.comprehensiveExam.findUnique({
      where: { id },
      select: { id: true, status: true, title: true, durationMin: true, programId: true },
    })
    if (!exam) return NextResponse.json({ error: 'الامتحان غير موجود' }, { status: 404 })
    // التجديد يعيد الإرسال، فيخضع لنفس بوابتي الإصدار.
    const gate = await checkComprehensiveInviteGates(db as any, { candidate: invitation.candidate, exam })
    const gateError = checkComprehensiveInviteGateError(gate)
    if (gateError) return NextResponse.json({ error: gateError.message, code: gateError.code }, { status: gateError.status })
    const program = await db.program.findUnique({
      where: { id: exam.programId },
      select: { id: true, titleAr: true, titleEn: true },
    })
    if (!program) return NextResponse.json({ error: 'البرنامج غير موجود' }, { status: 404 })
    const newToken = createComprehensiveExamInviteToken()
    const newExpiresAt = comprehensiveExamInviteExpiresAt()
    const next = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "ComprehensiveExamCandidate" WHERE id = ${candidateId} FOR UPDATE`
      const currentCandidate = await tx.comprehensiveExamCandidate.findFirst({ where: { id: candidateId, examId: id } })
      if (!currentCandidate || currentCandidate.status !== 'APPROVED' ||
          currentCandidate.email !== invitation.candidate.email || currentCandidate.phone !== invitation.candidate.phone ||
          currentCandidate.fullName !== invitation.candidate.fullName) {
        throw new ComprehensiveExamPhase2Error(409, 'CANDIDATE_CHANGED', 'تغيّرت بيانات المرشح — حدّث القائمة قبل تجديد الدعوة')
      }
      const sending = await tx.comprehensiveExamInvitation.findFirst({
        where: { candidateId, OR: comprehensiveInvitePendingWhere() },
        select: { id: true },
      })
      if (sending) throw new ComprehensiveExamPhase2Error(409, 'INVITATION_SENDING', 'إرسال دعوة سابقة قيد التنفيذ أو يحتاج تحققًا من التسليم؛ حدّث القائمة قبل تجديد الدعوة')
      const readyExam = await tx.comprehensiveExam.findFirst({ where: { id: exam.id, status: 'READY' }, select: { id: true } })
      if (!readyExam) throw new ComprehensiveExamPhase2Error(409, 'EXAM_NOT_READY', 'أُلغي نشر الامتحان أثناء تجديد الدعوة')
      // Revalidate the original row *inside* the serializable transaction:
      // a concurrent exam start/renewal must not create another live link.
      const current = await tx.comprehensiveExamInvitation.findFirst({
        where: { id: invitation.id, candidateId: invitation.candidateId, status: invitation.status },
        select: { id: true },
      })
      if (!current) throw new ComprehensiveExamPhase2Error(409, 'INVITATION_CHANGED', 'تغيرت حالة الدعوة — حدّث القائمة')
      const otherLive = await tx.comprehensiveExamInvitation.findFirst({
        where: { candidateId: invitation.candidateId, status: 'PENDING', id: { not: invitation.id } },
        select: { id: true },
      })
      if (otherLive) throw new ComprehensiveExamPhase2Error(409, 'LIVE_INVITATION_EXISTS', 'توجد دعوة سارية أخرى — حدّث القائمة')
      if (invitation.status === 'PENDING') {
        const claim = await tx.comprehensiveExamInvitation.updateMany({
          where: { id: invitation.id, status: 'PENDING' },
          data: { status: 'REVOKED' },
        })
        if (claim.count !== 1) throw new ComprehensiveExamPhase2Error(409, 'INVITATION_CHANGED', 'تغيرت حالة الدعوة — حدّث القائمة')
      }
      return tx.comprehensiveExamInvitation.create({
        data: { candidateId: invitation.candidateId, token: newToken, expiresAt: newExpiresAt, status: 'PENDING', emailStatus: 'NOT_ATTEMPTED', whatsappStatus: 'NOT_ATTEMPTED', createdById: admin.id },
      })
    }, { isolationLevel: 'Serializable' })
    const inviteUrl = buildComprehensiveExamInviteUrl(newToken)
    const country = await resolveComprehensiveInviteCountry(invitation.candidate)
    const { updated, delivery } = await dispatchComprehensiveExamInvite(next.id, candidateId, {
      fullName: invitation.candidate.fullName,
      email: invitation.candidate.email,
      phone: invitation.candidate.phone || '',
      examTitle: exam.title,
      programTitle: String(program.titleAr || program.titleEn || program.id),
      durationMin: exam.durationMin,
      inviteUrl,
      expiresAt: newExpiresAt,
      country,
    })
    await audit(
      { id: admin.id, name: admin.name },
      'RENEW_COMPREHENSIVE_EXAM_INVITATION',
      'ComprehensiveExamInvitation',
      next.id,
      `تجديد دعوة الامتحان الشامل «${exam.title}» للمرشح ${invitation.candidate.fullName} — بريد ${delivery.email.status}، واتساب ${delivery.whatsapp.status}`,
    )
    return NextResponse.json(
      { ok: true, invitation: invitationShape(updated, inviteUrl), oldInvitationId: invitation.id, delivery },
      { status: 201 },
    )
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    if (e?.code === 'P2034') return NextResponse.json({ error: 'تغيرت الدعوة بالتزامن — حدّث القائمة', code: 'INVITATION_CHANGED' }, { status: 409 })
    return phase2ErrorResponse(e, 'تعذر تنفيذ الإجراء على الدعوة')
  }
}

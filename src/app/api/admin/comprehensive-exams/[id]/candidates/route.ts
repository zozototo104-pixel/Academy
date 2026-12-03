import { randomBytes } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { hashPassword } from '@/lib/password'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { audit } from '@/lib/notify'
import { getStorageDownloadPathForKey } from '@/lib/storage'
import {
  checkComprehensiveCandidateDuplicate,
  checkComprehensiveDuplicateError,
  ComprehensiveExamPhase2Error,
  parseComprehensiveCandidateForm,
  sendComprehensiveCandidatePasswordSetup,
  storeComprehensiveCandidateFile,
  validateComprehensiveCandidateInput,
  comprehensiveInvitePendingWhere,
} from '@/lib/comprehensive-exam-phase2'

export const runtime = 'nodejs'

function phase2ErrorResponse(e: unknown, fallback: string) {
  if (e instanceof ComprehensiveExamPhase2Error) {
    return NextResponse.json({ error: e.message, code: e.code }, { status: e.status })
  }
  console.error('comprehensive exam candidates error:', e)
  return NextResponse.json({ error: fallback }, { status: 500 })
}

function candidateShape(c: any) {
  const invitation = c.invitations?.[0] || null
  const attempt = c.attempts?.[0] || null
  return {
    id: c.id,
    examId: c.examId,
    userId: c.userId || null,
    admissionApplicationId: c.admissionApplicationId || null,
    fullName: c.fullName,
    nationalId: c.nationalId,
    email: c.email,
    phone: c.phone,
    externalCertificateFileKey: c.externalCertificateFileKey,
    externalCertificateFileName: c.externalCertificateFileName,
    externalCertificateDownloadUrl: getStorageDownloadPathForKey(c.externalCertificateFileKey),
    idDocumentFileKey: c.idDocumentFileKey,
    idDocumentFileName: c.idDocumentFileName,
    idDocumentDownloadUrl: getStorageDownloadPathForKey(c.idDocumentFileKey),
    status: c.status,
    rejectedReason: c.rejectedReason,
    submittedBy: c.submittedBy,
    manualPayment: c.manualPayment || null,
    reviewedById: c.reviewedById,
    reviewedAt: c.reviewedAt,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    invitation: invitation
      ? {
          id: invitation.id,
          status: invitation.status,
          expiresAt: invitation.expiresAt,
          emailStatus: invitation.emailStatus,
          emailError: invitation.emailError,
          whatsappStatus: invitation.whatsappStatus,
          whatsappError: invitation.whatsappError,
          lastSentAt: invitation.lastSentAt,
        }
      : null,
    attempt: attempt
      ? { id: attempt.id, status: attempt.status, score: attempt.score, passed: attempt.passed, startedAt: attempt.startedAt, submittedAt: attempt.submittedAt }
      : null,
  }
}

// GET /api/admin/comprehensive-exams/[id]/candidates — قائمة المرشحين مع آخر دعوة وآخر محاولة
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin()
    const { id } = await ctx.params
    const exam = await db.comprehensiveExam.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        specializationProgramId: true,
        specializationProgram: { select: { id: true, titleAr: true, titleEn: true, category: true } },
      },
    })
    if (!exam) return NextResponse.json({ error: 'الامتحان غير موجود' }, { status: 404 })
    const candidates = await db.comprehensiveExamCandidate.findMany({
      where: { examId: id },
      orderBy: { createdAt: 'desc' },
      include: {
        manualPayment: { select: { id: true, status: true, amount: true, invoiceNo: true, receiptNo: true } },
        invitations: { orderBy: { createdAt: 'desc' }, take: 1 },
        _count: { select: { invitations: { where: { OR: comprehensiveInvitePendingWhere() } } } },
        attempts: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { id: true, status: true, score: true, passed: true, startedAt: true, submittedAt: true },
        },
      },
    })
    // شهادات المعادلة الصادرة لهؤلاء المرشحين (لإظهار زر «إعادة التأهيل» فقط لمن نجح ولم تُصدَر شهادته)
    const passedEmails = candidates
      .filter((c: any) => c.attempts?.[0]?.status === 'GRADED' && c.attempts[0].passed)
      .map((c: any) => c.email)
    const certificates =
      passedEmails.length > 0
        ? await db.certificate.findMany({
            where: { type: 'COMPREHENSIVE_EXAM', comprehensiveExamId: id, user: { email: { in: passedEmails } } },
            select: { id: true, serial: true, valid: true, revokedAt: true, uploadedFileKey: true, stampedFileKey: true, qrPosition: true, qrSize: true, user: { select: { email: true } } },
          })
        : []
    type ExamCertificateInfo = { serial: string; certificateId: string; valid: boolean; uploadedFileKey: string | null; stampedFileKey: string | null; qrPosition: string | null; qrSize: string | null }
    const certificateByEmail = new Map<string, ExamCertificateInfo>(
      certificates.map(
        (c: any): [string, ExamCertificateInfo] => [
          c.user.email,
          { serial: c.serial, certificateId: c.id, valid: c.valid === true && !c.revokedAt, uploadedFileKey: c.uploadedFileKey || null, stampedFileKey: c.stampedFileKey || null, qrPosition: c.qrPosition || null, qrSize: c.qrSize || null },
        ],
      ),
    )
    const specialization = exam.specializationProgram
      ? { id: exam.specializationProgram.id, titleAr: exam.specializationProgram.titleAr, titleEn: exam.specializationProgram.titleEn, category: exam.specializationProgram.category }
      : null
    // رسوم الخدمة للمرشحين القادمين من طلبات: دفعة SERVICE_FEE مدفوعة
    // (أو معفاة) على الطلب المرتبط. المرشح اليدوي بلا طلب مرتبط — لا
    // بوابة دفع عليه. تُحسب هنا مرة واحدة لكل القائمة حتى يعرض التبويب
    // سبب المنع قبل أن يضغط المدير أي زر.
    const admissionIds = candidates
      .map((c: any) => c.admissionApplicationId)
      .filter((id): id is string => Boolean(id))
    const serviceFeePaidByAdmission = new Map<string, boolean>()
    if (admissionIds.length) {
      const feePayments = await db.payment.findMany({
        where: { admissionId: { in: admissionIds }, purpose: 'SERVICE_FEE', status: { in: ['PAID', 'WAIVED'] } },
        select: { admissionId: true },
      })
      for (const p of feePayments) {
        if (p.admissionId) serviceFeePaidByAdmission.set(p.admissionId, true)
      }
    }
    return NextResponse.json({
      ok: true,
      specialization,
      candidates: candidates.map((c: any) => {
        const shaped: any = candidateShape(c)
        shaped.specialization = specialization
        const serviceFeePaid = c.admissionApplicationId
          ? serviceFeePaidByAdmission.has(c.admissionApplicationId)
          : c.submittedBy === 'ADMIN' ? c.manualPayment?.status === 'PAID' : null
        shaped.serviceFeePaid = serviceFeePaid
        shaped.invitationDispatchPending = c._count.invitations > 0
        shaped.inviteBlockedReason =
          exam.status !== 'READY' ? 'EXAM_NOT_READY' : serviceFeePaid === false ? 'PAYMENT_REQUIRED' : null
        if (shaped.attempt) {
          const certInfo = certificateByEmail.get(c.email)
          shaped.attempt.certificateSerial = certInfo?.serial || null
          shaped.attempt.certificateId = certInfo?.certificateId || null
          shaped.attempt.certificateUploadedFileKey = certInfo?.uploadedFileKey || null
          shaped.attempt.certificateStampedFileKey = certInfo?.stampedFileKey || null
          shaped.attempt.certificateValid = certInfo?.valid ?? null
          shaped.attempt.certificateQrPosition = certInfo?.qrPosition || null
          shaped.attempt.certificateQrSize = certInfo?.qrSize || null
        }
        return shaped
      }),
    })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    return phase2ErrorResponse(e, 'تعذر تحميل المرشحين')
  }
}

// POST /api/admin/comprehensive-exams/[id]/candidates — إدخال مرشح من
// الإدارة (لمن لا يستطيع التقديم بنفسه ويرسل ملفاته للإدارة).
// نفس حقول التقديم الذاتي ونفس فحوصات التكرار ونفس مسار الموافقة
// والدعوة؛ الفرق الوحيد submittedBy = ADMIN.
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin()
    const { id } = await ctx.params
    const exam = await db.comprehensiveExam.findUnique({
      where: { id },
      select: { id: true, status: true, programId: true, specializationProgramId: true, title: true },
    })
    if (!exam) return NextResponse.json({ error: 'الامتحان غير موجود' }, { status: 404 })
    if (exam.status !== 'READY') {
      return NextResponse.json({ error: 'لا يمكن إضافة مرشحين إلا لامتحان منشور' }, { status: 409 })
    }

    const { fields, certificateFile, idDocumentFile } = await parseComprehensiveCandidateForm(req)
    const checked = validateComprehensiveCandidateInput({
      fullName: fields.fullName,
      nationalId: fields.nationalId,
      email: fields.email,
      phone: fields.phone,
    })
    if (!checked.ok) return NextResponse.json({ error: checked.errors.join('؛ '), code: 'INVALID_CANDIDATE' }, { status: 400 })

    // كما في الخريجين السابقين: إذا لم يوجد حساب ينشأ داخل نفس
    // معاملة المرشح، وتُرسل تعليمات اختيار كلمة المرور بعد الحفظ.
    const existingUser = await db.user.findUnique({ where: { email: checked.data.email }, select: { id: true, role: true } })
    if (existingUser && existingUser.role !== 'STUDENT') {
      return NextResponse.json({ error: 'هذا البريد مرتبط بحساب إداري ولا يمكن تسجيله كمرشح', code: 'NON_STUDENT_ACCOUNT' }, { status: 409 })
    }

    const duplicate = await checkComprehensiveCandidateDuplicate(db as any, {
      examId: exam.id,
      programId: exam.programId,
      specializationProgramId: exam.specializationProgramId,
      nationalId: checked.data.nationalId,
      email: checked.data.email,
    })
    const duplicateError = checkComprehensiveDuplicateError(duplicate)
    if (duplicateError) return NextResponse.json({ error: duplicateError.message, code: duplicateError.code }, { status: duplicateError.status })

    const certificate = await storeComprehensiveCandidateFile(certificateFile, 'الشهادة الخارجية')
    const idDocument = await storeComprehensiveCandidateFile(idDocumentFile, 'الهوية')
    // Repeat the duplicate/published checks inside a serializable
    // transaction. Two admins submitting at once cannot both pass the
    // earlier pre-upload check and create duplicate candidate records.
    const result = await db.$transaction(async (tx) => {
      const ready = await tx.comprehensiveExam.findFirst({
        where: { id: exam.id, status: 'READY' }, select: { id: true },
      })
      if (!ready) throw new ComprehensiveExamPhase2Error(409, 'EXAM_NOT_READY', 'أُلغي نشر الامتحان أثناء إدخال المرشح')
      const concurrentDuplicate = await checkComprehensiveCandidateDuplicate(tx, {
        examId: exam.id,
        programId: exam.programId,
        specializationProgramId: exam.specializationProgramId,
        nationalId: checked.data.nationalId,
        email: checked.data.email,
      })
      const conflict = checkComprehensiveDuplicateError(concurrentDuplicate)
      if (conflict) throw conflict
      // Recheck in the transaction so a simultaneous admin action cannot
      // create two accounts. A random unguessable password is never sent.
      let studentUser = await tx.user.findUnique({ where: { email: checked.data.email } })
      if (studentUser && studentUser.role !== 'STUDENT') {
        throw new ComprehensiveExamPhase2Error(409, 'NON_STUDENT_ACCOUNT', 'هذا البريد مرتبط بحساب إداري')
      }
      const userCreated = !studentUser
      if (!studentUser) {
        studentUser = await tx.user.create({
          data: {
            email: checked.data.email,
            password: hashPassword(randomBytes(32).toString('base64url')),
            name: checked.data.fullName,
            phone: checked.data.phone,
            role: 'STUDENT',
            status: 'ACTIVE',
          },
        })
      } else if (!studentUser.phone && checked.data.phone) {
        studentUser = await tx.user.update({ where: { id: studentUser.id }, data: { phone: checked.data.phone } })
      }
      const candidate = await tx.comprehensiveExamCandidate.create({
        data: {
          examId: exam.id,
          userId: studentUser.id,
          fullName: checked.data.fullName,
          nationalId: checked.data.nationalId,
          email: checked.data.email,
          phone: checked.data.phone,
          externalCertificateFileKey: certificate.storageKey,
          externalCertificateFileName: certificate.fileName,
          idDocumentFileKey: idDocument.storageKey,
          idDocumentFileName: idDocument.fileName,
          status: 'PENDING_REVIEW',
          submittedBy: 'ADMIN',
          createdById: admin.id,
        },
      })
      return { candidate, userId: studentUser.id, userCreated }
    }, { isolationLevel: 'Serializable' })
    await audit(
      { id: admin.id, name: admin.name },
      'CREATE_COMPREHENSIVE_EXAM_CANDIDATE',
      'ComprehensiveExamCandidate',
      result.candidate.id,
      `أدخلت الإدارة مرشحاً للامتحان الشامل «${exam.title}»: ${result.candidate.fullName} — ${result.candidate.email}${result.userCreated ? ' — أُنشئ حساب طالب' : ''}`,
    )
    const emailStatus = result.userCreated
      ? await sendComprehensiveCandidatePasswordSetup(req, result.userId)
      : 'SKIPPED_EXISTING_USER'
    return NextResponse.json({
      ok: true,
      candidate: candidateShape({ ...result.candidate, invitations: [], attempts: [] }),
      userCreated: result.userCreated,
      emailStatus,
    }, { status: 201 })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    if (e?.code === 'P2034') return NextResponse.json({ error: 'أُنشئ مرشح مطابق بالتزامن — حدّث القائمة', code: 'CANDIDATE_CONFLICT' }, { status: 409 })
    return phase2ErrorResponse(e, 'تعذر إدخال المرشح')
  }
}

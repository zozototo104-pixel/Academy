import { enrollmentAcademicStart } from './program-duration'
import { Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { certificateGradeLabel, certificateGradeLabelEn, evaluateProgramCertificateEligibility, type ProgramCertificateEligibility } from '@/lib/certificate-eligibility'
import { createCertificateQrToken, nextCertificateSerial } from '@/lib/certificate-identity'
import { notify, notifyAdmins } from '@/lib/notify'
import { SEMESTER_DECISION_ACTIVE, enqueueReadyGraduationAdminNotice, summarizeSemesterDecision } from '@/lib/semester-decision'
import { TUITION_PURPOSES, inferTotalTuition, roundMoney, tuitionPaidTotal } from '@/lib/tuition-installments'

type Tx = Prisma.TransactionClient

type PaymentRow = {
  purpose: string
  status: string
  amount: number
  amountCents?: number | null
  waiverType?: string | null
  waiverStatus?: string | null
  waivedAmount?: number | null
  waivedAmountCents?: number | null
  originalAmount?: number | null
  originalAmountCents?: number | null
}

export interface CompleteEnrollmentInput {
  enrollmentId?: string | null
  userId?: string | null
  programId?: string | null
  admissionId?: string | null
  // Optional precondition from the visible admin admission decision. Other
  // canonical issuer callers retain their own existing approval contract.
  expectedAdmissionStatus?: string
  holderName?: string | null
  programTitle?: string | null
  country?: string | null
  requireEligible?: boolean
}

export interface CompleteEnrollmentResult {
  ok: boolean
  completed: boolean
  certificateIssued: boolean
  status: 'COMPLETED' | 'NOT_ELIGIBLE'
  httpStatus?: number
  code?: string
  error?: string
  missing?: string[]
  enrollmentId?: string | null
  admissionId?: string | null
  certificate?: any
  eligibility?: ProgramCertificateEligibility
}

function isSettled(status: string) {
  return status === 'PAID' || status === 'WAIVED'
}

function paymentRows(payments: PaymentRow[]) {
  return payments.map((p) => ({
    purpose: p.purpose,
    status: p.status,
    amount: p.amount,
    amountCents: p.amountCents,
    waiverType: p.waiverType,
    waiverStatus: p.waiverStatus,
    waivedAmount: p.waivedAmount,
    waivedAmountCents: p.waivedAmountCents,
    originalAmount: p.originalAmount,
    originalAmountCents: p.originalAmountCents,
  }))
}

function financialFailure(payments: PaymentRow[], programPrice: number | null | undefined, scholarshipFull?: boolean | null) {
  if (scholarshipFull === true) return null
  const rows = paymentRows(payments)
  const tuitionRows = rows.filter((p) => TUITION_PURPOSES.includes(p.purpose))
  const nonTuitionUnpaid = rows.filter((p) => !TUITION_PURPOSES.includes(p.purpose) && !isSettled(p.status))
  if (nonTuitionUnpaid.length > 0) {
    return 'لا يمكن إكمال التسجيل أو إصدار الشهادة قبل سداد جميع فواتير الطلب غير الدراسية.'
  }
  if (tuitionRows.length === 0) {
    return Number(programPrice || 0) > 0
      ? 'لا يمكن إكمال التسجيل أو إصدار الشهادة لبرنامج مدفوع دون فاتورة رسوم دراسية موثقة.'
      : null
  }
  const total = roundMoney(inferTotalTuition(rows, Number(programPrice || 0)))
  const paid = roundMoney(tuitionPaidTotal(rows))
  if (total > 0 && paid < total) {
    return `لا يمكن إكمال التسجيل أو إصدار الشهادة قبل استكمال الرسوم الدراسية. المسدد ${paid}$ من ${total}$.`
  }
  return null
}

async function resolveCompletionContext(tx: Tx, input: CompleteEnrollmentInput) {
  const admission = input.admissionId
    ? await tx.admissionApplication.findUnique({ where: { id: input.admissionId }, select: { id: true, userId: true, programId: true, fullName: true, fullNameEn: true, program: true, country: true, email: true, status: true, scholarshipFull: true } })
    : null

  let enrollment = input.enrollmentId
    ? await tx.enrollment.findUnique({
        where: { id: input.enrollmentId },
        select: { id: true, userId: true, programId: true, status: true, certificateNo: true,admissionId:true },
      })
    : null

  const userId = input.userId || admission?.userId || enrollment?.userId || null
  const programId = input.programId || admission?.programId || enrollment?.programId || null

  if (!enrollment && !input.enrollmentId && userId && programId) {
    enrollment = await tx.enrollment.findUnique({
      where: { userId_programId: { userId, programId } },
      select: { id: true, userId: true, programId: true, status: true, certificateNo: true,admissionId:true },
    })
  }

  if(input.admissionId&&!admission||input.enrollmentId&&!enrollment)
    return {admission,enrollment:null,userId,programId,program:null,matchedAdmission:null,mismatch:true}
  if (!enrollment || !userId || !programId) return { admission, enrollment: null, userId, programId, program: null, matchedAdmission: null }

  if(userId!==enrollment.userId||programId!==enrollment.programId||
    (admission?.userId && admission.userId !== enrollment.userId) ||
    (admission?.programId && admission.programId !== enrollment.programId)||
    (input.admissionId&&enrollment.admissionId&&input.admissionId!==enrollment.admissionId)) {
    return { admission, enrollment: null, userId, programId, program: null, matchedAdmission: null, mismatch: true }
  }

  const select={id:true,userId:true,programId:true,fullName:true,fullNameEn:true,program:true,country:true,email:true,status:true,scholarshipFull:true} as const
  const matchedAdmission=admission||(enrollment.admissionId
    ?await tx.admissionApplication.findUnique({where:{id:enrollment.admissionId},select})
    :await tx.admissionApplication.findFirst({where:{userId:enrollment.userId,programId:enrollment.programId},orderBy:{createdAt:'desc'},select}))
  if(enrollment.admissionId&&(!matchedAdmission||matchedAdmission.userId!==enrollment.userId||matchedAdmission.programId!==enrollment.programId))
    return {admission,enrollment:null,userId,programId,program:null,matchedAdmission:null,mismatch:true}

  const program = await tx.program.findUnique({
    where: { id: enrollment.programId },
    select: { id: true, titleAr: true, titleEn: true, price: true },
  })

  return { admission, enrollment, userId: enrollment.userId, programId: enrollment.programId, program, matchedAdmission }
}

/**
 * The single definition of graduation readiness: tuition/finance settled
 * AND the academic eligibility gates fulfilled. Used by the issuance
 * transaction (fresh re-check) and by graduation-request registration
 * (stored snapshot) so the two can never drift apart.
 */
async function assessGraduationReadiness(
  tx: Tx,
  enrollment: { id: string; userId: string; programId: string },
  program: { price: number | null },
  matchedAdmission: { id: string; scholarshipFull?: boolean | null } | null,
): Promise<{ financeError: string | null; eligibility: ProgramCertificateEligibility | null }> {
  const payments = await tx.payment.findMany({
    where: {
      OR: [
        { enrollmentId: enrollment.id },
        ...(matchedAdmission?.id ? [{ admissionId: matchedAdmission.id }] : []),
      ],
    },
    select: { purpose: true, status: true, amount: true, amountCents: true, waiverType: true, waiverStatus: true, waivedAmount: true, waivedAmountCents: true, originalAmount: true, originalAmountCents: true },
  })
  const financeError = financialFailure(payments, program.price, matchedAdmission?.scholarshipFull)
  if (financeError) return { financeError, eligibility: null }
  const eligibility = await evaluateProgramCertificateEligibility({
    userId: enrollment.userId,
    programId: enrollment.programId,
    admissionId: matchedAdmission?.id || null,
    client: tx,
  })
  const pending = await tx.programExtensionRequest?.count?.({
    where: { enrollmentId: enrollment.id, status: 'PENDING' },
  }) ?? 0
  if (pending) {
    const reason = 'يوجد التماس تجديد معلّق لهذا التسجيل؛ يلزم البت فيه قبل المصادقة على التخرج أو إصدار الشهادة.'
    return { financeError: null, eligibility: {
      ...eligibility, ok: false, missing: [...eligibility.missing, reason], error: reason,
    } }
  }
  return { financeError: null, eligibility }
}

/**
 * The stored administrative approval for an enrollment, if one exists.
 * Defensive about the table being absent (older test doubles): absence
 * means NO approval, so issuance stays refused — never the reverse.
 */
async function storedGraduationRequest(tx: Tx, enrollmentId: string): Promise<any | null> {
  try {
    const table = (tx as any).graduationRequest
    if (typeof table?.findUnique !== 'function') return null
    return await table.findUnique({ where: { enrollmentId } })
  } catch {
    return null
  }
}

type ProgramCompletionCertificateCreateData = Omit<Prisma.CertificateUncheckedCreateInput, 'serial'>

function isCertificateSerialUniqueConflict(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError
    && error.code === 'P2002'
    && String(error.meta?.target || '').includes('serial')
}

async function createProgramCompletionCertificate(tx: Tx, data: ProgramCompletionCertificateCreateData) {
  return tx.certificate.create({ data: { ...data, serial: await nextCertificateSerial(tx) } })
}

export async function completeEnrollmentIfEligible(input: CompleteEnrollmentInput): Promise<CompleteEnrollmentResult> {
  let lastError: unknown
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await db.$transaction(async (tx) => completeEnrollmentIfEligibleInTransaction(tx, input))
    } catch (error) {
      lastError = error
      if (!isCertificateSerialUniqueConflict(error)) throw error
    }
  }
  throw lastError instanceof Error ? lastError : new Error('CERTIFICATE_SERIAL_UNIQUE_RETRY_EXHAUSTED')
}

export async function completeEnrollmentIfEligibleInTransaction(tx: Tx, input: CompleteEnrollmentInput): Promise<CompleteEnrollmentResult> {
  let context = await resolveCompletionContext(tx, input)
  // Serialize issuance with a renewal request or its decision. The same
  // enrollment row is locked by student submission and both admin renewal paths.
  if (context.enrollment && typeof tx.$queryRaw === 'function') {
    await tx.$queryRaw`SELECT id FROM "Enrollment" WHERE id = ${context.enrollment.id} FOR UPDATE`
    context = await resolveCompletionContext(tx, input)
  }
  if (context.mismatch) {
    return { ok: false, completed: false, certificateIssued: false, status: 'NOT_ELIGIBLE', httpStatus: 422, code: 'REGISTRATION_MISMATCH', error: 'طلب الالتحاق لا يطابق التسجيل المرتبط بالطالب والبرنامج.' }
  }
  const { enrollment, program, matchedAdmission } = context
  if (!enrollment || !program) {
    return { ok: false, completed: false, certificateIssued: false, status: 'NOT_ELIGIBLE', httpStatus: 422, code: 'ENROLLMENT_REQUIRED', error: 'لا يمكن إصدار شهادة برنامج دون تسجيل مطابق للطالب في البرنامج.' }
  }
  if (input.expectedAdmissionStatus !== undefined &&
      (!matchedAdmission || matchedAdmission.id !== input.admissionId || matchedAdmission.status !== input.expectedAdmissionStatus)) {
    return { ok: false, completed: false, certificateIssued: false, status: 'NOT_ELIGIBLE', httpStatus: 409, code: 'CONCURRENT_REVIEW', error: 'تغيّر الطلب، حدّث الصفحة وأعد المحاولة.' }
  }

  // Previously issued certificates remain valid and unchanged, and are
  // returned as-is for administrative retrieval and resend. Creating a
  // NEW certificate further below requires a stored APPROVED graduation
  // request — never an automatic academic event on its own.
  if (enrollment.status === 'COMPLETED' && enrollment.certificateNo) {
    // Preserve historical certificates and return the actual record for
    // administrative retrieval and resend, without changing any stored grade.
    const certificate = await tx.certificate.findFirst({
      where: { enrollmentId: enrollment.id, type: 'PROGRAM_COMPLETION' },
    })
    if (!certificate || certificate.serial !== enrollment.certificateNo) {
      return {
        ok: false,
        completed: false,
        certificateIssued: false,
        status: 'NOT_ELIGIBLE',
        httpStatus: 409,
        code: 'ISSUED_CERTIFICATE_RECORD_MISSING',
        error: 'سجل الشهادة الصادرة غير متطابق؛ يلزم تدقيق إداري دون إعادة إصدار تلقائي.',
        enrollmentId: enrollment.id,
        admissionId: matchedAdmission?.id || null,
      }
    }
    return {
      ok: true,
      completed: true,
      certificateIssued: false,
      status: 'COMPLETED',
      enrollmentId: enrollment.id,
      admissionId: matchedAdmission?.id || null,
      certificate,
    }
  }
  // Fresh re-check at issuance time: finance and academic gates are
  // evaluated now, inside this transaction — not trusted from any older
  // snapshot — before the stored-approval gate below.
  const { financeError, eligibility } = await assessGraduationReadiness(tx, enrollment, program, matchedAdmission)
  if (financeError) {
    return { ok: false, completed: false, certificateIssued: false, status: 'NOT_ELIGIBLE', httpStatus: 422, code: 'PAYMENT_REQUIRED', error: financeError, enrollmentId: enrollment.id, admissionId: matchedAdmission?.id || null }
  }
  if (!eligibility || !eligibility.ok) {
    return { ok: false, completed: false, certificateIssued: false, status: 'NOT_ELIGIBLE', httpStatus: 422, code: 'ACADEMIC_REQUIREMENTS_INCOMPLETE', error: eligibility?.error || 'لا يمكن إصدار الشهادة قبل اكتمال شروط النجاح الأكاديمي.', missing: eligibility?.missing, enrollmentId: enrollment.id, admissionId: matchedAdmission?.id || null, eligibility: eligibility || undefined }
  }

  const existing = await tx.certificate.findFirst({ where: { enrollmentId: enrollment.id, type: 'PROGRAM_COMPLETION' } })
  const holderName = (input.holderName || matchedAdmission?.fullName || '').trim()
  const programTitle = (input.programTitle || matchedAdmission?.program || program.titleAr || program.titleEn || '').trim()
  if (!holderName || !programTitle) {
    return { ok: false, completed: false, certificateIssued: false, status: 'NOT_ELIGIBLE', httpStatus: 422, code: 'CERTIFICATE_IDENTITY_REQUIRED', error: 'اسم صاحب الشهادة واسم البرنامج مطلوبان لإصدار الشهادة.', enrollmentId: enrollment.id, admissionId: matchedAdmission?.id || null, eligibility }
  }

  // Stored-approval law: retrieving an already-issued certificate needs
  // no approval, but CREATING a new one requires an APPROVED graduation
  // request stored in the database. This check is what refuses direct
  // API calls that bypass the administration's approval screen.
  const graduationRequest = await storedGraduationRequest(tx, enrollment.id)
  if (!existing && (graduationRequest?.status !== 'APPROVED' || !graduationRequest.decidedById || !graduationRequest.decidedAt)) {
    return { ok: false, completed: false, certificateIssued: false, status: 'NOT_ELIGIBLE', httpStatus: 409, code: 'ADMIN_GRADUATION_APPROVAL_REQUIRED', error: 'إصدار شهادة التخرج يتطلب مصادقة إدارية محفوظة على طلب التخرج.', enrollmentId: enrollment.id, admissionId: matchedAdmission?.id || null, eligibility }
  }
  // The stored approval covered a specific final score. If the freshly
  // computed score differs — even when no academic event has refreshed
  // the transaction since the change — the decision no longer matches
  // the facts, and issuance waits for a fresh administrative decision.
  if (!existing && typeof graduationRequest?.score === 'number' && typeof eligibility.score === 'number' && graduationRequest.score !== eligibility.score) {
    return { ok: false, completed: false, certificateIssued: false, status: 'NOT_ELIGIBLE', httpStatus: 409, code: 'GRADUATION_APPROVAL_STALE', error: 'تغيّرت الدرجة النهائية بعد مصادقة الإدارة؛ حدّث فحص المعاملة من لوحة معاملات التخرج ثم أعد المصادقة على الدرجة الحالية قبل الإصدار.', enrollmentId: enrollment.id, admissionId: matchedAdmission?.id || null, eligibility }
  }

  const grade = eligibility.gradeLabel || (typeof eligibility.score === 'number' ? certificateGradeLabel(eligibility.score) : null)
  const holderNameEn = matchedAdmission?.fullNameEn?.trim() || (/^[A-Za-z .'-]+$/.test(holderName) ? holderName : null)
  const gradeEn = typeof eligibility.score === 'number' ? certificateGradeLabelEn(eligibility.score) : null
  const certificate = existing || await createProgramCompletionCertificate(tx, {
    qrToken: createCertificateQrToken(),
    type: 'PROGRAM_COMPLETION',
    holderName,
    holderNameEn,
    program: programTitle,
    programEn: program.titleEn || null,
    grade,
    gradeEn,
    country: (input.country || matchedAdmission?.country || '').trim() || null,
    userId: enrollment.userId,
    enrollmentId: enrollment.id,
    admissionId: matchedAdmission?.id || null,
  })

  await tx.enrollment.update({
    where: { id: enrollment.id },
    data: { status: 'COMPLETED', certificateNo: certificate.serial, ...(eligibility.score !== null ? { finalScore: eligibility.score } : {}) },
  })
  if (matchedAdmission?.id) {
    // The earlier check cannot replace the write-time CAS. If another admission
    // decision committed while eligibility was being read, P2025 unwinds this
    // same transaction, including the certificate and enrollment writes.
    await tx.admissionApplication.update({
      where: {
        id: matchedAdmission.id,
        ...(input.expectedAdmissionStatus !== undefined ? { status: input.expectedAdmissionStatus } : {}),
      },
      data: { status: 'CERTIFIED' },
    })
  }
  if (graduationRequest) {
    await (tx as any).graduationRequest.update({
      where: { enrollmentId: enrollment.id },
      data: { status: 'ISSUED', ready: true, certificateId: certificate.id, issuedAt: new Date() },
    })
  }

  return {
    ok: true,
    completed: true,
    certificateIssued: !existing,
    status: 'COMPLETED',
    enrollmentId: enrollment.id,
    admissionId: matchedAdmission?.id || null,
    certificate,
    eligibility,
  }
}

export interface RegisterGraduationResult {
  registered: boolean
  requestId?: string | null
  status?: string | null
  ready?: boolean
  certificateNo?: string | null
}

/**
 * What academic events (exam submissions, review resolutions, appeal
 * resolutions, assignment grading) call instead of issuing: evaluate
 * readiness now, then create or refresh the student's living graduation
 * transaction with a stored snapshot of the outcome. Creating the
 * transaction notifies the administration once; refreshes stay silent.
 * A decision already recorded (APPROVED / REJECTED) is never rewritten
 * here — only the snapshot moves, so a rejected student who completes
 * the missing requirements reappears with current facts, and issuance
 * still re-checks everything fresh before creating any certificate.
 * Never throws: a registration failure must not undo a saved grade.
 */
export async function registerGraduationRequest(input: CompleteEnrollmentInput): Promise<RegisterGraduationResult> {
  try {
    const outcome = await db.$transaction(async (tx) => {
      const context = await resolveCompletionContext(tx, input)
      const { enrollment, program, matchedAdmission } = context
      if (!enrollment || !program) return null
      if (enrollment.status === 'WAITING_HUMAN_COHORT') return null
      if (enrollment.status === 'COMPLETED') {
        return { registered: false, status: 'ISSUED' as string | null, certificateNo: enrollment.certificateNo || null, created: false, studentName: null as string | null, programTitle: null as string | null, ready: true, missing: [] as string[] }
      }
      const table = (tx as any).graduationRequest
      if (typeof table?.findUnique !== 'function' || typeof table?.create !== 'function' || typeof table?.update !== 'function') {
        return { registered: false, status: null, certificateNo: null, created: false, studentName: null, programTitle: null, ready: false, missing: [] as string[] }
      }
      const { financeError, eligibility } = await assessGraduationReadiness(tx, enrollment, program, matchedAdmission)
      const ready = !financeError && !!eligibility?.ok
      const missing: string[] = []
      if (financeError) missing.push(financeError)
      if (eligibility && !eligibility.ok) missing.push(...eligibility.missing)
      const snapshot = {
        ready,
        score: eligibility?.score ?? null,
        gradeLabel: eligibility?.gradeLabel ?? null,
        missing,
        financeError: financeError || null,
        academicError: eligibility && !eligibility.ok ? eligibility.error || null : null,
        checkedAt: new Date().toISOString(),
      }
      const existing = await table.findUnique({ where: { enrollmentId: enrollment.id } })
      if (existing) {
        if(existing.userId&&existing.userId!==enrollment.userId||existing.programId&&existing.programId!==enrollment.programId||
          existing.admissionId&&enrollment.admissionId&&existing.admissionId!==enrollment.admissionId)return null
        if (existing.status === 'ISSUED') {
          return { registered: false, status: 'ISSUED' as string | null, certificateNo: enrollment.certificateNo || null, created: false, studentName: null, programTitle: null, ready: true, missing: [] as string[] }
        }
        // An approval applies to the academic and financial facts reviewed.
        // A changed score or lost eligibility requires a fresh decision; never
        // allow an earlier approval to authorize issuance on changed facts.
        const approvalStale = existing.status === 'APPROVED'
          && (!ready || existing.score !== snapshot.score)
        // Capture before update: mocks (and other clients) can mutate the returned row in place.
        const becameReady = !existing.ready && ready
        const updated = await table.update({
          where: { enrollmentId: enrollment.id },
          data: {
            userId: enrollment.userId,
            programId: enrollment.programId,
            admissionId: matchedAdmission?.id || null,
            ready,
            score: snapshot.score,
            snapshot,
            ...(approvalStale ? {
              status: 'PENDING',
              decidedById: null,
              decidedAt: null,
              decisionNote: null,
            } : {}),
          },
        })
        return { registered: true, requestId: updated.id as string, status: updated.status as string, certificateNo: null, created: false, becameReady, studentName: matchedAdmission?.fullName || null, programTitle: program.titleAr || program.titleEn || null, ready, missing, enrollmentId: enrollment.id as string, userId: enrollment.userId as string }
      }
      const created = await table.create({
        data: { enrollmentId: enrollment.id, userId: enrollment.userId, programId: enrollment.programId, admissionId: matchedAdmission?.id || null, status: 'PENDING', ready, score: snapshot.score, snapshot },
      })
      return {
        registered: true,
        requestId: created.id as string,
        status: created.status as string,
        certificateNo: null,
        created: true,
        studentName: matchedAdmission?.fullName || null,
        programTitle: program.titleAr || program.titleEn || null,
        ready,
        missing,
        enrollmentId: enrollment.id as string,
        userId: enrollment.userId as string,
      }
    })
    if (!outcome) return { registered: false, certificateNo: null }
    // Do not ask admins to approve an ineligible new student's application.
    // Notify once when the stored readiness changes from false to true,
    // or when a genuinely ready transaction is first created.
    if (outcome.ready && (outcome.created || ('becameReady' in outcome && outcome.becameReady))) {
      // A READY graduation record is NOT necessarily submitted by its
      // student. Do not notify admins about a draft they cannot decide.
      // Send the admin notice only after the last semester is raised or
      // the period ends. Subsequent raises/retries reconcile the notice
      // using its stable outbox key.
      try {
        const gateOutcome = outcome as { enrollmentId?: string; userId?: string }
        if (SEMESTER_DECISION_ACTIVE && gateOutcome.enrollmentId) {
          const adminNoticeAllowed = await enqueueReadyGraduationAdminNotice(db, {
            enrollmentId: gateOutcome.enrollmentId,
          })
          if (!adminNoticeAllowed && gateOutcome.userId) {
            const enr = await db.enrollment.findUnique({
              where: { id: gateOutcome.enrollmentId },
              select: {
                createdAt: true, academicStartedAt: true, status: true,
                extensionDays: true,
                programId: true,
                program: { select: { category: true, maxStudyDays: true, semestersCount: true } },
              },
            })
            const lastSemester = enr?.program?.semestersCount ?? null
            if (enr && lastSemester) {
              const summary = await summarizeSemesterDecision(db as any, {
                enrollmentId: gateOutcome.enrollmentId,
                programId: enr.programId,
                enrollmentCreatedAt: enrollmentAcademicStart(enr),
                extensionDays: enr.extensionDays,
                program: enr.program || {},
                semester: lastSemester,
              })
              if (!summary.closure.allowed) {
                await notify(
                  gateOutcome.userId,
                  'GENERAL',
                  'أصبحت مؤهلًا للتخرج',
                  `استوفيت شروط التخرج من برنامج «${outcome.programTitle || ''}». خطوة أخيرة بيدك: من لوحتك، ارفع نتيجة فصلك الأخير للإدارة للاعتماد حتى يبدأ إصدار شهادتك.`,
                  '/?view=dashboard',
                )
              }
            }
          }
        } else {
          // Compatibility only while the new semester decision system is
          // intentionally disabled. Its active path never notifies early.
          await notifyAdmins(
            'GENERAL',
            'طلب تخرج مستوفٍ — بانتظار المصادقة',
            `تأكدت أهلية الطالب ${outcome.studentName || ''} للتخرج من برنامج «${outcome.programTitle || ''}» عند آخر فحص؛ راجع الدرجة والشروط قبل اعتماد المعاملة.`,
            '/?view=admin&tab=certs',
          )
        }
      } catch (error) {
        console.error('graduation readiness notice deferred', error)
        // Notification failures never undo an already saved grade or
        // graduation readiness snapshot; cron can reconcile admin notices.
      }
    }
    return { registered: outcome.registered, requestId: (outcome as any).requestId ?? null, status: outcome.status, ready: outcome.ready, certificateNo: outcome.certificateNo }
  } catch {
    return { registered: false, certificateNo: null }
  }
}

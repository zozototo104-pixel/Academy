import { enrollmentAcademicStart } from '@/lib/program-duration'
import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { visibleStudyBooks } from '@/lib/learning-material-policy'
import { academicProfileFromRules, buildAcademicProgramProfile } from '@/lib/program-tracks'
import { enforceDatabaseApiRateLimit } from '@/lib/rate-limit'
import { certificateCredentialUrl, certificateVerificationUrl } from '@/lib/w3c/certificate-credential'
import { evaluateCertificateRecordEligibility } from '@/lib/certificate-eligibility'
import { resolveCertificateProgramBinding, type CertificateProgramBinding } from '@/lib/certificate-program-binding'
import { hasAgencyApplication, readAgencyCertificateOwner } from '@/lib/agency-certificate-owner'
import { captureCertificateBinding, certificateSnapshotCurrent } from '@/lib/certificate-read-snapshot'
import { researcherCertificateState } from '@/lib/academic-research'

function toIso(value?: Date | string | null): string | null {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function gradeLabel(score?: number | null): string | null {
  if (score == null || !Number.isFinite(score)) return null
  if (score >= 90) return 'امتياز'
  if (score >= 80) return 'جيد جداً'
  if (score >= 70) return 'جيد'
  if (score >= 51) return 'ناجح'
  return 'غير مجتاز'
}

function normalizeEmail(value?: string | null): string {
  return String(value || '').trim().toLowerCase()
}

function normalizeDigits(value?: string | null): string {
  return String(value || '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/\D/g, '')
}

function phoneLast4(value?: string | null): string {
  return normalizeDigits(value).slice(-4)
}

async function buildCertificateAcademicRecord(binding:CertificateProgramBinding) {
  const {userId,programId,admissionId,enrollmentId}=binding
  if(!binding.ok||!userId||!programId)return null
  const program=await db.program.findUnique({
    where:{id:programId},
    select:{id:true,titleAr:true,titleEn:true,category:true,hours:true},
  }).catch(()=>null)
  if(!program)return null

  const enrollment=await db.enrollment.findFirst({
    where:{userId,programId:program.id,...(enrollmentId?{id:enrollmentId}:{}),...(admissionId?{OR:[{admissionId:null},{admissionId}]}:{})},
    select:{id:true,status:true,finalScore:true,certificateNo:true,createdAt:true,academicStartedAt:true,updatedAt:true},
  }).catch(()=>null)
  if(!enrollment)return null
  const [unitAttempts, programAttempts, assignments, thesis] = await Promise.all([
    db.examAttempt.findMany({
      where: { userId, exam: { unit: { programId: program.id } } },
      orderBy: { submittedAt: 'desc' },
      take: 40,
      select: {
        id: true,
        score: true,
        passed: true,
        status: true,
        submittedAt: true,
        exam: { select: { title: true, passScore: true, unit: { select: { order: true, title: true } } } },
      },
    }).catch(() => []),
    db.programExamAttempt.findMany({
      where: { userId, exam: { programId: program.id } },
      orderBy: { submittedAt: 'desc' },
      take: 20,
      select: {
        id: true,
        score: true,
        finalScore: true,
        passed: true,
        status: true,
        submittedAt: true,
        exam: { select: { title: true, semester: true, passScore: true, totalPoints: true } },
      },
    }).catch(() => []),
    db.assignmentSubmission.findMany({
      where: { userId, assignment: { programId: program.id } },
      orderBy: { submittedAt: 'desc' },
      take: 30,
      select: {
        id: true,
        status: true,
        score: true,
        feedback: true,
        submittedAt: true,
        gradedAt: true,
        assignment: { select: { title: true, semester: true, type: true, points: true, weight: true } },
      },
    }).catch(() => []),
    db.thesisSubmission.findMany({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
      take: 10,
      select: {
        id: true,
        admissionId: true,
        title: true,
        status: true,
        aiScore: true,
        resultScore: true,
        passed: true,
        defenseStatus: true,
        defenseDate: true,
        defenseCompletedAt: true,
        reviewedAt: true,
        aiRecommendation: true,
        committee: true,
        admission: { select: { programId: true } },
      },
    }).then((rows) => rows.find((t) => t.admission?.programId === program.id && (!admissionId || t.admissionId === admissionId)) || null).catch(() => null),
  ])

  const examScores = [...unitAttempts.map((a) => a.score), ...programAttempts.map((a) => a.finalScore ?? a.score)].filter((x): x is number => typeof x === 'number')
  const avgExamScore = examScores.length ? Math.round((examScores.reduce((a, b) => a + b, 0) / examScores.length) * 10) / 10 : null
  const finalScore = enrollment?.finalScore ?? thesis?.resultScore ?? avgExamScore

  return {
    program: {
      id: program.id,
      titleAr: program.titleAr,
      titleEn: program.titleEn,
      category: program.category,
      hours: program.hours,
    },
    enrollment: enrollment ? {
      id: enrollment.id,
      status: enrollment.status,
      finalScore: enrollment.finalScore,
      certificateNo: enrollment.certificateNo,
      startedAt: toIso(enrollmentAcademicStart(enrollment)),
      updatedAt: toIso(enrollment.updatedAt),
    } : null,
    summary: {
      finalScore,
      gradeLabel: gradeLabel(finalScore),
      unitExamCount: unitAttempts.length,
      comprehensiveExamCount: programAttempts.length,
      assignmentCount: assignments.length,
      thesisStatus: thesis?.status || null,
      committeeDecision: thesis?.passed === true ? 'اجتاز مناقشة/بحث التخرج' : thesis?.passed === false ? 'لم يجتز بعد' : thesis ? 'قيد المراجعة أو بانتظار قرار اللجنة' : 'لا يوجد بحث تخرج مسجل',
    },
    unitExams: unitAttempts.map((a) => ({
      title: a.exam.title,
      unitTitle: a.exam.unit.title,
      unitOrder: a.exam.unit.order,
      score: a.score,
      passed: a.passed,
      status: a.status,
      passScore: a.exam.passScore,
      submittedAt: toIso(a.submittedAt),
    })),
    comprehensiveExams: programAttempts.map((a) => ({
      title: a.exam.title,
      semester: a.exam.semester,
      score: a.finalScore ?? a.score,
      rawScore: a.score,
      passed: a.passed,
      status: a.status,
      passScore: a.exam.passScore,
      totalPoints: a.exam.totalPoints,
      submittedAt: toIso(a.submittedAt),
    })),
    assignments: assignments.map((a) => ({
      title: a.assignment.title,
      semester: a.assignment.semester,
      type: a.assignment.type,
      score: a.score,
      maxPoints: a.assignment.points,
      weight: a.assignment.weight,
      status: a.status,
      submittedAt: toIso(a.submittedAt),
      gradedAt: toIso(a.gradedAt),
    })),
    thesis: thesis ? {
      title: thesis.title,
      status: thesis.status,
      defenseStatus: thesis.defenseStatus,
      score: thesis.resultScore,
      passed: thesis.passed,
      defenseDate: toIso(thesis.defenseDate),
      completedAt: toIso(thesis.defenseCompletedAt),
      reviewedAt: toIso(thesis.reviewedAt),
      committee: thesis.committee,
      recommendation: thesis.aiRecommendation,
    } : null,
  }
}

async function buildCertificateAcademicProfile(binding:CertificateProgramBinding) {
  const program = binding.ok&&binding.programId
    ? await db.program.findUnique({
        where: { id: binding.programId },
        select: {
          titleAr: true, titleEn: true, description: true, category: true, hours: true, admissionRules: true,
          units: { orderBy: { order: 'asc' }, select: { order: true, title: true } },
          books: { where: visibleStudyBooks(), orderBy: { createdAt: 'asc' }, select: { title: true, titleEn: true, semester: true } },
          assignments: { where: { status: 'PUBLISHED' }, orderBy: [{ semester: 'asc' }, { createdAt: 'asc' }], select: { title: true, semester: true, points: true, status: true } },
          programExams: { orderBy: [{ semester: 'asc' }, { createdAt: 'desc' }], select: { title: true, semester: true, status: true, _count: { select: { questions: true } } } },
          _count: { select: { units: true } },
        },
      }).catch(() => null)
    : null
  if (!program) return null
  return buildAcademicProgramProfile({
    titleAr: program.titleAr,
    titleEn: program.titleEn,
    description: program.description,
    category: program.category,
    hours: program.hours,
    unitsCount: program._count.units,
    units: program.units,
    books: program.books,
    assignments: program.assignments,
    exams: program.programExams.map((e) => ({ title: e.title, semester: e.semester, status: e.status, questionCount: e._count.questions })),
    academicProfile: academicProfileFromRules(program.admissionRules),
  })
}

async function resolveCertificateOwnerContact(cert: { userId?: string | null; admissionId?: string | null; enrollmentId?: string | null; agentId?: string | null; program?: string | null }) {
  const contacts: Array<{ email?: string | null; phone?: string | null }> = []
  const relatedUserIds = new Set<string>()

  const pushContact = (contact?: { email?: string | null; phone?: string | null } | null) => {
    if (contact) contacts.push({ email: contact.email, phone: contact.phone })
  }
  const pushAdmission = (admission?: { email?: string | null; phone?: string | null; userId?: string | null; user?: { email?: string | null; phone?: string | null } | null } | null) => {
    if (!admission) return
    pushContact({ email: admission.email, phone: admission.phone })
    pushContact(admission.user)
    if (admission.userId) relatedUserIds.add(admission.userId)
  }

  if (cert.admissionId) {
    const admission = await db.admissionApplication.findUnique({
      where: { id: cert.admissionId },
      select: { email: true, phone: true, userId: true, user: { select: { email: true, phone: true } } },
    }).catch(() => null)
    pushAdmission(admission)
  }

  if (cert.enrollmentId) {
    const enrollment = await db.enrollment.findUnique({
      where: { id: cert.enrollmentId },
      select: { userId: true, user: { select: { email: true, phone: true } } },
    }).catch(() => null)
    if (enrollment?.userId) relatedUserIds.add(enrollment.userId)
    pushContact(enrollment?.user)
  }

  if (cert.userId) {
    relatedUserIds.add(cert.userId)
    const user = await db.user.findUnique({
      where: { id: cert.userId },
      select: { email: true, phone: true },
    }).catch(() => null)
    pushContact(user)
  }

  if (cert.agentId) {
    const agent = await db.agentApplication.findUnique({
      where: { id: cert.agentId },
      select: { email: true, phone: true, userId: true, user: { select: { email: true, phone: true } } },
    }).catch(() => null)
    pushContact({ email: agent?.email, phone: agent?.phone })
    pushContact(agent?.user)
    if (agent?.userId) relatedUserIds.add(agent.userId)
  }

  const admissionStore = (db as any).admissionApplication
  if (relatedUserIds.size > 0 && typeof admissionStore?.findMany === 'function') {
    const linkedAdmissions = await admissionStore.findMany({
      where: { userId: { in: Array.from(relatedUserIds) } },
      select: { email: true, phone: true, userId: true, user: { select: { email: true, phone: true } } },
    }).catch(() => [])
    for (const admission of linkedAdmissions) pushAdmission(admission)
  }

  return contacts.filter((c) => normalizeEmail(c.email) || phoneLast4(c.phone).length === 4)
}

async function certificateOwnerMatches(cert: { type?:string|null;legacy?:boolean|null;serial?:string|null;userId?: string | null; admissionId?: string | null; enrollmentId?: string | null; agentId?: string | null; program?: string | null }, email: string, last4: string) {
  const normalizedEmail = normalizeEmail(email)
  const normalizedLast4 = normalizeDigits(last4).slice(-4)
  if (!normalizedEmail || normalizedLast4.length !== 4) return false
  if(cert.type==='PROGRAM_COMPLETION'&&!(await resolveCertificateProgramBinding(cert,{allowSerialFallback:false})).ok)return false
  // Agency contact details do not authenticate a programme certificate.
  const contacts = hasAgencyApplication(cert)
    ? await readAgencyCertificateOwner(cert).then(agent=>agent?[agent, ...(agent.user?[agent.user]:[])]:[])
    : cert.type==='AGENCY'
      // Historical agency award without an application: only an explicit
      // direct owner is evidence, not an unrelated academic admission.
      ? cert.userId?await db.user.findUnique({where:{id:cert.userId},select:{email:true,phone:true}}).then(user=>user?[user]:[]):[]
      : await resolveCertificateOwnerContact(cert.type==='PROGRAM_COMPLETION'?{...cert,agentId:null}:cert)
  const linkedEmails = new Set(contacts.map((contact) => normalizeEmail(contact.email)).filter(Boolean))
  const linkedPhoneLast4 = new Set(contacts.map((contact) => phoneLast4(contact.phone)).filter((value) => value.length === 4))
  return linkedEmails.has(normalizedEmail) && linkedPhoneLast4.has(normalizedLast4)
}

async function buildVerifyPayload(cert: any, verificationMode: 'QR_TOKEN' | 'SERIAL', includeDetails: boolean) {
  const eligibility = await evaluateCertificateRecordEligibility(cert)
  const researcherProfile = cert.type === 'ACADEMIC_RESEARCHER' && cert.id
    ? await db.academicResearcherProfile.findUnique({
        where: { certificateId: cert.id },
        select: { slug: true, status: true, expiresAt: true, revokedAt: true, deletedAt: true, specialization: true, titleAr: true },
      }).catch(() => null)
    : null
  const revokedAt = toIso(cert.revokedAt)
  // The profile clock decides a researcher certificate: the cron mirrors
  // expiry into Certificate.valid=false (no revokedAt), and that must read
  // expired here, never revoked, and valid again after a renewal.
  const researcherState = researcherCertificateState(cert, researcherProfile)
  const isRevoked = researcherState ? researcherState === 'REVOKED' : !cert.valid || !!revokedAt
  const isExpired = researcherState === 'EXPIRED'
  const effectiveValid = !isRevoked && !isExpired && eligibility.ok
  const binding=includeDetails&&effectiveValid&&cert.type!=='AGENCY'?await resolveCertificateProgramBinding(cert):null
  const academicProfile=binding?await buildCertificateAcademicProfile(binding):null
  const academicRecord=binding?await buildCertificateAcademicRecord(binding):null
  return {
    valid: effectiveValid,
    verificationMode,
    detailsUnlocked: includeDetails,
    certificate: {
      serial: cert.serial,
      legacySerial: cert.legacySerial || null,
      qrToken: includeDetails ? cert.qrToken : null,
      type: cert.type,
      holderName: cert.holderName,
      holderNameEn: cert.holderNameEn || null,
      program: cert.program,
      programEn: cert.programEn || null,
      grade: includeDetails ? (eligibility.gradeLabel || cert.grade) : null,
      gradeEn: includeDetails ? (cert.gradeEn || null) : null,
      country: cert.country,
      issuedAt: cert.issuedAt,
      expiresAt: researcherProfile ? toIso(researcherProfile.expiresAt) : null,
      researcherSlug: effectiveValid && researcherProfile?.slug ? researcherProfile.slug : null,
      valid: effectiveValid,
      revokedAt,
      revokedReason: includeDetails || isRevoked ? cert.revokedReason || null : null,
      statusLabel: isRevoked
        ? `ملغاة${revokedAt ? ` بتاريخ ${revokedAt.slice(0, 10)}` : ''}`
        : isExpired
          ? `منتهية الصلاحية (${toIso(researcherProfile?.expiresAt)?.slice(0, 10) || ''})`
          : effectiveValid ? 'سارية' : 'موقوفة',
      detailsAvailable: true,
      academicProfile,
      academicRecord,
      eligibility: includeDetails ? eligibility : null,
      verificationUrl: includeDetails ? certificateVerificationUrl(cert) : null,
      credentialUrl: includeDetails ? certificateCredentialUrl(cert) : null,
    },
    message: isRevoked
      ? `الشهادة ملغاة${revokedAt ? ` بتاريخ ${revokedAt.slice(0, 10)}` : ''}${cert.revokedReason ? ` — السبب: ${cert.revokedReason}` : ''}`
      : isExpired
        ? `انتهت صلاحية الاعتماد السنوي بتاريخ ${toIso(researcherProfile?.expiresAt)?.slice(0, 10) || ''} — يتطلب التجديد لدى الإدارة.`
        : effectiveValid
          ? includeDetails
            ? 'تم التحقق من بيانات صاحب الشهادة وعرض التفاصيل الأكاديمية الكاملة.'
            : 'شهادة صحيحة ومسجلة رسمياً. تظهر هنا بيانات التحقق العامة فقط؛ يمكن لصاحب الشهادة فتح التفاصيل بإدخال البريد المسجل وآخر 4 أرقام من الهاتف.'
          : 'الشهادة موجودة لكنها موقوفة أو لم تعد مستوفية لشروط الإصدار الأكاديمية — يرجى التواصل مع الإدارة',
  }
}

async function findCertificateForVerify(serial?: string | null, token?: string | null) {
  if (token) return db.certificate.findFirst({ where: { qrToken: token } })
  if (serial) return db.certificate.findFirst({ where: { OR: [{ serial }, { legacySerial: serial }] } })
  return null
}

// GET /api/certificates/verify?serial=AACT-C-2026-00001 — تحقق عام مختصر من صحة الشهادة
export async function GET(req: NextRequest) {
  try {
    const serial = req.nextUrl.searchParams.get('serial')?.trim()
    const token = req.nextUrl.searchParams.get('token')?.trim()
    const byToken = !!token
    if (!serial && !token) {
      return NextResponse.json({ error: 'يرجى إدخال رقم الشهادة أو مسح رمز QR' }, { status: 400 })
    }

    const verifyLimit = await enforceDatabaseApiRateLimit(
      req,
      'certificates:verify',
      byToken ? 30 : 20,
      10 * 60 * 1000,
      byToken ? `token:${token}` : `serial:${serial}`
    )
    if (verifyLimit) return verifyLimit

    const cert = await findCertificateForVerify(serial, token)
    if (!cert) {
      return NextResponse.json({ valid: false, message: byToken ? 'رابط QR غير صحيح أو لم تعد الشهادة متاحة للتحقق' : 'لا توجد شهادة بهذا الرقم — تأكد من الرقم أو تواصل مع الإدارة' })
    }

    const binding=await captureCertificateBinding(cert)
    const payload=await buildVerifyPayload(cert, byToken ? 'QR_TOKEN' : 'SERIAL', false)
    if(!await certificateSnapshotCurrent(cert,binding))return NextResponse.json({error:'تغيرت حالة الشهادة. أعد التحقق.'},{status:503,headers:{'Cache-Control':'no-store'}})
    return NextResponse.json(payload)
  } catch (e) {
    console.error('certificates verify error:', e)
    return NextResponse.json({ error: 'تعذر التحقق من الشهادة' }, { status: 500 })
  }
}

// POST /api/certificates/verify — فتح التفاصيل الخاصة بعد مطابقة البريد + آخر 4 أرقام من الهاتف
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    const serial = String(body?.serial || '').trim()
    const token = String(body?.token || '').trim()
    const email = normalizeEmail(body?.email)
    const phone4 = normalizeDigits(body?.phoneLast4 || body?.phone || '').slice(-4)
    const byToken = !!token

    if (!serial && !token) {
      return NextResponse.json({ error: 'يرجى إدخال رقم الشهادة أو رمز QR' }, { status: 400 })
    }
    if (!email || phone4.length !== 4) {
      return NextResponse.json({ error: 'أدخل البريد الإلكتروني المسجل وآخر 4 أرقام من رقم الهاتف المسجل' }, { status: 400 })
    }

    const subject = `${byToken ? `token:${token}` : `serial:${serial}`}:${email}:${phone4}`
    const detailsLimit = await enforceDatabaseApiRateLimit(req, 'certificates:verify-details', 5, 15 * 60 * 1000, subject)
    if (detailsLimit) return detailsLimit

    const cert = await findCertificateForVerify(serial, token)
    if (!cert) {
      return NextResponse.json({ valid: false, message: byToken ? 'رابط QR غير صحيح أو لم تعد الشهادة متاحة للتحقق' : 'لا توجد شهادة بهذا الرقم — تأكد من الرقم أو تواصل مع الإدارة' })
    }

    const binding=await captureCertificateBinding(cert)
    const matched = await certificateOwnerMatches(cert, email, phone4)
    if (!matched) {
      return NextResponse.json({ error: 'تعذر التحقق من بيانات صاحب الشهادة' }, { status: 403 })
    }

    const payload=await buildVerifyPayload(cert, byToken ? 'QR_TOKEN' : 'SERIAL', true)
    if(!await certificateSnapshotCurrent(cert,binding)||!await certificateOwnerMatches(cert,email,phone4)||!await certificateSnapshotCurrent(cert,binding))return NextResponse.json({error:'تغيرت حالة الشهادة. أعد التحقق.'},{status:503,headers:{'Cache-Control':'no-store'}})
    return NextResponse.json(payload)
  } catch (e) {
    console.error('certificates verify details error:', e)
    return NextResponse.json({ error: 'تعذر فتح تفاصيل الشهادة' }, { status: 500 })
  }
}

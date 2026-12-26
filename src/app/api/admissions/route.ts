import { randomBytes } from 'crypto'
import { isDeepStrictEqual } from 'node:util'
import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { ACADEMY_INFO, ADMISSION_FEES } from '@/lib/academyData'
import { getSettingNum, nextInvoiceNo } from '@/lib/settings'
import { notify, audit } from '@/lib/notify'
import { emailAdminNewAdmissionRequest, emailAdmissionSubmitted, emailServiceRequestSubmitted } from '@/lib/mailer'
import { getStorageDownloadPathForKey, storageErrorMessage, storeFileBuffer, deleteStoredFile } from '@/lib/storage'
import { clientIpFromHeaders, enforceApiRateLimit } from '@/lib/rate-limit'
import { buildServiceAdmissionDefaults, getServiceFlow, isCertificateEquivalencyFlow } from '@/lib/service-flows'
import { parseAdmissionRules, REQUIRED_ADMISSION_DOCS, resolveAdmissionRequiredDocuments } from '@/lib/admission-required-documents'
import { resolveRules } from '@/lib/admission-ai'
import { deriveServiceWorkflowState } from '@/lib/service-workflows'
import { createAdmissionUploadToken } from '@/lib/admission-upload-token'
import { normalizePhone, isSupportedCountry, validateApplicantFullName, validateBirthDateForMinAge, validateNationalIdOrPassport, validatePhone } from '@/lib/admission-validation'
import { inferTotalTuition, roundMoney, tuitionPaidTotal } from '@/lib/tuition-installments'
import { resolveProgramAdmissionDocumentRequirements } from '@/lib/admission-document-requirements'
import { extractAdmissionDocumentReplacement } from '@/lib/admission-document-replacement'
import { repairVerifiedStudentRecordOwnership, studentAdmissionOwnershipWhere, studentOwnsAdmission } from '@/lib/student-record-ownership'
import { admissionUploadSessionAllowed, isInitialAdmissionUpload, pendingAdmissionUploadDocuments } from '@/lib/admission-upload-recovery'
import { validateAdmissionFileSignature } from '@/lib/file-signature'
import { dollarsToCents } from '@/lib/money'
import { withTimedResponse, withTiming } from '@/lib/timing'
import { DEFERRED_STUDY_NOTICE } from '@/lib/learning-publication-policy'
import { isHumanLecturerAdmission, parseStudentStudyMode, STUDENT_STUDY_MODES, studyModeLabelAr } from '@/lib/study-mode-choice'
import { cohortRefundBlockedUsers, paidRefundClaimPaymentIds, projectWithoutPaidRefundClaims } from '@/lib/learning-cohort-refund-claims'
import { eligibleAiSelfStudyAdmissions } from '@/lib/learning-waiting-registration'
import { ACADEMIC_RESEARCHER_SLUG, extractResearcherRejectionReason, isAcademicResearchIntakeOpen } from '@/lib/academic-research'

// المستندات الرسمية الإلزامية وفق دليل إجراءات وشروط الالتحاق.
// المصدر التنفيذي المشترك مع ApplyView موجود في src/lib/admission-required-documents.ts.
const REQUIRED_DOCS = REQUIRED_ADMISSION_DOCS

const MAX_FILE_SIZE = 4 * 1024 * 1024 // 4MB لكل ملف
const ALLOWED_MIME = [
  'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'text/plain', 'text/csv', 'application/csv',
]

const OPEN_APPLICATION_STATUSES = [
  'UPLOADING_DOCUMENTS',
  'STAGED', // Legacy initial-upload records must converge on the existing request.
  'AWAITING_FEE',
  'UNDER_REVIEW',
  'DOCUMENTS_NEED_REPLACEMENT',
  'AWAITING_TUITION',
  'SUPERVISOR_ASSIGNED',
  'THESIS',
  'SCHEDULED',
  'RESULT_APPROVED',
  'PENDING',
]

type UploadedAdmissionFile = {
  docType: string
  fileName: string
  mimeType: string
  size: number
  data: string | null
  storageProvider: string | null
  storageKey: string | null
  fileUrl: string | null
}

// آلة الحالات الرسمية (بالترتيب الصحيح وفق الدليل):
// 1) تقديم الطلب ببيانات كاملة + المستندات + الإقرار
// 2) سداد رسوم التقديم وحجز المقعد 30$ (غير مستردة) للبرامج الدراسية
// 3) الملف يذهب للإدارة للدراسة وتعيين مشرف أو متابعة خدمة مهنية
// 4) بعد موافقة الإدارة: يسدد الطالب الرسوم الدراسية كاملة للدخول للبرنامج
const STATUS_LABEL: Record<string, string> = {
  AWAITING_FEE: 'بانتظار سداد رسوم التقديم (30$)',
  UNDER_REVIEW: 'قيد دراسة الإدارة',
  DOCUMENTS_NEED_REPLACEMENT: 'مطلوب استبدال مستندات',
  AWAITING_TUITION: 'مقبول — بانتظار سداد الرسوم الدراسية',
  SUPERVISOR_ASSIGNED: 'تم تعيين مشرف',
  THESIS: 'التسجيل النهائي — قيد إعداد بحث التخرج',
  SCHEDULED: 'مجدول للمناقشة',
  RESULT_APPROVED: 'تم اعتماد النتيجة',
  CERTIFIED: 'تم إصدار الشهادة',
  REJECTED: 'غير مقبول',
  UPLOADING_DOCUMENTS: 'جاري رفع المستندات',
  STAGED: 'جاري رفع المستندات',
  ABANDONED: 'طلب غير مكتمل',
  PENDING: 'تم التقديم',
}

function normalizeDocType(key: string) {
  return key.replace(/^doc_/, '').toUpperCase().slice(0, 40)
}

function jsonError(message: string, status = 400) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

function validEmail(value?: string | null) {
  const email = String(value || '').trim().toLowerCase()
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : ''
}

function digitsOnly(value?: string | null) {
  return String(value || '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/\D/g, '')
}

function strongAdmissionReference() {
  // 128-bit random suffix. نحافظ على بادئة AACT-2026 حتى تبقى الأكواد مفهومة للطالب والإدارة.
  return `AACT-2026-${randomBytes(16).toString('hex').toUpperCase()}`
}

function uploadTokenSecretMissingInProduction() {
  const isProductionRuntime = process.env.VERCEL_ENV === 'production' || (!process.env.VERCEL_ENV && process.env.NODE_ENV === 'production' && !process.env.CI && !process.env.GITHUB_ACTIONS)
  if (!isProductionRuntime) return false
  return !process.env.AACT_UPLOAD_TOKEN_SECRET?.trim() && !process.env.AUTH_SECRET?.trim() && !process.env.NEXTAUTH_SECRET?.trim()
}

function trackingVerifierMatches(app: { email?: string | null; phone?: string | null }, emailInput?: string | null, phoneLast4Input?: string | null) {
  const email = validEmail(emailInput)
  const submittedLast4 = digitsOnly(phoneLast4Input).slice(-4)
  const appPhoneLast4 = digitsOnly(app.phone).slice(-4)
  if (!email || submittedLast4.length !== 4 || appPhoneLast4.length !== 4) return false
  return email === String(app.email || '').trim().toLowerCase() && submittedLast4 === appPhoneLast4
}

async function adminAdmissionEmailRecipients() {
  const adminUsers = await withTiming('db_admissions_admin_email_recipients', () => db.user.findMany({
    where: { role: 'ADMIN' },
    select: { email: true },
    take: 20,
  }).catch(() => []))
  const candidates = [
    ...adminUsers.map((u) => u.email),
    process.env.ADMIN_EMAIL,
    process.env.E2E_ADMIN_EMAIL,
    ACADEMY_INFO.email,
  ]
  return Array.from(new Set(candidates.map(validEmail).filter(Boolean)))
}

async function readAdmissionPayload(req: NextRequest, files: UploadedAdmissionFile[]) {
  const ct = req.headers.get('content-type') || ''
  let fields: Record<string, string> = {}

  if (ct.includes('multipart/form-data')) {
    const form = await req.formData()
    for (const [k, v] of form.entries()) {
      if (typeof v === 'string') {
        fields[k] = v
      } else if (v && typeof v === 'object' && 'arrayBuffer' in (v as any)) {
        const f = v as File
        if (!f.size) continue
        const docType = normalizeDocType(k)
        if (f.size > MAX_FILE_SIZE) {
          throw jsonError(`حجم ملف «${f.name}» يتجاوز الحد الأقصى 4 ميجابايت — يرجى ضغطه أو تصغيره`)
        }
        const mime = f.type || 'application/octet-stream'
        const nameOk = /\.(jpe?g|png|webp|heic|heif|pdf|doc|docx|xlsx|xls|txt|csv)$/i.test(f.name)
        if (!ALLOWED_MIME.includes(mime) && !nameOk) {
          throw jsonError(`صيغة ملف «${f.name}» غير مدعومة — المسموح: صور JPG/PNG/WebP/HEIC أو PDF أو Word DOC/DOCX أو Excel XLSX أو TXT/CSV`)
        }

        const buf = Buffer.from(await f.arrayBuffer())
        const signature = validateAdmissionFileSignature({ buffer: buf, fileName: f.name, mimeType: mime })
        if (!signature.ok) {
          throw jsonError(`تم رفض ملف «${f.name}»: ${signature.error}`)
        }

        let stored
        try {
          stored = await storeFileBuffer({
            buffer: buf,
            fileName: f.name,
            mimeType: signature.mimeType,
            namespace: `admissions/${docType.toLowerCase()}`,
          })
        } catch (error) {
          throw jsonError(storageErrorMessage(error), 500)
        }

        files.push({
          docType,
          fileName: f.name.slice(0, 180),
          mimeType: stored.mimeType || signature.mimeType,
          size: stored.size || f.size,
          data: null,
          storageProvider: stored.provider,
          storageKey: stored.key,
          fileUrl: stored.url,
        })
      }
    }
  } else {
    fields = await req.json()
  }

  return { fields, files }
}

function uniqueAdmissionFiles(files: UploadedAdmissionFile[]) {
  const seen = new Set<string>()
  return files.filter((f) => {
    if (!f.docType || seen.has(f.docType)) return false
    seen.add(f.docType)
    return true
  })
}

async function cleanupUnlinkedAdmissionFiles(files: UploadedAdmissionFile[]) {
  const keys = new Set(files.map((file) => file.storageKey).filter((key): key is string => !!key))
  for (const key of keys) {
    try {
      const linked = await db.admissionDocument.findFirst({ where: { storageKey: key }, select: { id: true } })
      if (linked) continue
      if (await deleteStoredFile(key)) continue
      await audit(null, 'ADMISSION_UPLOAD_CLEANUP_PENDING', 'AdmissionDocument', key, 'Unlinked upload could not be removed')
      console.error('Admission upload requires cleanup', key)
    } catch (error) {
      // An ambiguous transaction response may have committed. Never remove
      // uploaded bytes when the reference lookup itself is unavailable.
      console.error('Admission upload requires reference verification', key, error)
    }
  }
}

function serializeExistingInvoice(payment: any) {
  return payment ? {
    invoiceNo: payment.invoiceNo,
    amount: payment.amount,
    purpose: payment.purpose,
    description: payment.description,
  } : null
}

async function withApplicationFeeRetry<T>(work: () => Promise<T>): Promise<T> {
  let lastError: any = null
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      // A uniqueness or serialization conflict aborts the transaction.
      // Retry the whole admission + invoice operation, not a single statement.
      return await work()
    } catch (error: any) {
      lastError = error
      if (!['P2002', 'P2034'].includes(error?.code) || attempt === 5) throw error
    }
  }
  throw lastError || new Error('INVOICE_CREATE_FAILED')
}

// POST /api/admissions — تقديم طلب التحاق أو طلب خدمة مهنية (multipart/form-data)
export async function POST(req: NextRequest) {
  return withTimedResponse(async () => {
  const uploadedFiles: UploadedAdmissionFile[] = []
  try {
    const submitLimit = enforceApiRateLimit(req, 'admissions:submit', 8, 60 * 60 * 1000, clientIpFromHeaders(req.headers))
    if (submitLimit) return submitLimit

    const { fields, files } = await readAdmissionPayload(req, uploadedFiles)
    const {
      fullName, fullNameEn, email, phone, country, nationalId, birthDate, address,
      education, program, programId, specializationProgramId, notes, acknowledged,
    } = fields
    const stagedUpload = fields.stagedUpload === 'true' || fields.stagedUpload === '1'

    // ===== الخطوة 1: بيانات أساسية إلزامية =====
    if (!fullName?.trim() || !email?.trim() || !phone?.trim() || !country?.trim() || !program?.trim()) {
      return NextResponse.json(
        { error: 'يرجى إكمال جميع حقول البيانات الإلزامية (الاسم، البريد، الهاتف، الدولة، البرنامج أو الخدمة)' },
        { status: 400 }
      )
    }
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
    if (!emailRe.test(email.trim())) {
      return NextResponse.json({ error: 'صيغة البريد الإلكتروني غير صحيحة' }, { status: 400 })
    }
    const nameError = validateApplicantFullName(fullName, 3)
    if (nameError) return NextResponse.json({ error: nameError }, { status: 400 })
    const normalizedFullNameEn = String(fullNameEn || '').trim().replace(/\s+/g, ' ')
    if (normalizedFullNameEn && !/^[A-Za-z .'-]+$/.test(normalizedFullNameEn)) {
      return NextResponse.json({ error: "الاسم بالإنجليزي يجب أن يحتوي على حروف لاتينية ومسافات و . - ' فقط" }, { status: 400 })
    }
    const phoneError = validatePhone(phone)
    if (phoneError) return NextResponse.json({ error: phoneError }, { status: 400 })
    if (!isSupportedCountry(country)) {
      return NextResponse.json({ error: 'يرجى اختيار الدولة من القائمة المعتمدة بدلاً من كتابتها يدوياً.' }, { status: 400 })
    }
    // المؤهل يُحفظ كما أُرسل سابقاً دون فحص، رغم أنه يغذي طبقة الرسوم الاحتياطية ومرتبة
    // الذكاء (EDU_RANK)؛ نتحقق منه ضد القيم الرسمية نفسها المعروضة بنموذج التقديم.
    const EDUCATION_VALUES = ['HIGH_SCHOOL', 'BACHELOR', 'MASTER', 'PHD', 'OTHER', 'NONE']
    const educationValue = String(education || 'OTHER').trim().toUpperCase()
    if (!EDUCATION_VALUES.includes(educationValue)) {
      return NextResponse.json({ error: 'قيمة المؤهل التعليمي غير صالحة — يرجى اختيار المؤهل من القائمة.' }, { status: 400 })
    }

    // البحث عن البرنامج/الخدمة قبل فحص الهوية والمستندات حتى نفرق بين طلب الدراسة وطلب الخدمة المهنية.
    // لا نستخدم contains هنا؛ المطابقة الجزئية قد تربط الطلب بأول برنامج يشترك بجزء من الاسم.
    const requestedProgramTitle = program.trim().split(' — ')[0].trim()
    const programRec = await withTiming('db_admissions_program_lookup', () => programId
      ? db.program.findFirst({ where: { id: programId, active: true }, include:{learningPlan:{select:{deferredEnrollmentEnabled:true}}} })
      : db.program.findFirst({ where: { titleAr: requestedProgramTitle, active: true }, include:{learningPlan:{select:{deferredEnrollmentEnabled:true}}} }))
    if (!programRec) {
      return NextResponse.json({ error: 'البرنامج أو الخدمة المحددة غير موجودة أو غير متاحة حالياً. يرجى العودة إلى قائمة البرامج واختيارها من جديد.' }, { status: 400 })
    }
    if (programRec.slug === ACADEMIC_RESEARCHER_SLUG && !isAcademicResearchIntakeOpen(programRec)) {
      return NextResponse.json({ error: 'تقديم طلبات اعتماد الباحث الأكاديمي مغلق حتى اعتماد الإدارة للإعدادات وفتح التقديم.', code: 'RESEARCH_INTAKE_CLOSED' }, { status: 403 })
    }
    if (programRec.registrationStatus !== 'OPEN') {
      return NextResponse.json({ error: 'التسجيل في هذا البرنامج غير مفتوح حالياً. يرجى اختيار برنامج آخر أو متابعة الإعلانات الرسمية عند إعادة فتح التسجيل.', code: 'REGISTRATION_CLOSED' }, { status: 403 })
    }
    if (stagedUpload && uploadTokenSecretMissingInProduction()) {
      return NextResponse.json({ error: 'إعداد رفع ملفات القبول غير مكتمل في بيئة الإنتاج. يرجى ضبط AACT_UPLOAD_TOKEN_SECRET قبل إنشاء أي طلب.' }, { status: 500 })
    }

    const serviceFlow = getServiceFlow(programRec.slug)
    const isServiceRequest = serviceFlow ? !serviceFlow.isStudyProgram : programRec?.category === 'SERVICE'
    const appFee = !isServiceRequest
      ? await withTiming('db_admissions_application_fee_setting', () => getSettingNum('FEE_APPLICATION'))
      : 0
    if (!isServiceRequest && appFee <= 0) {
      return NextResponse.json({ error: 'رسوم التقديم غير مضبوطة بقيمة صالحة أكبر من صفر.' }, { status: 500 })
    }
    const parsedAdmissionRules = parseAdmissionRules(programRec?.admissionRules)
    const programRules = parsedAdmissionRules
      ? resolveRules(programRec?.category || 'DIPLOMA', parsedAdmissionRules, !isServiceRequest)
      : (buildServiceAdmissionDefaults(serviceFlow) || resolveRules(programRec?.category || 'DIPLOMA', parsedAdmissionRules, !isServiceRequest))

    // خدمة المعادلة وحدها تطلب تخصصاً: التخصص اختيار منظم من برامج
    // الدراسة النشطة (كلها — الطلب هو ما يكشف وين في طلب، والإدارة
    // تجهز امتحان التخصص الذي يصلها طلب عليه). لا يُشترط امتحان منشور
    // وقت التقديم، ولا يُشترط أن يكون التسجيل في برنامج التخصص مفتوحاً
    // — الطالب لا يلتحق للدراسة، بل يعادل مؤهلاً سابقاً.
    const isEquivalencyService = isCertificateEquivalencyFlow(serviceFlow)
    let specializationProgram: { id: string; category: string } | null = null
    if (isEquivalencyService) {
      const specId = String(specializationProgramId || '').trim()
      if (!specId) {
        return NextResponse.json({ error: 'التخصص المطلوب للمعادلة مطلوب — اختر التخصص من القائمة' }, { status: 400 })
      }
      specializationProgram = await withTiming('db_admissions_specialization_lookup', () => db.program.findFirst({ where: { id: specId, active: true }, select: { id: true, category: true } }))
      if (!specializationProgram || specializationProgram.category === 'SERVICE') {
        return NextResponse.json({ error: 'التخصص المحدد غير موجود أو غير متاح — اختر تخصصاً دراسياً من القائمة' }, { status: 400 })
      }
    }

    if (!isServiceRequest || isEquivalencyService) {
      const nationalError = validateNationalIdOrPassport(String(nationalId || ''), country)
      if (nationalError) return NextResponse.json({ error: nationalError }, { status: 400 })
    }
    if (!isServiceRequest && programRules?.minAge) {
      const birthError = validateBirthDateForMinAge(String(birthDate || ''), Number(programRules.minAge))
      if (birthError) return NextResponse.json({ error: birthError }, { status: 400 })
    }

    // ===== الخطوة 2: المستندات الرسمية أو مرفقات الخدمة المخصصة =====
    const uploadedTypes = new Set(files.map((f) => f.docType))
    const { requiredDocs: requiredDocList } = resolveAdmissionRequiredDocuments({
      slug: programRec.slug,
      category: programRec.category,
      admissionRules: programRules,
      isServiceRequest,
    })
    const missing = stagedUpload ? [] : requiredDocList.filter((d) => !uploadedTypes.has(d.type))
    if (missing.length > 0) {
      return NextResponse.json(
        {
          error: isServiceRequest ? 'لا يمكن تقديم طلب الخدمة: المرفقات المطلوبة لهذه الخدمة غير مكتملة' : 'لا يمكن تقديم الطلب: المستندات المطلوبة غير مكتملة. يرجى رفع جميع الوثائق التالية أولاً',
          missing: missing.map((m) => m.label),
        },
        { status: 400 }
      )
    }
    const uniqueFiles = uniqueAdmissionFiles(files)
    const rawStudyMode = typeof fields.studyModeChoice === 'string' ? fields.studyModeChoice.trim() : ''
    let studyModeChoice: 'AI_SELF_STUDY' | 'HUMAN_LECTURER' | null = null
    let legacyDeferredStudy = false
    if (!isServiceRequest) {
      if (rawStudyMode) {
        const parsedMode = parseStudentStudyMode(rawStudyMode)
        if (!parsedMode) {
          return NextResponse.json(
            { error: 'آلية الدراسة المختارة غير صالحة — يرجى اختيار الدراسة بالذكاء الاصطناعي أو الدراسة بمحاضر بشري.', code: 'INVALID_STUDY_MODE' },
            { status: 400 },
          )
        }
        studyModeChoice = parsedMode
      } else if (programRec.learningPlan?.deferredEnrollmentEnabled === true) {
        // Legacy callers omitting studyModeChoice preserve the exact prior deferred contract.
        legacyDeferredStudy = true
        if (fields.deferredStudyAcknowledged !== 'true') {
          return NextResponse.json({ error: 'يجب الموافقة على إقرار التسجيل المؤجل قبل التقديم', code: 'DEFERRED_STUDY_CONSENT_REQUIRED' }, { status: 400 })
        }
      } else {
        studyModeChoice = STUDENT_STUDY_MODES.AI_SELF_STUDY
      }
    }
    const isHumanTrackRequest = !isServiceRequest && (studyModeChoice === STUDENT_STUDY_MODES.HUMAN_LECTURER || legacyDeferredStudy)

    // ===== الخطوة 3: الإقرار الإلزامي =====
    if (acknowledged !== 'true' && acknowledged !== '1') {
      return NextResponse.json(
        { error: 'يجب الموافقة على الإقرار (صحة البيانات والالتزام بشروط الأكاديمية ورسوم التقديم غير مستردة) قبل التقديم' },
        { status: 400 }
      )
    }

    // بوابة الدخول: لا تقديم من زائر — يضغط إرسال فيُطلب منه الدخول أولاً.
    const me = await withTiming('db_admissions_current_user', () => getCurrentUser())
    if (!me) {
      return NextResponse.json(
        { error: 'نرجو تسجيل الدخول لاستكمال الطلب', code: 'LOGIN_REQUIRED' },
        { status: 401 }
      )
    }
    // حسابات الإدارة/المشرفين لا تقدم كطلاب.
    if (me.role !== 'STUDENT') {
      return NextResponse.json(
        { error: 'حساب الإدارة أو المشرف لا يقدم طلب التحاق كطالب. استخدم حساب طالب منفصل ببريد الطالب الحقيقي، ويمكن للإدارة متابعة الطالب من صفحة معاينة طالب.' },
        { status: 403 }
      )
    }
    const submittedEmail = email.trim().toLowerCase()
    if (me?.role === 'STUDENT') {
      if (!(me as any).emailVerifiedAt) {
        return NextResponse.json({ error: 'يجب تأكيد البريد الإلكتروني قبل تقديم طلب التحاق أو خدمة.' }, { status: 403 })
      }
      if (submittedEmail !== String(me.email || '').trim().toLowerCase()) {
        return NextResponse.json({ error: 'بريد الطلب يجب أن يطابق بريد حساب الطالب المؤكد. سجّل خروجاً واستخدم الحساب الصحيح إذا كان الطلب لطالب آخر.' }, { status: 400 })
      }
    }
    const owner = me ? me : await withTiming('db_admissions_user_by_email', () => db.user.findUnique({ where: { email: submittedEmail } }))
    if (owner && owner.role !== 'STUDENT') {
      return NextResponse.json(
        { error: 'البريد المدخل مرتبط بحساب إداري/غير طالب. أنشئ حساب طالب منفصل أو استخدم بريد الطالب الحقيقي قبل تقديم الطلب.' },
        { status: 400 }
      )
    }

    let birth: Date | null = null
    if (birthDate) {
      const d = new Date(birthDate)
      if (!isNaN(d.getTime())) birth = d
    }

    const selectedTitle = programRec?.titleAr || program.trim()
    const admissionState = await withTiming('db_admissions_duplicate_or_create_application', () => withApplicationFeeRetry(() => db.$transaction(async (tx) => {
      // Serialize the public admission decision with any admin update of
      // the programme. Acquire Program before the email advisory/app row
      // lock, matching finalize. FOR SHARE conflicts with ordinary UPDATE.
      const [currentProgram] = await tx.$queryRaw<Array<{
        id: string; active: boolean; slug: string; titleAr: string; category: string
        registrationStatus: string; admissionRules: unknown
      }>>`SELECT id, active, slug, "titleAr", category, "registrationStatus", "admissionRules" FROM "Program" WHERE id = ${programRec.id} FOR SHARE`
      if (!currentProgram?.active) throw NextResponse.json({ error: 'البرنامج أو الخدمة المحددة غير موجودة أو غير متاحة حالياً. يرجى العودة إلى قائمة البرامج واختيارها من جديد.' }, { status: 400 })
      if (currentProgram.slug === ACADEMIC_RESEARCHER_SLUG && !isAcademicResearchIntakeOpen(currentProgram)) {
        throw NextResponse.json({ error: 'تقديم طلبات اعتماد الباحث الأكاديمي مغلق حتى اعتماد الإدارة للإعدادات وفتح التقديم.', code: 'RESEARCH_INTAKE_CLOSED' }, { status: 403 })
      }
      if (currentProgram.registrationStatus !== 'OPEN') {
        throw NextResponse.json({ error: 'التسجيل في هذا البرنامج غير مفتوح حالياً. يرجى اختيار برنامج آخر أو متابعة الإعلانات الرسمية عند إعادة فتح التسجيل.', code: 'REGISTRATION_CLOSED' }, { status: 403 })
      }
      if (currentProgram.slug !== programRec.slug || currentProgram.category !== programRec.category ||
          currentProgram.titleAr !== programRec.titleAr || !isDeepStrictEqual(currentProgram.admissionRules, programRec.admissionRules)) {
        throw NextResponse.json({ error: 'تغيّرت بيانات البرنامج أثناء إعداد الطلب. حدّث صفحة التسجيل وراجع الشروط قبل إعادة التقديم.', code: 'ADMISSION_PROGRAM_CHANGED' }, { status: 409 })
      }
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${submittedEmail} || ':' || ${programRec.id}))`
      const duplicateOpen = await tx.admissionApplication.findFirst({
        where: {
          programId: programRec.id,
          status: { in: OPEN_APPLICATION_STATUSES },
          OR: [
            ...(owner?.id ? [{ userId: owner.id }] : []),
            { email: submittedEmail },
          ],
        },
        orderBy: { createdAt: 'desc' },
        include: {
          payments: {
            where: { status: { not: 'PAID' } },
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { invoiceNo: true, amount: true, purpose: true, description: true },
          },
        },
      })
      if (duplicateOpen) {
        const tokenExpiredAt = new Date(duplicateOpen.createdAt).getTime() + 24 * 60 * 60 * 1000
        if (duplicateOpen.status === 'UPLOADING_DOCUMENTS' && !duplicateOpen.userId && tokenExpiredAt < Date.now()) {
          await tx.admissionApplication.updateMany({
            where: { id: duplicateOpen.id, userId: null, status: 'UPLOADING_DOCUMENTS' },
            data: { status: 'ABANDONED' },
          })
        } else {
          if (duplicateOpen.status === 'AWAITING_FEE' && !isServiceRequest) {
            // Repair requests left without a fee by older versions. Share the
            // admission row lock with /finalize so concurrent retries converge.
            await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id = ${duplicateOpen.id} FOR UPDATE`
            const existingFee = await tx.payment.findFirst({
              where: { admissionId: duplicateOpen.id, purpose: 'APPLICATION_FEE' },
            })
            const fee = existingFee || await tx.payment.create({ data: {
              admissionId: duplicateOpen.id,
              userId: duplicateOpen.userId || owner?.id || null,
              invoiceNo: await nextInvoiceNo(tx),
              purpose: 'APPLICATION_FEE',
              description: `رسوم التقديم وحجز المقعد (غير مستردة) — ${duplicateOpen.program}`,
              amount: appFee,
              amountCents: dollarsToCents(appFee),
              payerName: duplicateOpen.fullName,
              payerEmail: duplicateOpen.email,
              payerCountry: duplicateOpen.country,
            } })
            duplicateOpen.payments = [fee]
          }
          return { duplicateOpen, app: null, feeInvoice: null }
        }
      }

      // A rejected researcher application is not silently replaced by a
      // blank new one: under the same email/program lock, the latest real
      // application decides. If it is REJECTED, a completion statement is
      // mandatory and the server itself stamps the rejected reference/id
      // into the new record (no schema column exists, and the admin tab
      // already shows notes). Other programs never reach this branch.
      let researcherResubmissionNote: string | null = null
      if (programRec.slug === ACADEMIC_RESEARCHER_SLUG) {
        const latest = await tx.admissionApplication.findFirst({
          where: {
            programId: programRec.id,
            status: { not: 'ABANDONED' },
            OR: [...(owner?.id ? [{ userId: owner.id }] : []), { email: submittedEmail }],
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: { id: true, reference: true, status: true },
        })
        if (latest?.status === 'REJECTED') {
          const statement = String(fields.completionStatement || '').trim().slice(0, 2000)
          if (statement.length < 20) {
            throw NextResponse.json({
              error: 'طلبك السابق للباحث الأكاديمي مرفوض؛ اكتب بيان استكمال (20 حرفاً على الأقل) يوضح ما استكملته أو عدّلته بناءً على سبب الرفض قبل إعادة التقديم.',
              code: 'RESEARCHER_RESUBMISSION_STATEMENT_REQUIRED',
              rejectedReference: latest.reference,
            }, { status: 400 })
          }
          researcherResubmissionNote = `[إعادة تقديم طلب باحث مرفوض] الطلب المرفوض: ${latest.reference} (${latest.id})\nبيان الاستكمال: ${statement}`
        }
      }

      if (legacyDeferredStudy) {
        // The plan switch uses a serializable transaction that checks for
        // pending consents. Read it in this same serializable write so a
        // concurrent switch cannot commit alongside a newly signed request.
        const currentPlan = await tx.programLearningPlan.findUnique({
          where: { programId: programRec.id },
          select: { deferredEnrollmentEnabled: true },
        })
        if (currentPlan?.deferredEnrollmentEnabled !== true) {
          throw NextResponse.json({
            error: 'تغيّر خيار بدء الدراسة. حدّث صفحة التسجيل وراجع الشروط قبل إعادة التقديم.',
            code: 'DEFERRED_STUDY_TERMS_CHANGED',
          }, { status: 409 })
        }
      }

      let reference = ''
      for (let i = 0; i < 5; i++) {
        reference = strongAdmissionReference()
        const exists = await tx.admissionApplication.findUnique({ where: { reference } })
        if (!exists) break
      }

      const app = await tx.admissionApplication.create({
        data: {
          reference,
          fullName: fullName.trim(),
          fullNameEn: normalizedFullNameEn || null,
          email: submittedEmail,
          phone: normalizePhone(phone),
          country: country.trim(),
          nationalId: String(nationalId || '').trim() ? String(nationalId).trim().slice(0, 40) : null,
          birthDate: birth,
          address: address?.trim().slice(0, 300) || null,
          education: educationValue,
          program: selectedTitle,
          programId: programRec?.id || null,
          deferredStudyProgramId: isHumanTrackRequest ? programRec.id : null,
          studyModeChoice: isServiceRequest ? null : studyModeChoice,
          initialStudyModeChoice: isServiceRequest ? null : studyModeChoice,
          specializationProgramId: specializationProgram?.id || null,
          documents: JSON.stringify(uniqueFiles.map((f) => f.docType)),
          notes: [notes?.trim() ? String(notes).slice(0, 2000) : null, researcherResubmissionNote].filter(Boolean).join('\n') || null,
          acknowledged: true,
          acknowledgedAt: new Date(),
          userId: owner?.id || null,
          status: stagedUpload ? 'UPLOADING_DOCUMENTS' : (isServiceRequest ? 'UNDER_REVIEW' : 'AWAITING_FEE'),
          files: {
            create: uniqueFiles.map((f) => ({
              docType: f.docType,
              fileName: f.fileName,
              mimeType: f.mimeType,
              size: f.size,
              data: f.data,
              storageProvider: f.storageProvider,
              storageKey: f.storageKey,
              fileUrl: f.fileUrl,
            })),
          },
        },
      })
      if (isHumanTrackRequest) {
        await tx.auditLog.create({
          data: {
            actorId: owner?.id ?? null,
            actorName: owner?.name ?? fullName.trim(),
            action: 'DEFERRED_STUDY_ACKNOWLEDGED',
            entity: 'AdmissionApplication',
            entityId: app.id,
            details: JSON.stringify({
              programId: programRec.id,
              studyModeChoice: studyModeChoice || 'LEGACY_DEFERRED',
              notice: DEFERRED_STUDY_NOTICE,
            }),
          },
        })
      }
      // A direct study application cannot commit AWAITING_FEE without its
      // invoice. A failed write rolls back the application and attached rows.
      const feeInvoice = stagedUpload || isServiceRequest ? null : await tx.payment.create({ data: {
        admissionId: app.id,
        userId: owner?.id || null,
        invoiceNo: await nextInvoiceNo(tx),
        purpose: 'APPLICATION_FEE',
        description: `رسوم التقديم وحجز المقعد (غير مستردة) — ${selectedTitle}`,
        amount: appFee,
        amountCents: dollarsToCents(appFee),
        payerName: fullName.trim(),
        payerEmail: submittedEmail,
        payerCountry: country.trim(),
      } })
      return { duplicateOpen: null, app, feeInvoice }
    }, legacyDeferredStudy ? { isolationLevel: 'Serializable' } : undefined)))

    if (admissionState.duplicateOpen) {
      const duplicateOpen = admissionState.duplicateOpen
      const canClaimOpenRequest = Boolean(
        me?.id &&
        (me as any).emailVerifiedAt &&
        duplicateOpen.userId === null &&
        String(me.email || '').trim().toLowerCase() === submittedEmail
      )
      if (canClaimOpenRequest) {
        await db.admissionApplication.updateMany({
          where: { id: duplicateOpen.id, userId: null },
          data: { userId: me!.id },
        })
        duplicateOpen.userId = me!.id
      }
      if (!me || duplicateOpen.userId !== me.id) {
        return NextResponse.json({ existingOpen: true, message: 'لديك طلب مفتوح لهذا البرنامج — سجّل الدخول بنفس الإيميل لإكماله' })
      }
      const canResumeUpload = isInitialAdmissionUpload(duplicateOpen.status)
      return NextResponse.json({
        message: canResumeUpload ? 'أكمل رفع ملفاتك' : 'لديك طلب مفتوح لهذا البرنامج. أعدنا الطلب الحالي بدون إنشاء فاتورة جديدة.',
        reference: duplicateOpen.reference,
        applicationId: duplicateOpen.id,
        uploadToken: canResumeUpload ? createAdmissionUploadToken(duplicateOpen) : null,
        staged: canResumeUpload,
        existingOpen: true,
        status: duplicateOpen.status,
        studyModeChoice: duplicateOpen.studyModeChoice || null,
        invoice: serializeExistingInvoice(duplicateOpen.payments?.[0]),
      })
    }

    const app = admissionState.app!
    const reference = app.reference

    if (stagedUpload) {
      return NextResponse.json({
        message: 'تم إنشاء الطلب المؤقت. ارفع المستندات الآن ملفاً ملفاً ثم أكمل التقديم.',
        reference,
        applicationId: app.id,
        uploadToken: createAdmissionUploadToken(app),
        staged: true,
        studyModeChoice: app.studyModeChoice || null,
        documentsCount: uniqueFiles.length,
      })
    }

    // البرامج الدراسية لها فاتورة رسوم تقديم، أما الخدمات المهنية فتدخل مباشرة للمراجعة.
    const feeInvoice = admissionState.feeInvoice

    if (owner) {
      await withTiming('db_admissions_notify_owner', () => notify(
        owner.id,
        'ADMISSION',
        isServiceRequest ? 'تم استلام طلب الخدمة — قيد دراسة الإدارة' : 'تم استلام طلب الالتحاق — سدد رسوم التقديم (30$)',
        isServiceRequest
          ? `طلبك (${reference}) لخدمة «${selectedTitle}» وصل للإدارة مع ${uniqueFiles.length} ملف/مرفق. ستصلك تعليمات المتابعة أو التسعير أو الموعد بعد المراجعة.`
          : `طلبك (${reference}) ببرنامج «${selectedTitle}» مكتمل بالبيانات والمستندات (${uniqueFiles.length}/4) والإقرار. سدد رسوم التقديم وحجز المقعد ${appFee}$ (غير مستردة) ليُحوَّل ملفك للإدارة للدراسة ويعطيك إشعار القبول.`,
        'apply'
      ))
    }

    // إشعار بريدي بكود التتبع وخطوات ما بعد التقديم للبرامج الدراسية؛ الخدمات تُراجع أولاً لتحديد المتطلبات.
    if (serviceFlow?.kind === 'ACADEMIC_RESEARCHER') {
      import('@/lib/mailer')
        .then((m) => m.emailResearcherApplicationReceived?.(submittedEmail, fullName.trim(), reference, selectedTitle))
        .catch(() => {})
    } else if (isServiceRequest) {
      emailServiceRequestSubmitted(submittedEmail, fullName.trim(), reference, selectedTitle).catch(() => {})
    } else {
      emailAdmissionSubmitted(submittedEmail, fullName.trim(), reference, selectedTitle, appFee).catch(() => {})
    }

    // تنبيه الإدارة بطلب التسجيل الجديد. فشل البريد لا يعطل حفظ الطلب ولا رد الطالب.
    const adminRecipients = await adminAdmissionEmailRecipients()
    const adminEmailInput = {
      reference,
      fullName: fullName.trim(),
      applicantEmail: submittedEmail,
      phone: normalizePhone(phone),
      country: country.trim(),
      program: selectedTitle,
      requestType: isServiceRequest ? 'طلب خدمة مهنية' : 'طلب التحاق ببرنامج دراسي',
      status: STATUS_LABEL[app.status] || app.status,
      documentsCount: uniqueFiles.length,
      invoiceNo: feeInvoice?.invoiceNo || null,
      amount: feeInvoice?.amount ?? null,
    }
    await Promise.all(adminRecipients.map((to) => emailAdminNewAdmissionRequest(to, adminEmailInput).catch(() => {})))

    await withTiming('db_admissions_audit_submit', () => audit(
      owner ? { id: owner.id, name: owner.name } : { name: fullName.trim() },
      isServiceRequest ? 'SUBMIT_SERVICE_REQUEST' : 'SUBMIT_ADMISSION',
      'AdmissionApplication',
      app.id,
      isServiceRequest
        ? `${reference} — طلب خدمة: ${selectedTitle} — مرفقات: ${uniqueFiles.length} + إقرار`
        : `${reference} — ${selectedTitle} — مسار: ${studyModeLabelAr(app.studyModeChoice)} — مستندات: ${uniqueFiles.length}/4 + إقرار — فاتورة رسوم تقديم ${appFee}$`
    ))

    return NextResponse.json({
      message: isServiceRequest
        ? `تم استلام طلب الخدمة! كود التتبع: ${reference} — ستقوم الإدارة بمراجعة الطلب وتحديد الخطوة التالية`
        : `تم استلام طلبك مع البيانات الكاملة والمستندات (${uniqueFiles.length}/4) والإقرار! كود تتبع طلبك: ${reference} — سدد رسوم التقديم (${appFee}$) ليُحوَّل ملفك للإدارة`,
      reference: app.reference,
      applicationFee: isServiceRequest ? 0 : ADMISSION_FEES.applicationFee,
      documentsCount: uniqueFiles.length,
      studyModeChoice: app.studyModeChoice || null,
      invoice: feeInvoice ? {
        invoiceNo: feeInvoice.invoiceNo,
        amount: feeInvoice.amount,
        purpose: feeInvoice.purpose,
        description: feeInvoice.description,
      } : null,
    })
  } catch (e: any) {
    if (e instanceof Response) return e
    console.error('admissions POST error:', e)
    return NextResponse.json({ error: 'حدث خطأ أثناء تقديم الطلب، حاول مرة أخرى' }, { status: 500 })
  } finally {
    // Rollback, validation rejection and duplicate submissions may all leave
    // newly uploaded bytes without a document row. Keep committed files.
    await cleanupUnlinkedAdmissionFiles(uploadedFiles)
  }
  })
}

// GET /api/admissions?ref=AACT-2026-1234 — تتبع طلب بالكود المرجعي
// GET /api/admissions?mine=1 — آخر طلبات الطالب الحالي بدون إدخال كود التتبع
export async function GET(req: NextRequest) {
  return withTimedResponse(async () => {
  try {
    const ref = req.nextUrl.searchParams.get('ref')?.trim()
    const mine = req.nextUrl.searchParams.get('mine') === '1'
    const trackingEmail = req.nextUrl.searchParams.get('email') || req.nextUrl.searchParams.get('verify')
    const trackingPhoneLast4 = req.nextUrl.searchParams.get('phoneLast4') || req.nextUrl.searchParams.get('phone')
    const include: any = {
      supervisor: { select: { name: true } },
      programRef: {
        select: {
          slug: true,
          category: true,
          titleAr: true,
          admissionRules: true,
          learningPlan: { select: { status: true, teachingMode: true, startPolicy: true, deferredEnrollmentEnabled: true, supervisorId: true } },
        },
      },
      learningWaitingRegistration: { select: { userId: true, programId: true, activatedAt: true, releasedAt: true, cohortId: true, cohort: { select: { activatedAt: true } } } },
      specializationProgram: { select: { id: true, titleAr: true, titleEn: true, category: true } },
      files: { select: { id: true, docType: true, fileName: true, size: true, storageKey: true, createdAt: true } },
      payments: {
        select: {
          id: true,
          invoiceNo: true, purpose: true, amount: true, amountCents: true, status: true,
          description: true, receiptNo: true, paidAt: true, createdAt: true,
          originalAmount: true, originalAmountCents: true, waivedAmount: true, waivedAmountCents: true, waiverType: true, waiverStatus: true,
        },
        orderBy: { createdAt: 'desc' as const },
      },
      theses: {
        select: { id: true, title: true, status: true, createdAt: true, updatedAt: true },
        orderBy: { updatedAt: 'desc' as const },
      },
      deliverables: {
        select: { id: true, type: true, status: true, visibleToStudent: true, title: true, createdAt: true },
        orderBy: { createdAt: 'desc' as const },
      },
    }

    const loadTrackingContext = async (apps: any[]) => {
      const allPayments = apps.flatMap((a) => a.payments || [])
      const refundedIds = await paidRefundClaimPaymentIds(db, allPayments)
      const pairs = apps
        .filter((a) => a.userId && a.programId)
        .map((a) => ({ userId: String(a.userId), programId: String(a.programId) }))
      const enrollmentSet = new Set<string>()
      const refundBlockedSet = new Set<string>()
      const aiActivationReadyIds = new Set<string>()
      if (pairs.length) {
        const userIds = Array.from(new Set(pairs.map((p) => p.userId)))
        const programIds = Array.from(new Set(pairs.map((p) => p.programId)))
        const enrolls = await db.enrollment.findMany({
          where: { userId: { in: userIds }, programId: { in: programIds } },
          select: { userId: true, programId: true, status: true, admissionId: true },
        })
        for (const e of enrolls) {
          enrollmentSet.add(`${e.userId}:${e.programId}`)
          // A same-admission WAITING enrollment does not block the free
          // switch; it is the row that activates in place.
          if (!(e.status === 'WAITING_HUMAN_COHORT' && e.admissionId)) {
            enrollmentSet.add(`blocking:${e.userId}:${e.programId}`)
          } else {
            enrollmentSet.add(`waiting:${e.admissionId}`)
          }
        }
        for (const pid of programIds) {
          const usersForProgram = pairs.filter((p) => p.programId === pid).map((p) => p.userId)
          const blocked = await cohortRefundBlockedUsers(db, pid, usersForProgram)
          for (const uid of blocked) refundBlockedSet.add(`${uid}:${pid}`)
          const aiResumeCandidates = apps
            .filter(
              (a) =>
                a.userId &&
                a.programId === pid &&
                a.studyModeChoice === STUDENT_STUDY_MODES.AI_SELF_STUDY &&
                a.initialStudyModeChoice === STUDENT_STUDY_MODES.HUMAN_LECTURER &&
                a.studyModeSwitchedAt != null &&
                a.status === 'AWAITING_TUITION' &&
                (!enrollmentSet.has(`${a.userId}:${pid}`) || enrollmentSet.has(`waiting:${a.id}`)),
            )
            .map((a) => ({ admissionId: String(a.id), userId: String(a.userId), programId: pid }))
          if (aiResumeCandidates.length) {
            const eligibleAi = await eligibleAiSelfStudyAdmissions(db, pid, aiResumeCandidates)
            for (const id of eligibleAi.keys()) aiActivationReadyIds.add(id)
          }
        }
      }
      return { refundedIds, enrollmentSet, refundBlockedSet, aiActivationReadyIds }
    }

    const serialize = (
      app: any,
      ctx: { refundedIds: Set<string>; enrollmentSet: Set<string>; refundBlockedSet: Set<string>; aiActivationReadyIds: Set<string> },
      viewerUser: any,
      guestVerified = false,
    ) => {
      const flow = getServiceFlow(app.programRef?.slug)
      const isStudyProgram = flow ? flow.isStudyProgram : app.programRef?.category !== 'SERVICE'
      const requestKind = flow?.kind || (isStudyProgram ? 'DEGREE_STUDY' : 'SERVICE_REQUEST')
      const serviceWorkflow = isStudyProgram ? null : deriveServiceWorkflowState({
        kind: requestKind,
        status: app.status,
        payments: app.payments,
        deliverables: app.deliverables,
      })
      const rawPayments: any[] = app.payments || []
      const availablePayments: any[] = projectWithoutPaidRefundClaims(rawPayments, ctx.refundedIds)
      const hasPaidRefund = rawPayments.some((p: any) => p.id && ctx.refundedIds.has(p.id))
      const totalTuition = isStudyProgram ? inferTotalTuition(rawPayments) : 0
      const paidTuition = isStudyProgram ? tuitionPaidTotal(availablePayments) : 0
      const tuitionPlan = isStudyProgram && totalTuition > 0 ? {
        totalTuition,
        paidTuition,
        remainingTuition: roundMoney(Math.max(0, totalTuition - paidTuition)),
        halfRequired: roundMoney(totalTuition / 2),
        finalRequired: totalTuition,
      } : null
      const pairKey = app.userId && app.programId ? `${app.userId}:${app.programId}` : ''
      const hasEnrollment = Boolean(pairKey && ctx.enrollmentSet.has(pairKey))
      const refundBlocked = Boolean(pairKey && ctx.refundBlockedSet.has(pairKey))
      const plan = app.programRef?.learningPlan
      const planReadyForHuman = Boolean(plan && plan.status === 'APPROVED' && plan.teachingMode !== 'SELF_STUDY' && plan.deferredEnrollmentEnabled)
      const waitingReg = app.learningWaitingRegistration
      const activeWaitingSeat = Boolean(waitingReg && waitingReg.activatedAt == null && waitingReg.releasedAt == null)
      const preLaunchStatuses = ['AWAITING_FEE', 'UNDER_REVIEW', 'DOCUMENTS_NEED_REPLACEMENT', 'AWAITING_TUITION']
      let cohortRegistration: 'RESERVED' | 'WAITING_PREPARATION' | 'DEFERRED' | 'PLAN_DISABLED' | 'CLARIFICATION_REQUIRED' | null = null
      if (isStudyProgram && (app.status === 'AWAITING_TUITION' || app.status === 'SUPERVISOR_ASSIGNED') && activeWaitingSeat) {
        cohortRegistration = 'RESERVED'
      } else if (
        isStudyProgram &&
        app.studyModeChoice === STUDENT_STUDY_MODES.HUMAN_LECTURER &&
        preLaunchStatuses.includes(app.status) &&
        !hasEnrollment &&
        !waitingReg?.activatedAt
      ) {
        cohortRegistration = planReadyForHuman ? 'DEFERRED' : 'WAITING_PREPARATION'
      } else if (
        isStudyProgram &&
        app.status === 'AWAITING_TUITION' &&
        !activeWaitingSeat &&
        !waitingReg?.activatedAt &&
        app.studyModeChoice == null &&
        app.deferredStudyProgramId &&
        app.deferredStudyProgramId === app.programId
      ) {
        cohortRegistration = plan?.deferredEnrollmentEnabled ? 'DEFERRED' : 'PLAN_DISABLED'
      } else if (
        isStudyProgram &&
        app.status === 'AWAITING_TUITION' &&
        !activeWaitingSeat &&
        !waitingReg?.activatedAt &&
        !hasEnrollment &&
        app.studyModeChoice == null &&
        plan && ['HUMAN_LED', 'HYBRID'].includes(plan.teachingMode) && plan.startPolicy === 'MINIMUM'
      ) {
        // Empty choice on a human/minimum program: clarification waiting,
        // no seat and no invented choice.
        cohortRegistration = 'CLARIFICATION_REQUIRED'
      }
      const documentedLegacyWaiting = Boolean(
        app.studyModeChoice == null && waitingReg &&
        waitingReg.userId === app.userId && waitingReg.programId === app.programId &&
        waitingReg.releasedAt == null && waitingReg.activatedAt == null,
      )
      const blockingEnrollment = Boolean(hasEnrollment && !ctx.enrollmentSet.has(`waiting:${app.id}`))
      const canSwitchToAiSelfStudy = Boolean(
        viewerUser?.role === 'STUDENT' &&
        studentOwnsAdmission(viewerUser as any, app) &&
        isStudyProgram &&
        (app.studyModeChoice === STUDENT_STUDY_MODES.HUMAN_LECTURER || documentedLegacyWaiting) &&
        preLaunchStatuses.includes(app.status) &&
        !blockingEnrollment &&
        !waitingReg?.activatedAt &&
        !waitingReg?.cohort?.activatedAt &&
        !refundBlocked
      )
      const canResumeAiActivation = Boolean(
        viewerUser?.role === 'STUDENT' &&
        studentOwnsAdmission(viewerUser as any, app) &&
        isStudyProgram &&
        app.studyModeChoice === STUDENT_STUDY_MODES.AI_SELF_STUDY &&
        app.initialStudyModeChoice === STUDENT_STUDY_MODES.HUMAN_LECTURER &&
        app.studyModeSwitchedAt != null &&
        app.status === 'AWAITING_TUITION' &&
        (!hasEnrollment || ctx.enrollmentSet.has(`waiting:${app.id}`)) &&
        !refundBlocked &&
        ctx.aiActivationReadyIds.has(String(app.id))
      )
      const documentReplacementRequest = extractAdmissionDocumentReplacement(app.notes)
      const docRequirements = resolveProgramAdmissionDocumentRequirements(app.programRef, (app.files || []).map((f: any) => f.docType))
      const initialUpload = isInitialAdmissionUpload(app.status)
      const replacementUpload = app.status === 'DOCUMENTS_NEED_REPLACEMENT' && !!documentReplacementRequest
      const sessionUpload = admissionUploadSessionAllowed(viewerUser, app)
      // Viewing an assigned student's record does not authorize uploading.
      // Guest verification retains the established replacement-only flow.
      const canResumeDocumentUpload = (initialUpload && sessionUpload) ||
        (replacementUpload && (sessionUpload || (!viewerUser && guestVerified)))
      const pendingUploadDocs = canResumeDocumentUpload
        ? pendingAdmissionUploadDocuments(docRequirements.missingDocs, docRequirements.allKnownDocs,
            app.files || [], replacementUpload ? documentReplacementRequest : null)
        : null
      const optionalUploadDocs = canResumeDocumentUpload && initialUpload
        ? resolveAdmissionRequiredDocuments({
            slug: app.programRef?.slug, category: app.programRef?.category,
            admissionRules: docRequirements.programRules, isServiceRequest: docRequirements.isServiceRequest,
          }).activeDocs.filter(doc =>
            !docRequirements.requiredDocs.some(required => required.type === doc.type) &&
            !(app.files || []).some((file: any) => file.docType === doc.type))
        : []
      return {
      id: app.id,
      reference: app.reference,
      fullName: app.fullName,
      program: app.program,
      programId: app.programId || null,
      programSlug: app.programRef?.slug || null,
      specializationProgramId: app.specializationProgramId || null,
      specializationProgramTitle: app.specializationProgram?.titleAr || null,
      requestKind,
      requestLabel: flow?.title || (isStudyProgram ? 'طلب التحاق دراسي' : 'طلب خدمة مهنية'),
      isStudyProgram,
      studyModeChoice: isStudyProgram ? (app.studyModeChoice || null) : null,
      studyModeLabel: isStudyProgram ? studyModeLabelAr(app.studyModeChoice) : null,
      initialStudyModeChoice: isStudyProgram ? (app.initialStudyModeChoice || null) : null,
      studyModeSwitchedAt: app.studyModeSwitchedAt || null,
      hasPaidRefund,
      refundBlocked,
      canSwitchToAiSelfStudy,
      canResumeAiActivation,
      serviceWorkflow,
      cohortRegistration,
      status: app.status,
      // Verified/owner payload only; serializePublic below never carries it.
      rejectionReason: app.status === 'REJECTED' && app.programRef?.slug === ACADEMIC_RESEARCHER_SLUG
        ? extractResearcherRejectionReason(app.notes)
        : null,
      statusLabel: cohortRegistration === 'CLARIFICATION_REQUIRED' ? 'بانتظار تحديد نمط الدراسة'
        : cohortRegistration === 'PLAN_DISABLED' ? 'بانتظار مراجعة التسجيل المؤجل'
        : cohortRegistration === 'RESERVED' ? 'مقعد انتظار — بانتظار إطلاق الدفعة'
        : cohortRegistration === 'WAITING_PREPARATION' && app.status === 'AWAITING_TUITION' ? 'بانتظار تجهيز المسار البشري وإطلاق الدفعة'
        : STATUS_LABEL[app.status] || app.status,
      supervisorName: app.supervisor?.name || null,
      thesisDeadline: app.thesisDeadline,
      createdAt: app.createdAt,
      email: app.email,
      phone: app.phone,
      documents: (app.files || []).map((f: any) => ({ id: f.id, docType: f.docType, fileName: f.fileName, size: f.size, fileUrl: f.storageKey ? getStorageDownloadPathForKey(f.storageKey) : null, downloadUrl: f.storageKey ? getStorageDownloadPathForKey(f.storageKey) : null })),
      requiredDocs: docRequirements.requiredDocs,
      missingDocs: docRequirements.missingDocs,
      documentReplacementRequest,
      canResumeDocumentUpload,
      pendingUploadDocs,
      optionalUploadDocs,
      replacementUploadToken: replacementUpload && canResumeDocumentUpload ? createAdmissionUploadToken(app) : null,
      payments: rawPayments,
      tuitionPlan,
      theses: app.theses || [],
      nextAction: cohortRegistration === 'CLARIFICATION_REQUIRED'
        ? 'اكتملت متطلباتك المالية وقسطك محفوظ، ولم تبدأ مدة دراستك. هذا البرنامج يبدأ بدفعة بمحاضر بشري عند اكتمال العدد، ولم نجد اختيار نمط دراسة محفوظًا لك؛ تواصل مع الإدارة لتحديد اختيارك قبل بدء الدراسة.'
        : cohortRegistration === 'PLAN_DISABLED'
        ? 'طلبك مسجل وفق شروط التسجيل المؤجل، ولم تبدأ الدراسة. تواصل مع الإدارة لمراجعة موعد البدء قبل دفع أي مبلغ إضافي.'
        : app.status === 'DOCUMENTS_NEED_REPLACEMENT'
        ? 'راجعت الإدارة مرفقاتك وتحتاج إلى استبدال بعض المستندات. ارفع المرفقات المطلوبة من نفس صفحة التتبع ثم أعد إرسالها للمراجعة.'
        : app.status === 'UPLOADING_DOCUMENTS' || app.status === 'STAGED'
          ? 'أكمل رفع ملفاتك ثم أرسل الطلب للمراجعة.'
          : !isStudyProgram && serviceWorkflow
            ? serviceWorkflow.clientNextAction
            : cohortRegistration === 'RESERVED'
              ? 'حُجز لك مقعد انتظار. تبدأ الدراسة ومدتها عند إطلاق الدفعة.'
              : cohortRegistration === 'WAITING_PREPARATION' && app.status === 'AWAITING_TUITION'
                ? 'طلبك مسجل في مسار المحاضر البشري بانتظار تجهيز البرنامج واكتمال العدد وإطلاق الدفعة. لا تبدأ المدة الدراسية قبل الإطلاق، ويمكنك التحويل مجاناً للدراسة بالذكاء الاصطناعي.'
                : app.status === 'AWAITING_FEE'
                  ? (isStudyProgram ? 'سداد رسوم التقديم وحجز المقعد حتى ينتقل الملف للإدارة.' : 'سداد رسوم فتح الطلب حتى ينتقل ملف الخدمة للإدارة.')
                  : app.status === 'UNDER_REVIEW'
                    ? 'ملفك قيد دراسة الإدارة. ستصلك رسالة عند صدور قرار القبول أو تعليمات المتابعة.'
                    : app.status === 'AWAITING_TUITION'
                      ? cohortRegistration === 'DEFERRED'
                        ? 'تم قبول طلبك. استكمل المتطلبات المالية لحجز مقعد انتظار. تبدأ الدراسة عند إطلاق الدفعة.'
                        : 'تمت الموافقة المبدئية. يرجى سداد الرسوم الدراسية لاستكمال التسجيل النهائي والدخول للبرنامج.'
                      : app.status === 'SUPERVISOR_ASSIGNED' || app.status === 'THESIS'
                        ? 'تم تفعيل قيدك الدراسي. يمكنك متابعة البرنامج من بوابة الطالب.'
                        : app.status === 'REJECTED'
                          ? 'تم رفض الطلب. يمكنك التواصل مع الإدارة لمعرفة السبب أو تقديم طلب جديد عند السماح.'
                          : isStudyProgram
                            ? 'تابع تعليمات الإدارة في بوابة الطالب.'
                            : 'تابع تعليمات الإدارة بشأن طلب الخدمة والمرفقات أو الموعد أو التسعير.',
      }
    }

    const serializePublic = (app: any, signedIn = false) => {
      const flow = getServiceFlow(app.programRef?.slug)
      const isStudyProgram = flow ? flow.isStudyProgram : app.programRef?.category !== 'SERVICE'
      const requestKind = flow?.kind || (isStudyProgram ? 'DEGREE_STUDY' : 'SERVICE_REQUEST')
      return {
        reference: app.reference,
        program: app.program,
        programSlug: app.programRef?.slug || null,
        requestKind,
        requestLabel: flow?.title || (isStudyProgram ? 'طلب التحاق دراسي' : 'طلب خدمة مهنية'),
        isStudyProgram,
        studyModeChoice: isStudyProgram ? (app.studyModeChoice || null) : null,
        studyModeLabel: isStudyProgram ? studyModeLabelAr(app.studyModeChoice) : null,
        status: app.status,
        statusLabel: STATUS_LABEL[app.status] || app.status,
        createdAt: app.createdAt,
        publicTracking: true,
        verificationRequired: true,
        fullName: 'بيانات صاحب الطلب محجوبة',
        payments: [],
        documents: [],
        tuitionPlan: null,
        theses: [],
        nextAction: signedIn
          ? 'لأمان بيانات صاحب الطلب، يعرض هذا الحساب حالة مختصرة فقط. سجّل الدخول بحساب صاحب الطلب لعرض الفواتير والمرفقات والتفاصيل.'
          : 'لأمان بياناتك، يعرض التتبع العام حالة مختصرة فقط. أدخل البريد الإلكتروني المسجل وآخر 4 أرقام من الهاتف معاً، أو سجّل دخولك بحساب الطالب، لعرض الفواتير والمرفقات والتفاصيل.',
      }
    }

    if (mine) {
      const user = await withTiming('db_admissions_current_user_mine', () => getCurrentUser())
      if (!user) return NextResponse.json({ applications: [], application: null })
      if (user.role === 'SUPERVISOR') {
        const apps = await withTiming('db_admissions_supervisor_applications', () => db.admissionApplication.findMany({
          where: { supervisorId: user.id },
          orderBy: [{ supervisorAt: 'desc' }, { createdAt: 'desc' }],
          take: 50,
          include,
        }))
        const ctx = await loadTrackingContext(apps)
        const serialized = apps.map((a) => serialize(a, ctx, user))
        return NextResponse.json({ applications: serialized, application: serialized[0] || null, supervisorMode: true })
      }
      if (user.role !== 'STUDENT') {
        return NextResponse.json({ applications: [], application: null, restricted: true, reason: 'طلبات الالتحاق والخدمات تخص حسابات الطلاب/المتقدمين فقط.' })
      }
      await withTiming('db_admissions_repair_student_ownership', () => repairVerifiedStudentRecordOwnership(user).catch(() => null))
      const apps = await withTiming('db_admissions_student_applications', () => db.admissionApplication.findMany({
        where: studentAdmissionOwnershipWhere(user),
        orderBy: [{ createdAt: 'desc' }],
        take: 10,
        include,
      }))
      const ctx = await loadTrackingContext(apps)
      const serialized = apps.map((a) => serialize(a, ctx, user))
      return NextResponse.json({ applications: serialized, application: serialized[0] || null })
    }

    if (!ref) {
      return NextResponse.json({ error: 'يرجى إدخال كود التتبع' }, { status: 400 })
    }

    const trackLimit = enforceApiRateLimit(req, 'admissions:track', 12, 10 * 60 * 1000, ref)
    if (trackLimit) return trackLimit

    const app = await withTiming('db_admissions_tracking_application', () => db.admissionApplication.findUnique({
      where: { reference: ref },
      include,
    }))
    if (!app) {
      return NextResponse.json({ error: 'لا يوجد طلب بهذا الكود المرجعي' }, { status: 404 })
    }
    const user = await withTiming('db_admissions_current_user_tracking', () => getCurrentUser({propagateLookupFailure:true}))
    const ownsApplication = !!user && (
      user.role === 'ADMIN' ||
      // المشرف مالكٌ لهذا التتبع فقط إن كان معيّناً على الطلب نفسه — أي مشرف
      // آخر غريب عنه، وإلا وصل إلى الرد الكامل وفيه رمز رفع الوثائق البديلة.
      (user.role === 'SUPERVISOR' && !!app.supervisorId && app.supervisorId === user.id) ||
      studentOwnsAdmission(user as any, app)
    )
    const verifierMatches = trackingVerifierMatches(app, trackingEmail, trackingPhoneLast4)
    const guestVerified = !user && verifierMatches
    // Guest proof is not authority to read another applicant's full record
    // inside a signed-in session. Preserve actual owner/staff verification,
    // assigned supervisor reads, and the existing guest replacement flow.
    const verified = ownsApplication || guestVerified || (admissionUploadSessionAllowed(user,app) && verifierMatches)
    const ctx = verified ? await loadTrackingContext([app]) : { refundedIds: new Set<string>(), enrollmentSet: new Set<string>(), refundBlockedSet: new Set<string>(), aiActivationReadyIds: new Set<string>() }
    return NextResponse.json({ application: verified ? serialize(app, ctx, user, guestVerified) : serializePublic(app,!!user&&!admissionUploadSessionAllowed(user,app)), verified, verificationRequired: !verified })
  } catch (e: any) {
    console.error('admissions GET error:', e)
    return NextResponse.json({ error: 'حدث خطأ أثناء البحث عن الطلب' }, { status: 500 })
  }
  })
}

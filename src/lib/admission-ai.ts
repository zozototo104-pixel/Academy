import { db } from '@/lib/db'
import { textAiCompleteJson } from '@/lib/text-ai'
import { readDocumentImage, DOC_TYPE_AR, inferMimeFromFileName, isVisualFile, type ImageDocRead } from '@/lib/ocr'
import { extractDocumentText, type ExtractedDocumentText } from '@/lib/document-extract'
import { updateStudentAcademicMemory } from '@/lib/supervisor-ai'
import { getFileBufferFromStorageOrBase64 } from '@/lib/storage'
import { buildOfficialStudyAdmissionDefaults, buildServiceAdmissionDefaults, getServiceFlow } from '@/lib/service-flows'

// ===== قواعد القبول المخصصة لكل برنامج (تضبطها الإدارة من لوحة الإدارة) =====
export interface AdmissionRules {
  minEducation?: 'HIGH_SCHOOL' | 'BACHELOR' | 'MASTER' | 'NONE'
  requireMasterForDoctorate?: boolean
  allowExperienceEquivalency?: boolean
  minYearsExperience?: number
  requiredDocuments?: string[]
  /** مرفقات مخصصة يضيفها الأدمن من تبويب القواعد: {type, label} — تفعيل أحدها يجعله إجبارياً. */
  customDocuments?: { type: string; label: string }[]
  minAge?: number
  customRules?: string
  displayNote?: string
  /** ملف أكاديمي مخصص للبرنامج محفوظ داخل نفس JSON لتجنب Migration إضافي. */
  academicProfile?: unknown
  /** رسوم تحكيم البحث العلمي بالدولار (لبرنامج الباحث الأكاديمي — قابلة للتعديل من قواعد القبول). */
  peerReviewFeeUsd?: number
  /** رسوم التحكيم السريع (Fast-Track) بالدولار. */
  fastTrackReviewFeeUsd?: number
  /** مهلة التحكيم العادي بالأيام (افتراضي 21 يوماً). */
  standardReviewDays?: number
  /** مهلة التحكيم السريع بالأيام (افتراضي 7 أيام). */
  fastTrackReviewDays?: number
  /** مدة صلاحية الاعتماد السنوي للباحث بالأشهر (افتراضي 12 شهراً). */
  annualValidityMonths?: number
  /** موافقة إدارية صريحة على استقبال طلبات اعتماد وأبحاث جديدة. */
  researchIntakeApproved?: boolean
  /** الحد الأدنى لعدد المحكّمين الموافقين قبل السماح بنشر بحث مسار التحكيم (افتراضي 1). */
  minReviewersForPublish?: number
  /** رسوم تجديد اعتماد الباحث بالدولار؛ غيابها يعني اتباع رسم الاعتماد كما كان. */
  renewalFeeUsd?: number
  /** عتبة قبول التحكيم من 50 (قيمة أولية 30 عند غياب إعداد الإدارة). */
  reviewAcceptanceThreshold?: number
}

export const DEFAULT_REQUIRED_DOCS = ['DEGREE', 'ID', 'PHOTO', 'CV']

const EDU_RANK: Record<string, number> = { NONE: 0, OTHER: 0, HIGH_SCHOOL: 1, BACHELOR: 2, MASTER: 3, PHD: 4 }

/** قواعد البرنامج المخصصة أو الافتراضية وفق درجته */
export function resolveRules(category: string, raw: unknown, isStudyProgram = true): AdmissionRules {
  let r: AdmissionRules = {}
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) r = raw as AdmissionRules
  const def: AdmissionRules = {}
  if (!isStudyProgram || category === 'SERVICE') {
    def.minEducation = 'NONE'
    def.requiredDocuments = []
    return { ...def, ...r, requiredDocuments: Array.isArray(r.requiredDocuments) ? r.requiredDocuments : def.requiredDocuments }
  }
  if (category === 'DOCTORATE') {
    def.minEducation = 'BACHELOR'
    def.requireMasterForDoctorate = true
    def.allowExperienceEquivalency = true
    def.minYearsExperience = 8
    def.minAge = 24
  } else if (category === 'MASTERS') {
    def.minEducation = 'BACHELOR'
    def.minAge = 20
  } else {
    def.minEducation = 'HIGH_SCHOOL'
    def.minAge = 16
  }
  def.requiredDocuments = DEFAULT_REQUIRED_DOCS
  return { ...def, ...r, requiredDocuments: r.requiredDocuments?.length ? r.requiredDocuments : def.requiredDocuments }
}

// ===== خبير القبول الذكي: قراءة وفحص طلبات الالتحاق قبل قرار الإدارة =====
export type Verdict = 'RECOMMEND_APPROVE' | 'NEEDS_CLARIFICATION' | 'RECOMMEND_REJECT' | 'INSUFFICIENT_DATA'

export interface ChecklistItem {
  requirement: string
  status: 'FOUND' | 'MISSING' | 'UNVERIFIED' | 'PROBLEM'
  detail: string
}

export interface Finding {
  severity: 'HIGH' | 'MEDIUM' | 'LOW'
  title: string
  detail: string
}

export interface AdmissionDocumentAnalysis {
  fileName: string
  declaredType: string
  declaredLabel: string
  detectedKind: string
  detectedLabel: string
  reader: ExtractedDocumentText['reader'] | 'IMAGE'
  readable: boolean
  clearEnough: boolean
  belongsToStudent: 'YES' | 'NO' | 'UNVERIFIED'
  relatedToProgram: 'YES' | 'NO' | 'UNVERIFIED'
  coverage: number
  coverageReason: string
  finalGradeExtracted?: string | null
  recommendation: 'ACCEPT_AS_EVIDENCE' | 'REQUEST_CLEARER_COPY' | 'REQUEST_REPLACEMENT' | 'IGNORE_AS_NON_ADMISSION'
  reasons: string[]
}

export interface AdmissionAIReview {
  verdict: Verdict
  fitScore: number
  summaryForAdmin: string
  checklist: ChecklistItem[]
  documentAnalyses: AdmissionDocumentAnalysis[]
  findings: Finding[]
  strengths: string[]
  recommendedAction: string
  engine: 'AI+RULES' | 'RULES_ONLY'
  analyzedAt: string
}

interface AdmissionFileEvidence {
  docType: string
  fileName: string
  mimeType: string
  size: number
  textSnippet: string
  textReader: ExtractedDocumentText['reader'] | 'IMAGE'
  textNote: string
  storageProvider?: string | null
  storageKey?: string | null
  fileUrl?: string | null
  ocrRead?: ImageDocRead | null
}

interface RuleResult {
  checklist: ChecklistItem[]
  findings: Finding[]
  hardProblems: number
  unverifiableRequired: number
  docTextFound: boolean
  requiredFound: number
  requiredTotal: number
  deterministicScore: number
  verdict: Verdict
}

const CACHE_TTL_MS = 30 * 60 * 1000
const MAX_TEXT_EVIDENCE_FILES = 16
const MAX_VISION_FILES = 10

const CATEGORY_AR: Record<string, string> = {
  DOCTORATE: 'الدكتوراه المهنية',
  MASTERS: 'الماجستير المهني',
  DIPLOMA: 'الدبلوم المهني',
  ACCREDITATION: 'الاعتماد الدولي',
}

const EDUCATION_AR: Record<string, string> = {
  HIGH_SCHOOL: 'الثانوية العامة',
  BACHELOR: 'البكالوريوس',
  MASTER: 'الماجستير (مهني أو أكاديمي)',
  PHD: 'الدكتوراه',
  OTHER: 'مؤهل آخر',
  NONE: 'غير محدد',
}

export const EDU_LABEL = EDUCATION_AR

const KEYWORDS = {
  highSchool: ['ثانويه', 'الثانويه', 'الشهاده الثانويه', 'high school', 'secondary school', 'secondary certificate'],
  bachelor: ['بكالوريوس', 'بكلوريوس', 'بكلاريوس', 'اجازه', 'ليسانس', 'bachelor', 'bachelor degree', 'bachelor of', 'b.sc', 'bsc', 'b.a', 'ba degree'],
  master: ['ماجستير', 'master', 'master degree', 'm.sc', 'msc', 'm.a', 'mba'],
  phd: ['دكتوراه', 'دكتوراة', 'phd', 'doctorate'],
  degreeDoc: ['شهاده', 'شهادة', 'certificate', 'diploma', 'degree', 'graduation', 'awarded', 'granted', 'faculty of', 'deanery of admission', 'registration', 'dean of faculty', 'تشهد', 'منح', 'حصل على'],
  transcriptDoc: ['كشف علامات', 'كشف درجات', 'transcript', 'academic record', 'grade report', 'gpa', 'المعدل', 'الساعات المعتمده', 'الساعات المعتمدة', 'course title', 'semester'],
  idDoc: ['هويه', 'هوية', 'جواز', 'passport', 'national id', 'identity', 'id card', 'بطاقه', 'بطاقة'],
  cvDoc: ['سيره ذاتيه', 'سيرة ذاتية', 'cv', 'resume', 'curriculum vitae', 'خبره', 'خبرات', 'experience', 'skills', 'مهارات'],
  photoDoc: ['صوره شخصيه', 'صورة شخصية', 'personal photo', 'portrait', 'headshot', 'face', 'وجه', 'بورتريه'],
  logo: ['شعار', 'logo', 'seal only', 'ختم فقط', 'ايقونه', 'أيقونة', 'رمز'],
  platformUi: [
    'vercel', 'deployment', 'deployments', 'environment variables', 'nextauth', 'gemini_api_key', 'gemini_live_model',
    'production and preview', 'runtime logs', 'build logs', 'turbopack', 'academy-', '.vercel.app', 'vercel.com',
    'المشرف الذكي', 'تعذر بدء المحادثه الصوتيه', 'اعاده التحليل', 'درجة توافق الملف', 'درجه توافق الملف',
    'مقارنه الملف بمتطلبات البرنامج', 'توصيه خبير الذكاء الاصطناعي', 'اخفاء التفاصيل', 'مرفوع', 'whatsapp', 'واتساب',
  ],
  electronics: ['uni-t', 'ut33', 'hold', 'off 20m', 'cat ii', '600v', '300v', '10a', 'vΩma', 'vΩ', 'com ce', 'multimeter', 'ملتيميتر'],
}

function normalize(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[إأآا]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[ـًٌٍَُِّْ]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function hasAny(haystack: string, list: string[]): boolean {
  const h = normalize(haystack)
  return list.some((kw) => h.includes(normalize(kw)))
}

function matchKeywords(haystack: string, list: string[]): string | null {
  const h = normalize(haystack)
  for (const kw of list) if (h.includes(normalize(kw))) return kw
  return null
}

function latinizeArabicNameToken(token: string): string[] {
  const t = normalize(token).replace(/[^\u0600-\u06ff]/g, '')
  if (!t) return []
  const aliases: Record<string, string[]> = {
    محمد: ['mohammed', 'mohamed', 'muhammad', 'mohammad'],
    محمود: ['mahmoud', 'mahmood', 'mahmod'],
    احمد: ['ahmad', 'ahmed'],
    علي: ['ali'],
    حسن: ['hasan', 'hassan'],
    حسين: ['hussein', 'hussain'],
    ابراهيم: ['ibrahim', 'ebrahim'],
    اسماعيل: ['ismail', 'ismael'],
    درويش: ['darwish', 'darweesh', 'derwish'],
    الهندي: ['hindi', 'hendy', 'hendi', 'alhindi', 'al-hindi', 'elhendi', 'el-hendi'],
    هندي: ['hindi', 'hendy', 'hendi'],
  }
  if (aliases[t]) return aliases[t]

  let out = t
    .replace(/^ال/, 'al')
    .replace(/ا/g, 'a')
    .replace(/ب/g, 'b')
    .replace(/ت/g, 't')
    .replace(/ث/g, 'th')
    .replace(/ج/g, 'j')
    .replace(/ح/g, 'h')
    .replace(/خ/g, 'kh')
    .replace(/د/g, 'd')
    .replace(/ذ/g, 'th')
    .replace(/ر/g, 'r')
    .replace(/ز/g, 'z')
    .replace(/س/g, 's')
    .replace(/ش/g, 'sh')
    .replace(/ص/g, 's')
    .replace(/ض/g, 'd')
    .replace(/ط/g, 't')
    .replace(/ظ/g, 'z')
    .replace(/ع/g, 'a')
    .replace(/غ/g, 'gh')
    .replace(/ف/g, 'f')
    .replace(/ق/g, 'q')
    .replace(/ك/g, 'k')
    .replace(/ل/g, 'l')
    .replace(/م/g, 'm')
    .replace(/ن/g, 'n')
    .replace(/ه/g, 'h')
    .replace(/و/g, 'w')
    .replace(/ي/g, 'y')
  out = out.replace(/[^a-z]/g, '')
  return out.length >= 2 ? [out] : []
}

function normalizeLatinName(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z\s-]/g, ' ')
    .replace(/\b(al|el)\s+/g, '$1')
    .replace(/-/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function flexibleNameMatch(appName: string, docText: string): { status: AdmissionDocumentAnalysis['belongsToStudent']; reason: string } {
  const full = String(appName || '').trim()
  const content = String(docText || '').trim()
  if (!full || !content) return { status: 'UNVERIFIED', reason: 'لا يوجد اسم كافٍ للمطابقة' }

  const appHasArabic = /[\u0600-\u06ff]/.test(full)
  const docHasLatin = /[a-z]/i.test(content)
  const directWords = normalize(full).split(' ').filter((w) => w.length > 1)
  const directContent = normalize(content)
  const directShared = directWords.filter((w) => directContent.includes(w)).length
  if (directWords.length && directShared >= Math.max(1, Math.ceil(directWords.length / 2))) {
    return { status: 'YES', reason: 'تطابق مباشر بين الاسم المعلن والاسم المقروء' }
  }

  if (appHasArabic && docHasLatin) {
    const latinContent = normalizeLatinName(content)
    const arabicTokens = normalize(full).split(' ').filter((w) => w.length > 1)
    const matchedTokens = arabicTokens.filter((token) => {
      const variants = latinizeArabicNameToken(token)
      return variants.some((v) => latinContent.includes(v.replace(/[^a-z]/g, '')))
    })
    const initials = arabicTokens.map((t) => latinizeArabicNameToken(t)[0]?.[0]).filter(Boolean)
    const latinWords = latinContent.split(' ').filter(Boolean)
    const initialHits = initials.filter((i) => latinWords.includes(i as string) || latinWords.some((w) => w.length === 1 && w === i)).length
    if (matchedTokens.length >= 2 || (matchedTokens.length >= 1 && initialHits >= 2)) {
      return { status: 'YES', reason: 'تطابق مرن بين الاسم العربي والاسم الإنجليزي/الأحرف الأولى في المستند' }
    }
    if (matchedTokens.length >= 1 && latinWords.length <= 5) {
      return { status: 'UNVERIFIED', reason: 'وجد جزء من الاسم بالإنجليزية لكنه لا يكفي للجزم' }
    }
  }

  return { status: content.length > 40 ? 'NO' : 'UNVERIFIED', reason: 'لم تظهر مطابقة كافية للاسم' }
}

type DetectedDocKind =
  | 'DEGREE_CERTIFICATE'
  | 'TRANSCRIPT'
  | 'ID'
  | 'CV'
  | 'PHOTO'
  | 'LOGO'
  | 'NON_ADMISSION'
  | 'OTHER_DOCUMENT'
  | 'UNVERIFIED'

const DETECTED_KIND_AR: Record<DetectedDocKind, string> = {
  DEGREE_CERTIFICATE: 'شهادة علمية',
  TRANSCRIPT: 'كشف درجات/علامات',
  ID: 'هوية أو جواز سفر',
  CV: 'سيرة ذاتية',
  PHOTO: 'صورة شخصية',
  LOGO: 'شعار/ختم فقط',
  NON_ADMISSION: 'مرفق غير تابع للقبول',
  OTHER_DOCUMENT: 'مستند آخر',
  UNVERIFIED: 'غير متحقق آلياً',
}

function isVisionUnavailable(f?: AdmissionFileEvidence | null): boolean {
  if (!f?.ocrRead) return false
  const raw = normalize([
    f.ocrRead.docTypeDetected,
    f.ocrRead.extractedText,
    f.ocrRead.qualityNote,
    f.ocrRead.matchNote,
  ].filter(Boolean).join(' '))
  return !f.ocrRead.readable && /لم تقرا الصوره اليا|لم يكتمل تحليله|خدمه قراءه الصور مشغوله|انتهت حصه قراءه الصور|تعذر تشغيل قارئ الصور|gemini vision|legacy vision|503|high demand/.test(raw)
}

function hasOfficialAdmissionDocumentSignals(visible: string): boolean {
  const n = normalize(visible)
  const degreeSignal = hasAny(visible, KEYWORDS.degreeDoc) || hasAny(visible, KEYWORDS.bachelor) || hasAny(visible, KEYWORDS.master) || hasAny(visible, KEYWORDS.phd) || hasAny(visible, KEYWORDS.highSchool)
  const transcriptSignal = hasAny(visible, KEYWORDS.transcriptDoc)
  const idSignal = hasAny(visible, KEYWORDS.idDoc)
  const cvSignal = hasAny(visible, KEYWORDS.cvDoc)
  const photoSignal = hasAny(visible, KEYWORDS.photoDoc)
  const institutionalSignal = /university|faculty|deanery|admission|registration|جامعه|جامعة|كليه|كلية|عماده|عمادة|قبول|تسجيل|ختم|dean|president/.test(n)
  return degreeSignal || transcriptSignal || idSignal || cvSignal || photoSignal || (institutionalSignal && /degree|bachelor|master|phd|شهاده|شهادة|كشف|هوية|جواز|سيره|سيرة/.test(n))
}

function safeVisibleContent(f: AdmissionFileEvidence): string {
  if (isVisionUnavailable(f)) return ''
  return [
    f.textSnippet,
    f.ocrRead?.extractedText,
  ].filter(Boolean).join(' ')
}

function evidenceBlob(f: AdmissionFileEvidence): string {
  if (isVisionUnavailable(f)) return [f.fileName, f.mimeType].filter(Boolean).join(' ')
  return [
    f.fileName,
    f.mimeType,
    f.textSnippet,
    f.ocrRead?.docTypeDetected,
    f.ocrRead?.degreeMentioned,
    f.ocrRead?.nameOnDoc,
    f.ocrRead?.institution,
    f.ocrRead?.extractedText,
  ].filter(Boolean).join(' ')
}

function visualTruthBlob(f: AdmissionFileEvidence): string {
  // هذا هو المصدر الوحيد للتصنيف الإيجابي: ما قُرئ/شوهد فعلياً داخل الملف.
  // لا نضيف اسم خانة الرفع ولا matchNote/qualityNote لأنها قد تحتوي عبارة مثل "لا يطابق الشهادة" فتخدع التصنيف.
  if (isVisionUnavailable(f)) return ''
  return [
    f.textSnippet,
    f.ocrRead?.docTypeDetected,
    f.ocrRead?.degreeMentioned && f.ocrRead.degreeMentioned !== 'NONE' ? f.ocrRead.degreeMentioned : '',
    f.ocrRead?.nameOnDoc,
    f.ocrRead?.institution,
    f.ocrRead?.issueDate,
    f.ocrRead?.extractedText,
  ].filter(Boolean).join(' ')
}

function negativeVisualCues(f: AdmissionFileEvidence): string {
  if (isVisionUnavailable(f)) return ''
  return [f.ocrRead?.docTypeDetected, f.ocrRead?.extractedText, f.ocrRead?.qualityNote, f.ocrRead?.matchNote].filter(Boolean).join(' ')
}

function hasContradictingVisualEvidence(f: AdmissionFileEvidence, expected?: string): string | null {
  const n = normalize(negativeVisualCues(f))
  const visual = normalize(visualTruthBlob(f))
  const combined = `${visual} ${n}`
  if (/تصميم ديني|صوره رمزيه|صورة رمزية|رمزي|زخرفه|زخرفة|قلب احمر|قلب أحمر|محمد صلي|محمد صلى|ليست مستندا رسميا|ليست مستند رسمي|ليست وثيقه رسميه|ليست وثيقة رسمية|not an official document/.test(combined)) {
    return 'المرفق يظهر كتصميم/صورة رمزية أو محتوى غير رسمي، وليس مستند قبول قابل للاعتماد.'
  }
  if (expected === 'PHOTO' && /ليست صوره شخصيه|ليست صورة شخصية|not a personal photo|not a headshot|تصميم|رمزي/.test(combined)) {
    return 'المرفق ليس صورة شخصية فعلية واضحة؛ ظهر كتصميم أو صورة رمزية.'
  }
  if (expected === 'DEGREE' && /لا يحتوي شهاده|لا يحتوي شهادة|لا يظهر دليل|ليس شهاده|ليس شهادة|not a certificate|not a transcript/.test(combined)) {
    return 'لا يظهر داخل الملف دليل شهادة أو كشف علامات رسمي قابل للقراءة.'
  }
  if (expected === 'ID' && /لا يطابق.*هويه|لا يطابق.*هوية|لا يحتوي.*جواز|not an id|not a passport/.test(combined)) {
    return 'لا يظهر داخل الملف دليل هوية أو جواز سفر رسمي.'
  }
  if (expected === 'CV' && /لا يطابق.*سيره|لا يطابق.*سيرة|not a cv|not a resume/.test(combined)) {
    return 'لا يظهر داخل الملف دليل سيرة ذاتية أو خبرات مكتوبة.'
  }
  return null
}

function degreeFromEvidence(f?: AdmissionFileEvidence | null): keyof typeof EDU_RANK {
  if (!f || nonAdmissionAttachmentReason(f) || hasContradictingVisualEvidence(f, 'DEGREE')) return 'NONE'
  const actual = detectAdmissionDocumentKind(f)
  if (!['DEGREE_CERTIFICATE', 'TRANSCRIPT'].includes(actual.kind)) return 'NONE'
  if (f.ocrRead?.degreeMentioned && f.ocrRead.degreeMentioned !== 'NONE') return f.ocrRead.degreeMentioned as keyof typeof EDU_RANK
  const blob = visualTruthBlob(f)
  if (hasAny(blob, KEYWORDS.phd)) return 'PHD'
  if (hasAny(blob, KEYWORDS.master)) return 'MASTER'
  if (hasAny(blob, KEYWORDS.bachelor)) return 'BACHELOR'
  if (hasAny(blob, KEYWORDS.highSchool)) return 'HIGH_SCHOOL'
  return 'NONE'
}

function cleanExtractedGrade(value: string): string {
  return String(value || '')
    .replace(/[\n\r\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s:：\-–—]+|[\s.;،,]+$/g, '')
    .slice(0, 90)
}

function extractCredentialFinalGrade(f?: AdmissionFileEvidence | null): string | null {
  if (!f || isVisionUnavailable(f) || nonAdmissionAttachmentReason(f) || hasContradictingVisualEvidence(f, 'DEGREE')) return null
  const actual = detectAdmissionDocumentKind(f)
  if (!['DEGREE_CERTIFICATE', 'TRANSCRIPT'].includes(actual.kind)) return null
  const text = safeVisibleContent(f).replace(/\s+/g, ' ').trim()
  if (!text) return null

  const labelledPatterns: Array<{ label: string; re: RegExp }> = [
    { label: 'المعدل التراكمي', re: /(?:المعدل\s*(?:العام|التراكمي|النهائي)?|gpa|grade\s*point\s*average)\s*[:：\-–—]?\s*([0-9]{1,3}(?:[\.,][0-9]{1,2})?\s*(?:%|\/\s*(?:4|5|100))?)/i },
    { label: 'النسبة/المجموع', re: /(?:النسبة|المجموع|average|percentage|overall\s*score|final\s*score)\s*[:：\-–—]?\s*([0-9]{1,3}(?:[\.,][0-9]{1,2})?\s*%?)/i },
    { label: 'التقدير العام', re: /(?:التقدير\s*(?:العام|النهائي)?|grade|rating|classification)\s*[:：\-–—]?\s*(امتياز|ممتاز|جيد\s*جداً|جيد\s*جدا|جيد|مقبول|excellent|very\s+good|good|pass|passed|fair|satisfactory)/i },
  ]
  for (const pattern of labelledPatterns) {
    const match = text.match(pattern.re)
    const value = cleanExtractedGrade(match?.[1] || '')
    if (value) return `${pattern.label}: ${value}`
  }

  const percentageNearGrade = text.match(/(?:final|overall|degree|graduation|معدل|تقدير|النتيجة|النتيجه)[^0-9%]{0,40}([0-9]{2,3}(?:[\.,][0-9]{1,2})?\s*%)/i)
  if (percentageNearGrade?.[1]) return `النتيجة النهائية: ${cleanExtractedGrade(percentageNearGrade[1])}`
  return null
}

function nonAdmissionAttachmentReason(f?: AdmissionFileEvidence | null): string | null {
  if (!f || isVisionUnavailable(f)) return null
  const visible = [
    safeVisibleContent(f),
    f.ocrRead?.docTypeDetected,
    f.ocrRead?.qualityNote,
    f.ocrRead?.matchNote,
  ].filter(Boolean).join(' ')
  const n = normalize(visible)

  const admissionReviewUiScreen = /تحليل كل مرفق|ملاحظات وتقييم خبير|تقييم خبير الذكاء|درجه توافق الملف|درجة توافق الملف|توصيه خبير|توصية خبير|لا يحتسب كمرفق قبول|واجهه نظام|واجهة نظام/.test(n)
  if (admissionReviewUiScreen) {
    return 'المرفق عبارة عن لقطة شاشة من واجهة النظام أو تقرير التحليل نفسه، وليس المستند الأصلي؛ لا يُحتسب ضمن مرفقات القبول.'
  }

  const officialDocInsideScreenshot = hasOfficialAdmissionDocumentSignals(visible)

  if ((hasAny(visible, KEYWORDS.platformUi) || /لقطه شاشه|لقطة شاشة|سكرين|screenshot|webpage|website|صفحه ويب|صفحة ويب|واجهه نظام|واجهة نظام|لوحه تحكم|لوحة تحكم|vercel|deployments|environment variables/.test(n)) && !officialDocInsideScreenshot) {
    return 'المرفق عبارة عن لقطة شاشة من موقع/منصة/واجهة نظام، وليس شهادة أو هوية أو صورة شخصية أو سيرة ذاتية؛ لا يُحتسب ضمن مرفقات القبول.'
  }

  if (hasAny(visible, KEYWORDS.electronics)) {
    return 'المرفق يظهر جهازاً/أداة إلكترونية أو كتابة تقنية على جهاز، وليس صورة شخصية أو مستند قبول.'
  }

  if (/محادثه|محادثة|chat|رساله|رسالة|whatsapp|واتساب|browser|safari|chrome/.test(n) && !officialDocInsideScreenshot) {
    return 'المرفق يبدو لقطة محادثة أو متصفح، وليس مستند قبول رسمي.'
  }

  return null
}

function detectAdmissionDocumentKind(f: AdmissionFileEvidence): { kind: DetectedDocKind; reason: string } {
  if (isVisionUnavailable(f)) {
    return { kind: 'UNVERIFIED', reason: 'لم تكتمل قراءة الصورة آلياً الآن' }
  }

  const nonDoc = nonAdmissionAttachmentReason(f)
  if (nonDoc) return { kind: 'NON_ADMISSION', reason: nonDoc }

  const visual = visualTruthBlob(f)
  const negative = negativeVisualCues(f)
  const n = normalize(`${visual} ${negative}`)
  const contradiction = hasContradictingVisualEvidence(f)
  if (contradiction) return { kind: 'OTHER_DOCUMENT', reason: contradiction }

  if (hasAny(visual, KEYWORDS.logo) && !hasOfficialAdmissionDocumentSignals(visual)) {
    return { kind: 'LOGO', reason: 'ظهر أنه شعار/ختم/رمز فقط وليس مستند قبول مكتمل' }
  }

  const scores: Record<'CV' | 'TRANSCRIPT' | 'DEGREE_CERTIFICATE' | 'ID' | 'PHOTO', number> = {
    CV: 0,
    TRANSCRIPT: 0,
    DEGREE_CERTIFICATE: 0,
    ID: 0,
    PHOTO: 0,
  }
  const reasons: Record<keyof typeof scores, string[]> = {
    CV: [],
    TRANSCRIPT: [],
    DEGREE_CERTIFICATE: [],
    ID: [],
    PHOTO: [],
  }
  const addEvidence = (kind: keyof typeof scores, points: number, reason: string) => {
    scores[kind] += points
    reasons[kind].push(reason)
  }

  // تصنيف متعدد المعايير: لا نقرر النوع من كلمة واحدة، لأن السيرة قد تحتوي MBA، والشهادة قد تحتوي Nationality.
  const cvTitleSignal = /\bcv\b|resume|curriculum vitae|(?:ال)?سير[هة]\s+(?:ال)?ذاتي[هة]/.test(n) || hasAny(visual, KEYWORDS.cvDoc)
  const cvSectionCount = [
    /البيانات\s+(?:الشخصيه|الشخصية)|personal\s+information/.test(n),
    /work experience|professional experience|employment|الخبرات\s+(?:العمليه|العملية)|خبرات\s+عملية/.test(n),
    /training\s*&\s*work experience|courses|workshops|الدورات|ورش/.test(n),
    /skills|other skills|المهارات/.test(n),
    /objective|interests|الهدف|الاهتمامات/.test(n),
  ].filter(Boolean).length
  if (cvTitleSignal) addEvidence('CV', 10, 'عنوان/بنية سيرة ذاتية صريحة')
  if (cvSectionCount >= 2) addEvidence('CV', 6, 'أقسام سيرة ذاتية متعددة')
  else if (cvSectionCount === 1) addEvidence('CV', 3, 'خبرات/مهارات/دورات أو بيانات شخصية')
  if (/email|gmail|hotmail|@|phone|mobile|الهاتف|البريد/.test(n)) addEvidence('CV', 1, 'بيانات تواصل داخل مستند مهني')

  if (hasAny(visual, KEYWORDS.transcriptDoc) || /transcript|academic record|grade report|كشف علامات|كشف درجات|marks|gpa|المعدل|الساعات المعتمده|الساعات المعتمدة|course title|semester/.test(n)) addEvidence('TRANSCRIPT', 6, 'كشف علامات/سجل أكاديمي')
  if (/average|grade|percentage|النسبه|النسبة|المجموع|تقدير|معدل|82\.4/.test(n)) addEvidence('TRANSCRIPT', 3, 'معدل/درجات/نسبة')

  if (hasAny(visual, KEYWORDS.degreeDoc) || /certificate|certifies|fulfilled the requirements|awarded|granted|graduation|شهاده|شهادة|تشهد|منح|حصل على/.test(n)) addEvidence('DEGREE_CERTIFICATE', 5, 'صياغة شهادة أو منح مؤهل')
  if (hasAny(visual, KEYWORDS.bachelor) || hasAny(visual, KEYWORDS.master) || hasAny(visual, KEYWORDS.phd) || hasAny(visual, KEYWORDS.highSchool)) addEvidence('DEGREE_CERTIFICATE', 4, 'مستوى مؤهل دراسي')
  if (/university|academy|faculty|college|institute|school|dean|president|جامعه|جامعة|كليه|كلية|اكاديميه|أكاديمية|اكاديمية|مدرسه|مدرسة|عميد|رئيس/.test(n)) addEvidence('DEGREE_CERTIFICATE', 3, 'جهة تعليمية')

  if (hasAny(visual, KEYWORDS.idDoc) || /national\s*id|passport|رقم جواز|رقم الهويه|رقم الهوية|identity card|id card|passport no|document number|id no|authority/.test(n)) addEvidence('ID', 7, 'رقم/نوع هوية أو جواز رسمي')
  if (/date of birth|place of birth|الجنسية|الجنسيه|nationality|gender/.test(n)) addEvidence('ID', 1, 'بيانات شخصية تظهر أيضاً في مستندات أخرى')

  if (/صوره شخصيه|صورة شخصية|وجه شخص|وجه واضح|صوره وجه|صورة وجه|headshot|portrait photo|personal photo|passport photo/.test(n) || hasAny(visual, KEYWORDS.photoDoc)) addEvidence('PHOTO', 6, 'صورة وجه/بورتريه')

  // لا نسمح لمؤشرات الشهادة داخل CV أن تغلب CV إذا كانت بنية السيرة واضحة.
  if (scores.CV >= 6 && scores.CV >= scores.DEGREE_CERTIFICATE - 1 && scores.CV >= scores.TRANSCRIPT - 1 && scores.ID < 7) {
    return { kind: 'CV', reason: `تقييم متعدد المعايير: ${reasons.CV.join('، ')}` }
  }

  const ranked = (Object.keys(scores) as (keyof typeof scores)[])
    .map((kind) => ({ kind, score: scores[kind], reason: reasons[kind].join('، ') }))
    .sort((a, b) => b.score - a.score)
  const best = ranked[0]
  const second = ranked[1]

  if (best.score >= 6 && best.score >= second.score + 2) {
    return { kind: best.kind, reason: `تقييم متعدد المعايير (${best.score} نقطة): ${best.reason}` }
  }
  if (best.score >= 8 && best.score > second.score) {
    return { kind: best.kind, reason: `تقييم متعدد المعايير (${best.score} نقطة): ${best.reason}` }
  }

  const explicitFaceSignal = scores.PHOTO >= 6
  const negativePhoto = /تصميم|رمزي|ديني|شعار|ليست صوره شخصيه|ليست صورة شخصية|not a personal photo/.test(n)
  if (explicitFaceSignal && !negativePhoto && scores.ID < 7 && scores.DEGREE_CERTIFICATE < 6 && scores.TRANSCRIPT < 6 && scores.CV < 6) {
    return { kind: 'PHOTO', reason: 'تم التعرف على صورة وجه شخصية فعلية بدون مؤشرات مستند رسمي آخر' }
  }

  if ((f.textSnippet || f.ocrRead?.extractedText || '').replace(/\s+/g, '').length >= 30 || f.ocrRead?.readable) {
    return { kind: 'OTHER_DOCUMENT', reason: 'تمت قراءة الملف لكنه لا يطابق الأنواع المطلوبة بوضوح' }
  }

  return { kind: 'UNVERIFIED', reason: 'لم يظهر دليل كافٍ لتحديد نوع المستند' }
}

function kindSatisfiesRequirement(expectedType: string, kind: DetectedDocKind): boolean {
  if (expectedType === 'DEGREE') return kind === 'DEGREE_CERTIFICATE' || kind === 'TRANSCRIPT'
  if (expectedType === 'ID') return kind === 'ID'
  if (expectedType === 'CV') return kind === 'CV'
  if (expectedType === 'PHOTO') return kind === 'PHOTO'
  return kind === 'OTHER_DOCUMENT'
}

function isImageFile(f: AdmissionFileEvidence): boolean {
  return f.mimeType.startsWith('image/')
}

function fileIdentityKey(f: AdmissionFileEvidence): string {
  const storage = `${f.storageProvider || ''}:${f.storageKey || ''}:${f.fileUrl || ''}`.trim()
  if (storage.replace(/[:]/g, '')) return normalize(storage)
  return normalize(`${f.fileName}|${f.mimeType}|${f.size}`)
}

function isMultiPageContainer(f: AdmissionFileEvidence): boolean {
  return /pdf/i.test(f.mimeType) || /\.pdf$/i.test(f.fileName)
}

function duplicateFileReason(f: AdmissionFileEvidence, duplicateKeys: Set<string>): string | null {
  if (!duplicateKeys.has(fileIdentityKey(f))) return null
  if (isMultiPageContainer(f)) return null
  return 'تم رفع نفس الملف في أكثر من خانة مطلوبة. لا يُحتسب الملف الواحد لتلبية عدة متطلبات إلا إذا كان PDF متعدد الصفحات ومقروءاً بوضوح.'
}

function expectedDocMatches(expectedType: string, f: AdmissionFileEvidence): { ok: boolean; problem: boolean; reason: string } {
  if (isVisionUnavailable(f)) {
    return {
      ok: false,
      problem: false,
      reason: 'وصل المرفق، لكن قارئ الصور لم يكمل التحليل بسبب انشغال الخدمة أو تعذر مؤقت؛ لا يُحتسب كمطابق قبل إعادة التحليل أو المراجعة اليدوية.',
    }
  }

  const expectedKey = expectedType === 'DEGREE' ? 'DEGREE' : expectedType === 'ID' ? 'ID' : expectedType === 'CV' ? 'CV' : expectedType === 'PHOTO' ? 'PHOTO' : undefined
  const contradiction = expectedKey ? hasContradictingVisualEvidence(f, expectedKey) : null
  if (contradiction) return { ok: false, problem: true, reason: contradiction }

  const actual = detectAdmissionDocumentKind(f)
  if (actual.kind === 'NON_ADMISSION' || actual.kind === 'LOGO') {
    return { ok: false, problem: true, reason: actual.reason }
  }

  if (actual.kind === 'UNVERIFIED') {
    return { ok: false, problem: false, reason: actual.reason }
  }

  if (expectedType === 'PHOTO') {
    if (!isImageFile(f)) return { ok: false, problem: true, reason: 'الصورة الشخصية يجب أن تكون ملف صورة واضحاً' }
    if (actual.kind === 'PHOTO') return { ok: true, problem: false, reason: `النوع الحقيقي المكتشف: ${DETECTED_KIND_AR[actual.kind]} — ${actual.reason}` }
    return { ok: false, problem: true, reason: `المطلوب صورة شخصية، لكن النوع الحقيقي المكتشف: ${DETECTED_KIND_AR[actual.kind]} — ${actual.reason}` }
  }

  if (expectedType === 'DEGREE') {
    if (actual.kind === 'DEGREE_CERTIFICATE' || actual.kind === 'TRANSCRIPT') {
      const degree = degreeFromEvidence(f)
      return {
        ok: true,
        problem: false,
        reason: degree !== 'NONE'
          ? `النوع الحقيقي المكتشف: ${DETECTED_KIND_AR[actual.kind]} — يظهر مؤهل: ${EDUCATION_AR[degree] || degree}`
          : `النوع الحقيقي المكتشف: ${DETECTED_KIND_AR[actual.kind]} — ${actual.reason}`,
      }
    }
    return { ok: false, problem: true, reason: `المطلوب شهادة/كشف درجات، لكن النوع الحقيقي المكتشف: ${DETECTED_KIND_AR[actual.kind]} — ${actual.reason}` }
  }

  if (expectedType === 'ID') {
    if (actual.kind === 'ID') return { ok: true, problem: false, reason: `النوع الحقيقي المكتشف: ${DETECTED_KIND_AR[actual.kind]} — ${actual.reason}` }
    return { ok: false, problem: true, reason: `المطلوب هوية/جواز، لكن النوع الحقيقي المكتشف: ${DETECTED_KIND_AR[actual.kind]} — ${actual.reason}` }
  }

  if (expectedType === 'CV') {
    if (actual.kind === 'CV') return { ok: true, problem: false, reason: `النوع الحقيقي المكتشف: ${DETECTED_KIND_AR[actual.kind]} — ${actual.reason}` }
    return { ok: false, problem: true, reason: `المطلوب سيرة ذاتية، لكن النوع الحقيقي المكتشف: ${DETECTED_KIND_AR[actual.kind]} — ${actual.reason}` }
  }

  const readable = f.textSnippet.length >= 30 || !!f.ocrRead?.readable
  return { ok: readable, problem: false, reason: readable ? 'مرفق قابل للقراءة' : 'غير قابل للتحقق آلياً' }
}

function fileDetail(f: AdmissionFileEvidence, extra?: string): string {
  const actual = detectAdmissionDocumentKind(f)
  const actualLabel = ` — النوع الحقيقي المكتشف: ${DETECTED_KIND_AR[actual.kind]}`
  const base = `مرفوع (${f.fileName} — ${Math.ceil(f.size / 1024)}ك.ب)${actualLabel}`
  const visibleText = safeVisibleContent(f).replace(/\s+/g, ' ').trim().slice(0, 220)
  const read = isVisionUnavailable(f)
    ? ` — لم تكتمل قراءة الصورة آلياً الآن — ${f.ocrRead?.qualityNote || f.textNote || 'أعد التحليل لاحقاً أو راجعها يدوياً'}`
    : f.textSnippet.length >= 30
      ? ` — تمت قراءة المحتوى آلياً (${f.textReader})${visibleText ? ` — محتوى ظاهر: ${visibleText}` : ''}`
      : f.ocrRead
        ? ` — نتيجة الرؤية: ${f.ocrRead.docTypeDetected || 'غير محدد'}${visibleText ? ` — محتوى/وصف ظاهر: ${visibleText}` : ''}${f.ocrRead.qualityNote ? ` — ${f.ocrRead.qualityNote}` : ''}`
        : ` — ${f.textNote || 'غير قابل للقراءة الآلية'}`
  return `${base}${read}${extra ? ` — ${extra}` : ''}`
}

function sharedNameStatus(fullName: string, f: AdmissionFileEvidence): AdmissionDocumentAnalysis['belongsToStudent'] {
  const actual = detectAdmissionDocumentKind(f)
  if (actual.kind === 'PHOTO') {
    // الصورة الشخصية لا تحتوي عادة اسماً مكتوباً؛ تُقبل كصورة ولا نجعل عدم وجود الاسم سبباً لرفضها.
    return 'UNVERIFIED'
  }
  const nameOnDoc = f.ocrRead?.nameOnDoc || ''
  const content = `${safeVisibleContent(f)} ${nameOnDoc}`
  const matched = flexibleNameMatch(fullName, content)
  return matched.status
}

function programRelevanceStatus(program: string, expectedType: string, f: AdmissionFileEvidence, detected: DetectedDocKind): AdmissionDocumentAnalysis['relatedToProgram'] {
  if (detected === 'NON_ADMISSION' || detected === 'LOGO') return 'NO'
  if (['ID', 'PHOTO'].includes(expectedType) || detected === 'ID' || detected === 'PHOTO') return 'YES'
  const content = normalize(`${safeVisibleContent(f)} ${f.ocrRead?.degreeMentioned || ''} ${f.ocrRead?.institution || ''}`)
  const programWords = normalize(program).split(' ').filter((w) => w.length > 3)
  if (programWords.some((w) => content.includes(w))) return 'YES'
  if (detected === 'CV' || detected === 'DEGREE_CERTIFICATE' || detected === 'TRANSCRIPT') return 'UNVERIFIED'
  return 'UNVERIFIED'
}

function buildDocumentAnalyses(app: { fullName: string; program: string }, files: AdmissionFileEvidence[]): AdmissionDocumentAnalysis[] {
  return files.map((f) => {
    const detected = detectAdmissionDocumentKind(f)
    const expected = expectedDocMatches(f.docType, f)
    const visible = safeVisibleContent(f).trim()
    const readable = !isVisionUnavailable(f) && (visible.length >= 30 || !!f.ocrRead?.readable || detected.kind === 'PHOTO')
    const clearEnough = expected.ok && readable
    const belongsToStudent = sharedNameStatus(app.fullName, f)
    const relatedToProgram = programRelevanceStatus(app.program, f.docType, f, detected.kind)
    const finalGradeExtracted = extractCredentialFinalGrade(f)
    const reasons = [
      detected.reason,
      expected.reason,
      finalGradeExtracted ? `المعدل/التقدير النهائي المقروء من الشهادة: ${finalGradeExtracted}` : null,
      f.ocrRead?.qualityNote || f.textNote,
      belongsToStudent === 'NO' ? 'الاسم المقروء لا يطابق اسم المتقدم بما يكفي' : null,
      relatedToProgram === 'NO' ? 'المرفق لا يرتبط بمتطلبات القبول أو البرنامج' : null,
    ].filter(Boolean).map((x) => String(x).slice(0, 280))

    let coverage = 0
    if (detected.kind === 'NON_ADMISSION' || detected.kind === 'LOGO') coverage = 5
    else if (expected.ok) coverage = 78
    else if (expected.problem) coverage = 25
    else if (readable) coverage = 45
    else coverage = 15
    if (clearEnough) coverage += 10
    if (belongsToStudent === 'YES') coverage += 7
    if (belongsToStudent === 'NO') coverage -= 20
    if (relatedToProgram === 'YES') coverage += 5
    if (relatedToProgram === 'NO') coverage -= 15
    coverage = Math.max(0, Math.min(100, Math.round(coverage)))

    const recommendation: AdmissionDocumentAnalysis['recommendation'] =
      detected.kind === 'NON_ADMISSION' || detected.kind === 'LOGO'
        ? 'IGNORE_AS_NON_ADMISSION'
        : expected.problem || belongsToStudent === 'NO' || relatedToProgram === 'NO'
          ? 'REQUEST_REPLACEMENT'
          : clearEnough
            ? 'ACCEPT_AS_EVIDENCE'
            : 'REQUEST_CLEARER_COPY'

    return {
      fileName: f.fileName,
      declaredType: f.docType,
      declaredLabel: DOC_TYPE_AR[f.docType] || f.docType,
      detectedKind: detected.kind,
      detectedLabel: DETECTED_KIND_AR[detected.kind],
      reader: f.textReader,
      readable,
      clearEnough,
      belongsToStudent,
      relatedToProgram,
      coverage,
      coverageReason: reasons.join(' — ').slice(0, 900),
      finalGradeExtracted,
      recommendation,
      reasons,
    }
  })
}

function docAnalysisSatisfiesRequirement(expectedType: string, a: AdmissionDocumentAnalysis): boolean {
  if (a.declaredType === expectedType) return true
  if (expectedType === 'DEGREE') return a.detectedKind === 'DEGREE_CERTIFICATE' || a.detectedKind === 'TRANSCRIPT'
  if (expectedType === 'ID') return a.detectedKind === 'ID'
  if (expectedType === 'CV') return a.detectedKind === 'CV'
  if (expectedType === 'PHOTO') return a.detectedKind === 'PHOTO'
  return false
}

function requirementWeight(type: string): number {
  if (type === 'DEGREE') return 35
  if (type === 'ID') return 25
  if (type === 'CV') return 15
  if (type === 'PHOTO') return 10
  if (type === 'TRANSCRIPT') return 20
  return 10
}

function requirementCoverageMap(requiredDocuments: string[] | undefined, analyses: AdmissionDocumentAnalysis[]): Record<string, number> {
  const reqs = Array.isArray(requiredDocuments) ? requiredDocuments : DEFAULT_REQUIRED_DOCS
  const out: Record<string, number> = {}
  for (const req of reqs) {
    const best = analyses
      .filter((a) => docAnalysisSatisfiesRequirement(req, a))
      .reduce((m, a) => Math.max(m, Number(a.coverage) || 0), 0)
    out[req] = best
  }
  return out
}

function weightedDocumentFitScore(requiredDocuments: string[] | undefined, analyses: AdmissionDocumentAnalysis[]): number {
  const reqs = Array.isArray(requiredDocuments) ? requiredDocuments : DEFAULT_REQUIRED_DOCS
  if (!reqs.length) return 0
  const coverage = requirementCoverageMap(reqs, analyses)
  let totalWeight = 0
  let sum = 0
  for (const req of reqs) {
    const w = requirementWeight(req)
    totalWeight += w
    sum += (coverage[req] || 0) * w
  }
  return Math.round(sum / Math.max(1, totalWeight))
}

function criticalAdmissionDocsOk(requiredDocuments: string[] | undefined, analyses: AdmissionDocumentAnalysis[]): boolean {
  const reqs = Array.isArray(requiredDocuments) ? requiredDocuments : DEFAULT_REQUIRED_DOCS
  const coverage = requirementCoverageMap(reqs, analyses)
  const critical = reqs.filter((r) => r === 'DEGREE' || r === 'ID')
  return critical.every((r) => (coverage[r] || 0) >= 65)
}

function weakRequiredDocumentsCount(requiredDocuments: string[] | undefined, analyses: AdmissionDocumentAnalysis[]): number {
  const reqs = Array.isArray(requiredDocuments) ? requiredDocuments : DEFAULT_REQUIRED_DOCS
  const coverage = requirementCoverageMap(reqs, analyses)
  return reqs.filter((r) => (coverage[r] || 0) < 60).length
}

function worseVerdict(a: Verdict, b: Verdict): Verdict {
  const order: Verdict[] = ['RECOMMEND_APPROVE', 'INSUFFICIENT_DATA', 'NEEDS_CLARIFICATION', 'RECOMMEND_REJECT']
  return order.indexOf(a) >= order.indexOf(b) ? a : b
}

const VERDICT_AR: Record<Verdict, string> = {
  RECOMMEND_APPROVE: 'يوصى بالاعتماد',
  NEEDS_CLARIFICATION: 'ملاحظات تحتاج مراجعة قبل الاعتماد',
  RECOMMEND_REJECT: 'يوصى بمراجعة جدية قبل الاعتماد — نواقص جوهرية',
  INSUFFICIENT_DATA: 'بيانات غير كافية للتحليل — اطلب استكمال الملف',
}

function computeRuleScore(args: {
  checklist: ChecklistItem[]
  findings: Finding[]
  hardProblems: number
  unverifiableRequired: number
  requiredFound: number
  requiredTotal: number
  fileCount: number
  docTextFound: boolean
}): { score: number; verdict: Verdict } {
  if (args.requiredTotal === 0) return { score: 85, verdict: 'RECOMMEND_APPROVE' }
  if (args.fileCount === 0) return { score: 0, verdict: 'INSUFFICIENT_DATA' }

  const missing = args.checklist.filter((c) => c.status === 'MISSING').length
  const problem = args.checklist.filter((c) => c.status === 'PROBLEM').length
  const unverified = args.checklist.filter((c) => c.status === 'UNVERIFIED').length
  const high = args.findings.filter((f) => f.severity === 'HIGH').length
  const medium = args.findings.filter((f) => f.severity === 'MEDIUM').length
  const onlyVisionUnavailable = missing === 0 && problem === 0 && args.hardProblems === 0 && unverified > 0 && args.requiredFound === 0

  const coverageBase = Math.round((args.requiredFound / Math.max(1, args.requiredTotal)) * 100)
  let score = coverageBase
  score -= missing * 18 + problem * 20 + unverified * 9 + high * 12 + medium * 4 + args.hardProblems * 4

  if (!args.docTextFound && !onlyVisionUnavailable) score = Math.min(score, 20)
  if (args.requiredFound === 0 && !onlyVisionUnavailable) score = Math.min(score, 10)
  if (problem > 0) score = Math.min(score, 45)
  if (missing > 0) score = Math.min(score, 55)
  if (args.unverifiableRequired >= 2) score = Math.min(score, 58)
  if (onlyVisionUnavailable) score = Math.max(score, 35)
  if (args.hardProblems >= 3) score = Math.min(score, 30)
  if (args.requiredFound > 0) {
    const partialCoverageFloor = args.hardProblems >= 3 || problem > 0
      ? Math.min(45, Math.max(20, Math.round(coverageBase * 0.8)))
      : Math.min(60, Math.max(25, Math.round(coverageBase * 0.85)))
    score = Math.max(score, partialCoverageFloor)
  }
  if (args.requiredFound === args.requiredTotal && args.hardProblems === 0 && problem === 0 && missing === 0 && unverified === 0) score = Math.max(score, 82)

  score = Math.max(0, Math.min(100, Math.round(score)))

  let verdict: Verdict
  if (score >= 78 && args.hardProblems === 0 && missing === 0 && problem === 0 && args.unverifiableRequired === 0) verdict = 'RECOMMEND_APPROVE'
  else if (onlyVisionUnavailable) verdict = 'NEEDS_CLARIFICATION'
  else if (score < 25 || problem >= 2 || args.hardProblems >= 3) verdict = 'RECOMMEND_REJECT'
  else verdict = 'NEEDS_CLARIFICATION'

  return { score, verdict }
}

function runRules(app: {
  fullName: string
  education: string
  program: string
  programCategory: string
  nationalId?: string | null
  birthDate?: Date | null
  country?: string | null
  rules: AdmissionRules
  files: AdmissionFileEvidence[]
}): RuleResult {
  const rules = app.rules
  const checklist: ChecklistItem[] = []
  const findings: Finding[] = []
  let hardProblems = 0
  let unverifiableRequired = 0
  let docTextFound = false
  let requiredFound = 0

  const reqDocs = Array.isArray(rules.requiredDocuments) ? rules.requiredDocuments : DEFAULT_REQUIRED_DOCS
  const isServiceRules = app.programCategory === 'SERVICE' || rules.minEducation === 'NONE'
  const fileGroups = new Map<string, AdmissionFileEvidence[]>()
  for (const f of app.files) {
    const key = fileIdentityKey(f)
    fileGroups.set(key, [...(fileGroups.get(key) || []), f])
  }
  const duplicateKeys = new Set<string>()
  for (const [key, group] of fileGroups.entries()) {
    const slots = new Set(group.map((f) => f.docType))
    if (group.length > 1 && slots.size > 1 && !group.some(isMultiPageContainer)) duplicateKeys.add(key)
  }
  if (duplicateKeys.size) {
    findings.push({ severity: 'HIGH', title: 'تكرار نفس الملف في عدة خانات', detail: 'تم استخدام نفس الملف لتلبية أكثر من متطلب. يجب رفع كل مستند في خانته الصحيحة، ولا يُقبل التكرار إلا لملف PDF متعدد الصفحات واضح.' })
    hardProblems++
  }

  for (const type of reqDocs) {
    const label = DOC_TYPE_AR[type] || type
    const declaredCandidates = app.files.filter((f) => f.docType === type)
    const autoDetectedCandidates = app.files.filter((f) => {
      if (f.docType === type) return false
      const actual = detectAdmissionDocumentKind(f)
      return kindSatisfiesRequirement(type, actual.kind)
    })
    const candidates = [...declaredCandidates, ...autoDetectedCandidates]
    if (candidates.length === 0) {
      checklist.push({ requirement: label, status: 'MISSING', detail: 'لم يُرفع أو يُكتشف هذا المستند آلياً ضمن المرفقات (مطلوب وفق قواعد قبول البرنامج)' })
      hardProblems++
      continue
    }

    const evaluated = candidates.map((f) => {
      const duplicateReason = duplicateFileReason(f, duplicateKeys)
      return { f, match: duplicateReason ? { ok: false, problem: true, reason: duplicateReason } : expectedDocMatches(type, f) }
    })
    const good = evaluated.find((x) => x.match.ok)
    const bad = evaluated.find((x) => x.match.problem)

    if (good) {
      requiredFound++
      if (type !== 'PHOTO') docTextFound = true
      const placementNote = good.f.docType === type ? '' : `تم اكتشافه آلياً رغم أنه مرفوع تحت خانة «${DOC_TYPE_AR[good.f.docType] || good.f.docType}»`
      checklist.push({ requirement: label, status: 'FOUND', detail: fileDetail(good.f, [good.match.reason, placementNote].filter(Boolean).join(' — ')) })
    } else if (bad) {
      checklist.push({ requirement: label, status: 'PROBLEM', detail: fileDetail(bad.f, bad.match.reason) })
      findings.push({ severity: 'HIGH', title: `المرفق لا يطابق: ${label}`, detail: bad.match.reason })
      hardProblems++
    } else {
      const f = candidates[0]
      checklist.push({ requirement: label, status: 'UNVERIFIED', detail: fileDetail(f, evaluated[0]?.match.reason || 'غير قابل للتحقق الآلي') })
      unverifiableRequired++
    }
  }

  if (!isServiceRules) {
  const degreeFiles = app.files.filter((f) => f.docType === 'DEGREE' || kindSatisfiesRequirement('DEGREE', detectAdmissionDocumentKind(f).kind))
  const bestDegree = degreeFiles
    .map((f) => ({ f, degree: degreeFromEvidence(f) }))
    .sort((a, b) => (EDU_RANK[b.degree] || 0) - (EDU_RANK[a.degree] || 0))[0]

  const cat = app.programCategory
  const eduRank = EDU_RANK[app.education] ?? 0
  const minRank = EDU_RANK[rules.minEducation || 'HIGH_SCHOOL'] ?? 1
  const minLabel = EDUCATION_AR[rules.minEducation || 'HIGH_SCHOOL'] || rules.minEducation || 'الثانوية'
  const detectedRank = EDU_RANK[bestDegree?.degree || 'NONE'] || 0

  if (cat === 'DOCTORATE' && rules.requireMasterForDoctorate) {
    const declaredMaster = app.education === 'MASTER' || app.education === 'PHD'
    const detectedMaster = detectedRank >= EDU_RANK.MASTER

    checklist.push({
      requirement: 'المؤهل المطلوب للدكتوراة: ماجستير مهني أو أكاديمي' + (rules.allowExperienceEquivalency ? ' (أو معادلة خبرات موثقة)' : ''),
      status: declaredMaster ? 'FOUND' : app.education === 'BACHELOR' && rules.allowExperienceEquivalency ? 'UNVERIFIED' : 'PROBLEM',
      detail: declaredMaster
        ? 'الطالب أعلن حيازة ماجستير/دراسات عليا'
        : app.education === 'BACHELOR' && rules.allowExperienceEquivalency
          ? `أعلن بكالوريوس فقط — يمكن النظر بمعادلة خبرات إذا ثبتت خبرة لا تقل عن ${rules.minYearsExperience || 8} سنوات`
          : `أعلن: ${EDUCATION_AR[app.education] || app.education} — أقل من المطلوب للدكتوراة`,
    })

    if (bestDegree) {
      checklist.push({
        requirement: 'التحقق من شهادة الدراسات العليا',
        status: detectedMaster ? 'FOUND' : bestDegree.degree === 'BACHELOR' ? 'PROBLEM' : 'UNVERIFIED',
        detail: detectedMaster
          ? `المرفق يثبت درجة ${EDUCATION_AR[bestDegree.degree] || bestDegree.degree}`
          : bestDegree.degree === 'BACHELOR'
            ? 'المرفق المقروء يثبت بكالوريوس فقط ولا يثبت ماجستير'
            : 'لم يظهر في مرفق الشهادة دليل واضح على وجود ماجستير',
      })
      if (!detectedMaster && bestDegree.degree === 'BACHELOR' && !rules.allowExperienceEquivalency) hardProblems++
      if (!detectedMaster && declaredMaster) unverifiableRequired++
    } else {
      checklist.push({ requirement: 'التحقق من شهادة الدراسات العليا', status: 'MISSING', detail: 'لم يُرفع مستند شهادة قابل للفحص' })
      hardProblems++
    }
  } else {
    const declaredOK = eduRank >= minRank
    checklist.push({
      requirement: `المؤهل المطلوب: ${minLabel} على الأقل`,
      status: declaredOK ? 'FOUND' : 'PROBLEM',
      detail: declaredOK ? `أعلن: ${EDUCATION_AR[app.education] || app.education}` : `أعلن: ${EDUCATION_AR[app.education] || app.education} — الحد الأدنى وفق قواعد البرنامج هو ${minLabel}`,
    })
    if (!declaredOK) hardProblems++

    if (bestDegree) {
      const matches = detectedRank >= minRank
      checklist.push({
        requirement: 'التحقق من نص/صورة الشهادة',
        status: detectedRank > 0 ? (matches ? 'FOUND' : 'PROBLEM') : 'UNVERIFIED',
        detail: detectedRank > 0
          ? matches
            ? `قرأ النظام من المرفق درجة ${EDUCATION_AR[bestDegree.degree] || bestDegree.degree} وهي مستوفية للحد الأدنى`
            : `قرأ النظام من المرفق درجة ${EDUCATION_AR[bestDegree.degree] || bestDegree.degree} وهي أقل من الحد الأدنى (${minLabel})`
          : 'لم يظهر في مرفق الشهادة دليل نصي واضح على المؤهل المطلوب',
      })
      if (detectedRank > 0 && !matches) hardProblems++
      if (detectedRank === 0) unverifiableRequired++
    }
  }
  }

  const minAge = rules.minAge || 16
  if (!isServiceRules && app.birthDate) {
    const age = (Date.now() - new Date(app.birthDate).getTime()) / (365.25 * 24 * 3600 * 1000)
    const ageR = Math.floor(age)
    if (ageR < minAge) {
      findings.push({ severity: 'HIGH', title: 'العمر أقل من الحد الأدنى وفق قواعد البرنامج', detail: `العمر ${ageR} سنة والحد الأدنى المحدد ${minAge} سنة` })
      hardProblems++
    } else if (app.education === 'MASTER' && ageR < 22) {
      findings.push({ severity: 'HIGH', title: 'تناقض العمر مع المؤهل', detail: `العمر ${ageR} سنة مع إعلان ماجستير — غير منطقي زمنياً` })
      hardProblems++
    } else if (app.education === 'BACHELOR' && ageR < 18) {
      findings.push({ severity: 'HIGH', title: 'تناقض العمر مع المؤهل', detail: `العمر ${ageR} سنة مع إعلان بكالوريوس — غير منطقي زمنياً` })
      hardProblems++
    }
  }

  const ocrName = app.files.find((f) => f.ocrRead?.readable && f.ocrRead.nameOnDoc)?.ocrRead?.nameOnDoc
  if (ocrName && app.fullName) {
    const script = (s: string) => /[\u0600-\u06ff]/.test(s) ? 'ar' : /[a-z]/i.test(s) ? 'en' : 'other'
    if (script(app.fullName) === script(ocrName)) {
      const normWords = (s: string) => normalize(s).split(' ').filter((w) => w.length > 1)
      const a = normWords(app.fullName)
      const b = normalize(ocrName)
      const shared = a.filter((w) => b.includes(w)).length
      if (a.length && shared < Math.ceil(a.length / 2)) {
        findings.push({ severity: 'MEDIUM', title: 'اختلاف الاسم مع المستند', detail: `الاسم المعلن «${app.fullName}» يختلف عن الاسم المقروء «${ocrName}» — يرجى التحقق` })
      }
    }
  }

  if (!isServiceRules && !app.nationalId?.trim()) {
    findings.push({ severity: 'MEDIUM', title: 'رقم الهوية/الجواز غير مذكور', detail: 'حقل الهوية فارغ رغم كونه إلزامياً' })
  }

  if (rules.customRules?.trim()) {
    checklist.push({ requirement: 'قواعد البرنامج المخصصة', status: 'UNVERIFIED', detail: `توجد قواعد مخصصة يجب مراجعتها مع الأدلة: ${rules.customRules.slice(0, 300)}` })
  }

  if (app.files.some((f) => hasAny(evidenceBlob(f), KEYWORDS.logo))) {
    findings.push({ severity: 'HIGH', title: 'مرفقات غير وثائقية', detail: 'رُصدت صور شعارات/رموز أو مرفقات لا تثبت المتطلبات؛ لا يجوز احتسابها كشهادة أو هوية أو سيرة ذاتية.' })
    hardProblems++
  }

  const scoreResult = computeRuleScore({
    checklist,
    findings,
    hardProblems,
    unverifiableRequired,
    requiredFound,
    requiredTotal: reqDocs.length,
    fileCount: app.files.length,
    docTextFound,
  })

  return {
    checklist,
    findings,
    hardProblems,
    unverifiableRequired,
    docTextFound,
    requiredFound,
    requiredTotal: reqDocs.length,
    deterministicScore: scoreResult.score,
    verdict: scoreResult.verdict,
  }
}

async function buildFileEvidence(files: {
  docType: string
  fileName: string
  mimeType: string
  size: number
  data: string | null
  storageProvider?: string | null
  storageKey?: string | null
  fileUrl?: string | null
}[]): Promise<AdmissionFileEvidence[]> {
  const out: AdmissionFileEvidence[] = []
  let textReads = 0
  let visionReads = 0

  for (const f of files) {
    let textSnippet = ''
    let textReader: AdmissionFileEvidence['textReader'] = 'EMPTY'
    let textNote = 'لم تتم قراءة الملف'
    let ocrRead: ImageDocRead | null = null

    const stored = await getFileBufferFromStorageOrBase64({
      provider: f.storageProvider,
      key: f.storageKey,
      url: f.fileUrl,
      data: f.data,
      mimeType: f.mimeType,
    })

    if (stored) {
      const buf = stored.buffer
      const effectiveMime = inferMimeFromFileName(f.fileName, stored.mimeType || f.mimeType || 'application/octet-stream')
      if (isVisualFile(effectiveMime, f.fileName) && effectiveMime.startsWith('image/') && visionReads < MAX_VISION_FILES) {
        visionReads++
        ocrRead = await readDocumentImage(buf, effectiveMime, f.docType, DOC_TYPE_AR[f.docType] || f.docType, f.fileName)
        textSnippet = ocrRead?.extractedText || ''
        textReader = 'IMAGE'
        textNote = ocrRead
          ? (ocrRead.readable ? 'تمت قراءة الصورة بالرؤية الذكية' : `تم فحص الصورة بالرؤية الذكية لكنها لا تثبت المطلوب: ${ocrRead.docTypeDetected || ocrRead.qualityNote}`)
          : 'تعذر فحص الصورة بالرؤية الذكية'
      } else if (textReads < MAX_TEXT_EVIDENCE_FILES) {
        textReads++
        const extracted = await extractDocumentText(buf, effectiveMime, f.fileName, 12000)
        textSnippet = extracted.text
        textReader = extracted.reader
        textNote = extracted.note

        // إذا كان PDF غير نصي أو تعذر استخراج نصه، نمرره إلى Gemini Vision/Document Understanding
        // حتى يصف ما بداخله ولا يبقى التقرير يقول فقط "تعذر القراءة".
        const isPdf = effectiveMime.includes('pdf') || /\.pdf$/i.test(f.fileName)
        if (!extracted.readable && isPdf && visionReads < MAX_VISION_FILES) {
          visionReads++
          ocrRead = await readDocumentImage(buf, effectiveMime || 'application/pdf', f.docType, DOC_TYPE_AR[f.docType] || f.docType, f.fileName)
          if (ocrRead?.extractedText) {
            textSnippet = ocrRead.extractedText
            textReader = 'IMAGE'
            textNote = ocrRead.readable ? 'تمت قراءة PDF بالرؤية الذكية' : `تم فحص PDF بالرؤية الذكية: ${ocrRead.docTypeDetected || ocrRead.qualityNote}`
          }
        }
      }
    }

    out.push({
      docType: f.docType,
      fileName: f.fileName,
      mimeType: inferMimeFromFileName(f.fileName, f.mimeType || 'application/octet-stream'),
      size: f.size,
      textSnippet,
      textReader,
      textNote,
      storageProvider: f.storageProvider,
      storageKey: f.storageKey,
      fileUrl: f.fileUrl,
      ocrRead,
    })
  }
  return out
}

function summarizeEvidence(files: AdmissionFileEvidence[]): string {
  return files.map((f, i) => {
    const label = DOC_TYPE_AR[f.docType] || f.docType
    const actual = detectAdmissionDocumentKind(f)
    const match = expectedDocMatches(f.docType, f)
    const text = safeVisibleContent(f).replace(/\s+/g, ' ').slice(0, 1000)
    const extractedFinalGrade = extractCredentialFinalGrade(f) || '-'
    const note = isVisionUnavailable(f)
      ? (f.ocrRead?.qualityNote || 'لم تكتمل قراءة الصورة آلياً الآن')
      : f.textNote
    return `ملف ${i + 1}: التصنيف المختار عند الرفع=${label}; النوع الحقيقي المكتشف=${DETECTED_KIND_AR[actual.kind]}; الاسم=${f.fileName}; النوع=${f.mimeType}; الحجم=${Math.ceil(f.size / 1024)}ك.ب; القارئ=${f.textReader}; نتيجة المطابقة=${match.ok ? 'مطابق' : match.problem ? 'مشكلة' : 'غير متحقق'}; المعدل/التقدير النهائي المقروء=${extractedFinalGrade}; السبب=${match.reason}; ملاحظة القراءة=${note}; مقتطف=${text || '-'}`
  }).join('\n')
}

function buildRuleSummary(rules: RuleResult): string {
  return [
    `نسبة التغطية القواعدية الصارمة: ${rules.deterministicScore}%`,
    `المتطلبات المطلوبة: ${rules.requiredTotal} — المستوفى فعلياً: ${rules.requiredFound}`,
    `مشاكل جوهرية: ${rules.hardProblems} — مستندات غير قابلة للتحقق: ${rules.unverifiableRequired}`,
    `يوجد دليل نصي/مرئي موثق غير الصورة الشخصية: ${rules.docTextFound ? 'نعم' : 'لا'}`,
  ].join('\n')
}

/** التحليل الذكي الكامل لطلب التحاق — مع تخزين مؤقت وإعادة تحليل اختيارية */
export async function analyzeAdmission(
  admissionId: string,
  opts?: { force?: boolean }
): Promise<{ review: AdmissionAIReview; cached: boolean }> {
  const app = await db.admissionApplication.findUnique({
    where: { id: admissionId },
    include: {
      programRef: { select: { titleAr: true, titleEn: true, description: true, category: true, slug: true, hours: true, admissionRules: true, _count: { select: { units: true } } } },
      files: { select: { id: true, docType: true, fileName: true, mimeType: true, size: true, data: true, storageProvider: true, storageKey: true, fileUrl: true } },
    },
  })
  if (!app) throw new Error('الطلب غير موجود')

  if (!opts?.force && app.aiReview && app.aiReviewedAt && Date.now() - new Date(app.aiReviewedAt).getTime() < CACHE_TTL_MS) {
    try {
      return { review: JSON.parse(app.aiReview) as AdmissionAIReview, cached: true }
    } catch (error) {
      console.warn('Failed to parse cached admission AI review; regenerating review.', error)
    }
  }

  const flow = getServiceFlow(app.programRef?.slug)
  const isStudyProgram = flow ? flow.isStudyProgram : app.programRef?.category !== 'SERVICE'
  const programRules = app.programRef?.admissionRules
    ? resolveRules(app.programRef?.category || 'DIPLOMA', app.programRef.admissionRules, isStudyProgram)
    : (buildServiceAdmissionDefaults(flow) || (isStudyProgram && app.programRef ? buildOfficialStudyAdmissionDefaults(app.programRef) : resolveRules(app.programRef?.category || 'DIPLOMA', app.programRef?.admissionRules, isStudyProgram)))
  const files = await buildFileEvidence(app.files)
  const rules = runRules({
    fullName: app.fullName,
    education: app.education,
    program: app.program,
    programCategory: app.programRef?.category || 'DIPLOMA',
    nationalId: app.nationalId,
    birthDate: app.birthDate,
    country: app.country,
    rules: programRules,
    files,
  })
  const documentAnalyses = buildDocumentAnalyses({ fullName: app.fullName, program: app.program }, files)
  const extractedGradeNotes = documentAnalyses
    .filter((d) => d.finalGradeExtracted)
    .map((d) => `${d.fileName}: ${d.finalGradeExtracted}`)
    .slice(0, 4)

  const cat = app.programRef?.category || 'DIPLOMA'
  const level = CATEGORY_AR[cat] || cat
  const evidence = [
    `اسم المتقدم: ${app.fullName}`,
    `البرنامج المتقدم له: ${app.program} (${level})`,
    `المؤهل المعلن: ${EDUCATION_AR[app.education] || app.education}`,
    `الدولة: ${app.country || '-'} — الهوية: ${app.nationalId || 'غير مذكورة'}`,
    app.birthDate ? `تاريخ الميلاد: ${new Date(app.birthDate).toLocaleDateString('ar-EG')} (العمر ${Math.floor((Date.now() - new Date(app.birthDate).getTime()) / (365.25 * 24 * 3600 * 1000))} سنة)` : 'تاريخ الميلاد: غير مذكور',
    '',
    'قواعد القبول المطبقة:',
    JSON.stringify(programRules, null, 1),
    '',
    'ملخص القواعد الصارمة:',
    buildRuleSummary(rules),
    '',
    'نتائج checklist القواعدية:',
    ...rules.checklist.map((c) => `- [${c.status}] ${c.requirement}: ${c.detail}`),
    ...rules.findings.map((f) => `- ملاحظة (${f.severity}): ${f.title} — ${f.detail}`),
    '',
    'قراءة كل المرفقات:',
    summarizeEvidence(files),
    app.notes ? `\nملاحظات كتبها المتقدم: ${app.notes.slice(0, 500)}` : '',
  ].join('\n')

  let review: AdmissionAIReview
  try {
    const raw = await textAiCompleteJson({
      system: 'أنت خبير قبول أكاديمي صارم، لا ترفع النسبة إلا إذا كانت الأدلة المقروءة تثبت المتطلبات فعلاً. أرجع JSON صالحاً فقط.',
      purpose: 'ANALYSIS',
      taskType: 'ADMISSION_REVIEW',
      routerPolicy: 'primary_first',
      excludeProviders: ['ZAI'], // التقييم النهائي لا يحتاج مفتاح Z-AI.
      temperature: 0.1,
      maxOutputTokens: 2400,
      history: [{ role: 'user', text: `حلل طلب الالتحاق التالي. اعتمد على الأدلة المقروءة فقط، ولا تعتبر اسم الملف وحده دليلاً. إذا كانت المرفقات شعارات أو صوراً غير وثائقية أو غير قابلة للقراءة فالنسبة يجب أن تكون منخفضة جداً ولا تتجاوز 20%.

${evidence}

قواعد حاسمة:
- RECOMMEND_APPROVE فقط إذا كل المستندات المطلوبة مقروءة ومطابقة، والمؤهل مستوفى.
- إذا مرفق مصنف شهادة وهو شعار/صورة/هوية أو لا يحتوي مؤهلاً واضحاً، اعتبره مشكلة جوهرية.
- إذا كانت الشهادة أو كشف العلامات ملتقطة من شاشة هاتف/عارض PDF لكنها تعرض اسم الطالب والجامعة/الدرجة بوضوح، فصنفها كدليل مؤهل مقبول مبدئياً مع طلب أصل/نسخة أوضح عند الحاجة، ولا ترفضها لمجرد أنها لقطة شاشة.
- طابق الاسم بمرونة بين العربية والإنجليزية؛ مثل «محمد/محمود/درويش/الهندي» يمكن أن تظهر في الوثيقة كـ Mohammed / M / D / Al Hindi أو صياغة لاتينية قريبة.
- الصورة الشخصية المقبولة هي صورة وجه واضحة؛ لا تجعل عدم وجود اسم مكتوب داخل الصورة سبباً لرفضها، بل اعتبر انتماءها للطالب غير متحقق فقط ويُربط بالهوية/الجواز.
- إذا مرفق مصنف هوية/جواز ولا يظهر هوية أو جواز، اعتبره مشكلة.
- إذا الصورة الشخصية ليست صورة وجه/بورتريه واضحة، اعتبرها مشكلة.
- لا تعط fitScore أعلى من نسبة التغطية القواعدية الصارمة المذكورة أعلاه إلا إذا كانت الأدلة تثبت ذلك بوضوح.

أجب بصيغة JSON فقط:
{"verdict":"RECOMMEND_APPROVE|NEEDS_CLARIFICATION|RECOMMEND_REJECT|INSUFFICIENT_DATA","fitScore":<0-100>,"summaryForAdmin":"<ملخص 2-4 جمل للإدارة>","findings":[{"severity":"HIGH|MEDIUM|LOW","title":"<عنوان>","detail":"<تفصيل>"}],"strengths":["<نقطة قوة حقيقية مثبتة فقط>"],"recommendedAction":"<توصية تنفيذية واحدة بالعربية>","requiredFromStudent":"<ما يُطلب من الطالب استكماله أو توضيحه إن وجد — أو سلسلة فارغة>"}`,
 }],
    })

    const jsonMatch = raw.match(/\{[\s\S]*\}/)
    if (!jsonMatch) throw new Error('NO_JSON')
    const parsed = JSON.parse(jsonMatch[0])

    const aiVerdict = (['RECOMMEND_APPROVE', 'NEEDS_CLARIFICATION', 'RECOMMEND_REJECT', 'INSUFFICIENT_DATA'].includes(parsed.verdict)
      ? parsed.verdict
      : 'NEEDS_CLARIFICATION') as Verdict
    const aiScore = Math.max(0, Math.min(100, Math.round(Number(parsed.fitScore) || 0)))

    const rulesFullySatisfied = rules.requiredFound === rules.requiredTotal && rules.hardProblems === 0 && rules.unverifiableRequired === 0 && rules.verdict === 'RECOMMEND_APPROVE'
    const mostlySatisfied = rules.requiredFound >= Math.max(1, rules.requiredTotal - 1) && rules.hardProblems === 0 && rules.deterministicScore >= 70
    const documentFitScore = weightedDocumentFitScore(programRules.requiredDocuments, documentAnalyses)
    const weakReqCount = weakRequiredDocumentsCount(programRules.requiredDocuments, documentAnalyses)
    const oneWeakNonCriticalDoc =
      criticalAdmissionDocsOk(programRules.requiredDocuments, documentAnalyses) &&
      weakReqCount <= 1 &&
      rules.requiredFound >= Math.max(1, rules.requiredTotal - 1) &&
      rules.hardProblems <= 1 &&
      documentFitScore >= 65

    let finalScore = Math.min(rules.deterministicScore, Number.isFinite(aiScore) ? aiScore : rules.deterministicScore)
    if (rules.requiredFound > 0 && app.files.length > 0) {
      const verifiedCoverageFloor = Math.min(65, Math.max(15, Math.round((rules.requiredFound / Math.max(1, rules.requiredTotal)) * 80), Math.round(documentFitScore * 0.6)))
      // لا نسمح لفشل أو تشدد النموذج اللغوي أن يحوّل تغطية قواعدية مثبتة إلى 0%.
      // النواقص تبقى في الحكم والملاحظات، لكن النسبة تعكس ما تم التحقق منه فعلاً.
      finalScore = Math.max(finalScore, Math.min(rules.deterministicScore || verifiedCoverageFloor, verifiedCoverageFloor))
    }
    if (mostlySatisfied || oneWeakNonCriticalDoc) {
      // الدرجة النهائية تمثل ملف القبول كله، وليست أقل مرفق منفرد.
      // إذا كانت الهوية والشهادة سليمتين وباقي الملفات قوية، لا نسمح لسيرة ذاتية ضعيفة/غير متحققة أن تسحب الطلب كله إلى 32%.
      // يبقى ضعف السيرة ملاحظة تفصيلية أو طلب استبدال، لكنه يخفض النتيجة بوزنه فقط.
      const weightedFloor = rulesFullySatisfied ? 78 : oneWeakNonCriticalDoc ? Math.max(65, Math.min(82, documentFitScore)) : 68
      const maxReasonablePenalty = rulesFullySatisfied ? 10 : oneWeakNonCriticalDoc ? 0 : 16
      finalScore = Math.max(finalScore, Math.max(weightedFloor, rules.deterministicScore - maxReasonablePenalty, documentFitScore))
      finalScore = Math.min(finalScore, 94)
    }
    let finalVerdict: Verdict = worseVerdict(rules.verdict, aiVerdict)
    if (oneWeakNonCriticalDoc && finalVerdict === 'RECOMMEND_REJECT') finalVerdict = 'NEEDS_CLARIFICATION'
    if (rulesFullySatisfied && aiVerdict !== 'RECOMMEND_REJECT') finalVerdict = 'RECOMMEND_APPROVE'
    if (rulesFullySatisfied && aiVerdict === 'RECOMMEND_REJECT') finalVerdict = 'NEEDS_CLARIFICATION'
    if (finalScore < 25) finalVerdict = app.files.length === 0 ? 'INSUFFICIENT_DATA' : 'RECOMMEND_REJECT'
    if (rules.hardProblems > 0 && finalVerdict === 'RECOMMEND_APPROVE') finalVerdict = 'NEEDS_CLARIFICATION'

    const aiFindings: Finding[] = (Array.isArray(parsed.findings) ? parsed.findings : [])
      .slice(0, 8)
      .map((f: any) => ({
        severity: ['HIGH', 'MEDIUM', 'LOW'].includes(f?.severity) ? f.severity : 'MEDIUM',
        title: String(f?.title || 'ملاحظة').slice(0, 120),
        detail: String(f?.detail || '').slice(0, 600),
      }))

    review = {
      verdict: finalVerdict,
      fitScore: finalScore,
      summaryForAdmin: [
        extractedGradeNotes.length ? `المعدل/التقدير النهائي المقروء من الشهادة: ${extractedGradeNotes.join(' | ')}.` : null,
        String(parsed.summaryForAdmin || '').slice(0, 1200) || `فحص قواعدي صارم: التغطية ${rules.deterministicScore}%.`,
      ].filter(Boolean).join(' '),
      checklist: rules.checklist,
      documentAnalyses,
      findings: [...rules.findings, ...aiFindings].slice(0, 14),
      strengths: (Array.isArray(parsed.strengths) ? parsed.strengths : []).slice(0, 5).map((s: any) => String(s).slice(0, 220)),
      recommendedAction: String(parsed.recommendedAction || '').slice(0, 600) || (finalVerdict === 'RECOMMEND_APPROVE' ? 'يمكن للإدارة اعتماد الطلب بعد مراجعة بشرية نهائية' : 'اطلب من الطالب رفع مستندات صحيحة ومقروءة ثم أعد التحليل'),
      engine: 'AI+RULES',
      analyzedAt: new Date().toISOString(),
    }

    const req = String(parsed.requiredFromStudent || '').trim()
    if (req && finalVerdict !== 'RECOMMEND_APPROVE') {
      review.findings.push({ severity: 'MEDIUM', title: 'مطلوب من الطالب', detail: req.slice(0, 600) })
    }
  } catch (e: any) {
    review = {
      verdict: rules.verdict,
      fitScore: rules.deterministicScore,
      summaryForAdmin: [
        extractedGradeNotes.length ? `المعدل/التقدير النهائي المقروء من الشهادة: ${extractedGradeNotes.join(' | ')}.` : null,
        `فحص آلي صارم بالقواعد: ${rules.requiredFound}/${rules.requiredTotal} متطلباً مستوفى. ` +
          (rules.hardProblems > 0 ? `توجد ${rules.hardProblems} مشكلة جوهرية.` : 'لم تُرصد مشاكل جوهرية بالقواعد.') +
          (rules.unverifiableRequired > 0 ? ` يوجد ${rules.unverifiableRequired} مرفق مطلوب غير قابل للتحقق.` : '') +
          ' (تعذر تحليل النموذج اللغوي — هذه نتيجة القواعد والقراءة الآلية فقط)',
      ].filter(Boolean).join(' '),
      checklist: rules.checklist,
      documentAnalyses,
      findings: rules.findings,
      strengths: rules.requiredFound > 0 ? ['توجد بعض المرفقات المطابقة والمقروءة'] : [],
      recommendedAction: rules.verdict === 'RECOMMEND_APPROVE' ? 'الملف مستوفٍ للقواعد — قرار الاعتماد للإدارة' : 'لا تعتمد الطلب قبل رفع مرفقات صحيحة ومقروءة وإعادة التحليل',
      engine: 'RULES_ONLY',
      analyzedAt: new Date().toISOString(),
    }
    console.error('admission-ai LLM failed:', String(e?.message || e).slice(0, 180))
  }

  await db.admissionApplication.update({
    where: { id: admissionId },
    data: {
      aiReview: JSON.stringify(review),
      aiVerdict: review.verdict,
      aiScore: review.fitScore,
      aiReviewedAt: new Date(),
    },
  })

  if (app.userId) {
    await updateStudentAcademicMemory(app.userId, {
      kind: 'FILE',
      persona: 'CHAT',
      programTitle: app.program,
      score: review.fitScore,
      passed: review.verdict === 'RECOMMEND_APPROVE',
      summary: `تحليل قبول ${app.reference}: ${review.verdict} — نسبة التغطية ${review.fitScore}%`,
      fileAnalysis: [
        `طلب الالتحاق ${app.reference} لبرنامج «${app.program}»`,
        `نسبة التغطية: ${review.fitScore}% — الحكم: ${review.verdict}`,
        review.summaryForAdmin,
        `تحليل المرفقات: ${review.documentAnalyses.map((d) => `${d.fileName}: ${d.detectedLabel} (${d.coverage}%) — ${d.recommendation}`).join(' | ')}`,
        `توصية الإدارة: ${review.recommendedAction}`,
      ].filter(Boolean).join('\n'),
      strengths: review.strengths,
      weaknesses: review.findings.slice(0, 8).map((f) => `${f.title}: ${f.detail}`),
      concepts: ['متطلبات القبول', 'توثيق المؤهلات', 'وضوح المرفقات'],
      nextActions: [review.recommendedAction],
    }).catch(() => {})
  }

  return { review, cached: false }
}

export async function clearAdmissionAiReviewCacheForProgram(programId: string) {
  if (!programId) return { count: 0 }
  const result = await db.admissionApplication.updateMany({
    where: { programId },
    data: {
      aiReview: null,
      aiVerdict: null,
      aiScore: null,
      aiReviewedAt: null,
    },
  })
  return { count: result.count }
}

export { VERDICT_AR }

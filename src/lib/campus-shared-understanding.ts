import { CAMPUS_TOOL_NAMES, type CampusToolName } from './campus-agent'
import { adminCountLabels, type CampusAdminField } from './campus-admin-fields'
import { supervisorCountLabels, type CampusSupervisorField } from './campus-supervisor-fields'
import { supervisorNavigationFields, type CampusSupervisorNavigationField } from './supervisor-service-target'
import { CAMPUS_STAFF_DATA_MAP, staffCardAllowsCandidate, staffOwnerOfTool } from './campus-staff-data-map'
import { responsibilities } from './campus-specialties'

export type CampusSharedRequest = { index: number; operationText: string; desk?: string }
export type CampusSharedContext = { question?: string; previous?: string }
export type CampusSharedComplete = (opts: {
  system: string
  history: { role: 'user'; text: string }[]
  temperature: number
  maxOutputTokens: number
  json: boolean
  purpose: 'CHAT'
  taskLevel: 'GENERAL'
  deadlineMs?: number
  validate?: (text: string) => void
}) => Promise<string>
export type CampusSharedUnderstanding = {
  selections: Map<number, CampusToolName>
  fields: Map<number, CampusAdminField | CampusSupervisorField | CampusSupervisorNavigationField>
  // Explicit AI decisions that must suppress any deterministic fallback
  // read for the same clause: negative/other-person clauses are excluded,
  // unknown or invalid choices clarify instead of reading a guessed service.
  blocked: Map<number, 'excluded' | 'clarify'>
  clauseDecisions: {
    index: number
    text: string
    service?: CampusToolName
    scope?: 'account' | 'programme' | 'public'
    field?: CampusAdminField | CampusSupervisorField | CampusSupervisorNavigationField
    blocked?: 'excluded' | 'clarify'
  }[]
}
const publicTools = new Set<CampusToolName>([
  'programs.catalog', 'scholarships.offers', 'admissions.application_help', 'support.access_help',
])
function allowedTools(role: string): CampusToolName[] {
  return CAMPUS_TOOL_NAMES.filter(tool => {
    if (publicTools.has(tool)) return true
    if (tool === 'admin.transactions') return role === 'ADMIN'
    if (tool === 'supervisor.students') return role === 'SUPERVISOR'
    if (tool === 'director.case') return ['STUDENT', 'VISITOR', 'SUPERVISOR'].includes(role)
    if (tool === 'today.tasks') return ['STUDENT', 'ADMIN', 'SUPERVISOR'].includes(role)
    if (tool === 'library.search' || tool === 'library.explain') return role !== 'GUEST'
    // A guest may name their supervisor/lecture so the server can
    // return the public access condition; the planner denies the
    // private read before any reader runs.
    if (tool === 'supervisor.notes' || tool === 'lectures.schedule')
      return ['STUDENT', 'GUEST', 'VISITOR', 'UNVERIFIED'].includes(role)
    if (['exams.attempts', 'exams.appeal_eligibility', 'training.plan', 'academic-record.transcript'].includes(tool))
      return role === 'STUDENT'
    return staffCardAllowsCandidate(tool, role)
  })
}
function serviceCatalog(role: string, desk?: string) {
  return allowedTools(role).map(tool => {
    const owner = staffOwnerOfTool(tool)
    return {
      service: tool,
      ownerDesk: owner?.desk,
      owner: owner?.roleAr,
      specialty: owner?.specialtyAr,
      currentDesk: !!desk && owner?.desk === desk,
      ...(tool === 'admin.transactions' ? { fields: adminCountLabels } : {}),
      ...(tool === 'supervisor.students' ? { fields: { ...supervisorCountLabels, ...supervisorNavigationFields } } : {}),
    }
  })
}
type Decision = {
  index: number
  text?: string
  polarity: 'positive' | 'negative' | 'unknown'
  owner: 'self' | 'public' | 'other' | 'unknown'
  service?: string
  scope?: string
  field?: string
  confidence?: number
}
function parseDecisions(text: string): Decision[] | undefined {
  try {
    const parsed = JSON.parse(text)
    if (!parsed || !Array.isArray(parsed.decisions)) return undefined
    return parsed.decisions
  } catch { return undefined }
}
/**
 * One shared understanding brain for every campus employee. Haris's
 * decision (Pachat seq1597-1608): the platform AI understands the
 * asker's full question text first, exactly as written, with no
 * deletion and no masking. The model only chooses a closed official
 * service/field; it cannot authorize a read. The server then
 * revalidates polarity, owner, role, specialty and field, fetches
 * the service from the question owner's own account/permissions, and
 * the platform AI composes the answer from those official facts.
 */
export async function selectCampusSharedUnderstanding(
  requests: readonly CampusSharedRequest[],
  role: string,
  complete: CampusSharedComplete,
  deadlineMs?: number,
  deskInstructions?: string,
  context?: CampusSharedContext,
): Promise<CampusSharedUnderstanding> {
  const selections = new Map<number, CampusToolName>()
  const fields = new Map<number, CampusAdminField | CampusSupervisorField | CampusSupervisorNavigationField>()
  const blocked = new Map<number, 'excluded' | 'clarify'>()
  const clauseDecisions: CampusSharedUnderstanding['clauseDecisions'] = []
  const prepared = requests.filter(request => request.operationText.trim().length > 0)
  if (!prepared.length) return { selections, fields, blocked, clauseDecisions }
  const allowed = new Set(allowedTools(role))
  const system = [
    'أنت عقل فهم واحد مشترك لكل موظفي مقر أكاديمية. افهم نص السؤال كاملًا كما كتبه صاحبه، باللهجة والسياق والضمائر والنفي والمتابعة، ولا تجب عن السؤال.',
    'النص يصلك كاملًا بلا حذف أو تقنيع. أي اسم أو رقم أو تفاصيل داخل النص هي جزء من كلام صاحب السؤال لفهم قصده فقط؛ لا تعتبرها إثبات هوية ولا صلاحية ولا مصدر بيانات، ولا تضفها كحقل هوية أو برنامج في قرارك.',
    'قسّم السؤال المركب إلى بنوده بترتيب ورودها. لكل بند أعد قرارًا واحدًا فقط مع text منسوخ حرفيًا من نص السؤال لذلك البند، وpolarity positive/negative/unknown، وowner self/public/other/unknown، وservice من القائمة المغلقة أو احذفها عند الاستيضاح، وscope مغلق account/programme/public يصف النطاق المقصود فقط (حساب صاحب السؤال كاملًا، أو برنامج واحد يقصده، أو معلومات عامة) دون أي معرّف برنامج، وfield فقط لخدمتي admin.transactions وsupervisor.students. خدمة today.tasks تتطلب scope دائمًا: account للسؤال العام، وprogramme فقط إذا قصد برنامجًا محددًا أو متابعة لبرنامج محدد.',
    'لا تختر هوية أو صلاحية أو سجلًا أو رقمًا أو رابطًا أو إجراء تنفيذ. طلب الغير أو النفي أو الهدف المجهول لا يختار خدمة. طلاب المشرف المعيّنون عليه ضمن نطاق عمله self وليست أسماءهم إثبات صلاحية. المشرف الذي يطلب فتح بطاقة طالب معين ضمن إشرافه أو فتح مراجعة/التماس طالب معين يختار supervisor.students مع field openStudentRecord أو openStudentAppeals؛ لا تستنتج هوية الطالب أو البرنامج ولا تبت بالقرار، سيتحقق الخادم من التعيين. طلب العد يبقى على حقول العد فقط.',
    'الموظف الحالي شخصية وتخصص، لكن السؤال قد يخص موظفًا آخر؛ اختر صاحب الخدمة الصحيح ولا تحصر نفسك بالمكتب الحالي.',
    'أعد JSON فقط بالشكل {"decisions":[{"index":1,"text":"نص البند حرفيًا","polarity":"positive","owner":"self","service":"finance.invoices","scope":"programme","confidence":0.9}]}. index هو رقم البند المرسل، وtext يحدد موضع البند داخل السؤال الكامل.',
    'شخصية الموظف الحالي: ' + JSON.stringify((() => { const e = CAMPUS_STAFF_DATA_MAP.find(x => x.desk === prepared[0]?.desk); return e ? { desk: e.desk, roleAr: e.roleAr, specialtyAr: e.specialtyAr } : null })()),
    'مسؤوليات المكتب الحالي: ' + String(responsibilities[prepared[0]?.desk as keyof typeof responsibilities] ?? ''),
    ...(deskInstructions?.trim() ? ['تعليمات شخصية المكتب من الإدارة: ' + deskInstructions.trim()] : []),
    'قائمة الخدمات: ' + JSON.stringify(serviceCatalog(role, prepared[0]?.desk)),
  ].join('\n')
  let raw = ''
  try {
    raw = await complete({
      system,
      history: [{ role: 'user', text: JSON.stringify({
        askerRole: role,
        currentDesk: prepared[0]?.desk,
        question: context?.question,
        previous: context?.previous,
        clauses: prepared.map(({ index, operationText }) => ({ index, text: operationText })),
      }) }],
      temperature: 0,
      maxOutputTokens: 800,
      json: true,
      purpose: 'CHAT',
      taskLevel: 'GENERAL',
      deadlineMs,
      validate: text => { if (!parseDecisions(text)) throw new Error('invalid shared understanding') },
    })
  } catch (error) {
    // Safe diagnostic only: a closed failure class, never the question,
    // provider message, model, key or any record value.
    const message = error instanceof Error ? error.message : ''
    console.warn('[campus-reply] understanding_failed', {
      reason: /invalid shared understanding/i.test(message) ? 'invalid_response'
        : /504|timeout|timed out|deadline|abort|etimedout/i.test(message) ? 'provider_timeout'
        : 'provider_error',
    })
    return { selections, fields, blocked, clauseDecisions }
  }
  const decisions = parseDecisions(raw)
  if (!decisions) {
    console.warn('[campus-reply] understanding_failed', { reason: 'invalid_response' })
    return { selections, fields, blocked, clauseDecisions }
  }
  const seenDecisionKeys = new Map<string, number>()
  const normalizeDecisionText = (value: string) => value.normalize('NFKC').replace(/[أإآٱ]/g, 'ا')
    .replace(/[ً-ْـٰ]/g, '').replace(/ة/g, 'ه').replace(/\s+/g, ' ').trim()
  // Count clause occurrences in the current question once. The request
  // operationText is that same question in the AI-first route, and the
  // previous turn is context, not another current clause occurrence.
  const sourceText = normalizeDecisionText(context?.question ??
    prepared.map(request => request.operationText).join(' '))
  for (const decision of decisions) {
    const request = prepared.find(item => item.index === decision?.index)
    if (!request) continue
    const text = typeof decision.text === 'string' && decision.text.trim() ? decision.text.trim() : request.operationText
    const decisionKey = request.index + '\u0000' + text
    const block = (state: 'excluded' | 'clarify') => {
      if (!selections.has(request.index)) blocked.set(request.index, state)
      clauseDecisions.push({ index: request.index, text, blocked: state })
    }
    const occurrences = normalizeDecisionText(text) ? sourceText.split(normalizeDecisionText(text)).length - 1 : 0
    const seenCount = seenDecisionKeys.get(decisionKey) ?? 0
    if (!occurrences || seenCount >= occurrences) {
      selections.delete(request.index); fields.delete(request.index); blocked.set(request.index, 'clarify')
      for (let i = clauseDecisions.length - 1; i >= 0; i--)
        if (clauseDecisions[i].index === request.index && clauseDecisions[i].text === text) clauseDecisions.splice(i, 1)
      clauseDecisions.push({ index: request.index, text, blocked: 'clarify' })
      continue
    }
    seenDecisionKeys.set(decisionKey, seenCount + 1)
    if (!decision || typeof decision !== 'object' || Object.keys(decision).some(k => !['index','text','polarity','owner','service','scope','field','confidence'].includes(k))) { block('clarify'); continue }
    if (decision.polarity !== 'positive') { block(decision.polarity === 'negative' ? 'excluded' : 'clarify'); continue }
    if (!['self', 'public'].includes(decision.owner)) { block(decision.owner === 'other' ? 'excluded' : 'clarify'); continue }
    if (decision.confidence !== undefined && (typeof decision.confidence !== 'number' ||
      !Number.isFinite(decision.confidence) || decision.confidence < 0.55 || decision.confidence > 1)) { block('clarify'); continue }
    const service = decision.service as CampusToolName | undefined
    if (!service || !allowed.has(service) || !staffOwnerOfTool(service)) { block('clarify'); continue }
    if (publicTools.has(service) && decision.owner !== 'public' && ['GUEST', 'VISITOR'].includes(role)) { block('clarify'); continue }
    if (!publicTools.has(service) && decision.owner !== 'self') { block('clarify'); continue }
    if (decision.scope !== undefined && !['account','programme','public'].includes(decision.scope)) { block('clarify'); continue }
    if (service === 'today.tasks' && !['account','programme'].includes(decision.scope ?? '')) { block('clarify'); continue }
    if (publicTools.has(service) && decision.scope !== undefined && decision.scope !== 'public') { block('clarify'); continue }
    if (!publicTools.has(service) && decision.scope === 'public') { block('clarify'); continue }
    const scope = decision.scope as 'account' | 'programme' | 'public' | undefined
    if (decision.field !== undefined && service !== 'admin.transactions' && service !== 'supervisor.students') { block('clarify'); continue }
    let field: CampusAdminField | CampusSupervisorField | CampusSupervisorNavigationField | undefined
    if (service === 'admin.transactions') {
      if (!decision.field || !Object.hasOwn(adminCountLabels, decision.field)) { block('clarify'); continue }
      field = decision.field as CampusAdminField
    }
    if (service === 'supervisor.students') {
      if (!decision.field || (!Object.hasOwn(supervisorCountLabels, decision.field) && !Object.hasOwn(supervisorNavigationFields, decision.field))) { block('clarify'); continue }
      field = decision.field as CampusSupervisorField | CampusSupervisorNavigationField
    }
    clauseDecisions.push({ index: request.index, text, service, ...(scope ? { scope } : {}), ...(field ? { field } : {}) })
    if (!selections.has(request.index)) {
      selections.set(request.index, service)
      if (field) fields.set(request.index, field)
      blocked.delete(request.index)
    }
  }
  return { selections, fields, blocked, clauseDecisions }
}

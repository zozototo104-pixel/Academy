import { CAMPUS_TOOL_NAMES, type CampusToolName } from './campus-agent'
import { adminCountLabels, type CampusAdminField } from './campus-admin-fields'
import { supervisorCountLabels, type CampusSupervisorField } from './campus-supervisor-fields'
import { campusHasUnknownPublicTarget, projectCampusLanguage } from './campus-semantic-language'
import { CAMPUS_STAFF_DATA_MAP, staffCardAllowsCandidate, staffOwnerOfTool } from './campus-staff-data-map'
import { responsibilities } from './campus-specialties'
import { campusIsRefusal } from './campus-request-plan'

export type CampusSharedRequest = { index: number; operationText: string; desk?: string }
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
  fields: Map<number, CampusAdminField | CampusSupervisorField>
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
      ...(tool === 'supervisor.students' ? { fields: supervisorCountLabels } : {}),
    }
  })
}
type Decision = {
  index: number
  polarity: 'positive' | 'negative' | 'unknown'
  owner: 'self' | 'public' | 'other' | 'unknown'
  service?: string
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
 * One shared understanding brain for every campus employee, used only
 * for clauses the deterministic server could not resolve. The model
 * receives a sanitized clause, role code and closed staff catalogue;
 * no account name, record, program title, identifier or fact. It cannot
 * authorize a read: the server revalidates polarity, owner, role,
 * specialty and field before the bound official reader runs.
 */
export async function selectCampusSharedUnderstanding(
  requests: readonly CampusSharedRequest[],
  role: string,
  privateValues: readonly string[],
  complete: CampusSharedComplete,
  deadlineMs?: number,
  deskInstructions?: string,
): Promise<CampusSharedUnderstanding> {
  const selections = new Map<number, CampusToolName>()
  const fields = new Map<number, CampusAdminField | CampusSupervisorField>()
  const prepared = requests.flatMap(request => {
    const hesitationOnly = /^(?:مش|مو|ما)\s+(?:عارف|عرفان|فاهم|متأكد|متاكد)\b/.test(request.operationText.trim())
    if (!hesitationOnly && (campusIsRefusal(request.operationText) ||
      /(?:^|\s)(?:ما|مش|مو|لا|لن|بدون|بلا)(?=\s|$)/.test(request.operationText))) return []
    const language = projectCampusLanguage(request.operationText, privateValues)
    const symbols = language.parts.flatMap(part => part.symbols)
    const knownPrivate = privateValues.some(v => v.trim().length >= 3 && request.operationText.includes(v))
    if (language.overflow || symbols.some(s => [
      'POSSESSIVE_OTHER', 'OTHER_PERSON', 'NUMBER_REFERENCE', 'NOT', 'WITHOUT', 'ACTION_CANCEL',
    ].includes(s)) || !knownPrivate && symbols.some(s => [
      'PROTECTED', 'PRIVATE', 'PRIVATE_REFERENCE',
    ].includes(s))) return []
    const evidence = [
      'ACADEMY','GENERAL','STUDENT_ROLE','FIRST_PERSON','MINE','POSSESSIVE_SELF','MY_PAST_ACTION',
      'LIABILITY_SELF','ACTIVITY_SELF','AGENDA','ACCOUNT','APPLICATION','DOCUMENT','SCHOLARSHIP',
      'INVOICE','FEE','INSTALLMENT','EXAM','ASSIGNMENT','PROGRAM','STUDY','UNIT','LECTURE',
      'SUPERVISION','THESIS','CERTIFICATE','TRAINING','LIBRARY','MEETING','SUPPORT','PASSWORD',
      'ADMIN','COHORT','BATCH_OR_PAYMENT','PAYMENT_PROOF','SETTLEMENT','PLAN','GRADE','APPEAL',
    ]
    if (['GUEST','VISITOR'].includes(role) && campusHasUnknownPublicTarget(request.operationText)) return []
    if (['GUEST','VISITOR'].includes(role) && symbols.some(symbol => [
      'EXAM','APPEAL','ASSIGNMENT','INVOICE','INSTALLMENT','THESIS','CERTIFICATE','SUPERVISION','LECTURE','TRAINING',
    ].includes(symbol))) return []
    if (['GUEST','VISITOR'].includes(role) && symbols.includes('STATUS') &&
      !symbols.some(symbol => ['GENERAL','STUDENT_ROLE','PROCEDURE','HOW','WHERE'].includes(symbol))) return []
    const evidenceCount = symbols.filter(symbol => evidence.includes(symbol)).length
    if (!evidenceCount) return []
    if (symbols.includes('UNKNOWN')) return []
    return [{ ...request, symbols }]
  })
  if (!prepared.length) return { selections, fields }
  const allowed = new Set(allowedTools(role))
  const system = [
    'أنت عقل فهم واحد مشترك لكل موظفي مقر أكاديمية. افهم اللهجة والسياق والضمائر والنفي، ولا تجب عن السؤال.',
    'لكل بند أعد قرارًا واحدًا فقط: polarity positive/negative/unknown، owner self/public/other/unknown، service من القائمة المغلقة أو احذفها عند الاستيضاح، وfield فقط لخدمتي admin.transactions وsupervisor.students.',
    'لا تختر هوية أو صلاحية أو سجلًا أو رقمًا أو رابطًا أو إجراء تنفيذ. طلب الغير أو النفي أو الهدف المجهول لا يختار خدمة.',
    'الموظف الحالي شخصية وتخصص، لكن السؤال قد يخص موظفًا آخر؛ اختر صاحب الخدمة الصحيح ولا تحصر نفسك بالمكتب الحالي.',
    'أعد JSON فقط بالشكل {"decisions":[{"index":1,"polarity":"positive","owner":"self","service":"finance.invoices","confidence":0.9}]}',
    'شخصية الموظف الحالي: ' + JSON.stringify((() => { const e = CAMPUS_STAFF_DATA_MAP.find(x => x.desk === prepared[0]?.desk); return e ? { desk: e.desk, roleAr: e.roleAr, specialtyAr: e.specialtyAr } : null })()),
    'مسؤوليات المكتب الحالي: ' + String(responsibilities[prepared[0]?.desk as keyof typeof responsibilities] ?? ''),
    'قائمة الخدمات: ' + JSON.stringify(serviceCatalog(role, prepared[0]?.desk)),
  ].join('\n')
  let raw = ''
  try {
    raw = await complete({
      system,
      history: [{ role: 'user', text: JSON.stringify({
        askerRole: role,
        currentDesk: prepared[0]?.desk,
        clauses: prepared.map(({ index, symbols }) => ({ index, symbols })),
      }) }],
      temperature: 0,
      maxOutputTokens: 500,
      json: true,
      purpose: 'CHAT',
      taskLevel: 'GENERAL',
      deadlineMs,
      validate: text => { if (!parseDecisions(text)) throw new Error('invalid shared understanding') },
    })
  } catch { return { selections, fields } }
  const decisions = parseDecisions(raw)
  if (!decisions) return { selections, fields }
  for (const request of prepared) {
    const matches = decisions.filter(d => d?.index === request.index)
    if (matches.length !== 1) continue
    const decision = matches[0]
    if (!decision || Object.keys(decision).some(k => !['index','polarity','owner','service','field','confidence'].includes(k))) continue
    if (decision.polarity !== 'positive') continue
    if (!['self', 'public'].includes(decision.owner)) continue
    if (decision.confidence !== undefined && (typeof decision.confidence !== 'number' ||
      !Number.isFinite(decision.confidence) || decision.confidence < 0.55 || decision.confidence > 1)) continue
    const service = decision.service as CampusToolName | undefined
    if (!service || !allowed.has(service) || !staffOwnerOfTool(service)) continue
    if (publicTools.has(service) && decision.owner !== 'public' && ['GUEST', 'VISITOR'].includes(role)) continue
    if (!publicTools.has(service) && decision.owner !== 'self') continue
    if (decision.field !== undefined && service !== 'admin.transactions' && service !== 'supervisor.students') continue
    if (service === 'admin.transactions') {
      if (!decision.field || !Object.hasOwn(adminCountLabels, decision.field)) continue
      fields.set(request.index, decision.field as CampusAdminField)
    }
    if (service === 'supervisor.students') {
      if (!decision.field || !Object.hasOwn(supervisorCountLabels, decision.field)) continue
      fields.set(request.index, decision.field as CampusSupervisorField)
    }
    selections.set(request.index, service)
  }
  return { selections, fields }
}

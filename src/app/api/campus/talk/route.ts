import { withCampusChatBudget } from '@/lib/campus-chat-budget'
import {isCampusAcademicParameterService,type CampusAcademicParameters} from '@/lib/campus-dialogue-academic-parameters'
import {isCampusPublicAction,resolveCampusOfficialAction} from '@/lib/campus-dialogue-actions'
import type {CampusCatalogParameters} from '@/lib/campus-dialogue-catalog-parameters'
import {campusFinanceParameterFocus,isCampusFinanceParameterService,type CampusFinanceParameters} from '@/lib/campus-dialogue-finance-parameters'
import type {CampusLibraryParameters} from '@/lib/campus-dialogue-library-parameters'
import type {CampusStudentReviewTarget} from '@/lib/campus-review-target'
import type {CampusResolvedServiceQualifier} from '@/lib/campus-dialogue-service-qualifiers'
import {parseCampusNeutralTurns} from '@/lib/campus-dialogue-context'
import {issueCampusClarificationHint,verifyCampusClarificationHint} from '@/lib/campus-clarification-hint'
import {CAMPUS_CARD_READER_SCOPES, staffCardAllowsCandidate, staffOwnerOfTool} from '@/lib/campus-staff-data-map'
import {planCampusDialogueTools} from '@/lib/campus-dialogue-turn'
import {campusCompoundClarifyMessage,normalizeCompoundText,refusedCampusNavigationDomains,type CampusSemanticDomain} from '@/lib/campus-compound-contract'
import {registerCampusSourceGuard,blockedCampusSourcePositions,type CampusSourceGuard} from '@/lib/campus-source-guards'
import {campusStudentReviewTarget} from '@/lib/campus-review-target'
import {registerCampusLibraryGuard,blockedCampusLibraryPositions,type CampusLibraryGuard,type CampusLibraryBlock} from '@/lib/campus-library-guards'
import {supervisorCountLabels,campusSupervisorCountFields} from '@/lib/campus-supervisor-fields'
import { campusCalendarDay } from '@/lib/campus-calendar-day'
import {adminCountLabels,campusAdminCountFields,campusAdminSelectedFields} from '@/lib/campus-admin-fields'
import {planCampusOrderedRequest} from '@/lib/campus-ordered-request'
import {executeCampusClauseReads} from '@/lib/campus-clause-executor'
import {campusBoundActorMatches,type CampusReadBinding,type CampusBoundScope} from '@/lib/campus-read-binding'
import {composeCampusVerifiedClauses,type CampusTypedFact,type CampusVerifiedClause} from '@/lib/campus-agent'
import {campusExactRereadGuard,campusVerifierGuard} from '@/lib/campus-source-integrity'
import {answerCampusQuestion} from '@/lib/campus-talk'
import {campusPublicServiceAccessReply} from '@/lib/campus-public-service-access'
import { campusSupportTarget, campusSupportAggregateKind, type CampusSupportTarget } from '@/lib/campus-support-target'
import { campusProgramReferences, privateCampusProgramConflict, publicGrantProgramTargets } from '@/lib/campus-program-targets'
import {hasExplicitCampusSelectedReference} from '@/lib/campus-dialogue-programme-scope'
import { passwordRecoverySteps, registrationStepsFor } from '@/lib/campus-procedures'
import { campusIsClearOwnServiceNavigationQuestion, campusIsRefusal, campusRequestParts, campusRequestPlan, isCampusReferenceOnly, isUnscopedCampusRemainder } from '@/lib/campus-request-plan'
import { projectCampusLanguage } from '@/lib/campus-semantic-language'
import { isCampusReplyOutcome, type CampusReplyOutcome } from '@/lib/campus-dialogue-contract'
import { campusCohortLaunchFact } from '@/lib/campus-cohort-launch'
import { readCampusFactSection, safeCampusSourceResult } from '@/lib/campus-source-outcomes'
import { campusDirectorInquiry, campusFinanceFocus } from '@/lib/campus-intents'
import { countCampus, deskProfile } from '@/lib/campus-hub'
import { assignmentWindowFromText, type CampusAssignmentParameters } from '@/lib/campus-assignment-projection'
import { adminTransactionsToTypedFacts, admissionFactsToTypedFacts, bareAmountFollowUp, catalogFactsToTypedFacts, catalogFocusCategories, catalogFocusTitles, assignmentFactsToTypedFacts, certificateFactsToTypedFacts, composeCampusReply, directorCaseToTypedFacts, directorStatusToTypedFacts, examFactsToTypedFacts, financeFactsToTypedFacts, installmentFactsToTypedFacts, lectureFactsToTypedFacts, libraryToTypedFacts, meetingFactsToTypedFacts, meetingKindForQuestion, orderDisplayedExamFacts, reviewsToTypedFacts, scholarshipFactsToTypedFacts, staffInvoiceCountPair, staffInvoiceOnly, studyFactsToTypedFacts, supervisorStudentsToTypedFacts, supervisionFactsToTypedFacts, supportFactsToTypedFacts, thesisFactsToTypedFacts, typedFactsFromAuthorizedReply } from '@/lib/campus-agent'
import { CAMPUS_DIALOGUE_REQUEST_TIMEOUT_MS, campusUnderstandingDeadlineMs } from '@/lib/campus-reply-timeout'
import { NextRequest, NextResponse } from 'next/server'
import { supervisorRecords } from '@/lib/supervisor-records'
import { parseCampusQuestion } from '@/lib/campus-talk'
import { campusRateLimitResponse } from '@/lib/campus-rate-limit'
import {createCampusTodayInternalReadAllowance} from '@/lib/campus-today-read-allowance'
import { TUITION_PURPOSES } from '@/lib/tuition-ledger'
import { roleAllowsDeliveredHref, type CampusFreshAccountState } from '@/lib/campus-delivered-href-role'
import { effectiveCampusRole } from '@/lib/campus-role-fields'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' }

function officialProcedureActions(access: boolean, application: boolean, role?: string) {
  const actions: { href: string; label: string }[] = []
  if (access) actions.push({ href: '/forgot-password', label: 'فتح استعادة كلمة المرور داخل المقر' })
  if (application && !['ADMIN', 'SUPERVISOR', 'DISABLED'].includes(role ?? ''))
    actions.push({ href: '/apply', label: 'فتح نموذج الالتحاق داخل المقر' })
  return actions
}

// Public policy only. A validated desk is context, never evidence of intent.
// No question, identity, model prose, service selection or action enters the reply.
function deskPolicyClarification(desk:string,role:string):string|undefined {
  if (!['ADMIN','SUPERVISOR','STUDENT'].includes(role)) return
  const policy = desk === 'lecturer'
    ? {tool:'lectures.schedule',scope:'student',subject:'جدول المحاضرات الشخصي',required:'الطالب'}
    : desk === 'advisor'
      ? {tool:'supervisor.notes',scope:'student',subject:'ملاحظات الإشراف الخاصة بالطالب',required:'الطالب'}
      : desk === 'administration'
        ? {tool:'admin.transactions',scope:'admin',subject:'عدادات معاملات الأكاديمية',required:'الإدارة'}
        : undefined
  if (!policy || staffOwnerOfTool(policy.tool)?.desk !== desk ||
      CAMPUS_CARD_READER_SCOPES[policy.tool] !== policy.scope || staffCardAllowsCandidate(policy.tool,role)) return
  return 'لم أقرأ أي سجل. إذا كان سؤالك عن ' + policy.subject + '، فعرض هذه المعلومات هنا يتطلب دور ' +
    policy.required + '. هل تقصد هذه المعلومات أم تريد شرحًا عامًا أو خدمة أخرى؟'
}

// Bound the wait and discard late completions even if a timer was delayed.
async function beforeCampusDeadline<T>(work: Promise<T>, until: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const value = await Promise.race([work, new Promise<undefined>(resolve => {
      timer = setTimeout(() => resolve(undefined), Math.max(0, until - Date.now()))
    })])
    return Date.now() < until ? value : undefined
  } finally {
    clearTimeout(timer)
  }
}

// Delivery-time role verification. A stable guest is normal; a failed lookup
// hides the affected links without touching the facts beside them.
async function deliveredHrefRole(hadSession: boolean): Promise<{ role: string | null; state: CampusFreshAccountState }> {
  try {
    const fresh = await import('@/lib/auth').then(m => m.getSessionUserForStatus({ propagateLookupFailure: true }))
    // A session that was authenticated when the reply was built and is gone now
    // has expired; that is not a stable guest.
    if (!fresh) return hadSession ? { role: null, state: 'inactive' } : { role: 'GUEST', state: 'guest' }
    // The same effective role the portal doors use. An unknown role is not a
    // role: fail closed and suppress the link.
    const effective = effectiveCampusRole(fresh)
    const role = effective === 'UNKNOWN' ? null : effective
    return { role, state: fresh.status === 'ACTIVE' ? 'active' : 'inactive' }
  } catch {
    return { role: null, state: 'inactive' }
  }
}

type DeliveredLink = { href: string }
// Drop only the links the freshly verified role may no longer be offered.
async function gateDeliveredLinks<T extends { actions?: DeliveredLink[]; parts?: { actions?: DeliveredLink[] }[] }>(response: T, hadSession: boolean): Promise<T> {
  const delivered = await deliveredHrefRole(hadSession)
  const keep = (list: DeliveredLink[] | undefined) =>
    list?.filter(action => roleAllowsDeliveredHref(action.href, delivered.role, delivered.state))
  return { ...response,
    ...(response.actions ? { actions: keep(response.actions) } : {}),
    ...(Array.isArray(response.parts)
      ? { parts: response.parts.map(part => part && Array.isArray(part.actions) ? { ...part, actions: keep(part.actions) } : part) }
      : {}) }
}

export async function POST(request: NextRequest) {
  const startedAt = Date.now()
  const deadlineMs = startedAt + CAMPUS_DIALOGUE_REQUEST_TIMEOUT_MS
  // Start the outer timer before parsing the body. A late continuation must
  // also stop at its next boundary, even if the event loop delayed the timer.
  let closed = false
  function requireTime() {
    if (closed || Date.now() >= deadlineMs) throw new Error('CAMPUS_DEADLINE')
  }
  try {
    const response = await beforeCampusDeadline(
      Promise.resolve().then(() => {
        requireTime()
        return withCampusChatBudget(deadlineMs, () => handleTalk(request, startedAt, deadlineMs, requireTime))
      }), deadlineMs)
    if (response && Date.now() < deadlineMs) return response
  } catch (error) {
    if (Date.now() < deadlineMs && !(error instanceof Error && error.message === 'CAMPUS_DEADLINE')) throw error
  } finally {
    closed = true
  }
  return NextResponse.json({error:'انتهت مهلة الطلب. أعد المحاولة لاحقًا.'},{status:503,headers})
}

async function handleTalk(request: NextRequest, startedAt: number, deadlineMs: number, requireTime: () => void) {
  if (request.headers.get('sec-fetch-site') === 'cross-site' ||
      !/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) {
    return NextResponse.json({ error: 'افتح الحوار من المقر.' }, { status: 400, headers })
  }
  // Bound each wait separately. A completed void operation is not a timeout.
  function inTime<T>(value: T): T {
    requireTime()
    return value
  }
  async function bounded<T>(work: () => Promise<T>): Promise<T> {
    requireTime()
    const result = await beforeCampusDeadline(work().then(value => ({value})), deadlineMs)
    if (!result) throw new Error('CAMPUS_DEADLINE')
    return result.value
  }
  const body = inTime(await request.json().catch(() => null))
  const query = parseCampusQuestion(body)
  if (!query) {
    return NextResponse.json({ error: 'اختر مكتبًا واكتب سؤالًا لا يتجاوز ٥٠٠ حرف.' }, { status: 400, headers })
  }

  const limited = inTime(await campusRateLimitResponse(request, 'talk', headers))
  if (limited) return limited
  const todayInternalAllowance=createCampusTodayInternalReadAllowance(request)

  let orderedRegistry:{dispose():void}|undefined
  try {
    // Acceptance order (الملك seq1618, حمود seq1620): verify the session
    // only, then platform AI understands the original full text, then an
    // authorized reader fetches the closed service from the question
    // owner's account/permissions, then platform AI composes. No record
    // context is read before understanding, and the model never supplies
    // identity or programme. Text, ready-question buttons and follow-ups
    // all enter through this same CampusDesk talk route.
    const ambiguousFollowUp = body.followUpContext === 'ambiguous'
    const previous = !ambiguousFollowUp && typeof body.previous === 'string' && body.previous.length <= 500 ? body.previous : undefined
    const history = !ambiguousFollowUp && Array.isArray(body.history)
      ? body.history.filter((h: unknown): h is string => typeof h === 'string' && !!h.trim() && h.length <= 500).slice(-10)
      : undefined
    const antecedent = previous ?? history?.at(-1)
    const neutralDialogue=parseCampusNeutralTurns(body.neutralDialogue)
    const sessionUser = inTime(await import('@/lib/auth').then(inTime).then(m=>m.getSessionUserForStatus({propagateLookupFailure:true})))
    const sessionRole = !sessionUser ? 'GUEST'
      : sessionUser.status !== 'ACTIVE' ? 'DISABLED'
      : sessionUser.role === 'ADMIN' || sessionUser.role === 'SUPERVISOR' ? sessionUser.role
      : sessionUser.role === 'STUDENT' && sessionUser.emailVerifiedAt && sessionUser.email?.trim() ? 'STUDENT'
      : sessionUser.role === 'VISITOR' && sessionUser.emailVerifiedAt ? 'VISITOR'
      : 'UNVERIFIED'
    const clarificationScope={conversationId:body.conversationId,actorId:sessionUser?.id??null,role:sessionRole,desk:query.desk,programId:query.programId}
    const clarificationHint=verifyCampusClarificationHint(clarificationScope,body.clarificationHint)
    const latest=ambiguousFollowUp&&!clarificationHint?neutralDialogue.at(-1):undefined
    const reviewedClarification=latest&&verifyCampusClarificationHint(
      {...clarificationScope,reviewedTurn:latest},body.clarificationHint)==='reviewed'?latest:undefined
    const voice=body.voice===true?inTime(await import('@/lib/campus-access').then(inTime).then(m=>m.voicePermission())):null
    if (body.voice === true && !voice) {
      return NextResponse.json({error:'الصوت الحي غير مفعّل لحسابك.'},{status:403,headers})
    }
    // Fail closed on a malformed desk profile (الملك seq1679): only an
    // absent profile (production default) or explicit ai===true may use
    // AI understanding, and only explicit ai===false may use the legacy
    // path. A present profile whose ai is neither boolean ({} or
    // ai='true'), or a settings read failure, is unavailable before
    // supervisorRecords or any other record read.
    let configuredDesk: Awaited<ReturnType<typeof deskProfile>>|undefined
    let profileReadFailed=false
    try{configuredDesk=inTime(await deskProfile(query.desk))}catch{profileReadFailed=true}
    requireTime()
    if(profileReadFailed||(configuredDesk!==undefined&&
      (typeof configuredDesk!=='object'||configuredDesk===null||typeof configuredDesk.ai!=='boolean'))){
      return NextResponse.json({desk:query.desk,intent:'unknown',source:'records',outcome:'unavailable',
        answer:'تعذّر التحقق من إعدادات ذكاء هذا المكتب الآن، فلم أقرأ أي سجل. أعد المحاولة بعد قليل.',actions:[]},{headers})
    }
    let sharedUnderstanding: Awaited<ReturnType<typeof import('@/lib/campus-shared-understanding').selectCampusSharedUnderstanding>>|undefined
    let renderQualitativeClarification: typeof import('@/lib/campus-shared-understanding').campusQualitativeClarification|undefined
    if(configuredDesk===undefined||configuredDesk.ai===true){
      const [{selectCampusSharedUnderstanding,campusQualitativeClarification},{textAiComplete}]=inTime(await Promise.all([
        import('@/lib/campus-shared-understanding'),import('@/lib/text-ai')]))
      renderQualitativeClarification=campusQualitativeClarification
      const until = campusUnderstandingDeadlineMs(deadlineMs)
      sharedUnderstanding=Date.now() >= until ? undefined : await beforeCampusDeadline(selectCampusSharedUnderstanding(
        [{index:1,operationText:query.question,desk:query.desk}],sessionRole,
        opts=>textAiComplete({...opts,preserveDbSettingsConnectionError:true,skipModelOnEmptyOrOversized:true}),
        until,(configuredDesk as {instructions?:string}|undefined)?.instructions,
        {question:query.question,previous:antecedent,...(!ambiguousFollowUp&&history?.length?{recentQuestions:history.slice(-4)}:{}),neutralDialogue,reviewedClarification,referenceContextAmbiguous:ambiguousFollowUp,selectedProgrammePresent:!!query.programId,clarificationHint}), until)

    }
    requireTime()
    if(sharedUnderstanding?.reply && (sharedUnderstanding.mode==='conversation'||sharedUnderstanding.mode==='clarification')){
      const hint=sharedUnderstanding.mode==='clarification'
        ?issueCampusClarificationHint({...clarificationScope,reviewedTurn:{question:query.question,answer:sharedUnderstanding.reply}},'reviewed')
        :undefined
      return NextResponse.json({desk:query.desk,intent:'unknown',source:'ai',outcome:sharedUnderstanding.mode==='clarification'?'clarify':'answer',
        answer:sharedUnderstanding.reply,...(hint?{clarificationHint:hint}:{}),actions:[],recordStatus:'not-read',contextAmbiguous:true},{headers})
    }
    const aiUnderstandingEnabled=configuredDesk===undefined||configuredDesk.ai===true
    if(aiUnderstandingEnabled&&!sharedUnderstanding?.clauseDecisions.length){
      // In an outage, no AI decision authorizes navigation. Only a
      // clear positive single own-service request can receive the
      // existing canonical public access condition.
      const publicAccessReply=!campusIsRefusal(query.question)&&
        campusIsClearOwnServiceNavigationQuestion(query.question)&&
        ['GUEST','VISITOR','UNVERIFIED'].includes(sessionRole)
        ? answerCampusQuestion(query,{role:sessionRole,name:null,programs:[],cards:[]}) : null
      const publicAccessCondition=publicAccessReply&&'publicAccessCondition' in publicAccessReply&&
        typeof publicAccessReply.publicAccessCondition==='string' ? publicAccessReply.publicAccessCondition : undefined
      // Preserve official public navigation from the canonical reply:
      // its service desk (advisor/lecturer) is what renders the visit
      // button; returning the current reception desk hides it.
      return NextResponse.json({desk:publicAccessCondition&&publicAccessReply?publicAccessReply.desk:query.desk,
        intent:publicAccessCondition&&publicAccessReply?publicAccessReply.intent??'unknown':'unknown',
        source:'records',outcome:'unavailable',reason:sharedUnderstanding ? sharedUnderstanding.failureReason??'understanding_unavailable' : 'understanding_timeout',
        answer:'تعذّر فهم سؤالك بالذكاء الآن، فلم أقرأ أي سجل. أعد المحاولة بعد قليل.',
        ...(publicAccessCondition?{publicAccessCondition,actions:[{label:'البرامج والتقديم',href:'/apply'}]}:{actions:[]})},{headers})
    }
    const counterScopeUnavailableAnswer='ما في عندي عداد رسمي يطابق النطاق المطلوب. ما بقدر أعطيك رقمًا من نطاق مختلف وأعتبره جواب سؤالك.'
    const renderNoReadClarification=(decision:NonNullable<typeof sharedUnderstanding>['clauseDecisions'][number], fallback:string)=>{
      const question=decision.clarification&&renderQualitativeClarification
        ?renderQualitativeClarification(decision.clarification):''
      const reasonText=decision.clarifyReason?campusCompoundClarifyMessage(decision.clarifyReason):''
      return decision.counterScopeUnavailable
        ?counterScopeUnavailableAnswer+(question?' '+question:'')
        :question||reasonText||fallback
    }
    const proposedServices=sharedUnderstanding?.clauseDecisions.flatMap(decision=>decision.service?[decision.service]:[])??[]
    const proposedActions=sharedUnderstanding?.clauseDecisions.flatMap(decision=>decision.action?[decision.action]:[])??[]
    // A blocked/clarify/schema-rejected decision is a hard stop for that
    // clause. If no clause proposed an authorized service or action, do not
    // enter supervisorRecords/readCampusContext at all.
    if(aiUnderstandingEnabled&&sharedUnderstanding?.clauseDecisions.length&&!proposedServices.length&&!proposedActions.length){
      const clarify=sharedUnderstanding.clauseDecisions.some(decision=>decision.blocked==='clarify')
      const denied=sharedUnderstanding.clauseDecisions.some(decision=>decision.blocked==='excluded'&&(decision.excludedReason==='foreign_owner'||decision.excludedReason==='role_forbidden'))
      const allOverlapping=sharedUnderstanding.clauseDecisions.length>1&&
        sharedUnderstanding.clauseDecisions.every(decision=>decision.blocked==='clarify'&&decision.clarifyReason==='overlapping_clauses')
      const guidance=clarify && sharedUnderstanding.clauseDecisions.length===1 &&
        !sharedUnderstanding.clauseDecisions[0].clarification && !sharedUnderstanding.clauseDecisions[0].counterScopeUnavailable &&
        !sharedUnderstanding.clauseDecisions[0].clarifyReason
        ? deskPolicyClarification(query.desk,sessionRole) : undefined
      const generic=guidance??(allOverlapping?campusCompoundClarifyMessage('overlapping_clauses'):'حدّد الموضوع أو الخدمة التي تقصدها حتى أتحقق من المصدر الرسمي دون قراءة سجل غير مطلوب.')
      const deniedAnswer='لا أستطيع عرض بيانات شخص آخر أو تنفيذ إجراء خارج صلاحيات حسابك.'
      const roleDeniedAnswer='هذه الخدمة غير متاحة ضمن صلاحية حسابك الحالي.'
      const typed=!allOverlapping&&sharedUnderstanding.clauseDecisions.some(decision=>decision.blocked==='clarify'&&(decision.clarification||decision.counterScopeUnavailable||decision.clarifyReason))
      // Excluding a refused operation and denying a foreign-owner or role-forbidden request
      // have the same no-read authority boundary but different meanings.
      // Keep independent denials visible without treating them as refusals.
      type NoReadPart={index:number;outcome:'clarify'|'denied';answer:string;actions:never[]}
      const parts=typed||denied
        ?sharedUnderstanding.clauseDecisions.flatMap<NoReadPart>((decision,i)=>{
          if(decision.blocked==='excluded'&&decision.excludedReason==='foreign_owner')
            return [{index:i+1,outcome:'denied' as const,answer:deniedAnswer,actions:[]}]
          if(decision.blocked==='excluded'&&decision.excludedReason==='role_forbidden')
            return [{index:i+1,outcome:'denied' as const,answer:roleDeniedAnswer,actions:[]}]
          if(decision.blocked==='clarify')return [{index:i+1,outcome:'clarify' as const,
            answer:renderNoReadClarification(decision,generic),actions:[]}]
          return []
        }):[]
      const singleDescriptor=parts.length===1&&parts[0].outcome==='clarify'&&sharedUnderstanding.clauseDecisions.length===1
        ?sharedUnderstanding.clauseDecisions[0].clarification:undefined
      const hint=singleDescriptor?issueCampusClarificationHint(clarificationScope,singleDescriptor):undefined
      const collapsedConflictParts =
        !parts.length && clarify && sharedUnderstanding.clauseDecisions.length > 1
          ? [{ index: 1, outcome: 'clarify' as const, answer: generic, actions: [] as never[] }]
          : undefined
      return NextResponse.json({desk:query.desk,intent:'unknown',source:'records',
        outcome:clarify?'clarify':denied?'denied':'answer',
        answer:parts.length?parts.map(part=>part.answer).join('\n'):clarify?generic
          :'تمام، لن أعرض المعلومات التي طلبت عدم عرضها.',
        ...(parts.length>1?{parts}:collapsedConflictParts?{parts:collapsedConflictParts}:{}),...(hint?{clarificationHint:hint}:{}),actions:[],recordStatus:'not-read',contextAmbiguous:true},{headers})
    }
    let readBinding:CampusReadBinding|undefined
    let context: Awaited<ReturnType<typeof supervisorRecords>>['context']
    let baseReply: Awaited<ReturnType<typeof supervisorRecords>>['reply']
    let minimalBinding: boolean|undefined
    if(aiUnderstandingEnabled){
      try{
        const bindingServices=sharedUnderstanding?.clauseDecisions.flatMap(d=>d.service&&!(d.qualifier?.service==='director.case'&&d.qualifier.kind==='procedure')?[d.service]:[])??proposedServices
        const needsPublicPrograms=Boolean(
          sharedUnderstanding?.clauseDecisions.some(d=>
            (d.libraryParameters&&d.libraryParameters.programmeFilter!=='none')||
            (d.action?.kind==='apply_program'&&d.action.programmeRef!==undefined&&d.action.programmeRef!=='none'),
          ),
        )
        const needsPrivateAccount=Boolean(
          sharedUnderstanding?.clauseDecisions.some(d=>d.action&&!isCampusPublicAction(d.action.kind)&&sessionRole==='STUDENT'),
        )
        const needsDirectorAccess=Boolean(
          sharedUnderstanding?.clauseDecisions.some(d=>d.action?.kind==='open_director'&&sessionRole==='SUPERVISOR'),
        )
        const recordDecisions=sharedUnderstanding?.clauseDecisions.filter(d=>d.service||d.action)??[]
        const onlyAccountMetadata=recordDecisions.length>0&&recordDecisions.every(d=>!d.action&&d.service==='account.context'&&d.academicParameters?.service==='account.context')
        const accountFocus=onlyAccountMetadata?(recordDecisions.every(d=>d.scope==='account'&&d.academicParameters?.service==='account.context'&&d.academicParameters.focus==='identity')?'identity' as const:'programs' as const):undefined
        const minimalOptions=(needsPublicPrograms||needsPrivateAccount||needsDirectorAccess||accountFocus)
          ?{needsPublicPrograms,needsPrivateAccount,needsDirectorAccess,...(accountFocus?{accountFocus}:{})}:undefined
        const minimal=inTime(await import('@/lib/campus-minimal-binding').then(inTime)
          .then(m=>minimalOptions?m.readCampusMinimalBinding(sessionUser,bindingServices,minimalOptions):m.readCampusMinimalBinding(sessionUser,bindingServices)))
        context=minimal.context
        readBinding=minimal.binding
        minimalBinding=minimal.minimalBinding
        baseReply={desk:query.desk,intent:'unknown',answer:'',actions:[]}
      }catch{
        return NextResponse.json({desk:query.desk,intent:'unknown',source:'records',outcome:'unavailable',
          answer:'تعذّر التحقق من نطاق حسابك الآن، فلم أقرأ أي سجل. أعد المحاولة بعد قليل.',actions:[]},{headers})
      }
    }else{
      const legacy=inTime(await supervisorRecords(request,query,previous,binding=>{readBinding=binding}))
      context=legacy.context
      baseReply=legacy.reply
      minimalBinding=legacy.minimalBinding
    }
    if (!baseReply) {
      return NextResponse.json({ error: 'هذا البرنامج غير متاح في جلستك. حدّث المقر واختر برنامجًا من القائمة.' }, { status: 403, headers })
    }
    const requestPlan = campusRequestPlan(query.question, antecedent)
    const modelDirected=sharedUnderstanding?.mode==='tools'
    let orderedPlan=modelDirected&&sharedUnderstanding?planCampusDialogueTools(query,context,readBinding,deadlineMs,antecedent,sharedUnderstanding):planCampusOrderedRequest(query,context,readBinding,deadlineMs,antecedent)
    let inheritedBoundTopic=false, ambiguousBoundTopic=false
    // In AI mode a plan may execute only after the rebuild with the
    // positional AI decisions is accepted unchanged, or an inherited
    // single operation is proven against a positive decision at the
    // same position. A raw deterministic probe/inherited plan is
    // never executable on its own.
    let aiPlanValidated=modelDirected&&!!orderedPlan
    if(!modelDirected){
    if(!orderedPlan&&isCampusReferenceOnly(query.question)&&antecedent&&!isCampusReferenceOnly(antecedent)){
      const prior=planCampusOrderedRequest({...query,question:antecedent},context,readBinding,deadlineMs)
      if(prior&&!prior.overflow){
        const positive=prior.work.filter(item=>item.segment.state!=='excluded')
        if(positive.length===1&&positive[0].segment.state==='resolved'&&positive[0].tools.length===1){
          orderedPlan=prior;inheritedBoundTopic=true
        }else{prior.registry.dispose();ambiguousBoundTopic=true}
      }else if(prior?.overflow)ambiguousBoundTopic=true
    }
    if(readBinding){
      const probe=planCampusOrderedRequest(query,context,readBinding,deadlineMs,antecedent,{includeUnresolved:true})??orderedPlan
      if(probe&&!probe.overflow){
        const publicRole=['GUEST','VISITOR'].includes(context.role??'GUEST')
        const names=[context.name,...context.programs.map(p=>p.title),...context.cards.map(c=>c.title)].filter((v):v is string=>!!v)
        const role=context.role??'GUEST'
        const indexSelections=new Map<number,import('@/lib/campus-agent').CampusToolName>()
        const indexSelectionLists=new Map<number,import('@/lib/campus-agent').CampusToolName[]>()
        const indexFields=new Map<number,string>()
        const indexToolFields=new Map<string,string>()
        const indexToolScopes=new Map<string,'account'|'programme'|'public'>()
        const aiIndexSelections=new Set<number>()
        const indexBlocked=new Map<number,'excluded'|'clarify'>()
        const normalizeClause=(text:string)=>text.normalize('NFKC').replace(/[أإآٱ]/g,'ا')
          .replace(/[ً-ْـٰ]/g,'').replace(/ة/g,'ه').replace(/\s+/g,' ').trim()
        // Positional references consume successive occurrences of the
        // same clause text. A repeated phrase therefore binds to its
        // next segment, while distinct subclauses inside one segment
        // can still both bind to that segment.
        const normalizeWithMap=(text:string)=>{
          let normalized=''
          const offsets:number[]=[]
          for(let i=0;i<text.length;i++){
            const transformed=text[i].normalize('NFKC').replace(/[أإآٱ]/g,'ا')
              .replace(/[ً-ْـٰ]/g,'').replace(/ة/g,'ه')
            for(const char of transformed){
              if(/\s/.test(char)){
                if(!normalized||normalized.endsWith(' '))continue
                normalized+=' ';offsets.push(i)
              }else{
                normalized+=char;offsets.push(i)
              }
            }
          }
          if(normalized.endsWith(' ')){normalized=normalized.slice(0,-1);offsets.pop()}
          return {normalized,offsets}
        }
        const normalizedQuestion=normalizeWithMap(query.question)
        const occurrenceCursors=new Map<string,number>()
        for(const decision of sharedUnderstanding?.clauseDecisions??[]){
          const decisionText=normalizeClause(decision.text)
          let found=-1
          if(decisionText){
            const cursor=occurrenceCursors.get(decisionText)??0
            const match=normalizedQuestion.normalized.indexOf(decisionText,cursor)
            if(match>=0){
              occurrenceCursors.set(decisionText,match+decisionText.length)
              const offset=normalizedQuestion.offsets[match]??0
              found=probe.work.findIndex(work=>offset>=work.segment.start&&offset<work.segment.end)
              if(found<0)found=probe.work.findIndex(work=>offset<work.segment.end)
            }
          }
          if(found<0){
            const candidates=probe.work.flatMap((work,i)=>{
              const segmentText=normalizeClause(work.text.original)
              return segmentText.includes(decisionText)||decisionText.includes(segmentText)?[i]:[]
            })
            if(candidates.length===1)found=candidates[0]
            else if(probe.work.length===1)found=0
          }
          if(found<0)continue
          const work=probe.work[found]
          const index=(work.segment.sourceIndex??work.segment.index)+1
          if(decision.service){
            const list=indexSelectionLists.get(index)??[]
            if(!list.includes(decision.service))list.push(decision.service)
            indexSelectionLists.set(index,list)
            if(!indexSelections.has(index))indexSelections.set(index,decision.service)
            aiIndexSelections.add(index)
            // A positive decision for one reference never deletes a
            // blocked decision for another reference in the same
            // segment. The planner treats that conflict as blocked.
            if(decision.scope){
              const priorScope=indexToolScopes.get(index+':'+decision.service)
              if(priorScope&&priorScope!==decision.scope)indexBlocked.set(index,'clarify')
              else indexToolScopes.set(index+':'+decision.service,decision.scope)
            }
            if(decision.field){
              const priorField=indexToolFields.get(index+':'+decision.service)
              if(priorField&&priorField!==decision.field){
                // Two different closed fields for one service at the
                // same source position cannot collapse into one read;
                // the segment clarifies instead of dropping a field.
                indexBlocked.set(index,'clarify')
              }else indexToolFields.set(index+':'+decision.service,decision.field)
              if(!indexFields.has(index))indexFields.set(index,decision.field)
            }
          }else if(decision.blocked){
            // Retain the block even when a positive decision for a
            // different reference already mapped to this segment;
            // clarify is stronger than a plain exclusion.
            if(indexBlocked.get(index)!=='clarify')indexBlocked.set(index,decision.blocked)
          }
        }
        const requests=probe.work.map(w=>({
          index:(w.segment.sourceIndex??w.segment.index)+1,
          operationText:w.text.operation,
          unresolved:w.segment.state==='clarify'&&w.segment.evidence[0]==='unresolved'&&w.segment.evidence.every(e=>e==='unresolved'||e==='context-unit')||
            publicRole&&w.segment.state==='compound-clarify'&&w.segment.evidence.length===1&&w.segment.evidence[0]==='compound-unresolved',
          nominalCompound:w.segment.state==='compound-clarify',
          desk:query.desk,
        }))
        const aiEnabled=configuredDesk===undefined||configuredDesk.ai===true
        if(aiEnabled){
          for(const work of probe.work){
            const index=(work.segment.sourceIndex??work.segment.index)+1
            if(work.segment.state!=='excluded'&&!indexSelectionLists.has(index)&&!indexBlocked.has(index))
              indexBlocked.set(index,'clarify')
          }
        }
        // Only an explicitly disabled desk may use the legacy local
        // fallback. A malformed profile (ai neither true nor false)
        // fails closed: no understanding, no fallback, no composition.
        const legacyFallbackEnabled=configuredDesk?.ai===false
        const fallbackRequests=legacyFallbackEnabled?requests.filter(r=>r.unresolved&&!indexSelectionLists.has(r.index)&&!indexBlocked.has(r.index)):[]
        const fallback=inTime(await import('@/lib/campus-semantic-fallback'))
        const selected=fallback.selectCampusSemanticFallback(fallbackRequests.filter(r=>!r.nominalCompound),role,names)
        const selectedFields=new Map<string,string>()
        const sharedSelections=new Set<string>()
        const alternatives=new Map<string,readonly import('@/lib/campus-agent').CampusToolName[]>()
        if(publicRole){
          const remaining=fallbackRequests.filter(r=>!selected.has(r.operationText))
          if(remaining.length&&legacyFallbackEnabled){
            const publicMeaning=inTime(await import('@/lib/campus-public-meaning'))
            for(const [part,tools] of publicMeaning.selectCampusPublicAlternatives(remaining,role,names))alternatives.set(part,tools)
            const meaning=publicMeaning.selectCampusPublicMeaning(remaining.filter(r=>!alternatives.has(r.operationText)),role,names)
            for(const [part,tool] of meaning)selected.set(part,tool)
          }
        }
        // Verify the final operations themselves, not only that a
        // rebuild happened (الملك seq1679): every executable operation
        // must name a service the AI selected at that same sourceIndex,
        // carry exactly the selected closed field (required for the
        // staff-count services, forbidden otherwise), appear at most
        // once per clause, and never sit on a blocked position.
        const finalOperationsMatchAllowlist=(plan:typeof probe)=>{
          if(plan.overflow||plan.clauses.length!==plan.work.length)return false
          return plan.clauses.every((clause,position)=>{
            const work=plan.work[position]
            const sourceIndex=(work.segment.sourceIndex??work.segment.index)+1
            if(!clause.operations.length)return true
            if(indexBlocked.has(sourceIndex))return false
            const allowed=indexSelectionLists.get(sourceIndex)??[]
            const seen=new Set<string>()
            return clause.operations.every(operation=>{
              const operationKey=operation.tool+':'+(operation.ordinal??'');if(!allowed.some(tool=>tool===operation.tool)||seen.has(operationKey))return false
              seen.add(operationKey)
              const invocation=plan.invocations.get(JSON.stringify(operation))
              if(!invocation||invocation.tool.name!==operation.tool)return false
              const expectedField=indexToolFields.get(sourceIndex+':'+operation.tool)
              const expectedScope=indexToolScopes.get(sourceIndex+':'+operation.tool)
              const verifiedScope=plan.registry.verified(operation.scope)
              // The semantic scope is part of the positive decision:
              // a rebuilt operation with the same service/field/index
              // but account instead of programme (or the reverse) is
              // a different read and must clarify before any reader.
              if(!verifiedScope||expectedScope!==undefined&&verifiedScope.kind!==expectedScope)return false
              if(operation.tool==='today.tasks'&&expectedScope===undefined)return false
              if(operation.tool==='admin.transactions'||operation.tool==='supervisor.students')
                return !!expectedField&&invocation.field===expectedField
              return expectedField===undefined&&invocation.field===undefined
            })
          })
        }
        if(selected.size||alternatives.size||indexSelectionLists.size||indexBlocked.size){
          // A reference-only follow-up inherits its programme scope
          // from the antecedent. Keep that single inherited operation
          // only when a positive AI decision at the same position
          // names exactly its service and no clause is blocked;
          // rebuilding from the reference text alone would lose the
          // antecedent programme.
          const inheritedPlan=aiEnabled&&inheritedBoundTopic&&orderedPlan&&!orderedPlan.overflow?orderedPlan:undefined
          const inheritedOperations=inheritedPlan
            ? inheritedPlan.clauses.flatMap(clause=>clause.operations.map(operation=>({index:clause.index,tool:operation.tool,
              scopeKind:inheritedPlan.registry.verified(operation.scope)?.kind,
              field:inheritedPlan.invocations.get(JSON.stringify(operation))?.field}))) : []
          const inheritedField=inheritedOperations.length===1
            ? indexToolFields.get(inheritedOperations[0].index+':'+inheritedOperations[0].tool) : undefined
          const inheritedScope=inheritedOperations.length===1
            ? indexToolScopes.get(inheritedOperations[0].index+':'+inheritedOperations[0].tool) : undefined
          const inheritedProven=inheritedOperations.length===1&&indexBlocked.size===0&&
            indexSelectionLists.size===1&&
            JSON.stringify(indexSelectionLists.get(inheritedOperations[0].index))===JSON.stringify([inheritedOperations[0].tool])&&
            inheritedOperations[0].scopeKind!==undefined&&
            (inheritedScope===undefined
              ? inheritedOperations[0].tool!=='today.tasks'
              : inheritedOperations[0].scopeKind===inheritedScope)&&
            ((inheritedOperations[0].tool==='admin.transactions'||inheritedOperations[0].tool==='supervisor.students')
              ? !!inheritedField&&inheritedOperations[0].field===inheritedField
              : inheritedField===undefined&&inheritedOperations[0].field===undefined)
          if(inheritedProven){
            aiPlanValidated=true
            if(probe!==orderedPlan)probe.registry.dispose()
          }else{
          const next=planCampusOrderedRequest(query,context,readBinding,deadlineMs,antecedent,{selections:selected,fields:selectedFields,aiSelections:sharedSelections,indexSelections,indexSelectionLists,indexFields,indexToolFields,indexToolScopes,aiIndexSelections,indexBlocked,alternatives,verifiedSegments:probe.work.map(w=>w.segment)})
          if(next&&!next.overflow&&JSON.stringify(next.work.map(w=>w.text.original))===JSON.stringify(probe.work.map(w=>w.text.original))&&
            (!aiEnabled||finalOperationsMatchAllowlist(next))){
            if(probe!==orderedPlan)probe.registry.dispose()
            if(orderedPlan&&orderedPlan!==probe&&!orderedPlan.overflow)orderedPlan.registry.dispose()
            orderedPlan=next;inheritedBoundTopic=false;aiPlanValidated=true
          }else if(aiEnabled){
            // Rebuild failed or segmentation changed: the raw probe /
            // inherited deterministic plan must not execute, because
            // it was built before the positional AI blocks were
            // applied (a refused clause could be read). Clarify the
            // inseparable request with zero reader/compose calls.
            if(next&&!next.overflow)next.registry.dispose()
            if(probe!==orderedPlan)probe.registry.dispose()
            if(orderedPlan&&!orderedPlan.overflow)orderedPlan.registry.dispose()
            return NextResponse.json({desk:query.desk,intent:'unknown',source:'records',outcome:'clarify',
              answer:'تعذّر فصل بنود سؤالك بصورة مؤكدة، فلم أقرأ أي سجل. حدّد كل بند لوحده حتى أتحقق من المصدر الرسمي دون قراءة بند رفضته.',
              actions:[],contextAmbiguous:true},{headers})
          }else{
            if(next&&!next.overflow)next.registry.dispose()
            if(!inheritedBoundTopic){
              if(probe!==orderedPlan&&orderedPlan&&!orderedPlan.overflow)orderedPlan.registry.dispose()
              orderedPlan=probe
            }else if(probe!==orderedPlan)probe.registry.dispose()
          }
          }
        }else if(!orderedPlan){
          orderedPlan=probe
        }else if(probe!==orderedPlan){
          probe.registry.dispose()
        }
      }
    }
    }
    if(minimalBinding&&!orderedPlan)return NextResponse.json({desk:query.desk,intent:'unknown',source:'records',outcome:'clarify',
      answer:'تعذّر تحديد النطاق بصورة مؤكدة، فلم أقرأ أي سجل. حدّد حالة الحساب أو البرنامج أو الدفعة التي تقصدها.',actions:[],parts:[{index:1,outcome:'clarify',answer:'تعذّر تحديد النطاق بصورة مؤكدة، فلم أقرأ أي سجل.'}]},{headers})
    if(orderedPlan?.overflow)return NextResponse.json({desk:query.desk,intent:'unknown',source:'records',outcome:'clarify',
      answer:'قسّم سؤالك إلى عدد أقل من الأجزاء حتى أتحقق من كل مصدر دون إسقاط شيء.',actions:[]},{headers})
    if(aiUnderstandingEnabled&&orderedPlan&&!aiPlanValidated&&
      orderedPlan.clauses.some(clause=>clause.operations.length>0)){
      // No validated rebuild/inherited proof: never execute a raw
      // deterministic plan in AI mode.
      orderedPlan.registry.dispose()
      return NextResponse.json({desk:query.desk,intent:'unknown',source:'records',outcome:'clarify',
        answer:'تعذّر فصل بنود سؤالك بصورة مؤكدة، فلم أقرأ أي سجل. حدّد كل بند لوحده حتى أتحقق من المصدر الرسمي دون قراءة بند رفضته.',
        actions:[],contextAmbiguous:true},{headers})
    }
    if(orderedPlan&&!orderedPlan.overflow)orderedRegistry=orderedPlan.registry
    // Public visitors asking for a gated service need the official
    // access condition and navigation, not a student's private record.
    // Keep only the canonical public application action; no provider call
    // or student dashboard action. Mixed/ambiguous requests keep their
    // independent ordered outcomes rather than collapsing into guidance.
    // In AI mode the verified single positive self-service decision,
    // together with the rebuilt denied private-read plan, determines
    // the official navigation. Do not require an outage phrase match.
    // An unverified account retains its existing verification boundary.
    const publicDecision=sharedUnderstanding?.clauseDecisions.length===1
      ? sharedUnderstanding.clauseDecisions[0] : undefined
    const publicService=publicDecision?.service
    const publicServiceDesk=publicService==='supervisor.notes'?'advisor'
      : publicService==='lectures.schedule'?'lecturer':undefined
    const aiAccessReply=aiUnderstandingEnabled&&aiPlanValidated&&publicServiceDesk&&
      publicDecision&&!publicDecision.blocked&&publicDecision.index===1&&
      publicDecision.wholeTurn===true&&publicDecision.text.trim()===query.question.trim()&&!campusIsRefusal(query.question)&&
      !query.programId&&['GUEST','VISITOR'].includes(sessionRole)&&context.role===sessionRole&&
      orderedPlan&&!orderedPlan.overflow&&orderedPlan.work.length===1&&
      orderedPlan.work[0].tools.length===1&&orderedPlan.work[0].tools[0].name===publicService
      ? campusPublicServiceAccessReply(publicServiceDesk) : null
    const accessReply=aiUnderstandingEnabled?aiAccessReply
      : 'publicAccessCondition' in baseReply&&typeof baseReply.publicAccessCondition==='string'?baseReply:null
    if(orderedPlan&&!orderedPlan.overflow&&orderedPlan.work.length===1&&
      orderedPlan.work[0].segment.state==='resolved'&&
      ['GUEST','VISITOR','UNVERIFIED'].includes(context.role??'')&&
      orderedPlan.immediate.get(1)==='denied'&&accessReply&&
      'publicAccessCondition' in accessReply&&typeof accessReply.publicAccessCondition==='string'){
      return NextResponse.json({desk:accessReply.desk,intent:accessReply.intent,source:'records',outcome:'denied',
        answer:accessReply.answer,publicAccessCondition:accessReply.publicAccessCondition,
        actions:(accessReply.actions??[]).filter(action=>action.href==='/apply'),contextAmbiguous:true},{headers})
    }
    if(!orderedPlan&&privateCampusProgramConflict(query.question,context,query.programId))
      return NextResponse.json({desk:query.desk,intent:'unknown',source:'records',outcome:'clarify',
        answer:'البرنامج المقصود في كلامك مختلف عن البرنامج المختار أو يشير لأكثر من برنامج. حدّد البرنامج من القائمة حتى أقرأ سجله الصحيح دون خلط.',actions:[]},{headers})
    // No substantive topic means no authority to choose a ledger or
    // program from the desk name alone. A known antecedent may be resolved.
    const antecedentPlan = antecedent ? campusRequestPlan(antecedent) : null
    const priorTargets = antecedentPlan?.clauses.filter(c => c.operation !== 'excluded') ?? []
    const antecedentFinance = antecedent ? campusFinanceFocus(antecedent,undefined,false) : undefined
    const singleFinancialReference = antecedentFinance && !['clarify','invoice-and-plan'].includes(antecedentFinance) ||
      Boolean(antecedent && (context.role==='ADMIN'||context.role==='SUPERVISOR') && staffInvoiceOnly(antecedent))
    const confirmedSingleTopic = inheritedBoundTopic || Boolean(antecedentPlan?.complete && priorTargets.length===1 || singleFinancialReference)
    const hasAuthorizedOrderedRead=Boolean(orderedPlan&&!orderedPlan.overflow&&
      orderedPlan.clauses.some(clause=>clause.operations.length>0))
    if (!hasAuthorizedOrderedRead && isCampusReferenceOnly(query.question) &&
        (ambiguousFollowUp || ambiguousBoundTopic || !antecedent?.trim() || isCampusReferenceOnly(antecedent) || priorTargets.length>1 || !confirmedSingleTopic)) {
      return NextResponse.json({ desk: query.desk, intent: 'unknown', source: 'records',
        outcome: 'clarify', answer: !isUnscopedCampusRemainder(query.question)
          ? 'أي سجل تقصد؟ حدّد الموضوع حتى أتابعه معك من المصدر الرسمي.'
          : query.desk === 'finance-scholarships'
          ? 'تقصد مبلغ فاتورة، ولا المتبقي من خطة الرسوم؟'
          : 'متبقي من شو بالضبط: الرسوم، وحدات الدراسة، موعد، أو شيء ثاني؟', actions: [] }, { headers })
    }
    if (!orderedPlan && context.role === 'STUDENT' && requestPlan.complete &&
        requestPlan.clauses.length === 1 && requestPlan.clauses[0].operation === 'cohort-launch') {
      const selected = query.programId ? context.programs.find(p => p.id === query.programId)
        : context.programs.length === 1 ? context.programs[0] : undefined
      const clarification = !query.programId && context.programs.length > 1
        ? 'أي برنامج تقصد؟ اختر البرنامج من حسابك حتى أتحقق من موعد دفعته.'
        : selected?.cohortLaunch?.status === 'ambiguous'
          ? 'يظهر أكثر من طلب انتظار لنفس البرنامج. حدّد الطلب المقصود لدى القبول حتى نتحقق من موعده.'
          : undefined
      if (clarification) return NextResponse.json({ desk:'admissions-officer', intent:'unknown', source:'records',
        outcome:'clarify', answer:clarification, actions:[] }, { headers })
      if (selected?.state === 'waiting' && !selected.cohortLaunch) {
        return NextResponse.json({ desk:'admissions-officer', intent:'unknown', source:'records',
          outcome:'unavailable', answer:'تعذّر التحقق من موعد إطلاق دفعتك من السجل الرسمي الآن. أعد المحاولة بعد قليل.', actions:[] }, { headers })
      }
    }
    const financeFocus = !orderedPlan && context.role === 'STUDENT' &&
      (query.programId ? context.programs.some(program => program.id === query.programId) : true)
        ? campusFinanceFocus(query.question, previous ?? history?.at(-1), query.desk === 'finance-scholarships')
        : undefined
    if (financeFocus === 'clarify') {
      return NextResponse.json({ desk: 'finance-scholarships', intent: 'unknown', source: 'records',
        outcome: 'clarify', answer: 'تقصد مبلغ فاتورة، ولا المتبقي من خطة الرسوم؟', actions: [] }, { headers })
    }
    if ((context.role === 'ADMIN' || context.role === 'SUPERVISOR') &&
        /^\s*(?:(?:ما|شو|ايش) (?:حال[ةه]|وضع|رقم) |(?:كم|قديش) (?:مبلغ|قيم[ةه]) )?فاتورتي الشخصي[ةه][؟?!. ]*$/
          .test(query.question.normalize('NFKC').replace(/[أإآٱ]/g, 'ا').replace(/[ً-ْـٰ]/g, ''))) {
      return NextResponse.json({ desk: 'finance-scholarships', intent: 'staff', source: 'records', outcome: 'denied',
        answer: 'لا أقدر أقرأ فاتورتك الشخصية من دور الموظف؛ الأرقام المتاحة هون تخص نطاق عملك.', actions: [] }, { headers })
    }
    const directorInquiry = modelDirected?undefined:campusDirectorInquiry(query.question, previous ?? history?.at(-1))
    const staffInvoiceCompanion = (context.role === 'ADMIN' || context.role === 'SUPERVISOR')
      ? staffInvoiceCountPair(query.question, context.role) : undefined
    const focusedStaffInvoices = (context.role === 'ADMIN' || context.role === 'SUPERVISOR') &&
      (Boolean(staffInvoiceCompanion) || staffInvoiceOnly(query.question, previous ?? history?.at(-1)))
    const reply = financeFocus ? { ...baseReply, desk: 'finance-scholarships' as const,
      intent: 'payment-history', answer: '',
      actions: [{ label: 'عرض سجل المدفوعات', href: '/dashboard?tab=payments' }] } : baseReply
    // Provider selection follows the platform settings. Account records stay here.
    const office=body.desk==='faculty-exams'?'faculty-exams':query.desk
    const restricted=()=>({voice:false,ai:false,faq:[],instructions:''})
    requireTime()
    const profile=inTime(await deskProfile(office).catch(restricted))
    const target=query.desk===reply.desk?profile:inTime(await deskProfile(reply.desk).catch(restricted))
    if(voice==="member" && (profile?.voice===false||target?.voice===false)) return NextResponse.json({error:'الصوت متوقف لهذا المكتب.'},{status:403,headers})
    // No ready-answer shortcuts (Haris 2026-12-21): even the voice
    // question is phrased by the AI from the record facts below.
    // Single reply owner: AI phrasing is the only visible answer, bound to
    // this asker's question and record facts (masked before any provider
    // call). Suggested-question buttons stay, but their FAQ answers are
    // never passed to the composer: a fixed template value must not sit
    // beside, or override, this asker's live record. Fallback is a short
    // records answer, never stacked.
    // الملك's displayed-exam reference: the browser only echoes an opaque
    // handle + conversation id; identity comes from the verified session.
    // The handle never reaches the model or the answer text.
    const conversationId=typeof body.conversationId==='string'&&/^[a-zA-Z0-9_-]{1,120}$/.test(body.conversationId)
      ? body.conversationId : undefined
    const examReference=typeof body.examReference==='string'&&body.examReference.length<=64
      ? body.examReference : undefined
    let displayedExams: {scope:import('@/lib/campus-exam-conversation').CampusExamConversationScope,
      facts:import('@/lib/student-exam-summary').StudentExamFact[]} | undefined
    const displayHeadings=[context.name,...(context.programs ?? []).map(p=>p.title)]
    // Account identity from the verified session context only (Haris
    // 2026-12-22: every account bound to every employee by role, program
    // and record): role + every program with its state/mode + the
    // selected program. Titles stay behind masked fact tokens.
    const askerPrograms=context.programs ?? []
    const selectedProgram=query.programId
      ? askerPrograms.find(p=>p.id===query.programId) : undefined
    let supportTarget:CampusSupportTarget=modelDirected?{kind:'none'}:campusSupportTarget(campusRequestParts(query.question).filter(part=>!campusIsRefusal(part)).join(' '))
    // A reference-only follow-up inherits a single previously named
    // ticket, never its old status. The official reader checks ownership
    // again; a compound or multi-ticket antecedent cannot pick a target.
    if(!modelDirected&&supportTarget.kind==='none'&&antecedent&&isCampusReferenceOnly(query.question)&&confirmedSingleTopic){
      const priorSupport=campusSupportTarget(antecedent)
      if(priorSupport.kind==='specific')supportTarget=priorSupport.references.length>1?{kind:'clarify'}:priorSupport
    }
    const modelSupportReferences=sharedUnderstanding?.clauseDecisions.flatMap(d=>d.qualifier?.service==='support.status'&&d.qualifier.kind==='specific'?d.qualifier.target.references:[])??[]
    const privateValues=[...displayHeadings,...Object.values(context.staffFacts ?? {}),...(supportTarget.kind==='specific'?supportTarget.references:[]),...modelSupportReferences]
    let agendaReadFailed = false
    let financeAccessDenied = false
    // Absent profile is the production AI-on default; a present profile
    // is AI-on only with explicit ai===true (false or malformed is off).
    const profileAiOff=(p:typeof profile)=>p!==undefined&&p?.ai!==true
    const officeAiDisabled = profileAiOff(profile) || profileAiOff(target)
    // Opening a public form is an official action, not a generated reply.
    // Keep it available without a provider for an explicit local plan only.
    const standaloneRequest = officeAiDisabled ? campusRequestPlan(query.question) : null
    const procedureActions: import('@/lib/campus-dialogue-contract').CampusReplyAction[] = standaloneRequest?.complete
      ? officialProcedureActions(
          standaloneRequest.clauses.some(clause => clause.operation === 'access-guidance'),
          standaloneRequest.clauses.some(clause => clause.operation === 'application-guidance'),
          context.role)
      : []
    // Every speaking desk now reads its official card before invoking the
    // single existing platform AI service.
    const serverFirst = true
    // The official reader implementation has a single owner. Each invocation
    // receives its own question, target metadata and action accumulator; a
    // compound request must never mutate a sibling's question or actions.
    type OfficialReadEffects = {
      calendarDay?: ReturnType<typeof campusCalendarDay>
      agendaReadFailed:boolean
      financeAccessDenied:boolean
      displayedExams:typeof displayedExams
      libraryEntitled?:boolean
      librarySnapshot?:string
      libraryQuery?:import('@/lib/campus-library-facts').CampusLibraryQuery
      cohortStartsAt?:string
      trainingSnapshot?:string
      transcriptSnapshot?:string
      examSnapshot?:string
      examScope?:CampusBoundScope
      maskedInvoiceRefs?:string[]
      invoicePrivacyText?:string
      admissionSnapshot?:string
      ceremonySnapshot?:string
      certificateSnapshot?:string
      certificateSerials?:string[]
      lectureSnapshot?:string
      meetingSnapshot?:string
      meetingKind?:'all'|'personal'|'advisor'
      scholarshipSnapshot?:string
      scholarshipIncludeCoverage?:boolean
      thesisSnapshot?:string
      supervisionSnapshot?:string
      studySnapshot?:string
      studyIncludeUnits?:boolean
      assignmentSnapshot?:string
      assignmentReferenceAt?:string
      assignmentParameters?:CampusAssignmentParameters
      catalogHasPublishedProgram?:boolean
    }
    const readEffects:OfficialReadEffects={agendaReadFailed:false,financeAccessDenied:false,displayedExams:undefined}
    function officialToolReader(args:{
      query:NonNullable<typeof query>;reply:NonNullable<typeof reply>;financeFocus:typeof financeFocus
      directorInquiry:typeof directorInquiry;focusedStaffInvoices:typeof focusedStaffInvoices
      staffInvoiceCompanion:typeof staffInvoiceCompanion;supportTarget:typeof supportTarget
      previous:typeof previous;history:typeof history;procedureActions:typeof procedureActions
      effects:OfficialReadEffects;boundScope?:CampusBoundScope;selectedField?:string;serviceQualifier?:CampusResolvedServiceQualifier;serviceParameters?:CampusFinanceParameters
      publicGrantContext?:typeof context
      reviewTarget?:CampusStudentReviewTarget;libraryParameters?:CampusLibraryParameters;catalogParameters?:CampusCatalogParameters;academicParameters?:CampusAcademicParameters
    }):import('@/lib/campus-agent').CampusToolExecutor {
      const {query,reply,financeFocus,directorInquiry,focusedStaffInvoices,staffInvoiceCompanion,supportTarget,
        previous,history,procedureActions,effects,boundScope,selectedField,serviceQualifier,serviceParameters,
        reviewTarget,libraryParameters,catalogParameters,academicParameters}=args
      const grantContext=args.publicGrantContext??context
      return async plan => {
      requireTime()
      const requested = plan.request?.clauses ?? []
      const positiveQuestion = campusRequestParts(query.question).filter(part=>!campusIsRefusal(part)).join(' ')
      const invoiceWithoutPlan = requested.some(clause => clause.operation === 'invoice') &&
        !/(?:خط[ةه] (?:ال)?رسوم|باقي (?:علي )?من الرسوم|تقسيط|أقساط|اقساط)/.test(positiveQuestion)
      // The source-bound planner already selected and authorized these
      // services. Re-parsing the original wording with the old regex here
      // discards an otherwise valid semantic selection and its real form.
      const accessGuide = plan.tools.some(tool => tool.name === 'support.access_help') &&
        (plan.strictSource || requested.some(clause => clause.operation === 'access-guidance'))
      const applicationGuide = plan.tools.some(tool => tool.name === 'admissions.application_help') &&
        (plan.strictSource || requested.some(clause => clause.operation === 'application-guidance'))
      procedureActions.push(...officialProcedureActions(accessGuide, applicationGuide, context.role))
      const procedureFacts = [
        ...(accessGuide ? [{ type: 'support_access_help', source: 'official-account-procedure',
          value: passwordRecoverySteps }] : []),
        ...(applicationGuide ? [{ type: 'admission_help', source: 'official-admission-procedure',
          // Public procedure describes the applicant, not the role of
          // the person currently asking (an admin may ask for a new visitor).
          // The conditional public instructions cover either account state.
          value: registrationStepsFor(plan.strictSource ? false : Boolean(context.role && !['GUEST', 'UNVERIFIED', 'DISABLED'].includes(context.role))) }] : []),
      ]
      // These are the existing public grant cards from the platform
      // context, never an estimate from the program catalogue or a
      // personal waiver. Preserve a partially unreadable source.
      const wantsPublicGrants = (serverFirst || requested.some(clause => clause.operation === 'offers')) &&
        plan.tools.some(tool => tool.name === 'scholarships.offers')
      const publicGrantFacts = wantsPublicGrants ? (() => {
        const grantFact = (value: string) => ({
          type: 'scholarship_offer', source: 'official-public-scholarships', value,
        })
        const grantProgramId=boundScope?.kind==='public'?boundScope.programId:undefined
        const resolved=publicGrantProgramTargets(query.question,grantContext,grantProgramId)
        const {unresolved}=resolved
        // A bound public programme ID is already resolved from the user's
        // wording/history by the registry, unlike the private UI selector.
        // Recover its published title for an honest empty grant result.
        const boundCard=grantProgramId&&readBinding?.publicProgramIds.includes(grantProgramId)
          ? grantContext.cards.find(card=>card.programId===grantProgramId&&card.label==='فتح طلب الالتحاق'&&card.href==='/apply?program='+encodeURIComponent(grantProgramId))
          : undefined
        const targets=resolved.targets.length||unresolved||!boundCard||!grantProgramId
          ? resolved.targets : [{id:grantProgramId,title:boundCard.title}]
        const targetIds=new Set(targets.map(p=>p.id))
        if(unresolved&&!targets.length)return [{...grantFact('حدّد اسم البرنامج في الدليل الرسمي حتى أتحقق من منح البرنامج المقصود.'),outcome:'clarify' as const}]
        const open = grantContext.cards.filter(card => card.label === 'مراجعة المنحة' &&
          card.href.startsWith('/apply?program=') && (targetIds.size ? Boolean(card.programId&&targetIds.has(card.programId)) : !grantProgramId || card.programId === grantProgramId))
        if(targets.length>8)return [{...grantFact('حدّد عددًا أقل من البرامج حتى أعرض منح كل برنامج دون إسقاط أي منها.'),outcome:'clarify' as const}]
        const perTarget=Math.max(1,Math.floor(8/Math.max(1,targets.length)))
        const visible=targets.length?targets.flatMap(target=>open.filter(card=>card.programId===target.id).slice(0,perTarget)):open.slice(0,8)
        // An account-wide public discovery must not inherit the private UI
        // programme, but its verified individual grant cards still offer
        // the matching official programme action, never an arbitrary href.
        if(boundScope?.kind==='public'&&grantContext.grantStatus==='verified')for(const card of visible){
          const id=card.programId
          if(id&&readBinding?.publicProgramIds.includes(id)&&(!boundScope.programId||id===boundScope.programId)){
            const href='/apply?program='+encodeURIComponent(id)
            if(card.href===href&&!procedureActions.some(action=>action.href===href))procedureActions.push({href,label:'مراجعة المنحة داخل المقر'})
          }
        }
        const facts:CampusTypedFact[] = visible.map(card => grantFact(card.title + ' — ' + card.detail))
        if(grantContext.grantStatus==='verified')for(const target of targets)
          if(!open.some(card=>card.programId===target.id)) facts.push({...grantFact('لا تظهر منح عامة متاحة لبرنامج «'+target.title+'» حاليًا.'),...(plan.strictSource?{outcome:'empty'}:{})})
        if (grantContext.grantStatus === 'unverified' || !grantContext.grantStatus)
          facts.push({...grantFact('تعذّر التحقق من كل المنح المتاحة حاليًا.'),...(plan.strictSource?{outcome:'unavailable'}:{})})
        else if (grantContext.grantStatus === 'disabled')
          facts.push({...grantFact('قائمة المنح العامة غير مفعّلة حاليًا.'),...(plan.strictSource?{outcome:'unavailable'}:{})})
        else if (!open.length&&!targets.length) facts.push({...grantFact('لا تظهر منح عامة متاحة في النطاق المختار حاليًا.'),...(plan.strictSource?{outcome:'empty'}:{})})
        if (open.length > visible.length) facts.push(grantFact('هذه بعض المنح المتاحة، وليس القائمة كاملة.'))
        return [...facts,...(unresolved?[{...grantFact('حدّد اسم البرنامج الآخر في الدليل الرسمي حتى أتحقق من منحه بصورة مستقلة.'),outcome:'clarify' as const}]:[])]
      })() : []
      const todayFacts = plan.tools.some(tool => tool.name === 'today.tasks')
        ? inTime(await import('@/lib/campus-today-dialogue').then(inTime).then(({agendaFacts,agendaUsesProgramme}) => {
            const scoped = boundScope ? boundScope.kind==='programme' : agendaUsesProgramme(query.question, previous ? [previous] : history)
            if (scoped && !query.programId) return [{type:'today_program_required',source:'campus-today',
              value:'حدّد البرنامج في المقر حتى أقدر أعرض تذكيراته لحاله.'}]
            return agendaFacts(async () => boundScope
              ?(inTime(await import('@/lib/campus-today-reader'))).campusTodayResponse(request,boundScope,todayInternalAllowance)
              :(inTime(await import('@/app/api/campus/today/route'))).GET(request),
              boundScope?.kind==='programme'?boundScope.programId:scoped?query.programId:undefined,boundScope?.actorId)
          })
          .catch(error => {
            // A missing agenda must not hide a separately authorized answer.
            if (!plan.tools.some(tool => tool.name !== 'today.tasks')) throw error
            effects.agendaReadFailed = true
            return [{type:'today_unavailable', source:'campus-today',
              value:'تعذّرت قراءة مهام اليوم، فلا أستطيع تأكيد وجود تذكيرات أو عدمها الآن.'}]
          }))
        : []
      const adapter = financeFocus || focusedStaffInvoices || directorInquiry ||
        plan.strictSource ? [] : typedFactsFromAuthorizedReply(reply, plan)
      const wantsExams = !!query.programId && !plan.excluded.includes('exams') &&
        plan.tools.some(tool => tool.name.startsWith('exams.'))
      const wantsSupport = !plan.excluded.includes('support') &&
        plan.tools.some(tool => tool.name === 'support.status')
      const wantsFinance = !plan.excluded.includes('finance') &&
        plan.tools.some(tool => tool.name === 'finance.invoices')
      const wantsAdmissions = !plan.excluded.includes('admissions') &&
        plan.tools.some(tool => tool.name === 'admissions.status')
      const wantsCohortLaunch = !plan.excluded.includes('admissions') &&
        plan.tools.some(tool => tool.name === 'admissions.cohort_launch')
      const wantsCatalog = !plan.excluded.includes('programs') &&
        !plan.excluded.includes('programs.catalog') &&
        plan.tools.some(tool => tool.name === 'programs.catalog')
      const wantsAssignments = !plan.excluded.includes('assignments') &&
        plan.tools.some(tool => tool.name === 'assignments.list')
      const wantsCertificates = !plan.excluded.includes('certificates') &&
        plan.tools.some(tool => tool.name === 'certificates.status')
      const wantsTraining = plan.tools.some(tool=>tool.name==='training.plan') && !plan.excluded.includes('training')
      const wantsTranscript = plan.tools.some(tool=>tool.name==='academic-record.transcript') && !plan.excluded.includes('academic-record')
      const wantsStudy = !plan.excluded.includes('program') &&
        plan.tools.some(tool => tool.name === 'program.progress' || tool.name === 'program.units')
      const wantsInstallments = !plan.excluded.includes('finance') &&
        plan.tools.some(tool => tool.name === 'finance.installments')
      const wantsScholarships = !plan.excluded.includes('scholarships') &&
        plan.tools.some(tool => tool.name === 'scholarships.status')
      const wantsSupervision = !plan.excluded.includes('supervisor') &&
        plan.tools.some(tool => tool.name === 'supervisor.notes')
      const wantsLectures = !plan.excluded.includes('lectures') &&
        plan.tools.some(tool => tool.name === 'lectures.schedule')
      const wantsMeetings = !plan.excluded.includes('meetings') &&
        plan.tools.some(tool => tool.name === 'meetings.schedule')
      const wantsThesis = !plan.excluded.includes('thesis') &&
        plan.tools.some(tool => tool.name === 'thesis.status')
      const wantsSupervisorStudents = !plan.excluded.includes('supervisor') &&
        !plan.excluded.includes('supervisor.students') &&
        plan.tools.some(tool => tool.name === 'supervisor.students')
      const wantsAdmin = !plan.excluded.includes('admin') &&
        plan.tools.some(tool => tool.name === 'admin.transactions')
      const wantsReviews = !plan.excluded.includes('reviews') &&
        plan.tools.some(tool => tool.name === 'reviews.status')
      const wantsDirectorCase = !plan.excluded.includes('director') &&
        plan.tools.some(tool => tool.name === 'director.case')
      const wantsLibrary = !plan.excluded.includes('library') &&
        plan.tools.some(tool => tool.name === 'library.search' || tool.name === 'library.explain')
      // Official typed sources replace their adapter lines; other
      // domains keep the authorized-reply adapter until their
      // tools land. Support and finance read the session only,
      // after the plan, and their private values stay behind
      // fact tokens.
      const cohortOnly = wantsCohortLaunch && plan.tools.every(tool => tool.name === 'admissions.cohort_launch')
      let base = cohortOnly ? [] : adapter.filter(fact =>
        !(wantsExams && /^(exam_|appeal_)/.test(fact.type)) &&
        !(wantsSupport && fact.type === 'support_status') &&
        !(wantsFinance && fact.type === 'invoice') &&
        !((wantsAdmissions || wantsCohortLaunch) && fact.type === 'admission_status') &&
        !(wantsAssignments && fact.type === 'assignment_status') &&
        !(wantsCertificates && fact.type === 'certificate_status') &&
        !(wantsStudy && (fact.type === 'program_progress' || fact.type === 'program_units')) &&
        !(wantsSupervision && fact.type === 'supervisor_notes') &&
        !(wantsLectures && fact.type === 'lecture_schedule') &&
        !(wantsMeetings && fact.type === 'meeting_schedule') &&
        !(wantsInstallments && fact.type === 'installment_status') &&
        !(wantsCatalog && fact.type === 'authorized_record') &&
        !(wantsPublicGrants && fact.type === 'scholarship_offer'))
      if(wantsSupport&&(supportTarget.kind==='specific'||supportTarget.kind==='clarify'))
        base=base.filter(fact=>fact.type!=='authorized_record'&&fact.type!=='support_status')
      const supportFacts = wantsSupport
        ? inTime(await readCampusFactSection('support', async () => {
            if(supportTarget.kind==='specific'||supportTarget.kind==='clarify'){
              const {readCampusSupportTicketFacts,supportTicketFactsToTypedFacts}=inTime(await import('@/lib/campus-support-ticket-facts'))
              return supportTicketFactsToTypedFacts(supportTarget.kind==='clarify'?{status:'clarify'}:inTime(await readCampusSupportTicketFacts(supportTarget,boundScope)))
            }
            const kind=serviceQualifier?.service==='support.status'&&serviceQualifier.kind==='aggregate'?serviceQualifier.category:plan.strictSource?campusSupportAggregateKind(query.question):'all'
            return supportFactsToTypedFacts(inTime(await import('@/lib/campus-support-facts').then(inTime).then(m=>m.readCampusSupportFacts(boundScope,kind))),plan,kind)
          }))
        : []
      const financeRead = wantsFinance
        ? inTime(await safeCampusSourceResult(() => import('@/lib/campus-finance-facts').then(inTime)
            .then(m => m.readCampusFinanceFacts(query.programId,boundScope))))
        : null
      effects.financeAccessDenied ||= financeRead?.status === 'not_accessible'
      const financeFacts = financeRead?.status === 'ok' && financeFocus === 'due-date'
        ? [{ type: 'invoice_status', source: 'official-finance-record',
            value: 'موعد استحقاق مؤكد غير متاح في سجل الفواتير المعروض؛ لا أقدر أحدّد مبلغًا مستحقًا اليوم من هذا السجل' }]
        : financeFocus === 'plan' && financeRead?.status === 'ok'
          ? []
          : financeRead
            ? financeFactsToTypedFacts(
                financeRead,
                plan,
                {
                  ...(serviceParameters?.service === 'finance.invoices'
                    ? { field: serviceParameters.field, ...(serviceParameters.purpose ? { purpose: serviceParameters.purpose } : {}) }
                    : {}),
                  question: query.question,
                  privacyText: effects.invoicePrivacyText,
                  onMaskedReference: ref => (effects.maskedInvoiceRefs ??= []).push(ref),
                },
              )
            : []
      // A failed official read must not erase the authorized
      // context card already read for this same session/program:
      // keep it beside the honest unreadable line. A denied read
      // (not_accessible) restores nothing.
      if (financeRead?.status === 'unavailable') {
        base = [...base, ...adapter.filter(fact => fact.type === 'invoice')]
      }
      const admissionFacts = wantsAdmissions
        ? inTime(await readCampusFactSection('admissions', async () => {
            const read = inTime(await import('@/lib/campus-admission-facts').then(inTime)
              .then(m => m.readCampusAdmissionFacts(query.programId,boundScope)))
            if (read.status === 'ok') effects.admissionSnapshot = JSON.stringify(read.applications)
            return admissionFactsToTypedFacts(
              read,
              plan,
              serviceParameters?.service === 'admissions.status'
                ? { field: serviceParameters.field, question: query.question }
                : { question: query.question },
            )
          }))
        : []
      // Public catalogue only, after the plan: no session, no
      // application record, and titles stay behind fact tokens.
      // Published general admission requirements ride along so a
      // conditions question answers from the same official read;
      // they never decide the asker's eligibility. Titles the
      // asker explicitly named are extracted locally and target
      // the public offerings before the catalogue limit, and a
      // degree named with no specialization passes its category
      // for the same pre-limit filter; a generic question
      // extracts neither and keeps the open list.
      const cohortFacts = wantsCohortLaunch ? plan.strictSource&&boundScope
        ? inTime(await import('@/lib/campus-bound-cohort').then(inTime).then(async m=>{const current=inTime(await m.readBoundCohortLaunch(boundScope));if(current.status==='approved')effects.cohortStartsAt=current.startsAt;return m.boundCohortLaunchToFacts(current)}))
        : [campusCohortLaunchFact(context, query.programId)] : []
      const accountFacts = plan.strictSource&&boundScope&&plan.tools.some(tool=>tool.name==='account.context')
        ? inTime(await import('@/lib/campus-account-status').then(inTime).then(m=>m.readBoundCampusAccount(
            boundScope,
            context,
            academicParameters?.service==='account.context'?academicParameters.focus:undefined,
          )))
        : []
      const catalogFocus = catalogParameters
        ? (catalogParameters.searchTitles ?? [])
        : wantsCatalog && !boundScope?.programId ? catalogFocusTitles(query.question) : []
      const catalogCategories = catalogParameters
        ? (catalogParameters.categories ?? [])
        : wantsCatalog && !boundScope?.programId ? catalogFocusCategories(query.question) : []
      const includeAdmissionRequirements = catalogParameters
        ? catalogParameters.aspect === 'requirements' || catalogParameters.aspect === 'overview' || catalogParameters.aspect === 'comparison'
        : true
      const catalogFacts = wantsCatalog
        ? inTime(await readCampusFactSection('catalog', async () => {
          const read=inTime(await import('@/lib/campus-catalog-facts').then(inTime)
              .then(m => m.readCampusCatalogFacts(
                { includeAdmissionRequirements,...(catalogParameters?{aspect:catalogParameters.aspect}:{}),...(boundScope?.kind==='public'&&boundScope.programId?{focusProgramId:boundScope.programId}:{}),
                  ...(catalogFocus.length ? { focusTitles: catalogFocus } : {}),
                  ...(catalogCategories.length ? { focusCategories: catalogCategories } : {}) })))
          effects.catalogHasPublishedProgram=read.status==='ok'&&read.programs.length>0
          return catalogFactsToTypedFacts(read,plan,catalogParameters?.aspect)
        }))
        : []
      const assignmentFacts = wantsAssignments
        ? inTime(await readCampusFactSection('assignments', async () => {
            const assignmentParameters=academicParameters?.service==='assignments.list'
              ?academicParameters:boundScope&&plan.strictSource?assignmentWindowFromText(query.question):undefined
            if(assignmentParameters)effects.assignmentParameters=assignmentParameters
            const read = inTime(await import('@/lib/campus-assignment-facts').then(inTime)
              .then(m => assignmentParameters
                ? m.readCampusAssignmentFacts(query.programId,boundScope,assignmentParameters)
                : m.readCampusAssignmentFacts(query.programId,boundScope)))
            if (read.status === 'ok') {
              effects.assignmentSnapshot=read.projection
                ? JSON.stringify({scope:read.scope,truncated:read.truncated,assignments:read.assignments,projection:read.projection})
                : JSON.stringify(read.assignments)
              if(read.projection) effects.assignmentReferenceAt=read.projection.referenceAt
            }
            return assignmentFactsToTypedFacts(read, plan)
          }))
        : []
      const certificateFacts = wantsCertificates
        ? inTime(await readCampusFactSection('certificates', async () => {
            const { extractExplicitCertificateReferences } = inTime(await import('@/lib/campus-explicit-references'))
            const serials = extractExplicitCertificateReferences(query.question)
            if (serviceQualifier?.service === 'certificates.status') {
              const fact = (value:string,outcome:CampusTypedFact['outcome']='answer'):CampusTypedFact =>
                ({type:'certificate_status',source:'official-certificate-record',value,outcome})
              if (!boundScope || serials.length) return [fact('حدّد البرنامج المطلوب لمراجعة موعد الحفل.','clarify')]
              const read = inTime(await import('@/lib/campus-graduation-ceremony-facts').then(inTime)
                .then(m => m.readCampusGraduationCeremonyFacts(boundScope,query.programId)))
              if (read.status === 'unavailable') throw Error('CAMPUS_CEREMONY_UNAVAILABLE')
              if (read.status === 'not_accessible') return [fact('سجل الحفل غير متاح لهذه الجلسة.','denied')]
              if (read.truncated || read.ceremonies.length > 1)
                return [fact('حدّد البرنامج المطلوب للتحقق من حفل التخرج.','clarify')]
              if (!read.ceremonies.length) return [fact('لا يظهر موعد حفل مؤهل في السجل المحدد.','empty')]
              effects.ceremonySnapshot = JSON.stringify(read.ceremonies)
              return [fact(read.ceremonies[0].appointment)]
            }
            const read = inTime(await import('@/lib/campus-certificate-facts').then(inTime)
              .then(m => serials.length ? m.readCampusCertificateFacts(query.programId, boundScope, serials) : m.readCampusCertificateFacts(query.programId, boundScope)))
            if (read.status === 'ok') {
              effects.certificateSnapshot = JSON.stringify({certificates:read.certificates,pending:read.pending})
              if (serials.length) effects.certificateSerials = serials
            }
            return certificateFactsToTypedFacts(read, plan, { question: query.question })
          }))
        : []
      // One study read serves both tools; unit titles are read
      // only when the plan actually asked for units. Installments
      // replace only the old installment adapter lines, so a
      // compound invoice question keeps its invoice facts.
      const studyFacts = wantsStudy
        ? inTime(await readCampusFactSection('study', async () => {
            const includeUnits = plan.tools.some(tool => tool.name === 'program.units')
            const read = inTime(await import('@/lib/campus-study-facts').then(inTime)
              .then(m => m.readCampusStudyFacts(query.programId, includeUnits, boundScope)))
            if (read.status === 'ok') {
              effects.studySnapshot = JSON.stringify(read.programs)
              effects.studyIncludeUnits = includeUnits
            }
            return studyFactsToTypedFacts(
              read,
              plan,
              academicParameters?.service === 'program.units'
                ? { semester: academicParameters.semester, status: academicParameters.status }
                : undefined,
            )
          }))
        : []
      const installmentRead = wantsInstallments&&financeFocus!=='plan'
        ? inTime(await safeCampusSourceResult(() => import('@/lib/campus-installment-facts').then(inTime)
            .then(m => m.readCampusInstallmentFacts(query.programId,boundScope))))
        : null
      effects.financeAccessDenied ||= installmentRead?.status === 'not_accessible'
      const installmentFacts = installmentRead?.status === 'unavailable'
        ? [{ type: 'installment_status', ...(plan.strictSource?{outcome:'unavailable' as const}:{}), source: 'official-installment-record',
            value: 'تعذّرت قراءة طلبات التقسيط حاليًا، فلا أستطيع تأكيد وجودها أو عدمه من السجل الآن' }]
        : installmentRead ? installmentFactsToTypedFacts(installmentRead, plan) : []
      if (installmentRead?.status === 'unavailable') {
        base = [...base, ...adapter.filter(fact => fact.type === 'installment_status')]
      }
      // Tuition-plan summary from the same session context the
      // portal reads (الملك's context card): a waiting student
      // with no invoice issued yet still has a plan record
      // (due/paid/remaining), and the finance answer must carry
      // it instead of reading as an empty visitor session. The
      // card is only read for a verified student session and
      // only its balance segment becomes a fact, behind the
      // same fact tokens as every private value.
      // An explicit denial wins over older context and temporary
      // failures in either financial source. Keep independently
      // authorized typed facts, not legacy/unclassified card prose.
      const noVerifiedTuitionInvoice = financeRead?.status === 'ok' &&
        !financeRead.truncated &&
        !financeRead.invoices.some(inv => TUITION_PURPOSES.includes(inv.purpose))
      const nonTuitionPurposeRequested =
        serviceParameters?.service === 'finance.invoices' &&
        Boolean(serviceParameters.purpose) &&
        serviceParameters.purpose !== 'tuition'
      const planPaymentFallback = financeFocus === 'payment-status' && noVerifiedTuitionInvoice && !nonTuitionPurposeRequested
      const planPaid = (serviceParameters?.service === 'finance.installments' && serviceParameters.field === 'plan_paid') || planPaymentFallback
      const overviewPlanFallback = financeFocus === 'invoice-overview' && noVerifiedTuitionInvoice && !nonTuitionPurposeRequested
      const needsFocusedPlan = financeFocus === 'plan' || financeFocus === 'invoice-and-plan' ||
        planPaymentFallback || overviewPlanFallback
      // A bound invoice operation cannot silently acquire a second
      // ledger merely because the wording did not match a legacy focus.
      // A separate plan operation or an explicitly requested payment
      // status / overview with no tuition invoice yet is the authority.
      const planLedgerRequested = !plan.strictSource ||
        (wantsInstallments && (financeFocus === 'plan' || financeFocus === 'invoice-and-plan')) ||
        planPaymentFallback
      const tuitionPlanFacts = planLedgerRequested && !effects.financeAccessDenied &&
        (!financeFocus || needsFocusedPlan) &&
        (!invoiceWithoutPlan || needsFocusedPlan) &&
        (wantsFinance || wantsInstallments) && context.role === 'STUDENT'
        ? boundScope ? inTime(await (async()=>{
              const {getCurrentUser}=inTime(await import('@/lib/auth'))
              const user=inTime(await getCurrentUser())
              if(!campusBoundActorMatches(boundScope,user)||!user)return [{type:'tuition_plan',source:'official-tuition-plan',outcome:'denied' as const,value:'خطة الرسوم غير متاحة من حسابك الحالي.'}]
              const {getAdmissionTuitionPlan}=inTime(await import('@/lib/tuition-installments'))
              const ids=boundScope.admissionIds
              if(!ids.length)return [{type:'tuition_plan',source:'official-tuition-plan',outcome:'empty' as const,value:'لا يظهر طلب قبول مرتبط بخطة رسوم في النطاق المحدد.'}]
              if(ids.length>1)return [{type:'tuition_plan',source:'official-tuition-plan',outcome:'clarify' as const,value:'يظهر أكثر من طلب قبول في النطاق. حدّد طلب القبول المقصود حتى لا أخلط الخطط.'}]
              const planRecord=inTime(await getAdmissionTuitionPlan(ids[0],{scope:boundScope,email:user.email.trim().toLowerCase()}))
              if(!planRecord||planRecord.admissionId!==ids[0])return [{type:'tuition_plan',source:'official-tuition-plan',outcome:'unavailable' as const,value:'تعذّر التحقق من خطة الرسوم المحددة الآن.'}]
              const linked = readBinding?.admissions.filter(row=>row.admissionId===ids[0])
              const planProgram = boundScope.kind==='programme' ? boundScope.programId : linked?.length===1 ? linked[0].programId : undefined
              if(planProgram) procedureActions.push({label:'فتح خطة الرسوم المحددة داخل المقر',
                href:'/dashboard?tab=payments&plan='+encodeURIComponent(planRecord.admissionId),programId:planProgram})
              return [{type:'tuition_plan',source:'official-tuition-plan',value:'خطة رسوم «'+planRecord.program+'»: '+
                (planPaid?'المسدّد أو المعفى '+planRecord.paidTuition+' من '+planRecord.totalTuition:'المتبقي '+planRecord.remainingTuition)+' دولار.'}]
            })().catch(()=>[{type:'tuition_plan',source:'official-tuition-plan',outcome:'unavailable' as const,value:'تعذّرت قراءة خطة الرسوم الآن.'}]))
          : inTime(await import('@/lib/campus-context').then(inTime)
            .then(m => m.readCampusContext(query.programId, false, false, 'تقسيط'))
            .then(planContext => planContext.role !== 'STUDENT' ? [] :
              planContext.cards
                .filter(card => card.label === 'خطة الرسوم والتقسيط' &&
                  (!query.programId || card.programId === query.programId))
                .map(card => {
                  const detail = card.detail.split(' · ').find(part =>
                    planPaymentFallback ? /^المسدّد أو المعفى /.test(part) : /^المتبقي /.test(part))
                  return { type: 'tuition_plan', source: 'official-tuition-plan',
                    value: 'خطة رسوم «' + card.title + '»: ' + (detail ??
                      (planPaymentFallback ? 'لا تتوفر حالة سداد مؤكدة من سجل الخطة الآن' :
                        financeFocus ? 'لا يتوفر رصيد متبقٍ مؤكد من سجل الخطة الآن' : card.detail)) }
                }))
            .catch(() => [{ type: 'tuition_plan', source: 'official-tuition-plan',
              value: 'تعذّرت قراءة ملخص خطة الرسوم حاليًا، فلا أستطيع تأكيد المتبقي من السجل الآن' }]))
        : []
      if (planLedgerRequested && needsFocusedPlan && financeRead?.status === 'ok' && !tuitionPlanFacts.length) {
        tuitionPlanFacts.push({ type: 'tuition_plan', source: 'official-tuition-plan',
          value: planPaymentFallback ? 'لا تظهر حالة سداد مؤكدة لخطة الرسوم في النطاق المختار' :
            'لا يظهر رصيد مؤكد لخطة الرسوم في النطاق المختار' })
      }
      const effectiveFinanceFacts =
        planPaymentFallback &&
        tuitionPlanFacts.some(f => {
          const outcome = 'outcome' in f ? f.outcome : undefined
          return !outcome || outcome === 'answer'
        }) &&
        financeFacts.length > 0 &&
        financeFacts.every(f => f.outcome === 'empty')
          ? []
          : financeFacts
      const supervisionFacts = wantsSupervision
        ? inTime(await readCampusFactSection('supervision', async () => {
            const read = inTime(await import('@/lib/campus-supervision-facts').then(inTime)
              .then(m => m.readCampusSupervisionFacts(query.programId,boundScope)))
            if (read.status === 'ok') effects.supervisionSnapshot = JSON.stringify(read.supervision)
            return supervisionFactsToTypedFacts(read, plan)
          }))
        : []
      if (plan.strictSource && (wantsLectures || wantsMeetings)) {
        effects.calendarDay = campusCalendarDay(query.question, startedAt)
      }
      const lectureFacts = wantsLectures
        ? inTime(await readCampusFactSection('lectures', async () => {
            const read = inTime(await import('@/lib/campus-lecture-facts').then(inTime)
              .then(m => m.readCampusLectureFacts(query.programId,boundScope)))
            if (read.status === 'ok') effects.lectureSnapshot = JSON.stringify(read.sessions)
            if (read.status === 'ok' && effects.calendarDay)
              return effects.calendarDay.lectures(read, scoped => lectureFactsToTypedFacts(scoped, plan))
            return lectureFactsToTypedFacts(read, plan)
          }))
        : []
      // Personal invites are never filtered by the selected
      // program (the source guarantees it); the kind follows what
      // the question explicitly asked for.
      const meetingFacts = wantsMeetings
        ? inTime(await readCampusFactSection('meetings', async () => {
            const kind = serviceQualifier?.service==='meetings.schedule'?serviceQualifier.kind:meetingKindForQuestion(query.question)
            const read = inTime(await import('@/lib/campus-meeting-facts').then(inTime)
              .then(m => m.readCampusMeetingFacts(query.programId, kind, boundScope)))
            if (read.status === 'ok') {
              effects.meetingKind = kind
              effects.meetingSnapshot = JSON.stringify({
                personal: read.personal?.meetings ?? null,
                advisor: read.advisor?.appointments ?? null,
              })
            }
            if (read.status === 'ok' && effects.calendarDay)
              return effects.calendarDay.meetings(read, scoped => meetingFactsToTypedFacts(scoped, plan))
            return meetingFactsToTypedFacts(read, plan)
          }))
        : []
      // Personal scholarship record only: a public offer line is a
      // separate fact (scholarship_offer) and stays untouched when
      // the personal record is read, so a compound question keeps
      // both parts; when the session cannot read the personal
      // record (visitor), the public offer likewise stays.
      let scholarshipFacts: ReturnType<typeof scholarshipFactsToTypedFacts> = []
      if (wantsScholarships) {
        const scholarshipRead = inTime(await safeCampusSourceResult(() => import('@/lib/campus-scholarship-facts').then(inTime)
          .then(m => m.readCampusScholarshipFacts(query.programId, serverFirst,boundScope))))
        if (scholarshipRead.status === 'ok') {
          effects.scholarshipIncludeCoverage = serverFirst
          effects.scholarshipSnapshot = JSON.stringify({
            waivers: scholarshipRead.waivers,
            coverage: scholarshipRead.coverage ?? null,
            waitlist: scholarshipRead.waitlist,
          })
        }
        if (scholarshipRead.status === 'ok' || scholarshipRead.status === 'not_accessible') {
          base = base.filter(fact => fact.type !== 'scholarship_status')
          scholarshipFacts = scholarshipFactsToTypedFacts(scholarshipRead, plan)
        } else {
          scholarshipFacts = inTime(await readCampusFactSection('scholarships',async()=>scholarshipFactsToTypedFacts(scholarshipRead, plan)))
        }
      }
      // Graduation-research stage from the official bound record
      // only. On an ok read it replaces the old adapter thesis
      // line; when the session cannot read a personal stage
      // (visitor/non-student) the general service guide stays
      // separate and untouched, like the scholarship offer.
      let thesisFacts: ReturnType<typeof thesisFactsToTypedFacts> = []
      if (wantsThesis) {
        const thesisRead = inTime(await safeCampusSourceResult(() => import('@/lib/campus-thesis-facts').then(inTime)
          .then(m => m.readCampusThesisFacts(query.programId,boundScope))))
        if (thesisRead.status === 'ok') {
          effects.thesisSnapshot = JSON.stringify(thesisRead.research)
          base = base.filter(fact => fact.type !== 'thesis_status')
          thesisFacts = thesisFactsToTypedFacts(thesisRead, plan)
        } else {
          thesisFacts = thesisFactsToTypedFacts(thesisRead, plan)
        }
      }
      // Antigravity's official readers, session-scoped after the
      // plan. The library search text stays on this server; only
      // typed facts behind tokens reach composition, and an
      // active exam locks library help explicitly.
      const supervisorRead = wantsSupervisorStudents&&!plan.strictSource
        ? inTime(await safeCampusSourceResult(() => import('@/lib/campus-supervisor-facts').then(inTime)
            .then(m => m.readCampusSupervisorFacts(query.programId))))
        : null
      const supervisorStudentFacts = wantsSupervisorStudents&&plan.strictSource
        ? inTime(await readCampusFactSection('supervision',async()=>{
            const fields=selectedField&&Object.hasOwn(supervisorCountLabels,selectedField)?[selectedField as keyof typeof supervisorCountLabels]:campusSupervisorCountFields(query.question)
            if(fields.length!==1||!boundScope)return [{type:'supervisor_students',source:'official-supervision-record',outcome:'clarify' as const,
              value:'حدّد السجل وحالته التي تريد عددها ضمن إشرافك.'}]
            const read=inTime(await import('@/lib/campus-supervisor-facts').then(inTime).then(m=>m.readCampusSupervisorFields(fields,boundScope)))
            if(read.status!=='ok')return [{type:'supervisor_students',source:'official-supervision-record',
              outcome:read.status==='not_accessible'?'denied' as const:'unavailable' as const,
              value:read.status==='not_accessible'?'هذا السجل غير متاح من جلستك الحالية.':'تعذّرت قراءة السجل المحدد أو تغيّر نطاق إشرافك.'}]
            return fields.flatMap(field=>typeof read.counts[field]==='number'?[{type:'supervisor_students',source:'official-supervision-record',
              value:'ضمن إشرافك الحالي: '+read.counts[field]+' '+supervisorCountLabels[field]}]:[])
          }))
        : supervisorRead
        ? [...(focusedStaffInvoices && supervisorRead.status === 'ok'
            ? context.staffFacts?.finance ? [] : [{ type: 'supervisor_students',
                source: 'official-supervision-record',
                value: 'تعذّرت قراءة عدد الفواتير غير المسدّدة في نطاق إشرافك الآن' }]
            : inTime(await readCampusFactSection('supervision', async () =>
                supervisorStudentsToTypedFacts(supervisorRead, plan)))),
            ...(supervisorRead.status === 'ok' && staffInvoiceCompanion === 'assigned-students'
              ? [{ type: 'supervisor_students', source: 'official-supervision-record',
                  value: 'عدد طلابك الحاليين المعيّنين: ' + supervisorRead.summary.currentStudents }] : []),
            // The supervisor's authorized unpaid-invoice count for
            // his assigned student/programme pairs, already read
            // into this session's context by assignedStaffFacts.
            // Aggregate only: no individual invoice is read here,
            // and an out-of-scope programme read adds nothing.
            ...(supervisorRead.status === 'ok' && context.role === 'SUPERVISOR' &&
                (/فاتور|فواتير/.test(query.question) ||
                  // «طيب قديش؟» right after his invoice question
                  // inherits the same aggregate (seq259); a topic
                  // switch inherits nothing.
                  bareAmountFollowUp(query.question,
                    previous ?? history?.at(-1), /فاتور|فواتير/)) &&
                context.staffFacts?.finance
              ? [{ type: 'supervisor_students', source: 'official-supervision-record',
                  value: (focusedStaffInvoices && query.programId
                    ? 'هذا العدد لكل نطاق إشرافك وليس للبرنامج المختار وحده: ' : '') +
                    context.staffFacts.finance }]
              : [])]
        : []
      const adminFacts = wantsAdmin
        ? inTime(await readCampusFactSection('admin', async () => {
            if(!plan.strictSource)return adminTransactionsToTypedFacts(inTime(await import('@/lib/campus-admin-facts').then(inTime)
              .then(m=>m.readCampusAdminFacts())),plan,focusedStaffInvoices,staffInvoiceCompanion)
            const selected=campusAdminSelectedFields(selectedField)
            const fields=selected??(modelDirected?[]:campusAdminCountFields(query.question))
            if(!fields.length||!selected&&fields.length!==1)return [{type:'admin_transactions',source:'official-admin-record',outcome:'clarify' as const,
              value:'حدّد السجل وحالته التي تريد عددها في الإدارة.'}]
            const read=inTime(await import('@/lib/campus-admin-facts').then(inTime).then(m=>m.readCampusAdminFields(fields,boundScope)))
            if(read.status!=='ok')return [{type:'admin_transactions',source:'official-admin-record',
              outcome:read.status==='not_accessible'?'denied' as const:'unavailable' as const,
              value:read.status==='not_accessible'?'معاملات الإدارة غير متاحة من جلستك الحالية.':'تعذّرت قراءة المعاملة المحددة الآن.'}]
            return fields.flatMap(field=>typeof read.counts[field]==='number'?[{type:'admin_transactions',source:'official-admin-record',
              value:'على مستوى المنصة: '+read.counts[field]+' '+adminCountLabels[field]}]:[])
          }))
        : []
      const reviewFacts = wantsReviews
        ? inTime(await readCampusFactSection('reviews', async () => {
            if(!plan.strictSource)return reviewsToTypedFacts(inTime(await import('@/lib/campus-review-facts').then(inTime).then(m=>m.readCampusReviewFacts(query.programId))),plan)
            const target=reviewTarget??(modelDirected?undefined:campusStudentReviewTarget(query.question))
            if(!target||!boundScope)return [{type:'reviews_status',outcome:'clarify',source:'official-review-record',
              value:'حدّد نوع الطلب أو المراجعة والبرنامج أو الفصل الذي تقصده.'}]
            const read=inTime(await import('@/lib/campus-review-facts').then(inTime).then(m=>m.readCampusStudentReviewTarget(target,boundScope)))
            if(read.status!=='ok')return [{type:'reviews_status',outcome:read.status==='not_accessible'?'denied':read.status==='clarify'?'clarify':'unavailable',source:'official-review-record',
              value:read.status==='not_accessible'?'هذا السجل غير متاح في نطاق حسابك.':read.status==='clarify'?'يظهر أكثر من سجل من هذا النوع؛ حدّد الطلب أو الامتحان الذي تقصده.':'تعذّرت قراءة سجل المراجعة المحدّد الآن.'}]
            return read.facts.length?read.facts.map(value=>({type:'reviews_status',source:'official-review-record',value})):
              [{type:'reviews_status',outcome:'empty',source:'official-review-record',value:'لا يظهر طلب من هذا النوع في السجل المحدّد.'}]
          }))
        : []
      // Dr Mohammed's case comes from the official eligibility
      // reader over this session's own rejected records only —
      // never from the catalogue or the admission area.
      const directorFacts = wantsDirectorCase
        ? inTime(await readCampusFactSection('director', async () => {
            if(plan.strictSource&&boundScope){
              const kind=serviceQualifier?.service==='director.case'?serviceQualifier.kind:directorInquiry??campusDirectorInquiry(query.question)
              if(!kind)return [{type:'director_case',source:'official-director-record',outcome:'clarify',value:'حدّد إن كنت تقصد القضية السابقة أو موعد المقابلة أو حالة التوصية.'}]
              return import('@/lib/campus-bound-director').then(inTime).then(m=>m.readBoundDirectorFacts(boundScope,kind,plan))
            }
            if (directorInquiry === 'booking' || directorInquiry === 'recommendation') {
              const { readCampusDirectorStatus } = inTime(await import('@/lib/campus-director-status'))
              return directorStatusToTypedFacts(inTime(await readCampusDirectorStatus(directorInquiry, query.programId)))
            }
            if (directorInquiry === 'procedure') return directorCaseToTypedFacts({ status: 'procedure' }, plan)
            const [{ getCurrentUser }, { directorMayOwnCase, readDirectorCases }] =
              inTime(await Promise.all([import('@/lib/auth'), import('@/lib/campus-director-read')]))
            const user = inTime(await getCurrentUser())
            if (!user || !directorMayOwnCase(user))
              return directorCaseToTypedFacts({ status: 'not_accessible' }, plan)
            const cases = inTime(await readDirectorCases(user))
            return directorCaseToTypedFacts({ status: 'ok',
              cases: cases.filter(item => !query.programId || item.programId === query.programId)
                .map(item => ({ type: item.type,
                  ...('semester' in item && item.semester ? { semester: item.semester } : {}),
                  decidedAt: item.decidedAt })) }, plan)
          }))
        : []
      // The student's remaining-work agenda carries his semester
      // deadline from his own stored semester state, beside the
      // assignment/lecture/progress facts.
      const semesterFacts = !plan.strictSource && wantsStudy && context.role === 'STUDENT' &&
        plan.tools.some(tool => tool.name === 'program.progress')
        ? inTime(await (async () => {
            const [{ getCurrentUser }, { db }] =
              inTime(await Promise.all([import('@/lib/auth'), import('@/lib/db')]))
            const user = inTime(await getCurrentUser())
            if (!user) return []
            const enrollments = inTime(await db.enrollment.findMany({
              where: { userId: user.id, ...(query.programId ? { programId: query.programId } : {}) },
              select: { id: true, programId: true },
            }))
            if (!enrollments.length) return []
            const states = inTime(await db.enrollmentSemesterState.findMany({
              where: { enrollmentId: { in: enrollments.map(row => row.id) },
                status: 'OPEN', submissionDeadline: { not: null } },
              orderBy: [{ submissionDeadline: 'asc' }], take: 5,
              select: { enrollmentId: true, semester: true, submissionDeadline: true },
            }))
            const date = new Intl.DateTimeFormat('ar',
              { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Gaza' })
            return states.map(state => {
              const programId = enrollments.find(row => row.id === state.enrollmentId)?.programId
              const title = askerPrograms.find(program => program.id === programId)?.title
              return { type: 'semester_deadline', source: 'official-semester-record',
                value: 'مهلة الفصل ' + state.semester +
                  (title ? ' في «' + title + '»' : '') +
                  ' تنتهي في ' + date.format(state.submissionDeadline!) + ' بتوقيت غزة' }
            })
          })().catch(() => [{ type: 'semester_deadline', source: 'official-semester-record',
            value: 'تعذّرت قراءة مهلة الفصل حاليًا، فلا أستطيع تأكيد موعدها من السجل الآن' }]))
        : []
      const libraryFacts = wantsLibrary
        ? inTime(await readCampusFactSection('library', async () => {
            const libraryQuery: import('@/lib/campus-library-facts').CampusLibraryQuery = {
              query:libraryParameters?(libraryParameters.topic??''):query.question,
              ...(libraryParameters?{kind:libraryParameters.kind}:{}),
              programId:query.programId,
              mode:libraryParameters?(libraryParameters.service==='library.explain'?'explain':'search'):plan.tools.some(tool=>tool.name==='library.explain')?'explain':'search'
            }
            const read=inTime(await import('@/lib/campus-library-facts').then(inTime).then(m => m.readCampusLibraryFacts(libraryQuery,boundScope)))
            if(read.status==='ok'){
              effects.libraryEntitled=read.libraryEntitled
              effects.librarySnapshot=JSON.stringify(read.items)
              effects.libraryQuery=libraryQuery
            }
            return libraryToTypedFacts(read,plan)
          }))
        : []
      const trainingFacts = wantsTraining ? inTime(await (async()=>{
        const {trainingPlanToFacts}=inTime(await import('@/lib/campus-academic-activity-facts'))
        const trainingSection=academicParameters?.service==='training.plan'?academicParameters.section:'all'
        if(context.role!=='STUDENT')return trainingPlanToFacts(null,'denied',trainingSection)
        if(plan.strictSource&&boundScope){
          if(!boundScope.programId)return trainingPlanToFacts(null,'clarify',trainingSection)
          const result=inTime(await import('@/lib/campus-study-plan').then(inTime).then(m=>m.readCampusStudyPlanResult(boundScope.programId!,boundScope)))
          if(result.status==='empty')effects.trainingSnapshot='empty'
          if(result.status!=='ok')return trainingPlanToFacts(null,result.status,trainingSection)
          effects.trainingSnapshot=JSON.stringify(result.plan)
          // Exactly the same internal service links provided by StudyTasks;
          // navigation never starts work or an exam.
          const prefix='/dashboard/program/'+encodeURIComponent(boundScope.programId)+'?section='
          for(const [href,section,label] of [[result.plan.unitsHref,'units','فتح وحدات التدريب داخل المقر'],[result.plan.assignmentsHref,'assignments','فتح واجبات التدريب داخل المقر'],[result.plan.examsHref,'exams','فتح امتحانات البرنامج داخل المقر']] as const){
            const matchesSection=trainingSection==='all'||
              (trainingSection==='reading'&&section==='units')||
              (trainingSection==='assignments'&&section==='assignments')||
              (trainingSection==='exams'&&section==='exams')
            if(matchesSection&&href===prefix+section)procedureActions.push({href,label})
          }
          return trainingPlanToFacts(result.plan,'empty',trainingSection)
        }
        const active=askerPrograms.filter(p=>p.state==='active'&&p.study)
        const target=query.programId??(active.length===1?active[0].id:undefined)
        if(!target&&active.length>1)return [{type:'training_plan',source:'official-campus-study-plan',tool:{name:'training.plan' as const},outcome:'clarify' as const,value:'حدّد برنامج التدريب من حسابك.'}]
        if(!target)return trainingPlanToFacts(null,'empty')
        const selected=askerPrograms.find(p=>p.id===target)
        if(!selected)return trainingPlanToFacts(null,'denied')
        if(selected.state!=='active'||!selected.study)return trainingPlanToFacts(null,'empty')
        const {readCampusStudyPlanResult}=inTime(await import('@/lib/campus-study-plan'))
        const result=inTime(await readCampusStudyPlanResult(target))
        return result.status==='ok'?trainingPlanToFacts(result.plan):trainingPlanToFacts(null,result.status)
      })().catch(()=>[{type:'training_plan',source:'official-campus-study-plan',tool:{name:'training.plan' as const},outcome:'unavailable' as const,value:'تعذّرت قراءة خطة التدريب الآن.'}])):[]
      const transcriptFacts = wantsTranscript ? inTime(await (async()=>{
        const source='official-transcript',tool={name:'academic-record.transcript' as const}
        if(context.role!=='STUDENT')return [{type:'academic_transcript',source,tool,outcome:'denied' as const,value:'السجل الأكاديمي الشخصي غير متاح من دور حسابك الحالي.'}]
        if(boundScope&&plan.strictSource){
          const read=inTime(await import('@/lib/campus-academic-record-reader').then(inTime).then(m=>m.readBoundAcademicRecord(
            boundScope,
            request.url,
            academicParameters?.service==='academic-record.transcript'?academicParameters.focus:undefined,
          )))
          if(!read.facts.some(f=>f.outcome==='denied'||f.outcome==='unavailable'))effects.transcriptSnapshot=JSON.stringify(read.facts)
          procedureActions.push(...read.actions)
          return read.facts
        }
        const {GET}=inTime(await import('@/app/api/transcript/route'))
        const {academicTranscriptToFacts}=inTime(await import('@/lib/campus-academic-activity-facts'))
        const transcriptFocus=academicParameters?.service==='academic-record.transcript'?academicParameters.focus:undefined
        const ids= query.programId ? [query.programId] : [...new Set(askerPrograms.filter(program=>!program.applicantOnly).map(program=>program.id))]
        if(!ids.length)return academicTranscriptToFacts({programs:[]},undefined,transcriptFocus)
        const groups=inTime(await Promise.all(ids.slice(0,8).map(async id=>{
          const url=new URL('/api/transcript',request.url)
          url.searchParams.set('programId',id)
          const response=inTime(await GET(new NextRequest(url)))
          if(!response.ok)return [{type:'academic_transcript',source,tool,outcome:response.status===401||response.status===403?'denied' as const:'unavailable' as const,value:'تعذّرت قراءة السجل الأكاديمي لأحد البرامج المطلوبة.'}]
          return academicTranscriptToFacts(inTime(await response.json()),id,transcriptFocus)
        })))
        const readable=groups.map((facts,index)=>facts.some(fact=>!fact.outcome||fact.outcome==='answer')?ids[index]:null).filter((id):id is string=>!!id)
        if(query.programId&&readable.length || !query.programId&&readable.length===ids.length)
          procedureActions.push({label:'فتح السجل الأكاديمي داخل المقر',href:'/dashboard?tab=transcript'+(query.programId?'&programId='+encodeURIComponent(query.programId):'')})
        else if(!query.programId)for(const id of readable){
          const title=askerPrograms.find(program=>program.id===id)?.title
          if(title)procedureActions.push({label:'فتح السجل الأكاديمي · '+title,href:'/dashboard?tab=transcript&programId='+encodeURIComponent(id)})
        }
        return [...groups.flat(),...(ids.length>8?[{type:'academic_transcript',source,tool,value:'هذه بعض البرامج؛ افتح السجل الأكاديمي لعرض الباقي.'}]:[])]
      })().catch(()=>[{type:'academic_transcript',source:'official-transcript',tool:{name:'academic-record.transcript' as const},outcome:'unavailable' as const,value:'تعذّرت قراءة السجل الأكاديمي الآن.'}])):[]
      if(wantsTraining||wantsTranscript)base=base.filter(fact=>fact.type!=='authorized_record')
      const officialFacts = [...accountFacts,...procedureFacts, ...trainingFacts, ...transcriptFacts, ...cohortFacts, ...publicGrantFacts, ...todayFacts, ...catalogFacts, ...supervisorStudentFacts, ...adminFacts, ...reviewFacts, ...directorFacts, ...semesterFacts, ...libraryFacts, ...thesisFacts, ...scholarshipFacts, ...supervisionFacts, ...lectureFacts, ...meetingFacts, ...studyFacts, ...installmentFacts, ...tuitionPlanFacts, ...certificateFacts, ...assignmentFacts, ...admissionFacts, ...effectiveFinanceFacts, ...supportFacts]
      // An unmatched-service base line («ما طابقت سؤالك») must not
      // ride under real official facts that answer the question.
      const agendaOnly = todayFacts.length > 0 && plan.tools.every(tool => tool.name === 'today.tasks')
      const keptBase = effects.financeAccessDenied || agendaOnly ||
        (reply.intent === 'unknown' && officialFacts.length) ? [] : base
      const nonExam = [...officialFacts, ...keptBase]
      if (!wantsExams) return nonExam
      // The fallback planner may still read a recognised exam operation.
      // A real verified request must retain the same exact registration,
      // even when the ordered parser did not resolve that wording.
      const scopeForExam:CampusBoundScope|undefined=boundScope??(query.programId&&readBinding?.role==='STUDENT'?{
        kind:'programme',actorId:readBinding.actorId,actorEmailDigest:readBinding.actorEmailDigest,role:'STUDENT',
        programId:query.programId,enrollmentIds:readBinding.enrolled.filter(r=>r.programId===query.programId).map(r=>r.enrollmentId),
        enrollmentPairs:readBinding.enrolled.filter(r=>r.programId===query.programId),
        admissionIds:readBinding.admissions.filter(r=>r.programId===query.programId).map(r=>r.admissionId)
      }:undefined)
      const read = inTime(await import('@/lib/campus-context').then(inTime)
        .then(m => m.readCampusExamFacts(query.programId!,scopeForExam))
        .catch(() => ({status:'unavailable' as const})))
      if(scopeForExam){
        // Preserve the distinction between no active registration and
        // an authorized registration with no published exams.
        if(read.status==='empty')effects.examSnapshot='empty'
        if(read.status!=='ok'){
          const outcome=read.status==='not_accessible'?'denied':read.status==='clarify'?'clarify':read.status==='empty'?'empty':'unavailable'
          return [...nonExam,{type:'exam_status',source:'official-exam-record',outcome,value:outcome==='denied'?'سجل الامتحانات غير متاح ضمن صلاحيات حسابك.':outcome==='clarify'?'يظهر أكثر من تسجيل للبرنامج؛ حدّد التسجيل المقصود بالامتحان.':outcome==='empty'?'لا يظهر تسجيل نشط متاح للامتحان في النطاق المحدد.':'تعذّرت قراءة سجل الامتحانات الآن.'}]
        }
        effects.examSnapshot=JSON.stringify(read.facts)
        if(!read.facts.length)return [...nonExam,{type:'exam_status',source:'official-exam-record',outcome:'empty',value:'لا يظهر امتحان منشور في السجل المتاح لهذا البرنامج.'}]
        effects.examScope=scopeForExam
      }
      if (read.status === 'unavailable') {
        // A failure in the official exam reader must not erase facts
        // already obtained from a different requested official source.
        if (!officialFacts.length) throw new Error('CAMPUS_EXAM_FACTS_UNAVAILABLE')
        return [...officialFacts, {type:'exam_unavailable',source:'student-exams',
          value:'تعذّرت قراءة الامتحانات الآن، فلا أستطيع تأكيد حالتها.'}]
      }
      if (read.status !== 'ok') return nonExam
      const examTools = plan.tools.filter(tool => tool.name.startsWith('exams.'))
      const session = conversationId
        ? inTime(await import('@/lib/auth').then(inTime).then(m => m.getVerifiedStudentCampusSession()).catch(() => null))
        : null
      const pinnedConversation=conversationId&&scopeForExam
        ? scopeForExam.enrollmentIds.length===1&&session?.actorId===scopeForExam.actorId
          ?inTime(await import('@/lib/campus-exam-conversation').then(inTime).then(m=>m.enrollmentBoundExamConversation(conversationId,scopeForExam.enrollmentIds[0]))):undefined
        :conversationId
      // An ordinal means the displayed list, never today's order:
      // with no handle, or no verified conversation to bind it to,
      // ordinal tools ask for the exam name instead of resolving
      // «الثاني» against the current record (حمود/الملك criterion).
      if (!session || !pinnedConversation || !examReference) {
        if (!examTools.some(tool => tool.ordinal)) {
          if (session && pinnedConversation && read.facts.length) {
            effects.displayedExams = { scope: { actorId: session.actorId, sessionId: session.sessionId,
              programId: query.programId!, conversationId:pinnedConversation, desk: query.desk }, facts: read.facts }
          }
          return [...examFactsToTypedFacts(read.facts, plan), ...nonExam]
        }
        const targets = examTools.map(tool => tool.ordinal
          ? { tool, status: 'needs_target' as const, facts: [] }
          : { tool, status: 'ok' as const, facts: read.facts })
        return [...examFactsToTypedFacts(read.facts, plan, targets), ...nonExam]
      }
      const scope = { actorId: session.actorId, sessionId: session.sessionId,
        programId: query.programId!, conversationId:pinnedConversation, desk: query.desk }
      // A full ordered list with no ordinal is what will be displayed;
      // remember it only if the composed reply actually succeeds.
      if (read.facts.length && examTools.every(tool => !tool.ordinal)) {
        effects.displayedExams = { scope, facts: read.facts }
      }
      const [{ loadCampusExamReference }, { resolveCampusExamTargets }, { db }] = inTime(await Promise.all([
        import('@/lib/campus-exam-reference-store'),
        import('@/lib/campus-exam-conversation'),
        import('@/lib/db'),
      ]))
      const snapshot = inTime(await loadCampusExamReference(db, scope, examReference).catch(() => null))
      // Handle sent but snapshot gone/expired/mismatched: ordinal
      // tools get needs_target and ask — never reindex to today.
      const targets = resolveCampusExamTargets(scope, snapshot, read.facts, examTools)
      return [...examFactsToTypedFacts(read.facts, plan, targets), ...nonExam]
      }
    }
    if(orderedPlan&&!orderedPlan.overflow){
      // Exclusion affects optional navigation only. Preserve the verified
      // facts, source guards and independently requested confirmation actions.
      const refused:{domains:ReadonlySet<CampusSemanticDomain>;programs:ReadonlySet<string>|null}[]=[]
      // Titles can narrow the veto only through server-verified programme IDs.
      // An unresolved/ambiguous explicit name never authorizes choosing one.
      const boundProgramIds=new Set([
        ...(readBinding?.enrolled??[]).map(row=>row.programId),
        ...(readBinding?.admissions??[]).flatMap(row=>row.programId?[row.programId]:[]),
        ...(readBinding?.certificates??[]).flatMap(row=>row.programId?[row.programId]:[]),
        ...(readBinding?.publicProgramIds??[]),
        ...(readBinding?.supervisorPrograms??[]).map(row=>row.id),
      ])
      const navigationPrograms=[
        ...context.programs,
        ...context.cards.filter(card=>card.label==='فتح طلب الالتحاق'&&card.programId&&card.href.startsWith('/apply?program=')).map(card=>({id:card.programId!,title:card.title})),
        ...(readBinding?.supervisorPrograms??[]),
      ].filter(program=>boundProgramIds.has(program.id))
      for(const item of orderedPlan.work){
        if(item.segment.state!=='excluded')continue
        if(modelDirected&&sharedUnderstanding?.clauseDecisions[item.segment.index]?.excludedReason!=='refusal')continue
        if(!refusedCampusNavigationDomains(item.text.original,sessionRole))continue
        const references=campusProgramReferences(item.text.original,navigationPrograms)
        const named=references.flatMap(ref=>ref.kind==='resolved'&&ref.targets.length===1?ref.targets:[])
        const exact=references.length>0&&named.length===references.length
        const selected=!references.length&&hasExplicitCampusSelectedReference(item.text.original)&&query.programId&&boundProgramIds.has(query.programId)?query.programId:undefined
        // A known title can itself contain domain words (e.g. «التدريب»).
        // They name the programme, not another refused destination.
        let wording=normalizeCompoundText(item.text.original)
        if(exact)for(const target of named)wording=wording.replaceAll(normalizeCompoundText(target.title),' ')
        const domains=refusedCampusNavigationDomains(wording,sessionRole)
        if(!domains)continue
        refused.push({domains,programs:exact?new Set(named.map(t=>t.id)):selected?new Set([selected]):null})
      }
      const includeReadAction=({href,programId}:{href:string;programId?:string},sourceTool:string)=>{
        if(!refused.length)return true
        // Match each server-built destination, not the whole reader. A
        // programme-specific refusal cannot suppress another bound programme.
        const [path,queryString]=href.split('?')
        const params=new URLSearchParams(queryString)
        const destination=params.get('section')??params.get('tab')
        const domains:Partial<Record<string,CampusSemanticDomain>>={
          assignments:'assignments',exams:'exams',lectures:'lectures',supervision:'supervisor',
          certs:'certificates',researcher:'research',schedule:'program',students:'supervisor',requests:'reviews',
          thesis:'thesis',units:'program',payments:'finance',transcript:'academic-record',track:'admissions',
        }
        const domain=destination?domains[destination]:path==='/forgot-password'?'account':
          path==='/apply'?(params.has('program')?(sourceTool==='scholarships.offers'?'scholarships':'programs'):'admissions'):
          path==='/campus#review'?'reviews':path==='/campus#office'?'supervisor':path==='/campus/graduation'||path==='/verify'?'certificates':
          path.startsWith('/dashboard/program/')?'program':path==='/admin'?'admin':path==='/supervisor'?'supervisor':undefined
        const destinationDomains=new Set<CampusSemanticDomain>(domain?[domain]:[])
        if(domain==='academic-record')destinationDomains.add('grades')
        if(path==='/forgot-password')destinationDomains.add('support')
        if(sourceTool==='training.plan')destinationDomains.add('training')
        if(sourceTool==='scholarships.status'&&domain==='finance')destinationDomains.add('scholarships')
        if(domain==='thesis')destinationDomains.add('research')
        const pathId=path.startsWith('/dashboard/program/')?navigationPrograms.find(p=>path==='/dashboard/program/'+encodeURIComponent(p.id))?.id:undefined
        const target=pathId??params.get('programId')??params.get('program')??programId
        return !refused.some(veto=>
          (!veto.domains.size||[...destinationDomains].some(d=>veto.domains.has(d)))&&
          (!veto.programs||!target||!boundProgramIds.has(target)||veto.programs.has(target)),
        )
      }
      const operationActions=new Map<string,{href:string;label:string}[]>()
      const libraryPositions=new Map<number,CampusLibraryGuard[]>()
      const sourcePositions=new Map<number,CampusSourceGuard[]>()
      let freshPublicGrantContext:Promise<typeof context>|undefined
      const examDisplays=new Map<number,NonNullable<typeof displayedExams>[]>()
      const privatePositions=new Map(orderedPlan.clauses.flatMap(clause=>{
        const scopes=clause.operations.map(operation=>({
          scope:orderedPlan.registry.verified(operation.scope),
          actionKind:orderedPlan.invocations.get(JSON.stringify(operation))?.actionRequest?.kind,
        }))
          .filter((entry):entry is {scope:CampusBoundScope;actionKind:typeof entry.actionKind}=>
            !!entry.scope&&(entry.scope.kind!=='public'||entry.actionKind==='apply_program'))
          .map(entry=>entry.scope)
        return scopes.length?[[clause.index,scopes] as const]:[]
      }))
      const timedOut = () => NextResponse.json({error:'انتهت مهلة الطلب. أعد المحاولة لاحقًا.'},{status:503,headers})
      if (Date.now() >= deadlineMs) return timedOut()
      const results=await beforeCampusDeadline(executeCampusClauseReads<CampusTypedFact>(orderedPlan.clauses,orderedPlan.allowed,orderedPlan.registry.verified,async(operation,scope)=>{
        if (Date.now() >= deadlineMs) return {outcome:'unavailable',facts:[]}
        const invocation=orderedPlan.invocations.get(JSON.stringify(operation))
        if(!invocation)return {outcome:'unavailable',facts:[]}
        if(scope.kind!=='public'||invocation.actionRequest?.kind==='apply_program'){
          const {getSessionUserForStatus}=inTime(await import('@/lib/auth'))
          const user=inTime(await getSessionUserForStatus({propagateLookupFailure:true}))
          if(scope.kind!=='public'){
            if(!campusBoundActorMatches(scope,user))return {outcome:'denied',facts:[]}
          }else if(user&&(user.status!=='ACTIVE'||['ADMIN','SUPERVISOR'].includes(user.role))){
            return {outcome:'denied',facts:[]}
          }
        }
        if(invocation.actionRequest){
          if(profileAiOff(profile))return {outcome:'unavailable',facts:[]}
          const resolved=resolveCampusOfficialAction(invocation.actionRequest,scope,context)
          if(resolved.status==='confirmation_required'){
            if(invocation.actionRequest.kind==='open_lectures'){
              // Active enrollment alone is not the live lecture entitlement.
              // Use the official board's canonical check, on this bound
              // enrollment, and recheck the source before delivering a link.
              const verifyLink:CampusSourceGuard=async()=>{
                try {
                  const lecture=inTime(await import('@/lib/campus-lecture-facts'))
                  const access=inTime(await lecture.readCampusLectureAccess(scope.programId,scope))
                  return lecture.campusLectureLinkBlock(access.status)
                } catch {
                  requireTime()
                  return {outcome:'unavailable',reason:'تعذّر التحقق من إتاحة خدمة المحاضرات الآن؛ أعد السؤال.'}
                }
              }
              const blocked=inTime(await verifyLink())
              if(blocked){
                operationActions.set(JSON.stringify(operation),[])
                return {outcome:blocked.outcome,facts:[{type:'service_action',source:'official-campus-action',outcome:blocked.outcome,value:blocked.reason}]}
              }
              registerCampusSourceGuard(sourcePositions,orderedPlan.clauses,operation,verifyLink)
            }
            operationActions.set(JSON.stringify(operation),[resolved.action])
            return {outcome:'confirmation_required' as const,facts:[{type:'service_action',source:'official-campus-action',outcome:'confirmation_required' as const,value:resolved.message}]}
          }
          operationActions.set(JSON.stringify(operation),[])
          return {outcome:resolved.status,facts:[{type:'service_action',source:'official-campus-action',outcome:resolved.status,value:resolved.message}]}
        }
        const localQuery={...invocation.query,question:invocation.operationText}
        const localReply=modelDirected?{desk:parseCampusQuestion({desk:staffOwnerOfTool(invocation.tool.name)?.desk,question:invocation.operationText})?.desk??query.desk,intent:'unknown' as const,answer:'',actions:[]}:answerCampusQuestion(localQuery,context)??{desk:query.desk,intent:'unknown' as const,answer:'',actions:[]}
        const localProfile=localReply.desk===query.desk?profile:inTime(await deskProfile(localReply.desk).catch(restricted))
        if(profileAiOff(profile)||profileAiOff(localProfile))return {outcome:'unavailable',facts:[]}
        // Finance wording heuristics may refine a proposed finance
        // reader only. They must not veto another authorized service
        // (for example today.tasks asked at the finance desk).
        const parameters=invocation.parameters
        if(modelDirected&&isCampusFinanceParameterService(invocation.tool.name)&&parameters?.service!==invocation.tool.name)return {outcome:'clarify',facts:[]}
        const localFinance=parameters?campusFinanceParameterFocus(parameters):modelDirected?undefined:context.role==='STUDENT'&&(invocation.tool.name==='finance.invoices'||invocation.tool.name==='finance.installments')
          ?campusFinanceFocus(invocation.operationText,undefined,localReply.desk==='finance-scholarships')??
            (invocation.tool.name==='finance.installments'&&inTime(await import('@/lib/campus-semantic-fallback').then(inTime).then(m=>m.campusSemanticPlanBalance(invocation.operationText)))?'plan':undefined)
          :undefined
        if(localFinance==='clarify')return {outcome:'clarify',facts:[]}
        const localEffects:OfficialReadEffects={agendaReadFailed:false,financeAccessDenied:false,displayedExams:undefined}
        const actions:{href:string;label:string}[]=[]
        if(invocation.tool.name==='supervisor.students'&&(invocation.field==='openStudentRecord'||invocation.field==='openStudentAppeals')){
          const field=invocation.field
          const {readBoundSupervisorServiceTarget}=inTime(await import('@/lib/campus-supervisor-service-target'))
          const target=inTime(await readBoundSupervisorServiceTarget(scope,invocation.operationText,field))
          if(target.status!=='ok')return {outcome:target.status,facts:[]}
          registerCampusSourceGuard(sourcePositions,orderedPlan.clauses,operation,async()=>{
            const fresh=inTime(await readBoundSupervisorServiceTarget(scope,invocation.operationText,field))
            if(fresh.status!=='ok'||fresh.href!==target.href)return {outcome:fresh.status==='denied'?'denied':'unavailable',reason:'تغيّر نطاق الطالب أو البرنامج أثناء التحقق؛ أعد السؤال.'}
          })
          operationActions.set(JSON.stringify(operation),[{href:target.href,label:target.label}])
          return {outcome:'answer' as const,facts:[{type:'supervisor_students',source:'official-supervision-record',value:target.fact}]}
        }
        const qualifier=invocation.qualifier
        if(qualifier?.service==='certificates.status' &&
          (scope.kind==='public'||scope.role!=='STUDENT'||(query.programId && scope.kind!=='programme')))
          return {outcome:'clarify',facts:[]}
        if(modelDirected&&['support.status','director.case','meetings.schedule'].includes(invocation.tool.name)&&qualifier?.service!==invocation.tool.name)return {outcome:'clarify',facts:[]}
        if(modelDirected&&invocation.tool.name==='reviews.status'&&!invocation.reviewTarget)return {outcome:'clarify',facts:[]}
        if(modelDirected&&(invocation.tool.name==='library.search'||invocation.tool.name==='library.explain')&&!invocation.libraryParameters)return {outcome:'clarify',facts:[]}
        if(modelDirected&&invocation.tool.name==='programs.catalog'&&!invocation.catalogParameters)return {outcome:'clarify',facts:[]}
        if(modelDirected&&isCampusAcademicParameterService(invocation.tool.name)&&!invocation.academicParameters)return {outcome:'clarify',facts:[]}
        const readOfficialOnce=(effects:OfficialReadEffects,procedureActions:{href:string;label:string}[],publicGrantContext?:typeof context)=>officialToolReader({
          query:localQuery,reply:localReply,financeFocus:localFinance,directorInquiry:qualifier?.service==='director.case'?qualifier.kind:modelDirected?undefined:campusDirectorInquiry(invocation.operationText,antecedent),focusedStaffInvoices:false,
          staffInvoiceCompanion:undefined,supportTarget:qualifier?.service==='support.status'?(qualifier.kind==='specific'?qualifier.target:{kind:'aggregate'}):modelDirected?{kind:'none'}:campusSupportTarget(invocation.operationText),previous:undefined,history:undefined,
          procedureActions,effects,publicGrantContext,boundScope:scope,selectedField:invocation.field,serviceQualifier:qualifier,serviceParameters:parameters,
          reviewTarget:invocation.reviewTarget,libraryParameters:invocation.libraryParameters,catalogParameters:invocation.catalogParameters,academicParameters:invocation.academicParameters,
        })({tools:[invocation.tool],excluded:[],...(modelDirected?{}:{request:campusRequestPlan(invocation.operationText)}),strictSource:true})
        if(invocation.tool.name==='finance.invoices') localEffects.invoicePrivacyText=query.question
        const facts=inTime(await readOfficialOnce(localEffects,actions))
        if(invocation.tool.name==='library.search'||invocation.tool.name==='library.explain'){
          registerCampusLibraryGuard(libraryPositions,orderedPlan.clauses,operation,{scope,entitled:localEffects.libraryEntitled===true})
        }
        const available=facts.filter(f=>!f.outcome||f.outcome==='answer')
        const outcome=available.length?'answer':facts.some(f=>f.outcome==='unavailable')?'unavailable':
          facts.some(f=>f.outcome==='denied')?'denied':facts.some(f=>f.outcome==='clarify')?'clarify':'empty'
        const exactOutcome=facts.length?outcome:'unavailable'
        // Finance/today/admin/support: guard answer and empty alike by
        // re-reading this exact invocation. readOfficialOnce closes over
        // the original localQuery, finance focus, qualifier/target,
        // selected field, service parameters and bound scope, and its plan
        // contains only this tool, so verification cannot widen the read.
        // Fresh effects/actions are throwaway; a missing snapshot or
        // re-read is unavailable inside campusExactRereadGuard, never ok.
        if((exactOutcome==='answer'||exactOutcome==='empty')&&
          ['finance.invoices','finance.installments','today.tasks','admin.transactions','support.status'].includes(invocation.tool.name)){
          const snapshot=facts.map(fact=>({...fact}))
          registerCampusSourceGuard(sourcePositions,orderedPlan.clauses,operation,campusExactRereadGuard(
            snapshot,
            async()=>{
              if(scope.kind!=='public'){
                const actor=inTime(await import('@/lib/auth').then(inTime).then(m=>m.getSessionUserForStatus({propagateLookupFailure:true})))
                if(!campusBoundActorMatches(scope,actor))return [{type:'scope',source:'official-account-status',value:'',outcome:'denied' as const}]
              }
              const freshEffects:OfficialReadEffects={agendaReadFailed:false,financeAccessDenied:false,displayedExams:undefined}
              const freshActions:{href:string;label:string}[]=[]
              freshEffects.invoicePrivacyText=localEffects.invoicePrivacyText
              const fresh=inTime(await readOfficialOnce(freshEffects,freshActions))
              // Masking must not make two different invoices with identical amounts equivalent.
              if(localEffects.maskedInvoiceRefs && !fresh.some(f=>f.outcome==='denied') &&
                JSON.stringify(localEffects.maskedInvoiceRefs)!==JSON.stringify(freshEffects.maskedInvoiceRefs)) return []
              return fresh
            },
            {denied:'لم تعد صلاحية قراءة هذا السجل متاحة في الجلسة الحالية.',
             changed:'تغيّر هذا السجل بعد قراءته؛ أعد السؤال لأقرأ الحالة المحدثة.',
             unavailable:'تعذّر التحقق من هذا السجل الآن؛ أعد السؤال.'},
          ))
        }
        if(exactOutcome==='answer'&&invocation.tool.name==='supervisor.students'){
          registerCampusSourceGuard(sourcePositions,orderedPlan.clauses,operation,async()=>{
            const [{getSessionUserForStatus},{campusSupervisorRosterMatches,readCampusSupervisorFields}]=inTime(await Promise.all([import('@/lib/auth'),import('@/lib/campus-supervisor-facts')]))
            const actor=inTime(await getSessionUserForStatus({propagateLookupFailure:true}))
            if(!actor||!campusBoundActorMatches(scope,actor))return {outcome:'denied',reason:'لم تعد صلاحية قراءة نطاق الإشراف متاحة.'}
            if(!inTime(await campusSupervisorRosterMatches(scope,actor)))return {outcome:'unavailable',reason:'تغيّر نطاق إشرافك أثناء قراءة السجل؛ أعد السؤال.'}
            const fields=invocation.field&&Object.hasOwn(supervisorCountLabels,invocation.field)?[invocation.field as keyof typeof supervisorCountLabels]:campusSupervisorCountFields(invocation.operationText)
            // Lecturer/series assignment is independent of admission
            // assignment. Re-read that exact enabled lecture set/count
            // rather than assuming the admission roster digest proves it.
            if(fields.includes('upcomingLectures')){
              const current=inTime(await readCampusSupervisorFields(fields,scope))
              if(current.status!=='ok'||JSON.stringify(fields.flatMap(field=>typeof current.counts[field]==='number'?['ضمن إشرافك الحالي: '+current.counts[field]+' '+supervisorCountLabels[field]]:[]))!==JSON.stringify(available.map(f=>f.value)))
                return {outcome:'unavailable',reason:'تغيّر نطاق المحاضرات أو تعذّر التحقق منه؛ أعد السؤال.'}
            }
          })
        }
        if(exactOutcome==='answer'&&invocation.tool.name==='account.context'){
          const accountFocus=invocation.academicParameters?.service==='account.context'?invocation.academicParameters.focus:undefined
          registerCampusSourceGuard(sourcePositions,orderedPlan.clauses,operation,async()=>{
            const state=inTime(await import('@/lib/campus-account-status').then(inTime).then(m=>m.verifyCampusAccountScope(scope,available.map(f=>f.value),accountFocus)))
            if(state!=='allowed')return {outcome:state,reason:'لم تعد حالة الحساب أو ارتباط سجله مؤكدة؛ أعد السؤال.'}
          })
        }
        if(exactOutcome==='answer'&&invocation.tool.name==='admissions.cohort_launch'){
          const startsAt=localEffects.cohortStartsAt
          registerCampusSourceGuard(sourcePositions,orderedPlan.clauses,operation,async()=>{
            const cohortSource=inTime(await import('@/lib/campus-bound-cohort'))
            const fresh=inTime(await cohortSource.readBoundCohortLaunch(scope))
            if(fresh.status==='not_accessible')return {outcome:'denied',reason:'لم تعد صلاحية حجز الدفعة متاحة.'}
            if(fresh.status!=='approved'||!startsAt||fresh.startsAt!==startsAt)return {outcome:'unavailable',reason:'تغيّر موعد الدفعة أو تعذّر التحقق منه؛ أعد السؤال.'}
          })
        }
        if((exactOutcome==='answer'||exactOutcome==='empty')&&invocation.tool.name.startsWith('exams.')&&scope.programId){
          if(exactOutcome==='answer'&&localEffects.displayedExams){
            for(const clause of orderedPlan.clauses.filter(c=>c.operations.some(o=>JSON.stringify(o)===JSON.stringify(operation)))){
              const entries=examDisplays.get(clause.index)??[]
              entries.push(localEffects.displayedExams);examDisplays.set(clause.index,entries)
            }
          }
          const snapshot=localEffects.examSnapshot
          registerCampusSourceGuard(sourcePositions,orderedPlan.clauses,operation,async()=>{
            const fresh=inTime(await import('@/lib/campus-context').then(inTime).then(m=>m.readCampusExamFacts(scope.programId!,scope)))
            if(fresh.status==='not_accessible')return {outcome:'denied',reason:'لم تعد صلاحية سجل الامتحان متاحة.'}
            if(fresh.status==='empty'&&snapshot==='empty')return
            if(fresh.status!=='ok'||!snapshot||JSON.stringify(fresh.facts)!==snapshot)
              return {outcome:'unavailable',reason:'تغيّر سجل الامتحان أو تعذّر التحقق منه؛ أعد السؤال.'}
          })
          if(exactOutcome==='answer')actions.push({href:'/dashboard/program/'+encodeURIComponent(scope.programId)+'?section=exams',label:'فتح امتحانات البرنامج داخل المقر'})
        }
        if((exactOutcome==='answer'||(exactOutcome==='empty'&&localEffects.trainingSnapshot==='empty'))&&invocation.tool.name==='training.plan'&&scope.programId){
          const snapshot=localEffects.trainingSnapshot
          registerCampusSourceGuard(sourcePositions,orderedPlan.clauses,operation,async()=>{
            const read=inTime(await import('@/lib/campus-study-plan').then(inTime).then(m=>m.readCampusStudyPlanResult(scope.programId!,scope)))
            if(read.status==='denied')return {outcome:'denied',reason:'لم تعد صلاحية خطة التدريب متاحة.'}
            if(read.status==='empty'&&snapshot==='empty')return
            if(read.status!=='ok'||!snapshot||JSON.stringify(read.plan)!==snapshot)
              return {outcome:'unavailable',reason:'تغيّرت خطة التدريب أو تعذّر التحقق منها؛ أعد السؤال.'}
          })
        }
        if(exactOutcome==='answer'&&invocation.tool.name==='director.case'){
          const kind=qualifier?.service==='director.case'?qualifier.kind:modelDirected?undefined:campusDirectorInquiry(invocation.operationText,antecedent)
          if(kind&&kind!=='procedure'){
            const snapshot=JSON.stringify(available.map(f=>f.value))
            registerCampusSourceGuard(sourcePositions,orderedPlan.clauses,operation,async()=>{
              const current=inTime(await import('@/lib/campus-bound-director').then(inTime).then(m=>m.readBoundDirectorFacts(scope,kind,{tools:[invocation.tool],excluded:[],strictSource:true})))
              if(current.some(f=>f.outcome==='denied'))return {outcome:'denied',reason:'لم تعد صلاحية سجل مكتب المدير متاحة.'}
              if(JSON.stringify(current.filter(f=>!f.outcome||f.outcome==='answer').map(f=>f.value))!==snapshot)
                return {outcome:'unavailable',reason:'تغيّر سجل مكتب المدير أو تعذّر التحقق منه؛ أعد السؤال.'}
            })
          }
        }
        if((exactOutcome==='answer'||exactOutcome==='empty')&&invocation.tool.name==='academic-record.transcript'){
          const snapshot=localEffects.transcriptSnapshot
          const focus=invocation.academicParameters?.service==='academic-record.transcript'?invocation.academicParameters.focus:undefined
          registerCampusSourceGuard(sourcePositions,orderedPlan.clauses,operation,campusVerifierGuard(async()=>{
            if(!snapshot)return 'unavailable'
            return import('@/lib/campus-academic-record-reader').then(inTime).then(m=>m.verifyBoundAcademicRecordRead(scope,request.url,snapshot,focus))
          },{denied:'لم تعد صلاحية السجل الأكاديمي متاحة.',changed:'تغيّر السجل الأكاديمي بعد قراءته؛ أعد السؤال لأقرأ الحالة المحدثة.',unavailable:'تعذّر التحقق من السجل الأكاديمي الحالي؛ أعد السؤال.'}))
        }
        if((exactOutcome==='answer'||exactOutcome==='empty')&&invocation.tool.name==='reviews.status'){
          const target=invocation.reviewTarget??(modelDirected?undefined:campusStudentReviewTarget(invocation.operationText))
          if(target&&(exactOutcome==='answer'||['reopen','unit-grade','final-grade'].includes(target.family))){
            const snapshot=JSON.stringify(available.map(f=>f.value))
            registerCampusSourceGuard(sourcePositions,orderedPlan.clauses,operation,async()=>{
              const fresh=inTime(await import('@/lib/campus-review-facts').then(inTime).then(m=>m.readCampusStudentReviewTarget(target,scope)))
              if(fresh.status==='not_accessible')return {outcome:'denied',reason:'لم تعد صلاحية قراءة المراجعة متاحة.'}
              if(fresh.status!=='ok'||JSON.stringify(fresh.facts)!==snapshot)return {outcome:'unavailable',reason:'تغيّر سجل المراجعة أو تعذّر التحقق منه؛ أعد السؤال.'}
            })
          }
        }
        if((exactOutcome==='answer'||exactOutcome==='empty')&&invocation.tool.name==='lectures.schedule'&&localEffects.lectureSnapshot){
          const snapshot=localEffects.lectureSnapshot
          registerCampusSourceGuard(sourcePositions,orderedPlan.clauses,operation,campusVerifierGuard(async()=>{
            const mod=inTime(await import('@/lib/campus-lecture-facts'))
            const result = typeof mod.verifyCampusLectureFacts==='function'?inTime(await mod.verifyCampusLectureFacts(snapshot,localQuery.programId,scope)):'unavailable'
            return result === 'ok' && localEffects.calendarDay && !localEffects.calendarDay.current() ? 'changed' : result
          },{denied:'لم تعد صلاحية جدول المحاضرات متاحة.',changed:'تغيّر موعد المحاضرات بعد قراءته؛ أعد السؤال لأقرأ الجدول المحدث.',unavailable:'تعذّر التحقق من جدول المحاضرات الآن؛ أعد السؤال.'}))
        }
        if((exactOutcome==='answer'||(localEffects.calendarDay&&exactOutcome==='empty'))&&invocation.tool.name==='meetings.schedule'&&localEffects.meetingSnapshot){
          const snapshot=localEffects.meetingSnapshot,kind=localEffects.meetingKind??'all'
          registerCampusSourceGuard(sourcePositions,orderedPlan.clauses,operation,campusVerifierGuard(async()=>{
            const mod=inTime(await import('@/lib/campus-meeting-facts'))
            const result = typeof mod.verifyCampusMeetingFacts==='function'?inTime(await mod.verifyCampusMeetingFacts(snapshot,localQuery.programId,kind,scope)):'unavailable'
            return result === 'ok' && localEffects.calendarDay && !localEffects.calendarDay.current() ? 'changed' : result
          },{denied:'لم تعد صلاحية جدول المواعيد متاحة.',changed:'تغيّر الموعد بعد قراءته؛ أعد السؤال لأقرأ الموعد المحدث.',unavailable:'تعذّر التحقق من جدول المواعيد الآن؛ أعد السؤال.'}))
        }
        if(exactOutcome==='answer'&&invocation.tool.name==='admissions.status'&&localEffects.admissionSnapshot){
          const snapshot=localEffects.admissionSnapshot
          registerCampusSourceGuard(sourcePositions,orderedPlan.clauses,operation,campusVerifierGuard(async()=>{
            const mod=inTime(await import('@/lib/campus-admission-facts'))
            return typeof mod.verifyCampusAdmissionFacts==='function'?mod.verifyCampusAdmissionFacts(snapshot,localQuery.programId,scope):'unavailable'
          },{denied:'لم تعد صلاحية سجل طلب الالتحاق متاحة.',changed:'تغيّر قرار أو حالة طلب الالتحاق بعد قراءته؛ أعد السؤال لأقرأ الحالة المحدثة.',unavailable:'تعذّر التحقق من سجل طلب الالتحاق الآن؛ أعد السؤال.'}))
        }
        if(exactOutcome==='answer'&&invocation.tool.name==='scholarships.status'&&localEffects.scholarshipSnapshot){
          const snapshot=localEffects.scholarshipSnapshot,includeCoverage=localEffects.scholarshipIncludeCoverage===true
          registerCampusSourceGuard(sourcePositions,orderedPlan.clauses,operation,campusVerifierGuard(async()=>{
            const mod=inTime(await import('@/lib/campus-scholarship-facts'))
            return typeof mod.verifyCampusScholarshipFacts==='function'?mod.verifyCampusScholarshipFacts(snapshot,localQuery.programId,includeCoverage,scope):'unavailable'
          },{denied:'لم تعد صلاحية سجل المنح والإعفاءات متاحة.',changed:'تغيّر قرار المنحة أو الإعفاء بعد قراءته؛ أعد السؤال لأقرأ الحالة المحدثة.',unavailable:'تعذّر التحقق من سجل المنح الآن؛ أعد السؤال.'}))
        }
        if((exactOutcome==='answer'||exactOutcome==='empty')&&invocation.tool.name==='thesis.status'&&localEffects.thesisSnapshot){
          const snapshot=localEffects.thesisSnapshot
          registerCampusSourceGuard(sourcePositions,orderedPlan.clauses,operation,campusVerifierGuard(async()=>{
            const mod=inTime(await import('@/lib/campus-thesis-facts'))
            return typeof mod.verifyCampusThesisFacts==='function'?mod.verifyCampusThesisFacts(snapshot,localQuery.programId,scope):'unavailable'
          },{denied:'لم تعد صلاحية سجل بحث التخرج متاحة.',changed:'تغيّرت حالة بحث التخرج بعد قراءتها؛ أعد السؤال لأقرأ الحالة المحدثة.',unavailable:'تعذّر التحقق من حالة بحث التخرج الآن؛ أعد السؤال.'}))
        }
        if(exactOutcome==='answer'&&invocation.tool.name==='certificates.status'&&localEffects.ceremonySnapshot){
          const snapshot=localEffects.ceremonySnapshot
          registerCampusSourceGuard(sourcePositions,orderedPlan.clauses,operation,campusVerifierGuard(async()=>{
            const mod=inTime(await import('@/lib/campus-graduation-ceremony-facts'))
            return mod.verifyCampusGraduationCeremonyFacts(snapshot,scope,localQuery.programId)
          },{denied:'لم تعد صلاحية سجل الحفل متاحة.',changed:'تغيّر سجل الحفل، أعد السؤال.',unavailable:'تعذّر التحقق من الحفل الآن.'}))
        }
        if((exactOutcome==='answer'||exactOutcome==='empty')&&invocation.tool.name==='certificates.status'&&localEffects.certificateSnapshot){
          const snapshot=localEffects.certificateSnapshot,serials=localEffects.certificateSerials
          registerCampusSourceGuard(sourcePositions,orderedPlan.clauses,operation,campusVerifierGuard(async()=>{
            const mod=inTime(await import('@/lib/campus-certificate-facts'))
            return typeof mod.verifyCampusCertificateFacts==='function'?mod.verifyCampusCertificateFacts(snapshot,localQuery.programId,scope,serials):'unavailable'
          },{denied:'لم تعد صلاحية سجل الشهادات متاحة.',changed:'تغيّرت حالة الشهادة بعد قراءتها؛ أعد السؤال لأقرأ الحالة المحدثة.',unavailable:'تعذّر التحقق من حالة الشهادة الآن؛ أعد السؤال.'}))
        }
        if((exactOutcome==='answer'||exactOutcome==='empty')&&(invocation.tool.name==='library.search'||invocation.tool.name==='library.explain')&&localEffects.librarySnapshot&&localEffects.libraryQuery){
          const snapshot=localEffects.librarySnapshot,libraryQuery=localEffects.libraryQuery
          registerCampusSourceGuard(sourcePositions,orderedPlan.clauses,operation,campusVerifierGuard(async()=>{
            const mod=inTime(await import('@/lib/campus-library-facts'))
            return typeof mod.verifyCampusLibraryRead==='function'?mod.verifyCampusLibraryRead(snapshot,libraryQuery,scope):'unavailable'
          },{denied:'لم تعد صلاحية قراءة المكتبة متاحة في الجلسة الحالية.',changed:'تغيّرت صلاحية نشر المادة أو محتواها بعد قراءتها؛ أعد السؤال لأتحقق من المنشور الحالي.',unavailable:'تعذّر التحقق من صلاحية نشر المادة الآن؛ أعد السؤال.'}))
        }
        if((exactOutcome==='answer'||exactOutcome==='empty')&&invocation.tool.name==='supervisor.notes'&&localEffects.supervisionSnapshot){
          const snapshot=localEffects.supervisionSnapshot
          registerCampusSourceGuard(sourcePositions,orderedPlan.clauses,operation,campusVerifierGuard(async()=>{
            const mod=inTime(await import('@/lib/campus-supervision-facts'))
            return typeof mod.verifyCampusSupervisionFacts==='function'?mod.verifyCampusSupervisionFacts(snapshot,localQuery.programId,scope):'unavailable'
          },{denied:'لم تعد صلاحية بيانات الإشراف متاحة.',changed:'تغيّر المشرف أو حالة الإشراف بعد القراءة؛ أعد السؤال لأقرأ السجل المحدث.',unavailable:'تعذّر التحقق من بيانات الإشراف الآن؛ أعد السؤال.'}))
        }
        if((exactOutcome==='answer'||exactOutcome==='empty')&&(invocation.tool.name==='program.progress'||invocation.tool.name==='program.units')&&localEffects.studySnapshot){
          const snapshot=localEffects.studySnapshot,includeUnits=localEffects.studyIncludeUnits===true
          registerCampusSourceGuard(sourcePositions,orderedPlan.clauses,operation,campusVerifierGuard(async()=>{
            const mod=inTime(await import('@/lib/campus-study-facts'))
            return typeof mod.verifyCampusStudyFacts==='function'?mod.verifyCampusStudyFacts(snapshot,localQuery.programId,includeUnits,scope):'unavailable'
          },{denied:'لم تعد صلاحية سجل الدراسة متاحة في هذه الجلسة.',changed:'تغيّرت حالة الانتساب أو التقدم الدراسي بعد القراءة؛ أعد السؤال لأقرأ الحالة المحدثة.',unavailable:'تعذّر التحقق من سجل الدراسة الآن؛ أعد السؤال.'}))
        }
        if((exactOutcome==='answer'||exactOutcome==='empty')&&invocation.tool.name==='assignments.list'&&localEffects.assignmentSnapshot){
          const snapshot=localEffects.assignmentSnapshot
          registerCampusSourceGuard(sourcePositions,orderedPlan.clauses,operation,campusVerifierGuard(async()=>{
            const mod=inTime(await import('@/lib/campus-assignment-facts'))
            if(typeof mod.verifyCampusAssignmentFacts!=='function')return 'unavailable'
            return localEffects.assignmentParameters
              ? mod.verifyCampusAssignmentFacts(snapshot,localQuery.programId,scope,localEffects.assignmentParameters,localEffects.assignmentReferenceAt)
              : mod.verifyCampusAssignmentFacts(snapshot,localQuery.programId,scope)
          },{denied:'لم تعد صلاحية قائمة الواجبات متاحة.',changed:'تغيّرت حالة الانتساب أو الواجبات بعد القراءة؛ أعد السؤال لأقرأ الحالة المحدثة.',unavailable:'تعذّر التحقق من قائمة الواجبات الآن؛ أعد السؤال.'}))
        }
        // Service navigation belongs to this successful source only.
        // Account-level finance/tracking doors do not execute anything.
        if(exactOutcome==='answer'){
          if(scope.kind==='account'&&(invocation.tool.name.startsWith('finance.')||invocation.tool.name==='scholarships.status')&&!actions.some(a=>a.href.startsWith('/dashboard?tab=payments')))
            actions.push({label:'فتح المالية داخل المقر',href:'/dashboard?tab=payments'})
          if(scope.kind==='account'&&invocation.tool.name==='admissions.status'&&!actions.some(a=>a.href==='/apply?tab=track'))
            actions.push({label:'متابعة طلب الالتحاق داخل المقر',href:'/apply?tab=track'})
          if(invocation.tool.name.startsWith('program.')&&scope.programId)
            actions.push({label:'فتح البرنامج داخل المقر',href:'/dashboard/program/'+encodeURIComponent(scope.programId)+'?section=units'})
          if(scope.programId){
            const exactDestinations:Record<string,{label:string;query:string}>={
              'assignments.list':{label:'فتح الواجبات داخل المقر',query:'section=assignments'},
              'lectures.schedule':{label:'فتح المحاضرات داخل المقر',query:'tab=lectures'},
              'supervisor.notes':{label:'فتح الإشراف داخل المقر',query:'tab=supervision'},
              'thesis.status':{label:'فتح بحث التخرج داخل المقر',query:'tab=thesis'},
            }
            const destination=exactDestinations[invocation.tool.name]
            // An intentionally disabled lecture feature can yield a truthful
            // fact but cannot offer a live board. A snapshot exists only
            // after a successful canonical entitlement/schedule read.
            if(destination&&(invocation.tool.name!=='lectures.schedule'||localEffects.lectureSnapshot!==undefined))
              actions.push({label:destination.label,href:'/dashboard/program/'+encodeURIComponent(scope.programId)+'?'+destination.query})
          }
          if(invocation.tool.name==='programs.catalog'&&localEffects.catalogHasPublishedProgram&&scope.programId&&!actions.some(a=>a.href==='/apply?program='+encodeURIComponent(scope.programId!)))
            actions.push({label:'فتح البرنامج المنشور داخل المقر',href:'/apply?program='+encodeURIComponent(scope.programId)})
        }
        // Guard only public published offers that actually emitted a
        // programme action. The scholarship reader alone authorizes grant
        // actions; a programme binding is not evidence of an active grant.
        if(scope.kind==='public'&&exactOutcome==='answer'&&actions.some(a=>a.href.startsWith('/apply?program='))&&
          (invocation.tool.name==='programs.catalog'||invocation.tool.name==='scholarships.offers')){
          const withActions=(sourceFacts:typeof facts,sourceActions:typeof actions)=>[
            ...sourceFacts,...sourceActions.map(a=>({type:'public_action',source:'official-public-offer',value:a.href})),
          ]
          registerCampusSourceGuard(sourcePositions,orderedPlan.clauses,operation,campusExactRereadGuard(
            withActions(facts,actions),async()=>{
              const freshEffects:OfficialReadEffects={agendaReadFailed:false,financeAccessDenied:false,displayedExams:undefined}
              const freshActions:typeof actions=[]
              const isGrant=invocation.tool.name==='scholarships.offers'
              const current=isGrant?inTime(await (freshPublicGrantContext??=import('@/lib/campus-minimal-binding').then(inTime)
                .then(m=>m.readCampusMinimalBinding(sessionUser,['scholarships.offers'])).then(m=>m.context))):undefined
              if(isGrant&&current?.grantStatus!=='verified')
                return [{type:'scholarship_offer',source:'official-public-scholarships',value:'',outcome:'unavailable'}]
              const freshFacts=inTime(await readOfficialOnce(freshEffects,freshActions,current))
              if(!isGrant&&freshEffects.catalogHasPublishedProgram&&scope.programId)
                freshActions.push({label:'فتح البرنامج المنشور داخل المقر',href:'/apply?program='+encodeURIComponent(scope.programId)})
              return withActions(freshFacts,freshActions)
            },{denied:'لم تعد صلاحية العرض المنشور متاحة.',changed:'تغيّرت بيانات العرض المنشور أثناء إعداد الرد؛ أعد السؤال لأتحقق من الحالة الحالية.',unavailable:'تعذّر التحقق من العرض المنشور الآن؛ أعد السؤال.'},
          ))
        }
        operationActions.set(JSON.stringify(operation),exactOutcome==='answer'?actions.filter(action=>includeReadAction(action,invocation.tool.name)):[])
        return {outcome:exactOutcome,facts}
      }), deadlineMs)
      if (!results) return timedOut()
      const retrievalFailed=results.some(result=>result.missing.length>0||result.results.some(r=>r.outcome==='unavailable'))
      const agendaReadFailed=results.some(result=>result.results.some(r=>r.operation.tool==='today.tasks'&&r.outcome==='unavailable'))
      const verified:CampusVerifiedClause[]=results.flatMap(result=>{
        const work=orderedPlan.work.find(w=>w.segment.index+1===result.index)!
        if(result.state==='excluded'){
          const blockedDecision=sharedUnderstanding?.clauseDecisions[result.index-1]
          if(blockedDecision?.blocked==='excluded'&&blockedDecision.excludedReason==='foreign_owner')
            return [{index:result.index,question:work.text.original,outcome:'denied' as const,
              facts:[],actions:[],identityPrograms:[]}]
          if(blockedDecision?.blocked==='excluded'&&blockedDecision.excludedReason==='role_forbidden')
            return [{index:result.index,question:work.text.original,outcome:'denied' as const,
              facts:[{type:'service_access',source:'campus-role-contract',outcome:'denied' as const,value:'هذه الخدمة غير متاحة ضمن صلاحية حسابك الحالي.'}],
              actions:[],identityPrograms:[]}]
          return []
        }
        const immediate=orderedPlan.immediate.get(result.index)
        const facts=result.results.flatMap(r=>r.facts)
        // The planner binds each model decision to its exact original
        // ordered span. A typed clarification carries no authority and
        // is rendered locally for that clause, never passed as model
        // context or substituted for a successful independent read.
        const clarificationDecision=sharedUnderstanding?.clauseDecisions[result.index-1]
        if(immediate==='clarify'&&!result.results.length&&clarificationDecision?.blocked==='clarify'&&
          (clarificationDecision.clarification||clarificationDecision.counterScopeUnavailable||clarificationDecision.clarifyReason)){
          facts.push({type:'clarification_question',source:'campus-clarification-contract',outcome:'clarify',
            value:renderNoReadClarification(clarificationDecision,'حدّد المعلومة أو النطاق المقصود.')})
        }
        const outcomes=result.results.map(r=>r.outcome)
        const outcome=immediate==='denied'?'denied':immediate==='clarify'?'clarify':immediate==='unavailable'?'unavailable':
          result.missing.length||!outcomes.length?'unavailable':outcomes.includes('confirmation_required')?'confirmation_required':outcomes.includes('answer')?'answer':
          outcomes.includes('unavailable')?'unavailable':outcomes.includes('denied')?'denied':outcomes.includes('clarify')?'clarify':'empty'
        const actions=result.results.flatMap(r=>operationActions.get(JSON.stringify(r.operation))??[])
        // Candidate groups must have all been read in the same bound
        // public scope. An unavailable alternative cannot silently turn
        // the other source into the answer. No action or fact is emitted
        // until one entire group has been selected by the same composer.
        if(work.alternative){
          const scopes=result.results.map(r=>orderedPlan.registry.verified(r.operation.scope))
          const sameScope=scopes.length===2&&scopes.every(s=>s?.kind==='public'&&s.actorId===scopes[0]?.actorId&&s.programId===scopes[0]?.programId)
          const complete=sameScope&&!result.missing.length&&result.results.every(r=>r.outcome==='answer'&&r.facts.length>0&&r.facts.every(f=>!f.outcome||f.outcome==='answer'))
          return [{index:result.index,question:work.text.original,outcome:complete?'answer' as const:'clarify' as const,facts:[],actions:[],identityPrograms:[],
            ...(complete?{alternatives:result.results.map(r=>({key:r.operation.tool,facts:r.facts,actions:[]}))}:{})}]
        }
        const target= result.results[0]?.operation.scope
        const programId=target?orderedPlan.registry.verified(target)?.programId:undefined
        return [{index:result.index,question:work.text.original,outcome,facts,actions,
          identityPrograms:programId?askerPrograms.filter(p=>p.id===programId):askerPrograms}]
      })
      if(!verified.length)return NextResponse.json({desk:query.desk,intent:'unknown',source:'records',outcome:'answer',
        answer:'تمام، لن أعرض المعلومات التي طلبت عدم عرضها.',actions:[],contextAmbiguous:true},{headers})
      // Recheck after retrieval and before any model call. A session
      // revoked while an independent read was in flight cannot carry its
      // previously authorized facts or actions into the next stage.
      async function revalidatePrivate():Promise<'allowed'|'denied'|'unavailable'>{
        if(!privatePositions.size)return 'allowed'
        try{
          const {getSessionUserForStatus}=inTime(await import('@/lib/auth'))
          const user=inTime(await getSessionUserForStatus({propagateLookupFailure:true}))
          const scopes=[...privatePositions.values()].flat()
          if(!scopes.every(scope=>scope.kind==='public'
            ? !(user&&(user.status!=='ACTIVE'||['ADMIN','SUPERVISOR'].includes(user.role)))
            : campusBoundActorMatches(scope,user)))return 'denied'
          return 'allowed'
        }catch{return 'unavailable'}
      }
      async function revalidateLibrary(){
        if(!libraryPositions.size)return new Map<number,CampusLibraryBlock>()
        try{
          const {accessUser,libraryAllowedForUser}=inTime(await import('@/lib/campus-access'))
          const {hasActiveCampusExamLock}=inTime(await import('@/lib/campus-library-facts'))
          const actor=inTime(await accessUser())
          const locked=inTime(await hasActiveCampusExamLock(actor))
          let currentEntitled:Promise<boolean>|undefined
          return await blockedCampusLibraryPositions(libraryPositions,async({scope,entitled})=>{
            requireTime()
            if(locked)return {outcome:'denied',reason:'مساعدة المكتبة مقفلة أثناء امتحانك الجاري؛ لا أبحث ولا أشرح حتى ينتهي الامتحان.'}
            if((scope.kind==='public'?(actor?.id??null)!==scope.actorId:!campusBoundActorMatches(scope,actor))||
              entitled&&!inTime(await (currentEntitled??=libraryAllowedForUser(actor))))
              return {outcome:'denied',reason:'لم تعد صلاحية قراءة المكتبة متاحة في الجلسة الحالية.'}
          })
        }catch{
          return new Map([...libraryPositions.keys()].map(index=>[index,{outcome:'unavailable' as const,reason:'تعذّر التحقق من صلاحية المكتبة الآن.'}]))
        }
      }
      const beforeComposition=inTime(await bounded(revalidatePrivate))
      const libraryBefore=await bounded(revalidateLibrary)
      freshPublicGrantContext=undefined
      const sourceBefore=await bounded(() => blockedCampusSourcePositions(sourcePositions, requireTime))
      const authorized=verified.map(part=>{
        const library=libraryBefore.get(part.index),source=sourceBefore.get(part.index)
        const failure=library??source
        const outcome=beforeComposition!=='allowed'&&privatePositions.has(part.index)?beforeComposition:failure?.outcome
        return outcome?{...part,outcome,facts:failure&&outcome===failure.outcome?[{type:library?'library_access':'record_source_unavailable',source:library?'official-library-record':'official-source-guard',outcome,value:failure.reason}]:[],actions:[]}:part
      })
      requireTime()
      let composed=await composeCampusVerifiedClauses(query,authorized,{askerRole:context.role??null,
        privateValues:privateValues.filter((v):v is string=>!!v&&v.trim().length>=3),deadlineMs})
      if (Date.now() >= deadlineMs) return timedOut()
      // Re-check exam lock as well as current actor/entitlement after
      // phrasing: a newly started exam cannot restore old excerpts.
      const beforeDelivery=await bounded(revalidatePrivate)
      const libraryAfter=await bounded(revalidateLibrary)
      freshPublicGrantContext=undefined
      const sourceAfter=await bounded(() => blockedCampusSourcePositions(sourcePositions, requireTime))
      if(beforeDelivery!=='allowed'&&beforeComposition==='allowed'||libraryAfter.size||sourceAfter.size){
        const parts=composed.parts.map(part=>{
          const failure=libraryAfter.get(part.index!)??sourceAfter.get(part.index!)
          const scopeChanged=privatePositions.has(part.index!)&&beforeDelivery!=='allowed'
          const outcome=scopeChanged?beforeDelivery:failure?.outcome
          const reason=scopeChanged?'scope_changed' as const:outcome==='unavailable'?'source_unavailable' as const:undefined
          return outcome?{index:part.index,outcome,answer:failure&&outcome===failure.outcome?failure.reason:outcome==='denied'?'لم تعد صلاحية قراءة هذا السجل متاحة في الجلسة الحالية.':'تعذّر التحقق من صلاحية الجلسة الآن.',actions:[],...(reason?{reason}:{})}:part
        })
        const any=parts.some(part=>part.outcome==='answer')
        const outcome=any?'answer':parts.some(part=>part.outcome==='confirmation_required')?'confirmation_required':parts.some(part=>part.outcome==='unavailable')?'unavailable':parts.some(part=>part.outcome==='clarify')?'clarify':'denied'
        const reason=parts.find(part=>part.outcome==='unavailable'&&part.reason)?.reason??
          (outcome==='denied'?parts.find(part=>part.outcome==='denied'&&part.reason)?.reason:undefined)
        composed={...composed,parts,answer:parts.map(part=>part.answer).join('\n'),source:any?composed.source:'records',outcome,reason}
      }
      await bounded(() => countCampus(office,composed.source==='ai'?'ai':'records',{elapsedMs:Date.now()-startedAt,disabled:officeAiDisabled,
        failure:composed.failureReason,agendaReadFailed,retrievalFailed}).catch(()=>null))
      const {failureReason,displayedExamRefsByClause,...visible}=composed
      // A model result may reorder a list. Only persist the validated
      // displayed facts of exactly one successful, authorized list clause.
      // Multiple separate lists cannot safely supply one ordinal handle.
      const presentedLists=visible.parts.filter(p=>p.outcome==='answer'&&p.index!==undefined&&
        examDisplays.has(p.index)&&displayedExamRefsByClause?.[p.index]?.length)
      let issuedReference:string|undefined
      // The record-only fallback displays list rows without a model-verified
      // order handle. Explicitly invalidate a previous list only when
      // fallback rows survived the final authorization checks.
      const recordListVisible=visible.parts.some(p=>p.recordFallback&&p.index!==undefined&&examDisplays.has(p.index))
      if(!recordListVisible&&visible.source==='ai'&&presentedLists.length===1){
        const index=presentedLists[0].index!,entries=examDisplays.get(index)!
        if(entries.length===1){
          const display=entries[0],ordered=orderDisplayedExamFacts(display.facts,displayedExamRefsByClause![index])
          if(ordered)issuedReference=await bounded(() => (async()=>{
            const [{storeCampusExamReference},{makeCampusExamListSnapshot},{db}]=await Promise.all([
              import('@/lib/campus-exam-reference-store'),import('@/lib/campus-exam-conversation'),import('@/lib/db')])
            const snapshot=makeCampusExamListSnapshot(display.scope,ordered)
            requireTime()
            return snapshot?await storeCampusExamReference(db,snapshot)??undefined:undefined
          })().catch(()=>undefined))
        }
      }
      const monitorReply=context.admin&&visible.outcome==='answer'?answerCampusQuestion(query,context):undefined
      const gatedCompound = await bounded(() => gateDeliveredLinks({desk:query.desk,intent:'unknown',...visible,actions:[],contextAmbiguous:verified.length!==1||visible.outcome==='clarify',...(monitorReply?.intent==='monitor'&&monitorReply.hallId?{hallId:monitorReply.hallId}:{}),
        ...(recordListVisible?{examReference:null,examReferenceReset:true}:visible.source==='ai'&&presentedLists.length?{examReference:issuedReference??null}:{}),
        ...(context.admin&&failureReason?{failureReason}:{})}, !!sessionUser))
      requireTime()
      return NextResponse.json(gatedCompound,{headers})
    }
    requireTime()
    const result = !officeAiDisabled
      ? await composeCampusReply(query, reply, previous, {
          // The current platform AI is only invoked after scoped records.
          serverFirst,
          privateValues, displayHeadings, financeFocus, directorInquiry, staffInvoiceOnly: focusedStaffInvoices,
          history, deadlineMs, askerRole: context.role ?? null,
          askerIdentity: { role: context.role ?? null,
            programs: askerPrograms.map(p=>({title:p.title,state:p.state ?? null,
              studyMode:p.studyMode ?? null,note:p.note ?? null,
              applicantOnly:p.applicantOnly})),
            selectedProgramTitle: selectedProgram?.title ?? null },
          // الملك's official exam tool reads after the plan, from the
          // session only; other domains still use his authorized reply
          // adapter until their typed tools land. No source is invented.
          toolExecutor: officialToolReader({query,reply,financeFocus,directorInquiry,focusedStaffInvoices,
            staffInvoiceCompanion,supportTarget,previous,history,procedureActions,effects:readEffects})})
      : {...reply,source:'records',answer:'تعذّر رد ذكاء المقر لأن ذكاء هذا المكتب متوقف في إعدادات الإدارة، فما راح أعطيك ردًا جاهزًا بدل جوابك. فعّل ذكاء المكتب من إعدادات المقر ثم أعد السؤال.'}
    requireTime()
    agendaReadFailed=readEffects.agendaReadFailed
    financeAccessDenied=readEffects.financeAccessDenied
    if(readEffects.examScope?.programId&&readEffects.examSnapshot){
      const fresh=await bounded(() => import('@/lib/campus-context').then(inTime).then(m=>m.readCampusExamFacts(readEffects.examScope!.programId!,readEffects.examScope)).catch(()=>({status:'unavailable' as const})))
      if(fresh.status!=='ok'||JSON.stringify(fresh.facts)!==readEffects.examSnapshot)
        return NextResponse.json({desk:query.desk,intent:'unknown',source:'records',outcome:fresh.status==='not_accessible'?'denied':'unavailable',
          answer:'تغيّر سجل الامتحانات أو تعذّر التحقق منه؛ أعد السؤال.',actions:[]},{headers})
    }
    displayedExams=readEffects.displayedExams
    await bounded(() => countCampus(office,result.source==='ai'?'ai':'records',{
      elapsedMs: Date.now()-startedAt, disabled: officeAiDisabled,
      failure: 'failureReason' in result ? result.failureReason : undefined, agendaReadFailed,
    }).catch(()=>null))
    // Safe failure class only (no question/facts/provider/model/key), and
    // only for the admin who owns the panel settings — it names where the
    // phrasing stopped instead of leaving a bare «تعذّر».
    const { failureReason, displayedExamRefs, ...visible } = result as typeof result &
      { failureReason?: string; displayedExamRefs?: string[] }
    // Persist the displayed order only after a successful AI list reply;
    // a store failure never fails the reply, it just issues no handle.
    let issuedReference: string | undefined
    if (result.source === 'ai' && displayedExams) {
      // Store the order the reply actually presented, not retrieval
      // order. Incomplete presented order stores nothing.
      const presented = orderDisplayedExamFacts(displayedExams.facts, displayedExamRefs)
      if (presented) {
        issuedReference = await bounded(() => (async () => {
          const [{ storeCampusExamReference }, { makeCampusExamListSnapshot }, { db }] = await Promise.all([
            import('@/lib/campus-exam-reference-store'),
            import('@/lib/campus-exam-conversation'),
            import('@/lib/db'),
          ])
          const snapshot = makeCampusExamListSnapshot(displayedExams.scope, presented)
          requireTime()
          return snapshot ? await storeCampusExamReference(db, snapshot) ?? undefined : undefined
        })().catch(() => undefined))
      }
    }
    // Replace the handle only when a new list was actually shown and
    // stored; clear it (null) only when that shown list could not be
    // pinned. Phrasing failure, or a reply presenting no exam list,
    // keeps the previous handle — the field is simply omitted.
    const shownUnpinnable = result.source === 'ai' && !!displayedExams && !!displayedExamRefs?.length
    const withProcedure = procedureActions.length
      ? { ...visible, actions: [...new Map([...(visible.actions ?? []), ...procedureActions]
          .map(action => [action.href, action])).values()] }
      : visible
    // Explicit outcome is orthogonal to answer source; older composed
    // replies always fall back to unavailable when AI phrasing failed.
    const outcome: CampusReplyOutcome = 'outcome' in result && isCampusReplyOutcome(result.outcome)
      ? result.outcome : result.source === 'ai' ? 'answer' : 'unavailable'
    const response = financeAccessDenied ? { ...withProcedure, outcome,
      actions: withProcedure.actions?.filter(action =>
        !/[?&](?:tab|section)=payments(?:[&#]|$)|^\/payments(?:[/?#]|$)/.test(action.href) &&
        !/فاتور|إيصال|إيصالات|مدفوع|تقسيط|الدفع|السداد/.test(action.label))
    } : { ...withProcedure, outcome }
    const contextAmbiguous = requestPlan.clauses.filter(clause => clause.operation !== 'excluded').length > 1 ||
      !requestPlan.complete && campusRequestParts(query.question).length > 1
    // Delivery gate: only the role verified now may keep an offered link. The
    // facts beside a dropped link are delivered unchanged.
    const gatedResponse = await bounded(() => gateDeliveredLinks(response, !!sessionUser))
    requireTime()
    return NextResponse.json({ ...(context.admin && failureReason ? { ...gatedResponse, failureReason } : gatedResponse),
      ...(contextAmbiguous ? { contextAmbiguous: true } : {}),
      ...(issuedReference ? { examReference: issuedReference }
        : shownUnpinnable ? { examReference: null } : {}) }, { headers })
  } catch {
    return NextResponse.json({ error: 'تعذّر قراءة بيانات المقر حاليًا. أعد المحاولة أو افتح الخدمة مباشرة.' }, { status: 503, headers })
  } finally {orderedRegistry?.dispose()}
}

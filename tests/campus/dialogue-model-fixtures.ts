import {campusCounterScopeOf} from '@/lib/campus-counter-scope'
// Test-only wire encoder for the established, synthetic scenario fixtures.
// It deliberately is not imported by application code; it does not prove
// model quality. Individual scenario mocks can pass parameters explicitly.
function safeFixtureTopic(text: string): string {
  const cleaned = text
    .normalize('NFKC')
    .replace(/https?:\S+|www\.\S+|\S+@\S+|[<>]|\{\{|\}\}|[\u0000-\u001f\u007f]|(?<![a-z0-9])c[a-z0-9]{24}(?![a-z0-9])|\b(?:password|token|secret)\b/giu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
  return cleaned.length >= 2 ? cleaned : 'مفهوم علمي'
}

export const fixtureDialogue = ({
  decisions,
  role,
  selectedProgrammePresent = true,
  previous,
}: {
  decisions: any[]
  role?: string
  selectedProgrammePresent?: boolean
  previous?: string
}) =>
  JSON.stringify({
    mode: 'tools',
    decisions: decisions.map(d => {
      if (d.action !== undefined) {
        const accountAction = ['open_director', 'open_supervisor_desk', 'open_admin_campus'].includes(d.action?.kind)
        const scope = d.scope ?? (d.owner === 'public' ? 'public' : accountAction ? 'account' : 'programme')
        return { scope, ...d }
      }
      const account = [
        'account.context',
        'today.tasks',
        'admin.transactions',
        'supervisor.students',
        'support.status',
        'library.search',
        'library.explain',
        'meetings.schedule',
      ].includes(d.service)
      if (
        d.service === 'account.context' &&
        ['GUEST', 'VISITOR', 'UNVERIFIED', 'DISABLED'].includes(role ?? '') &&
        d.owner === 'self' &&
        !d.scope
      ) {
        return { ...d, owner: 'public', scope: 'public', ...(d.parameters ? {} : { parameters: { focus: 'identity' } }) }
      }
      const defaultScope =
        d.service === 'training.plan' || d.service === 'admissions.cohort_launch'
          ? 'programme'
          : d.owner === 'public'
            ? 'public'
            : account
              ? 'account'
              : 'programme'
      const scope = d.scope ?? defaultScope
      const t = String(d.text ?? '')
      const positive = d.polarity === 'positive' && (d.owner === 'self' || d.owner === 'public')
      const named =
        /برنامج (?:التدريب والقيادة|إدارة المشاريع والقيادة|القيادة|المشاريع|منتظر|قيادي|[أ-ي]+ [أ-ي]+)/.test(t) &&
        !/برنامج (?:الحالي|المحدد|كله)/.test(t)
      const priorNamed = /برنامج (?:التدريب والقيادة|إدارة المشاريع والقيادة)/.test(previous ?? '')
      const programmeRef = named ? 'named' : priorNamed && /^(?:طيب )?قديش/.test(t) ? 'prior' : selectedProgrammePresent ? 'selected' : 'only'
      const explicitSelectedLib =
        selectedProgrammePresent && /(?:هذا البرنامج|هالبرنامج|البرنامج الحالي|البرنامج المحدد|برنامجي)/.test(t)
      const programmeFilter = named ? 'named' : explicitSelectedLib ? 'selected' : 'none'

      let parameters: Record<string, unknown> | undefined
      if (positive && d.parameters === undefined) {
        if (d.service === 'finance.invoices' && d.owner === 'self') {
          const field = /موعد استحقاق|لازم أدفع اليوم/.test(t)
            ? 'due_date'
            : /دفعت الرسوم|إثبات التحويل|كم دفعت/.test(t)
              ? 'payment_status'
              : /فواتيري/.test(t)
                ? 'invoice_overview'
                : 'current_invoice'
          parameters = { ...(scope === 'programme' ? { programmeRef } : {}), field }
        } else if (d.service === 'finance.installments' && d.owner === 'self') {
          const field = /الأقساط|طلبات التقسيط/.test(t) ? 'requests' : 'plan_remaining'
          parameters = { ...(scope === 'programme' ? { programmeRef } : {}), field }
        } else if (d.service === 'admissions.status' && d.owner === 'self') {
          const field = /مستند|وثيق|ناقص|استبدال|ورق/.test(t)
            ? 'documents'
            : /نمط|دراسة بالذكاء|محاضر بشري/.test(t)
              ? 'study_mode'
              : /حالة|شو صار بطلبي|مقبول|مرفوض/.test(t)
                ? 'status'
                : 'overview'
          parameters = { field, ...(scope === 'programme' ? { programmeRef } : {}) }
        } else if (d.service === 'admissions.cohort_launch' && d.owner === 'self') {
          parameters = { ...(scope === 'programme' ? { programmeRef } : {}) }
        } else if (d.service === 'reviews.status' && d.owner === 'self') {
          const family = /إثبات|ايصال|إيصال|دفع|سداد/.test(t)
            ? 'proof'
            : /تمديد|مهلة/.test(t)
              ? 'extension'
              : /شامل|البرنامج النهائي/.test(t)
                ? 'final-grade'
                : /درجة|علامة|وحدة|امتحان/.test(t)
                  ? 'unit-grade'
                  : 'reopen'
          const purpose = /كم|عدد/.test(t) ? 'count' : /كل|قائمة|المراجعات|الالتماسات|الطلبات|الاعتراضات/.test(t) ? 'list' : 'status'
          const target = purpose === 'status' ? 'unique' : 'family'
          const semester =
            family === 'proof'
              ? 'any'
              : family === 'final-grade' && /شامل/.test(t)
                ? 3
                : family === 'extension' && scope === 'programme' && /البرنامج كله|كامل البرنامج|مدة البرنامج/.test(t)
                  ? null
                  : /(?:ال|لل)فصل الثاني|فصل 2|فصل ٢/.test(t)
                    ? 2
                    : /(?:ال|لل)فصل الأول|فصل 1|فصل ١/.test(t)
                      ? 1
                      : 'any'
          const state =
            purpose !== 'status'
              ? /معلق|قيد|انتظار/.test(t)
                ? 'PENDING'
                : /مرفوض/.test(t)
                  ? 'REJECTED'
                  : /مقبول|معتمد/.test(t)
                    ? family === 'proof'
                      ? 'ACCEPTED'
                      : family === 'unit-grade' || family === 'final-grade'
                        ? 'REVIEWED'
                        : 'APPROVED'
                    : undefined
              : undefined
          parameters = {
            family,
            purpose,
            target,
            semester,
            ...(state ? { state } : {}),
            ...(scope === 'programme' ? { programmeRef } : {}),
          }
        } else if (d.service === 'library.search') {
          parameters = { kind: 'all', programmeFilter }
        } else if (d.service === 'library.explain') {
          parameters = { kind: 'all', topic: safeFixtureTopic(t), programmeFilter }
        } else if (d.service === 'programs.catalog') {
          parameters = { aspect: 'overview' }
        } else if (d.service === 'program.progress' && d.owner === 'self') {
          parameters = { ...(scope === 'programme' ? { programmeRef } : {}) }
        } else if (d.service === 'program.units' && d.owner === 'self') {
          parameters = { semester: 'any', status: 'all', ...(scope === 'programme' ? { programmeRef } : {}) }
        } else if (d.service === 'training.plan' && d.owner === 'self') {
          parameters = { section: 'all', programmeRef }
        } else if (d.service === 'academic-record.transcript' && d.owner === 'self') {
          parameters = { focus: 'summary', ...(scope === 'programme' ? { programmeRef } : {}) }
        } else if (d.service === 'account.context') {
          const focus =
            /انتظار|بتنحسب|تُحتسب|تحتسب|مدة الدراس/.test(t)
              ? 'waiting_duration'
              : /شو برامجي|برامجي|قائمة برامج/.test(t)
                ? 'programs'
                : /وضعي|حالتي|شو صار بحسابي|وضع حسابي/.test(t)
                  ? 'study_state'
                  : 'identity'
          parameters = { focus, ...(scope === 'programme' ? { programmeRef } : {}) }
        }
      }
      // Most of these fixtures test readers/composition, not semantic
      // inference: the scripted model already names its exact official
      // field. Encode that expectation in the new wire envelope. Guard
      // and ambiguity tests use raw model decisions, including nulls;
      // none of this is evidence of real model understanding.
      const counterScope = positive && d.counterScope === undefined &&
        (d.service === 'admin.transactions' || d.service === 'supervisor.students') &&
        typeof d.field === 'string' ? campusCounterScopeOf(d.service,d.field) : undefined
      return { scope, ...(parameters ? { parameters } : {}), ...(counterScope ? { counterScope } : {}), ...d }
    }),
  })

import { humanRecipientAvailable, isCampusMeeting, meetingSelection, studentSupervisionView, supervisionRows } from '../../src/lib/campus-meeting'
import { suggest } from '../../src/lib/campus-intents'
import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CampusDesk, lectureTiming, type Program } from '../../src/components/campus/CampusDesk'

test('lecture countdown describes scheduled time only, including the exact boundaries', () => {
  const start = '2026-12-17T10:00:00+02:00'
  const end = '2026-12-17T11:00:00+02:00'
  expect(lectureTiming(start, end, Date.parse(start) - 61000)).toContain('2 د')
  expect(lectureTiming(start, end, Date.parse(start))).toContain('للتحقق من إتاحة الدخول')
  expect(lectureTiming(start, end, Date.parse(end))).toContain('انتهى')
  expect(lectureTiming(end, start)).toBeNull()
  expect(lectureTiming('bad', end)).toBeNull()
})

const p = { id: 'first', title: 'Course', supervisor: 'Advisor' }
function render(desk: string, program?: Program, name: string | null = 'Student') {
  const cards = ['first','second'].map(programId => ({
    programId, title: 'Grant ' + programId, label: 'مراجعة المنحة', desk: 'finance-scholarships',
    detail: 'programme grant', href: '/apply?program=' + programId,
  }))
  return renderToStaticMarkup(createElement(CampusDesk, {
    desk, program, data: { name, programs: program ? [program] : [], cards },
    initialQuestion: '', canWalk: false, move: () => {},
  }))
}

test('meeting drafts go through the selected programme and unavailable channels stay hidden', () => {
  const html = render('advisor', p)
  expect(html).toContain('مسودة طلب لقاء')
  expect(html).toContain('/dashboard/program/first?tab=supervision&amp;campusMeeting=1')
  expect(render('advisor', { ...p, applicantOnly: true })).not.toContain('مسودة طلب لقاء')
  expect(render('advisor', { ...p, supervisor: 'المشرف الأكاديمي الذكي' })).not.toContain('مسودة طلب لقاء')
  expect(render('support', p)).toContain('/dashboard?tab=messages')
  expect(render('support', undefined, null)).not.toContain('/dashboard?tab=messages')
})

test('signed-out support can open official password recovery without asking the assistant', () => {
  const view = (desk: string, role: string, checkingService = false) =>
    renderToStaticMarkup(createElement(CampusDesk, {
      desk, data: { role, name: role === 'GUEST' ? null : 'QA', programs: [], cards: [] },
      checkingService, canWalk: false, move: () => {}, openService: () => {},
    }))
  expect(view('support', 'GUEST')).toMatch(/<a [^>]*href="\/forgot-password"[^>]*>استعادة كلمة المرور<\/a>/)
  expect(view('reception', 'GUEST')).not.toContain('href="/forgot-password"')
  for (const role of ['VISITOR', 'STUDENT', 'UNVERIFIED', 'DISABLED'])
    expect(view('support', role)).not.toContain('href="/forgot-password"')
  expect(view('support', 'GUEST', true)).not.toContain('href="/forgot-password"')
})

test('the finance desk filters other programme grants as strictly as the dialogue', () => {
  const html = render('finance-scholarships', p)
  expect(html).toContain('Grant first')
  expect(html).not.toContain('Grant second')
})

test('admission follow-up is distinct from progress through a course', () => {
  expect(suggest('وين وصلت في طلب القبول؟')[0]?.id).toBe('status')
  expect(suggest('وين وصلت في دراستي؟')[0]?.id).toBe('progress')
})

test('meeting links never fall back to a different human or a model', () => {
  const row = (programId: string, supervisionMode = 'HUMAN') => ({
    admission: { programId, supervisionMode, status: 'SUPERVISOR_ASSIGNED', supervisor: { id: 'supervisor-' + programId } },
  })
  const location = { pathname: '/dashboard/program/first', search: '?tab=supervision&campusMeeting=1' }
  expect(meetingSelection([row('second'), row('first')], location)).toEqual([row('first')])
  expect(meetingSelection([row('second')], location)).toEqual([])
  expect(meetingSelection([row('first'), row('first')], location)).toEqual([])
  expect(meetingSelection([row('first', 'AI')], location)).toEqual([])
  expect(meetingSelection([row('first')], { ...location, search: '?tab=supervision' })).toBeNull()
})

test('a room draft never arms any evaluation; ordinary supervision keeps its evaluation', () => {
  const location = { pathname: '/dashboard/program/first', search: '?tab=supervision&campusMeeting=1' }
  const row = (programId: string) => ({
    admission: { programId, status: 'SUPERVISOR_ASSIGNED', supervisionMode: 'HUMAN', supervisor: { id: 's-' + programId } },
    assessments: [{ id: 'assessment-' + programId, attemptWindow: { endsAt: '2026-12-17T07:00:00Z' } }],
  })
  const first = row('first')
  const second = row('second')
  const regular = { ...location, search: '?tab=supervision' }
  expect(isCampusMeeting(location)).toBe(true)
  expect(isCampusMeeting(regular)).toBe(false)
  expect(isCampusMeeting({ search: '?tab=programs&campusMeeting=1' })).toBe(false)
  expect(studentSupervisionView([second, first], location)).toEqual({ meeting: true, rows: [{ ...first, assessments: [] }] })
  expect(studentSupervisionView([second], location)).toEqual({ meeting: true, rows: [] })
  expect(studentSupervisionView([second, first], regular)).toEqual({ meeting: false, rows: [first] })
  expect(first.assessments).toHaveLength(1)
})

test('meeting recipient must still be active, assigned and human at send time', () => {
  const supervisor = { id: 's', role: 'SUPERVISOR', status: 'ACTIVE' }
  const app = { supervisor, status: 'THESIS', supervisionMode: 'HYBRID' }
  expect(humanRecipientAvailable(app, 's')).toBe(true)
  expect(humanRecipientAvailable(app, 'other')).toBe(false)
  expect(humanRecipientAvailable({ ...app, supervisionMode: 'AI' }, 's')).toBe(false)
  expect(humanRecipientAvailable({ ...app, status: 'GRADUATED' }, 's')).toBe(false)
  expect(humanRecipientAvailable({ ...app, supervisor: { ...supervisor, status: 'DISABLED' } }, 's')).toBe(false)
})

test('ordinary programme links preserve AI supervision and never open a different programme', () => {
  const first = { admission: { programId: 'first', status: 'SUPERVISOR_ASSIGNED', supervisionMode: 'AI' } }
  const second = { admission: { ...first.admission, programId: 'second' } }
  const location = { pathname: '/dashboard/program/first', search: '?tab=supervision' }
  expect(supervisionRows([second, first], location)).toEqual([first])
  expect(supervisionRows([second], location)).toEqual([])
  expect(supervisionRows([second, first], { ...location, pathname: '/dashboard' })).toEqual([second, first])
})

test('visitor can type without microphone or speech controls, sign-in alone cannot grant live speech', () => {
  const guest = render('reception', undefined, null);
  expect(guest).toContain('سؤال للدليل');
  expect(guest).not.toContain('المحادثة الصوتية الحيّة');
  expect(guest).not.toContain('إملاء السؤال');
  expect(guest).not.toContain('استمع للرد');
  expect(render('reception')).not.toContain('بدء المحادثة الصوتية');
  expect(render('reception')).toContain('المحادثة الصوتية الحيّة');
});

test('suggested questions render as actions, not a prewritten answer', () => {
  const question = 'هل توجد منح أو إعفاءات؟'
  const html = renderToStaticMarkup(createElement(CampusDesk, {
    desk: 'finance-scholarships', data: { name: null, programs: [], cards: [] },
    initialQuestion: question, questions: [question], canWalk: false, move: () => {},
  }))
  expect(html).toContain('أسئلة مقترحة')
  expect(html).toContain(question)
  expect(html).not.toContain('مسار معاينة')
  expect(html).not.toContain('تعذّر التحقق')
})

test('finance cards distinguish an empty verified list from an incomplete source', () => {
  const view = (grantStatus?: 'verified' | 'unverified', scoped = false) =>
    renderToStaticMarkup(createElement(CampusDesk, {
      desk: 'finance-scholarships', program: scoped ? p : undefined,
      data: { name: null, programs: scoped ? [p] : [], cards: [], grantStatus },
      canWalk: false, move: () => {},
    }));
  expect(view('verified')).toContain('لا تظهر منح عامة متاحة حاليًا');
  expect(view('verified', true)).toContain('لا تظهر منح متاحة لبرنامج «Course» حاليًا');
  expect(view('unverified')).toContain('تعذّر التحقق من كل المنح');
  expect(view('unverified')).not.toContain('لا تظهر منح');
  expect(view()).not.toContain('لا تظهر منح');
});

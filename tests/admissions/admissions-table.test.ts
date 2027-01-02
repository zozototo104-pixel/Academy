import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { admissionResultsKey, canChooseAdmissionResult } from '../../src/lib/admin-admission-list-selection'

const adminView = readFileSync('src/components/aact/AdminView.tsx', 'utf8')
const count = (needle: string) => adminView.split(needle).length - 1

// حراس تنظيم عرض قائمة الالتحاق الدراسي: جدول خفيف + تفصيل عند الضغط.
// التعديل عرض فقط — هذه الاختبارات تحرس أن سطح البيانات والأفعال والبحث والفلتر لم يتغيّر.
describe('admissions list table (presentation-only reorganization)', () => {
  test('renders a real table with the eight light columns for study admissions', () => {
    expect(adminView).toContain('<table')
    for (const header of ['الاسم', 'المرجع', 'البرنامج', 'الحالة', 'البلد', 'تاريخ التقديم', 'مستندات ناقصة', 'التواصل']) {
      expect(adminView).toContain(`>${header}</th>`)
    }
    // الصفوف تأتي من نفس مصدر اليوم وبنفس الترتيب.
    expect(adminView).toContain('pagedAdmissionRows.map((a) => {')
    expect(adminView).toContain("new Date(a.createdAt).toLocaleDateString('ar-EG')")
    expect(adminView).toContain('STATUS_BADGE[a.status]')
    expect(adminView).toContain('STATUS_LABEL[a.status]')
  })

  test('clicking the student name opens the detail; back returns to the table', () => {
    expect(adminView).toContain('useState<{ id: string | null; revision: number; recoverySelected: boolean }>({ id: null, revision: 0, recoverySelected: false })')
    expect(adminView).toContain('const selectedAdmissionId = admissionSelection.id')
    expect(adminView).toContain('setAdmissionSelection(previous => ({ id, revision: previous.revision + 1, recoverySelected: true }))')
    expect(adminView).toContain('onClick={() => selectAdmissionFromCurrentResults(a.id)}')
    expect(adminView).toContain('عودة إلى القائمة')
    expect(adminView).toContain('onClick={() => setSelectedAdmissionId(null)}')
    // التفصيل يُبنى فقط من طلب كامل موجود ضمن المحمّل حاليًا.
    expect(adminView).toContain('admissions.find((x) => x.id === selectedAdmissionId)')
    expect(adminView).toContain('{renderAdmissionCard(selectedAdmission)}')
  })

  test('service-requests branch renders cards only — no table there, anchor intact', () => {
    const servicesStart = adminView.indexOf("activeTab === 'service-requests' ? (")
    const detailStart = adminView.indexOf(') : selectedAdmission ? (', servicesStart)
    expect(servicesStart).toBeGreaterThan(-1)
    expect(detailStart).toBeGreaterThan(servicesStart)
    const servicesBranch = adminView.slice(servicesStart, detailStart)
    expect(servicesBranch).toContain('pagedAdmissionRows.map((a) => renderAdmissionCard(a))')
    expect(servicesBranch).not.toContain('<table')
    // مرساة البطاقة كما هي — روابط التمييز والتمرير تعتمد عليها.
    expect(adminView).toContain('id={`admission-${a.id}`}')
  })

  test('the application card was moved, not rewritten: core actions and endpoints intact', () => {
    expect(adminView).toContain('const renderAdmissionCard = (a: AdmissionApp) => {')
    expect(count('setAdmissionStatus')).toBe(11) // +1: زر «إعادة للمراجعة» على البطاقات المرفوضة
    expect(count('editAdmissionEnglishName')).toBe(2)
    expect(count('setReplacementFormOpen')).toBe(4)
    expect(adminView).toContain('تعديل اسم الشهادة الإنجليزي')
    expect(adminView).toContain('إصدار الشهادة الدراسية')
    expect(adminView).toContain('/api/admissions/docs/')
    // Pin every existing endpoint and method. The additional call is solely
    // a read-only reconciliation of the official record after an uncertain
    // decision response; it must not add or retry a mutation.
    const admissionCalls = [...adminView.matchAll(/(['`])(\/api\/admin\/admissions[^'`\r\n]*)\1(?:,\s*\{\s*method:\s*'([A-Z]+)'|,\s*\{\s*retry:\s*false\s*\}\s*\)|\))/g)]
      .map(match => [match[3] || 'GET', match[2]])
    expect(admissionCalls).toHaveLength(count('/api/admin/admissions'))
    expect(admissionCalls).toEqual([
      ['GET', '/api/admin/admissions?${params.toString()}'], // list
      ['PATCH', '/api/admin/admissions'], // English name
      ['PATCH', '/api/admin/admissions'], // explicit decision
      ['GET', '/api/admin/admissions?${params.toString()}'], // reconciliation
      ['PATCH', '/api/admin/admissions'], // document replacement
      ['GET', '/api/admin/admissions?page=1&pageSize=100&status=ACTIVE&kind=${kind}'], // bulk candidates
      ['PATCH', '/api/admin/admissions'], // bulk document replacement
      ['PATCH', '/api/admin/admissions'], // assign supervisor
      ['POST', '/api/admin/admissions/ai-review'],
    ])
    expect(adminView).toContain('`/api/admin/admissions?${params.toString()}`')
    expect(adminView).toContain("method: 'PATCH', retry: false, body: JSON.stringify({ id, status, expectedStatus })")
    expect(adminView).toContain('`/api/admin/admissions?${params.toString()}`, { retry: false })')
  })

  test('search, filter and pager surface is untouched', () => {
    expect(adminView).toContain('search={admissionSearch}')
    expect(adminView).toContain('if (admissionSearch.trim()) params.set(')
    expect(adminView).toContain('status={admissionStatusFilter}')
    expect(adminView).toContain('status: admissionStatusFilter, kind')
    expect(count('AdminPager')).toBe(5)
    expect(adminView).toContain('ابحث في طلبات الالتحاق بالاسم أو الكود أو البرنامج...')
    expect(adminView).toContain('<AdminPager page={currentAdmissionPage} pageSize={admissionPageSize} total={admissionTotal}')
  })

  test('deep link opens the detail only for a fully loaded application', () => {
    expect(adminView).toContain('setSelectedAdmissionId(fullLinked?.id ?? null)')
    // مرجع جزئي: يُمسح أي اختيار سابق ويظهر الجدول — لا تبقى تفاصيل طالب آخر، ولا يُفتح من المرجع وحده.
    expect(adminView).not.toContain('if (fullLinked) setSelectedAdmissionId(fullLinked.id)')
    expect(adminView).not.toContain('setSelectedAdmissionId(linked.id)')
    expect(adminView).not.toContain('setSelectedAdmissionId(student.latestAdmission')
    // صف الطالب نفسه لم يعد قابلاً للضغط (الضغط على الاسم كان ينقل للتبويب دون قصد)؛
    // بقي التعريف + زرا «فتح الطلب» و«استبدال مرفقات» الصريحان فقط.
    expect(count('openStudentAdmission')).toBe(3)
    // والاختيار ينتهي فعليًا إذا خرج الطلب المفتوح من البيانات المحمّلة (بحث/فلتر/صفحة) —
    // لا انبعاث للتفاصيل عند عودته للنتائج (درس مراجعة المرحلة الثانية، مطبّق هنا أيضًا).
    expect(adminView).toContain('if (selectedAdmissionId && !admissionResultsPending && !selectedAdmission) setSelectedAdmissionId(null)')
  })

  test('table rows carry the admission anchor so auto-scroll works in table mode', () => {
    const rowStart = adminView.indexOf('<tr key={a.id}')
    expect(rowStart).toBeGreaterThan(-1)
    expect(adminView.slice(rowStart, rowStart + 200)).toContain('id={`admission-${a.id}`}')
    // المرساة موجودة مرتين فقط: بطاقة الطلب وصف الجدول.
    expect(count('id={`admission-${a.id}`}')).toBe(2)
  })

  test('highlight stays visible in table mode', () => {
    expect(adminView).toContain("highlightAdmissionId === a.id ? 'bg-[#f7edd0]/70' : ''")
    expect(adminView).toContain('scrollIntoView')
  })
})


describe('admission picker results are bound to the exact request intent', () => {
  const base = { userId: 'qa-admin', kind: 'STUDY' as const, search: 'أ', status: 'ACTIVE', page: 1, pageSize: 10, refresh: 0, revision: 1 }

  test('old row disabled immediately on text change, even before the 250ms debounce or re-render', () => {
    const aKey = admissionResultsKey(base)
    expect(canChooseAdmissionResult(aKey, aKey, false, 1, 1)).toBe(true)
    // The input handler increments the ref synchronously, before React
    // commits the new query/rows. Old event closures are now false.
    expect(canChooseAdmissionResult(aKey, aKey, false, 1, 2)).toBe(false)
    const bKey = admissionResultsKey({ ...base, search: 'ب', revision: 2 })
    expect(canChooseAdmissionResult(aKey, bKey, false, 2, 2)).toBe(false)
    expect(canChooseAdmissionResult(bKey, bKey, true, 2, 2)).toBe(false)
    expect(canChooseAdmissionResult(bKey, bKey, false, 2, 2)).toBe(true)
  })

  test('late response A, A->B->A, account, status, page and kind mismatch never unlock stale choices', () => {
    const aKey = admissionResultsKey(base)
    const bKey = admissionResultsKey({ ...base, search: 'ب', revision: 2 })
    const newA = admissionResultsKey({ ...base, revision: 3 })
    expect(canChooseAdmissionResult(aKey, bKey, false, 2, 2)).toBe(false)
    expect(canChooseAdmissionResult(aKey, newA, false, 3, 3)).toBe(false)
    for (const changed of [
      { ...base, userId: 'other-admin' },
      { ...base, kind: 'SERVICE' as const },
      { ...base, status: 'ALL' },
      { ...base, page: 2 },
      { ...base, pageSize: 25 },
      { ...base, refresh: 1 },
    ]) expect(canChooseAdmissionResult(aKey, admissionResultsKey(changed), false, 1, 1)).toBe(false)
    expect(canChooseAdmissionResult(newA, newA, false, 3, 3)).toBe(true)
  })

  test('the real view invalidates before setters, discards late results, gates rows and recovery; no automatic selection', () => {
    expect(adminView).toContain('const revision = ++admissionQueryRevisionRef.current')
    expect(adminView).toContain('invalidateAdmissionResults(); setSelectedAdmissionId(null); setAdmissionSearch(v)')
    expect(adminView).toContain('invalidateAdmissionResults(); setSelectedAdmissionId(null); setAdmissionStatusFilter(v)')
    expect(adminView).toContain('invalidateAdmissionResults(); setSelectedAdmissionId(null); setAdmissionPageSize(v)')
    expect(adminView).toContain('invalidateAdmissionResults(); setSelectedAdmissionId(null); setAdmissionPage(page)')
    expect(adminView).toContain('const isCurrentRequest = () => !cancelled && admissionQueryRevisionRef.current === requestRevision')
    expect(adminView).toContain('if (!isCurrentRequest()) return')
    expect(adminView).toContain('setAdmissionsLoadedKey(requestKey)')
    expect(adminView).toContain('const admissionResultsPending = admissionsLoading || admissionsLoadedKey !== admissionRequestedKey')
    expect(adminView).toContain('{admissionResultsPending ? (')
    expect(adminView).toContain('selection={!admissionResultsPending && admissionSelection.recoverySelected')
    expect(adminView).toContain('recoverySelected: false')
    expect(adminView).toContain('recoverySelected: true')
    expect(adminView).toContain('admissionQueryRevision, admissionQueryRevisionRef.current')
    expect(adminView).toContain('disabled={admissionResultsPending} onClick={() => selectAdmissionFromCurrentResults(a.id)}')
  })
})

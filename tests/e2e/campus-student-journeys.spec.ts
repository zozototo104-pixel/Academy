import { expect, test, type Page } from '@playwright/test'

function assertLoopback(baseURL?: string) {
  const host = baseURL ? new URL(baseURL).hostname : ''
  if (!['localhost', '127.0.0.1'].includes(host)) throw new Error('Loopback only')
}

const VIEWPORTS = [
  { name: 'desktop', width: 1366, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const

async function disableWebGL(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'WebGL2RenderingContext', { value: undefined })
    const get = HTMLCanvasElement.prototype.getContext
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      value: function (type: string, ...args: unknown[]) {
        return type.startsWith('webgl') ? null : Reflect.apply(get, this, [type, ...args])
      },
    })
  })
}

async function openSecondFloorHall(page: Page, hallPattern: RegExp) {
  await page.goto('/campus#directory')
  await page.getByRole('button', { name: 'خريطة المقر والقاعات' }).click()
  const map = page.locator('#campus-map')
  await expect(map).toBeVisible()
  await map.getByRole('button', { name: 'الثاني · الأنشطة' }).click()
  await map.getByRole('button', { name: hallPattern }).first().click()
  await map.getByRole('button', { name: 'انتقل الآن' }).click()
}

const localJourney = process.env.BROWSER_JOURNEY_LOCAL === '1' && process.env.E2E_BASE_URL === 'https://127.0.0.1:3443'

for (const vp of VIEWPORTS) {
  test.describe(`Campus Student Journeys (${vp.name} ${vp.width}x${vp.height})`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height }, ignoreHTTPSErrors: localJourney })

    test('Journey 1: human lecture schedule enters board directly, separates join failure/reconnect from attendance, and blocks waiting cohort student', async ({ page, baseURL }) => {
      assertLoopback(baseURL)
      const origin = new URL(baseURL!).origin
      await disableWebGL(page)

      const now = Date.now()
      const startsAt = new Date(now - 5 * 60_000).toISOString()
      const endsAt = new Date(now + 55 * 60_000).toISOString()

      await page.route('**/*', async (route) => {
        const req = route.request()
        const url = new URL(req.url())
        if (url.origin !== origin) return route.abort()

        if (url.pathname === '/api/auth/me') {
          return route.fulfill({ json: { user: { id: 'stu-human', role: 'STUDENT', name: 'طالب بشري' } } })
        }
        if (url.pathname === '/api/campus/context') {
          return route.fulfill({
            headers: { 'X-Campus-Viewer': JSON.stringify(['stu-human', 'STUDENT']) },
            json: {
              name: 'طالب بشري',
              role: 'STUDENT',
              admin: false,
              programs: [{
                id: 'prog-human',
                title: 'دبلوم القيادة البشرية',
                studyMode: 'HUMAN_LECTURER',
                state: 'active',
                lectures: true,
                study: true,
                humanSupervisor: true,
                supervisor: 'د. سامي',
                applicantOnly: false,
              }],
              cards: [{
                desk: 'lecturer',
                programId: 'prog-human',
                sessionId: 'lec-live-1',
                startsAt,
                endsAt,
                title: 'المحاضرة المباشرة الأولى',
                detail: 'د. سامي · مباشر الآن',
                label: 'فتح المحاضرات',
                href: '/campus/lectures/prog-human?view=meetings',
              }],
            },
          })
        }
        if (url.pathname === '/api/campus/today') {
          return route.fulfill({ json: { accountId: 'stu-human', checkedAt: new Date().toISOString(), tasks: [] } })
        }
        if (url.pathname === '/api/campus/hub') {
          return route.fulfill({ json: { profiles: {}, news: {}, totals: {}, tickets: [], month: '2026-12' } })
        }
        if (url.pathname === '/api/campus/office') {
          return route.fulfill({ json: { me: 'stu-human', staff: false, mode: 'available', cards: [], counts: {} } })
        }
        if (url.pathname === '/api/campus/presence') {
          return route.fulfill({ json: { ok: true, places: [], floors: [0, 0, 0] } })
        }
        if (url.pathname === '/api/campus/board') {
          if (req.method() === 'GET' && !url.searchParams.get('id')) {
            return route.fulfill({
              json: {
                sessions: [{
                  id: 'lec-live-1',
                  returnKey: 'rk-1',
                  title: 'المحاضرة المباشرة الأولى',
                  program: 'دبلوم القيادة البشرية',
                  programId: 'prog-human',
                  lecturer: 'د. سامي',
                  count: 1,
                  startsAt,
                  endsAt,
                  open: true,
                  live: true,
                }],
              },
            })
          }
          if (req.method() === 'POST') {
            return route.fulfill({
              json: {
                returnKey: 'rk-1',
                manager: false,
                early: false,
                live: true,
                join: 'embedded',
                title: 'المحاضرة المباشرة الأولى',
                attendance: null,
                people: [{ seat: 1, mine: false, teacher: true, signal: '', zoom: false }, { seat: 2, mine: true, teacher: false, signal: '', zoom: false }],
                board: { text: 'أهلاً بكم في شريحة المحاضرة الأولى', ink: [] },
                hands: [],
                raised: false,
              },
            })
          }
        }
        if (url.pathname === '/lecture-room/lec-live-1') {
          return route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><html dir="rtl" lang="ar"><body><p id="mock-zoom">Zoom Mock</p><script>
              window.addEventListener('message', function(e) {
                if (e.data && e.data.type === 'campus-start') {
                  window.parent.postMessage({ type: 'campus-zoom', id: 'lec-live-1', connected: false, state: 'reconnecting' }, window.location.origin);
                  setTimeout(function() {
                    window.parent.postMessage({ type: 'campus-zoom', id: 'lec-live-1', connected: false, state: 'failed' }, window.location.origin);
                  }, 120);
                }
              });
            </script></body></html>`,
          })
        }
        return route.continue()
      })

      await openSecondFloorHall(page, /قاعة المحاضرات/)

      const dialog = page.locator('dialog[data-campus-window="room"]')
      await expect(dialog).toBeVisible()
      await expect(dialog.getByRole('button', { name: 'المحاضرات المنشورة' })).toBeVisible()
      await expect(dialog.getByRole('button', { name: 'المحاضرات الورقية وملفات PDF' })).toBeVisible()

      // Official schedule button enters the lecture room directly inside Hall
      const enterFromSchedule = dialog.getByRole('button', { name: 'ادخل قاعة هذا اللقاء' })
      await expect(enterFromSchedule).toBeVisible()
      await enterFromSchedule.click()

      // Seat presence never records official attendance
      await expect(dialog.getByText('المقعد لا يسجّل حضورًا رسميًا')).toBeVisible()
      await expect(dialog.getByText('أهلاً بكم في شريحة المحاضرة الأولى')).toBeVisible()

      // Start embedded Zoom -> verify failure is separated from attendance
      await dialog.getByRole('button', { name: 'بدء المشاركة عبر Zoom' }).click()
      await expect(dialog.getByText('تعذّر الاتصال بـ Zoom. فشل الدخول لا يسجّل حضورًا رسميًا.')).toBeVisible()
    })

    test('Journey 2: self-study student opens Study Hall, books, unit reader, and recovers progress + refreshes campus tasks on lost POST response', async ({ page, baseURL }) => {
      assertLoopback(baseURL)
      const origin = new URL(baseURL!).origin
      await disableWebGL(page)

      let unitCompleted = false
      let progressPostCount = 0
      let todayFetchCount = 0

      await page.route('**/*', async (route) => {
        const req = route.request()
        const url = new URL(req.url())
        if (url.origin !== origin) return route.abort()

        if (url.pathname === '/api/auth/me') {
          return route.fulfill({ json: { user: { id: 'stu-self', role: 'STUDENT', name: 'طالب ذاتي' } } })
        }
        if (url.pathname === '/api/campus/context') {
          return route.fulfill({
            headers: { 'X-Campus-Viewer': JSON.stringify(['stu-self', 'STUDENT']) },
            json: {
              name: 'طالب ذاتي',
              role: 'STUDENT',
              admin: false,
              programs: [{
                id: 'prog-self',
                title: 'دبلوم الذكاء الذاتي',
                studyMode: 'AI_SELF_STUDY',
                state: 'active',
                lectures: false,
                study: true,
                humanSupervisor: false,
                applicantOnly: false,
              }],
              cards: [],
            },
          })
        }
        if (url.pathname === '/api/campus/today') {
          todayFetchCount++
          return route.fulfill({
            json: {
              accountId: 'stu-self',
              checkedAt: new Date().toISOString(),
              tasks: unitCompleted ? [] : [{
                kind: 'reading',
                scope: 'program',
                programId: 'prog-self',
                programName: 'دبلوم الذكاء الذاتي',
                title: 'الوحدة الأولى',
                dueAt: new Date(Date.now() + 6 * 3600_000).toISOString(),
                resourceId: 'unit-1',
              }],
            },
          })
        }
        if (url.pathname === '/api/campus/hub') {
          return route.fulfill({ json: { profiles: {}, news: {}, totals: {}, tickets: [], month: '2026-12' } })
        }
        if (url.pathname === '/api/campus/office') {
          return route.fulfill({ json: { me: 'stu-self', staff: false, mode: 'available', cards: [], counts: {} } })
        }
        if (url.pathname === '/api/campus/study') {
          return route.fulfill({ json: { total: 1, groups: [{ kind: 'unit', label: 'قراءة', count: 1 }], people: [] } })
        }
        if (url.pathname === '/api/campus/study/plan') {
          return route.fulfill({
            json: {
              title: 'دبلوم الذكاء الذاتي',
              progress: unitCompleted ? 'أنجزت ١ من ١ وحدة' : 'أنجزت ٠ من ١ وحدة',
              reading: [{ title: 'الوحدة الأولى', href: '/unit/unit-1' }],
              unitsHref: '/dashboard/program/prog-self?section=units',
              assignmentsHref: '/dashboard/program/prog-self?section=assignments',
              examsHref: '/dashboard/program/prog-self?section=exams',
              assignments: ['واجب الوحدة الأولى'],
              exams: ['اختبار الوحدة الأولى · متاح'],
              passed: 0,
            },
          })
        }
        if (url.pathname === '/api/unit') {
          return route.fulfill({
            json: {
              program: { id: 'prog-self' },
              unit: { id: 'unit-1', title: 'الوحدة الأولى', content: [{ heading: 'القسم الأول', body: 'محتوى الوحدة الذاتية الكامل.' }] },
              books: [],
            },
          })
        }
        if (url.pathname === '/api/progress') {
          if (req.method() === 'POST') {
            progressPostCount++
            // Simulate server saving unit completion, then network dropping the HTTP response
            unitCompleted = true
            return route.abort('failed')
          }
          return route.fulfill({
            json: {
              program: { id: 'prog-self', titleAr: 'دبلوم الذكاء الذاتي' },
              completedUnits: unitCompleted ? ['unit-1'] : [],
              units: [{ id: 'unit-1', completed: unitCompleted }],
            },
          })
        }
        return route.continue()
      })

      await page.goto('/campus#directory')
      await page.getByRole('button', { name: /قاعة المذاكرة/ }).first().click()

      const dialog = page.locator('dialog[data-campus-window="room"]')
      await expect(dialog).toBeVisible()
      await expect(dialog.getByRole('button', { name: 'كتب البرنامج' })).toBeVisible()
      await expect(dialog.getByRole('button', { name: 'فتح الواجبات' })).toBeVisible()
      await expect(dialog.getByRole('button', { name: 'فتح الامتحانات' })).toBeVisible()
      await expect(dialog.getByText('مهامك هنا · 1')).toBeVisible()

      const todayBefore = todayFetchCount
      await dialog.getByRole('button', { name: /اقرأ الآن · الوحدة الأولى/ }).click()
      await expect(dialog.getByText('محتوى الوحدة الذاتية الكامل.')).toBeVisible()

      await dialog.getByRole('button', { name: 'تسجيل إكمال الوحدة' }).click()
      await expect(dialog.getByText('تبيّن بعد التحقق من السجل الرسمي أن إكمال الوحدة محفوظ بالفعل.')).toBeVisible()
      await expect(dialog.getByRole('button', { name: 'تم تسجيل الإكمال' })).toBeDisabled()
      expect(progressPostCount).toBe(1)

      // Campus tasks refreshed automatically after actual persistence
      await expect.poll(() => todayFetchCount).toBeGreaterThan(todayBefore)
      await expect(dialog.getByText('مهامك هنا · 1')).toHaveCount(0)

      // Return to plan -> updated official progress shown
      await dialog.getByRole('button', { name: 'العودة للخطة' }).click()
      await expect(dialog.getByText('أنجزت ١ من ١ وحدة')).toBeVisible()
    })

    test('Journey 3: supervisor meeting request and campus review ticket display pre/post state and recover lost responses without duplicates', async ({ page, baseURL }) => {
      assertLoopback(baseURL)
      const origin = new URL(baseURL!).origin
      await disableWebGL(page)

      const advisorLineId = 'b'.repeat(64)
      let msgPosts = 0
      const seenKeys: string[] = []
      let savedMessage: { id: string; senderRole: string; content: string; createdAt: string } | null = null
      let hubPosts = 0
      let savedTicket: { id: string; subject: string; status: string; createdAt: string } | null = null

      page.on('dialog', (d) => d.accept())

      await page.route('**/*', async (route) => {
        const req = route.request()
        const url = new URL(req.url())
        if (url.origin !== origin) return route.abort()

        if (url.pathname === '/api/auth/me') {
          return route.fulfill({ json: { user: { id: 'stu-req', role: 'STUDENT', name: 'طالب طلبات' } } })
        }
        if (url.pathname === '/api/campus/context') {
          return route.fulfill({
            headers: { 'X-Campus-Viewer': JSON.stringify(['stu-req', 'STUDENT']) },
            json: {
              name: 'طالب طلبات',
              role: 'STUDENT',
              admin: false,
              programs: [{
                id: 'prog-req',
                title: 'دبلوم المتابعة',
                studyMode: 'HUMAN_LECTURER',
                state: 'active',
                lectures: true,
                study: true,
                humanSupervisor: true,
                supervisor: 'د. سامي',
                applicantOnly: false,
                officeAppointment: {
                  kind: 'موعد إشراف',
                  startsAt: new Date(Date.now() + 2 * 3600_000).toISOString(),
                  detail: 'موعد مؤكد مع د. سامي',
                  href: '/dashboard/program/prog-req?tab=supervision&campusMeeting=1',
                  label: 'فتح الإشراف',
                },
              }],
              cards: [],
            },
          })
        }
        if (url.pathname === '/api/campus/today') {
          return route.fulfill({ json: { accountId: 'stu-req', checkedAt: new Date().toISOString(), tasks: [] } })
        }
        if (url.pathname === '/api/campus/presence') {
          return route.fulfill({ json: { ok: true, places: [], floors: [0, 0, 0] } })
        }
        if (url.pathname === '/api/campus/office') {
          return route.fulfill({
            json: {
              me: 'stu-req',
              staff: false,
              mode: 'available',
              counts: {},
              cards: [{
                id: advisorLineId,
                scope: 'advisor',
                program: 'prog-req',
                name: 'د. سامي',
                title: 'المشرف · دبلوم المتابعة',
                incoming: false,
                mode: 'available',
                state: 'idle',
                position: 0,
                booking: 'confirmed',
                appointment: new Date(Date.now() + 2 * 3600_000).toISOString(),
                changed: '',
              }],
            },
          })
        }
        if (url.pathname === '/api/my/supervision') {
          return route.fulfill({
            json: {
              supervision: [{
                admission: {
                  id: 'adm-req',
                  programId: 'prog-req',
                  status: 'SUPERVISOR_ASSIGNED',
                  supervisionMode: 'HUMAN',
                  supervisor: { id: 'sup-1', name: 'د. سامي' },
                },
                messages: [
                  { id: 'prev-1', senderRole: 'STUDENT', content: 'طلب لقاء إشرافي · موعد سابق', createdAt: new Date(Date.now() - 86_400_000).toISOString() },
                  ...(savedMessage ? [savedMessage] : []),
                ],
              }],
            },
          })
        }
        if (url.pathname === '/api/supervisor/messages') {
          if (req.method() === 'POST') {
            msgPosts++
            const body = req.postDataJSON() as { content: string; requestKey?: string }
            expect(typeof body.requestKey).toBe('string')
            expect(body.requestKey!).toMatch(/^[A-Za-z0-9._:-]{8,128}$/)
            seenKeys.push(body.requestKey!)
            if (msgPosts === 1) {
              // Attempt 1 fails BEFORE save while another window has an identical message under a different key
              return route.abort('failed')
            }
            // Attempt 2 persists server-side under verifiedMessageId, then drops the network response
            savedMessage = { id: 'mtg_' + body.requestKey!, senderRole: 'STUDENT', content: body.content, createdAt: new Date().toISOString() }
            return route.abort('failed')
          }
          const rk = url.searchParams.get('requestKey')
          const verifiedMessageId = rk ? 'mtg_' + rk : undefined
          const matchedMessage = rk && savedMessage && savedMessage.id === verifiedMessageId ? savedMessage : null
          return route.fulfill({
            json: {
              messages: [
                { id: 'prev-1', senderRole: 'STUDENT', content: 'طلب لقاء إشرافي · موعد سابق', createdAt: new Date(Date.now() - 86_400_000).toISOString() },
                // Identical text saved from a SECOND window with a different key must NEVER trigger false recovery
                { id: 'mtg_other_window_key', senderRole: 'STUDENT', content: 'طلب لقاء إشرافي · أرغب بمراجعة التقدم يوم الأحد', createdAt: new Date().toISOString() },
                ...(savedMessage ? [savedMessage] : []),
              ],
              ...(rk ? { verifiedMessageId, matchedMessage } : {}),
            },
          })
        }
        if (url.pathname === '/api/campus/hub') {
          if (req.method() === 'POST') {
            const body = req.postDataJSON() as { action?: string }
            if (body.action === 'ticket') {
              hubPosts++
              // Persist ticket server-side, then drop the network response
              savedTicket = { id: 'TKT-901', subject: 'طلب · قاعة الاجتماعات واللقاءات', status: 'NEW', createdAt: new Date().toISOString() }
              return route.abort('failed')
            }
            return route.fulfill({ json: { ok: true } })
          }
          return route.fulfill({
            json: {
              profiles: {},
              news: {},
              totals: {},
              tickets: savedTicket ? [savedTicket] : [],
              month: '2026-12',
            },
          })
        }
        return route.continue()
      })

      await openSecondFloorHall(page, /الاجتماعات/)

      const dialog = page.locator('dialog[data-campus-window="room"]')
      await expect(dialog).toBeVisible()
      // Schedule opens the unique advisor office directly
      await expect(dialog.getByRole('button', { name: 'فتح مكتب الاجتماعات' })).toBeVisible()

      // Open supervisor meeting request -> verify pre-confirmation official state
      await dialog.getByText('طلب لقاء مع المشرف بالمراسلة · دبلوم المتابعة').click()
      await expect(dialog.getByText('المستلم الرسمي: د. سامي')).toBeVisible()
      await expect(dialog.getByText(/موعد سابق/)).toBeVisible()

      await dialog.locator('textarea[name="content"]').fill('أرغب بمراجعة التقدم يوم الأحد')
      await dialog.getByRole('button', { name: 'مراجعة المستلم وإرسال الطلب' }).click()

      // Attempt 1 failed before save: even though another window has identical text, NO fake success and draft stays intact
      await expect(dialog.getByText(/بقيت مسودتك محفوظة/)).toBeVisible()
      await expect(dialog.locator('textarea[name="content"]')).toHaveValue('أرغب بمراجعة التقدم يوم الأحد')
      await expect(dialog.getByRole('button', { name: 'مراجعة المستلم وإرسال الطلب' })).toBeEnabled()

      // Attempt 2 retries with the EXACT SAME requestKey -> server saves, drops response -> recovered strictly by verifiedMessageId
      await dialog.getByRole('button', { name: 'مراجعة المستلم وإرسال الطلب' }).click()
      await expect(dialog.getByText('وصل طلبك وحُفظ في السجل الرسمي بعد التحقق من المعرّف الرسمي؛ لم يُكرَّر الإرسال.')).toBeVisible()
      await expect(dialog.getByRole('button', { name: 'مراجعة المستلم وإرسال الطلب' })).toBeDisabled()
      expect(msgPosts).toBe(2)
      expect(seenKeys.length).toBe(2)
      expect(seenKeys[1]).toBe(seenKeys[0])

      // Open campus review ticket -> submit -> recover lost response from official GET
      await dialog.locator('details[data-campus-review] summary').click()
      await dialog.locator('details[data-campus-review] textarea[name="message"]').fill('أحتاج مراجعة موعد الاجتماع')
      await dialog.getByRole('button', { name: 'إرسال للإدارة' }).click()

      await expect(dialog.getByText(/تبيّن بعد التحقق من السجل الرسمي أن طلبك محفوظ برقم · TKT-901/)).toBeVisible()
      expect(hubPosts).toBe(1)
    })
  })
}

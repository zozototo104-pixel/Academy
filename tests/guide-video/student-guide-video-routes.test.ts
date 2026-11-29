import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Source-level guards for the student guide video endpoints: the tab must
// never appear for the wrong student, and the video must never be managed
// outside the admin announcements gate. Same pattern as lecture-routes-guard.

const apiRoot = join(import.meta.dir, '../../src/app/api')
const componentsRoot = join(import.meta.dir, '../../src/components/aact')

function readFile(rel: string, root: string = apiRoot): string {
  return readFileSync(join(root, rel), 'utf8')
}

describe('student guide video route guards', () => {
  test('the student route requires an authenticated user', () => {
    const route = readFile('my/guide-video/route.ts')
    expect(route).toContain('requireUser()')
  })

  test('the student route checks an ACTIVE enrollment in the filmed HRM program server-side', () => {
    const route = readFile('my/guide-video/route.ts')
    expect(route).toContain('STUDENT_GUIDE_VIDEO_PROGRAM_ID')
    expect(route).toContain("status: 'ACTIVE'")
    expect(route).toContain('db.enrollment.findFirst')
  })

  test('the student route answers 404 when the student is not eligible or no active guide exists', () => {
    const route = readFile('my/guide-video/route.ts')
    expect(route).toContain('isStudentGuideVideoVisible')
    expect(route.match(/status: 404/g)?.length).toBeGreaterThanOrEqual(2)
  })

  test('the student route never leaks storage keys', () => {
    const route = readFile('my/guide-video/route.ts')
    expect(route).not.toContain('storageKey')
    expect(route).toContain('guideVideoDescriptor')
  })

  test('the admin route is admin-only, validated, and audited', () => {
    const route = readFile('admin/guide-video/route.ts')
    expect(route).toContain('canManageSiteAnnouncements')
    expect(route).toContain('writeStudentGuideVideo')
    expect(route).toContain("audit(auth.user, 'SYSTEM_UPDATE', 'STUDENT_GUIDE_VIDEO'")
    expect(route).toContain('status: 401')
    expect(route).toContain('status: 403')
  })

  test('the shared media delete protects the saved guide video as well as saved announcements', () => {
    const route = readFile('admin/announcements/media/route.ts')
    expect(route).toContain('readStudentGuideVideo')
    expect(route).toContain('guide?.videoUrl?.includes(mediaPath)')
    expect(route).toContain('status: 409')
  })

  test('the admin section reuses the announcements media upload flow (INIT / direct PUT / COMPLETE)', () => {
    const section = readFile('AdminGuideVideoSection.tsx', componentsRoot)
    expect(section).toContain("'/api/admin/announcements/media'")
    expect(section).toContain("action: 'INIT'")
    expect(section).toContain("action: 'COMPLETE'")
    expect(section).toContain("'/api/admin/guide-video'")
    expect(section).toContain('DEFAULT_STUDENT_GUIDE_VIDEO_INTRO')
  })

  test('the student tab renders the intro and the LecturePlayer from the descriptor', () => {
    const tab = readFile('StudentGuideVideoTab.tsx', componentsRoot)
    expect(tab).toContain('guideVideoDescriptor')
    expect(tab).toContain('<LecturePlayer')
    expect(tab).toContain('introText')
  })
})

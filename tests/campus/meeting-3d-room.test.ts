import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as THREE from 'three'
import { MEETING_SEATS, MEETING_SCREEN_CORNERS, projectMeetingScreen } from '../../src/components/campus/campus-scene'
import { isMeetingZoomEligible } from '../../src/components/aact/MeetingInviteView'

const root = join(import.meta.dir, '..', '..')

describe('3D meeting room seats and projected screen bounds', () => {
  for (const aspect of [16 / 9, 1.2]) {
    test(`all 3 seats project the wall screen cleanly inside [0, 1] at aspect ${aspect.toFixed(2)}`, () => {
      const fov = aspect < 1 ? 70 : aspect < 1.4 ? 60 : 52
      const camera = new THREE.PerspectiveCamera(fov, aspect, 0.1, 100)
      const projected = MEETING_SEATS.map((seat) => {
        camera.position.set(seat.eye[0], seat.eye[1], seat.eye[2])
        camera.lookAt(seat.target[0], seat.target[1], seat.target[2])
        const bounds = projectMeetingScreen(camera)
        expect(bounds).not.toBeNull()
        const b = bounds!
        expect(b.left).toBeGreaterThanOrEqual(0)
        expect(b.top).toBeGreaterThanOrEqual(0)
        expect(b.left + b.width).toBeLessThanOrEqual(1.00001)
        expect(b.top + b.height).toBeLessThanOrEqual(1.00001)
        expect(b.width).toBeGreaterThanOrEqual(0.35)
        expect(b.height).toBeGreaterThanOrEqual(0.30)
        return b
      })

      // West, center, and east seats must produce distinct horizontal projections.
      expect(Math.abs(projected[0].left - projected[1].left)).toBeGreaterThan(0.02)
      expect(Math.abs(projected[0].left - projected[2].left)).toBeGreaterThan(0.02)
      expect(Math.abs(projected[1].left - projected[2].left)).toBeGreaterThan(0.05)
    })
  }

  test('screen corners lie in the north wall plane and camera facing away returns null', () => {
    expect(MEETING_SCREEN_CORNERS).toHaveLength(4)
    for (const [x, y, z] of MEETING_SCREEN_CORNERS) {
      expect(z).toBe(-8.72)
      expect(x).toBeGreaterThan(9)
      expect(x).toBeLessThan(15)
      expect(y).toBeGreaterThan(1)
      expect(y).toBeLessThan(3.6)
    }

    const camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.1, 100)
    camera.position.set(12, 1.38, -3.5)
    camera.lookAt(12, 1.38, 10)
    expect(projectMeetingScreen(camera)).toBeNull()
  })
})

describe('Meeting invite Zoom session eligibility', () => {
  const baseMs = Date.UTC(2026, 11, 21, 10, 0, 0)
  const beforeOpen = new Date(baseMs + 5 * 60_000).toISOString()
  const afterOpen = new Date(baseMs - 5 * 60_000).toISOString()

  test('permits Zoom only when FULL, active, and join window is open', () => {
    expect(isMeetingZoomEligible({ level: 'FULL', joinOpen: true, joinOpensAt: '', effectiveStatus: 'ACTIVE' }, baseMs)).toBe(true)
    expect(isMeetingZoomEligible({ level: 'FULL', joinOpen: false, joinOpensAt: afterOpen, effectiveStatus: 'ACTIVE' }, baseMs)).toBe(true)
    expect(isMeetingZoomEligible({ level: 'FULL', joinOpen: false, joinOpensAt: beforeOpen, effectiveStatus: 'ACTIVE' }, baseMs)).toBe(false)
    expect(isMeetingZoomEligible({ level: 'FULL', joinOpen: true, joinOpensAt: afterOpen, effectiveStatus: 'ENDED' }, baseMs)).toBe(false)
    expect(isMeetingZoomEligible({ level: 'FULL', joinOpen: true, joinOpensAt: afterOpen, effectiveStatus: 'CANCELLED' }, baseMs)).toBe(false)
    expect(isMeetingZoomEligible({ level: 'NONE', joinOpen: true, joinOpensAt: afterOpen, effectiveStatus: 'ACTIVE' }, baseMs)).toBe(false)
    expect(isMeetingZoomEligible({ level: 'TEASER', joinOpen: true, joinOpensAt: afterOpen, effectiveStatus: 'ACTIVE' }, baseMs)).toBe(false)
    expect(isMeetingZoomEligible(null, baseMs)).toBe(false)
  })
})

describe('Source reliability invariants for meeting room, characters, and Zoom lifecycle', () => {
  const scene = readFileSync(join(root, 'src/components/campus/campus-scene.ts'), 'utf8')
  const invite = readFileSync(join(root, 'src/components/aact/MeetingInviteView.tsx'), 'utf8')

  test('scene guards duplicate character attachment, enforces retry cap, publishes degraded state, and skips idle seated renders', () => {
    expect(scene).toContain('const attachingFigures = new WeakMap<Figure, Promise<void>>();')
    expect(scene).toContain('if (disposed || !gltf || figure.mixer) return;')
    expect(scene).toContain('const exhaustedModels = new Set<string>();')
    expect(scene).toContain('exhaustedModels.add(name);')
    expect(scene).toContain('if (disposed || exhaustedModels.has(CAMPUS_STAFF_MODEL))')
    expect(scene).toContain('canvas.dataset.staff = !anyStaffMissing')
    expect(scene).toContain('canvas.dataset.degradedAssets = assetFailures.join(",");')
    expect(scene).toContain('assetFailures = recordAssetFailure(assetFailures, `${model}.glb`);')
    expect(scene).toContain('if (file && assetFailures.includes(file)) {')
    expect(scene).toContain('if (drawReady) publishDegraded();')
    expect(scene).toContain('const markMeetingDirty = (frames = 4) => { meetingSeatFrames = Math.max(meetingSeatFrames, frames); };')
    expect(scene).toContain('if (meetingSeatFrames <= 0) return;')
    expect(scene).not.toMatch(/fetch\(|\/api\/|prisma|getSession|openai|gemini/i)
  })

  test('MeetingInviteView serializes Zoom teardown and cleans up when eligibility drops', () => {
    expect(invite).toContain('createMeetingComponentZoomRunner')
    expect(invite).toContain('const cleanup = runner.cancel()')
    expect(invite).toContain('zoomCleanupRef.current = cleanup')
    expect(invite).toContain('const zoomSessionEligible = isMeetingZoomEligible(data, nowMs)')
    expect(invite).toContain('if (zoomSessionEligible && joinWindowOpenNow) return')
    expect(invite).toContain('nowMs < endsAtMs')
    expect(invite).not.toContain('const leaveOnce = () => {')
  })
})

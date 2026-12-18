import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { upperSolid } from '../../src/components/campus/campus-data'

const source = (file: string) => readFileSync(join(import.meta.dir, '../../src', file), 'utf8')

test('both header layouts and both dashboards enter the campus without preloading WebGL', () => {
  expect(source('components/aact/Shell.tsx').match(/NEXT_PUBLIC_CAMPUS_LISTED === 'true' && <a/g)).toHaveLength(2)
  expect(source('components/aact/DashboardView.tsx')).toContain("NEXT_PUBLIC_CAMPUS_LISTED === 'true' && <a")
  expect(source('components/aact/Shell.tsx').match(/href="\/campus"/g)).toHaveLength(2)
  for (const [page, origin] of [['DashboardView', 'student'], ['AdminView', 'admin']]) {
    expect(source('components/aact/' + page + '.tsx')).toContain('href="/campus?from=' + origin + '"')
  }
  expect(source('app/campus/page.tsx')).toContain('from === "admin" ? "/admin" : from === "student" ? "/dashboard" : "/"')
  expect(source('components/campus/CampusPreview.tsx').match(/href=\{exitHref\}/g)).toHaveLength(2)
})

test('library logo is supported by the rotated reading table, clear of the corridor', () => {
  const scene = source('components/campus/campus-scene.ts')
  const placement = scene.match(/addBrandLamp\(shelves, ([.\d]+), ([.\d]+), ([.\d]+)\)/)
  const offset = scene.match(/shelves.position.set\(([-.\d]+), 0, ([-.\d]+)\)/)
  expect(scene).toContain('shelves.rotation.y = -Math.PI/2')
  expect(placement).not.toBeNull()
  expect(offset).not.toBeNull()
  const table = upperSolid.find(s => s.id === 'library-table')!
  const x = Number(offset![1]) - Number(placement![3])
  const z = Number(offset![2]) + Number(placement![1])
  expect(Math.abs(x - table.x) + .135).toBeLessThan(table.w / 2)
  expect(Math.abs(z - table.z) + .135).toBeLessThan(table.d / 2)
  expect(Number(placement![2])).toBeCloseTo(.87 + .08 / 2)
  expect(scene).not.toContain('orb.position.y =')
})

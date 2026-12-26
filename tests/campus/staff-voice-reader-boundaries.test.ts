import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
const source = (name: string) => readFileSync('src/components/campus/' + name + '.tsx', 'utf8')
test('local staff voice and reader keep the official path; external Live is server-verified', () => {
  const call = source('CampusCall')
  expect(call).toContain('await currentAsk.current(text)')
  expect(call).toContain('if (!local) return stop(')
  expect(call).not.toContain('local ?? new Speech()')
  expect(source('CampusDesk')).toMatch(/<CampusCall[^\n]+allowLive=\{allowLive\}[^\n]+ask=\{text=>ask\(text,true\)\}/)
  expect(source('CampusPass')).toContain('children(state.geminiLive === true)')
  expect(call).toContain('campusGeminiLiveEnabled(deskLiveEnabled)')
  expect(call).toContain('للسجل الخاص أستخدم المحادثة المكتوبة')
  const reader = source('CampusReader')
  expect(reader).toContain('ابحث حرفيًا في نص المادة')
  expect(reader).toContain('activeSearch.current?.abort()')
  expect(reader).toContain('activeSearch.current===controller&&!controller.signal.aborted')
  expect(reader).not.toContain('اسأل أمين المكتبة عن موضوع من النص')
})

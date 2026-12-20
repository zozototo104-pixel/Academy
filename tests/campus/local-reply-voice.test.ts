import { expect, test } from 'bun:test'
import { campusLocalArabicVoice, speakCampusReply } from '../../src/components/campus/campus-tts'

function voice(lang: string, localService: boolean) {
  return { lang, localService } as SpeechSynthesisVoice
}

test('a remote Arabic voice or a local non-Arabic voice cannot read a campus reply', () => {
  const synth = {
    getVoices: () => [voice('ar-SA', false), voice('en-US', true)],
    speak: () => { throw new Error('Private reply must not be spoken') },
  } as unknown as SpeechSynthesis
  let resumed = false
  expect(speakCampusReply(synth, 'رد حساب تجريبي', 1, () => { resumed = true })).toBeNull()
  expect(resumed).toBe(false)
})

test('uses only a browser-reported local Arabic voice', () => {
  const local = voice('ar-EG', true)
  const synth = { getVoices: () => [voice('ar-SA', false), local] } as unknown as SpeechSynthesis
  expect(campusLocalArabicVoice(synth)).toBe(local)
})

test('a missing voice inventory fails closed', () => {
  const synth = { getVoices: () => { throw new Error('Unavailable') } } as unknown as SpeechSynthesis
  expect(campusLocalArabicVoice(synth)).toBeUndefined()
})

import { describe, expect, test } from 'bun:test'
import {
  DEFAULT_GEMINI_TTS_MODEL, geminiAudioPartsToWav, geminiTtsTranscript, pcmToWav,
} from '../../src/lib/gemini-tts-audio'

const part = (bytes: Buffer, mimeType?: string) => ({ inlineData: { data: bytes.toString('base64'), mimeType } })

describe('Gemini read-aloud audio', () => {
  const pcm = Buffer.from([0xe8, 3, 0x18, 0xfc]) // 1000, -1000
  const wav = pcmToWav(pcm, 24000)

  test('modern model receives only the transcript; a legacy override keeps its prior prompt', () => {
    const text = 'هذا اختبار للصوت في الأكاديمية.'
    expect(geminiTtsTranscript(DEFAULT_GEMINI_TTS_MODEL, text)).toBe(text)
    expect(geminiTtsTranscript('gemini-3.8-flash-tts', text)).toBe(text)
    expect(geminiTtsTranscript('gemini-2.5-flash-preview-tts', text)).toMatch(/^اقرأ.*\nهذا/)
  })

  test('returns the complete provider WAV exactly, never applying PCM gain or a second header', () => {
    expect(geminiAudioPartsToWav([part(wav, 'audio/wav')])).toEqual(wav)
    expect(geminiAudioPartsToWav([part(wav)])).toEqual(wav)
  })

  test('keeps legacy PCM gain and framing, including a provider-specified sample rate', () => {
    const output = geminiAudioPartsToWav([
      part(pcm.subarray(0, 2), 'audio/L16;codec=pcm;rate=24000'),
      part(pcm.subarray(2), 'audio/L16;codec=pcm;rate=24000'),
    ])
    expect(output.readInt16LE(44)).toBe(1850)
    expect(output.readInt16LE(46)).toBe(-1850)
    expect(output.readUInt32LE(40)).toBe(4)
    expect(geminiAudioPartsToWav([part(pcm, 'audio/l16;rate=16000')]).readUInt32LE(24)).toBe(16000)
  })

  test('rejects truncated and concatenated WAV, empty audio, and an unsupported encoding', () => {
    expect(() => geminiAudioPartsToWav([part(wav.subarray(0, -1), 'audio/wav')])).toThrow('INVALID_WAV')
    expect(() => geminiAudioPartsToWav([part(wav), part(wav)])).toThrow('MULTIPLE_WAV_PARTS')
    expect(() => geminiAudioPartsToWav([])).toThrow('EMPTY')
    expect(() => geminiAudioPartsToWav([part(pcm, 'audio/mp3')])).toThrow('UNSUPPORTED_AUDIO')
  })
})

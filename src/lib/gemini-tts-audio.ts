// Only the read-aloud adapter uses this default; text and Live have their own model policies.
export const DEFAULT_GEMINI_TTS_MODEL = 'gemini-3.8-flash-lite-tts'

export function geminiTtsTranscript(model: string, text: string): string {
  // Gemini 3.8 reads the transcript verbatim. Do not put style directions in it.
  if (/^gemini-3\.8-(?:flash-lite|flash)-tts(?:[.-]|$)/i.test(model)) return text
  return `اقرأ بصوت أستاذ جامعي طبيعي ودافئ، بسرعة أعلى قليلاً وبدون إطالة أو توقفات كثيرة:\n${text}`
}

export function pcmToWav(pcm: Buffer, sampleRate = 24000, channels = 1, bitsPerSample = 16): Buffer {
  const header = Buffer.alloc(44)
  const byteRate = (sampleRate * channels * bitsPerSample) / 8
  const blockAlign = (channels * bitsPerSample) / 8
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(byteRate, 28)
  header.writeUInt16LE(blockAlign, 32)
  header.writeUInt16LE(bitsPerSample, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

function amplifyPcm16(pcm: Buffer, gain = 1.8): Buffer {
  const out = Buffer.from(pcm)
  for (let i = 0; i + 1 < out.length; i += 2) {
    const sample = out.readInt16LE(i)
    const boosted = Math.max(-32768, Math.min(32767, Math.round(sample * gain)))
    out.writeInt16LE(boosted, i)
  }
  return out
}

type AudioPart = { inlineData?: { data?: string; mimeType?: string } }

function isWave(audio: Buffer): boolean {
  return audio.length >= 12 && audio.toString('ascii', 0, 4) === 'RIFF' && audio.toString('ascii', 8, 12) === 'WAVE'
}

function validateWave(audio: Buffer): void {
  if (!isWave(audio) || audio.readUInt32LE(4) + 8 !== audio.length) {
    throw new Error('GEMINI_TTS_INVALID_WAV')
  }
  let hasFormat = false
  let hasAudio = false
  let offset = 12
  while (offset + 8 <= audio.length) {
    const type = audio.toString('ascii', offset, offset + 4)
    const size = audio.readUInt32LE(offset + 4)
    const next = offset + 8 + size + (size % 2)
    if (next > audio.length) throw new Error('GEMINI_TTS_INVALID_WAV')
    if (type === 'fmt ' && size >= 16) hasFormat = true
    if (type === 'data' && size > 0) hasAudio = true
    offset = next
  }
  if (!hasFormat || !hasAudio || offset !== audio.length) throw new Error('GEMINI_TTS_INVALID_WAV')
}

export function geminiAudioPartsToWav(parts: AudioPart[]): Buffer {
  const blobs = parts.flatMap(({ inlineData }) => inlineData?.data ? [{
    bytes: Buffer.from(inlineData.data, 'base64'),
    mime: inlineData.mimeType?.trim().toLowerCase() || '',
  }] : [])
  if (!blobs.length || blobs.some(({ bytes }) => !bytes.length)) throw new Error('GEMINI_TTS_EMPTY')

  const wave = blobs.find(({ bytes, mime }) =>
    bytes.toString('ascii', 0, 4) === 'RIFF' || /^audio\/(?:wav|wave|x-wav)(?:;|$)/.test(mime))
  if (wave) {
    // The unary model returns one complete WAV. Separate WAV files cannot be byte-concatenated.
    if (blobs.length !== 1) throw new Error('GEMINI_TTS_MULTIPLE_WAV_PARTS')
    validateWave(wave.bytes)
    return wave.bytes
  }

  let sampleRate: number | undefined
  for (const { bytes, mime } of blobs) {
    if ((mime && !/^audio\/(?:l16|pcm)(?:;|$)/.test(mime)) || bytes.length % 2 !== 0) {
      throw new Error('GEMINI_TTS_UNSUPPORTED_AUDIO')
    }
    const rate = Number(mime.match(/(?:^|;)\s*rate=(\d+)\s*(?:;|$)/)?.[1] || 24000)
    if (rate < 8000 || rate > 96000 || (sampleRate && rate !== sampleRate)) {
      throw new Error('GEMINI_TTS_INVALID_SAMPLE_RATE')
    }
    sampleRate = rate
  }
  return pcmToWav(amplifyPcm16(Buffer.concat(blobs.map(({ bytes }) => bytes)), 1.85), sampleRate)
}

import { dialectInstruction, normalizeVoiceDialect } from '@/lib/voice-dialect'

const BOOK_SEARCH_SYSTEM_INSTRUCTION =
  'عندما يسأل الطالب عن مفهوم أو محتوى من كتبه المقررة، استدعِ search_course_books بسؤاله قبل الإجابة، واعتمد على المقاطع واذكر اسم الكتاب.'

const BOOK_SEARCH_TOOL_DECLARATION = {
  name: 'search_course_books',
  description: 'ابحث في الكتب المقررة للطالب عن مقاطع تجيب سؤاله',
  parameters: {
    type: 'OBJECT',
    properties: {
      query: {
        type: 'STRING',
        description: 'سؤال الطالب أو المفهوم المطلوب البحث عنه في الكتب المقررة',
      },
    },
    required: ['query'],
  },
}

const GEMINI_LIVE_BOOK_SEARCH_TOOLS = [
  { functionDeclarations: [BOOK_SEARCH_TOOL_DECLARATION] },
]

export type SetupVariant = 'minimal' | 'generationConfig' | 'bare'


export function cleanDialect(value: unknown): string {
  return normalizeVoiceDialect(value)
}


function speechConfigForVoice(voice: string) {
  return {
    voiceConfig: {
      prebuiltVoiceConfig: {
        voiceName: voice,
      },
    },
  }
}

export function withBookSearchInstruction(systemInstruction: string) {
  const text = String(systemInstruction || '')
  return text.includes(BOOK_SEARCH_SYSTEM_INSTRUCTION)
    ? text
    : `${text}\n${BOOK_SEARCH_SYSTEM_INSTRUCTION}`
}

function withDialectInstruction(systemInstruction: string, dialect: string, allowBookSearch = true) {
  return `${dialectInstruction(dialect)}\n\n${allowBookSearch ? withBookSearchInstruction(systemInstruction) : systemInstruction}`.slice(0, 32000)
}

export function buildGeminiLiveSetup(variant: SetupVariant, model: string, systemInstruction: string, voice: string, dialect: string, allowBookSearch = true) {
  const instruction = withDialectInstruction(systemInstruction, dialect, allowBookSearch)
  const setup: Record<string, unknown> = {
    model: `models/${model}`,
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: speechConfigForVoice(voice),
    },
    systemInstruction: {
      parts: [{ text: instruction }],
    },
    inputAudioTranscription: {},
    outputAudioTranscription: {},
  }
  if (allowBookSearch && variant !== 'bare') setup.tools = GEMINI_LIVE_BOOK_SEARCH_TOOLS
  return { setup }
}

export function buildGeminiLiveSdkConfig(systemInstruction: string, voice: string, dialect: string, allowBookSearch = true) {
  return {
    responseModalities: ['AUDIO'],
    speechConfig: speechConfigForVoice(voice),
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    systemInstruction: withDialectInstruction(systemInstruction, dialect, allowBookSearch),
    tools: allowBookSearch ? GEMINI_LIVE_BOOK_SEARCH_TOOLS : [],
  }
}

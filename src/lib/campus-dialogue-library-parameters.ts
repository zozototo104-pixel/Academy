import { isCampusProgrammeFilterRef, type CampusProgrammeFilterRef } from './campus-dialogue-programme-scope'

export type CampusLibraryParameterService = 'library.search' | 'library.explain'
export type CampusLibraryKindParam = 'all' | 'book' | 'unit' | 'guide'
export type CampusLibraryParameters = Readonly<{
  service: CampusLibraryParameterService
  kind: CampusLibraryKindParam
  topic?: string
  programmeFilter: CampusProgrammeFilterRef
}>

const kinds = ['all', 'book', 'unit', 'guide'] as const
const filters = ['none', 'selected', 'named', 'prior'] as const

export const CAMPUS_LIBRARY_PARAMETER_GUIDE = {
  'library.search': {
    kind: kinds,
    programmeFilter: filters,
    optionalTopic: 'short search topic (2-100 chars, no URLs/IDs/secrets)',
    constraints: 'Exam locks and library entitlements remain strictly enforced by the server. Use programmeFilter none for general library search.',
  },
  'library.explain': {
    kind: kinds,
    programmeFilter: filters,
    topic: 'required short concept or topic to explain from permitted materials (2-100 chars, no URLs/IDs/secrets)',
    constraints: 'Exam locks and library entitlements remain strictly enforced by the server.',
  },
} as const

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)

export const isCampusLibraryParameterService = (service: string): service is CampusLibraryParameterService =>
  service === 'library.search' || service === 'library.explain'

function safeTopic(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const topic = value.trim().normalize('NFKC').replace(/\s+/g, ' ')
  if (topic.length < 2 || topic.length > 100) return undefined
  if (
    /https?:|www\.|@|[<>]|\{\{|\}\}|[\u0000-\u001f\u007f]|(?<![a-z0-9])c[a-z0-9]{24}(?![a-z0-9])|\b(?:password|token|secret)\b/iu.test(
      topic,
    )
  ) {
    return undefined
  }
  return topic
}

export function parseCampusLibraryParameters(
  service: CampusLibraryParameterService,
  scope: unknown,
  value: unknown,
): CampusLibraryParameters | undefined {
  if ((scope !== 'account' && scope !== 'public') || !isRecord(value)) return undefined
  const required = service === 'library.explain' ? ['kind', 'topic', 'programmeFilter'] : ['kind', 'programmeFilter']
  const optional = service === 'library.search' ? ['topic'] : []
  if (!required.every(k => Object.hasOwn(value, k))) return undefined
  if (Object.keys(value).some(k => !required.includes(k) && !optional.includes(k))) return undefined
  if (typeof value.kind !== 'string' || !(kinds as readonly string[]).includes(value.kind)) return undefined
  if (!isCampusProgrammeFilterRef(value.programmeFilter)) return undefined
  let topic: string | undefined
  if (Object.hasOwn(value, 'topic')) {
    topic = safeTopic(value.topic)
    if (!topic) return undefined
  }
  return {
    service,
    kind: value.kind as CampusLibraryKindParam,
    programmeFilter: value.programmeFilter,
    ...(topic ? { topic } : {}),
  }
}

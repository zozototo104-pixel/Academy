export type AssistedThesisTitle = {
  title: string
  rationale: string
  methodology: string
}

const normalize = (value: string) => value.normalize('NFKC').replace(/[\u064B-\u065F\u0670]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/\s+/g, ' ').trim().toLowerCase()
function field(value: unknown, min: number, max: number) {
  if (typeof value !== 'string') return ''
  const text = value.replace(/\s+/g, ' ').trim()
  return text.length >= min && text.length <= max ? text : ''
}

// Only render a bounded, validated list of suggestions, not arbitrary provider
// content or a simulated decision. No provider result is persisted as approval.
export function parseAssistedThesisTitles(raw: string, existingTitle?: string | null): AssistedThesisTitle[] {
  if (typeof raw !== 'string' || raw.length > 30_000) throw new Error('INVALID_JSON: TITLE_ASSISTANCE')
  let parsed: unknown
  try { parsed = JSON.parse(raw.trim()) } catch { throw new Error('INVALID_JSON: TITLE_ASSISTANCE') }
  if (!parsed || typeof parsed !== 'object' || !('topics' in parsed) || !Array.isArray(parsed.topics)) throw new Error('INVALID_JSON: TITLE_ASSISTANCE')
  const seen = new Set(existingTitle ? [normalize(existingTitle)] : [])
  const topics: AssistedThesisTitle[] = []
  for (const item of parsed.topics.slice(0, 15)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const title = field(item.title, 12, 260)
    const rationale = field(item.rationale, 15, 600)
    const methodology = field(item.methodology, 10, 500)
    const key = normalize(title)
    if (!title || !rationale || !methodology || seen.has(key)) continue
    seen.add(key)
    topics.push({ title, rationale, methodology })
    if (topics.length === 5) break
  }
  if (!topics.length) throw new Error('INVALID_JSON: TITLE_ASSISTANCE')
  return topics
}

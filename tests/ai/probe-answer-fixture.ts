// Independently solve the visible synthetic question, including in mocked HTTP bodies.
export function solveProbe(prompt: string): string {
  const code = prompt.match(/CODE: ([A-Z0-9-]+)/)
  if (code) return code[1]
  const [a, b, c] = (prompt.match(/\d+/g) || []).map(Number)
  const value = prompt.includes('expenses') ? a - b
    : prompt.includes('times') ? a * b
      : prompt.includes('sequence') ? c + (c - b) : a + b
  return JSON.stringify({ probe: true, value })
}

export function solveRequest(init?: RequestInit): string {
  const body = JSON.parse(String(init?.body))
  const prompt = body.messages.at(-1).content
  return typeof prompt === 'string' && (prompt.includes('Reply ONLY as JSON') || prompt.includes('CODE: '))
    ? solveProbe(prompt) : '{"ok":true}'
}

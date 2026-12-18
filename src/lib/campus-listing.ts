// Next substitutes the public value at build time. Standalone browser bundles
// have no Node runtime, so an absent setting must leave navigation unlisted.
export function campusListed() {
  try {
    return process.env.NEXT_PUBLIC_CAMPUS_LISTED === 'true'
  } catch {
    return false
  }
}

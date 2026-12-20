// Campus has no verified feature-specific Gemini key tier or speech data boundary.
// Keep it off rather than spend shared credits or open a provider audio stream.
// Do not use an admin desk flag or the Academy's minutes entitlement to enable it.
export function campusGeminiLiveEnabled(): boolean {
  return false
}

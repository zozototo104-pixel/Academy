# Gemini read-aloud fallback

The non-Live read-aloud route defaults to `gemini-3.8-flash-lite-tts`.
An explicitly selected `GEMINI_TTS_MODEL` remains first.

A deployment owner can opt in to `GEMINI_TTS_FALLBACK_MODEL=gemini-3.8-flash-tts`
after verifying model access, privacy requirements, and cost. Leave it unset
to avoid making fallback requests to the Flash tier. An unrecognized value is ignored.
This does not change the text router or Live audio settings.

To verify on an isolated Preview, use a valid test credential and a synthetic Arabic sentence.
Check actual playback and do not use production records or credentials.
A rejected key is a credential failure; the route does not try another model with that key.

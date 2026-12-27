/** What SenseVoice-Small gives back for one chunk: its text (with punctuation and numbers when ITN is on), tokens and when each started (seconds) */
export type SenseVoiceResult = { text?: string; tokens?: string[]; timestamps?: number[]; durations?: number[] }

/**
 * The answer of sensevoice-server: the text with its punctuation and the tokens with their times, in the shape the
 * reader takes (as Cohere’s is): tokens are Chinese characters or punctuation, or English pieces
 * ("H", "ello", " everyone"), and the reader (unspacedSegments) matches them back into the text.
 * SenseVoice gives the start of each token only; a token ends where the next one starts (the last: a short beat later,
 * inside the audio).
 */
export function senseVoiceBody(result: SenseVoiceResult, seconds: number): { text: string; words: Array<{ text: string; start: number; end: number }> } {
  const text = String(result.text ?? '').trim()
  if (!text) return { text: '', words: [] }
  const tokens = (result.tokens ?? []).map((t) => String(t))
  const starts = result.timestamps ?? []
  const total = Number.isFinite(seconds) && seconds > 0 ? seconds : Infinity
  const ends = tokens.map((_, i) => {
    if (result.durations && Number.isFinite(result.durations[i]) && result.durations[i] > 0) return Number(starts[i] ?? 0) + result.durations[i]
    const next = i + 1 < tokens.length ? Number(starts[i + 1]) : NaN
    if (Number.isFinite(next) && next > Number(starts[i] ?? 0)) return next
    return Math.min(total, Number(starts[i] ?? 0) + 0.2)
  })
  const words = tokens.map((token, i) => {
    const start = Math.max(0, Number.isFinite(starts[i]) ? Number(starts[i]) : 0)
    return { text: token, start, end: Math.max(start, Number.isFinite(ends[i]) ? ends[i] : start + 0.2) }
  })
  return { text, words }
}

import type { Store } from '../store'
import { inRoom } from '../../shared/micVoice'
import { LABEL, liveNames, unnamed } from './assign'
import { BACKLOG_MS } from './precompute'
import type { Span, VoiceTurn } from './run'

/**
 * Speaker labels while a meeting records, for a room heard on one microphone (voices/): every line saved gets its
 * voice's Speaker N within a second or two, instead of waiting for the pass after the meeting. Windows are embedded
 * as lines come in (precompute.ts liveReady, kept in voices.cache for the pass afterwards), grouped by the same
 * grouping as that pass (run.ts voicesOfKnown) and named with liveNames: a number the lines already have stays with
 * its voice, so the labels do not jump as one voice or another talks more. The pass after the meeting names the room
 * again with the same liveNames (index.ts live), now over the whole recording, so early mistakes are corrected.
 *
 * Only a room is told apart live: on a call the microphone is the person and the other side is a track of its own.
 * Nothing runs when telling speakers apart is off, or while transcription is behind (tried again later).
 */
export function hookLiveVoices(p: {
  store: Pick<Store, 'meeting' | 'segments' | 'setSegmentSpeakers' | 'speakerOrder'>
  /** the windows embedded so far for these lines, embedding what is new from the audio in memory (precompute.ts) */
  early: { liveReady: (id: string, track: 'me' | 'them', spans: Span[]) => Promise<{ known: Array<[string, Float32Array]>; skipped?: string }> }
  /** the voices of the lines so far, grouped in a process of its own */
  cluster: (request: { spans: Span[]; known: Array<[string, Float32Array]> }) => Promise<{ turns: VoiceTurn[]; voices: number }>
  on: () => boolean
  model: () => string | undefined
  backlogMs: () => number
  /** lines were named: the transcript reads them again */
  changed: (id: string) => void
  onStart?: (fn: (m: { id: string; transcriptionDeferred?: boolean }) => void) => unknown
  onStop?: (fn: (m: { id: string }) => void) => unknown
  /** how long to wait before trying again after a round was skipped (transcription was behind) */
  retryMs?: number
  log?: (msg: string) => void
}) {
  const log = p.log ?? ((s: string) => console.info(s))
  const retryMs = p.retryMs ?? 1000
  /** meetings whose lines were named while they recorded: the pass after the meeting names them again */
  const labeled = new Set<string>()
  type State = { running: boolean; dirty: boolean; timer?: NodeJS.Timeout; voices?: number }
  const states = new Map<string, State>()
  const stateOf = (id: string) => { let s = states.get(id); if (!s) { s = { running: false, dirty: false }; states.set(id, s) } return s }
  const recording = (id: string) => p.store.meeting(id)?.state === 'recording'
  const stopTimer = (s: State) => { if (s.timer) { clearTimeout(s.timer); s.timer = undefined } }

  const update = async (id: string, s: State): Promise<'done' | 'retry'> => {
    if (!p.on() || !p.model() || !recording(id)) return 'done'
    if (p.backlogMs() > BACKLOG_MS) return 'retry'
    const all = p.store.segments(id)
    if (!all.length) return 'done'
    const room = inRoom(all)
    const meeting = p.store.meeting(id)
    const hasNames = !room && all.some((l) => l.track === 'them' && !unnamed(l.speaker) && !LABEL.test(l.speaker!))
    // a room's mic, or computer sound with no call app (a talk show played on the Mac): numbered live
    const track: 'me' | 'them' | null = room ? 'me' : (!meeting?.app && !hasNames ? 'them' : null)
    if (!track) return 'done'
    const lines = all.filter((l) => l.track === track)
    if (!lines.length) return 'done'
    const spans = lines.map((l) => ({ startMs: l.startMs, endMs: l.endMs }))
    const { known, skipped } = await p.early.liveReady(id, track, spans)
    if (skipped) return skipped === 'failed' ? 'done' : 'retry'
    if (!known.length) return 'done'
    const { turns, voices } = await p.cluster({ spans, known })
    if (!p.on() || !recording(id)) return 'done'
    // lines saved while the voices were grouped: they get the next round (saved marks the meeting dirty)
    const now = p.store.segments(id)
    const mine = now.filter((l) => l.track === track)
    if (mine.length !== lines.length || mine.some((l, i) => l.startMs !== lines[i].startMs || l.endMs !== lines[i].endMs)) return 'done'
    const named = liveNames(mine, turns, voices)
    if (!named.length) return 'done'
    p.store.setSegmentSpeakers(named)
    for (const name of new Set(named.map((n) => n.speaker))) p.store.speakerOrder(id, name)
    labeled.add(id)
    p.changed(id)
    // counts only: main.log is pasted into public issues. Said once per number of voices, not for every new line
    if (s.voices !== voices) { s.voices = voices; log(`voices: live: ${voices} voices, ${named.length} of ${mine.length} lines named`) }
    return 'done'
  }

  const pump = async (id: string) => {
    const s = stateOf(id)
    if (s.running) return
    s.running = true
    stopTimer(s)
    try {
      for (;;) {
        s.dirty = false
        if (await update(id, s) === 'retry') {
          if (!s.timer && recording(id) && p.on()) {
            s.timer = setTimeout(() => { s.timer = undefined; if (recording(id) && p.on()) { stateOf(id).dirty = true; void pump(id) } }, retryMs)
            s.timer.unref?.()
          }
          return
        }
        if (!s.dirty) return
      }
    } catch (e) {
      log(`voices: live labels failed: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      s.running = false
      if (s.dirty && recording(id) && p.on()) void pump(id)
    }
  }

  const saved = (id: string) => {
    if (!p.on() || !p.model() || !recording(id)) return
    stateOf(id).dirty = true
    void pump(id)
  }

  p.onStart?.((m) => {
    const s = states.get(m.id)
    if (!s) return
    stopTimer(s); s.dirty = false; states.delete(m.id)
  })
  p.onStop?.((m) => {
    const s = states.get(m.id)
    if (s) { stopTimer(s); s.dirty = false }
  })

  return {
    saved,
    /** named while it recorded: the pass after the meeting names its lines again */
    labeled: (id: string) => labeled.has(id),
  }
}

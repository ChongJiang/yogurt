import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore, type Store } from '../src/main/store'
import { createQueue } from '../src/main/notes/queue'
import { hookVoices, VOICES_VERSION, type TellApart } from '../src/main/voices'
import { hookLiveVoices } from '../src/main/voices/live'
import { hookPrecompute } from '../src/main/voices/precompute'
import { planWindows, voicesOfKnown, type Span, type VoiceTurn } from '../src/main/voices/run'
import type { EmbedRequest } from '../src/main/voices/worker'

const dirs: string[] = []
const stores: Store[] = []
afterEach(() => {
  stores.splice(0).forEach((s) => s.close())
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
})
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'yogurt-live-')); dirs.push(d); return d }
const until = (check: () => void) => vi.waitFor(check, { timeout: 3000, interval: 10 })
const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms))

type LiveCluster = (o: { spans: Span[]; known: Array<[string, Float32Array]> }) => Promise<{ turns: VoiceTurn[]; voices: number }>
const alternating: LiveCluster = async (o) => ({ turns: o.spans.map((s, i) => ({ ...s, voice: i % 2 })), voices: 2 })
const tones = (spans: Span[]): Array<[string, Float32Array]> => spans.map((s) => [`${s.startMs}-${s.endMs}`, new Float32Array([1, 0])])

function setup(o: {
  app?: string | null
  state?: 'recording' | 'stopped'
  on?: () => boolean
  model?: () => string | undefined
  backlogMs?: () => number
  liveReady?: (id: string, track: 'me' | 'them', spans: Span[]) => Promise<{ known: Array<[string, Float32Array]>; skipped?: string }>
  cluster?: LiveCluster
} = {}) {
  const store = openStore(join(tmp(), 'yogurt.db')); stores.push(store)
  const m = store.createMeeting({ title: 'Room', startedAt: 1, endedAt: null, eventId: null, app: o.app === undefined ? 'Zoom' : o.app, attendees: [], state: o.state ?? 'recording' })
  const changed: string[] = [], logs: string[] = []
  const calls = { early: 0, cluster: 0 }
  const live = hookLiveVoices({
    store,
    early: { liveReady: async (id, track, spans) => { calls.early++; return o.liveReady ? o.liveReady(id, track, spans) : { known: tones(spans) } } },
    cluster: async (req) => { calls.cluster++; return (o.cluster ?? alternating)(req) },
    on: o.on ?? (() => true), model: o.model ?? (() => '/models/voices/voice.onnx'), backlogMs: o.backlogMs ?? (() => 0),
    changed: (id) => changed.push(id), log: (s) => logs.push(s), retryMs: 5,
  })
  const add = (speaker: string | null, startMs: number, endMs: number, track: 'me' | 'them' = 'me') => store.addSegments([{ meetingId: m.id, track, startMs, endMs, text: 'Made-up words.', speaker }])
  const mic = () => store.segments(m.id).filter((s) => s.track === 'me').map((s) => s.speaker)
  const them = () => store.segments(m.id).filter((s) => s.track === 'them').map((s) => s.speaker)
  return { store, m, live, changed, logs, calls, add, mic, them }
}

describe('live speaker labels for a room', () => {
  it('names the lines of a room as they are saved, and tells the window to read them again', async () => {
    const s = setup()
    s.add('me', 0, 3000); s.add('me', 3500, 6500)
    s.live.saved(s.m.id)
    await until(() => expect(s.mic()).toEqual(['Speaker 1', 'Speaker 2']))
    expect(s.live.labeled(s.m.id)).toBe(true)
    expect(s.changed).toEqual([s.m.id])
    expect(s.store.speakerOrder(s.m.id)).toEqual(['Speaker 1', 'Speaker 2'])
    expect(s.logs.at(-1)).toMatch(/^voices: live: 2 voices, 2 of 2 lines named$/)
    s.add('me', 7000, 10_000)
    s.live.saved(s.m.id)
    await until(() => expect(s.mic()).toEqual(['Speaker 1', 'Speaker 2', 'Speaker 1']))
    expect(s.changed).toEqual([s.m.id, s.m.id])
  })
  it('keeps a voice\'s number when the grouping renumbers the voices', async () => {
    let round = 0
    const s = setup({ cluster: async (o) => ({ turns: o.spans.map((span, i) => ({ ...span, voice: round++ < 3 ? i % 2 : i === 1 ? 0 : 1 })), voices: 2 }) })
    for (let i = 0; i < 3; i++) s.add('me', i * 4000, i * 4000 + 3000)
    s.live.saved(s.m.id)
    await until(() => expect(s.mic()).toEqual(['Speaker 1', 'Speaker 2', 'Speaker 1']))
    s.add('me', 12_000, 15_000)
    s.live.saved(s.m.id)
    await until(() => expect(s.calls.cluster).toBe(2))
    await wait(20)
    // the new grouping puts the voice of line 2 first: the numbers stay with the voices (only the new line is named)
    expect(s.mic()).toEqual(['Speaker 1', 'Speaker 2', 'Speaker 1', 'Speaker 1'])
    expect(s.changed).toEqual([s.m.id, s.m.id])
  })
  it('corrects the lines a later grouping puts with another voice', async () => {
    let first = true
    const s = setup({ cluster: async (o) => {
      const voice = first ? (i: number) => i % 2 : (i: number) => (i < 3 ? 0 : 1)
      first = false
      return { turns: o.spans.map((span, i) => ({ ...span, voice: voice(i) })), voices: 2 }
    } })
    for (let i = 0; i < 6; i++) s.add('me', i * 4000, i * 4000 + 3000)
    s.live.saved(s.m.id)
    await until(() => expect(s.mic()).toEqual(['Speaker 1', 'Speaker 2', 'Speaker 1', 'Speaker 2', 'Speaker 1', 'Speaker 2']))
    s.live.saved(s.m.id)
    await until(() => expect(s.mic()).toEqual(['Speaker 1', 'Speaker 1', 'Speaker 1', 'Speaker 2', 'Speaker 2', 'Speaker 2']))
  })
  it('does nothing with one voice, when off, without the model, or once the meeting is not recording', async () => {
    const one = setup({ cluster: async (o) => ({ turns: o.spans.map((span) => ({ ...span, voice: 0 })), voices: 1 }) })
    one.add('me', 0, 3000); one.live.saved(one.m.id); await wait(20)
    expect(one.mic()).toEqual(['me']); expect(one.changed).toEqual([]); expect(one.live.labeled(one.m.id)).toBe(false)
    const off = setup({ on: () => false }); off.add('me', 0, 3000); off.live.saved(off.m.id); await wait(20)
    expect(off.calls.early).toBe(0)
    const noModel = setup({ model: () => undefined }); noModel.add('me', 0, 3000); noModel.live.saved(noModel.m.id); await wait(20)
    expect(noModel.calls.early).toBe(0)
    const stopped = setup({ state: 'stopped' }); stopped.add('me', 0, 3000); stopped.live.saved(stopped.m.id); await wait(20)
    expect(stopped.calls.early).toBe(0)
  })
  it('names the voices of computer sound with no call app (a talk show played on the Mac) as they are saved', async () => {
    const s = setup({ app: null })
    s.add(null, 0, 3000, 'them'); s.add(null, 3500, 6500, 'them')
    s.live.saved(s.m.id)
    await until(() => expect(s.them()).toEqual(['Speaker 1', 'Speaker 2']))
    expect(s.mic()).toEqual([])
    expect(s.live.labeled(s.m.id)).toBe(true)
    expect(s.store.speakerOrder(s.m.id)).toEqual(['Speaker 1', 'Speaker 2'])
  })
  it('does not name a call: the mic is the person, the other side is its own track', async () => {
    const s = setup()
    s.add('me', 0, 3000); s.add(null, 3500, 6500, 'them'); s.add('me', 7000, 10_000); s.add(null, 10_500, 13_500, 'them')
    s.live.saved(s.m.id)
    await wait(30)
    expect(s.calls.early).toBe(0)
    expect(s.mic()).toEqual(['me', 'me'])
  })
  it('tries again after transcription was behind', async () => {
    let backlog = 30_000
    const s = setup({ backlogMs: () => backlog })
    s.add('me', 0, 3000); s.add('me', 3500, 6500)
    s.live.saved(s.m.id)
    await wait(20)
    expect(s.calls.early).toBe(0)
    backlog = 0
    await until(() => expect(s.mic()).toEqual(['Speaker 1', 'Speaker 2']))
  })
  it('tries again when the embedding round could not run yet', async () => {
    let tries = 0
    const s = setup({ liveReady: async (_id, _t, spans) => (++tries === 1 ? { known: [], skipped: 'the round before is still running' } : { known: tones(spans) }) })
    s.add('me', 0, 3000); s.add('me', 3500, 6500)
    s.live.saved(s.m.id)
    await until(() => expect(s.mic()).toEqual(['Speaker 1', 'Speaker 2']))
    expect(tries).toBeGreaterThanOrEqual(2)
  })
  it('names lines saved while the voices were grouped in the next round', async () => {
    let release!: () => void
    let call = 0
    const s = setup({ cluster: async (o) => {
      call++
      if (call === 1) await new Promise<void>((r) => { release = r })
      return { turns: o.spans.map((span, i) => ({ ...span, voice: i % 2 })), voices: 2 }
    } })
    s.add('me', 0, 3000); s.add('me', 3500, 6500)
    s.live.saved(s.m.id)
    await until(() => expect(call).toBe(1))
    s.add('me', 7000, 10_000)
    s.live.saved(s.m.id)
    release()
    await until(() => expect(s.mic()).toEqual(['Speaker 1', 'Speaker 2', 'Speaker 1']))
    expect(call).toBe(2)
  })
  it('a grouping failure is logged, and the next lines try again', async () => {
    let fail = true
    const s = setup({ cluster: async (o) => { if (fail) throw new Error('the voices process ended (1)'); return { turns: o.spans.map((span, i) => ({ ...span, voice: i % 2 })), voices: 2 } } })
    s.add('me', 0, 3000); s.add('me', 3500, 6500)
    s.live.saved(s.m.id)
    await until(() => expect(s.logs.join('\n')).toMatch(/live labels failed: the voices process ended/))
    expect(s.mic()).toEqual(['me', 'me'])
    fail = false
    s.add('me', 7000, 10_000)
    s.live.saved(s.m.id)
    await until(() => expect(s.mic()).toEqual(['Speaker 1', 'Speaker 2', 'Speaker 1']))
  })
  it('a stopped meeting is not named by a grouping that was still running', async () => {
    let release!: () => void
    let call = 0
    const s = setup({ cluster: async (o) => {
      call++
      if (call === 1) await new Promise<void>((r) => { release = r })
      return { turns: o.spans.map((span, i) => ({ ...span, voice: i % 2 })), voices: 2 }
    } })
    s.add('me', 0, 3000); s.add('me', 3500, 6500)
    s.live.saved(s.m.id)
    await until(() => expect(call).toBe(1))
    s.store.updateMeeting(s.m.id, { state: 'stopped' })
    release()
    await wait(30)
    expect(s.mic()).toEqual(['me', 'me'])
    expect(s.changed).toEqual([])
  })
})

describe('the pass after a room that was named live', () => {
  function setupFinal(tellApart: TellApart, o: { live?: boolean; room?: string[] } = {}) {
    const store = openStore(join(tmp(), 'yogurt.db')); stores.push(store)
    const m = store.createMeeting({ title: 'Room', startedAt: 1, endedAt: 2, eventId: null, app: null, attendees: [], state: 'stopped' })
    const speakers = o.room ?? ['Speaker 1', 'Speaker 1', 'Speaker 2', 'Speaker 2']
    store.addSegments(speakers.map((speaker, i) => ({ meetingId: m.id, track: 'me' as const, startMs: i * 3000, endMs: i * 3000 + 2000, text: `Room line ${i + 1}.`, speaker })))
    const passed = new Map<string, number>()
    const changed: string[] = [], logs: string[] = []
    let asked = 0
    const voices = hookVoices({
      store, queue: createQueue({ recording: () => false, smallMac: false }), on: () => true, model: () => '/models/voices/voice.onnx',
      trackFile: () => '/meetings/me.ogg', helper: () => '/bin/yogurt-audio',
      tellApart: async (r, signal) => { asked++; return tellApart(r, signal) },
      passed: { version: (id) => passed.get(id), add: (id, v) => { passed.set(id, v) } },
      meetings: () => store.meetings({ limit: 50 }).map((x) => x.id), changed: (id) => changed.push(id), log: (s) => logs.push(s),
      ...(o.live === false ? {} : { live: () => true }),
    })
    return { store, m, voices, passed, changed, logs, asked: () => asked, mic: () => store.segments(m.id).filter((s) => s.track === 'me').map((s) => s.speaker) }
  }
  const turnsFrom = (voices: number[]): TellApart => async (r) => ({ turns: r.spans.map((s, i) => ({ ...s, voice: voices[i] })), voices: Math.max(...voices) + 1 })
  it('names the lines again over the whole recording, keeping each voice\'s number and correcting a moved line', async () => {
    // live had lines 0,1 Speaker 1 and lines 2,3 Speaker 2; now line 1 is grouped with the second voice
    const s = setupFinal(turnsFrom([0, 1, 1, 1]))
    await s.voices.run(s.m.id)
    expect(s.mic()).toEqual(['Speaker 1', 'Speaker 2', 'Speaker 2', 'Speaker 2'])
    expect(s.changed).toEqual([s.m.id])
    expect(s.passed.get(s.m.id)).toBe(VOICES_VERSION)
    // done: asked again, nothing is listened to
    await s.voices.run(s.m.id)
    expect(s.asked()).toBe(1)
  })
  it('keeps the numbers when the final grouping puts the voices in another order', async () => {
    // voice 0 is the old Speaker 2 (lines 2,3), voice 1 the old Speaker 1 (lines 0,1)
    const s = setupFinal(turnsFrom([1, 1, 0, 0]))
    await s.voices.run(s.m.id)
    expect(s.mic()).toEqual(['Speaker 1', 'Speaker 1', 'Speaker 2', 'Speaker 2'])
    expect(s.passed.get(s.m.id)).toBe(VOICES_VERSION)
    expect(s.asked()).toBe(1)
  })
  it('a room not named live is named by how much each voice is heard, as before', async () => {
    const s = setupFinal(turnsFrom([1, 1, 0, 0]), { live: false, room: ['me', 'me', 'me', 'me'] })
    await s.voices.run(s.m.id)
    expect(s.mic()).toEqual(['Speaker 2', 'Speaker 2', 'Speaker 1', 'Speaker 1'])
  })
})

describe('a room labeled live from recorded audio, then finished over the whole recording', () => {
  it('names lines as they arrive, and the pass after the meeting reuses what was embedded', async () => {
    const dir = tmp()
    const store = openStore(join(tmp(), 'yogurt.db')); stores.push(store)
    const m = store.createMeeting({ title: 'Room', startedAt: 1, endedAt: null, eventId: null, app: null, attendees: [], state: 'recording' })
    const starts: Array<(m: { id: string }) => void> = [], stops: Array<(m: { id: string }) => void> = []
    let feed: (track: 'me' | 'them', ms: number, samples: Float32Array) => void = () => {}
    const engine = { embed: (samples: Float32Array) => Float32Array.from(samples[Math.floor(samples.length / 2)] > 0 ? [1, 0.02, 0] : [0, 0.02, 1]) }
    const rounds: EmbedRequest[] = []
    const early = hookPrecompute({
      store, on: () => true, model: () => '/models/voices/voice.onnx', backlogMs: () => 0,
      onStart: (fn) => starts.push(fn as (m: { id: string }) => void), onStop: (fn) => stops.push(fn as (m: { id: string }) => void),
      onAudio: (fn) => fn(m.id, (cb) => { feed = cb }),
      embed: async (request) => { rounds.push(request); return request.clips.map(([key, samples]) => [key, engine.embed(samples)]) },
      dirOf: (id) => join(dir, id), roundMs: 3_600_000, log: () => {},
    })
    const changed: string[] = []
    const live = hookLiveVoices({
      store, early, on: () => true, model: () => '/models/voices/voice.onnx', backlogMs: () => 0,
      cluster: async ({ spans, known }) => voicesOfKnown(spans, known), changed: (id) => changed.push(id),
      onStart: (fn) => starts.push(fn as (m: { id: string }) => void), onStop: (fn) => stops.push(fn as (m: { id: string }) => void),
      retryMs: 5, log: () => {},
    })
    mkdirSync(join(dir, m.id), { recursive: true })
    starts.forEach((f) => f({ id: m.id }))
    const tone = (seconds: number, value: number) => new Float32Array(Math.round(seconds * 16000)).fill(value)
    let at = 0
    const say = (sign: number) => {
      feed('me', at, tone(5, sign)); feed('me', at + 5000, tone(0.5, 0.001))
      store.addSegments([{ meetingId: m.id, track: 'me', startMs: at, endMs: at + 5000, text: 'Made-up words.', speaker: 'me' }])
      at += 5500
      live.saved(m.id)
    }
    for (const sign of [0.5, -0.5, 0.5, -0.5, 0.5, -0.5]) say(sign)
    const mic = () => store.segments(m.id).filter((s) => s.track === 'me').map((s) => s.speaker)
    await until(() => expect(mic()).toEqual(['Speaker 1', 'Speaker 2', 'Speaker 1', 'Speaker 2', 'Speaker 1', 'Speaker 2']))
    expect(live.labeled(m.id)).toBe(true)
    expect(rounds.length).toBeGreaterThan(0)
    // stop; the pass after the meeting reads no audio again: everything was embedded while it recorded
    store.updateMeeting(m.id, { state: 'stopped' })
    stops.forEach((f) => f({ id: m.id }))
    const passed = new Map<string, number>()
    let clips = -1, knownCount = 0, asked = 0
    const voices = hookVoices({
      store, early, queue: createQueue({ recording: () => false, smallMac: false }), on: () => true, model: () => '/models/voices/voice.onnx', myNames: () => [],
      trackFile: () => '/meetings/me.ogg', helper: () => '/bin/yogurt-audio',
      tellApart: async (r, signal) => { asked++; knownCount = r.known?.length ?? 0; clips = r.clips?.length ?? 0; return voicesOfKnown(r.spans, r.known ?? []) },
      passed: { version: (id) => passed.get(id), add: (id, v) => { passed.set(id, v) } },
      meetings: () => [m.id], changed: () => {}, log: () => {},
      live: (id) => live.labeled(id),
    })
    await voices.run(m.id)
    expect(asked).toBe(1)
    expect(clips).toBe(0)
    expect(knownCount).toBe(planWindows(store.segments(m.id).filter((s) => s.track === 'me').map((s) => ({ startMs: s.startMs, endMs: s.endMs }))).wanted.length)
    // the labels stay as they were: the same voices, the same numbers
    expect(mic()).toEqual(['Speaker 1', 'Speaker 2', 'Speaker 1', 'Speaker 2', 'Speaker 1', 'Speaker 2'])
    expect(passed.get(m.id)).toBe(VOICES_VERSION)
  })
})

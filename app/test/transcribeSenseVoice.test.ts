import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTranscriber } from '../src/main/asr/transcribe'
import type { Chunk } from '../src/main/asr/chunker'

const servers: Server[] = []
afterEach(async () => { await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r())))) })

async function stub(reply: (n: number, fields: Record<string, string>) => unknown) {
  const seen: Array<{ fields: Record<string, string>; samples: number }> = []
  const server = createServer((req, res) => {
    const parts: Buffer[] = []
    req.on('data', (d: Buffer) => parts.push(d))
    req.on('end', () => {
      const body = Buffer.concat(parts)
      const fields: Record<string, string> = {}
      for (const m of body.toString('latin1').matchAll(/name="([^"]+)"(?!; filename)\r\n\r\n([^\r]*)\r\n/g)) fields[m[1]] = m[2]
      const riff = body.indexOf('RIFF')
      seen.push({ fields, samples: riff < 0 ? 0 : body.readUInt32LE(riff + 40) / 2 })
      res.setHeader('content-type', 'application/json')
      const answer = reply(seen.length - 1, fields) as { __status?: number }
      if (answer?.__status) res.statusCode = answer.__status
      res.end(JSON.stringify(answer))
    })
  })
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: async () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen }
}

const whisperSays = (text: string, language = 'english', prob = 0.99) => ({ language, detected_language: language, detected_language_probability: prob, segments: text ? [{ start: 0.2, end: 2, text: ` ${text}`, avg_logprob: -0.1, no_speech_prob: 0.01 }] : [] })
const cohereSays = (text: string) => ({ text, words: text.split(' ').map((w, i) => ({ text: w, start: i * 0.33, end: i * 0.33 + 0.3 })) })
const parakeetSays = (text: string) => ({ duration: 2, text, tokens: text.split(' ').flatMap((w) => [...w].map((piece, i) => (i ? piece : `▁${piece}`))).map((piece, i) => ({ text: piece, start: i * 0.05, end: i * 0.05 + 0.04, logprob: -0.01 })) })
const senseVoiceSays = (text: string, tokens: string[]) => ({ text, words: tokens.map((t, i) => ({ text: t, start: i * 0.25, end: i * 0.25 + 0.2 })) })
const chunk = (track: 'me' | 'them', startMs: number, sec = 10): Chunk => ({ track, startMs, samples: new Float32Array(16000 * sec), clearMs: sec * 800 })
const quiet = () => { const a = vi.spyOn(console, 'warn').mockImplementation(() => {}); const b = vi.spyOn(console, 'info').mockImplementation(() => {}); return () => { a.mockRestore(); b.mockRestore() } }

describe('中文 + English picked: each chunk goes to the reader of its language', () => {
  it('Chinese chunks go to SenseVoice, English chunks to Cohere, and the small whisper only hears the language', async () => {
    const lids = ['chinese', 'english', 'chinese', 'english']
    const lid = await stub((n) => whisperSays('', lids[n] ?? 'english', 0.99))
    const co = await stub(() => cohereSays('Hello everyone.'))
    const pf = await stub(() => senseVoiceSays('大家好，今天我们讨论产品计划。', ['大家', '好', '今天', '我们', '讨论', '产品', '计划']))
    const main = await stub(() => whisperSays('never', 'english'))
    const heard: string[] = [], engines: string[] = []
    const tr = createTranscriber({
      url: main.url, languages: () => ['zh', 'en'], lid: { url: lid.url }, sensevoice: { url: pf.url }, cohere: { url: co.url },
      onEngine: (t, e, why) => engines.push(`${t} ${e}: ${why}`),
      onLanguage: (_t, l, n, locked) => heard.push(`${l}:${locked}`),
    })
    expect((await tr(chunk('them', 0))).map((l) => l.text)).toEqual(['大家好，今天我们讨论产品计划。'])
    expect((await tr(chunk('them', 12_000))).map((l) => l.text)).toEqual(['Hello everyone.'])
    expect((await tr(chunk('me', 24_000))).map((l) => l.text)).toEqual(['大家好，今天我们讨论产品计划。'])
    // the last English chunk on 'them' is read by Cohere: no lid needed for a repeat? (one lid per finished chunk)
    expect(lid.seen).toHaveLength(3)
    expect(pf.seen).toHaveLength(2)
    expect(co.seen).toHaveLength(1)
    expect(co.seen[0].fields.language).toBe('en')
    expect(main.seen).toHaveLength(0)
    expect(heard).toEqual(['chinese:true', 'english:true', 'chinese:true'])
    expect(engines).toContain('them sensevoice: SenseVoice knows zh')
    expect(engines).toContain('them cohere: Cohere knows en')
  })
  it('a 0.75 sure language still routes (the small whisper is less sure on 10–15 s chunks); below 0.6 whisper\'s words stand', async () => {
    const lid = await stub((n) => (n === 0 ? whisperSays('Hello everyone!', 'english', 0.75) : whisperSays('你好世界', 'chinese', 0.5)))
    const co = await stub(() => cohereSays('Hello everyone.'))
    const pf = await stub(() => senseVoiceSays('你好，世界。', ['你', '好', '世', '界']))
    const main = await stub(() => whisperSays('你好世界', 'chinese', 0.5))
    const tr = createTranscriber({ url: main.url, languages: () => ['zh', 'en'], lid: { url: lid.url }, sensevoice: { url: pf.url }, cohere: { url: co.url } })
    expect((await tr(chunk('them', 0))).map((l) => l.text)).toEqual(['Hello everyone.'])
    expect((await tr(chunk('them', 12_000))).map((l) => l.text)).toEqual(['你好世界'])
    expect(co.seen).toHaveLength(1)
    expect(pf.seen).toHaveLength(0)
    expect(main.seen).toHaveLength(1)
    expect(lid.seen).toHaveLength(2)
  })
  it('a partial does not run the lid; it uses the last language the track was read in', async () => {
    const lid = await stub(() => whisperSays('', 'chinese', 0.99))
    const pf = await stub(() => senseVoiceSays('你好。', ['你', '好']))
    const co = await stub(() => cohereSays('Hello.'))
    const main = await stub(() => whisperSays('现在', 'chinese', 0.99))
    const tr = createTranscriber({ url: main.url, languages: () => ['zh', 'en'], lid: { url: lid.url }, sensevoice: { url: pf.url }, cohere: { url: co.url } })
    await tr(chunk('them', 0))
    await tr(chunk('them', 12_000), { partial: true })
    expect(lid.seen).toHaveLength(1)
    expect(main.seen).toHaveLength(1)
    expect(main.seen[0].fields.language).toBe('zh')
    expect(pf.seen).toHaveLength(1)
    expect(co.seen).toHaveLength(0)
  })
  it('SenseVoice missing: Chinese goes to Cohere (or Parakeet) and SenseVoice is asked for once', async () => {
    const lid = await stub(() => whisperSays('', 'chinese', 0.99))
    const co = await stub(() => cohereSays('大家好。'))
    const pk = await stub(() => parakeetSays('never'))
    const main = await stub(() => whisperSays('never'))
    const wanted: number[] = []
    const tr = createTranscriber({ url: main.url, languages: () => ['zh', 'en'], lid: { url: lid.url }, cohere: { url: co.url }, parakeet: { url: pk.url }, wantSenseVoice: () => wanted.push(1) })
    expect((await tr(chunk('them', 0))).map((l) => l.text)).toEqual(['大家好。'])
    await tr(chunk('them', 12_000))
    expect(co.seen.map((s) => s.fields.language)).toEqual(['zh', 'zh'])
    expect(wanted).toEqual([1])
    expect(pk.seen).toHaveLength(0)
  })
  it('SenseVoice fails twice on a track: the next reader keeps it, and it is reported once as never answering', async () => {
    const restore = quiet()
    try {
      const lid = await stub(() => whisperSays('', 'chinese', 0.99))
      const pf = await stub(() => ({ __status: 500 }))
      const co = await stub(() => cohereSays('大家 好。'))
      const main = await stub(() => whisperSays('never'))
      const failed: Array<{ track: string; never: boolean }> = []
      const tr = createTranscriber({ url: main.url, languages: () => ['zh', 'en'], lid: { url: lid.url }, sensevoice: { url: pf.url, onFailed: (f) => failed.push({ track: f.track, never: f.never }) }, cohere: { url: co.url } })
      expect((await tr(chunk('them', 0))).map((l) => l.text)).toEqual(['大家 好。'])
      expect(failed).toEqual([])
      expect((await tr(chunk('them', 12_000))).map((l) => l.text)).toEqual(['大家 好。'])
      expect(failed).toEqual([{ track: 'them', never: true }])
      expect((await tr(chunk('them', 24_000))).map((l) => l.text)).toEqual(['大家 好。'])
      expect(pf.seen).toHaveLength(2)
      expect(co.seen).toHaveLength(3)
    } finally { restore() }
  })
  it('a language not picked falls back through the same table (Parakeet for Swedish, whisper otherwise)', async () => {
    const lid = await stub((n) => whisperSays('', n === 0 ? 'swedish' : 'chinese', 0.99))
    const pf = await stub(() => senseVoiceSays('你好。', ['你', '好']))
    const co = await stub(() => cohereSays('Never.'))
    const pk = await stub(() => parakeetSays('God morgon allihop.'))
    const main = await stub(() => whisperSays('never'))
    const tr = createTranscriber({ url: main.url, languages: () => ['zh', 'en'], lid: { url: lid.url }, sensevoice: { url: pf.url }, cohere: { url: co.url }, parakeet: { url: pk.url } })
    expect((await tr(chunk('them', 0))).map((l) => l.text)).toEqual(['God morgon allihop.'])
    expect((await tr(chunk('them', 12_000))).map((l) => l.text)).toEqual(['你好。'])
    expect(pk.seen).toHaveLength(1)
    expect(pf.seen).toHaveLength(1)
    expect(co.seen).toHaveLength(0)
  })
  it('forced zh (one language picked): SenseVoice reads it told nothing; fallback is Cohere then whisper', async () => {
    const main = await stub(() => whisperSays('fallback', 'chinese'))
    const pf = await stub(() => senseVoiceSays('你好。', ['你', '好']))
    const co = await stub(() => cohereSays('你好。'))
    const tr = createTranscriber({ url: main.url, language: () => 'zh', sensevoice: { url: pf.url }, cohere: { url: co.url } })
    expect((await tr(chunk('them', 0))).map((l) => l.text)).toEqual(['你好。'])
    expect(pf.seen).toHaveLength(1)
    expect(pf.seen[0].fields.language).toBeUndefined()
    expect(co.seen).toHaveLength(0)
    expect(main.seen).toHaveLength(0)
  })
})

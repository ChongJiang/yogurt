import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { validateCatalog, type Catalog } from '@yogurt/picker'
import bundled from '../../catalog/catalog.json'
import licenses from '../../catalog/licenses.json'
import { SetupController, type SetupDeps } from '../src/main/setup'
import { fakeDownloadDeps } from '../src/main/fake'
import type { DownloadDeps } from '../src/main/downloader'

const catalog = bundled as unknown as Catalog
const file = (url: string) => decodeURIComponent(new URL(url).pathname.split('/').pop()!)
const PARAKEET = file(catalog.parakeet!.url)
const LID = 'ggml-base-q5_1.bin'
const BIG = 'ggml-large-v3-turbo-q5_0.bin'
const COHERE = file(catalog.cohere!.url)
const MODEL = file(catalog.sensevoice!.model.url)
const TOKENS = file(catalog.sensevoice!.tokens.url)

function recorder() {
  const asked: string[] = []
  const inner = fakeDownloadDeps({ stepMs: 0 })
  const download: DownloadDeps['download'] = async (url, dir, name, onProgress, signal) => {
    asked.push(name)
    return inner.download(url, dir, name, onProgress, signal)
  }
  return { asked, deps: { ...inner, download } as DownloadDeps }
}

function setup(over: Partial<SetupDeps> = {}, rec = recorder()) {
  const root = over.modelsDir ?? mkdtempSync(join(tmpdir(), 'yogurt-setup-lang-'))
  const c = new SetupController({
    getHardware: async () => ({ os: 'darwin', arch: 'arm64', cpuModel: 'Apple M1 Max', totalRamGB: 32, freeDiskGB: 500, gpu: { kind: 'unified', name: 'Apple M1 Max', vramGB: 24 } }),
    getCatalog: async () => catalog, modelsDir: root, download: rec.deps, sha256Override: 'FAKE', retryDelaysMs: [0, 0],
    parakeet: { off: () => null, wantsWhisper: () => false, quietPollMs: 1 }, ...over,
  })
  return { c, root, rec }
}

describe('SenseVoice-Small in the catalog', () => {
  it('is the 2024-07-17 int8 model with its tokens, pinned by revision and checksum, under the FunASR model licence', () => {
    const sv = catalog.sensevoice!
    expect(sv.id).toBe('sensevoice-small-zh-int8')
    expect(sv.model.url).toBe('https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/model.int8.onnx')
    expect(sv.model.bytes).toBe(239233841)
    expect(sv.model.sha256).toBe('c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51')
    expect(sv.tokens.bytes).toBe(315894)
    expect(sv.tokens.sha256).toBe('f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc')
    expect(sv.license).toBe('FunASR-Model-License-1.1')
    expect(sv.attribution).toContain('SenseVoice')
    expect(licenses).toContain(sv.license)
    expect(validateCatalog(bundled, licenses).ok).toBe(true)
    expect(validateCatalog(bundled, licenses.filter((l) => l !== sv.license)).ok).toBe(false)
  })
})

describe('the main languages decide what downloads', () => {
  it('中文 + English: whisper-base to hear the language, Cohere and SenseVoice; no Parakeet, no big whisper', async () => {
    const { c, rec, root } = setup({ languages: () => ['zh', 'en'] })
    await c.start()
    expect(c.state.phase).toBe('ready')
    expect(c.installed()).toMatchObject({ lid: join(root, 'asr', LID), asr: join(root, 'asr', LID) })
    expect(c.installed()!.parakeet).toBeUndefined()
    await c.idle()
    expect(rec.asked).not.toContain(PARAKEET)
    expect(rec.asked).not.toContain(BIG)
    expect(rec.asked).toContain(COHERE)
    expect(rec.asked).toContain(TOKENS)
    expect(rec.asked.filter((n) => n === MODEL)).toHaveLength(1)
    expect(rec.asked).toContain(LID)
    expect(c.installed()!.cohere).toContain(COHERE)
    expect(c.installed()!.sensevoice).toContain(join('asr', 'sensevoice', MODEL))
  })
  it('the next start finds everything in place and downloads nothing', async () => {
    const first = setup({ languages: () => ['zh', 'en'] })
    await first.c.start(); await first.c.idle()
    const again = setup({ languages: () => ['zh', 'en'], modelsDir: first.root })
    await again.c.start(); await again.c.idle()
    expect(again.rec.asked).not.toContain(COHERE)
    expect(again.rec.asked).not.toContain(PARAKEET)
    expect(again.rec.asked).not.toContain(TOKENS)
    expect(again.rec.asked).not.toContain(MODEL)
    expect(again.c.installed()!.sensevoice).toBeDefined()
    expect(again.c.installed()!.cohere).toBeDefined()
    expect(again.c.installed()!.lid).toBeDefined()
  })
  it('English alone keeps the old way (Parakeet), and does not fetch SenseVoice', async () => {
    const { c, rec } = setup({ languages: () => ['en'] })
    await c.start(); await c.idle()
    expect(rec.asked).toContain(PARAKEET)
    expect(rec.asked).toContain(LID)
    expect(rec.asked).not.toContain(TOKENS)
    expect(c.installed()!.sensevoice).toBeUndefined()
    expect(c.installed()!.parakeet).toContain(PARAKEET)
  })
  it('Chinese alone: old way plus SenseVoice, no Cohere', async () => {
    const { c, rec } = setup({ languages: () => ['zh'] })
    await c.start(); await c.idle()
    expect(rec.asked).toContain(PARAKEET)
    expect(rec.asked).toContain(TOKENS)
    expect(rec.asked).not.toContain(COHERE)
    expect(c.installed()!.sensevoice).toBeDefined()
  })
  it('中文 + Russian: Parakeet with its small whisper, SenseVoice too, no big whisper, no Cohere', async () => {
    const { c, rec } = setup({ languages: () => ['zh', 'ru'] })
    await c.start(); await c.idle()
    expect(rec.asked).toContain(PARAKEET)
    expect(rec.asked).toContain(LID)
    expect(rec.asked).toContain(TOKENS)
    expect(rec.asked).not.toContain(BIG)
    expect(rec.asked).not.toContain(COHERE)
    expect(c.installed()!.parakeet).toBeDefined()
    expect(c.installed()!.sensevoice).toBeDefined()
  })
})

describe('SenseVoice arrives on first need', () => {
  it('comes in the background, once, and says so', async () => {
    const { c, rec } = setup()
    const landed: number[] = []
    c.onSenseVoice(() => landed.push(1))
    await c.start(); await c.idle()
    expect(c.installed()!.sensevoice).toBeUndefined()
    c.wantSenseVoice(); c.wantSenseVoice()
    await c.idle()
    expect(rec.asked.filter((n) => n === TOKENS)).toHaveLength(1)
    expect(c.installed()!.sensevoice).toBeDefined()
    expect(landed).toEqual([1])
  })
})

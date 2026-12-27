import { createRequire } from 'node:module'
import { createServer, type ServerResponse } from 'node:http'
import { dirname, join } from 'node:path'
import { senseVoiceBody } from './sensevoice'

/**
 * sensevoice-server: SenseVoice-Small (int8, through sherpa-onnx-node) behind the same small HTTP API as
 * cohere-server, in a utility process of its own. The model stays loaded across chunks, and asr/server.ts starts,
 * checks and relaunches it like the others.
 *   GET /            → ok, once the model is loaded
 *   POST /inference  → file (16 kHz mono wav)
 *                    ← {"text": "大家好，今天…", "words": [{"text": "大", "start": 0.1, "end": 0.26}, …]}
 * The model sits at -m <model.int8.onnx>; tokens.txt sits next to it. SenseVoice writes punctuation and numbers
 * itself (inverse text normalization on), so no punctuation model is loaded.
 * Arguments as cohere-server takes them: -m MODEL --host H --port N [-t THREADS]
 */
const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined }
const threads = Number(arg('-t') ?? 4)

const answer = (res: ServerResponse, status: number, body: unknown) => {
  res.statusCode = status
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify(body))
}

async function main() {
  const modelPath = arg('-m')!
  const tokens = join(dirname(modelPath), 'tokens.txt')
  const require = createRequire(import.meta.url)
  const sherpa = require('sherpa-onnx-node') as {
    OfflineRecognizer: new (config: unknown) => { createStream: () => { acceptWaveform: (w: { samples: Float32Array; sampleRate: number }) => void }; decode: (s: unknown) => void; getResult: (s: unknown) => { text?: string; tokens?: string[]; timestamps?: number[]; durations?: number[] } }
  }
  const recognizer = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: { senseVoice: { model: modelPath, language: 'auto', useInverseTextNormalization: 1 }, tokens, numThreads: threads, provider: 'cpu', debug: 0 },
  })
  process.stderr.write(`sensevoice_backend_init_gpu: using CPU backend\n`)
  // one request at a time: the recognizer is shared across requests
  let queue: Promise<unknown> = Promise.resolve()
  const run = (pcm: Float32Array) => {
    const seconds = pcm.length / 16000
    const stream = recognizer.createStream()
    stream.acceptWaveform({ samples: pcm, sampleRate: 16000 })
    recognizer.decode(stream)
    return senseVoiceBody(recognizer.getResult(stream), seconds)
  }
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/') return void res.end('ok')
    if (req.method !== 'POST' || req.url !== '/inference') return answer(res, 404, { error: 'not found' })
    try {
      const parts: Buffer[] = []
      for await (const d of req) parts.push(d as Buffer)
      const form = await new Response(Buffer.concat(parts), { headers: { 'content-type': String(req.headers['content-type']) } }).formData()
      const file = form.get('file')
      if (!(file instanceof Blob)) return answer(res, 400, { error: 'needs a file' })
      // the wav Yogurt builds (transcribe.ts wavBytes): a 44-byte header, then 16-bit samples
      const wav = Buffer.from(await file.arrayBuffer())
      const pcm = new Float32Array((wav.length - 44) >> 1)
      for (let i = 0; i < pcm.length; i++) pcm[i] = wav.readInt16LE(44 + i * 2) / 32768
      const task = queue.then(() => run(pcm))
      queue = task.catch(() => {})
      const result = await task
      if (res.writableEnded) return
      answer(res, 200, result)
    } catch (e) { answer(res, 500, { error: e instanceof Error ? e.message : String(e) }) }
  })
  server.listen(Number(arg('--port')), arg('--host') ?? '127.0.0.1')
}

main().catch((e) => { process.stderr.write(`sensevoice-server could not start: ${e instanceof Error ? e.message : String(e)}\n`); process.exit(1) })

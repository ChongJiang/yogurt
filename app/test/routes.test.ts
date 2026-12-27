import { describe, expect, it } from 'vitest'
import { COHERE_LANGUAGES, codeOf, engineFor, enginesNeeded, ROUTES } from '../src/main/asr/routes'
import { PARAKEET_LANGUAGES } from '../src/main/asr/parakeet'

describe('the routing table', () => {
  it('sends the 13 languages of Cohere Transcribe 2 Nano to it first', () => {
    expect([...COHERE_LANGUAGES].sort()).toEqual(['ar', 'de', 'el', 'en', 'es', 'fr', 'it', 'ja', 'ko', 'nl', 'pl', 'pt', 'vi'])
  })
  it('sends Chinese to SenseVoice-Small first, then Cohere and whisper', () => {
    expect(ROUTES.zh).toEqual(['sensevoice', 'cohere', 'whisper'])
  })
  it('falls back to Parakeet where Parakeet covers the language, then whisper, which ends every list', () => {
    expect(ROUTES.es).toEqual(['cohere', 'parakeet', 'whisper'])
    expect(ROUTES.ja).toEqual(['cohere', 'whisper'])
    for (const [code, engines] of Object.entries(ROUTES)) {
      expect(engines.at(-1), code).toBe('whisper')
      expect(engines.includes('parakeet'), code).toBe(code in PARAKEET_LANGUAGES)
    }
  })
  it('sends English to Cohere too, Parakeet next: Cohere was more accurate on English in our eval', () => {
    expect(ROUTES.en).toEqual(['cohere', 'parakeet', 'whisper'])
  })
  it('gives every European language only Parakeet covers to Parakeet', () => {
    for (const code of ['bg', 'hr', 'cs', 'da', 'et', 'fi', 'hu', 'lv', 'lt', 'mt', 'sk', 'sl', 'sv', 'ru', 'uk', 'ro']) expect(ROUTES[code], code).toEqual(['parakeet', 'whisper'])
  })
})

describe('a language as a code', () => {
  it('reads codes, locales and the names whisper gives its guesses', () => {
    expect(codeOf('es')).toBe('es')
    expect(codeOf('ES')).toBe('es')
    expect(codeOf('pt-BR')).toBe('pt')
    expect(codeOf('spanish')).toBe('es')
    expect(codeOf('Japanese')).toBe('ja')
    expect(codeOf('slovenian')).toBe('sl')
    expect(codeOf('auto')).toBeNull()
    expect(codeOf(undefined)).toBeNull()
  })
})

describe('who reads a track', () => {
  it('Cohere for its languages once it is there, whether picked or heard', () => {
    expect(engineFor({ parakeet: true, cohere: true, language: 'es' })).toMatchObject({ engine: 'cohere', why: expect.stringContaining('es') })
    expect(engineFor({ parakeet: true, cohere: true, language: 'dutch' }).engine).toBe('cohere')
    expect(engineFor({ parakeet: false, cohere: true, language: 'ja' }).engine).toBe('cohere')
  })
  it('until Cohere is there, today\'s reader: Parakeet where it covers the language, whisper otherwise', () => {
    expect(engineFor({ parakeet: true, cohere: false, language: 'es' }).engine).toBe('parakeet')
    expect(engineFor({ parakeet: true, cohere: false, language: 'ja' }).engine).toBe('whisper')
  })
  it('the next one in the table when Cohere is skipped for a chunk or the track', () => {
    expect(engineFor({ parakeet: true, cohere: true, language: 'de', skip: 'cohere' }).engine).toBe('parakeet')
    expect(engineFor({ parakeet: true, cohere: true, language: 'ko', skip: 'cohere' }).engine).toBe('whisper')
  })
  it('the languages only Parakeet covers never go to Cohere', () => {
    expect(engineFor({ parakeet: true, cohere: true, language: 'swedish' }).engine).toBe('parakeet')
    expect(engineFor({ parakeet: true, cohere: true, language: 'hindi' }).engine).toBe('whisper')
  })
  it('whisper while the language is not known', () => {
    expect(engineFor({ parakeet: true, cohere: true }).engine).toBe('whisper')
  })
  it('SenseVoice for Chinese once it is there, and Cohere or whisper after it', () => {
    expect(engineFor({ parakeet: true, cohere: true, senseVoice: true, language: 'zh' })).toMatchObject({ engine: 'sensevoice', why: expect.stringContaining('zh') })
    expect(engineFor({ parakeet: true, cohere: true, senseVoice: false, language: 'zh' }).engine).toBe('cohere')
    expect(engineFor({ parakeet: true, cohere: false, senseVoice: false, language: 'zh' }).engine).toBe('whisper')
    expect(engineFor({ parakeet: true, cohere: true, senseVoice: true, language: 'zh', skip: 'sensevoice' }).engine).toBe('cohere')
    expect(engineFor({ parakeet: true, cohere: true, senseVoice: true, language: 'en' }).engine).toBe('cohere')
  })
  it('says which speech models a language set needs', () => {
    expect(enginesNeeded(['zh', 'en'])).toEqual({ senseVoice: true, cohere: true, parakeet: false, whisper: false, lid: true })
    expect(enginesNeeded(['en'])).toEqual({ senseVoice: false, cohere: true, parakeet: false, whisper: false, lid: false })
    expect(enginesNeeded(['zh'])).toEqual({ senseVoice: true, cohere: false, parakeet: false, whisper: false, lid: false })
    expect(enginesNeeded(['zh', 'ru'])).toEqual({ senseVoice: true, cohere: false, parakeet: true, whisper: false, lid: true })
    expect(enginesNeeded(['en', 'hi'])).toEqual({ senseVoice: false, cohere: true, parakeet: false, whisper: true, lid: true })
    expect(enginesNeeded([])).toEqual({ senseVoice: false, cohere: false, parakeet: false, whisper: false, lid: false })
  })
})

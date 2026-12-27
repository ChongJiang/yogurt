import { describe, expect, it } from 'vitest'
import { senseVoiceBody } from '../src/main/asr/sensevoice'

describe('sensevoice-server answers', () => {
  it('keeps the punctuated text and times each token from its start to the next one', () => {
    const body = senseVoiceBody(
      { text: '大家好，今天我们讨论产品计划。', tokens: ['大', '家', '好', '，', '今', '天', '我', '们', '讨', '论', '产', '品', '计', '划', '。'], timestamps: [0.1, 0.2, 0.3, 0.4, 0.7, 0.9, 1.0, 1.1, 1.2, 1.3, 1.5, 1.6, 1.8, 1.9, 2.1] },
      3,
    )
    expect(body.text).toBe('大家好，今天我们讨论产品计划。')
    expect(body.words.map((w) => w.text)).toEqual(['大', '家', '好', '，', '今', '天', '我', '们', '讨', '论', '产', '品', '计', '划', '。'])
    expect(body.words[0]).toEqual({ text: '大', start: 0.1, end: 0.2 })
    expect(body.words[3]).toEqual({ text: '，', start: 0.4, end: 0.7 })
    expect(body.words.at(-1)).toMatchObject({ text: '。', start: 2.1 })
    expect(body.words.at(-1)!.end).toBeCloseTo(2.3)
  })
  it('uses durations when they are given, and keeps the last token inside the audio', () => {
    const body = senseVoiceBody({ text: '你好世界', tokens: ['你', '好', '世', '界'], timestamps: [0.5, 1.0, 1.5, 1.8], durations: [0.2, 0.3, 0] }, 2)
    expect(body.text).toBe('你好世界')
    expect(body.words).toEqual([
      { text: '你', start: 0.5, end: 0.7 },
      { text: '好', start: 1.0, end: 1.3 },
      { text: '世', start: 1.5, end: 1.8 },
      { text: '界', start: 1.8, end: 2 },
    ])
  })
  it('no text: nothing; missing tokens or times are tolerated', () => {
    expect(senseVoiceBody({ text: '   ', tokens: ['x'], timestamps: [0] }, 10)).toEqual({ text: '', words: [] })
    const english = senseVoiceBody({ text: 'Hello everyone', tokens: ['H', 'ello', ' everyone'], timestamps: [0.1, 0.2, 0.4] }, 2).words
    expect(english.map((w) => [w.text, w.start])).toEqual([['H', 0.1], ['ello', 0.2], [' everyone', 0.4]])
    expect(english[0].end).toBeCloseTo(0.2)
    expect(english[1].end).toBeCloseTo(0.4)
    expect(english[2].end).toBeCloseTo(0.6)
    expect(senseVoiceBody({ text: '你好' }, 1)).toEqual({ text: '你好', words: [] })
    expect(senseVoiceBody({ text: '你好', tokens: ['你', '好'] }, 1).words).toEqual([{ text: '你', start: 0, end: 0.2 }, { text: '好', start: 0, end: 0.2 }])
  })
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { edit, initial, tokenize, transcript } from '../src/edl'
import { selectedText, copySelection, noCopy } from '../src/cleanCopy'
import { recognitionText } from '../src/recognitionText'
import { movieAdvice } from '../src/videoCheck'
const words = ['公开介绍。', '内部备注。', '谢谢。', 'Good', 'morning.'].map((text, i) => ({
  text,
  speaker: i < 3 ? '甲' : 'B',
  start: i,
  end: i + 1,
}))
const h = edit(initial(tokenize(words, 6)), { type: 'toggle', indices: [1] })
test('reversed clipboard range and full selection match retained speech, including punctuation', () => {
  assert.equal(selectedText(h.tokens, 2, 0), '甲　公开介绍。谢谢。')
  assert.equal(selectedText(h.tokens, 0, 5), transcript(h.tokens))
  assert.equal(selectedText(h.tokens, 0, 5), '甲　公开介绍。谢谢。\n\nB　Good morning.')
  assert.match(selectedText(edit(h, { type: 'undo' }).tokens, 0, 3), /内部备注/)
})
test('copying only deleted words or gaps never writes the clipboard', async () => {
  for (const i of [1, 5]) {
    const text = selectedText(h.tokens, i, i)
    assert.equal(text, '')
    const messages: string[] = []
    await copySelection(text, (v) => messages.push(v))
    assert.deepEqual(messages, [noCopy()])
  }
})
test('only explicit Simplified Chinese changes the glyphs without altering the clock', async () => {
  const input = [{ ...words[0], text: '歡迎收聽，讓我重說一遍。' }]
  assert.deepEqual(await recognitionText(input, 'zh'), [{ ...input[0], text: '欢迎收听，让我重说一遍。' }])
  assert.equal(await recognitionText(input, 'auto'), input)
  assert.equal(input[0].text, '歡迎收聽，讓我重說一遍。')
})
test('10-minute 1080p export preflight recommends 720p without disk and respects encoder limits', () => {
  const video = { width: 1920, height: 1080, fps: 30 }
  const r = movieAdvice(video, 600, false)
  assert.equal(r.rows[0].mb, 616.128)
  assert.equal(r.best?.value, 720)
  assert.equal(r.best?.mb, 279.168)
  assert.match(r.message, /400 MB/)
  assert.equal(movieAdvice(video, 600, true).best?.value, 1080)
  assert.equal(movieAdvice(video, 600, true, [480]).best?.value, 480)
  assert.equal(movieAdvice(video, 600, true, []).best, undefined)
  assert.equal(movieAdvice(video, 3600, false).best, undefined)
  assert.equal(movieAdvice({ ...video, width: 1080, height: 1920 }, 600, false).best?.height, 1280)
})

test('phone import guidance distinguishes HDR, missing HEVC decoding and a working SDR path', async () => {
  const { mediaNote } = await import('../src/videoCheck')
  const { setLanguage } = await import('../src/i18n')
  setLanguage('en')
  try {
    assert.match(mediaNote({ codec: 'hevc', hdr: true, decodable: true }), /HDR.*SDR.*XML/)
    assert.match(mediaNote({ codec: 'hevc', hdr: false, decodable: false }), /HEVC.*JSON.*FFmpeg/)
    assert.match(mediaNote({ codec: 'hevc', hdr: true, decodable: false }), /HEVC.*HDR/)
    assert.equal(mediaNote({ codec: 'avc', hdr: false, decodable: true }), '')
    assert.equal(mediaNote({ codec: 'hevc', hdr: false, decodable: true }), '')
    assert.equal(mediaNote(undefined), '')
  } finally {
    setLanguage('zh')
  }
  assert.match(mediaNote({ codec: 'hevc', hdr: true, decodable: true }), /原片/)
})

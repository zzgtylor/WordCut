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
    // The browser can keep HDR itself if it has a 10-bit encoder.
    const meta = { width: 1080, height: 1920, fps: 30 }
    const kept = mediaNote({
      codec: 'hevc',
      hdr: true,
      decodable: true,
      hdrVideo: { ...meta, formats: ['vp9'] },
    })
    assert.match(kept, /HDR.*choose.*HDR.*MP4/)
    assert.equal(mediaNote({ codec: 'avc', hdr: false, decodable: true }), '')
    assert.equal(mediaNote({ codec: 'hevc', hdr: false, decodable: true }), '')
    assert.equal(mediaNote(undefined), '')
  } finally {
    setLanguage('zh')
  }
  assert.match(mediaNote({ codec: 'hevc', hdr: true, decodable: true }), /原片/)
})

test('a later HDR clip and a blocked HEVC decoder are reported regardless of order', async (t) => {
  const { inspectVideos } = await import('../src/videoCheck')
  const { Input } = await import('mediabunny')
  const meta = { width: 1080, height: 1920, fps: 30 }
  const files = ['one.mp4', 'two.mov'].map((name) => new File(['bytes'], name))
  let n = 0,
    disposed = 0,
    unavailable = 1
  const original = Input.prototype.dispose
  t.mock.method(Input.prototype, 'dispose', function (this: InstanceType<typeof Input>) {
    disposed++
    original.call(this)
  })
  t.mock.method(Input.prototype, 'getPrimaryVideoTrack', async () => {
    const i = n++ % 2
    return {
      canDecode: async () => i !== unavailable,
      getCodec: async () => (i ? 'hevc' : 'avc'),
      hasHighDynamicRange: async () => !!i,
      getColorSpace: async () => ({ transfer: 'pq' }),
    }
  })
  const check = await inspectVideos(files, meta, 12)
  assert.equal(check?.decodable, false)
  assert.equal(check?.codec, 'hevc')
  assert.equal(check?.hdr, true)
  assert.deepEqual(check?.codecs, [])
  unavailable = 0
  const other = await inspectVideos(files, meta, 12)
  assert.equal(other?.decodable, false)
  assert.equal(other?.codec, 'avc')
  assert.equal(other?.hdr, true)
  assert.equal(other?.transfer, 'pq')
  assert.equal(disposed, 4)
  assert.equal(n, 4)
  await assert.rejects(inspectVideos(files, meta, 12, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(n, 4)
})

test('HDR export is offered for one whole HDR source with a 10-bit encoder', async (t) => {
  const { inspectVideos } = await import('../src/videoCheck')
  const { Input } = await import('mediabunny')
  const asked: string[] = []
  let supported = ['avc1', 'vp09']
  Object.defineProperty(globalThis, 'VideoEncoder', {
    configurable: true,
    value: class {
      static isConfigSupported = async (config: { codec: string; width: number; height: number }) => {
        asked.push([config.codec, config.width, config.height].join(' '))
        return { supported: supported.some((x) => config.codec.startsWith(x)), config }
      }
    },
  })
  t.after(() => Reflect.deleteProperty(globalThis, 'VideoEncoder'))
  let hdr = true
  t.mock.method(Input.prototype, 'getPrimaryVideoTrack', async () => ({
    canDecode: async () => true,
    getCodec: async () => 'hevc',
    hasHighDynamicRange: async () => hdr,
    getColorSpace: async () => ({ transfer: 'hlg' }),
    // An upright phone recording is stored on its side.
    getCodedWidth: async () => 1920,
    getCodedHeight: async () => 1080,
    getDisplayWidth: async () => 1080,
    getDisplayHeight: async () => 1920,
  }))
  const meta = { width: 1080, height: 1920, fps: 30 }
  const files = ['one.mov', 'two.mov'].map((name) => new File(['bytes'], name))
  const vp9 = { ...meta, formats: ['vp9'] }
  assert.deepEqual((await inspectVideos(files.slice(0, 1), meta, 12))?.hdrVideo, vp9)
  // The project may take its size from another video, which is no longer in the edit.
  const small = { width: 640, height: 480, fps: 30 }
  assert.deepEqual((await inspectVideos(files.slice(0, 1), small, 12))?.hdrVideo, vp9)
  assert.ok(asked.includes('vp09.02.40.10 1920 1080'))
  assert.equal((await inspectVideos(files, meta, 12))?.hdrVideo, undefined)
  hdr = false
  assert.equal((await inspectVideos(files.slice(0, 1), meta, 12))?.hdrVideo, undefined)
  hdr = true
  supported = ['avc1', 'vp09', 'hvc1']
  // The media library remembers its answer for each format, so ask about other ones.
  const both = (await inspectVideos(files.slice(0, 1), { ...meta, fps: 25 }, 12))?.hdrVideo
  assert.deepEqual(both?.formats, ['hevc', 'vp9'])
  supported = ['avc1']
  assert.equal((await inspectVideos(files.slice(0, 1), { ...meta, fps: 60 }, 12))?.hdrVideo, undefined)
})

test('preflight reads a real movie on import and can check a video timeline with only black frames', async () => {
  const { inspectVideos } = await import('../src/videoCheck')
  const { readFile } = await import('node:fs/promises')
  const file = new File([await readFile('public/examples/before.mp4')], 'movie.mp4')
  const check = await inspectVideos([file])
  assert.equal(check?.codec, 'avc')
  assert.ok(check && check.seconds > 10 && check.video.height > 0)
  assert.equal(check.hdr, false)
  const black = await inspectVideos([], check.video, 1)
  assert.equal(black?.decodable, true)
  assert.equal(black?.hdr, false)
  assert.equal(black?.seconds, 1)
  assert.equal(await inspectVideos([]), undefined)
})

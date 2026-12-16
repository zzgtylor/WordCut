import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { aacPresentationEnd, movieDurationPatches } from '../src/movieTiming'

const u32 = (n: number) => {
  const data = Buffer.alloc(4)
  data.writeUInt32BE(n >>> 0)
  return data
}
const box = (kind: string, ...data: Buffer[]) => {
  const payload = Buffer.concat(data)
  return Buffer.concat([u32(payload.length + 8), Buffer.from(kind), payload])
}

function movie(
  audio = 86400,
  video = 86400,
  opt: {
    large?: boolean
    empty?: number
    rate?: number
    fragmented?: boolean
    edits?: boolean
    repeat?: boolean
    tkhd?: number
    media?: number
    clock?: number
  } = {},
) {
  const width = opt.large ? 8 : 4
  const time = (n: number) => (width === 4 ? u32(n) : Buffer.concat([u32(n < 0 ? -1 : 0), u32(n)]))
  const prefix = Buffer.concat([u32(opt.large ? 0x01000000 : 0), time(0), time(0)])
  const head = box('mvhd', prefix, u32(48000), time(Math.max(video, audio)))
  const entry = (duration: number, start: number) =>
    Buffer.concat([time(duration), time(start), u32(opt.rate ?? 65536)])
  const edit = box(
    'edts',
    box(
      'elst',
      prefix.subarray(0, 4),
      u32(opt.empty ? 2 : 1),
      opt.empty ? entry(opt.empty, -1) : Buffer.alloc(0),
      entry(audio - (opt.empty ?? 0), 1024),
    ),
  )
  const track = (id: number, name: string, len: number, edits = false) =>
    box(
      'trak',
      box('tkhd', prefix, u32(id), u32(0), time(len)),
      edits ? edit : Buffer.alloc(0),
      box(
        'mdia',
        box('hdlr', u32(0), u32(0), Buffer.from(name)),
        name === 'soun' && opt.media !== undefined
          ? box('mdhd', prefix, u32(opt.clock ?? 48000), time(opt.media))
          : Buffer.alloc(0),
      ),
    )
  return box(
    'moov',
    head,
    track(7, 'vide', video),
    track(81, 'soun', opt.tkhd ?? audio, opt.edits !== false),
    opt.repeat ? track(99, 'soun', audio, true) : Buffer.alloc(0),
    opt.fragmented ? box('mvex') : Buffer.alloc(0),
  )
}
const file = (data: Buffer) =>
  new File(
    [new Uint8Array(box('ftyp')), new Uint8Array(box('mdat', Buffer.alloc(4000))), new Uint8Array(data)],
    'a.mp4',
  )

test('unedited phone AAC accepts a partial final packet only with matching media and track clocks', async () => {
  const gap = { rate: 48000, first: 0, missing: 325 }
  // Galaxy A3 records 505 packets. The second starts at sample 1349 and
  // the last decodes only 699 samples. There is no edit list.
  const end = 517445 / 48000
  const media = 517120
  const seconds = media / 48000
  const source = (opt = {}) => file(movie(media, 507359, { edits: false, media, ...opt }))
  for (const large of [true, false]) {
    const duration = await aacPresentationEnd(source({ large }), end, undefined, gap)
    assert.equal(duration, seconds)
  }
  assert.equal(await aacPresentationEnd(source(), end), end)
  assert.equal(await aacPresentationEnd(source(), end, undefined, { ...gap, first: 42 }), end)
  for (const opt of [
    { clock: 44100 },
    { tkhd: media - 100 },
    { media: undefined },
    { media: 0 },
    { fragmented: true },
    { repeat: true },
  ])
    assert.equal(await aacPresentationEnd(source(opt), end, undefined, gap), end)
  for (const bad of [media - 1, media + 1024, media + 5000])
    assert.equal(await aacPresentationEnd(source(), bad / 48000, undefined, gap), bad / 48000)
  assert.deepEqual(movieDurationPatches(movie(media, 507359, { edits: false, media }), 40, 10.77), [])
})

test('presentation length respects short AAC end edits, including a leading gap and 64-bit timestamps', async () => {
  for (const large of [true, false]) {
    const f = file(movie(86400, 86400, { large, empty: 100 }))
    f.arrayBuffer = async () => {
      throw Error('Do not read a whole movie')
    }
    assert.equal(await aacPresentationEnd(f, 1.81333333), 1.8)
    assert.equal(await aacPresentationEnd(file(movie(89280, 86400, { large })), 1.88), 1.86)
  }
})
test('a malformed, missing, multi-track or complex edit cannot trim source audio', async () => {
  for (const m of [
    movie(60000),
    movie(99000),
    movie(86400, 86400, { rate: 0 }),
    movie(86400, 86400, { edits: false }),
    movie(86400, 86400, { tkhd: 111 }),
    movie(86400, 86400, { repeat: true }),
    movie(86400, 86400, { fragmented: true }),
    Buffer.alloc(8),
    movie().subarray(0, 25),
    box('moov', u32(2), Buffer.from('mvhd')),
  ]) {
    assert.equal(await aacPresentationEnd(file(m), 1.815), 1.815)
  }
  await assert.rejects(aacPresentationEnd(file(movie()), 1.81, AbortSignal.abort()), { name: 'AbortError' })
  const demo = await readFile('public/examples/before.mp4')
  assert.equal(await aacPresentationEnd(new File([demo], 'demo.mp4'), 30), 30)
})
test('MP4 duration patches trim the encoded end only and retain whichever presentation track lasts longer', async () => {
  for (const large of [true, false]) {
    for (const video of [84600, 88800]) {
      const moov = movie(89000, video, { large })
      const old = Buffer.from(moov)
      const pos = 120021
      const patches = movieDurationPatches(moov, pos, 1.8)
      assert.deepEqual(moov, old)
      assert.equal(patches.length, 3)
      for (const p of patches) {
        assert.equal(p.type, 'write')
        assert.equal(p.data.byteLength, large ? 8 : 4)
        moov.set(p.data, p.position - pos)
      }
      assert.deepEqual(moov, movie(86400, video, { large }))
      assert.equal(await aacPresentationEnd(file(moov), 89000 / 48000), 1.8)
    }
  }
})
test('no edit writes are made for a non-padded or ambiguous movie', () => {
  for (const data of [
    movie(),
    movie(87000, 86400, { edits: false }),
    movie(87000, 86400, { empty: 100 }),
    Buffer.alloc(4),
  ]) {
    assert.deepEqual(movieDurationPatches(data, 40, 1.8), [])
  }
})

import { InputAudioTrack } from 'mediabunny'
import { makeTrack } from '../src/media'
test('native AAC may decode complete packets or honor the edit, without moving picture or keeping the padded tail', async (t) => {
  const bytes = await readFile('public/examples/before.mp4')
  const start = bytes.indexOf('moov') - 4
  const moov = bytes.subarray(start, start + bytes.readUInt32BE(start))
  for (const part of movieDurationPatches(moov, start, 29.98)) bytes.set(part.data, part.position)
  const f = new File([bytes], 'presentation.mp4')
  assert.equal(await aacPresentationEnd(f, 30), 29.98)
  t.mock.method(InputAudioTrack.prototype, 'canDecode', async () => false)
  const original = Object.getOwnPropertyDescriptor(globalThis, 'OfflineAudioContext')
  let seconds = 30
  Object.defineProperty(globalThis, 'OfflineAudioContext', {
    configurable: true,
    value: class {
      async decodeAudioData() {
        const length = Math.round(seconds * 48000)
        return {
          length,
          sampleRate: 48000,
          numberOfChannels: 1,
          duration: seconds,
          getChannelData: () => new Float32Array(length).fill(0.25),
        }
      }
    },
  })
  try {
    for (const length of [30, 29.98]) {
      seconds = length
      const track = await makeTrack(f)
      assert.equal(track.duration, 30)
      const end = Math.round(29.98 * 48000)
      assert.deepEqual(Array.from((await track.buffer.read(end - 1, end + 1))[0]), [0.25, 0])
    }
    seconds = 29.975
    await assert.rejects(makeTrack(f), /完整解码|complete audio/)
  } finally {
    if (original) Object.defineProperty(globalThis, 'OfflineAudioContext', original)
    else Reflect.deleteProperty(globalThis, 'OfflineAudioContext')
  }
})

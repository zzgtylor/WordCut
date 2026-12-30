import { test } from 'node:test'
import { doubtful } from '../src/doubt'
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import {
  fileSpec,
  jobRequest,
  LIMIT,
  MAX_OUTPUT,
  parseAsr,
  sendBlocks,
  toBase64,
  fromBase64,
  validateRenderDocument,
} from '../src/cloudProtocol'
import { cloudGateway } from '../cloud/worker'
import { remoteEdit } from '../src/cloudClient'
import { createRenderEngine } from '../src/remoteRender'
import { buildPlan, edit, initial, tokenize } from '../src/edl'
import { encodeWav } from '../src/wav'
import { loudnessMeter } from '../src/soundCleanup'
import { activeCues } from '../src/captionStyle'
import type { Track } from '../src/project'
import type { AudioSource } from '../src/source'

const site = 'https://work.test'
const secret = 'private-'.repeat(6)
const spec = { bytes: 4000, ext: 'mp3' }
test('a cloud transfer discloses only the size and extension and has a bounded amount of in-flight data', async () => {
  const media = new File([new Uint8Array(4000)], 'private customer.MP3', { type: 'audio/mpeg' })
  assert.deepEqual(fileSpec(media), spec)
  assert.deepEqual(jobRequest({ task: 'transcribe', lang: 'en', files: [spec] }), {
    task: 'transcribe',
    lang: 'en',
    files: [spec],
  })
  for (const bad of [
    null,
    {},
    { task: 'transcribe', lang: 'fr', files: [spec] },
    { task: 'render', format: 'script', files: [spec] },
    { task: 'transcribe', lang: 'zh', files: [] },
    { task: 'transcribe', lang: 'zh', files: [{ ...spec, bytes: 0 }] },
    { task: 'transcribe', lang: 'zh', files: [{ ...spec, bytes: LIMIT + 1 }] },
    { task: 'transcribe', lang: 'zh', files: [{ ...spec, ext: '../wav' }] },
    { task: 'transcribe', lang: 'auto', files: [spec, spec] },
    { task: 'render', format: 'wav', files: [{ ...spec, bytes: LIMIT }, spec] },
  ])
    assert.throws(() => jobRequest(bad))
  assert.throws(() => fileSpec(new File(['abc'], 'file.exe')))
  let sent = 0
  const data = new Blob([new Uint8Array(700000)])
  const ac = new AbortController()
  await sendBlocks(
    data,
    async (chunk) => {
      assert.ok(chunk.byteLength <= 256 * 1024)
      sent += chunk.byteLength
    },
    ac.signal,
  )
  assert.equal(sent, data.size)
  let calls = 0
  await assert.rejects(
    sendBlocks(
      data,
      async () => {
        calls++
        ac.abort()
      },
      ac.signal,
    ),
    { name: 'AbortError' },
  )
  assert.equal(calls, 1)
})
test('Cloudflare Whisper word timing is validated and never fabricated from segment text', () => {
  const good = { word: ' Hello', start: 0, end: 1 }
  assert.deepEqual(parseAsr({ segments: [{ words: [good, { word: ' 走', start: 1, end: 1.8 }] }] }), [
    { text: 'Hello', timestamp: [0, 1] },
    { text: '走', timestamp: [1, 1.8] },
  ])
  assert.deepEqual(parseAsr({ segments: [], text: '' }), [])
  assert.throws(() => parseAsr({ segments: [{ text: 'missing times' }], text: 'missing times' }))
  for (const w of [
    null,
    { ...good, start: -1 },
    { ...good, end: NaN },
    { ...good, end: -1 },
    { ...good, word: 5 },
  ])
    assert.throws(() => parseAsr({ segments: [{ words: [w] }] }))
})
test('the cloud API fails closed and cannot be called cross-site, even with a valid cookie', async () => {
  const one = (path: string, init?: RequestInit, key = secret) =>
    cloudGateway(new Request(site + '/api/cloud/' + path, init), { WORDCUT_ACCESS: key })
  const origin = { Origin: site }
  const unlock = (token: string, key?: string) =>
    one('unlock', { method: 'POST', headers: { ...origin, Authorization: 'Bearer ' + token } }, key)
  assert.equal((await unlock('invalid')).status, 401)
  assert.equal((await unlock('', '')).status, 503)
  assert.equal(
    (
      await one('unlock', {
        method: 'POST',
        headers: { Origin: 'https://bad.test', Authorization: 'Bearer ' + secret },
      })
    ).status,
    403,
  )
  const grant = await unlock(secret)
  assert.equal(grant.status, 200)
  const set = grant.headers.get('set-cookie')!
  for (const attr of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) assert.ok(set.includes(attr))
  assert.ok(!set.includes(secret))
  const cookie = set.split(';')[0]
  assert.equal((await one('session', { headers: { cookie } })).status, 200)
  assert.equal((await one('session', { headers: { cookie: cookie + 'a' } })).status, 401)
  assert.equal((await one('session', { headers: { cookie } }, 'changed'.repeat(8))).status, 401)
  assert.equal((await one('run', { headers: { ...origin, Upgrade: 'websocket' } })).status, 401)
  assert.equal(
    (await one('run', { headers: { Origin: 'https://bad.test', cookie, Upgrade: 'websocket' } })).status,
    403,
  )
  const status = await one('health')
  assert.equal(status.status, 200)
  assert.match(status.headers.get('cache-control')!, /no-store/)
  assert.ok(!(await status.text()).includes(secret))
  assert.equal((await one('other')).status, 404)
  const logout = await one('lock', { method: 'POST', headers: { ...origin, cookie } })
  assert.match(logout.headers.get('set-cookie')!, /Max-Age=0/)
})

test('a local launch form uses a one-way POST and redirects without a credential in the URL', async () => {
  const post = (code: string, origin = 'null', mode = 'navigate') =>
    cloudGateway(
      new Request(site + '/api/cloud/connect', {
        method: 'POST',
        headers: { origin, 'Sec-Fetch-Mode': mode, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ code }),
      }),
      { WORDCUT_ACCESS: secret },
    )
  assert.equal((await post(secret, 'https://other.test')).status, 403)
  assert.equal((await post(secret, 'null', 'cors')).status, 403)
  assert.equal((await post('a'.repeat(3000))).status, 413)
  assert.equal((await post('no')).status, 401)
  const result = await post(secret)
  assert.equal(result.status, 303)
  assert.equal(result.headers.get('location'), '/')
  const set = result.headers.get('set-cookie')!
  assert.ok(set.includes('HttpOnly') && set.includes('Secure') && !set.includes(secret))
  assert.match(result.headers.get('cache-control')!, /no-store/)
})

test('cloud render protocol strictly validates framing, audio cleanup, caption style and redacted documents', () => {
  const edl = { ext: 'json', bytes: 250 }
  const video = { ext: 'mp4', bytes: 4000 }
  const validMp4 = jobRequest({
    task: 'render',
    format: 'mp4',
    files: [edl, video],
    resolution: 1080,
    framing: { shape: '9:16', focus: 0.25 },
    cleanup: { noise: true, loudness: true },
    burn: { theme: 'outline', size: 'large', position: 'middle', names: false, safe: true },
  })
  assert.deepEqual(validMp4, {
    task: 'render',
    format: 'mp4',
    files: [edl, video],
    resolution: 1080,
    framing: { shape: '9:16', focus: 0.25 },
    cleanup: { noise: true, loudness: true },
    burn: { theme: 'outline', size: 'large', position: 'middle', names: false, safe: true },
  })
  assert.deepEqual(
    jobRequest({
      task: 'render',
      format: 'wav',
      files: [edl, spec],
      cleanup: { noise: false, loudness: true },
    }),
    {
      task: 'render',
      format: 'wav',
      files: [edl, spec],
      resolution: 720,
      cleanup: { noise: false, loudness: true },
    },
  )

  for (const invalidReq of [
    { task: 'transcribe', lang: 'en', files: [spec], extra: true },
    { task: 'transcribe', lang: 'en', files: [{ ...spec, name: 'secret.mp3' }] },
    { task: 'render', format: 'mp4', files: [edl, video], unknownKey: 1 },
    { task: 'render', format: 'mp4', files: [edl, video], framing: { shape: '9:16', focus: -0.01 } },
    { task: 'render', format: 'mp4', files: [edl, video], framing: { shape: '9:16', focus: 1.01 } },
    { task: 'render', format: 'mp4', files: [edl, video], framing: { shape: '9:16', focus: NaN } },
    { task: 'render', format: 'mp4', files: [edl, video], framing: { shape: '21:9', focus: 0.5 } },
    { task: 'render', format: 'mp4', files: [edl, video], framing: { shape: '9:16', focus: 0.5, extra: 1 } },
    { task: 'render', format: 'wav', files: [edl, spec], framing: { shape: '1:1', focus: 0.5 } },
    { task: 'render', format: 'mp3', files: [edl, spec], framing: { shape: '1:1', focus: 0.5 } },
    { task: 'render', format: 'mp4', files: [edl, video], cleanup: { noise: true, loudness: 'yes' } },
    { task: 'render', format: 'mp4', files: [edl, video], cleanup: { noise: true, loudness: false, gain: 6 } },
    {
      task: 'render',
      format: 'mp4',
      files: [edl, video],
      burn: { theme: 'ink', size: 'medium', position: 'bottom', names: true },
    },
    {
      task: 'render',
      format: 'mp4',
      files: [edl, video],
      burn: { theme: 'neon', size: 'medium', position: 'bottom', names: false },
    },
    {
      task: 'render',
      format: 'mp4',
      files: [edl, video],
      burn: { theme: 'ink', size: 'xl', position: 'bottom', names: false },
    },
    {
      task: 'render',
      format: 'mp4',
      files: [edl, video],
      burn: { theme: 'ink', size: 'medium', position: 'left', names: false },
    },
    {
      task: 'render',
      format: 'mp4',
      files: [edl, video],
      burn: { theme: 'ink', size: 'medium', position: 'bottom', names: false, extra: true },
    },
    {
      task: 'render',
      format: 'wav',
      files: [edl, spec],
      burn: { theme: 'ink', size: 'medium', position: 'bottom', names: false },
    },
  ]) {
    assert.throws(() => jobRequest(invalidReq))
  }

  const hash = 'a'.repeat(64)
  const baseDoc = () => ({
    format: 'wordcut-edl',
    version: 5,
    title: '',
    audio: { name: 'source', sha256: hash, duration: 4 },
    assets: [{ name: 'source', sha256: hash, duration: 4 }],
    sequence: [{ asset: 0, start: 0, end: 4 }],
    tokens: [
      { kind: 'word', text: 'x', speaker: '1', deleted: false, start: 0, end: 1 },
      { kind: 'pause', text: '', speaker: '1', deleted: false, start: 1, end: 2 },
      { kind: 'word', text: 'x', speaker: '1', deleted: true, start: 2, end: 4 },
    ],
  })
  validateRenderDocument(baseDoc(), false)

  const unredactedWhenBurnOff = baseDoc()
  unredactedWhenBurnOff.tokens[0].text = 'Retained'
  assert.throws(() => validateRenderDocument(unredactedWhenBurnOff, false))

  const validBurnDoc = baseDoc()
  validBurnDoc.tokens[0] = {
    ...validBurnDoc.tokens[0],
    text: 'Retained',
    spaceBefore: true,
  } as (typeof validBurnDoc.tokens)[number]
  validateRenderDocument(validBurnDoc, true)

  const deletedTextLeak = structuredClone(validBurnDoc)
  deletedTextLeak.tokens[2].text = 'DeletedSecret'
  assert.throws(() => validateRenderDocument(deletedTextLeak, true))

  const mediaOnlyLeak = structuredClone(validBurnDoc)
  mediaOnlyLeak.tokens[0] = {
    ...mediaOnlyLeak.tokens[0],
    text: 'ClipLabel',
    mediaOnly: true,
  } as (typeof validBurnDoc.tokens)[number]
  assert.throws(() => validateRenderDocument(mediaOnlyLeak, true))

  for (const [index, flag] of [[0, 'Alice'], [1, true], [2, true]] as const) {
    const forged = structuredClone(validBurnDoc)
    Object.assign(forged.tokens[index], { captionBreak: flag })
    assert.throws(() => validateRenderDocument(forged, true))
  }
  const noConsent = baseDoc()
  Object.assign(noConsent.tokens[0], { captionBreak: true })
  assert.throws(() => validateRenderDocument(noConsent))

  const speakerLeak = structuredClone(validBurnDoc)
  speakerLeak.tokens[0].speaker = 'Alice'
  assert.throws(() => validateRenderDocument(speakerLeak, true))

  const chapterLeak = structuredClone(validBurnDoc)
  ;(chapterLeak.tokens[0] as Record<string, unknown>).chapter = 'Chapter 1'
  assert.throws(() => validateRenderDocument(chapterLeak, true))

  const originalTextLeak = structuredClone(validBurnDoc)
  ;(originalTextLeak.tokens[0] as Record<string, unknown>).originalText = 'OldSpelling'
  assert.throws(() => validateRenderDocument(originalTextLeak, true))

  const filenameLeak = structuredClone(validBurnDoc)
  filenameLeak.assets[0].name = 'interview.mp4'
  filenameLeak.audio.name = 'interview.mp4'
  assert.throws(() => validateRenderDocument(filenameLeak, true))

  const historyLeak = { ...structuredClone(validBurnDoc), history: [] }
  assert.throws(() => validateRenderDocument(historyLeak, true))
})

test('remoteRender executes real cleanTrack audio cleanup for WAV, MP3 and MP4 and forwards framing and opt-in captions to encodeMp4', async () => {
  const rate = 24000
  const seconds = 12
  let seed = 7
  const samples = Float32Array.from({ length: seconds * rate }, (_, i) => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    const hiss = 0.03 * ((2 * seed) / 2147483648 - 1)
    const t = i / rate
    return t % 3 < 2 ? hiss + 0.03 * Math.sin(2 * Math.PI * 440 * t) : hiss
  })
  const rawSource: AudioSource = {
    sampleRate: rate,
    numberOfChannels: 1,
    length: samples.length,
    duration: seconds,
    peaks: new Float32Array(240),
    read: async (a, b) => [samples.slice(a, b)],
  }
  const wavBlob = await encodeWav(rawSource, [{ start: 0, end: seconds }])
  const wavBytes = new Uint8Array(await wavBlob.arrayBuffer())
  const hash = createHash('sha256').update(wavBytes).digest('hex')
  const wavFile = new File([wavBytes], 'private-recording.wav', { type: 'audio/wav' })

  const baseTokens = tokenize(
    Array.from({ length: 4 }, (_, i) => ({
      text: i === 2 ? 'DeletedSecret' : 'Word' + i,
      start: 3 * i,
      end: 3 * i + 2,
      speaker: 'Alice',
    })),
    seconds,
  )
  const edited = edit(initial(baseTokens), { type: 'toggle', indices: [4] })
  edited.tokens[0].originalText = 'PrivateOriginal'
  edited.tokens[0].chapter = 'PrivateChapter'

  const audioTrack = {
    title: 'Private Project',
    name: wavFile.name,
    hash,
    duration: seconds,
    demo: false,
    file: wavFile,
    buffer: rawSource,
  } as Track

  async function runEngine(
    engine: ReturnType<typeof createRenderEngine>,
    input: ReturnType<typeof remoteEdit>,
  ) {
    assert.deepEqual(await engine.init(input.request), { data: null })
    for (const blob of input.files) {
      const data = new Uint8Array(await blob.arrayBuffer())
      for (let at = 0; at < data.length; at += 256 * 1024) {
        const chunk = data.subarray(at, at + 256 * 1024)
        assert.deepEqual(await engine.write(toBase64(chunk)), { data: null })
      }
    }
    const prep = await engine.prepare(undefined)
    if ('error' in prep) return prep
    const totalSize = (await engine.finish(undefined)).data as number
    assert.ok(totalSize > 0)
    const parts: Uint8Array[] = []
    let readBytes = 0
    while (readBytes < totalSize) {
      const block = (await engine.read(undefined)).data as string
      const decoded = fromBase64(block)
      parts.push(decoded)
      readBytes += decoded.byteLength
    }
    const out = new Uint8Array(totalSize)
    let pos = 0
    for (const p of parts) {
      out.set(p, pos)
      pos += p.byteLength
    }
    return { bytes: out }
  }

  function decodePcm16Mono(wav: Uint8Array) {
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
    const count = (wav.byteLength - 44) / 2
    return Float32Array.from({ length: count }, (_, i) => view.getInt16(44 + i * 2, true) / 32768)
  }
  const rmsDb = (pcm: Float32Array, fromSec: number, toSec: number) => {
    const sub = pcm.subarray(Math.round(fromSec * rate), Math.round(toSec * rate))
    return 10 * Math.log10(sub.reduce((s, v) => s + v * v, 0) / sub.length)
  }

  const defaultEngine = createRenderEngine()
  const rawWavRes = await runEngine(defaultEngine, remoteEdit(audioTrack, edited.tokens, 'wav', 720))
  assert.ok('bytes' in rawWavRes)
  const cleanWavRes = await runEngine(
    defaultEngine,
    remoteEdit(audioTrack, edited.tokens, 'wav', 720, { cleanup: { noise: true, loudness: true } }),
  )
  assert.ok('bytes' in cleanWavRes)

  const rawPcm = decodePcm16Mono(rawWavRes.bytes)
  const cleanPcm = decodePcm16Mono(cleanWavRes.bytes)
  const meter = loudnessMeter(rate, 2)
  meter.add([cleanPcm, cleanPcm])
  assert.ok(Math.abs(meter.result() + 16) < 0.8, `expected -16 LUFS, got ${meter.result()}`)
  // Even after +11 dB loudness boost to -16 LUFS, noise reduction suppresses the steady hiss relative to speech.
  const rawSnr = rmsDb(rawPcm, 0.5, 1.5) - rmsDb(rawPcm, 2.2, 2.8)
  const cleanSnr = rmsDb(cleanPcm, 0.5, 1.5) - rmsDb(cleanPcm, 2.2, 2.8)
  assert.ok(cleanSnr - rawSnr > 8, `expected >8 dB SNR improvement, got ${cleanSnr - rawSnr}`)

  const cleanMp3Res = await runEngine(
    defaultEngine,
    remoteEdit(audioTrack, edited.tokens, 'mp3', 720, { cleanup: { noise: true, loudness: true } }),
  )
  assert.ok('bytes' in cleanMp3Res)
  assert.ok(cleanMp3Res.bytes.byteLength > 1000)

  let capturedMp4:
    | {
        resolution: unknown
        burn: unknown
        framing: unknown
        maximum: unknown
        loudness: number
      }
    | undefined
  const mp4File = new File([wavBytes], 'camera-clip.mp4', { type: 'video/mp4' })
  const videoTrack: Track = {
    ...audioTrack,
    name: mp4File.name,
    file: mp4File,
    video: { width: 1920, height: 1080, fps: 30 },
  }
  const mp4Engine = createRenderEngine({
    makeTrack: async () => ({ ...videoTrack }),
    encodeMp4: async (renderedTrack, renderedPlan, _p, _s, _w, resolution, burn, _hdr, framing, maximum) => {
      const planes = await renderedTrack.buffer.read(0, Math.round(renderedPlan.clips[0].end * rate))
      const m = loudnessMeter(rate, 2)
      m.add([planes[0], planes[0]])
      capturedMp4 = { resolution, burn, framing, maximum, loudness: m.result() }
      return new Blob([new Uint8Array([0, 0, 0, 24])], { type: 'video/mp4' })
    },
  })
  const mp4Input = remoteEdit(videoTrack, edited.tokens, 'mp4', 720, {
    framing: { shape: '9:16', focus: 0.2 },
    cleanup: { noise: false, loudness: true },
    burn: { theme: 'gold', size: 'large', position: 'top', names: true, safe: true },
    captionConsent: true,
  })
  const mp4Res = await runEngine(mp4Engine, mp4Input)
  assert.ok('bytes' in mp4Res)
  assert.ok(capturedMp4)
  assert.equal(capturedMp4.resolution, 720)
  assert.deepEqual(capturedMp4.framing, { shape: '9:16', focus: 0.2 })
  assert.equal(capturedMp4.maximum, MAX_OUTPUT)
  assert.ok(Math.abs(capturedMp4.loudness + 16) < 0.8)
  const burnArg = capturedMp4.burn as NonNullable<Parameters<typeof import('../src/videoExport').encodeMp4>[6]>
  assert.deepEqual(burnArg.style, {
    theme: 'gold',
    size: 'large',
    position: 'top',
    names: false,
    safe: true,
  })
  const cueText = burnArg.rows.map((r) => activeCues(burnArg.rows, (r.start + r.end) / 2, burnArg.style.names)).join(' ')
  assert.match(cueText, /Word0/)
  assert.match(cueText, /Word3/)
  assert.doesNotMatch(cueText, /DeletedSecret/)
  assert.doesNotMatch(cueText, /Alice/)
  assert.doesNotMatch(cueText, /\[1\]/)

  // Forged EDL carrying unredacted text when burn is off is rejected before rendering.
  let invokedOnForged = false
  const strictEngine = createRenderEngine({
    makeTrack: async () => ({ ...videoTrack }),
    encodeMp4: async () => {
      invokedOnForged = true
      return new Blob(['x'])
    },
  })
  const forgedDoc = JSON.parse(await mp4Input.files[0].text())
  const forgedBlob = new Blob([JSON.stringify(forgedDoc)])
  const noBurnReq = jobRequest({
    task: 'render',
    format: 'mp4',
    resolution: 720,
    files: [{ ext: 'json', bytes: forgedBlob.size }, fileSpec(mp4File)],
  })
  const forgedRes = await runEngine(strictEngine, { request: noBurnReq, files: [forgedBlob, mp4File] })
  assert.deepEqual(forgedRes, { error: 'protocol' })
  assert.equal(invokedOnForged, false)
})

test('untimed segments protect gaps through remote alignment and JSON', async () => {
  const engine = createRenderEngine({
    makeTrack: async () => ({ duration: 6, buffer: { peaks: new Float32Array() } }) as Track,
  })
  await engine.init({ task: 'transcribe', lang: 'en', files: [{ ext: 'wav', bytes: 1 }] })
  await engine.write('AA==')
  assert.equal((await engine.prepare(undefined)).data, 1)
  const missing = { text: 'lost' }
  const chunks = parseAsr({
    segments: [
      missing,
      { words: [{ word: 'a', start: 1, end: 2 }] },
      missing,
      { words: [{ word: 'b', start: 4, end: 5 }] },
      missing,
    ],
  })
  await engine.align({ i: 0, chunks: JSON.parse(JSON.stringify(chunks)) })
  const { words } = JSON.parse(JSON.stringify((await engine.finish(undefined)).data))
  assert.deepEqual(
    tokenize(words, 6).map((t) => (t.kind === 'pause' ? t.reviewBefore : t.text)),
    [true, 'a', true, 'b', true],
  )
})

for (const labels of [
  ['一'.repeat(119) + '🌙最终不同意'],
  ['同意', '不同意'],
  ['规范化', '合并'],
  ['导入', '字段'],
  ['This is a long sentence. '.repeat(6) + 'Do not sign.'],
]) {
  test('wire to encoder preserves subtitles ' + labels[0].slice(0, 5), async () => {
    const { cues } = await import('../src/exports')
    const file = new File(['stub'], 'private-name.mp4')
    const track = {
      file,
      name: file.name,
      title: 'private-title',
      hash: 'a'.repeat(64),
      duration: labels.length,
      video: { width: 320, height: 180, fps: 30 },
      buffer: {
        duration: labels.length,
        sampleRate: 8000,
        length: 8000 * labels.length,
        numberOfChannels: 1,
        peaks: new Float32Array(),
        read: async (a: number, b: number) => [new Float32Array(b - a)],
      },
    } as Track
    let tokens = tokenize(
      labels.map((text, i) => ({
        text,
        speaker: labels[0] === '规范化' ? ['张 三', '张  三'][i] : 'private-speaker' + i,
        start: i,
        end: i + 1,
      })),
      track.duration,
    )
    if (labels[0] === '导入') {
      const { projectData, openDocument } = await import('../src/project')
      const doc = JSON.parse(
        projectData({ ...track, assets: [track], sequence: [{ asset: 0, start: 0, end: 2 }] }, tokens),
      )
      assert.equal(doc.version, 5)
      Object.assign(doc.tokens[0], { clipStart: 0.3, clipEnd: 0.7 })
      tokens = openDocument(doc, track).tokens
      assert.equal('clipStart' in tokens[0] || 'clipEnd' in tokens[0], false)
    }
    const input = remoteEdit(track, tokens, 'mp4', 720, {
      captionConsent: true,
      burn: { theme: 'gold', size: 'medium', position: 'top', names: false },
    })
    assert.doesNotMatch(await input.files[0].text(), /private-|张|clipStart|clipEnd/)
    if (labels[0] === '导入') {
      for (const field of ['clipStart', 'clipEnd']) {
        const wire = JSON.parse(await input.files[0].text())
        validateRenderDocument(wire, true)
        wire.tokens[0][field] = 0.5
        assert.throws(() => validateRenderDocument(wire, true))
      }
    }
    const view = (rows: ReturnType<typeof cues>) =>
      rows.map(({ text, start, end }) => ({ text, start, end }))
    let captured
    const engine = createRenderEngine({
      makeTrack: async () => track,
      encodeMp4: async (...args) => {
        captured = view(args[6]!.rows)
        return new Blob(['mp4'])
      },
    })
    await engine.init(JSON.parse(JSON.stringify(input.request)))
    for (const f of input.files) await engine.write(toBase64(new Uint8Array(await f.arrayBuffer())))
    assert.deepEqual(await engine.prepare(undefined), { data: 0 })
    const local = view(cues(tokens, buildPlan(tokens, track.duration)))
    if (labels[0] === '规范化') assert.equal(local.length, 1)
    assert.deepEqual(captured, local)
  })
}

const firstTimed = { word: 'Before', start: 0, end: 1 }
const lastTimed = { word: 'after', start: 2, end: 3 }
const point = { word: 'Sir', start: 1.4, end: 1.4 }
const mark = { word: '。', start: 1.2, end: 1.8 }
const blank = { ...mark, word: ' ' }

async function alignedTranscript(segments: unknown[], speech = true, text?: string) {
  const { readFile } = await import('node:fs/promises')
  const { inspectGaps } = await import('../src/intake')
  const sampleRate = 24000
  const data = new Float32Array(3 * sampleRate)
  if (speech) {
    const wav = await readFile('public/voice/before.wav')
    const offset = wav.indexOf('data') + 8 + Math.round(2.18 * sampleRate) * 2
    for (let i = 0; i < 4560; i++) data[33600 + i] = wav.readInt16LE(offset + 2 * i) / 32768 / 50
    assert.ok(data.some(Boolean))
  }
  const buffer: AudioSource = {
    sampleRate,
    numberOfChannels: 1,
    length: data.length,
    duration: 3,
    peaks: new Float32Array(),
    read: async (a, b) => [data.slice(a, b)],
  }
  const engine = createRenderEngine({ makeTrack: async () => ({ duration: 3, buffer }) as Track })
  await engine.init({ task: 'transcribe', lang: 'en', files: [{ ext: 'wav', bytes: 1 }] })
  await engine.write('AA==')
  assert.equal((await engine.prepare(undefined)).data, 1)
  const chunks = parseAsr({ segments, text })
  await engine.align({ i: 0, chunks: JSON.parse(JSON.stringify(chunks)) })
  const { words } = JSON.parse(JSON.stringify((await engine.finish(undefined)).data))
  return inspectGaps(tokenize(words, 3), buffer)
}

for (const [name, middle] of [
  ['empty', []],
  ['blank', [blank]],
  ['punctuation', [mark]],
  ['zero duration', [point]],
  ['missing clocks', [{ word: 'Sir' }]],
] as const) {
  test('quiet Sir stays in an ASR gap with ' + name, async () => {
    const lost = { text: 'Sir', words: middle }
    const tokens = await alignedTranscript([{ words: [firstTimed] }, lost, { words: [lastTimed] }])
    const { gapStatus } = await import('../src/edl')
    const { roughItems, selectRows, roughAction } = await import('../src/rough')
    const rows = roughItems(tokens)
    const selected = selectRows(new Set(), rows, true)
    const rough = edit(
      initial(tokens),
      roughAction(
        rows.filter((r) => selected.has(r.id)),
        0.3,
        { threshold: 0.8 },
      ),
    )
    assert.deepEqual(buildPlan(rough.tokens, 3).cuts, [])
    const shortened = edit(initial(tokens), { type: 'shorten', indices: [1], keep: 0.3, threshold: 0.8 })
    assert.deepEqual(buildPlan(shortened.tokens, 3).cuts, [])
    assert.equal(gapStatus(tokens[1], 0.8, 0.3), 'review')
    assert.deepEqual(
      tokens.filter((t) => t.kind === 'word').map((t) => [t.start, t.end]),
      [
        [0, 1],
        [2, 3],
      ],
    )
    assert.throws(() => parseAsr({ segments: [lost] }), /timing/)
    const ends = await alignedTranscript([
      lost,
      { words: [mark, { word: 'middle', start: 1, end: 2 }] },
      lost,
    ])
    assert.deepEqual(
      ends.map((t) => (t.kind === 'pause' ? t.reviewBefore : t.kind)),
      [true, 'word', true],
    )
  })
}
test('partial ASR timing retains aligned words and protects omitted speech', async () => {
  for (const middle of [[], [point], [blank], [mark], [{ word: 'Sir', start: 1.4, end: null }]]) {
    const tokens = await alignedTranscript([
      { text: 'Before Sir after', words: [firstTimed, ...middle, lastTimed] },
    ])
    assert.deepEqual(
      tokens.map((t) => [t.start, t.end, !!t.reviewBefore]),
      [
        [0, 1, false],
        [1, 2, true],
        [2, 3, false],
      ],
    )
  }
})
test('ordinary ASR punctuation cannot occupy a silent gap or block shortening', async () => {
  const tokens = await alignedTranscript(
    [{ text: 'Before。 after', words: [firstTimed, mark, lastTimed] }],
    false,
  )
  assert.deepEqual(
    tokens.map((t) => t.text),
    ['Before。', '', 'after'],
  )
  const { gapStatus } = await import('../src/edl')
  assert.equal(gapStatus(tokens[1], 0.8, 0.3), 'ready')
  const shortened = edit(initial(tokens), { type: 'shorten', indices: [1], keep: 0.3, threshold: 0.8 })
  assert.deepEqual(buildPlan(shortened.tokens, 3).cuts, [{ start: 1.15, end: 1.85 }])
})

test('punctuation cannot swallow pending ASR review, including repeated speech', async () => {
  const gap = await alignedTranscript([
    { words: [firstTimed] },
    { text: 'Sir' },
    { words: [mark, lastTimed] },
  ])
  assert.equal(gap[1].reviewBefore, true)
  const both = await alignedTranscript([{ text: 'Sir Sir', words: [{ word: 'Sir', start: 1, end: 2 }] }])
  assert.deepEqual(
    both.map((t) => (t.kind === 'pause' ? t.reviewBefore : t.text)),
    [true, 'Sir', true],
  )
})

for (const [left, negation, right, text] of [
  ['我', '不', '同意', '我不同意'],
  ['I do', 'not', 'agree', 'I do not agree'],
]) {
  for (const clock of [{ start: 1, end: 1 }, {}, { start: 1, end: null }]) {
    test('cloud preserves negation through captions ' + text + JSON.stringify(clock), async () => {
      const { openCloudTranscript } = await import('../src/cloudClient')
      const { cues } = await import('../src/exports')
      const { doubtful } = await import('../src/doubt')
      const file = new File(['x'], 'speech.wav')
      const track = {
        file,
        duration: 2,
        hash: 'b'.repeat(64),
        buffer: {
          duration: 2,
          sampleRate: 8000,
          length: 16000,
          numberOfChannels: 1,
          peaks: new Float32Array(),
          read: async (a: number, b: number) => [new Float32Array(b - a)],
        },
      } as Track
      const engine = createRenderEngine({ makeTrack: async () => track })
      await engine.init({ task: 'transcribe', lang: 'en', files: [{ ext: 'wav', bytes: 1 }] })
      await engine.write('eA==')
      assert.equal((await engine.prepare(undefined)).data, 1)
      const words = [
        { word: left, start: 0, end: 1 },
        { word: negation, ...clock },
        { word: right, start: 1, end: 2 },
      ]
      const chunks = parseAsr({ segments: [{ text, words }] })
      await engine.align({ i: 0, chunks: JSON.parse(JSON.stringify(chunks)) })
      const transcript = JSON.parse(JSON.stringify((await engine.finish(undefined)).data))
      const { tokens } = await openCloudTranscript(
        file,
        transcript,
        new AbortController().signal,
        async () => track,
      )
      assert.deepEqual(
        tokens.map((t) => [t.start, t.end]),
        [
          [0, 1],
          [1, 2],
        ],
      )
      assert.equal(tokens[1].text, negation + (negation === 'not' ? ' ' : '') + right)
      assert.equal(doubtful(tokens[1]), true)
      assert.equal(
        cues(tokens, buildPlan(tokens, 2))
          .map((c) => c.text)
          .join(''),
        text,
      )
    })
  }
}

test('top-level transcript protects the quiet missing Sir even without segment text', async () => {
  const { gapStatus } = await import('../src/edl')
  for (const segments of [
    [{ words: [firstTimed, lastTimed] }],
    [
      { text: 'Before', words: [firstTimed] },
      { text: 'after', words: [lastTimed] },
    ],
  ]) {
    for (const omitted of [true, false]) {
      const tokens = await alignedTranscript(
        segments,
        omitted,
        omitted ? 'Before Sir after' : 'Before after',
      )
      assert.equal(gapStatus(tokens[1], 0.8, 0.3), omitted ? 'review' : 'ready')
      const shortened = edit(initial(tokens), { type: 'shorten', indices: [1], keep: 0.3, threshold: 0.8 })
      assert.deepEqual(buildPlan(shortened.tokens, 3).cuts, omitted ? [] : [{ start: 1.15, end: 1.85 }])
    }
  }
})

test('no silent loss at the beginning or end of continuous speech', async () => {
  const yes = { word: 'agree', start: 0, end: 3 }
  for (const at of [0, 3]) {
    for (const word of [{ word: 'not' }, { word: 'not', start: at, end: at }]) {
      const words = at ? [yes, word] : [word, yes]
      const tokens = await alignedTranscript([{ words }], false)
      assert.deepEqual(
        tokens.map((t) => [t.text, t.start, t.end, t.unsure]),
        [[at ? 'agree not' : 'not agree', 0, 3, true]],
      )
    }
  }
})

async function exportedSpeech(duration: number, inputs: unknown[]) {
  const { openCloudTranscript } = await import('../src/cloudClient')
  const { captions, cues } = await import('../src/exports')
  const file = new File(['x'], 'speech.wav')
  const track = {
    file,
    duration,
    hash: 'b'.repeat(64),
    buffer: {
      duration,
      sampleRate: 8000,
      length: duration * 8000,
      numberOfChannels: 1,
      peaks: new Float32Array(),
      read: async (a: number, b: number) => [new Float32Array(b - a)],
    },
  } as Track
  const engine = createRenderEngine({ makeTrack: async () => track })
  await engine.init({ task: 'transcribe', lang: 'en', files: [{ ext: 'wav', bytes: 1 }] })
  await engine.write('eA==')
  assert.equal((await engine.prepare(undefined)).data, inputs.length)

  for (const [i, input] of inputs.entries()) {
    const chunks = parseAsr(input)
    await engine.align({ i, chunks: JSON.parse(JSON.stringify(chunks)) })
  }
  const transcript = JSON.parse(JSON.stringify((await engine.finish(undefined)).data))
  const { tokens } = await openCloudTranscript(
    file,
    transcript,
    new AbortController().signal,
    async () => track,
  )

  const plan = buildPlan(tokens, duration)
  return {
    words: tokens.filter((t) => t.kind === 'word'),
    text: cues(tokens, plan)
      .map((c) => c.text)
      .join(''),
    srt: captions(tokens, plan, 'srt'),
    vtt: captions(tokens, plan, 'vtt'),
  }
}

for (const [left, negative, right, expected] of [
  ['我', '不', '同意', '我不同意'],
  ['I do', 'not', 'agree', 'I do not agree'],
]) {
  for (const level of ['segment', 'response', 'both']) {
    test('continuous omission ' + level + expected, async () => {
      const words = [
        { word: left, start: 0, end: 1 },
        { word: right, start: 1, end: 2 },
      ]
      const result = await exportedSpeech(2, [
        {
          text: level === 'segment' ? undefined : expected,
          segments: [{ text: level === 'response' ? undefined : expected, words }],
        },
      ])
      assert.equal(result.text, expected)
      assert.ok(result.srt.includes(expected))
      assert.ok(result.vtt.includes(expected))
      assert.deepEqual(
        result.words.map((w) => [w.start, w.end]),
        [
          [0, 1],
          [1, 2],
        ],
      )
      assert.ok(result.words.some(doubtful))
    })
  }
  for (const at of [19.75, 20, 20.15]) {
    for (const mode of ['single', 'both', 'first only', 'second only', 'different lengths']) {
      test('overlap negation ' + expected + ' ' + at + ' ' + mode, async () => {
        const duration = mode === 'single' ? 30 : 32
        const inputs = (duration === 30 ? [0] : [0, 18]).map((offset) => {
          const include = offset ? mode !== 'first only' : mode !== 'second only'
          const time = at - offset
          const extra = mode === 'different lengths' && offset ? 0.06 : 0
          return {
            segments: [
              {
                words: [
                  { word: left, start: time - 0.3 - extra, end: time },
                  ...(include ? [{ word: negative, start: time, end: time }] : []),
                  { word: right, start: time, end: time + 0.15 + extra },
                ],
              },
            ],
          }
        })
        const result = await exportedSpeech(duration, inputs)
        assert.equal(result.text, expected)
        assert.equal(result.words.length, 2)
        assert.ok(result.words.some(doubtful))
        assert.ok(result.srt.includes(expected))
        assert.ok(result.vtt.includes(expected))
      })
    }
  }
}

test('uncertain omissions do not copy punctuation, unrelated clauses or ambiguous repeats', async () => {
  for (const text of ['我，我同意', '我。另一段文字！同意', '我???同意', '完全无关']) {
    const words = [
      { word: '我', start: 0, end: 1 },
      { word: '同意', start: 1, end: 2 },
    ]
    const result = await exportedSpeech(2, [{ text, segments: [{ words }] }])
    assert.equal(result.text, '我同意')
    if (text !== '我???同意') assert.ok(result.words.some(doubtful))
  }
})

for (const [left, negative, right, expected] of [
  ['我', '不', '同意', '我不同意'],
  ['I do', 'not', 'agree', 'I do not agree'],
]) {
  test('shorter overlap and a separately timed negative stay singular ' + expected, async () => {
    const before = { word: left, start: 19.45, end: 19.75 }
    const point = { word: negative, start: 19.75, end: 19.75 }
    const after = { word: right, start: 19.75, end: 19.9 }
    const both = [before, point, after]
    const timed = [{ ...before, end: 19.7 }, { ...point, start: 19.7 }, after]
    for (const [first, second] of [
      [both, [after]],
      [both, [point, after]],
      [[before, point], both],
      [both, timed],
      [timed, both],
      [both, [before, after]],
      [[before, after], both],
    ]) {
      const result = await exportedSpeech(32, [
        { segments: [{ words: first }] },
        { segments: [{ words: second.map((w) => ({ ...w, start: w.start - 18, end: w.end - 18 })) }] },
      ])
      assert.equal(result.text, expected, JSON.stringify([first, second]))
    }
    const plain = await exportedSpeech(
      32,
      [0, 18].map((offset) => ({
        segments: [
          { words: [before, after].map((w) => ({ ...w, start: w.start - offset, end: w.end - offset })) },
        ],
      })),
    )
    assert.equal(plain.text, left === '我' ? '我同意' : 'I do agree')
  })
}

test('a single full-text omission survives an overlap even when only one pass reports it', async () => {
  for (const source of [0, 18]) {
    const inputs = [0, 18].map((offset) => ({
      text: source === offset ? '我不同意' : undefined,
      segments: [
        {
          words: [
            { word: '我', start: 19.45 - offset, end: 19.75 - offset },
            { word: '同意', start: 19.75 - offset, end: 19.9 - offset },
          ],
        },
      ],
    }))
    const result = await exportedSpeech(32, inputs)
    assert.equal(result.text, '我不同意')
    assert.ok(result.words.some(doubtful))
  }
})

test('only matching, delimited source fragments between continuous anchors can be restored', async () => {
  const words = [
    { word: 'I do', start: 0, end: 1 },
    { word: 'agree', start: 1, end: 2 },
  ]
  for (const text of [
    'I do not not agree',
    'I doNOTagree',
    'I do. Not agree',
    'Someone said I do NOT agree yesterday',
  ]) {
    const result = await exportedSpeech(2, [{ text, segments: [{ words }] }])
    assert.equal(result.text, 'I do agree')
    assert.ok(result.words.some(doubtful))
  }
  const conflict = await exportedSpeech(2, [
    { text: 'I do never agree', segments: [{ text: 'I do not agree', words }] },
  ])
  assert.equal(conflict.text, 'I do agree')
  assert.ok(conflict.words.some(doubtful))
  const original = await exportedSpeech(2, [{ text: 'I do NOT agree', segments: [{ words }] }])
  assert.equal(original.text, 'I do NOT agree')
})

test('identical anchor onset survives unequal clock lengths and no repeated point', async () => {
  for (const [left, point, right, expected] of [
    ['我', '不', '同意', '我不同意'],
    ['I do', 'not', 'agree', 'I do not agree'],
  ]) {
    const inputs = [0, 18].map((offset) => ({
      segments: [
        {
          words: [
            { word: left, start: 19.45 - offset, end: 19.75 - offset },
            ...(offset ? [] : [{ word: point, start: 19.75, end: 19.75 }]),
            { word: right, start: 19.75 - offset, end: (offset ? 20.15 : 19.9) - offset },
          ],
        },
      ],
    }))
    const result = await exportedSpeech(32, inputs)
    assert.equal(result.text, expected)
    assert.ok(result.words.some(doubtful))
  }
})

test('local alignment also keeps a shared tick when the next window omits it', async () => {
  const { alignedWords, mergeWindow, windows } = await import('../src/localAsrAudio')
  const [first, second] = windows(0, 32)
  const out = alignedWords(
    [
      { text: '我', timestamp: [19.45, 19.75] },
      { text: '不', timestamp: [19.75, 19.75] },
      { text: '同意', timestamp: [19.75, 19.9] },
    ],
    first,
    'A',
  )
  const next = alignedWords(
    [
      { text: '我', timestamp: [1.45, 1.75] },
      { text: '同意', timestamp: [1.75, 1.9] },
    ],
    second,
    'A',
  )
  mergeWindow(out, next, second.from)
  assert.equal(out.map((w) => w.text).join(''), '我不同意')
})

test('a unique omitted lexical unit retains its source spelling without absorbing a repeated phrase', async () => {
  const words = [
    { word: '我', start: 0, end: 1 },
    { word: '同意', start: 1, end: 2 },
  ]
  for (const [text, expected] of [
    ['我没有同意', '我没有同意'],
    ['我不不同意', '我同意'],
    ['我没有没有同意', '我同意'],
  ]) {
    const result = await exportedSpeech(2, [{ text, segments: [{ words }] }])
    assert.equal(result.text, expected)
    assert.ok(result.words.some(doubtful))
  }
})

test('a complete competing reading across the same anchors requires review', async () => {
  const words = [
    { word: '我', start: 0, end: 1 },
    { word: '同意', start: 1, end: 2 },
  ]
  for (const [text, segment] of [
    ['我同意', '我不同意'],
    ['我不同意', '我同意'],
  ]) {
    const result = await exportedSpeech(2, [{ text, segments: [{ text: segment, words }] }])
    assert.equal(result.text, '我同意')
    assert.ok(result.words.some(doubtful))
  }
})

for (const [left, part, right, phrase, repeated] of [
  ['我', '不', '同意', '我不同意', '我不不同意'],
  ['I do', 'not', 'agree', 'I do not agree', 'I do not not agree'],
]) {
  const prefix = phrase.slice(0, -right.length).trim()
  const first = { word: left, start: 19.4, end: 19.8 }
  const last = { word: right, start: 19.8, end: 20 }
  const point = { word: part, start: 19.8, end: 19.8 }
  const fused = { ...first, word: prefix }
  const separate = [{ ...first, end: 19.7 }, { word: part, start: 19.7, end: 19.78 }, last]
  const partial = [first, { word: part }]
  const full = [first, point, last]
  const twice = [fused, { ...point, end: 19.86 }, { ...last, start: 19.86 }]
  const terminalPoint = [first, point]
  const shiftedEnd = [
    { ...first, end: 19.72 },
    { ...point, start: 19.72, end: 19.82 },
    { ...last, start: 19.82 },
  ]
  const splitRepeat = [
    { ...first, end: 19.7 },
    { ...point, start: 19.7 },
    { ...last, word: repeated.slice(prefix.length).trim() },
  ]
  const fusedRepeat = [{ ...first, word: repeated.slice(0, -right.length).trim() }, last]
  const suffix = left === '我' ? '撤销' : 'today'
  const sentence = phrase + (left === '我' ? '' : ' ') + suffix
  const tail = { word: suffix, start: 20, end: 20.36 }
  const split = [first, { ...last, word: phrase.slice(left.length).trim() }]
  const regular = [fused, last, tail]
  for (const [name, primary, second, expected, mark] of [
    ['missing', regular, [first, { ...last, end: 19.98 }, { ...tail, start: 19.98 }], sentence, 0],
    ['split', regular, [...split, tail], sentence, 0],
    ['split onset', [fused, last], [{ ...first, start: 19.32 }, split[1]], phrase, 0.2],
    ['point', regular, [...full, tail], sentence, 0],
    ['repeat', [...twice, tail], [...splitRepeat, tail], repeated + sentence.slice(phrase.length), 0],
  ] as const) {
    test('continuous sentence clocks ' + name + ' ' + sentence, async () => {
      for (const shift of [0, -0.08, 0.04, 0.08]) {
        const shifted = second.map((w) => ({ ...w, start: w.start + shift, end: w.end + shift }))
        for (const pair of [
          [primary, shifted],
          [shifted, primary],
        ]) {
          const inputs = pair.map((run, i) => ({
            text: expected,
            segments: [
              {
                words: run.map((w) => ({
                  ...w,
                  start: w.start + mark - i * 18,
                  end: w.end + mark - i * 18,
                })),
              },
            ],
          }))
          const result = await exportedSpeech(32, inputs)
          assert.equal(result.text, expected, JSON.stringify(inputs))
          for (const file of [result.srt, result.vtt])
            assert.equal(file.trim().split(/\r?\n/).at(-1), '[说话人 1] ' + expected)
          assert.ok(
            pair.some(
              (run) =>
                run.length === result.words.length &&
                run.every(
                  (w, i) =>
                    Math.abs(w.start + mark - result.words[i].start) < 1e-6 &&
                    Math.abs(w.end + mark - result.words[i].end) < 1e-6,
                ),
            ),
            JSON.stringify(result.words),
          )
        }
      }
    })
  }
  for (const [name, a, b, expected] of [
    ['different word boundaries', [fused, last], [first, last], phrase],
    ['different boundary and end', [fused, last], [first, { ...last, end: 20.02 }], phrase],
    ['short clock gap', separate, full, phrase],
    ['short gap after common clock', separate, [separate[0], point, last], phrase],
    ['repeated with point', twice, [fused, point, last], repeated],
    ['missing tail', partial, full, phrase],
    ['missing tail timed', partial, separate, phrase],
    ['missing tail no point', partial, [first, last], phrase],
    ['truncated untimed endpoint', partial, shiftedEnd, phrase],
    ['truncated point endpoint', terminalPoint, shiftedEnd, phrase],
    ['fully timed different segmentation', twice, splitRepeat, repeated],
    ['fused repetition', fusedRepeat, [fused, point, last], repeated],
    ['actual repeated speech', twice, twice, repeated],
  ] as const) {
    test('seam transcript ' + name + ' ' + phrase, async () => {
      for (const pair of [
        [a, b],
        [b, a],
      ]) {
        const inputs = pair.map((words, i) => ({
          text: words === partial || words === terminalPoint ? prefix : expected,
          segments: [
            {
              words: words.map((w) =>
                'start' in w ? { ...w, start: w.start - i * 18, end: w.end - i * 18 } : w,
              ),
            },
          ],
        }))
        const result = await exportedSpeech(32, inputs)
        assert.equal(result.text, expected, JSON.stringify(inputs))
        for (const file of [result.srt, result.vtt])
          assert.equal(file.trim().split(/\r?\n/).at(-1), '[说话人 1] ' + expected)
        if (a === separate || b === separate) assert.equal(result.words.length, 3)
      }
    })

    test('one tick drift ' + name + ' ' + phrase, async () => {
      for (const boundary of [19.8, 19.9, 20, 20.12, 20.24]) {
        for (const drift of [-0.02, 0, 0.02]) {
          for (const whole of [false, true]) {
            for (const pair of [
              [a, b],
              [b, a],
            ]) {
              const inputs = pair.map((words, i) => {
                const delta = boundary - 19.8 - i * 18
                return {
                  text: words === partial || words === terminalPoint ? prefix : expected,
                  segments: [
                    {
                      words: words.map((w, k) =>
                        'start' in w
                          ? {
                              ...w,
                              start: w.start + delta + (whole || !k ? i * drift : 0),
                              end: w.end + delta + (whole ? i * drift : 0),
                            }
                          : w,
                      ),
                    },
                  ],
                }
              })
              const result = await exportedSpeech(32, inputs)
              assert.equal(result.text, expected, JSON.stringify(inputs))
              for (const file of [result.srt, result.vtt])
                assert.equal(file.trim().split(/\r?\n/).at(-1), '[说话人 1] ' + expected)
              if (a === separate || b === separate) assert.equal(result.words.length, 3)
            }
          }
        }
      }
    })
  }
}

test('short untimed word before a retained word survives rough cut, manual delete and undo', async () => {
  const { readFile } = await import('node:fs/promises')
  const { openCloudTranscript } = await import('../src/cloudClient')
  const { planPauseEdit } = await import('../src/autoPause')
  const { fromTrack } = await import('../src/sequence')
  const { roughItems, selectRows, roughAction } = await import('../src/rough')
  const { captions } = await import('../src/exports')
  const { makeTrack } = await import('../src/media')
  const { encodeWav } = await import('../src/wav')

  const raw = await readFile(new URL('../public/voice/before.wav', import.meta.url))
  const real = await makeTrack(new File([raw], 'before.wav', { type: 'audio/wav' }))
  const sr = real.buffer.sampleRate
  const [sirClip] = await real.buffer.read(Math.round(2.18 * sr), Math.round(2.37 * sr))
  const pcm = new Float32Array(sr * 2)
  pcm.set(sirClip, Math.round(1.04 * sr))
  const wav = await encodeWav(
    {
      numberOfChannels: 1,
      duration: 2,
      sampleRate: sr,
      length: pcm.length,
      peaks: new Float32Array(),
      read: async (a, b) => [pcm.slice(a, b)],
    },
    [{ start: 0, end: 2 }],
  )
  const file = new File([wav], 'known-speech.wav', { type: 'audio/wav' })
  const buf = Buffer.from(await wav.arrayBuffer())
  const energy = (bytes: Buffer) => {
    let sum = 0
    for (let i = bytes.indexOf('data') + 8; i < bytes.length - 1; i += 2) {
      const v = bytes.readInt16LE(i) / 32768
      sum += v * v
    }
    return sum
  }
  const fullEnergy = energy(buf)
  assert.ok(fullEnergy > 1)

  for (const omitEntry of [false, true]) {
    for (const gap of [0.3, 0.4, 0.45]) {
      const engine = createRenderEngine()
      assert.equal(
        (await engine.init({ task: 'transcribe', lang: 'en', files: [{ ext: 'wav', bytes: file.size }] })).error,
        undefined,
      )
      for (let at = 0; at < buf.length; at += 32768)
        assert.equal((await engine.write(buf.subarray(at, at + 32768).toString('base64'))).error, undefined)
      assert.equal((await engine.prepare(undefined)).data, 1)
      const text = 'Whether um Sir Frederick'
      const words = [
        { word: 'Whether', start: 0, end: 0.7 },
        { word: 'um', start: 0.7, end: 1.0 },
        ...(omitEntry ? [] : [{ word: 'Sir' }]),
        { word: 'Frederick', start: 1.0 + gap, end: 2.0 },
      ]
      const chunks = parseAsr({ text, segments: [{ text, words }] })
      assert.equal((await engine.align({ i: 0, chunks })).error, undefined)
      const transcript = (await engine.finish(undefined)).data as any
      const { tokens, track } = await openCloudTranscript(file, transcript, new AbortController().signal)
      try {
        const rows = roughItems(tokens, [], { threshold: 0.8, keep: 0.3 })
        const checked = selectRows(new Set(), rows, true)
        const rough = edit(
          initial(tokens),
          roughAction(rows.filter((r) => checked.has(r.id)), 0.3, { threshold: 0.8 }),
        )
        const roughPlan = buildPlan(rough.tokens, track.duration)
        const roughWav = Buffer.from(await (await encodeWav(track.buffer, roughPlan.clips)).arrayBuffer())
        assert.ok(
          energy(roughWav) > fullEnergy * 0.95,
          `rough cut swallowed Sir audio (omitEntry=${omitEntry}, gap=${gap}, cuts=${JSON.stringify(roughPlan.cuts)})`,
        )
        if (!omitEntry && gap <= 0.4) {
          assert.ok(captions(rough.tokens, roughPlan, 'srt').includes('Sir'))
        }
        assert.deepEqual(buildPlan(edit(rough, { type: 'undo' }).tokens, track.duration).cuts, [])

        const umIdx = tokens.findIndex((t) => t.text === 'um')
        const manualAction = await planPauseEdit(fromTrack(tokens, track.duration), [umIdx], track.buffer)
        const manual = edit(initial(tokens), manualAction)
        const manualPlan = buildPlan(manual.tokens, track.duration)
        const manualWav = Buffer.from(await (await encodeWav(track.buffer, manualPlan.clips)).arrayBuffer())
        assert.ok(
          energy(manualWav) > fullEnergy * 0.95,
          `manual delete swallowed Sir audio (omitEntry=${omitEntry}, gap=${gap}, cuts=${JSON.stringify(manualPlan.cuts)})`,
        )
        assert.deepEqual(buildPlan(edit(manual, { type: 'undo' }).tokens, track.duration).cuts, [])
      } finally {
        track.buffer.dispose?.()
      }
    }
  }
  real.buffer.dispose?.()
})

test('zero-duration, partial-clock and omitted Sir survive local cut, v5 reopen, cloud render and single-word confirmation', async () => {
  const { readFile } = await import('node:fs/promises')
  const { openCloudTranscript, remoteEdit } = await import('../src/cloudClient')
  const { planPauseEdit } = await import('../src/autoPause')
  const { fromTrack } = await import('../src/sequence')
  const { openDocument, projectData } = await import('../src/project')
  const { replaceText, selectionIssue } = await import('../src/textTiming')
  const { encodeWav } = await import('../src/wav')

  const raw = await readFile(new URL('../public/voice/before.wav', import.meta.url))
  const file = new File([raw], 'before.wav', { type: 'audio/wav' })
  const aligned = JSON.parse(await readFile(new URL('../public/voice/words.json', import.meta.url), 'utf8')) as {
    text: string
    start: number
    end: number
  }[]
  const text = aligned.map((w) => w.text).join(' ')
  const variants: [string, (w: { text: string; start: number; end: number }) => object | null][] = [
    ['zero-duration', (w) => ({ word: w.text, start: w.start, end: w.start })],
    ['no-clock', (w) => ({ word: w.text })],
    ['start-only', (w) => ({ word: w.text, start: w.start })],
    ['end-only', (w) => ({ word: w.text, end: w.end })],
    ['omitted', () => null],
  ]

  for (const [label, transform] of variants) {
    const engine = createRenderEngine()
    assert.equal(
      (await engine.init({ task: 'transcribe', lang: 'en', files: [{ ext: 'wav', bytes: file.size }] })).error,
      undefined,
    )
    for (let at = 0; at < raw.length; at += 32768)
      assert.equal((await engine.write(raw.subarray(at, at + 32768).toString('base64'))).error, undefined)
    assert.equal((await engine.prepare(undefined)).data, 1)
    const words = aligned.flatMap((w) => {
      if (w.text !== 'Sir') return [{ word: w.text, start: w.start, end: w.end }]
      const replaced = transform(w)
      return replaced ? [replaced] : []
    })
    const chunks = parseAsr({ text, segments: [{ text, words }] })
    assert.equal((await engine.align({ i: 0, chunks })).error, undefined)
    const transcript = (await engine.finish(undefined)).data as any
    const { tokens, track } = await openCloudTranscript(file, transcript, new AbortController().signal)
    try {
      const whetherIdx = tokens.findIndex((t) => t.text === 'whether')
      const nextIdx = whetherIdx + 1
      assert.ok(whetherIdx >= 0 && tokens[nextIdx]?.kind === 'word')

      const baseDoc = fromTrack(tokens, track.duration)
      assert.equal(selectionIssue(baseDoc, nextIdx, nextIdx), '', `${label}: single-word edit blocked`)
      assert.notEqual(selectionIssue(baseDoc, whetherIdx, nextIdx), '', `${label}: cross-gap edit must block`)
      const confirmed = replaceText(baseDoc, nextIdx, nextIdx, tokens[nextIdx].text)
      assert.equal(confirmed.tokens[nextIdx].unsure, undefined)

      const action = await planPauseEdit(confirmed, [whetherIdx], track.buffer)
      const after = edit(initial(confirmed.tokens), action)
      const localPlan = buildPlan(after.tokens, track.duration)
      const retainedLocal = localPlan.clips.reduce(
        (s, r) => s + Math.max(0, Math.min(2.37, r.end) - Math.max(2.18, r.start)),
        0,
      )
      assert.ok(retainedLocal > 0.185, `${label}: local retained ${retainedLocal}s`)

      const v5Json = JSON.parse(projectData({ ...track, sequence: confirmed.sequence, assets: [track] }, after.tokens))
      const reopened = openDocument(v5Json, track)
      const v5Plan = buildPlan(reopened.tokens, track.duration)
      const retainedV5 = v5Plan.clips.reduce(
        (s, r) => s + Math.max(0, Math.min(2.37, r.end) - Math.max(2.18, r.start)),
        0,
      )
      assert.ok(retainedV5 > 0.185, `${label}: v5 reopened retained ${retainedV5}s`)

      const job = remoteEdit(track, after.tokens, 'wav', 720)
      const render = createRenderEngine()
      assert.equal((await render.init(job.request)).error, undefined)
      for (const part of job.files) {
        const bytes = Buffer.from(await part.arrayBuffer())
        for (let at = 0; at < bytes.length; at += 32768)
          assert.equal((await render.write(bytes.subarray(at, at + 32768).toString('base64'))).error, undefined)
      }
      assert.equal((await render.prepare(undefined)).error, undefined)
      const outSize = (await render.finish(undefined)).data as number
      const expectedWav = await encodeWav(track.buffer, localPlan.clips)
      assert.equal(outSize, expectedWav.size, `${label}: cloud render size diverged from local`)
      const chunksRead: Buffer[] = []
      let readBytes = 0
      while (readBytes < outSize) {
        const res = await render.read(undefined)
        assert.equal(res.error, undefined, `${label}: cloud render read failed`)
        const decoded = Buffer.from(fromBase64(res.data as string))
        chunksRead.push(decoded)
        readBytes += decoded.byteLength
      }
      assert.equal(readBytes, outSize, `${label}: cloud render byte count mismatch`)
      const cloudWav = Buffer.concat(chunksRead)
      const localWav = Buffer.from(await expectedWav.arrayBuffer())
      assert.equal(cloudWav.equals(localWav), true, `${label}: cloud render WAV bytes diverged from local`)
    } finally {
      track.buffer.dispose?.()
    }
  }
})

test('unique omitted single word survives non-zero gaps without fabricating clocks or losing gap protection', async () => {
  const { gapStatus } = await import('../src/edl')
  const normal = (t: string) => t.replace(/\s/g, '')
  for (const [left, mid, right] of [
    ['我', '不', '同意。'],
    ['I do', ' not ', 'agree.'],
    ['Whether', ' Sir ', 'Frederick'],
  ]) {
    const text = left + mid + right
    for (const gap of [0.02, 0.19, 0.4, 0.41, 0.7]) {
      const words = [
        { word: left, start: 0, end: 1 },
        { word: right, start: 1 + gap, end: 3 },
      ]
      const result = await exportedSpeech(3, [{ text, segments: [{ text, words }] }])
      assert.equal(normal(result.text), normal(text), `${text} gap=${gap}`)
      assert.ok(normal(result.srt).includes(mid.trim()), `srt ${text} gap=${gap}`)
      assert.ok(normal(result.vtt).includes(mid.trim()), `vtt ${text} gap=${gap}`)
      assert.deepEqual(
        result.words.map((w) => [w.start, w.end]),
        [
          [0, 1],
          [1 + gap, 3],
        ],
      )
      assert.ok(result.words.some(doubtful), `doubtful ${text} gap=${gap}`)
      if (gap > 0.4) {
        const tokens = await alignedTranscript([{ text, words }], false, text)
        assert.equal(tokens[1].kind, 'pause')
        assert.equal(tokens[1].reviewBefore, true)
        assert.equal(gapStatus(tokens[1], 0.3, 0.2), 'review')
        assert.deepEqual(
          buildPlan(edit(initial(tokens), { type: 'shorten', indices: [1], keep: 0.2, threshold: 0.3 }).tokens, 3)
            .cuts,
          [],
        )
      }
    }
  }
})

test('explicit untimed single word preserves voice and text across a 410ms gap without duplicating text', async () => {
  const { gapStatus } = await import('../src/edl')
  const normal = (t: string) => t.replace(/\s/g, '')
  for (const [left, mid, right] of [
    ['我', '不', '同意。'],
    ['I do', ' not ', 'agree.'],
    ['Whether', ' Sir ', 'Frederick'],
  ]) {
    const text = left + mid + right
    const words = [
      { word: left, start: 0, end: 1 },
      { word: mid.trim() },
      { word: right, start: 1.41, end: 3 },
    ]
    for (const withText of [false, true]) {
      const input = withText ? { text, segments: [{ text, words }] } : { segments: [{ words }] }
      const result = await exportedSpeech(3, [input])
      assert.equal(normal(result.text), normal(text), `${text} withText=${withText}`)
      assert.ok(normal(result.srt).includes(mid.trim()))
      assert.ok(normal(result.vtt).includes(mid.trim()))
      assert.deepEqual(
        result.words.map((w) => [w.start, w.end]),
        [
          [0, 1],
          [1.41, 3],
        ],
      )
      assert.ok(result.words.some(doubtful))

      const tokens = await alignedTranscript(
        withText ? [{ text, words }] : [{ words }],
        false,
        withText ? text : undefined,
      )
      assert.equal(tokens[1].kind, 'pause')
      assert.equal(tokens[1].reviewBefore, true)
      assert.equal(gapStatus(tokens[1], 0.3, 0.2), 'review')
      assert.deepEqual(
        buildPlan(edit(initial(tokens), { type: 'shorten', indices: [1], keep: 0.2, threshold: 0.3 }).tokens, 3)
          .cuts,
        [],
      )
    }
  }
})

test('non-zero omission recovery still rejects conflicts, long gaps, duplicates, punctuation and multi-word runs', async () => {
  const { gapStatus } = await import('../src/edl')
  const normal = (t: string) => t.replace(/\s/g, '')

  for (const words of [
    [
      { word: '我', start: 0, end: 1 },
      { word: '同意。', start: 2.2, end: 3 },
    ],
    [
      { word: '我', start: 0, end: 1 },
      { word: '不' },
      { word: '同意。', start: 2.2, end: 3 },
    ],
  ]) {
    const result = await exportedSpeech(3, [{ text: '我不同意。', segments: [{ text: '我不同意。', words }] }])
    assert.equal(result.text, '我同意。')
    const tokens = await alignedTranscript([{ text: '我不同意。', words }], false, '我不同意。')
    assert.equal(tokens[1].kind, 'pause')
    assert.equal(tokens[1].reviewBefore, true)
    assert.equal(gapStatus(tokens[1], 0.8, 0.3), 'review')
  }

  const gapped = [
    { word: '我', start: 0, end: 1 },
    { word: '同意。', start: 1.02, end: 3 },
  ]
  for (const [full, seg] of [
    ['我不同意。', '我同意。'],
    ['我同意。', '我不同意。'],
    ['我绝不同意。', '我不同意。'],
  ]) {
    const result = await exportedSpeech(3, [{ text: full, segments: [{ text: seg, words: gapped }] }])
    assert.equal(result.text, '我同意。')
    assert.ok(result.words.some(doubtful))
  }

  for (const badText of ['我不不同意。', '我。不同意。', '我真的不同意。', '我？？？同意。']) {
    const words = [
      { word: '我', start: 0, end: 1 },
      { word: '同意。', start: 1.41, end: 3 },
    ]
    const result = await exportedSpeech(3, [{ text: badText, segments: [{ text: badText, words }] }])
    assert.equal(normal(result.text), '我同意。', badText)
  }
  for (const badUntimed of [
    [{ word: 'really' }, { word: 'not' }],
    [{ word: 'not' }, { word: 'not' }],
    [{ word: 'not.' }],
  ]) {
    const words = [
      { word: 'I do', start: 0, end: 1 },
      ...badUntimed,
      { word: 'agree.', start: 1.41, end: 3 },
    ]
    const result = await exportedSpeech(3, [{ segments: [{ words }] }])
    assert.equal(normal(result.text), 'Idoagree.', JSON.stringify(badUntimed))
    const tokens = await alignedTranscript([{ words }], false)
    assert.equal(tokens[1].kind, 'pause')
    assert.equal(tokens[1].reviewBefore, true)
  }
})

test('conflicting untimed word is excluded when transcript and segment agree without losing review or valid untimed words', async () => {
  const { gapStatus } = await import('../src/edl')
  const normal = (t: string) => t.replace(/\s/g, '')

  const zhWords = [
    { word: '我', start: 0, end: 0.6 },
    { word: '不' },
    { word: '同意。', start: 1.01, end: 2 },
  ]
  const zhConflict = await exportedSpeech(2, [{ text: '我同意。', segments: [{ text: '我同意。', words: zhWords }] }])
  assert.equal(normal(zhConflict.text), '我同意。')
  assert.equal(zhConflict.srt.trim().split('\n').at(-1)?.includes('不同意'), false)
  assert.deepEqual(
    zhConflict.words.map((w) => [w.start, w.end]),
    [
      [0, 0.6],
      [1.01, 2],
    ],
  )
  assert.ok(zhConflict.words.some(doubtful))
  const zhTokens = await alignedTranscript([{ text: '我同意。', words: zhWords }], false, '我同意。')
  assert.equal(zhTokens[1].kind, 'pause')
  assert.equal(zhTokens[1].reviewBefore, true)
  assert.equal(gapStatus(zhTokens[1], 0.3, 0.2), 'review')
  assert.deepEqual(buildPlan(edit(initial(zhTokens), { type: 'toggle', indices: [0] }).tokens, 2).cuts, [
    { start: 0, end: 0.6 },
  ])

  for (const gap of [0.2, 0.5]) {
    const enWords = [
      { word: 'I do', start: 0, end: 1 },
      { word: 'not' },
      { word: 'agree.', start: 1 + gap, end: 2 },
    ]
    const enConflict = await exportedSpeech(2, [
      { text: 'I do agree.', segments: [{ text: 'I do agree.', words: enWords }] },
    ])
    assert.equal(normal(enConflict.text), 'Idoagree.', `gap=${gap}`)
    assert.equal(enConflict.srt.includes('not'), false, `srt gap=${gap}`)
    assert.deepEqual(
      enConflict.words.map((w) => [w.start, w.end]),
      [
        [0, 1],
        [1 + gap, 2],
      ],
    )
    assert.ok(enConflict.words.some(doubtful), `doubtful gap=${gap}`)
    const enTokens = await alignedTranscript([{ text: 'I do agree.', words: enWords }], false, 'I do agree.')
    if (gap > 0.4) {
      assert.equal(enTokens[1].kind, 'pause')
      assert.equal(enTokens[1].reviewBefore, true)
      assert.equal(gapStatus(enTokens[1], 0.3, 0.2), 'review')
    } else {
      assert.equal(enTokens[1].unsure, true)
      assert.equal(enTokens[1].reviewBefore, true)
    }
  }

  for (const timedNot of [
    { word: 'not', start: 1.1, end: 1.2 },
    { word: 'not', start: 1.1, end: 1.1 },
  ]) {
    const timed = await exportedSpeech(2, [
      {
        text: 'I do agree.',
        segments: [{ text: 'I do agree.', words: [{ word: 'I do', start: 0, end: 1 }, timedNot, { word: 'agree.', start: 1.3, end: 2 }] }],
      },
    ])
    assert.ok(normal(timed.text).includes('not'), `timed word swallowed: ${JSON.stringify(timedNot)}`)
  }

  const noText = await exportedSpeech(2, [
    {
      segments: [
        {
          words: [
            { word: 'I do', start: 0, end: 1 },
            { word: 'not' },
            { word: 'agree.', start: 1.2, end: 2 },
          ],
        },
      ],
    },
  ])
  assert.equal(normal(noText.text), 'Idonotagree.')

  const splitTranscript = await exportedSpeech(2, [
    { text: '我同意。', segments: [{ text: '我不同意。', words: zhWords }] },
  ])
  assert.equal(normal(splitTranscript.text), '我不同意。')
  assert.ok(splitTranscript.words.some(doubtful))

  const zhConsistent = await exportedSpeech(2, [
    { text: '我不同意。', segments: [{ text: '我不同意。', words: zhWords }] },
  ])
  assert.equal(normal(zhConsistent.text), '我不同意。')
  assert.deepEqual(
    zhConsistent.words.map((w) => [w.start, w.end]),
    [
      [0, 0.6],
      [1.01, 2],
    ],
  )

  const zhOmitted = await exportedSpeech(2, [
    {
      text: '我不同意。',
      segments: [
        {
          text: '我不同意。',
          words: [
            { word: '我', start: 0, end: 0.6 },
            { word: '同意。', start: 1.01, end: 2 },
          ],
        },
      ],
    },
  ])
  assert.equal(normal(zhOmitted.text), '我不同意。')
  assert.deepEqual(
    zhOmitted.words.map((w) => [w.start, w.end]),
    [
      [0, 0.6],
      [1.01, 2],
    ],
  )
})

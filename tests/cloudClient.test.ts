import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { remoteEdit, cloudInput, runCloud, type CloudProgress } from '../src/cloudClient'
import { type Track, openDocument } from '../src/project'
import { buildPlan } from '../src/edl'
import { BLOCK } from '../src/cloudProtocol'

class Peer extends EventTarget {
  requests: unknown[] = []
  sent: unknown[] = []
  closed = false
  binaryType = ''
  constructor(readonly reply: (ws: Peer, v: unknown) => void) {
    super()
    queueMicrotask(() => this.dispatchEvent(new Event('open')))
  }
  next(data: unknown) {
    queueMicrotask(() =>
      this.dispatchEvent(
        new MessageEvent('message', { data: data instanceof ArrayBuffer ? data : JSON.stringify(data) }),
      ),
    )
  }
  send(value: unknown) {
    this.sent.push(value)
    this.reply(this, value)
  }
  close() {
    this.closed = true
  }
}
const fake = (ws: Peer) => () => ws as unknown as WebSocket
const noop = () => {}
const voice = new File(['wav'], 'my name.wav')
test('the EDL sent for rendering is anonymous, reopens, and preserves every cut', async () => {
  const doc = JSON.parse(await readFile('public/voice/edit.json', 'utf8'))
  const track = {
    title: 'private title',
    name: 'family.wav',
    hash: doc.audio.sha256,
    duration: doc.audio.duration,
    file: voice,
  } as Track
  const edited = openDocument(doc, track)
  const first = edited.tokens.find((t) => t.kind === 'word')!
  first.originalText = 'a private correction'
  first.chapter = 'My chapter'
  first.reviewAfter = true
  const input = remoteEdit(track, edited.tokens, 'wav', 480)
  const text = await input.files[0].text()
  const clean = JSON.parse(text)
  for (const secret of [
    'John Rose',
    'private',
    'family',
    'chapter',
    'my name',
    'LibriSpeech',
    'said',
    'reviewAfter',
  ])
    assert.ok(!text.includes(secret))
  assert.equal(input.files[1], voice)
  assert.deepEqual(
    buildPlan(openDocument(clean, track).tokens, track.duration).clips,
    buildPlan(edited.tokens, track.duration).clips,
  )
  assert.throws(
    () => remoteEdit({ ...track, pendingHash: Promise.resolve('') }, edited.tokens, 'wav', 480),
    /source/,
  )
  assert.throws(() => remoteEdit({ ...track, duration: 301 }, edited.tokens, 'wav', 480), /duration/)
  assert.throws(() => cloudInput(new File(['x'], 'test.txt'), 'en'), /media/)
})
test('render skips unreferenced originals, reindexes the timeline and rejects unsafe inputs locally', async () => {
  const doc = JSON.parse(await readFile('public/voice/edit.json', 'utf8'))
  const track = {
    title: 'take',
    file: voice,
    name: voice.name,
    hash: doc.audio.sha256,
    duration: doc.audio.duration,
  } as Track
  const { tokens } = openDocument(doc, track)
  const old = { ...track, file: new File(['private'], 'unused.wav'), hash: 'a'.repeat(64), duration: 310 }
  const sequence = [{ asset: 1, start: 0, end: track.duration }]
  const edited = { ...old, duration: track.duration, sequence, assets: [old, track] }
  const input = remoteEdit(edited, tokens, 'wav', 480)
  assert.deepEqual(input.files.slice(1), [voice])
  assert.equal(input.files[1], voice)
  const text = await input.files[0].text()
  assert.ok(!text.includes(old.hash))
  const clean = JSON.parse(text)
  assert.deepEqual(clean.sequence, [{ asset: 0, start: 0, end: track.duration }])
  assert.deepEqual(
    buildPlan(openDocument(clean, track).tokens, track.duration).clips,
    buildPlan(tokens, track.duration).clips,
  )
  assert.throws(() => remoteEdit({ ...edited, assets: [track] }, tokens, 'wav', 480), /source/)
  assert.throws(
    () =>
      remoteEdit(
        {
          ...edited,
          assets: Array(9).fill(track),
          sequence: Array.from({ length: 9 }, (_, asset) => ({ asset, start: 0, end: 1 })),
        },
        tokens,
        'wav',
        480,
      ),
    /sources/,
  )
  assert.throws(
    () =>
      remoteEdit({ ...track, file: { size: 64 * 1024 ** 2, name: 'x.wav' } as File }, tokens, 'wav', 480),
    /limit/,
  )
  assert.throws(() => cloudInput({ name: 'test.wav', size: 64 * 1024 ** 2 + 1 } as File, 'auto'), /limit/)
  clean.tokens[0].reviewAfter = 'opaque metadata'
  assert.throws(() => openDocument(clean, track))
})
test('the client waits for the remote before any upload, checks acknowledgements and bounds its reads', async () => {
  const input = cloudInput(new File([new Uint8Array(BLOCK + 1)], 'private.mp3'), 'auto')
  const one = {
    hash: 'a'.repeat(64),
    words: [{ start: 0, end: 1, text: 'Hello', speaker: 'A' }],
    duration: 2,
  }
  const phases: CloudProgress[] = []
  const peer = new Peer((ws, v) => {
    if (ws.sent.length === 1) {
      assert.deepEqual(JSON.parse(String(v)), {
        task: 'transcribe',
        lang: 'auto',
        files: [{ ext: 'mp3', bytes: BLOCK + 1 }],
      })
      ws.next({ kind: 'ready' })
    } else if (v instanceof ArrayBuffer) ws.next({ kind: 'ack' })
    else if (v === 'finish') {
      ws.next({ kind: 'processing' })
      ws.next({ kind: 'progress', fraction: 0.8 })
      ws.next({ kind: 'transcript', transcript: one })
    }
  })
  const result = await runCloud(input, new AbortController().signal, (s) => phases.push(s), fake(peer))
  assert.deepEqual(result, { transcript: one })
  assert.deepEqual(
    peer.sent.slice(1, 3).map((v) => (v as ArrayBuffer).byteLength),
    [BLOCK, 1],
  )
  assert.equal(peer.closed, true)
  assert.ok(phases.some((s) => s.stage === 'processing' && s.fraction === 0.8))
})
test('a rendered file is only downloadable after receiving the declared size and final confirmation', async () => {
  const doc = JSON.parse(await readFile('public/voice/edit.json', 'utf8'))
  const track = {
    hash: doc.audio.sha256,
    duration: 9.9,
    name: 'test.wav',
    title: 'Test',
    file: voice,
  } as Track
  const input = remoteEdit(track, openDocument(doc, track).tokens, 'wav', 720)
  for (const size of [3, 2, 4, 0]) {
    const peer = new Peer((ws, v) => {
      if (ws.sent.length === 1) ws.next({ kind: 'ready' })
      else if (v instanceof ArrayBuffer) ws.next({ kind: 'ack' })
      else if (v === 'finish') {
        ws.next({ kind: 'processing' })
        ws.next({ kind: 'output', size })
      } else if (v === 'read' && ws.sent.filter((x) => x === 'read').length === 1) {
        ws.next(new TextEncoder().encode('abc').buffer)
        ws.next({ kind: 'done' })
      }
    })
    const op = runCloud(input, new AbortController().signal, noop, fake(peer))
    if (size !== 3) await assert.rejects(op, /protocol/)
    else {
      const response = await op
      assert.ok('file' in response)
      assert.equal(response.file.type, 'audio/wav')
      assert.equal(await response.file.text(), 'abc')
    }
    assert.equal(peer.closed, true)
  }
})
test('cancel, server errors, a closed connection and invalid messages never trigger a retry', async () => {
  const input = cloudInput(voice, 'zh')
  for (const reason of ['busy', 'budget', 'disconnect', 'abort', 'protocol', 'invalid']) {
    const controller = new AbortController()
    const peer = new Peer((ws, v) => {
      if (v === 'cancel') return
      if (reason === 'abort') queueMicrotask(() => controller.abort())
      else if (reason === 'disconnect') queueMicrotask(() => peer.dispatchEvent(new Event('close')))
      else if (reason === 'protocol') ws.next({ kind: 'ack' })
      else if (reason === 'invalid') ws.next({ kind: 'transcript', transcript: {} })
      else ws.next({ kind: 'error', code: reason })
    })
    await assert.rejects(
      runCloud(input, controller.signal, noop, fake(peer)),
      reason === 'abort'
        ? { name: 'AbortError' }
        : new RegExp(reason === 'disconnect' ? 'network' : reason === 'invalid' ? 'protocol' : reason),
    )
    assert.equal(peer.closed, true)
    assert.equal(peer.sent.filter((v) => v instanceof ArrayBuffer).length, 0)
  }
})

test('a cloud backup is reopenable before encryption and excludes abandoned assets', async () => {
  const { checkedDraft } = await import('../src/cloudProject')
  const doc = JSON.parse(await readFile('public/voice/edit.json', 'utf8'))
  const track = {
    title: 'Public',
    file: voice,
    hash: doc.audio.sha256,
    duration: doc.audio.duration,
    name: voice.name,
  } as Track
  const { tokens } = openDocument(doc, track)
  const old = { ...track, name: 'unused.wav', hash: '0'.repeat(64) }
  const edited = {
    ...old,
    title: 'Current',
    assets: [old, track],
    sequence: [{ asset: 1, start: 0, end: track.duration }],
  }
  const { document, assets } = checkedDraft(edited, tokens)
  assert.deepEqual(assets, [track])
  const saved = JSON.parse(document)
  assert.equal(saved.title, 'Current')
  assert.deepEqual(saved.assets, [{ name: track.name, duration: track.duration, sha256: track.hash }])
  assert.equal(openDocument(saved, track).tokens.length, tokens.length)
  assert.throws(
    () =>
      checkedDraft({ ...edited, assets: [old, { ...track, pendingHash: Promise.resolve('') }] }, tokens),
    /invalid/,
  )
  assert.throws(() => checkedDraft(track, [...tokens, tokens[0]]), /invalid/)
  assert.throws(() => checkedDraft(track, tokens.slice(0, -2)), /invalid/)
})

test('cloud transfers accept exact waveforms, dropping malformed overviews without losing transcripts', async () => {
  const { encodeOverview } = await import('../src/cloudProtocol')
  const peaks = Float32Array.from({ length: 400 }, (_, i) => i / 400)
  const encoded = encodeOverview(peaks)
  for (const data of [
    encoded,
    undefined,
    'invalid',
    encoded.slice(1),
    encodeOverview(peaks.slice(0, 100)),
    encodeOverview(new Float32Array(400).fill(NaN)),
    encodeOverview(new Float32Array(400).fill(-1)),
  ]) {
    const peer = new Peer((ws, v) => {
      if (ws.sent.length === 1) ws.next({ kind: 'ready' })
      else if (v instanceof ArrayBuffer) ws.next({ kind: 'ack' })
      else if (v === 'finish') {
        ws.next({ kind: 'processing' })
        ws.next({
          kind: 'transcript',
          transcript: {
            words: [{ start: 0, end: 1, text: 'Go', speaker: 'A' }],
            hash: 'a'.repeat(64),
            duration: 2,
            overview: data,
          },
        })
      }
    })
    const result = await runCloud(cloudInput(voice, 'auto'), new AbortController().signal, noop, fake(peer))
    assert.ok('transcript' in result)
    assert.deepEqual(result.transcript.peaks, data === encoded ? peaks : undefined)
    assert.equal(result.transcript.words[0].text, 'Go')
  }
})

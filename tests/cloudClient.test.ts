import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  remoteEdit,
  cloudInput,
  runCloud,
  openCloudTranscript,
  type CloudProgress,
} from '../src/cloudClient'
import { CloudJob } from '../src/CloudDialog'
import { type Track, openDocument } from '../src/project'
import { buildPlan, edit, gapStatus, initial, tokenize } from '../src/edl'
import { roughAction, roughItems, selectRows } from '../src/rough'
import { encodeWav } from '../src/wav'
import { setLanguage, withLanguage } from '../src/i18n'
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
  const { saveVersion, versionFor } = await import('../src/studio')
  const h = { ...initial(tokens), sequence: edited.sequence }
  const version = saveVersion(h, edited, 'NamedPrivate').versions![0]
  assert.deepEqual(version.hashes, [old.hash, track.hash])
  const withVersions = { ...edited, versions: [version] }
  assert.equal(JSON.parse(checkedDraft(withVersions, tokens, undefined).document).versions, undefined)
  const optIn = checkedDraft(withVersions, tokens, [version])
  assert.deepEqual(optIn.assets, [track])
  assert.equal(optIn.document.includes(old.hash), false)
  assert.equal(optIn.omitted.length, 0)
  const reopened = openDocument(JSON.parse(optIn.document), track).versions![0]
  assert.equal(reopened.name, 'NamedPrivate')
  assert.deepEqual(versionFor(reopened, [track]).sequence.map(s => s.asset), [0])
  const foreign = saveVersion(initial(tokens), old, 'Old only').versions![0]
  assert.deepEqual(checkedDraft(edited, tokens, [foreign]).omitted, [foreign])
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

test('cloud transcription inspects gaps on real speech so default rough cut and gap shortening preserve missed words, while silent gaps still tighten and undo', async () => {
  const bytes = await readFile('public/voice/before.wav')
  const hash = createHash('sha256').update(bytes).digest('hex')
  const allWords = JSON.parse(await readFile('public/voice/words.json', 'utf8')) as {
    text: string
    start: number
    end: number
    speaker: string
  }[]
  const missed = allWords.filter((w) => !(w.start >= 2.18 && w.end <= 3.57))
  assert.equal(allWords.length - missed.length, 4)
  const file = new File([new Uint8Array(bytes)], 'before.wav', { type: 'audio/wav' })
  const project = await openCloudTranscript(
    file,
    { hash, duration: 9.9, words: missed },
    new AbortController().signal,
  )
  try {
    assert.equal(project.unsaved, true)
    assert.equal(project.tokens.filter((t) => t.kind === 'word').length, missed.length)
    const gapIndex = project.tokens.findIndex(
      (t) => t.kind === 'pause' && Math.abs(t.start - 2.18) < 1e-6 && Math.abs(t.end - 3.57) < 1e-6,
    )
    assert.ok(gapIndex > 0)
    const gap = project.tokens[gapIndex]
    assert.equal(gap.audible, true)
    assert.equal(gap.reviewBefore, true)
    assert.equal(gapStatus(gap, 0.8, 0.3), 'review')

    const shortened = edit(initial(project.tokens), {
      type: 'shorten',
      indices: project.tokens.map((_, i) => i),
      threshold: 0.8,
      keep: 0.3,
    })
    assert.ok(Math.abs(buildPlan(shortened.tokens, project.track.duration).total - 9.9) < 1e-6)

    const items = roughItems(project.tokens)
    const defaults = selectRows(new Set(), items, true)
    assert.equal(defaults.size, 0)
    const defaultCut = edit(
      initial(project.tokens),
      roughAction(
        items.filter((r) => defaults.has(r.id)),
        0.3,
        { threshold: 0.8 },
      ),
    )
    const defaultPlan = buildPlan(defaultCut.tokens, project.track.duration)
    assert.ok(Math.abs(defaultPlan.total - 9.9) < 1e-6)
    const wav = await encodeWav(project.track.buffer, defaultPlan.clips)
    const seconds =
      (wav.size - 44) / (project.track.buffer.sampleRate * project.track.buffer.numberOfChannels * 2)
    assert.ok(Math.abs(seconds - 9.9) < 0.01)

    const explicit = selectRows(defaults, items, true, true)
    assert.equal(explicit.size, 1)
    const explicitCut = edit(
      initial(project.tokens),
      roughAction(items, 0.3, {
        threshold: 0.8,
        confirmedGaps: items.filter((r) => explicit.has(r.id)).map((r) => r.start),
      }),
    )
    assert.ok(Math.abs(buildPlan(explicitCut.tokens, project.track.duration).total - 8.81) < 1e-6)
    assert.deepEqual(edit(explicitCut, { type: 'undo' }).tokens, project.tokens)
  } finally {
    project.track.buffer.dispose?.()
  }

  // Silent control: a true silent gap remains shortenable by default and undoable.
  const silentSource = {
    sampleRate: 8000,
    numberOfChannels: 1,
    length: 32000,
    duration: 4,
    peaks: new Float32Array(800),
    read: async (a: number, b: number) => [new Float32Array(b - a)],
  }
  const silentWav = await encodeWav(silentSource, [{ start: 0, end: 4 }])
  const silentBytes = new Uint8Array(await silentWav.arrayBuffer())
  const silentHash = createHash('sha256').update(silentBytes).digest('hex')
  const silentWords = [
    { text: 'Start', start: 0, end: 1, speaker: 'A' },
    { text: 'End', start: 3, end: 4, speaker: 'A' },
  ]
  const silentProject = await openCloudTranscript(
    new File([silentBytes], 'silent.wav', { type: 'audio/wav' }),
    { hash: silentHash, duration: 4, words: silentWords },
    new AbortController().signal,
  )
  try {
    assert.equal(gapStatus(silentProject.tokens[1], 0.8, 0.3), 'ready')
    const rows = roughItems(silentProject.tokens)
    const picked = selectRows(new Set(), rows, true)
    assert.equal(picked.size, 1)
    const cut = edit(
      initial(silentProject.tokens),
      roughAction(
        rows.filter((r) => picked.has(r.id)),
        0.3,
        { threshold: 0.8 },
      ),
    )
    assert.ok(Math.abs(buildPlan(cut.tokens, 4).total - 2.3) < 1e-6)
    assert.deepEqual(edit(cut, { type: 'undo' }).tokens, silentProject.tokens)
  } finally {
    silentProject.track.buffer.dispose?.()
  }

  // Unreadable audio marks the gap conservatively for review; cancellation aborts and disposes.
  const unreadable = await openCloudTranscript(
    voice,
    { hash: 'b'.repeat(64), duration: 4, words: silentWords },
    new AbortController().signal,
    async () =>
      ({
        title: 'Unreadable',
        name: 'unreadable.wav',
        hash: 'b'.repeat(64),
        duration: 4,
        demo: false,
        file: voice,
        buffer: {
          ...silentSource,
          async read() {
            throw new Error('decode failed')
          },
        },
      }) as Track,
  )
  assert.equal(unreadable.tokens[1].reviewBefore, true)
  assert.equal(gapStatus(unreadable.tokens[1], 0.8, 0.3), 'review')

  const cancelAc = new AbortController()
  let disposed = false
  await assert.rejects(
    openCloudTranscript(voice, { hash: 'c'.repeat(64), duration: 4, words: silentWords }, cancelAc.signal, async () =>
      ({
        title: 'Cancel',
        name: 'cancel.wav',
        hash: 'c'.repeat(64),
        duration: 4,
        demo: false,
        file: voice,
        buffer: {
          ...silentSource,
          async read() {
            cancelAc.abort()
            throw cancelAc.signal.reason
          },
          dispose() {
            disposed = true
          },
        },
      }) as Track),
    { name: 'AbortError' },
  )
  assert.equal(disposed, true)
})

test('cloud transcription dialog clearly explains that auto-detect preserves original script while Chinese converts to simplified', () => {
  const tokens = tokenize([{ text: 'Hi', start: 0, end: 1, speaker: 'A' }], 2)
  const plan = buildPlan(tokens, 2)
  const track = {
    title: 'Test',
    name: 'test.wav',
    hash: 'a'.repeat(64),
    duration: 2,
    demo: false,
    file: voice,
    buffer: {
      sampleRate: 8000,
      numberOfChannels: 1,
      length: 16000,
      duration: 2,
      peaks: new Float32Array(16),
      read: async () => [new Float32Array(0)],
    },
  } as Track
  const renderDialog = () =>
    renderToStaticMarkup(
      createElement(CloudJob, {
        cloud: { state: 'connected', drafts: true, access: async () => 'connected' as const },
        importing: true,
        track,
        tokens,
        plan,
        close: noop,
        load: noop,
        local: noop,
        done: noop,
      }),
    )
  const zhHtml = withLanguage('zh', renderDialog)
  assert.match(zhHtml, /中文 · 简体/)
  assert.match(zhHtml, /自动识别.*字形/)
  const enHtml = withLanguage('en', renderDialog)
  assert.match(enHtml, /Chinese · Simplified/)
  assert.match(enHtml, /original script/i)
  setLanguage('en', false)
})

test('remoteEdit requires explicit captionConsent for burn-in and scrubs deleted words, speaker names, chapters, corrections and filenames', async () => {
  const videoFile = new File(['mp4bytes'], 'my-private-client.mp4', { type: 'video/mp4' })
  const rawTokens = tokenize(
    [
      { text: 'Keep', start: 0, end: 0.6, speaker: 'Dr. Jane' },
      { text: 'this', start: 0.6, end: 1.2, speaker: 'Dr. Jane' },
      { text: 'CutSecretPhrase', start: 1.8, end: 2.6, speaker: 'Dr. Jane' },
      { text: 'Final.', start: 3.2, end: 4.0, speaker: 'Host Bob' },
    ],
    4.5,
  )
  const edited = edit(initial(rawTokens), { type: 'toggle', indices: [3] })
  edited.tokens[0].originalText = 'OriginalTypo'
  edited.tokens[0].chapter = 'Confidential Chapter'
  edited.tokens[1].spaceBefore = true
  edited.tokens[3].spaceBefore = true
  const track = {
    title: 'Confidential Session',
    name: 'secret-session.mp4',
    hash: 'd'.repeat(64),
    duration: 4.5,
    demo: false,
    file: videoFile,
    video: { width: 1920, height: 1080, fps: 30 },
  } as Track

  const style = {
    theme: 'outline' as const,
    size: 'large' as const,
    position: 'top' as const,
    names: true,
    safe: true,
  }
  assert.throws(() => remoteEdit(track, edited.tokens, 'mp4', 720, { burn: style }), /consent/)
  assert.throws(
    () => remoteEdit(track, edited.tokens, 'mp4', 720, { burn: style, captionConsent: false }),
    /consent/,
  )
  assert.throws(
    () => remoteEdit(track, edited.tokens, 'wav', 720, { burn: style, captionConsent: true }),
    /media/,
  )

  const defaultOut = remoteEdit(track, edited.tokens, 'mp4', 720, {
    framing: { shape: '1:1', focus: 0.4 },
    cleanup: { noise: true, loudness: false },
  })
  const defaultJson = await defaultOut.files[0].text()
  for (const forbidden of [
    'Keep',
    'this',
    'Final',
    'CutSecretPhrase',
    'Dr. Jane',
    'Host Bob',
    'OriginalTypo',
    'Confidential',
    'my-private-client',
    'secret-session',
    'spaceBefore',
  ]) {
    assert.ok(!defaultJson.includes(forbidden), `default export leaked ${forbidden}`)
  }

  const consented = remoteEdit(track, edited.tokens, 'mp4', 720, {
    framing: { shape: '9:16', focus: 0.3 },
    cleanup: { noise: true, loudness: true },
    burn: style,
    captionConsent: true,
  })
  assert.equal(consented.request.task, 'render')
  assert.deepEqual(consented.request.burn, {
    theme: 'outline',
    size: 'large',
    position: 'top',
    names: false,
    safe: true,
  })
  const consentedJson = await consented.files[0].text()
  assert.ok(consentedJson.includes('"Keep"'))
  assert.ok(consentedJson.includes('"this"'))
  assert.ok(consentedJson.includes('"Final."'))
  for (const forbidden of [
    'CutSecretPhrase',
    'Dr. Jane',
    'Host Bob',
    'OriginalTypo',
    'Confidential',
    'my-private-client',
    'secret-session',
  ]) {
    assert.ok(!consentedJson.includes(forbidden), `consented export leaked ${forbidden}`)
    assert.ok(!JSON.stringify(consented.request).includes(forbidden))
  }
  const parsed = JSON.parse(consentedJson)
  const deletedWords = parsed.tokens.filter((t: { kind: string; deleted: boolean }) => t.kind === 'word' && t.deleted)
  assert.equal(deletedWords.length, 1)
  assert.equal(deletedWords[0].text, 'x')
  assert.equal(deletedWords[0].spaceBefore, undefined)
  assert.ok(parsed.tokens.every((t: { speaker: string }) => t.speaker === '1'))
  assert.deepEqual(
    buildPlan(openDocument(parsed, track).tokens, track.duration).clips,
    buildPlan(edited.tokens, track.duration).clips,
  )
})

test('CloudJob export UI gates burned-in captions on informed consent, reflects framing dimensions and documents local-only options', () => {
  const videoFile = new File([new Uint8Array(2048)], 'clip.mp4', { type: 'video/mp4' })
  const tokens = tokenize(
    [
      { text: 'Hello', start: 0, end: 1, speaker: 'Speaker A' },
      { text: 'world.', start: 1.1, end: 2, speaker: 'Speaker A' },
    ],
    2.5,
  )
  const plan = buildPlan(tokens, 2.5)
  const track = {
    title: 'Demo Video',
    name: 'clip.mp4',
    hash: 'e'.repeat(64),
    duration: 2.5,
    demo: false,
    file: videoFile,
    video: { width: 1920, height: 1080, fps: 30 },
    buffer: {
      sampleRate: 16000,
      numberOfChannels: 1,
      length: 40000,
      duration: 2.5,
      peaks: new Float32Array(25),
      read: async () => [new Float32Array(0)],
    },
  } as Track

  const renderExport = (
    initialOptions?: Parameters<typeof CloudJob>[0]['initialOptions'],
  ) =>
    renderToStaticMarkup(
      createElement(CloudJob, {
        cloud: { state: 'connected', drafts: true, access: async () => 'connected' as const },
        importing: false,
        track,
        tokens,
        plan,
        close: noop,
        load: noop,
        local: noop,
        done: noop,
        initialOptions,
      }),
    )

  const defaultEn = withLanguage('en', () => renderExport())
  assert.match(defaultEn, /1280 × 720/)
  assert.match(defaultEn, /Picture shape/)
  assert.match(defaultEn, /Reduce steady background noise/)
  assert.match(defaultEn, /−16 LUFS/)
  assert.match(defaultEn, /Burn captions into MP4/)
  assert.match(defaultEn, /HDR/)
  assert.match(defaultEn, /XML/)
  assert.match(defaultEn, /More export options/)
  assert.match(defaultEn, /<button[^>]*class="btn primary"(?![^>]*disabled)[^>]*>.*Upload &amp; render<\/button>/)

  const unconsentedEn = withLanguage('en', () => renderExport({ burn: true }))
  assert.match(unconsentedEn, /private cloud worker/i)
  assert.match(unconsentedEn, /excludes deleted words and speaker names/i)
  assert.doesNotMatch(unconsentedEn, /Show speaker names/)
  assert.match(unconsentedEn, /<button[^>]*class="btn primary"[^>]*disabled[^>]*>.*Upload &amp; render<\/button>/)

  const consentedVerticalEn = withLanguage('en', () =>
    renderExport({
      burn: true,
      captionConsent: true,
      framing: { shape: '9:16', focus: 0.25 },
    }),
  )
  assert.match(consentedVerticalEn, /720 × 1280/)
  assert.match(consentedVerticalEn, /Visible part/)
  assert.match(consentedVerticalEn, /Keep clear of short-video buttons/)
  assert.match(
    consentedVerticalEn,
    /<button[^>]*class="btn primary"(?![^>]*disabled)[^>]*>.*Upload &amp; render<\/button>/,
  )

  const unconsentedZh = withLanguage('zh', () => renderExport({ burn: true }))
  assert.match(unconsentedZh, /私人云工作台/)
  assert.match(unconsentedZh, /HDR/)
  assert.match(unconsentedZh, /更多导出选项/)
  assert.match(unconsentedZh, /<button[^>]*class="btn primary"[^>]*disabled[^>]*>.*上传并生成<\/button>/)
  setLanguage('en', false)
})

for (const [first, last] of [
  [13, 13],
  [14, 15],
  [5, 5],
])
  test('missed speech at word ' + first, async () => {
    const bytes = await readFile('public/voice/before.wav')
    const all: import('../src/edl').Word[] = JSON.parse(await readFile('public/voice/words.json', 'utf8'))
    const pad = first === 5 ? 0.5 : 0
    const offset = bytes.indexOf('data') + 8
    const sample = (time: number) => offset + Math.round(time * 24000) * 2
    const start = all[first].start,
      end = all[last].end
    const silence = Buffer.alloc(pad * 48000)
    const data = Buffer.concat([
      bytes.subarray(0, sample(start)),
      silence,
      bytes.subarray(sample(start), sample(end)),
      silence,
      bytes.subarray(sample(end)),
    ])
    data.writeUInt32LE(data.length - 8, 4)
    data.writeUInt32LE(data.length - offset, offset - 4)
    const file = new File([data], 'voice.wav', { type: 'audio/wav' })
    const words = all
      .filter((_, i) => i < first || i > last)
      .map((w) => (w.start >= end ? { ...w, start: w.start + 2 * pad, end: w.end + 2 * pad } : w))
    const { tokens, track } = await openCloudTranscript(
      file,
      { hash: createHash('sha256').update(data).digest('hex'), duration: 9.9 + 2 * pad, words },
      new AbortController().signal,
    )
    try {
      const rows = roughItems(tokens)
      const selected = selectRows(new Set(), rows, true)
      for (const result of [
        edit(
          initial(tokens),
          roughAction(
            rows.filter((r) => selected.has(r.id)),
            0.3,
            { threshold: 0.8 },
          ),
        ),
        edit(initial(tokens), {
          type: 'shorten',
          indices: tokens.map((_, i) => i),
          keep: 0.3,
          threshold: 0.8,
        }),
      ])
        for (const cut of buildPlan(result.tokens, track.duration).cuts)
          assert.ok(cut.end <= start + pad || cut.start >= end + pad)
      assert.equal(
        gapStatus(
          tokens.find((t) => t.kind === 'pause' && t.start <= start && t.end >= end + pad)!,
          0.8,
          0.3,
        ),
        'review',
      )
    } finally {
      track.buffer.dispose?.()
    }
  })

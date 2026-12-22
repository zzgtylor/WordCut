import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { transcribeLocal, type AsrRequest, type AsrResponse } from '../src/localAsr'
import { buildPlan, edit, gapStatus, initial, tokenize, type Word } from '../src/edl'
import {
  type Chunk,
  alignedWords,
  mergeWindow,
  readMono,
  whisperSamples,
  windows,
  decodingLoop,
  quietSplit,
  activeTail,
} from '../src/localAsrAudio'
import type { AudioSource } from '../src/source'
import { roughItems, roughAction } from '../src/rough'
import { repairWindow } from '../src/repair'

function source(duration: number, rate = 24000): AudioSource {
  return {
    sampleRate: rate,
    numberOfChannels: 2,
    length: Math.round(rate * duration),
    duration,
    peaks: new Float32Array(),
    async read(start, end) {
      assert.ok(start >= 0 && end <= this.length && end - start <= rate * 2)
      return [new Float32Array(end - start).fill(0.6), new Float32Array(end - start).fill(0.2)]
    },
  }
}

test('Whisper uses overlapping context but never reads past a preview or outside the source', () => {
  const ranges = [...windows(0, 60)]
  assert.deepEqual(
    ranges.map(({ start, end }) => [start, end]),
    [
      [0, 22],
      [18, 42],
      [38, 60],
    ],
  )
  for (const end of [60.2, 61, 90, 91.5, 8 * 3600 + 0.2]) {
    let cursor = 60
    for (const slice of windows(60, end)) {
      assert.equal(slice.from, cursor)
      assert.ok(slice.start >= 58 && slice.end <= end && slice.end - slice.start <= 30)
      cursor = slice.to
    }
    assert.equal(cursor, end)
  }
})

test('mono mix is bounded and 16 kHz resampling suppresses ultrasonic aliases', async () => {
  const audio = source(3, 44100)
  const data = await readMono(audio, [...windows(0, 3)][0])
  const mono = whisperSamples(data, audio.sampleRate)
  assert.equal(mono.length, 3 * 16000)
  assert.ok(Math.abs(mono[100] - 0.4) < 0.00001)
  assert.equal(mono.every(Number.isFinite), true)
  const high = Float32Array.from({ length: 48000 }, (_, i) => Math.sin((i * Math.PI) / 2))
  assert.ok(
    whisperSamples(high, 48000)
      .slice(40, -40)
      .every((x) => Math.abs(x) < 0.001),
  )
})

test('word alignment retains untimed Chinese fragments, shared ticks and punctuation, excludes out-of-window text', () => {
  const range = { start: 60, end: 65, from: 60, to: 65 }
  const words = alignedWords(
    [
      { text: ' 我', timestamp: [0, 0] },
      { text: '们', timestamp: [0, 0.4] },
      { text: '！', timestamp: [0.4, 0.4] },
      { text: ' you', timestamp: [1, 1] },
      { text: ' get', timestamp: [1, 1.3] },
      { text: 'right', timestamp: [4, 6] },
      { text: 'phantom', timestamp: [5.1, 6] },
      { text: 'invalid', timestamp: [NaN, NaN] },
    ],
    range,
    'A',
  )
  assert.deepEqual(
    words.map((w) => [w.text, w.start, w.end]),
    [
      ['我们！', 60, 60.4],
      ['you get', 61, 61.3],
      ['right', 64, 65],
    ],
  )
})

test('two overlapping Whisper calls keep one common word despite timestamp shift, and retain real repeats', () => {
  const word = (text: string, start: number) => ({ text, start, end: start + 0.2, speaker: 'A' })
  const out = [word('Before', 18), word('Wait,', 19.8), word('wait', 20.4), word('wrong', 21)]
  mergeWindow(out, [word('wait', 19.95), word('wait', 20.44), word('right', 21)], 20)
  assert.deepEqual(
    out.map((w) => w.text),
    ['Before', 'Wait,', 'wait', 'right'],
  )
  mergeWindow(out, [word('new', 39.2), word('next', 40.1)], 40)
  assert.deepEqual(
    out.map((w) => w.text),
    ['Before', 'Wait,', 'wait', 'right', 'next'],
  )
})

test('a shifted negation survives the boundary and neither edit tool can trim its other timing', () => {
  const [first, second] = windows(0, 42)
  const out = alignedWords(
    [
      { text: '应该', timestamp: [18.7, 19] },
      { text: '不是', timestamp: [20.1, 20.4] },
    ],
    first,
    'A',
  )
  const next = alignedWords(
    [
      { text: '不是', timestamp: [1.6, 1.9] },
      { text: '去', timestamp: [3, 3.3] },
    ],
    second,
    'A',
  )
  mergeWindow(out, next, second.from)
  assert.equal(out.map((w) => w.text).join(''), '应该不是去')
  const tokens = tokenize(out, 42)
  const gap = tokens.findIndex((t) => t.start === 19)
  assert.equal(gapStatus(tokens[gap], 0.8, 0.3), 'review')
  const all = tokens.map((_, i) => i)
  const h = initial(tokens)
  for (const result of [
    edit(h, { type: 'shorten', indices: all, threshold: 0.8, keep: 0.3 }),
    edit(h, { type: 'rough', indices: [], gaps: all, threshold: 0.8, keep: 0.3 }),
  ]) {
    assert.deepEqual(buildPlan(result.tokens, 42).cuts, [])
  }
})

test('one-sided speech survives an empty pass and disputed gaps do not block normal pauses', () => {
  const word = (text: string, start: number) => ({ text, start, end: start + 0.2, speaker: 'A' })
  const left: Word[] = [word('first', 18.8), word('only', 20.1)]
  mergeWindow(left, [], 20)
  assert.equal(left.at(-1)?.text, 'only')
  const out: Word[] = [word('first', 18.8)]
  mergeWindow(out, [word('uncertain', 19.5), word('next', 21), word('last', 23)], 20)
  const tokens = tokenize(out, 42)
  const status = (start: number) =>
    gapStatus(
      tokens.find((t) => t.start === start)!,
      0.8,
      0.3,
    )
  assert.equal(status(19), 'review')
  assert.equal(status(21.2), 'ready')
})

test('an earlier first estimate does not duplicate the word or expose the later estimate to a cut', () => {
  const out: Word[] = [{ text: 'Wait,', start: 19.6, end: 19.9, speaker: 'A' }]
  mergeWindow(
    out,
    [
      { text: 'wait', start: 20.1, end: 20.4, speaker: 'A' },
      { text: 'here', start: 21, end: 21.3, speaker: 'A' },
    ],
    20,
  )
  assert.deepEqual(
    out.map((w) => w.text),
    ['Wait,', 'here'],
  )
  const tokens = tokenize(out, 42)
  const gap = tokens.find((t) => t.start === 19.9)!
  assert.equal(gapStatus(gap, 0.8, 0.3), 'review')
})

test('the clipped start of a conflicting word is still evidence against silence', () => {
  const out: Word[] = [
    { text: 'first', start: 19, end: 19.9, speaker: 'A' },
    { text: 'join', start: 20.75, end: 20.85, speaker: 'A' },
  ]
  mergeWindow(
    out,
    [
      { text: 'join', start: 19.8, end: 19.9, speaker: 'A' },
      { text: 'next', start: 20.1, end: 21.1, speaker: 'A' },
    ],
    20,
  )
  assert.equal(out.at(-1)?.start, 20.85)
  const gap = tokenize(out, 42).find((t) => t.start === 19.9)!
  assert.equal(gapStatus(gap, 0.8, 0.3), 'review')
})

function simulate(t: TestContext, respond: (message: AsrRequest, reply: (v: AsrResponse) => void) => void) {
  const state = { opened: 0, closed: 0 }
  class FakeWorker {
    constructor() {
      state.opened++
    }
    onmessage?: (e: { data: AsrResponse }) => void
    postMessage(message: AsrRequest) {
      respond(message, (data) => queueMicrotask(() => this.onmessage?.({ data })))
    }
    terminate() {
      state.closed++
    }
  }
  for (const [key, value] of Object.entries({
    Worker: FakeWorker,
    document: { baseURI: 'https://example.org/WordCut/' },
  })) {
    const prev = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (prev) Object.defineProperty(globalThis, key, prev)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  return state
}

// A timestamp can fall inside the previous syllable on one model and inside
// the next syllable on another. Keep the transcript and the manual review.
function cueRecording(mode: 'voice' | 'noise' | 'opposed' | 'short', channels = 1, rate = 16000) {
  const audio = source(3.6, rate)
  audio.numberOfChannels = channels
  audio.read = async (lo, hi) =>
    Array.from({ length: channels }, (_, c) =>
      Float32Array.from({ length: hi - lo }, (_, i) => {
        const at = (i + lo) / rate
        const quiet =
          (at >= 1.14 && at < (mode === 'short' ? 1.24 : 1.32)) ||
          (at >= 2.61 && at < (mode === 'short' ? 2.65 : 2.8))
        const gain = !quiet ? 0.2 : mode === 'opposed' ? (c ? -0.2 : 0.2) : mode === 'noise' ? 0.03 : 0
        return gain * Math.sin(2 * Math.PI * 260 * at)
      }),
    )
  return audio
}

const cueChunks: Chunk[] = [
  { text: '我们在西门见面', timestamp: [0.1, 1] },
  { text: '等等，', timestamp: [1, 1.54] },
  { text: '我重新说一遍。', timestamp: [1.54, 2.64] },
  { text: '咱们在北门见面', timestamp: [2.94, 3.5] },
]

test('new Chinese recognition keeps both spoken edges of a reviewed restart cue', async (t) => {
  simulate(t, (msg, reply) =>
    reply({ type: 'result', chunks: msg.type === 'run' ? cueChunks : [], detectedLanguage: 'zh' }),
  )
  for (const rate of [16000, 22050, 24000, 44100, 48000]) {
    for (const channels of [1, 2]) {
      const audio = cueRecording('voice', channels, rate)
      const words = await transcribeLocal(audio, { language: channels === 1 ? 'auto' : 'zh' })
      assert.deepEqual(
        words.map((w) => w.text),
        cueChunks.map((c) => c.text),
      )
      assert.equal(words[0].start, 0.1)
      assert.equal(words.at(-1)?.end, 3.5)
      assert.equal(words[1].end, 1.54)
      assert.equal(words[2].start, 1.54)
      const before = initial(tokenize(words, audio.duration))
      const rows = roughItems(before.tokens)
      assert.deepEqual(
        rows.map((r) => [r.start, r.end, r.reviewFirst]),
        [[1, 2, true]],
      )
      assert.equal(edit(before, roughAction(rows)), before)
      const after = edit(before, roughAction(rows, 0.3, { confirmedRepeats: [rows[0].id] }))
      const cuts = buildPlan(after.tokens, audio.duration).cuts
      assert.equal(cuts.length, 1)
      const { start, end } = cuts[0]
      assert.ok(start >= 1.16 && start <= 1.26, 'cut begins inside the preceding syllable at ' + start)
      assert.ok(end >= 2.67 && end <= 2.78, 'cut ends inside the next syllable at ' + end)
      assert.deepEqual(edit(after, { type: 'undo' }).tokens, before.tokens)
    }
  }
})

test('leave the original model clock alone without clear quiet on every channel', async (t) => {
  let chunks = cueChunks
  let detectedLanguage = 'zh'
  simulate(t, (msg, reply) =>
    reply({ type: 'result', chunks: msg.type === 'run' ? chunks : [], detectedLanguage }),
  )
  const unchanged = async (audio: AudioSource) => {
    const words = await transcribeLocal(audio, { language: 'auto' })
    assert.deepEqual(
      words.map((w) => [w.start, w.end]),
      chunks.map((c) => c.timestamp),
    )
  }
  for (const mode of ['short', 'noise', 'opposed'] as const) await unchanged(cueRecording(mode, 2))
  await unchanged(source(3.6))
  detectedLanguage = 'ja'
  await unchanged(cueRecording('voice'))
  detectedLanguage = 'zh'
  chunks = cueChunks.map((c, i) => ({
    ...c,
    text: i === 1 ? '“等等，' : i === 2 ? '我重新说一遍。”' : c.text,
  }))
  await unchanged(cueRecording('voice'))
  chunks = cueChunks.map((c, i) => ({ ...c, text: i === 1 || i === 2 ? '原来' : c.text }))
  await unchanged(cueRecording('voice'))
})

test('a downmixed preview cannot prove silence for an original recording, even on a repair', async (t) => {
  simulate(t, (msg, reply) =>
    reply({ type: 'result', chunks: msg.type === 'run' ? cueChunks : [], detectedLanguage: 'zh' }),
  )
  const mix = cueRecording('voice', 1, 24000)
  let opened = 0
  mix.original = {
    sampleRate: 48000,
    numberOfChannels: 2,
    open() {
      opened++
      return cueRecording('opposed', 2, 48000)
    },
  }
  const selection = tokenize([{ text: '全部', speaker: 'A', start: 0, end: mix.duration }], mix.duration)
  for (const src of [mix, repairWindow(mix, selection, 0, 0)]) {
    const words = await transcribeLocal(src, { language: 'zh' })
    assert.deepEqual(
      words.map((w) => [w.start, w.end]),
      cueChunks.map((c) => c.timestamp),
    )
  }
  assert.equal(opened, 0)
})

test('quotes across model windows keep original times even when there is a nearby pause', async (t) => {
  let runs = 0
  const audio = cueRecording('voice')
  audio.duration = 35
  audio.length = 35 * audio.sampleRate
  simulate(t, (msg, reply) => {
    const chunks: Chunk[] =
      msg.type === 'load'
        ? []
        : ++runs === 1
          ? [{ text: '第一段“', timestamp: [0, 0.08] }, ...cueChunks]
          : [{ text: '”这一段', timestamp: [4, 5] }]
    reply({ type: 'result', chunks, detectedLanguage: 'zh' })
  })
  const words = await transcribeLocal(audio)
  assert.equal(runs, 2)
  assert.deepEqual(
    words.slice(1, 5).map((w) => [w.start, w.end]),
    cueChunks.map((c) => c.timestamp),
  )
})

test('a failed or short optional read keeps the estimate, cancellation still stops recognition', async (t) => {
  const worker = simulate(t, (msg, reply) =>
    reply({ type: 'result', chunks: msg.type === 'run' ? cueChunks : [], detectedLanguage: 'zh' }),
  )
  for (const mode of ['fail', 'short', 'cancel']) {
    const abort = new AbortController()
    const audio = cueRecording('voice', 2)
    const read = audio.read
    let probes = 0
    audio.read = async (lo, hi) => {
      if (hi - lo > audio.sampleRate / 2) return read(lo, hi)
      probes++
      if (mode === 'cancel') abort.abort()
      if (mode === 'short') return read(lo, hi - 1)
      throw Error('unavailable')
    }
    const task = transcribeLocal(audio, { signal: abort.signal })
    if (mode === 'cancel') await assert.rejects(task, { name: 'AbortError' })
    else
      assert.deepEqual(
        (await task).map((w) => [w.start, w.end]),
        cueChunks.map((c) => c.timestamp),
      )
    assert.ok(probes > 0 && probes <= 2)
  }
  assert.equal(worker.opened, 3)
  assert.equal(worker.closed, 3)
})

test('GPU loss retries just the current window in WASM and continuation offsets stay absolute', async (t) => {
  let runs = 0
  const loads: boolean[] = []
  const state = simulate(t, (msg, reply) => {
    if (msg.type === 'load') {
      loads.push(msg.tryGpu)
      reply({ type: 'loading', device: msg.tryGpu ? 'webgpu' : 'wasm', bytes: 100 })
      reply({ type: 'result', chunks: [] })
    } else {
      runs++
      if (runs === 2) return reply({ type: 'error' })
      reply({ type: 'result', chunks: [{ text: 'word ' + runs, timestamp: [3, 4] }] })
    }
  })
  const progress: string[] = []
  const words = await transcribeLocal(source(100), {
    startSeconds: 60,
    onProgress: (p) => progress.push(p),
  })
  assert.deepEqual(loads, [true, false])
  assert.deepEqual(
    words.map((w) => [w.text, w.start]),
    [
      ['word 1', 61],
      ['word 3', 81],
    ],
  )
  assert.equal(state.opened, 2)
  assert.equal(state.closed, 2)
  assert.equal(
    progress.some((p) => p.includes('WebGPU')),
    true,
  )
  assert.equal(
    progress.some((p) => p.includes('WASM')),
    true,
  )
  assert.match(progress.at(-1)!, /100%/)
})

test('cancel terminates an in-flight inference without returning a partial transcript', async (t) => {
  const ctrl = new AbortController()
  const state = simulate(t, (msg, reply) => {
    if (msg.type === 'load') reply({ type: 'result', chunks: [] })
    else ctrl.abort()
  })
  await assert.rejects(transcribeLocal(source(90), { signal: ctrl.signal, maxSeconds: 60 }), {
    name: 'AbortError',
  })
  assert.deepEqual(state, { opened: 1, closed: 1 })
  await assert.rejects(transcribeLocal(source(90), { signal: ctrl.signal }), { name: 'AbortError' })
  assert.equal(state.opened, 1)
})

test('WASM model failure is terminal and does not start any network fallback', async (t) => {
  const state = simulate(t, (msg, reply) => {
    assert.equal(msg.type, 'load')
    reply({ type: 'loading', device: 'wasm', bytes: 0 })
    reply({ type: 'error' })
  })
  await assert.rejects(transcribeLocal(source(90)), /无法加载本地识别模型/)
  assert.deepEqual(state, { opened: 1, closed: 1 })
})

test('ordinary retakes remain available but decoder loops trigger a retry near a quiet boundary', () => {
  assert.equal(decodingLoop('Wait, let me start over. Wait, let me start over.'), false)
  assert.equal(decodingLoop('好好好好好。'), false)
  assert.ok(decodingLoop('我以為'.repeat(28)))
  assert.ok(decodingLoop('Thank you! '.repeat(16)))
  const samples = new Float32Array(16000 * 20).fill(0.5)
  samples.fill(0, 152000, 153600)
  assert.ok(quietSplit(samples) > 152000 && quietSplit(samples) < 153600)
})

test('resuming mid-word uses context without duplicating the protected preview prefix', async (t) => {
  const audio = source(72.6)
  const window = [...windows(60, audio.duration)][0]
  assert.equal(window.start, 58)
  simulate(t, (message, reply) => {
    if (message.type === 'load') return reply({ type: 'result', chunks: [] })
    assert.equal(message.pcm.length, Math.round(14.6 * audio.sampleRate))
    reply({
      type: 'result',
      chunks: [
        { text: '多', timestamp: [1.2, 1.4] },
        { text: '闻', timestamp: [1.4, 1.9] },
        { text: '一会儿', timestamp: [1.9, 2.4] },
        { text: '桂花香', timestamp: [2.4, 3] },
        { text: '没关系', timestamp: [13.9, 14.8] },
      ],
    })
  })
  const words = await transcribeLocal(audio, { startSeconds: 60 })
  assert.deepEqual(
    words.map((w) => w.text),
    ['一会儿', '桂花香', '没关系'],
  )
  assert.equal(words[0].start, 60)
  assert.equal(words.at(-1)?.end, 72.6)
})

test('long active tails warrant a retry but silence and short gaps do not', () => {
  const samples = new Float32Array(12 * 16000)
  const word = { text: 'word', timestamp: [0.2, 1.2] as [number, number] }
  assert.equal(activeTail(samples, [word]), false)
  samples.fill(0.05, 8 * 16000, 10 * 16000)
  assert.ok(activeTail(samples, [word, { text: 'padded', timestamp: [25, 25] }]))
  assert.equal(activeTail(samples, [word, { text: 'final', timestamp: [9, 10] }]), false)
})

test('CPU compatibility never probes a GPU, even on the first window', async (t) => {
  const routes: boolean[] = []
  simulate(t, (msg, reply) => {
    if (msg.type === 'load') {
      routes.push(msg.tryGpu)
      reply({ type: 'loading', device: msg.tryGpu ? 'webgpu' : 'wasm', bytes: 1 })
      reply({ type: 'result', chunks: [] })
    } else reply({ type: 'result', chunks: [{ text: 'Hello', timestamp: [0, 1] }] })
  })
  const words = await transcribeLocal(source(2), { device: 'cpu' })
  assert.deepEqual(routes, [false])
  assert.equal(words[0].text, 'Hello')
})
test('a corrupt GPU decoding retries on CPU without accepting its language or duplicating text', async (t) => {
  let gpu = false
  const state = simulate(t, (msg, reply) => {
    if (msg.type === 'load') {
      gpu = msg.tryGpu
      if (!gpu) assert.equal(msg.detectedLanguage, undefined)
      reply({ type: 'loading', device: gpu ? 'webgpu' : 'wasm', bytes: 1 })
      reply({ type: 'result', chunks: [] })
    } else
      reply({
        type: 'result',
        detectedLanguage: gpu ? 'ru' : 'en',
        chunks: [
          {
            text: gpu
              ? 'ойained今天的 lazarưởng לkunnehuhوحarbeiten palabra那就 relacion A'
              : 'WordCut 你好',
            timestamp: [0, 2],
          },
        ],
      })
  })
  const result = await transcribeLocal(source(3), { device: 'auto' })
  assert.deepEqual(
    result.map((w) => w.text),
    ['WordCut 你好'],
  )
  assert.equal(state.closed, 2)
})
test('failed alignment cannot choose a language for a fresh CPU worker or discard a prior good window', async (t) => {
  let fail = 1,
    runs = 0
  const loads: (string | undefined)[] = []
  simulate(t, (msg, reply) => {
    if (msg.type === 'load') {
      loads.push(msg.detectedLanguage)
      reply({ type: 'loading', device: msg.tryGpu ? 'webgpu' : 'wasm', bytes: 1 })
      reply({ type: 'result', chunks: [] })
    } else {
      const broken = ++runs === fail
      reply({
        type: 'result',
        detectedLanguage: broken ? 'ru' : 'en',
        chunks: [{ text: 'Hi ' + runs, timestamp: broken ? [3, 3] : [3, 4] }],
      })
    }
  })
  for (fail of [1, 2]) {
    runs = 0
    const result = await transcribeLocal(source(fail === 1 ? 10 : 40), { language: 'auto' })
    assert.deepEqual(
      result.map((w) => w.text),
      fail === 1 ? ['Hi 2'] : ['Hi 1', 'Hi 3'],
    )
  }
  assert.deepEqual(loads, [undefined, undefined, undefined, 'en'])
})
test('each finished pass renews the time limit, but a stuck pass still ends', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  let passes = 0
  simulate(t, (msg, reply) => {
    if (msg.type === 'load') return reply({ type: 'result', chunks: [] })
    const next = () => {
      if (passes === 3) return reply({ type: 'result', chunks: [{ text: 'Hi', timestamp: [1, 2] }] })
      passes++
      reply({ type: 'pass' })
      setTimeout(next, 200000)
    }
    setTimeout(next, 200000)
  })
  const settle = async (task: Promise<unknown>, step: number) => {
    let done = false
    task.then(
      () => (done = true),
      () => (done = true),
    )
    for (let i = 0; i < 40 && !done; i++) {
      for (let j = 0; j < 20; j++) await Promise.resolve()
      await new Promise(setImmediate)
      t.mock.timers.tick(step)
    }
  }
  const log: string[] = []
  const slow = transcribeLocal(source(4), { device: 'cpu', onProgress: (s) => log.push(s) })
  await settle(slow, 100000)
  assert.deepEqual(
    (await slow).map((w) => w.text),
    ['Hi'],
  )
  assert.ok(!log.some((s) => /Whisper Tiny|NaN/.test(s)))
  simulate(t, (msg, reply) =>
    reply(msg.type === 'load' ? { type: 'result', chunks: [] } : { type: 'pass' }),
  )
  const stuck = transcribeLocal(source(4), { device: 'cpu' })
  stuck.catch(() => {})
  await settle(stuck, 100000)
  await assert.rejects(stuck, /转写失败|transcription failed/)
})
test('one unusable window is left for review without discarding the rest of the recording', async (t) => {
  const bad: Chunk[][] = [
    [{ text: 'abc'.repeat(14), timestamp: [0, 1] }],
    [{ text: 'Lost', timestamp: [3, 3] }],
    [
      { text: 'Lost', timestamp: [3, 3] },
      { text: 'kept', timestamp: [8, 9] },
    ],
  ]
  for (const [i, chunks] of bad.entries()) {
    let runs = 0
    simulate(t, (msg, reply) => {
      if (msg.type === 'load') return reply({ type: 'result', chunks: [] })
      runs++
      reply({ type: 'result', chunks: runs === 2 ? chunks : [{ text: 'Hi' + runs, timestamp: [5, 6] }] })
    })
    const words = await transcribeLocal(source(60), { device: 'cpu' })
    assert.deepEqual(
      words.map((w) => [w.text, !!w.reviewBefore]),
      i < 2
        ? [
            ['Hi1', false],
            ['Hi3', true],
          ]
        : [
            ['Hi1', false],
            ['kept', true],
            ['Hi3', false],
          ],
    )
  }
})
test('the pause that holds unreadable voice is marked, not merely the next word', async (t) => {
  const run = async (first: AsrResult, second: AsrResult, seconds = 40) => {
    let runs = 0
    simulate(t, (msg, reply) =>
      reply(msg.type === 'load' ? { type: 'result', chunks: [] } : [first, second][runs++]),
    )
    const words = await transcribeLocal(source(seconds), { device: 'cpu' })
    return tokenize(words, seconds).flatMap((x) =>
      x.kind === 'pause' && x.reviewBefore ? [[x.start, x.end].map((v) => Math.round(v * 10) / 10)] : [],
    )
  }
  type AsrResult = Extract<AsrResponse, { type: 'result' }>
  const heard = (chunks: Chunk[], unread: [number, number][] = [], skipped = false): AsrResult => ({
    type: 'result',
    chunks,
    unread,
    skipped,
  })
  // The word after the gap straddles the window boundary at 20 s.
  assert.deepEqual(
    await run(
      heard([{ text: 'a', timestamp: [15, 16.5] }], [[16.5, 22]]),
      heard([
        { text: 'b', timestamp: [1.8, 2.4] },
        { text: 'c', timestamp: [10, 11] },
      ]),
    ),
    [[16.5, 19.8]],
  )
  // Nothing in the second window could be read, but the first heard into it.
  assert.deepEqual(
    await run(
      heard([
        { text: 'a', timestamp: [18, 19.5] },
        { text: 'b', timestamp: [19.5, 20.6] },
      ]),
      heard([], [[0, 22]], true),
    ),
    [[20.6, 40]],
  )
  // Without a pause at that place, the closest one carries the mark.
  assert.deepEqual(
    await run(
      heard(
        [
          { text: 'a', timestamp: [0, 3] },
          { text: 'b', timestamp: [5, 9] },
          { text: 'c', timestamp: [9, 12] },
          { text: 'd', timestamp: [18, 19] },
        ],
        [[9, 9.02]],
      ),
      heard([{ text: 'e', timestamp: [20, 22] }]),
    ),
    [[12, 18]],
  )
  assert.deepEqual(
    await run(
      heard(
        [
          { text: 'a', timestamp: [0, 3] },
          { text: 'b', timestamp: [5, 15] },
        ],
        [[15, 15]],
      ),
      heard([]),
      15,
    ),
    [[3, 5]],
  )
  // Resampling can place the end of the audio a few microseconds late.
  assert.deepEqual(
    await run(
      heard(
        [
          { text: 'a', timestamp: [0, 3] },
          { text: 'b', timestamp: [5, 15] },
        ],
        [[15.000004, 15.000004]],
      ),
      heard([]),
      15,
    ),
    [[3, 5]],
  )
  // No later word exists to carry the mark.
  assert.deepEqual(await run(heard([{ text: 'a', timestamp: [20, 22] }], [[22, 26]]), heard([]), 26), [
    [22, 26],
  ])
})
test('a recording where the decoder found only unusable speech is an error, not silence', async (t) => {
  simulate(t, (msg, reply) =>
    reply(
      msg.type === 'load'
        ? { type: 'result', chunks: [] }
        : { type: 'result', chunks: [], skipped: true, unread: [[0, 22]] },
    ),
  )
  await assert.rejects(transcribeLocal(source(50), { device: 'cpu' }), /异常|unreliable/i)
})
test('a persistent corrupt decode cannot silently become a usable transcript', async (t) => {
  simulate(t, (msg, reply) => {
    if (msg.type === 'load') reply({ type: 'result', chunks: [] })
    else reply({ type: 'result', chunks: [{ text: 'abc'.repeat(14), timestamp: [0, 1] }] })
  })
  await assert.rejects(transcribeLocal(source(2), { device: 'cpu' }), /异常|unreliable/i)
})

test('local recognition reports the running segment, real backend and time without inventing a percentage', async (t) => {
  simulate(t, (msg, reply) => {
    if (msg.type === 'load') {
      reply({ type: 'loading', device: 'wasm', bytes: 1 })
      return reply({ type: 'result', chunks: [] })
    }
    reply({ type: 'result', chunks: [{ text: 'Hello', timestamp: [1, 2] }] })
  })
  const log: string[] = []
  await transcribeLocal(source(44), { device: 'cpu', onProgress: (s) => log.push(s) })
  assert.ok(
    log.some((s) => s.includes('CPU') && s.includes('WASM') && s.includes('1/2') && s.includes('0%')),
  )
  assert.ok(log.some((s) => s.includes('2/2')))
  assert.ok(log.at(-1)?.includes('100%'))
})

test('the local ETA counts down during each window and expires instead of growing while waiting', async (t) => {
  let now = 1000
  t.mock.method(performance, 'now', () => now)
  t.mock.timers.enable({ apis: ['setInterval'] })
  let runs = 0
  simulate(t, (msg, reply) => {
    if (msg.type === 'load') return reply({ type: 'result', chunks: [] })
    runs++
    if (runs === 1) now += 3000
    else
      for (let i = 0; i < 4; i++) {
        now += 1000
        t.mock.timers.tick(1000)
      }
    reply({ type: 'result', chunks: [{ text: 'Hello', timestamp: [3, 4] }] })
  })
  const log: string[] = []
  await transcribeLocal(source(40), { device: 'cpu', onProgress: (s) => log.push(s) })
  const second = log.filter((s) => s.includes('2/2'))
  assert.deepEqual(
    second.map((s) => Number(s.match(/(?:还需约 |~)(\d+)(?: 秒| s left)/)?.[1] ?? 0)),
    [3, 2, 1, 0, 0],
  )
  assert.ok(second.every((s) => s.includes('50%')))
})

test('the 400 ms pause boundary stays consistent in an eight-hour timeline and resumed windows', async (t) => {
  let chunks: Chunk[] = []
  simulate(t, (msg, reply) =>
    reply({ type: 'result', chunks: msg.type === 'run' ? chunks : [], detectedLanguage: 'zh' }),
  )
  for (const startSeconds of [0, 3600, 28800]) {
    for (const gap of [0.4, 0.401]) {
      const rate = 16000
      const context = startSeconds ? 2 : 0
      const audio = source(startSeconds + 3.6, rate)
      const base = startSeconds * rate
      audio.numberOfChannels = 1
      audio.read = async (lo, hi) => {
        assert.ok(lo >= base - context * rate && hi <= audio.length)
        return [
          Float32Array.from({ length: hi - lo }, (_, i) => {
            const at = (lo + i - base) / rate
            return at >= 2.71 && at < 2.9 ? 0 : 0.09
          }),
        ]
      }
      chunks = cueChunks.map((c, i) => ({
        text: c.text,
        timestamp: [context + (i === 3 ? 2.64 + gap : c.timestamp[0]), context + c.timestamp[1]!],
      }))
      const words = await transcribeLocal(audio, { startSeconds, language: 'zh' })
      const tokens = tokenize(words, audio.duration)
      const rows = roughItems(tokens).filter((r) => r.kind === 'repeat')
      assert.equal(rows.length, 1)
      const confirmed = edit(initial(tokens), roughAction(rows, 0.3, { confirmedRepeats: [rows[0].id] }))
      const edge = buildPlan(confirmed.tokens, audio.duration).cuts[0].end - startSeconds
      if (gap === 0.4)
        assert.ok(Math.abs(edge - 2.87) < 1e-7, 'clipped onset at ' + startSeconds + ' + ' + edge)
      else {
        assert.ok(Math.abs(edge - 2.64) < 1e-7)
        assert.ok(Math.abs(words[3].start - startSeconds - 3.041) < 1e-7)
      }
    }
  }
})

test('missing end times keep text and punctuation on a real alignment, in order', () => {
  const window = { start: 10, end: 15, from: 10, to: 15 }
  const words = alignedWords(
    [
      { text: 'Hello', timestamp: [0.5, 1.2] },
      { text: ' world', timestamp: [1.2, null] },
      { text: '!', timestamp: [1.3, null] },
    ],
    window,
    'A',
  )
  assert.deepEqual(words, [{ text: 'Hello world!', start: 10.5, end: 11.2, speaker: 'A' }])
  const leading = alignedWords(
    [
      { text: '我', timestamp: [0, null] },
      { text: '们', timestamp: [0, 0.4] },
      { text: '不在范围内', timestamp: [5, null] },
    ],
    window,
    'A',
  )
  assert.deepEqual(leading, [{ text: '我们', start: 10, end: 10.4, speaker: 'A' }])
  const korean = alignedWords(
    [
      { text: ' 학교에', timestamp: [1.3, 1.3] },
      { text: ' 갑니다', timestamp: [1.4, 1.8] },
    ],
    window,
    'A',
  )
  assert.equal(korean[0].text, '학교에 갑니다')
})

test('speech without any time anchor is flagged before a window can be checkpointed', () => {
  const window = { start: 0, end: 5, from: 0, to: 5 }
  for (const end of [0.5, null]) {
    assert.throws(
      () => alignedWords([{ text: 'Hi', timestamp: [0.5, end] }], window, 'A'),
      /timing|时间戳/i,
    )
  }
  assert.deepEqual(alignedWords([{ text: '。', timestamp: [0, 0] }], window, 'A'), [])
  assert.deepEqual(alignedWords([], window, 'A'), [])
})

test('untimed words in overlap context alone cannot stop a silent resumed segment', () => {
  const window = { start: 18, from: 20, to: 40, end: 42 }
  for (const at of [1.5, 22]) {
    assert.deepEqual(alignedWords([{ text: 'context', timestamp: [at, null] }], window, 'A'), [])
  }
})

test('overlap context cannot swallow an untimed word from the active window', () => {
  const window = { start: 18, from: 20, to: 40, end: 42 }
  for (const end of [3, null]) {
    assert.throws(
      () =>
        alignedWords(
          [
            { text: 'old', timestamp: [0, 1] },
            { text: 'new', timestamp: [3, end] },
          ],
          window,
          'A',
        ),
      /timing|时间戳/i,
    )
  }
  assert.throws(
    () =>
      alignedWords(
        [
          { text: 'ok', timestamp: [1, 1.2] },
          { text: 'new', timestamp: [19.8, null] },
          { text: 'next', timestamp: [20.1, 20.5] },
        ],
        { start: 0, from: 0, to: 20, end: 22 },
        'A',
      ),
    /timing|时间戳/i,
  )
})

test('widely separated fragments cannot be assigned to one cut', () => {
  const window = { start: 0, from: 0, to: 20, end: 22 }
  const chunks: Chunk[] = [
    { text: 'Hello', timestamp: [0.5, 1] },
    { text: 'world', timestamp: [1.1, null] },
    { text: 'late', timestamp: [12, null] },
  ]
  assert.throws(() => alignedWords(chunks, window, 'A'), /timing|时间戳/i)
  chunks.push({ text: 'again', timestamp: [12, 12.5] })
  assert.deepEqual(
    alignedWords(chunks, window, 'A').map((w) => w.text),
    ['Hello world', 'late again'],
  )
})

test('window seams retain missing punctuation only on the aligned occurrence', () => {
  const word = (text: string, start = 19) => ({ text, start, end: start + 0.5, speaker: 'A' })
  for (const [left, right, want] of [
    ['end', 'end.', 'end.'],
    ['End', 'end?!', 'End?!'],
    ['结束', '结束。', '结束。'],
    ['好了', '好了，', '好了，'],
    ['end?', 'end.', 'end?'],
    ['end.', 'end.', 'end.'],
    ['its', "it's.", 'its'],
    ['12', '1.2,', '12'],
  ]) {
    const prior = word(left)
    const next = word('Next', 20.2)
    const out = [prior]
    mergeWindow(out, [word(right, 19.02), next], 20)
    // The second observation extends 20 ms into the gap. Keep its review flag.
    assert.deepEqual(out, [
      { ...prior, text: want },
      { ...next, reviewBefore: true },
    ])
    assert.equal(prior.text, left)
  }
  const out = [word('go', 18.6), word('go', 19.2)]
  mergeWindow(out, [word('go!', 19.2)], 20)
  assert.deepEqual(
    out.map((w) => w.text),
    ['go', 'go!'],
  )
})

test('a slight overlap with a repeated word cannot transfer its punctuation', () => {
  const first = { text: 'go', start: 19.4, end: 19.6, speaker: 'A' }
  const second = { ...first, start: 19.6, end: 19.8 }
  const out = [first, second]
  mergeWindow(out, [{ ...first, text: 'go!', start: 19.42, end: 19.62 }], 20)
  assert.deepEqual(out, [first, second])
  for (const other of [
    { ...first, text: 'go!', speaker: 'B' },
    { ...first, text: 'go!', start: 19.6, end: 19.8 },
  ]) {
    const alone = [first]
    mergeWindow(alone, [other], 20)
    assert.deepEqual(alone, [first])
  }
})

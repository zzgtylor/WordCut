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
import { roughItems, roughAction, selectRows } from '../src/rough'
import { repairWindow } from '../src/repair'
import { captions } from '../src/exports'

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

test('a seam cannot collapse a different speaker or a distinct repeat after a pause', () => {
  for (const [speaker, start] of [
    ['B', 20.02],
    ['A', 20.36],
  ] as const) {
    const first = { text: 'again', start: 19.6, end: 19.9, speaker: 'A' }
    const next = { text: 'again', start, end: start + 0.2, speaker }
    const out = [first]
    mergeWindow(out, [next], 20)
    assert.deepEqual(out, [first, next])
  }
})

test('a shifted reading cannot attach a point across speakers or across a pause', () => {
  for (const [speaker, start] of [
    ['B', 19.8],
    ['A', 20.5],
  ] as const) {
    const head = { text: '我不', start: 19.4, end: 19.8, speaker: 'A', unsure: true }
    const tail = { text: '同意', start, end: start + 0.2, speaker }
    const out = [head]
    mergeWindow(out, [{ ...head, start: 19.42 }, tail], 20)
    assert.deepEqual(out, [head, tail])
  }
})

test('conflicting continuous readings use a single observed sentence and flag it for review', () => {
  const a = [
    { text: '我不', start: 19.4, end: 19.92, speaker: 'A' },
    { text: '同意', start: 19.92, end: 20.2, speaker: 'A' },
  ]
  const b = [
    { text: '我', start: 19.42, end: 19.92, speaker: 'A' },
    { text: '赞成', start: 19.92, end: 20.2, speaker: 'A' },
  ]
  for (const [left, right] of [
    [a, b],
    [b, a],
  ]) {
    const out: Word[] = left.slice()
    mergeWindow(out, right, 20)
    assert.ok(
      [a, b].some((run) =>
        run.every((w, i) => out[i].text === w.text && out[i].start === w.start && out[i].end === w.end),
      ),
    )
    assert.ok(out.some((w) => w.unsure))
  }
})

test('two contiguous speakers keep their own repeated word and punctuation at the seam', () => {
  const a = { speaker: 'A', start: 19.8, end: 20, text: 'go' }
  const b = { speaker: 'B', start: 20, end: 20.2, text: 'go!' }
  for (const at of [19.88, 20, 20.12]) {
    const out = [a]
    mergeWindow(out, [b], at)
    assert.deepEqual(out, [a, b])
  }
})

test('a continuous reading keeps the independent clocks, decimals, punctuation and review boundary', () => {
  const timed = [
    { text: '收', start: 19.4, end: 19.7, speaker: 'A' },
    { text: '到', start: 19.7, end: 19.8, speaker: 'A' },
    { text: '1.2元。', start: 19.8, end: 20.2, speaker: 'A' },
  ]
  const merged = [
    { text: '收到', start: 19.44, end: 19.88, speaker: 'A', reviewBefore: true },
    { text: '1.2元。', start: 19.88, end: 20.24, speaker: 'A' },
  ]
  for (const [left, right] of [[merged, timed], [timed, merged]]) {
    const out: Word[] = left.slice()
    mergeWindow(out, right, 20)
    assert.deepEqual(out, [{ ...timed[0], reviewBefore: true }, ...timed.slice(1)])
  }
})

test('contradictory seam readings with 40-60ms drift keep one complete flagged reading and preserve continuation', () => {
  const [one, two] = windows(0, 42)
  const make = (win: typeof one, items: [string, number, number][]) =>
    alignedWords(
      items.map(([text, a, b]) => ({ text, timestamp: [a - win.start, b - win.start] })),
      win,
      'A',
    )
  for (const delta of [-0.06, -0.04, 0, 0.02, 0.04, 0.06, 0.1]) {
    for (const swap of [false, true]) {
      const a: [string, number, number][] = [
        ['我', 19.4, 19.92],
        ['反对。', 19.92, 20.2],
      ]
      const b: [string, number, number][] = [
        ['我不', 19.4 + delta, 19.92],
        ['同意。', 19.92, 20.2],
        ...(swap ? [] : ([['谢谢。', 20.2, 20.6]] as [string, number, number][])),
      ]
      const [first, second] = swap ? [b, a] : [a, b]
      const out: Word[] = []
      mergeWindow(out, make(one, first), one.from)
      mergeWindow(out, make(two, second), two.from)
      const text = out.map((w) => w.text).join('')
      const expected = swap ? ['我反对。', '我不同意。'] : ['我反对。谢谢。', '我不同意。谢谢。']
      assert.ok(expected.includes(text), `delta=${delta} swap=${swap} produced hybrid text: ${text}`)
      assert.ok(out.some((w) => w.unsure), `delta=${delta} swap=${swap} must flag uncertain conflict`)
      if (!swap) assert.equal(out.at(-1)?.text, '谢谢。')
    }
  }

  for (const swap of [false, true]) {
    const a: [string, number, number][] = [
      ['我', 19.4, 19.92],
      ['反对。', 19.92, 20.2],
    ]
    const b: [string, number, number][] = [
      ['我不', 19.4, 19.92],
      ['同意。', 19.92, 20.24],
    ]
    const [first, second] = swap ? [b, a] : [a, b]
    const out: Word[] = []
    mergeWindow(out, make(one, first), one.from)
    mergeWindow(out, make(two, second), two.from)
    const text = out.map((w) => w.text).join('')
    assert.ok(text === '我反对。' || text === '我不同意。', `end-drift swap=${swap} produced hybrid text: ${text}`)
    assert.ok(out.some((w) => w.unsure))
  }

  const enLeft: Word[] = [
    { text: 'I', start: 19.3, end: 19.85, speaker: 'A' },
    { text: 'disagree.', start: 19.85, end: 20.25, speaker: 'A' },
  ]
  const enRight: Word[] = [
    { text: "I don't", start: 19.36, end: 19.88, speaker: 'A' },
    { text: 'agree.', start: 19.88, end: 20.29, speaker: 'A' },
    { text: 'Today.', start: 20.29, end: 20.7, speaker: 'A' },
  ]
  const enOut = enLeft.slice()
  mergeWindow(enOut, enRight, 20)
  const enText = enOut.map((w) => w.text).join(' ')
  assert.ok(
    enText === 'I disagree. Today.' || enText === "I don't agree. Today.",
    `English drift produced hybrid text: ${enText}`,
  )
  assert.ok(enOut.slice(0, -1).some((w) => w.unsure))
})

test('sharedReading preserves reviewBefore and reviewAfter warnings from replaced words', () => {
  for (const suffix of [false, true]) {
    const out: Word[] = [
      { text: '之前', start: 17, end: 17.4, speaker: 'S1' },
      { text: '不同意', start: 19.5, end: 20, speaker: 'S1', unsure: true, reviewBefore: true, reviewAfter: true },
    ]
    const right: Word[] = [
      { text: '不', start: 19.5, end: 19.7, speaker: 'S1' },
      { text: '同意', start: 19.7, end: 20, speaker: 'S1' },
      ...(suffix ? [{ text: '吗', start: 20, end: 20.3, speaker: 'S1' }] : []),
    ]
    mergeWindow(out, right, 20)
    assert.equal(out[1].text, '不')
    assert.equal(out[1].reviewBefore, true, `suffix=${suffix} dropped reviewBefore`)
    assert.equal(out.at(-1)?.reviewAfter, true, `suffix=${suffix} dropped reviewAfter`)
    const tokens = tokenize(out, 22.4)
    const gaps = tokens.filter((t) => t.kind === 'pause' && t.start >= 17.3)
    assert.deepEqual(
      gaps.map((g) => !!g.reviewBefore),
      [true, true],
    )
  }
})

test('shared-head, early-midpoint, and single-word seam conflicts keep one intact reading, flag unsure, and preserve neighbours', () => {
  const [one, two] = windows(0, 42)
  const make = (win: typeof one, items: [string, number, number][]) =>
    alignedWords(
      items.map(([text, a, b]) => ({ text, timestamp: [a - win.start, b - win.start] })),
      win,
      'A',
    )
  const base: [string, number, number][] = [
    ['我', 19.4, 19.92],
    ['反对。', 19.92, 20.2],
  ]
  const shapes: [string, [string, number, number][]][] = [
    [
      'shared-head-3',
      [
        ['我', 19.44, 19.74],
        ['不', 19.74, 19.92],
        ['同意。', 19.92, 20.2],
      ],
    ],
    [
      'shared-head-2',
      [
        ['我', 19.44, 19.82],
        ['不同意。', 19.82, 20.2],
      ],
    ],
    [
      'early-midpoint',
      [
        ['我不', 19.44, 19.88],
        ['同意。', 19.88, 20.08],
      ],
    ],
    ['single-word', [['我不同意。', 19.44, 20.2]]],
  ]
  const sig = (ws: Word[]) => ws.map((w) => [w.text, Math.round(w.start * 1000), Math.round(w.end * 1000), w.speaker])
  for (const [name, other] of shapes) {
    for (const rev of [false, true]) {
      for (const surround of [false, true]) {
        const [a, b] = rev ? [other, base] : [base, other]
        const leftItems: [string, number, number][] = surround ? [['听好。', 18.88, 19.32], ...a] : a
        const rightItems: [string, number, number][] = surround ? [...b, ['谢谢。', 20.24, 20.62]] : b
        const left = make(one, leftItems)
        const right = make(two, rightItems)
        const out: Word[] = []
        mergeWindow(out, left, one.from)
        mergeWindow(out, right, two.from)
        const wantA = surround ? [left[0], ...make(one, a), right.at(-1)!] : make(one, a)
        const wantB = surround ? [left[0], ...make(two, b), right.at(-1)!] : make(two, b)
        const got = sig(out)
        assert.ok(
          JSON.stringify(got) === JSON.stringify(sig(wantA)) || JSON.stringify(got) === JSON.stringify(sig(wantB)),
          `${name} rev=${rev} surround=${surround}: unexpected ${JSON.stringify(got)}`,
        )
        const conflictSlice = surround ? out.slice(1, -1) : out
        assert.ok(
          conflictSlice.some((w) => w.unsure),
          `${name} rev=${rev} surround=${surround}: missing unsure flag`,
        )
        if (surround) {
          assert.equal(out[0].unsure, undefined)
          assert.equal(out.at(-1)?.unsure, undefined)
        }
      }
    }
  }
})

test('seam conflict preserves review warnings and does not regress matching runs, repeats, pauses, speakers, or zero-length words', () => {
  const left: Word[] = [
    { text: '我', start: 19.4, end: 19.92, speaker: 'A', reviewBefore: true },
    { text: '反对。', start: 19.92, end: 20.2, speaker: 'A' },
  ]
  const right: Word[] = [
    { text: '我不', start: 19.24, end: 19.88, speaker: 'A' },
    { text: '同意。', start: 19.88, end: 20.08, speaker: 'A', reviewAfter: true },
  ]
  const out = left.slice()
  mergeWindow(out, right, 20)
  assert.deepEqual(
    out.map((w) => [w.text, w.start, w.end, !!w.unsure, !!w.reviewBefore, !!w.reviewAfter]),
    [
      ['我', 19.4, 19.92, true, true, false],
      ['反对。', 19.92, 20.2, true, false, true],
    ],
  )

  const same: Word[] = [
    { text: '我', start: 19.4, end: 19.92, speaker: 'A' },
    { text: '反对。', start: 19.92, end: 20.2, speaker: 'A' },
  ]
  const sameOut = same.slice()
  mergeWindow(sameOut, structuredClone(same), 20)
  assert.equal(sameOut.some((w) => w.unsure), false)

  const zeroOut: Word[] = [
    { text: '零', start: 20, end: 20, speaker: 'A' },
    { text: '词', start: 20, end: 20.2, speaker: 'A' },
  ]
  mergeWindow(zeroOut, [{ text: '词', start: 20, end: 20.2, speaker: 'A' }], 20)
  assert.deepEqual(
    zeroOut.map((w) => w.text),
    ['零', '词'],
  )
  assert.equal(zeroOut.some((w) => w.unsure), false)
})

test('shared-middle seam conflicts keep one intact sentence, flag unsure, and respect sentence, pause, and speaker boundaries', () => {
  const [one, two] = windows(0, 42)
  const make = (win: typeof one, items: [string, number, number, string?][]) =>
    alignedWords(
      items.map(([text, a, b]) => ({ text, timestamp: [a - win.start, b - win.start] })),
      win,
      'A',
    ).map((w, i) => (items[i][3] ? { ...w, speaker: items[i][3]! } : w))

  for (const drift of [-0.06, 0, 0.06]) {
    for (const rev of [false, true]) {
      const zhA: [string, number, number][] = [
        ['听好。', 18.72, 19.08],
        ['我', 19.2, 19.5],
        ['会', 19.5, 19.95],
        ['马上', 20.05, 20.4],
        ['反对。', 20.4, 20.8],
      ]
      const zhB: [string, number, number][] = [
        ['我不', 19.2 + drift, 19.5],
        ['会', 19.5, 19.95],
        ['马上', 20.05, 20.4],
        ['同意。', 20.4, 20.8 + drift],
        ['谢谢。', 20.9, 21.17],
      ]
      const out: Word[] = []
      mergeWindow(out, make(one, rev ? [zhA[0], ...zhB.slice(0, -1)] : zhA), one.from)
      mergeWindow(out, make(two, rev ? [...zhA.slice(1), zhB.at(-1)!] : zhB), two.from)
      const text = out.map((w) => w.text).join('')
      assert.ok(
        text === '听好。我会马上反对。谢谢。' || text === '听好。我不会马上同意。谢谢。',
        `zh drift=${drift} rev=${rev} hybrid: ${text}`,
      )
      assert.equal(out[0].unsure, undefined)
      assert.equal(out.at(-1)?.unsure, undefined)
      assert.ok(out.slice(1, -1).some((w) => w.unsure))

      const enA: [string, number, number][] = [
        ['Listen.', 18.72, 19.08],
        ['I', 19.2, 19.56],
        ['think', 19.56, 19.85],
        ['we', 19.85, 20.1],
        ['should', 20.1, 20.37],
        ['refuse.', 20.37, 20.72],
      ]
      const enB: [string, number, number][] = [
        ['I', 19.2 + drift, 19.34 + drift],
        ["don't", 19.34 + drift, 19.56],
        ['think', 19.56, 19.85],
        ['we', 19.85, 20.1],
        ['should', 20.1, 20.37],
        ['accept.', 20.37, 20.72 + drift],
        ['Thanks.', 20.9, 21.17],
      ]
      const enOut: Word[] = []
      mergeWindow(enOut, make(one, rev ? [enA[0], ...enB.slice(0, -1)] : enA), one.from)
      mergeWindow(enOut, make(two, rev ? [...enA.slice(1), enB.at(-1)!] : enB), two.from)
      const enText = enOut.map((w) => w.text).join(' ')
      assert.ok(
        enText === 'Listen. I think we should refuse. Thanks.' ||
          enText === "Listen. I don't think we should accept. Thanks.",
        `en drift=${drift} rev=${rev} hybrid: ${enText}`,
      )
      assert.equal(enOut[0].unsure, undefined)
      assert.equal(enOut.at(-1)?.unsure, undefined)
      assert.ok(enOut.slice(1, -1).some((w) => w.unsure))
    }
  }

  const same: [string, number, number][] = [
    ['我', 19.2, 19.5],
    ['会', 19.5, 19.95],
    ['马上', 20.05, 20.4],
    ['反对。', 20.4, 20.8],
  ]
  const sameOut: Word[] = []
  mergeWindow(sameOut, make(one, same), one.from)
  mergeWindow(sameOut, make(two, same), two.from)
  assert.equal(sameOut.map((w) => w.text).join(''), '我会马上反对。')
  assert.equal(sameOut.some((w) => w.unsure), false)
})

test('internal reviewBefore warnings survive matching, conflicting, and right-only untimed merges', () => {
  const [one, two] = windows(0, 42)
  const make = (win: typeof one, items: [string, number, number, boolean?][]) =>
    alignedWords(
      items.map(([text, a, b, reviewBefore]) => ({
        text,
        timestamp: [a - win.start, b - win.start],
        ...(reviewBefore ? { reviewBefore: true as const } : {}),
      })),
      win,
      'A',
    )

  for (const conflict of [false, true]) {
    for (const gap of [0.04, 0.2, 0.4]) {
      const left = make(one, [
        ['我', 19.26, 19.5],
        ['反对。', 19.5 + gap, 20.22],
      ])
      const right = make(two, [
        [conflict ? '我不' : '我', 19.26, 19.5],
        [conflict ? '同意。' : '反对。', 19.5 + gap, 20.22, true],
      ])
      const out: Word[] = []
      mergeWindow(out, left, one.from)
      mergeWindow(out, right, two.from)
      assert.equal(out.length, 2)
      assert.equal(out[1].reviewBefore, true, `conflict=${conflict} gap=${gap} dropped internal reviewBefore`)
    }
  }

  const leftWords = alignedWords(
    [
      { text: 'whether', timestamp: [19.4, 19.74] },
      { text: 'Frederick', timestamp: [19.94, 20.2] },
    ],
    one,
    'A',
  )
  const rightWords = alignedWords(
    [
      { text: 'whether', timestamp: [1.4, 1.74] },
      { text: 'Sir Frederick', timestamp: [1.94, 2.2], reviewBefore: true, unsure: true, timedText: 'Frederick' },
    ],
    two,
    'A',
  )
  const out = leftWords.slice()
  mergeWindow(out, rightWords, two.from)
  assert.deepEqual(
    out.map((w) => [w.text, !!w.reviewBefore]),
    [
      ['whether', false],
      ['Sir Frederick', true],
    ],
  )
})

test('short-tail seam conflicts with duration drift keep one reading and the following word', () => {
  const [one, two] = windows(0, 42)
  const make = (win: typeof one, items: [string, number, number][]) =>
    alignedWords(
      items.map(([text, a, b]) => ({ text, timestamp: [a - win.start, b - win.start] })),
      win,
      'A',
    )
  const cases: [[string, number, number][], [string, number, number][]][] = [
    [
      [
        ['我', 19.4, 19.96],
        ['反对。', 19.96, 20.06],
      ],
      [
        ['我不', 19.44, 19.96],
        ['同意。', 19.96, 20.16],
        ['谢谢。', 20.18, 20.55],
      ],
    ],
    [
      [
        ['我', 19.4, 19.96],
        ['反对。', 19.96, 20.06],
      ],
      [
        ['我不', 19.4, 19.96],
        ['同意。', 19.96, 20.16],
        ['谢谢。', 20.18, 20.55],
      ],
    ],
    [
      [
        ['我', 19.4, 19.96],
        ['反对。', 19.96, 20.02],
      ],
      [
        ['我不', 19.4, 19.96],
        ['同意。', 19.96, 20.08],
        ['谢谢。', 20.1, 20.55],
      ],
    ],
  ]
  for (const [l, r] of cases) {
    const out: Word[] = []
    mergeWindow(out, make(one, l), one.from)
    mergeWindow(out, make(two, r), two.from)
    const text = out.map((w) => w.text).join('')
    assert.ok(text === '我反对。谢谢。' || text === '我不同意。谢谢。', `unexpected duplicated seam: ${text}`)
    assert.ok(out.slice(0, -1).some((w) => w.unsure))
    assert.equal(out.at(-1)?.text, '谢谢。')
  }
})

test('adjacent non-overlapping same-word across a window seam requires review and protects trailing audio', () => {
  const w = (text: string, start: number, end: number, speaker = 'A'): Word => ({ text, start, end, speaker })
  for (const form of ['bare', 'follow'] as const) {
    for (const shift of [0, 0.04, 0.08, 0.26]) {
      const first = w('um', 19.6, 20)
      const next = w('um', 20 + shift, 20.28 + shift)
      const out: Word[] = [w('Hi.', 18.96, 19.3), first]
      const right: Word[] = [next, ...(form === 'bare' ? [] : [w('here.', next.end + 0.02, next.end + 0.4)])]
      mergeWindow(out, right, 20)
      assert.equal(out.filter((x) => x.text === 'um').length, 1)
      const kept = out.find((x) => x.text === 'um')!
      assert.deepEqual([kept.start, kept.end], [19.6, 20])
      assert.equal(kept.unsure, true)
      if (form === 'bare') assert.equal(kept.reviewAfter, true)
      else assert.equal(out.at(-1)?.reviewBefore, true)

      const duration = next.end + (form === 'bare' ? 0.02 : 0.4)
      const tokens = tokenize(out, duration)
      const rows = roughItems(tokens)
      const selected = selectRows(new Set(), rows, true)
      assert.deepEqual([...selected], [])
      const autoCuts = buildPlan(edit(initial(tokens), roughAction(rows.filter((r) => selected.has(r.id)))).tokens, duration).cuts
      assert.deepEqual(autoCuts, [])

      const umIdx = tokens.findIndex((t) => t.text === 'um')
      const manualCuts = buildPlan(edit(initial(tokens), { type: 'toggle', indices: [umIdx] }).tokens, duration).cuts
      const taken = manualCuts.reduce(
        (a, c) => a + Math.max(0, Math.min(c.end, next.end) - Math.max(c.start, next.start)),
        0,
      )
      assert.equal(taken, 0)
    }
  }

  for (const shift of [0, 0.04, 0.08, 0.26, 0.41]) {
    const first = w('um', 19.6, 20)
    const next = w('um', 20 + shift, 20.28 + shift)
    const out: Word[] = [w('Hi.', 18.96, 19.3), first, next]
    const right: Word[] = [first, next, w('here.', next.end + 0.02, next.end + 0.4)]
    mergeWindow(out, right, 20)
    assert.equal(out.filter((x) => x.text === 'um').length, 2)
    assert.equal(out.some((x) => x.unsure || x.reviewBefore || x.reviewAfter), false)
  }

  for (const form of ['bare', 'follow'] as const) {
    const first = w('um', 19.6, 20)
    const next = w('um', 20.41, 20.69)
    const out: Word[] = [w('Hi.', 18.96, 19.3), first]
    const right: Word[] = [next, ...(form === 'bare' ? [] : [w('here.', next.end + 0.02, next.end + 0.4)])]
    mergeWindow(out, right, 20)
    assert.equal(out.filter((x) => x.text === 'um').length, 2)
    assert.equal(out.some((x) => x.unsure || x.reviewBefore || x.reviewAfter), false)
  }
})

test('weak-overlap cross-seam same-word keeps review evidence and protects trailing audio beyond the kept word', () => {
  const w = (text: string, start: number, end: number, speaker = 'A'): Word => ({ text, start, end, speaker })
  for (const form of ['bare', 'follow'] as const) {
    for (const shift of [-0.08, -0.04, -0.02, -0.001]) {
      const first = w('um', 19.6, 20)
      const next = w('um', 20 + shift, 20.28 + shift)
      const out: Word[] = [w('Hi.', 18.96, 19.3), first]
      const right: Word[] = [next, ...(form === 'bare' ? [] : [w('here.', next.end + 0.02, next.end + 0.4)])]
      mergeWindow(out, right, 20)
      assert.equal(out.filter((x) => x.text === 'um').length, 1)
      const kept = out.find((x) => x.text === 'um')!
      assert.deepEqual([kept.start, kept.end], [19.6, 20])
      assert.equal(kept.unsure, true, `form=${form} shift=${shift}`)
      if (form === 'bare') assert.equal(kept.reviewAfter, true, `shift=${shift}`)
      else assert.equal(out.at(-1)?.reviewBefore, true, `shift=${shift}`)

      const duration = next.end + (form === 'bare' ? 0.02 : 0.4)
      const tokens = tokenize(out, duration)
      const rows = roughItems(tokens)
      const selected = selectRows(new Set(), rows, true)
      assert.deepEqual([...selected], [], `form=${form} shift=${shift}`)
      const autoCuts = buildPlan(
        edit(initial(tokens), roughAction(rows.filter((r) => selected.has(r.id)))).tokens,
        duration,
      ).cuts
      assert.deepEqual(autoCuts, [], `form=${form} shift=${shift}`)

      const umIdx = tokens.findIndex((t) => t.text === 'um')
      const manualCuts = buildPlan(edit(initial(tokens), { type: 'toggle', indices: [umIdx] }).tokens, duration).cuts
      const beyondKept = manualCuts.reduce(
        (a, c) => a + Math.max(0, Math.min(c.end, next.end) - Math.max(c.start, kept.end)),
        0,
      )
      assert.equal(beyondKept, 0, `form=${form} shift=${shift}`)
    }
  }

  const highOut: Word[] = [w('Hi.', 18.96, 19.3), w('um', 19.6, 20)]
  mergeWindow(highOut, [w('um', 19.74, 20.02)], 20)
  assert.equal(highOut.some((x) => x.unsure || x.reviewAfter), false)

  const sameSide: Word[] = [w('go', 20.2, 20.5)]
  mergeWindow(sameSide, [w('go!', 20.22, 20.52)], 20)
  assert.deepEqual(sameSide, [w('go!', 20.2, 20.5)])
})

test('truncated left window at at+CONTEXT chooses complete right evidence without sacrificing unique left audio or splitting opposite sentences', () => {
  const mk = (text: string, times: number[], extra?: Record<number, Partial<Word>>): Word[] =>
    text.split(' ').map((word, i) => ({
      text: word,
      start: times[i],
      end: times[i + 1],
      speaker: 'A',
      ...extra?.[i],
    }))

  const l1 = mk(
    'section in the report that looks useful to our team and',
    [17.38, 17.86, 18.1, 18.22, 18.82, 19.16, 20.66, 21.1, 21.28, 21.42, 21.78, 22],
    { 10: { reviewAfter: true } },
  )
  const r1 = mk(
    'and the report that looks useful to our team, they will present',
    [18.06, 18.12, 18.22, 18.66, 19.16, 20.66, 21.08, 21.3, 21.4, 21.9, 22.1, 22.24, 22.54],
  )
  const out1 = structuredClone(l1)
  mergeWindow(out1, structuredClone(r1), 20)
  assert.equal(out1.map((w) => w.text).join(' '), 'section in the report that looks useful to our team and will present')
  assert.equal(out1[0].text, 'section')
  assert.equal(out1[0].start, 17.38)
  assert.equal(out1[0].unsure, undefined)
  assert.equal(out1[1].start, 17.86)
  assert.equal(out1[1].unsure, true)
  assert.equal(out1[10].end, 22)
  assert.equal(out1[10].unsure, true)
  assert.equal(out1[10].reviewAfter, true)
  assert.equal(out1[11].text, 'will')
  assert.equal(out1[11].start, 22.1)
  assert.equal(out1[11].reviewBefore, true)
  assert.equal(out1.at(-1)?.text, 'present')

  const lUnique = mk("never I say it's been", [18.36, 19.6, 19.94, 20.2, 21.96, 22])
  const rUnique = mk("so I say it's basically with", [19.56, 19.6, 19.94, 20.2, 21.96, 22.3, 22.7])
  const outUnique = structuredClone(lUnique)
  mergeWindow(outUnique, structuredClone(rUnique), 20)
  assert.equal(outUnique.map((w) => w.text).join(' '), "never I say it's been with")
  assert.equal(outUnique[0].text, 'never')
  assert.equal(outUnique[0].start, 18.36)
  assert.equal(outUnique[0].unsure, true)
  assert.equal(outUnique[4].text, 'been')
  assert.equal(outUnique[4].end, 22)
  assert.equal(outUnique[4].unsure, true)
  assert.equal(outUnique.at(-1)?.text, 'with')
  assert.equal(outUnique.at(-1)?.start, 22.3)
  assert.equal(outUnique.at(-1)?.reviewBefore, true)

  const l2 = mk(
    "site I work with that's the plans I do make sense and it's been",
    [18.04, 18.4, 18.66, 18.86, 19.04, 19.42, 20, 20.26, 20.74, 20.92, 21.1, 21.46, 21.76, 21.96, 22],
    { 4: { reviewBefore: true }, 13: { reviewAfter: true } },
  )
  const r2 = mk(
    "I work with that the plans I do make sense and it's basically ready",
    [18.06, 18.66, 18.86, 19.04, 19.24, 20, 20.34, 20.7, 20.92, 21.1, 21.44, 21.76, 21.96, 22.44, 22.86],
  )
  const out2 = structuredClone(l2)
  mergeWindow(out2, structuredClone(r2), 20)
  const text2 = out2.map((w) => w.text).join(' ')
  assert.ok(text2.startsWith('site I work with '))
  assert.ok(text2.endsWith(" the plans I do make sense and it's basically ready"))
  assert.equal(out2.find((w) => w.text === 'that')?.reviewBefore, true)
  assert.equal(out2.find((w) => w.text === 'basically')?.unsure, true)
  assert.equal(out2.find((w) => w.text === 'basically')?.end, 22.44)
  assert.equal(out2.find((w) => w.text === 'basically')?.reviewAfter, true)

  for (const rev of [false, true]) {
    const a = rev ? '我不' : '我'
    const b = rev ? '我' : '我不'
    const u = rev ? '同意。' : '反对。'
    const v = rev ? '反对。' : '同意。'
    const left = mk(`${a} 愿意 在 明天 开会 之前 再 一次 明确 ${u}`, [19.04, 19.42, 20, 20.26, 20.74, 20.92, 21.1, 21.46, 21.76, 21.96, 22])
    const right = mk(`${b} 愿意 在 明天 开会 之前 再 一次 明确 ${v} 谢谢。`, [19.04, 19.24, 20, 20.34, 20.7, 20.92, 21.1, 21.44, 21.76, 21.96, 22.44, 22.86])
    const out = structuredClone(left)
    mergeWindow(out, structuredClone(right), 20)
    const got = out.map((w) => w.text).join(' ')
    assert.ok(
      [left.map((w) => w.text).join(' ') + ' 谢谢。', right.map((w) => w.text).join(' ')].includes(got),
      `hybrid opposite sentence: ${got}`,
    )
    assert.equal(out[0].unsure, true)
    assert.equal(out[9].unsure, true)
  }
})

test('weak right start with truncated left tail keeps one intact sentence without independent clause evidence', () => {
  const mk = (words: string[], times: number[], extra?: Record<number, Partial<Word>>): Word[] =>
    words.map((text, i) => ({
      text,
      start: times[i],
      end: times[i + 1],
      speaker: 'A',
      ...extra?.[i],
    }))

  const cases: [string, string, string, string, string, string[], string][] = [
    ['听好。', '我', '我不', '反对', '同意', '会 在 下次 开会 的 时候 坚决'.split(' '), '谢谢。'],
    ['Listen.', 'We', "We won't", 'reject', 'accept', 'after careful consideration of all the arguments'.split(' '), 'Thanks.'],
  ]
  for (const [intro, one, two, end1, end2, mid, after] of cases) {
    for (const rev of [false, true]) {
      for (const drift of [0, 0.02, 0.04]) {
        const left = mk(
          [intro, rev ? two : one, ...mid, rev ? end2 : end1],
          [17.38, 17.86, 18.1, 18.22, 18.82, 19.16, 20.66, 21.1, 21.42, 21.78, 22],
          { 1: { reviewBefore: true }, 9: { reviewAfter: true } },
        )
        const right = mk(
          [rev ? one : two, ...mid, rev ? end1 : end2, after],
          [18.06 - drift, 18.12, 18.22, 18.66, 19.16, 20.66, 21.08, 21.4, 21.9, 22.1, 22.54],
        )
        const out = structuredClone(left)
        mergeWindow(out, structuredClone(right), 20)
        const line = (xs: Word[]) => xs.map((w) => w.text).join(' ')
        assert.ok(
          [line(left) + ' ' + after, intro + ' ' + line(right)].includes(line(out)),
          `hybrid output: ${line(out)}`,
        )
        assert.equal(out[0].text, intro)
        assert.equal(out[0].unsure, undefined)
        assert.equal(out[1].reviewBefore, true)
        assert.equal(out[1].unsure, true)
        assert.equal(out[9].unsure, true)
        assert.equal(out[9].reviewAfter, true)
        assert.equal(out.at(-1)?.text, after)
        assert.equal(out.at(-1)?.reviewBefore, true)
      }
    }
  }

  const coveredLeft = mk(
    ['我', '会', '马上', '坚决', '反对'],
    [19.2, 19.5, 20, 20.4, 21.4, 22],
  )
  const coveredRight = mk(
    ['我不', '会', '马上', '坚决，', '同意', '谢谢。'],
    [19.2, 19.5, 20, 20.4, 21.4, 22.12, 22.6],
  )
  const coveredOut = structuredClone(coveredLeft)
  mergeWindow(coveredOut, structuredClone(coveredRight), 20)
  const coveredText = coveredOut.map((w) => w.text).join(' ')
  assert.ok(
    coveredText === '我 会 马上 坚决 反对 谢谢。' || coveredText === '我不 会 马上 坚决， 同意 谢谢。',
    `single comma split covered negation: ${coveredText}`,
  )
  assert.equal(coveredOut[0].unsure, true)
  assert.equal(coveredOut[4].unsure, true)

  const sharedCommaLeft = mk(
    ['听好。', '我', '会', '在', '下次', '开会', '的', '时候', '坚决，', '反对'],
    [17.38, 17.86, 18.1, 18.22, 18.82, 19.16, 20.66, 21.1, 21.42, 21.78, 22],
  )
  const sharedCommaRight = mk(
    ['我不', '会', '在', '下次', '开会', '的', '时候', '坚决，', '同意', '谢谢。'],
    [18.06, 18.12, 18.22, 18.66, 19.16, 20.66, 21.08, 21.4, 21.9, 22.1, 22.54],
  )
  const sharedCommaOut = structuredClone(sharedCommaLeft)
  mergeWindow(sharedCommaOut, structuredClone(sharedCommaRight), 20)
  const sharedCommaText = sharedCommaOut.map((w) => w.text).join(' ')
  assert.ok(
    sharedCommaText === '听好。 我 会 在 下次 开会 的 时候 坚决， 反对 谢谢。' ||
      sharedCommaText === '听好。 我不 会 在 下次 开会 的 时候 坚决， 同意 谢谢。',
    `shared comma split double-edge negation: ${sharedCommaText}`,
  )
})

test('unilateral clause punctuation or early left lead cannot splice opposite sentences across a truncated seam', () => {
  const mk = (words: string[], times: number[]): Word[] =>
    words.map((text, i) => ({ text, start: times[i], end: times[i + 1], speaker: 'A' }))
  const line = (xs: Word[]) => xs.map((w) => w.text).join(' ')

  const punctuated: [string, string, string, string, string, string[], string][] = [
    ['听好。', '我', '我不', '反对', '同意', '会 在 认真 比较 两个 方案 后'.split(' '), '谢谢。'],
    ['Listen.', 'We', "We won't", 'reject', 'accept', 'after careful consideration of all the arguments'.split(' '), 'Thanks.'],
  ]
  for (const [intro, one, two, end1, end2, mid, after] of punctuated) {
    for (const rev of [false, true]) {
      for (const mark of ['，', '：', '—', ',']) {
        const rightMid = [...mid]
        rightMid[rightMid.length - 1] += mark
        const left = mk(
          [intro, rev ? two : one, ...mid, rev ? end2 : end1],
          [17.38, 17.86, 18.1, 18.22, 18.82, 19.16, 20.66, 21.1, 21.42, 21.78, 22],
        )
        const right = mk(
          [rev ? one : two, ...rightMid, rev ? end1 : end2, after],
          [18.06, 18.12, 18.22, 18.66, 19.16, 20.66, 21.08, 21.4, 21.9, 22.1, 22.54],
        )
        const out = structuredClone(left)
        mergeWindow(out, structuredClone(right), 20)
        assert.equal(line(out), line(left) + ' ' + after)
        assert.equal(out[0].unsure, undefined)
        assert.equal(out[1].start, 17.86)
        assert.equal(out[1].unsure, true)
        assert.equal(out[out.length - 2].end, 22)
        assert.equal(out[out.length - 2].unsure, true)
        assert.equal(out.at(-1)?.reviewBefore, true)
      }
    }
  }

  const earlyLead: [string, string, string, string, string, string[], string][] = [
    ['听好。', '我', '我不', '反对', '同意', ['会', '认真', '考虑后'], '谢谢。'],
    ['Listen.', 'We', "We won't", 'reject', 'accept', ['after', 'a', 'review'], 'Thanks.'],
  ]
  for (const [intro, one, two, end1, end2, mid, after] of earlyLead) {
    for (const rev of [false, true]) {
      const left = mk(
        [intro, rev ? two : one, ...mid, rev ? end2 : end1],
        [17.78, 18.36, 19.6, 19.94, 20.2, 21.96, 22],
      )
      const right = mk(
        [rev ? one : two, ...mid, rev ? end1 : end2, after],
        [19.56, 19.6, 19.94, 20.2, 21.96, 22.3, 22.7],
      )
      const out = structuredClone(left)
      mergeWindow(out, structuredClone(right), 20)
      assert.equal(line(out), line(left) + ' ' + after)
      assert.equal(out[0].unsure, undefined)
      assert.equal(out[1].text, left[1].text)
      assert.equal(out[1].start, 18.36)
      assert.equal(out[1].unsure, true)
      assert.equal(out[out.length - 2].end, 22)
      assert.equal(out[out.length - 2].unsure, true)
      assert.equal(out.at(-1)?.reviewBefore, true)
    }
  }
})

test('truncated left tail overlapping right continuation is not dropped by unrelated earlier unsure or mid-sentence bridge', () => {
  const mk = (texts: string[], ms: number[], flags: number[], offset: number, extra?: Record<number, Partial<Word>>): Word[] =>
    texts.map((text, i) => ({
      text,
      start: offset + ms[i] / 1000,
      end: offset + ms[i + 1] / 1000,
      speaker: 'A',
      ...(flags.includes(i) ? { unsure: true as const } : {}),
      ...extra?.[i],
    }))

  for (const shift of [-20, 0, 20]) {
    for (const flags of [[0], [0, 3]]) {
      for (const [tail, word] of [
        ['非', '常'],
        ['不', '再'],
      ]) {
        const at = 20
        const left = mk(
          ['加', '男', '没', '有', '打', '森', '林，', '所', '以', '木', '材。'],
          [-550, -310, -70, 50, 170, 410, 590, 1010, 1130, 1430, 1550, 1990],
          [0, 1, 4],
          at,
          { 0: { reviewBefore: true }, 10: { reviewAfter: true } },
        )
        const right = mk(
          ['家', '南', '没', '有', '大', '森', '林，', '所', '以', '木', '材', tail, word, '昂', '贵。'],
          [-530, -290, -50, 70, 190, 370, 550, 970, 1150, 1450, 1570, 1870, 2050, 2230, 2410, 2690].map((x) => x + shift),
          flags,
          at,
        )
        const out: Word[] = [{ text: '前。', start: at - 3, end: at - 2.5, speaker: 'A' }, ...left]
        const next: Word = { text: '后。', start: at + 3.5, end: at + 4, speaker: 'B' }
        mergeWindow(out, [...right, next], at)
        assert.equal(
          out.map((w) => w.text).join(''),
          `前。家南没有大森林，所以木材${tail}${word}昂贵。后。`,
          `shift=${shift} flags=${flags} tail=${tail}`,
        )
        assert.equal(out[0].unsure, undefined)
        assert.equal(out.at(-1)?.unsure, undefined)
        assert.equal(out[1].reviewBefore, true)
        assert.ok(out.slice(1, -1).some((w) => w.unsure))
        assert.equal(out.find((w) => w.text === tail)?.reviewAfter, true)
        assert.ok(out.every((w, i) => w.end > w.start && (!i || w.start + 1e-6 >= out[i - 1].end)))
      }
    }
  }
})

test('both-fuzzy truncated seam keeps overlapping right negation with certain continuation, while guarding unsure-only tails and weak right heads', () => {
  const mk = (texts: string[], ms: number[], flags: number[], offset = 20): Word[] =>
    texts.map((text, i) => ({
      text,
      start: offset + ms[i] / 1000,
      end: offset + ms[i + 1] / 1000,
      speaker: 'A',
      ...(flags.includes(i) ? { unsure: true as const } : {}),
    }))

  // Both sides fuzzy (including the overlapping negation itself), but right has a certain continuation past at+CONTEXT.
  const fuzzyLeft = mk(
    ['加', '男', '没', '有', '打', '森', '林，', '所', '以', '木', '材。'],
    [-550, -310, -70, 50, 170, 410, 590, 1010, 1130, 1430, 1550, 1990],
    [0, 1, 4, 10],
  )
  const fuzzyRight = mk(
    ['家', '南', '没', '有', '大', '森', '林，', '所', '以', '木', '材', '不', '再', '昂', '贵。'],
    [-530, -290, -50, 70, 190, 370, 550, 970, 1150, 1450, 1570, 1870, 2050, 2230, 2410, 2690],
    [0, 11],
  )
  const fuzzyOut: Word[] = [{ text: '前。', start: 17, end: 17.5, speaker: 'A' }, ...fuzzyLeft]
  mergeWindow(fuzzyOut, [...fuzzyRight, { text: '后。', start: 23.5, end: 24, speaker: 'B' }], 20)
  assert.equal(fuzzyOut.map((w) => w.text).join(''), '前。家南没有大森林，所以木材不再昂贵。后。')
  assert.ok(fuzzyOut.slice(1, -1).some((w) => w.unsure))

  // Unsure-only right tail with no certain continuation must not replace a clean left reading.
  const cleanLeft = mk(
    ['加', '男', '没', '有', '打', '森', '林，', '所', '以', '木', '材。'],
    [-550, -310, -70, 50, 170, 410, 590, 1010, 1130, 1430, 1550, 1990],
    [],
  )
  const unsureOnlyRight = mk(
    ['家', '南', '没', '有', '大', '森', '林，', '所', '以', '木', '材', '非'],
    [-530, -290, -50, 70, 190, 370, 550, 970, 1150, 1450, 1570, 1870, 2050],
    [11],
  )
  const unsureOnlyOut = structuredClone(cleanLeft)
  mergeWindow(unsureOnlyOut, unsureOnlyRight, 20)
  assert.equal(unsureOnlyOut.map((w) => w.text).join(''), '加男没有打森林，所以木材。')
  assert.equal(unsureOnlyOut.at(-1)?.reviewAfter, true)
  assert.ok(unsureOnlyOut.some((w) => w.unsure))

  // Weak right head with both sides fuzzy still protects unique left head audio.
  const weakLeft: Word[] = [
    { text: '听好。', start: 17.38, end: 17.86, speaker: 'A' },
    { text: '我', start: 17.86, end: 18.1, speaker: 'A', unsure: true },
    { text: '会', start: 18.1, end: 19.16, speaker: 'A' },
    { text: '坚决', start: 19.16, end: 21.78, speaker: 'A' },
    { text: '反对', start: 21.78, end: 22, speaker: 'A' },
  ]
  const weakRight: Word[] = [
    { text: '我不', start: 18.06, end: 18.12, speaker: 'A', unsure: true },
    { text: '会', start: 18.12, end: 19.16, speaker: 'A' },
    { text: '坚决', start: 19.16, end: 21.9, speaker: 'A' },
    { text: '同意', start: 21.9, end: 22.1, speaker: 'A' },
    { text: '谢谢。', start: 22.1, end: 22.54, speaker: 'A' },
  ]
  const weakOut = structuredClone(weakLeft)
  mergeWindow(weakOut, weakRight, 20)
  assert.equal(weakOut.map((w) => w.text).join(' '), '听好。 我 会 坚决 反对 谢谢。')
  assert.equal(weakOut[1].start, 17.86)
  assert.equal(weakOut.at(-1)?.reviewBefore, true)
})

test('minor tail overlap on an independently timed right continuation does not flip an earlier settled seam conflict', () => {
  const mk = (words: string[], times: number[], offset: number, extra?: Record<number, Partial<Word>>): Word[] =>
    words.map((text, i) => ({
      text,
      start: offset + times[i],
      end: offset + times[i + 1],
      speaker: 'A',
      ...extra?.[i],
    }))

  const cases: [string[], string[], string[], string, string, string[], string, string][] = [
    [
      ['If', 'I', 'was', 'like', 'walking'],
      ['like', 'travel'],
      'back in time forty years and I'.split(' '),
      'would',
      'will',
      'be the person to'.split(' '),
      'create',
      'that',
    ],
    [
      ['Now', 'we', 'are', 'back', 'home'],
      ['back', 'there'],
      'after a trip of two years I'.split(' '),
      'cannot',
      'can',
      'be the one to'.split(' '),
      'confirm',
      'this',
    ],
    [
      ['先', '请', '大家', '听', '我们'],
      ['听', '他们'],
      '说 从 前 很 多 年 我'.split(' '),
      '不能',
      '能',
      '替 对 方 来'.split(' '),
      '确认',
      '结果',
    ],
  ]

  for (const [leftHead, rightHead, mid, leftVerb, rightVerb, tail, nextWord, lastWord] of cases) {
    for (const at of [20, 2780]) {
      for (const delta of [-0.02, 0, 0.02]) {
        const left = mk(
          [...leftHead, ...mid, leftVerb, ...tail],
          [-2.92, -2.7, -2.52, -1.98, -1.48, -1.2, -0.88, -0.76, -0.58, -0.26, 0.16, 0.44, 0.62, 1, 1.18, 1.28, 1.58, 2],
          at,
          { 4: { reviewBefore: true } },
        )
        const right = mk(
          [...rightHead, ...mid, rightVerb, ...tail, nextWord, lastWord],
          [-1.78, -1.48, -1.12, -0.88, -0.74, -0.58, -0.26, 0.16, 0.44, 0.62, 1, 1.18, 1.3, 1.58, 1.84 + delta, 2.46, 2.68],
          at,
          { 9: { reviewAfter: true } },
        )
        const out = structuredClone(left)
        mergeWindow(out, structuredClone(right), at)
        const text = out.map((w) => w.text).join(' ')
        const wanted = [...left.map((w) => w.text), nextWord, lastWord].join(' ')
        assert.equal(text, wanted, `at=${at} delta=${delta}`)
        assert.equal(out[3].unsure, undefined)
        assert.equal(out[4].unsure, true)
        assert.equal(out[4].reviewBefore, true)
        assert.equal(out[12].unsure, true)
        assert.equal(out[12].reviewAfter, true)
        assert.equal(out.at(-2)?.text, nextWord)
        assert.equal(out.at(-2)?.unsure, undefined)
        assert.equal(out.at(-1)?.text, lastWord)
        assert.ok(out.every((w, i) => w.end > w.start && (!i || w.start >= out[i - 1].end - 1e-6)))
      }
    }
  }
})

test('straddling first-word conflict followed by post-boundary shared or short words keeps one intact sentence through captions', () => {
  const [one, two] = Array.from(windows(0, 40))
  const toWords = (
    items: [string, number, number, Partial<Chunk>?][],
    win: (typeof one),
    speaker = 'A',
  ) =>
    alignedWords(
      items.map(([text, startMs, endMs, extra]) => ({
        text,
        timestamp: [startMs / 1000 - win.start, endMs / 1000 - win.start],
        ...extra,
      })),
      win,
      speaker,
    )
  const captionText = (out: Word[]) => {
    const tokens = tokenize(out, 40)
    const srt = captions(tokens, buildPlan(tokens, 40), 'srt')
    return srt
      .split('\n')
      .filter((line) => line.startsWith('[A] '))
      .map((line) => line.slice(4).replaceAll(' ', ''))
      .join('')
  }

  const cases: [string[], string[], number, number, number][] = [
    [['我', '会', '反对。'], ['我不', '会', '同意。'], 19840, 280, 540],
    [['我', '反对。'], ['我不', '同意。'], 19860, 100, 100],
  ]

  for (const [leftPhrase, rightPhrase, first, duration, end] of cases) {
    for (const gap of [0, 40, 80]) {
      for (const offset of [40, 60]) {
        for (const reverse of [false, true]) {
          const buildRow = (
            arr: string[],
            shift: number,
            markHead?: boolean,
            markTail?: boolean,
          ): [string, number, number, Partial<Chunk>?][] =>
            arr.map((text, i) => {
              const x = first + shift + i * (duration + gap)
              const extra: Partial<Chunk> = {}
              if (markHead && i === 0) extra.reviewBefore = true
              if (markTail && i === arr.length - 1) extra.reviewAfter = true
              return [text, x, x + (i === arr.length - 1 ? end : duration), extra]
            })
          const leftWords = toWords(
            [['听好。', 18300, 18850], ...buildRow(reverse ? rightPhrase : leftPhrase, 0, true, false)],
            one,
          )
          const rightWords = toWords(
            [...buildRow(reverse ? leftPhrase : rightPhrase, offset, false, true), ['谢谢。', 21560, 21960]],
            two,
          )
          const out = structuredClone(leftWords)
          mergeWindow(out, rightWords, two.from)
          const actual = out.map((w) => w.text).join('')
          const valid = [leftPhrase, rightPhrase].map((p) => '听好。' + p.join('') + '谢谢。')
          assert.ok(
            valid.includes(actual),
            `spliced sentence (gap=${gap}, offset=${offset}, reverse=${reverse}): ${actual}`,
          )
          assert.equal(captionText(out), actual)
          assert.equal(out[0].text, '听好。')
          assert.equal(out[0].unsure, undefined)
          assert.equal(out[1].reviewBefore, true)
          assert.equal(out[1].unsure, true)
          assert.equal(out[out.length - 2].reviewAfter, true)
          assert.equal(out[out.length - 2].unsure, true)
          assert.equal(out.at(-1)?.text, '谢谢。')
          assert.equal(out.at(-1)?.unsure, undefined)
          assert.ok(out.every((w, i) => w.end > w.start && (!i || w.start >= out[i - 1].end - 1e-7)))
        }
      }
    }
  }
})

test('straddling shared edge words anchor bridged seam conflicts without splicing or swallowing unrelated words', () => {
  const [one, two] = Array.from(windows(0, 40))
  const toWords = (
    items: [string, number, number, Partial<Chunk>?, string?][],
    win: (typeof one),
    defaultSpeaker = 'A',
  ) =>
    items.flatMap(([text, startMs, endMs, extra, speaker]) =>
      alignedWords(
        [{ text, timestamp: [startMs / 1000 - win.start, endMs / 1000 - win.start], ...extra }],
        win,
        speaker ?? defaultSpeaker,
      ),
    )
  const captionText = (out: Word[], speaker = 'A') => {
    const tokens = tokenize(out, 40)
    const srt = captions(tokens, buildPlan(tokens, 40), 'srt')
    return srt
      .split('\n')
      .filter((line) => line.startsWith(`[${speaker}] `))
      .map((line) => line.slice(speaker.length + 3).replaceAll(' ', ''))
      .join('')
  }
  const buildRow = (
    arr: string[],
    first: number,
    width: number,
    gap: number,
    shift: number,
    markHead?: boolean,
    markTail?: boolean,
    unsureAt?: number,
  ): [string, number, number, Partial<Chunk>?][] =>
    arr.map((text, i) => {
      const x = first + shift + i * (width + gap)
      const extra: Partial<Chunk> = {}
      if (markHead && i === 0) extra.reviewBefore = true
      if (markTail && i === arr.length - 1) extra.reviewAfter = true
      if (unsureAt === i) extra.unsure = true
      return [text, x, x + width + (i === arr.length - 1 ? 65 : 0), extra]
    })

  // 1. Leading shared word(s) straddling the 20s seam, divergence starting after 20s (both directions)
  const leadingCases: [string[], string[], number, number][] = [
    [['我', '会', '立刻', '拒绝。'], ['我', '不会', '立刻', '接受。'], 19950, 155],
    [['今天', '我', '会', '立刻', '拒绝。'], ['今天', '我', '不会', '立刻', '接受。'], 19920, 155],
  ]
  for (const [a, b, first, width] of leadingCases) {
    for (const gap of [0, 20, 80]) {
      for (const offset of [-40, -20, 20, 40]) {
        for (const rev of [false, true]) {
          const leftPhrase = rev ? b : a
          const rightPhrase = rev ? a : b
          const out = toWords(
            [['请听。', 18030, 18230], ...buildRow(leftPhrase, first, width, gap, 0, true, false)],
            one,
          )
          const right = toWords(
            [...buildRow(rightPhrase, first, width, gap, offset, false, true), ['谢谢。', 22410, 22960]],
            two,
          )
          mergeWindow(out, right, two.from)
          const actual = out.map((w) => w.text).join('')
          const valid = [a, b].map((p) => '请听。' + p.join('') + '谢谢。')
          assert.ok(valid.includes(actual), `spliced leading-shared sentence: ${actual}`)
          assert.equal(captionText(out), actual)
          assert.equal(out[0].text, '请听。')
          assert.equal(out[0].unsure, undefined)
          assert.equal(out[1].reviewBefore, true)
          assert.ok(out.slice(1, -1).some((w) => w.unsure))
          assert.equal(out[out.length - 2].reviewAfter, true)
          assert.equal(out.at(-1)?.text, '谢谢。')
          assert.equal(out.at(-1)?.unsure, undefined)
          assert.ok(out.every((w, i) => w.speaker === 'A' && w.end > w.start && (!i || w.start >= out[i - 1].end - 1e-7)))
        }
      }
    }
  }

  // 2. Adjacent split vs joined words on shared head, divergent negation, and shared middle bridge
  const splitJoinedCases: [
    [string, number, number, Partial<Chunk>?][],
    [string, number, number, Partial<Chunk>?][],
    string,
    string,
  ][] = [
    // Split/joined shared head: 我们 vs 我 们
    [
      [
        ['我', 19900, 19980, { reviewBefore: true }],
        ['们', 19990, 20080],
        ['会', 20100, 20240],
        ['立刻', 20260, 20400],
        ['拒绝。', 20420, 20640],
      ],
      [
        ['我们', 19890, 20070],
        ['不会', 20090, 20230],
        ['立刻', 20250, 20390],
        ['接受。', 20410, 20630, { reviewAfter: true }],
      ],
      '请听。我们会立刻拒绝。谢谢。',
      '请听。我们不会立刻接受。谢谢。',
    ],
    // Split/joined divergent negation: 会 vs 不 会 (不 overlaps 会)
    [
      [
        ['我', 19930, 20070, { reviewBefore: true }],
        ['会', 20110, 20270],
        ['立刻', 20290, 20440],
        ['拒绝。', 20460, 20680],
      ],
      [
        ['我', 19910, 20050],
        ['不', 20090, 20160],
        ['会', 20160, 20260],
        ['立刻', 20280, 20430],
        ['接受。', 20450, 20670, { reviewAfter: true }],
      ],
      '请听。我会立刻拒绝。谢谢。',
      '请听。我不会立刻接受。谢谢。',
    ],
    // Split/joined middle bridge: 立 刻 vs 立刻
    [
      [
        ['我', 19940, 20090, { reviewBefore: true }],
        ['会', 20110, 20260],
        ['立', 20280, 20350],
        ['刻', 20360, 20440],
        ['拒绝。', 20460, 20680],
      ],
      [
        ['我', 19920, 20070],
        ['不会', 20090, 20240],
        ['立刻', 20260, 20420],
        ['接受。', 20440, 20660, { reviewAfter: true }],
      ],
      '请听。我会立刻拒绝。谢谢。',
      '请听。我不会立刻接受。谢谢。',
    ],
  ]
  for (const [lItems, rItems, expectedA, expectedB] of splitJoinedCases) {
    for (const rev of [false, true]) {
      const out = toWords([['请听。', 18030, 18230], ...(rev ? rItems : lItems)], one)
      const right = toWords([...(rev ? lItems : rItems), ['谢谢。', 22410, 22960]], two)
      mergeWindow(out, right, two.from)
      const actual = out.map((w) => w.text).join('')
      assert.ok(actual === expectedA || actual === expectedB, `spliced split/joined sentence: ${actual}`)
      assert.equal(captionText(out), actual)
      assert.equal(out[0].unsure, undefined)
      assert.equal(out.at(-1)?.unsure, undefined)
      assert.ok(out.slice(1, -1).some((w) => w.unsure))
      assert.ok(out.every((w, i) => w.end > w.start && (!i || w.start >= out[i - 1].end - 1e-7)))
    }
  }

  // 3. Window-left mirror: divergence ends before 20s, trailing shared word(s) straddle 20s
  const trailingCases: [string[], string[], number, number][] = [
    [['会', '立刻', '拒绝', '方案。'], ['不会', '立刻', '接受', '方案。'], 19380, 155],
    [['会', '立刻', '拒绝', '这个', '方案。'], ['不会', '立刻', '接受', '这个', '方案。'], 19220, 155],
  ]
  for (const [a, b, first, width] of trailingCases) {
    for (const offset of [20, 40]) {
      for (const rev of [false, true]) {
        const leftPhrase = rev ? b : a
        const rightPhrase = rev ? a : b
        const out = toWords(
          [['请听。', 18030, 18230], ...buildRow(leftPhrase, first, width, 20, 0, true, false, 2)],
          one,
        )
        const right = toWords(
          [...buildRow(rightPhrase, first, width, 20, offset, false, true), ['谢谢。', 22410, 22960]],
          two,
        )
        mergeWindow(out, right, two.from)
        const actual = out.map((w) => w.text).join('')
        const valid = [a, b].map((p) => '请听。' + p.join('') + '谢谢。')
        assert.ok(valid.includes(actual), `spliced trailing-shared sentence: ${actual}`)
        assert.equal(captionText(out), actual)
        assert.equal(out[0].unsure, undefined)
        assert.equal(out[1].reviewBefore, true)
        assert.equal(out[out.length - 2].reviewAfter, true)
        assert.equal(out.at(-1)?.unsure, undefined)
        assert.ok(out.slice(1, -1).some((w) => w.unsure))
        assert.ok(out.every((w, i) => w.end > w.start && (!i || w.start >= out[i - 1].end - 1e-7)))
      }
    }
  }

  // 4. Guardrails: different speaker or real pause before divergence must not be swallowed
  const diffSpeakerOut = toWords(
    [
      ['请听。', 18030, 18230, undefined, 'A'],
      ['我', 19950, 20105, undefined, 'B'],
      ['会', 20125, 20280, undefined, 'A'],
      ['立刻', 20300, 20455, undefined, 'A'],
      ['拒绝。', 20475, 20695, undefined, 'A'],
    ],
    one,
  )
  const diffSpeakerRight = toWords(
    [
      ['我', 19930, 20085, undefined, 'B'],
      ['不会', 20105, 20260, undefined, 'A'],
      ['立刻', 20280, 20435, undefined, 'A'],
      ['接受。', 20455, 20675, undefined, 'A'],
      ['谢谢。', 22410, 22960, undefined, 'A'],
    ],
    two,
  )
  mergeWindow(diffSpeakerOut, diffSpeakerRight, two.from)
  assert.equal(diffSpeakerOut[1].speaker, 'B')
  assert.equal(diffSpeakerOut[1].text, '我')
  assert.equal(diffSpeakerOut[1].unsure, undefined)
  assert.equal(diffSpeakerOut.map((w) => w.text).join(''), '请听。我不会立刻接受。谢谢。')

  const pausedOut = toWords(
    [
      ['请听。', 18030, 18230],
      ['我', 19500, 19660],
      ['会', 20150, 20300],
      ['立刻', 20320, 20470],
      ['拒绝。', 20490, 20700],
    ],
    one,
  )
  const pausedRight = toWords(
    [
      ['我', 19490, 19650],
      ['不会', 20140, 20290],
      ['立刻', 20310, 20460],
      ['接受。', 20480, 20690],
      ['谢谢。', 22410, 22960],
    ],
    two,
  )
  mergeWindow(pausedOut, pausedRight, two.from)
  assert.equal(pausedOut[1].text, '我')
  assert.equal(pausedOut[1].unsure, undefined)
  assert.equal(pausedOut.map((w) => w.text).join(''), '请听。我不会立刻接受。谢谢。')
})

test('shared sentence-ending word before the seam does not pull post-boundary conflicts into a spliced reading', () => {
  const word = (text: string, startMs: number, endMs: number, speaker = 'A'): Word => ({
    text,
    start: startMs / 1000,
    end: endMs / 1000,
    speaker,
  })
  const clauses = ['会立刻拒绝。', '不会立刻接受。']
  for (const gap of [100, 290, 400]) {
    for (const shift of [-10, 0, 10]) {
      for (const rev of [true, false]) {
        const row = (reverse: boolean, offset: number): Word[] => {
          const t = 20000 + gap / 2 + offset
          return [
            word('我。', t - gap - 160, t - gap),
            word(reverse ? '不会' : '会', t, t + 150),
            word('立刻', t + 170, t + 320),
            word(reverse ? '接受。' : '拒绝。', t + 340, t + 550),
          ]
        }
        const out = [word('请听。', 18030, 18230), ...row(rev, 0)]
        mergeWindow(out, [...row(!rev, shift), word('谢谢。', 22410, 22960)], 20)
        assert.equal(out.map((w) => w.text).join(''), '请听。我。' + clauses[rev ? 0 : 1] + '谢谢。')
        assert.equal(out[1].text, '我。')
        assert.equal(out[1].unsure, undefined)
        assert.ok(out.slice(2, -1).some((w) => w.unsure))
        assert.ok(out.every((w, i) => w.end > w.start && (!i || w.start >= out[i - 1].end - 1e-7)))
      }
    }
  }
})

test('one-sided clock-drift edges around a shared seam run do not trigger bridged conflicts or drop/duplicate tails', () => {
  const mk = (items: [string, number, number][]): Word[] =>
    items.map(([text, start, end]) => ({ text, start, end, speaker: 'A' }))

  // 1. Real head difference + shared run + one-sided right continuation with 20ms clock drift
  const rightTailOut = mk([
    ['designer', 17.98, 18.28],
    ['training', 18.28, 18.76],
    ['to', 18.76, 19.46],
    ['design', 19.46, 19.8],
    ['software', 19.8, 20.3],
    ['to', 20.3, 21.12],
    ['be', 21.12, 21.26],
    ['used', 21.26, 21.8],
  ])
  const rightTailIn = mk([
    ['design', 18.06, 18.34],
    ['training', 18.34, 18.78],
    ['to', 18.78, 19.46],
    ['design', 19.46, 19.8],
    ['software', 19.8, 20.3],
    ['to', 20.3, 21.12],
    ['be', 21.12, 21.26],
    ['used', 21.26, 21.78],
    ['by', 21.78, 22.82],
    ['users', 22.82, 23.4],
  ])
  mergeWindow(rightTailOut, rightTailIn, 20)
  assert.ok(rightTailOut.map((w) => w.text).join(' ').includes('used by users'))

  // 2. Real head difference + shared run + one-sided left tail before a right pause must not duplicate the tail word
  const dupTailOut = mk([
    ['cube', 18.78, 18.96],
    ['os', 18.96, 19.28],
    ['security', 19.28, 20.24],
    ['operating', 20.24, 20.72],
    ['system', 20.72, 21.18],
    ['based', 21.18, 22.0],
  ])
  const dupTailIn = mk([
    ['so', 18.06, 18.44],
    ['as', 18.44, 19.26],
    ['security', 19.26, 20.26],
    ['operating', 20.26, 20.72],
    ['system,', 20.72, 21.22],
    ['based', 21.72, 22.02],
    ['on', 22.02, 22.16],
  ])
  mergeWindow(dupTailOut, dupTailIn, 20)
  const dupText = dupTailOut.map((w) => w.text).join(' ')
  assert.ok(dupText.includes('system, based on') || dupText.includes('system based on'), dupText)
  assert.ok(!dupText.includes('based based'), dupText)

  // 3. One-sided window-start head overlap + shared run + truncated left tail keeps complete right tail
  const headDriftOut = mk([
    ['And', 16.54, 17.54],
    ['we', 17.54, 18.58],
    ['try', 18.58, 18.96],
    ['to', 18.96, 19.16],
    ['think', 21.32, 21.58],
    ['about', 21.58, 21.86],
    ['that', 21.86, 22.0],
  ])
  const headDriftIn = mk([
    ['And', 18.06, 18.42],
    ['we', 18.42, 18.58],
    ['try', 18.58, 18.98],
    ['to', 18.98, 19.16],
    ['think', 21.32, 21.6],
    ['about', 21.6, 21.86],
    ['them.', 21.86, 22.24],
    ['Usually', 22.98, 23.46],
  ])
  mergeWindow(headDriftOut, headDriftIn, 20)
  assert.ok(headDriftOut.map((w) => w.text).join(' ').includes('about them. Usually'))

  // 4. Direct seam conflict with an early left overhang must still trim a weak-overlap right continuation
  const directTailOut = mk([
    ['and', 17.12, 19.0],
    ['I', 19.0, 19.1],
    ['want', 19.1, 19.2],
    ['to', 19.2, 19.3],
    ['tell', 19.3, 19.46],
    ['you', 19.46, 19.6],
    ['about', 19.6, 19.84],
    ['my', 19.84, 20.46],
    ['own', 20.46, 20.64],
    ['bad', 20.64, 20.78],
    ['UX', 20.78, 21.36],
  ])
  const directTailIn = mk([
    ['I', 18.06, 21.3],
    ['will', 21.3, 21.42],
    ['try', 21.42, 21.68],
  ])
  mergeWindow(directTailOut, directTailIn, 20)
  assert.ok(directTailOut.map((w) => w.text).join(' ').includes('UX will try'))
})

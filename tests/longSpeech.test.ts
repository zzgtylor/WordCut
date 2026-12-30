import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import 'fake-indexeddb/auto'
import { cloudGateway, type Bindings } from '../cloud/worker'
import { longSpeech, speechWindow, type SendSpeech } from '../src/longSpeech'
import { encodeWav } from '../src/wav'
import { windows } from '../src/localAsrAudio'
import { openCheckpoint } from '../src/localCheckpoint'
import { LIMIT, MEDIA_SECONDS } from '../src/cloudProtocol'
import { chooseLong } from '../src/longJob'
import type { AudioSource } from '../src/source'
const root = 'https://studio.test/api/cloud/'
const origin = new URL(root).origin
const key = 'k'.repeat(40)
const signal = () => new AbortController().signal
const audio = (duration: number, rate = 16000): AudioSource => ({
  sampleRate: rate,
  duration,
  numberOfChannels: 1,
  length: Math.round(duration * rate),
  peaks: new Float32Array(0),
  read: async (a, b) => [new Float32Array(b - a).fill(0.05)],
})
const result = (word = 'test') => ({ segments: [{ words: [{ word, start: 3, end: 4 }] }] })
async function session(env: Bindings) {
  const r = await cloudGateway(
    new Request(root + 'unlock', { method: 'POST', headers: { origin, authorization: 'Bearer ' + key } }),
    env,
  )
  return r.headers.get('set-cookie')!.split(';')[0]
}
test('large originals use audio windows without increasing the single-session caps', () => {
  assert.equal(chooseLong(LIMIT, MEDIA_SECONDS), false)
  assert.equal(chooseLong(LIMIT + 1, 1), true)
  assert.equal(chooseLong(100, 300.01), true)
  assert.equal(chooseLong(100, undefined), true)
  assert.equal(chooseLong(0, undefined), false)
  assert.equal(chooseLong(3 * 1024 ** 3, 5400), true)
})
test('the gateway accepts only authenticated mono PCM windows, never arbitrary uploads or a browser session', async () => {
  const calls: object[] = []
  const env: Bindings = {
    WORDCUT_ACCESS: key,
    AI: {
      run: async (model, data) => {
        assert.equal(model, '@cf/openai/whisper-large-v3-turbo')
        calls.push(data)
        return result()
      },
    },
  }
  const cookie = await session(env)
  const valid = await encodeWav(audio(1), [{ start: 0, end: 1 }])
  const send = (blob: Blob, other: Record<string, string> = {}) =>
    cloudGateway(
      new Request(root + 'speech', {
        body: blob,
        method: 'POST',
        headers: { origin, cookie, 'content-type': 'audio/wav', 'x-wordcut-language': 'auto', ...other },
      }),
      env,
    )
  assert.equal((await send(valid, { cookie: '' })).status, 401)
  assert.equal((await send(valid, { origin: 'https://other.test' })).status, 403)
  assert.equal((await send(valid, { 'x-wordcut-language': 'other' })).status, 400)
  assert.equal((await send(valid, { 'content-type': 'video/mp4' })).status, 415)
  assert.equal((await send(new Blob([new Uint8Array(960046)]))).status, 413)
  for (const src of [
    new Blob(['oops']),
    new Blob([new Uint8Array(90)]),
    valid.slice(0, -2),
    await encodeWav(audio(1, 24000), [{ start: 0, end: 1 }]),
  ])
    assert.equal((await send(src)).status, 400)
  assert.equal(calls.length, 0)
  const r = await send(valid, { 'x-wordcut-language': 'en' })
  assert.equal(r.status, 200)
  assert.match(r.headers.get('cache-control')!, /no-store/)
  assert.deepEqual(await r.json(), result())
  assert.deepEqual(calls[0], {
    task: 'transcribe',
    audio: Buffer.from(await valid.arrayBuffer()).toString('base64'),
    language: 'en',
  })
  const max = await encodeWav(audio(30), [{ start: 0, end: 30 }])
  assert.equal((await send(max)).status, 200)
  assert.equal('language' in calls[1], false)
  env.AI!.run = async () => {
    throw Error('exceeded daily neurons limit')
  }
  assert.equal((await send(valid)).status, 429)
  env.AI!.run = async () => {
    throw Error('internal secret')
  }
  const bad = await send(valid)
  assert.equal(bad.status, 502)
  assert.doesNotMatch(await bad.text(), /secret/)
})
test('a 62:33.64 source reaches its final timestamp through 188 bounded windows, no whole media buffer', async () => {
  const ranges = Array.from(windows(0, 3753.64))
  const src = audio(3753.64)
  let largest = 0,
    uploaded = 0
  const send: SendSpeech = async (wav) => {
    const w = ranges[uploaded++]
    largest = Math.max(largest, wav.size)
    assert.equal(wav.size, 44 + Math.round(32000 * (w.end - w.start)))
    return result('part' + uploaded)
  }
  const out = await longSpeech(src, 'a'.repeat(64), 'en', signal(), () => {}, send)
  assert.equal(uploaded, 188)
  assert.ok(largest <= 960044)
  assert.equal(out.words.length, 188)
  assert.equal(out.words.at(-1)!.start, ranges.at(-1)!.start + 3)
  assert.equal(out.words.at(-1)!.text, 'part188')
  assert.equal(await out.clear?.(), true)
})
test('interrupted windows resume from a checked prefix without charging a previous window twice', async () => {
  const hash = 'b'.repeat(64)
  const src = audio(64, 48000)
  let calls = 0
  const send: SendSpeech = async (_wave, language) => {
    assert.equal(language, 'en')
    calls++
    if (calls === 2) throw Error('network')
    return result('first')
  }
  await assert.rejects(
    longSpeech(src, hash, 'en', signal(), () => {}, send),
    /network/,
  )
  const other = await openCheckpoint(hash, 'en', 'tiny', 0, 64, 'A')
  assert.equal(other.from, 0)
  const retry = await longSpeech(
    src,
    hash,
    'en',
    signal(),
    () => {},
    async () => result('next' + ++calls),
  )
  assert.equal(calls, 4)
  assert.deepEqual(
    retry.words.map((w) => w.text),
    ['first', 'next3', 'next4'],
  )
  const done = await longSpeech(
    src,
    hash,
    'en',
    signal(),
    () => {},
    async () => {
      throw Error('no replays')
    },
  )
  assert.deepEqual(done.words, retry.words)
  assert.equal(await retry.clear?.(), false)
  assert.equal(await done.clear?.(), true)
})
test('an aborted call cannot commit a response or become a partial transcript', async () => {
  const hash = 'c'.repeat(64)
  const ac = new AbortController()
  await assert.rejects(
    longSpeech(
      audio(61),
      hash,
      'en',
      ac.signal,
      () => {},
      async () => {
        ac.abort()
        return result()
      },
    ),
    { name: 'AbortError' },
  )
  const checkpoint = await openCheckpoint(hash, 'en', 'cloud-whisper-v3-turbo', 0, 61, 'A')
  assert.equal(checkpoint.from, 0)
  await assert.rejects(
    longSpeech(
      audio(3),
      hash,
      'en',
      signal(),
      () => {},
      async () => ({ segments: [] }),
    ),
    /empty/,
  )
  await assert.rejects(
    longSpeech(
      audio(5),
      hash,
      'auto',
      signal(),
      () => {},
      async () => ({ text: 'no clock' }),
    ),
    /timing/,
  )
})
test('an authenticated long-job transport rejects HTTP failures and uses a fixed endpoint', async () => {
  const s = signal()
  for (const [status, msg] of [
    [401, 'locked'],
    [429, 'speech-budget'],
    [503, 'asr'],
  ] as const) {
    await assert.rejects(
      speechWindow(new Blob(['x']), 'en', s, async (url, init) => {
        assert.equal(url, '/api/cloud/speech')
        assert.equal(init?.redirect, 'error')
        assert.equal(init?.method, 'POST')
        return new Response('', { status })
      }),
      new RegExp(msg),
    )
  }
  assert.deepEqual(
    await speechWindow(new Blob(['x']), 'auto', s, async () => Response.json(result())),
    result(),
  )
})

test('checkpoint replay preserves Mandarin and English negation across overlapping windows', async () => {
  const cases = [
    {
      ph: [
        [
          { word: '我', start: 19.38, end: 19.7 },
          { word: '不', start: 19.7, end: 19.7 },
          { word: '同意', start: 19.7, end: 20.1 },
        ],
        [
          { word: '我', start: 1.38, end: 1.7 },
          { word: '同意', start: 1.7, end: 2.1 },
        ],
      ],
      text: '我不同意',
    },
    {
      ph: [
        [
          { word: 'I', start: 19.4, end: 19.8 },
          { word: 'do', start: 19.8, end: 20.2 },
          { word: 'not', start: 20.2, end: 20.2 },
          { word: 'agree', start: 20.2, end: 20.6 },
        ],
        [
          { word: 'I', start: 1.4, end: 1.8 },
          { word: 'do', start: 1.8, end: 2.2 },
          { word: 'agree', start: 2.2, end: 2.6 },
          { word: 'today', start: 3, end: 3.2 },
        ],
      ],
      text: 'Idonotagreetoday',
    },
  ]
  for (const { ph, text } of cases) {
    const run = (start: number, stop = false) =>
      longSpeech(
        audio(64),
        'e'.repeat(64),
        'auto',
        signal(),
        () => {},
        async () => {
          if (start === 1 && stop) throw Error('interrupted')
          return { segments: [{ words: ph[start++] ?? [] }] }
        },
      )
    const full = await run(0)
    assert.equal(
      full.words
        .map((w) => w.text)
        .join('')
        .replaceAll(' ', ''),
      text,
    )
    await full.clear?.()
    await assert.rejects(run(0, true), /interrupted/)
    const resumed = await run(1)
    assert.deepEqual(resumed.words, full.words)
    await resumed.clear?.()
  }
})

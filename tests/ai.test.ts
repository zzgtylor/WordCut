import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { detectRetakes, showNotes, TEXT_MODEL } from '../src/ai'
import { buildPlan, type Token } from '../src/edl'
import { setLanguage } from '../src/i18n'
import { filterModelRetakes } from '../src/rough'

const fakeKey = 'mocked-key-only'
const speech = (text: string, start: number, end: number, deleted = false): Token => ({
  text,
  start,
  end,
  deleted,
  kind: 'word',
  speaker: 'Private Name',
})
const words = [
  speech('Title.', 0, 1),
  speech('Skip this secret.', 1, 4, true),
  speech('Here', 4, 4.4),
  speech('oops,', 4.4, 5),
  speech('Here it is.', 5, 6),
  speech('Next.', 6, 15),
  speech('New topic.', 15, 28),
]
const noop = () => {}
const signal = () => new AbortController().signal

function mockGemini(t: TestContext, answer: (sent: [number, string][]) => unknown) {
  const calls: Request[] = []
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    calls.push(request)
    const body = await request.clone().json()
    const payload = answer(JSON.parse(body.input))
    if (payload instanceof Response) return payload
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload)
    return Response.json({
      id: '1234',
      model: TEXT_MODEL,
      status: 'completed',
      steps: [{ type: 'model_output', content: [{ type: 'text', text }] }],
    })
  })
  return calls
}

test('real browser SDK sends only kept index/text pairs, validates output and leaves EDL unchanged', async (t) => {
  const before = structuredClone(words)
  const calls = mockGemini(t, () => ({
    suggestions: [
      { start: 0, end: 2, reason: 'spans a prior cut' },
      { start: 1, end: 1, reason: 'already deleted' },
      { start: 2, end: 3, reason: ' <b>False</b>\nstart.' },
      { start: 3, end: 4, reason: 'overlapping' },
      { start: 5, end: 5, reason: 'https://bad.invalid' },
      { start: 6, end: 6, reason: fakeKey },
      { start: 5, end: 4, reason: 'reversed' },
      { start: 4, end: 6.5, reason: 'fractional' },
      { start: 4, end: 7, reason: 'out-of-range' },
    ],
  }))
  assert.deepEqual(await detectRetakes(words, fakeKey, signal(), noop), [
    { start: 2, end: 3, reason: 'False start.' },
  ])
  assert.deepEqual(words, before)
  assert.equal(calls.length, 1)
  const request = calls[0]
  assert.equal(request.url, 'https://generativelanguage.googleapis.com/v1beta/interactions')
  assert.equal(request.headers.get('x-goog-api-key'), fakeKey)
  const text = await request.text()
  assert.doesNotMatch(text, /Private Name|Skip this secret|4\.4|mocked-key-only/)
  const body = JSON.parse(text)
  assert.deepEqual(
    JSON.parse(body.input),
    words.flatMap((w, i) => (w.deleted ? [] : [[i, w.text]])),
  )
  assert.equal(body.model, 'gemini-3.5-flash-lite')
  assert.equal(body.store, false)
  assert.equal(body.response_format.mime_type, 'application/json')
  assert.equal(body.response_format.schema.properties.suggestions.items.properties.end.type, 'integer')
})
test('show notes anchor on real sentence starts, use edited time and discard fake timestamps or deleted IDs', async (t) => {
  const calls = mockGemini(t, () => ({
    chapters: [
      { start: 6, title: '08:55 New topic' },
      { start: 4, title: 'not the start of a sentence' },
      { start: 0, title: '00:00 <b>First part</b>' },
      { start: 1, title: 'removed' },
      { start: 52, title: 'out-of-range' },
    ],
  }))
  const notes = await showNotes(words, buildPlan(words, 28), fakeKey, signal(), noop)
  assert.equal(notes, '00:00 First part\n00:12 New topic')
  assert.equal(calls.length, 1)
  const body = await calls[0].json()
  assert.doesNotMatch(body.input, /Private Name|Skip this secret|4\.4/)
  assert.deepEqual(JSON.parse(body.input), [
    [0, 'Title.'],
    [2, 'Here oops, Here it is.'],
    [5, 'Next.'],
    [6, 'New topic.'],
  ])
})
test('overlapping windows retain absolute IDs and deduplicate retakes', async (t) => {
  const tokens = Array.from({ length: 2500 }, (_, i) => speech('item', i, i + 1))
  const starts: number[] = []
  const calls = mockGemini(t, (items) => {
    starts.push(items[0][0])
    return {
      suggestions: [
        { start: 2380, end: 2381, reason: 'NG' },
        { start: 2485, end: 2486, reason: 'restarted' },
      ],
    }
  })
  const list = await detectRetakes(tokens, fakeKey, signal(), noop)
  assert.equal(calls.length, 2)
  assert.deepEqual(starts, [0, 2304])
  assert.deepEqual(list, [
    { start: 2380, end: 2381, reason: 'NG' },
    { start: 2485, end: 2486, reason: 'restarted' },
  ])
})
test('suggestions cannot remove all words or span speakers or a long gap', async (t) => {
  const tokens = [
    speech('A', 0, 1),
    speech('B', 1, 2),
    { ...speech('', 2, 10), kind: 'pause' as const },
    speech('C', 10, 11),
    { ...speech('D', 11, 12), speaker: 'Guest' },
  ]
  mockGemini(t, () => ({
    suggestions: [
      { start: 0, end: 3, reason: 'bad' },
      { start: 3, end: 4, reason: 'bad' },
    ],
  }))
  assert.deepEqual(await detectRetakes(tokens, fakeKey, signal(), noop), [])
})
test('invalid response is handled safely in English and Chinese', async (t) => {
  const calls = mockGemini(t, () => 'malformed ' + fakeKey)
  setLanguage('en')
  t.after(() => setLanguage('zh'))
  await assert.rejects(detectRetakes(words, fakeKey, signal(), noop), (error) => {
    assert.match(String(error), /incomplete/)
    assert.doesNotMatch(String(error), /mocked-key-only/)
    return true
  })
  assert.match((await calls[0].json()).system_instruction, /English/)
  setLanguage('zh')
  await assert.rejects(showNotes(words, buildPlan(words, 28), fakeKey, signal(), noop), /结果不完整/)
})
test('a cancelled or empty request does not reach Gemini', async (t) => {
  const calls = mockGemini(t, () => ({ suggestions: [] }))
  const c = new AbortController()
  c.abort()
  await assert.rejects(detectRetakes(words, fakeKey, c.signal, noop), { name: 'AbortError' })
  await assert.rejects(detectRetakes([], fakeKey, signal(), noop), /没有保留/)
  await assert.rejects(detectRetakes(words, ' ', signal(), noop), /API Key/)
  assert.equal(calls.length, 0)
})
test('abort between windows discards all partial suggestions and stops subsequent requests', async (t) => {
  const c = new AbortController()
  const calls = mockGemini(t, () => ({ suggestions: [] }))
  const input = Array.from({ length: 2500 }, (_, i) => speech('item', i, i + 1))
  let statuses = 0
  await assert.rejects(
    detectRetakes(input, fakeKey, c.signal, () => {
      if (++statuses === 2) c.abort()
    }),
    { name: 'AbortError' },
  )
  assert.equal(calls.length, 1)
})
test('SDK failures never expose error bodies with credentials', async (t) => {
  mockGemini(t, () => Response.json({ error: { message: fakeKey, code: 403 } }, { status: 403 }))
  await assert.rejects(detectRetakes(words, fakeKey, signal(), noop), (error) => {
    assert.match(String(error), /密钥/)
    assert.doesNotMatch(String(error), /mocked-key-only/)
    return true
  })
})

test('chapter anchors account for shortened pauses and never use model clocks', async (t) => {
  const tokens: Token[] = [
    speech('First topic.', 0, 12),
    { ...speech('', 12, 16), kind: 'pause', keep: 0.3 },
    speech('Second topic.', 16, 30),
  ]
  const plan = buildPlan(tokens, 30)
  const calls = mockGemini(t, () => ({
    chapters: [
      { start: 0, title: 'Heading' },
      { start: 2, title: '02:38 New chapter', seconds: 158 },
    ],
  }))
  const notes = await showNotes(tokens, plan, fakeKey, signal(), noop)
  assert.equal(notes, '00:00 Heading\n00:12 New chapter')
  const body = await calls[0].json()
  assert.deepEqual(JSON.parse(body.input), [
    [0, 'First topic.'],
    [2, 'Second topic.'],
  ])
})
test('long chapter requests use disjoint sentence windows and valid, absolute anchors', async (t) => {
  const tokens = Array.from({ length: 1201 }, (_, i) => speech('Part.', i * 4, (i + 1) * 4))
  tokens[tokens.length - 1].end += 15
  const plan = buildPlan(tokens, tokens[tokens.length - 1].end)
  const calls = mockGemini(t, (items) => ({
    chapters: [
      { start: items[0][0], title: items[0][0] === 0 ? 'Start' : 'Final topic' },
      { start: 1200, title: 'Only valid in the last window' },
    ],
  }))
  const notes = await showNotes(tokens, plan, fakeKey, signal(), noop)
  assert.equal(notes, '00:00 Start\n01:20:00 Final topic')
  assert.equal(calls.length, 2)
})

test('media-only names stay out of AI requests and block suggestions that span unrelated recordings', async (t) => {
  const data = [
    speech('Start.', 0, 1),
    speech('Yes.', 1, 2),
    { ...speech('untimed-file-name.wav', 2, 4), mediaOnly: true },
    speech('No.', 4, 5),
    speech('End.', 5, 6),
  ]
  const calls = mockGemini(t, () => ({ suggestions: [{ start: 1, end: 3, reason: 'not connected' }] }))
  const findings = await detectRetakes(data, fakeKey, signal(), noop)
  assert.doesNotMatch(await calls[0].text(), /untimed-file-name/)
  assert.deepEqual(findings, [])
})

test('explicit highlight reranking sends only candidate IDs and kept quotes, ignores hallucinated ranges, repeated IDs and unsafe titles', async (t) => {
  const { chooseHighlights } = await import('../src/ai')
  const example = [
    { first: 4, last: 6, start: 12.1, end: 23, text: 'Chosen quote.', reason: 'local note' },
    { first: 8, last: 12, start: 31.4, end: 52, text: 'Second quote.', reason: 'other local note' },
  ]
  const calls = mockGemini(t, () => ({
    highlights: [
      { start: 99, reason: 'unknown' },
      { start: 8, reason: '<b>Useful tip</b>' },
      { start: 8, reason: 'twice' },
      { start: 4, reason: 'https://oops.invalid' },
    ],
  }))
  const ranked = await chooseHighlights(example, fakeKey, signal(), noop)
  assert.equal(calls.length, 1)
  assert.equal(ranked.length, 1)
  assert.deepEqual(ranked[0], { ...example[1], reason: 'Useful tip' })
  const body = await calls[0].json()
  assert.deepEqual(JSON.parse(body.input), [
    [4, 'Chosen quote.'],
    [8, 'Second quote.'],
  ])
  assert.equal(body.store, false)
  await assert.rejects(chooseHighlights(example, fakeKey, AbortSignal.abort(), noop))
  assert.equal(calls.length, 1)
})

test('side-panel model suggestions cannot remove both Mandarin copies together or separately', async (t) => {
  const tokens = ['原来', '原来', '是你。', '算了，', '明天出发。'].map((text, i) =>
    speech(text, i * 0.3, i * 0.3 + 0.25),
  )
  let candidates: number[][] = []
  mockGemini(t, () => ({
    suggestions: candidates.map(([start, end]) => ({ start, end, reason: 'retake' })),
  }))
  for (const ranges of [
    [[0, 1]],
    [
      [0, 0],
      [1, 1],
    ],
  ]) {
    candidates = [...ranges, [3, 3]]
    const rows = filterModelRetakes(tokens, await detectRetakes(tokens, fakeKey, signal(), noop))
    assert.deepEqual(
      rows.map((r) => [r.start, r.end]),
      [[3, 3]],
    )
  }
  candidates = [[0, 0]]
  const rows = filterModelRetakes(tokens, await detectRetakes(tokens, fakeKey, signal(), noop))
  assert.deepEqual(
    rows.map((r) => [r.start, r.end]),
    [[0, 0]],
  )
})

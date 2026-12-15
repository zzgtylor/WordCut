import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { detectRetakes, type Suggestion } from '../src/ai'
import { evalCases, measure } from '../src/eval'
import { edit, initial } from '../src/edl'
import { roughAction, roughItems, selectRows, localRetakes } from '../src/rough'

const fakeKey = 'mocked-key-only'
const noop = () => {}
const signal = () => new AbortController().signal

function mockGemini(t: TestContext, answer: (sent: [number, string][]) => unknown) {
  const calls: Request[] = []
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    calls.push(request)
    const body = await request.clone().json()
    const payload = answer(JSON.parse(body.input))
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload)
    return Response.json({
      id: '1',
      model: 'gemini-3.5-flash-lite',
      status: 'completed',
      steps: [{ type: 'model_output', content: [{ type: 'text', text }] }],
    })
  })
  return calls
}

// Simulated AI suggestions: two correct cuts plus false positives on the echo,
// emphatic repetition and quoted-speech keep spans. No real network is used.
const modelEn: Suggestion[] = [
  { start: 5, end: 9, reason: 'repeated question, cut it' },
  { start: 10, end: 20, reason: 'false start' },
  { start: 29, end: 30, reason: 'repetition' },
  { start: 34, end: 34, reason: 'quote' },
  { start: 38, end: 38, reason: 'stutter' },
]
const modelZh: Suggestion[] = [
  { start: 3, end: 5, reason: '重复的问题，剪掉' },
  { start: 13, end: 17, reason: '重录' },
  { start: 22, end: 23, reason: '重复' },
  { start: 26, end: 26, reason: '引用' },
  { start: 30, end: 30, reason: '口吃' },
]

const modelByLang: Record<'en' | 'zh', Suggestion[]> = { en: modelEn, zh: modelZh }

test('reference labels round-trip through the scorer', () => {
  for (const lang of ['en', 'zh'] as const) {
    const c = evalCases[lang]
    const demo = c.cut.map((s) => ({ start: s.start, end: s.end, reason: 'reference' }))
    const report = measure('reference', lang, demo)
    assert.equal(report.proposals, c.cut.length)
    assert.equal(report.correct, c.cut.length)
    assert.equal(report.falsePositives, 0)
    assert.equal(report.missed, 0)
  }
})

test('mocked model proposals are reported by language and source, flagging emphasis/echo/quote false positives', async (t: TestContext) => {
  for (const lang of ['en', 'zh'] as const) {
    const c = evalCases[lang]
    mockGemini(t, () => ({ suggestions: modelByLang[lang] }))
    const proposals = await detectRetakes(c.tokens, fakeKey, signal(), noop)
    const report = measure('mock-gemini', lang, proposals)
    assert.equal(report.proposals, 5)
    assert.equal(report.correct, 2)
    assert.equal(report.falsePositives, 3)
    assert.equal(report.missed, 0)
  }
})

test('reference labels and a mocked response are reported separately', () => {
  const c = evalCases.en
  const demo = measure(
    'reference',
    'en',
    c.cut.map((s) => ({ start: s.start, end: s.end })),
  )
  const model = measure('mock-gemini', 'en', modelEn)
  assert.notEqual(demo.source, model.source)
  assert.equal(demo.falsePositives, 0)
  assert.equal(model.falsePositives, 3)
})

test('exact labels count once and partial matches, overcuts and duplicates never score', () => {
  for (const lang of ['en', 'zh'] as const) {
    const [target] = evalCases[lang].cut
    const { start, end } = target
    const report = measure('boundary', lang, [
      { start, end: end - 1 },
      { start, end: end + 1 },
      target,
      target,
      { start, end: start - 1 },
    ])
    assert.deepEqual(report, {
      source: 'boundary',
      lang,
      proposals: 5,
      correct: 1,
      falsePositives: 4,
      missed: 1,
    })
  }
})

test('local review suggestions match both labels per language without removing protected phrases', () => {
  for (const lang of ['en', 'zh'] as const) {
    const c = evalCases[lang]
    const proposals = localRetakes(c.tokens)
    const report = measure('local', lang, proposals)
    assert.equal(report.falsePositives, 0)
    assert.equal(report.correct, c.cut.length)
    assert.equal(proposals.filter((p) => p.reviewFirst).length, lang === 'en' ? 1 : 2)
    assert.equal(report.missed, c.cut.length - report.correct)
    assert.deepEqual(
      c.keep.filter((k) => proposals.some((p) => p.start <= k.end && k.start <= p.end)),
      [],
    )
  }
})

test('declining misleading rows preserves the exact tokens, one undo restores all accepted rows', () => {
  for (const lang of ['en', 'zh'] as const) {
    const c = evalCases[lang]
    const before = initial(c.tokens)
    const snapshot = structuredClone(c.tokens)
    const rows = roughItems(c.tokens, modelByLang[lang], { threshold: Infinity, fillers: [] })
    // Score all five mocked responses, but only present unquoted rows for review.
    // Check the exact span that was suppressed rather than just a smaller count.
    assert.equal(modelByLang[lang].length, 5)
    const bounds = ({ start, end }: { start: number; end: number }) => [start, end]
    const quote = lang === 'en' ? 34 : 26
    assert.deepEqual(rows.map(bounds), modelByLang[lang].filter((r) => r.start !== quote).map(bounds))
    const keep = rows.filter((r) => c.keep.some((k) => r.start <= k.end && r.end >= k.start))
    assert.deepEqual(keep.map(bounds), [modelByLang[lang][0], modelByLang[lang][2]].map(bounds))
    let selected = selectRows(selectRows(new Set(), rows, true), keep, false)
    for (const r of rows.filter((r) => r.reviewFirst)) {
      assert.ok(!selected.has(r.id))
      selected = selectRows(selected, [r], true, true)
    }
    const accepted = rows.filter((r) => selected.has(r.id))
    assert.equal(accepted.length, 2)
    const after = edit(before, roughAction(accepted, 0.3, { confirmedRepeats: [...selected] }))
    assert.equal(after.undo.length, 1)
    snapshot.forEach((token, i) => {
      if (c.cut.some((r) => i >= r.start && i <= r.end)) assert.ok(after.tokens[i].deleted, lang + ' ' + i)
      else assert.deepEqual(after.tokens[i], token)
    })
    assert.deepEqual(before.tokens, snapshot)
    const restored = edit(after, { type: 'undo' })
    assert.deepEqual(restored.tokens, snapshot)
    assert.deepEqual(edit(restored, { type: 'redo' }).tokens, after.tokens)
  }
})

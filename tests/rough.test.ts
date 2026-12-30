import assert from 'node:assert/strict'
import { test } from 'node:test'
import 'fake-indexeddb/auto'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { buildPlan, edit, initial, tokenize, transcript, type Token } from '../src/edl'
import {
  quickEditGuards,
  roughAction,
  roughItems,
  scheduleQuickEditGuards,
  selectRows,
  uncachedQuickEditGuards,
} from '../src/rough'
import { Tools } from '../src/Tools'
import { demoTools } from '../src/demoTools'
import { loadDraft, saveDraft } from '../src/drafts'
import type { Track } from '../src/project'
import en from '../src/demo-en.json'
import zh from '../src/demo.json'

function script(text: string) {
  const words = text.split(' ').map((text, i) => ({ start: i, end: i + 1, text, speaker: 'A' }))
  return tokenize(words, words.length)
}
function mark(start: number, end: number) {
  return { start, end, reason: 'Discarded take' }
}
function spans(tokens: Token[], suggestions: ReturnType<typeof mark>[] = []) {
  return roughItems(tokens, suggestions).map(({ kind, start, end }) => [kind, start, end])
}

test('English demo compares the two takes, counts each cut once and predicts the rendered EDL duration', () => {
  const tokens = tokenize(en, 30)
  const preset = demoTools({ demo: true, demoLang: 'en' }, tokens, buildPlan(tokens, 30), false)!
  const items = roughItems(tokens, preset.suggestions)
  assert.deepEqual(items, roughItems(tokens))
  assert.deepEqual(
    items.map((i) => i.kind),
    ['gap', 'filler', 'repeat', 'gap', 'gap'],
  )
  const [, , retake] = items
  assert.equal(
    tokens
      .slice(retake.start, retake.end + 1)
      .map((t) => t.text)
      .join(' '),
    'I found a bakery last Friday. Wait, let me start over.',
  )
  const original = initial(tokens)
  const action = roughAction(items)
  const preview = edit(original, action)
  assert.deepEqual(original, initial(tokenize(en, 30)))
  assert.ok(Math.abs(buildPlan(preview.tokens, 30).total - 22.7362) < 1e-7)
  assert.match(transcript(preview.tokens), /Well, I found a bakery last spring/)
  assert.deepEqual(roughItems(preview.tokens, preset.suggestions), [])
  assert.equal(edit(preview, action), preview)
  assert.equal(preview.undo.length, 1)
  const undone = edit(preview, { type: 'undo' })
  assert.deepEqual(undone.tokens, original.tokens)
  assert.deepEqual(edit(undone, { type: 'redo' }), preview)
})

test('Chinese demo keeps meaningful conjunctions and does not relabel unchecked fillers as retakes', () => {
  const tokens = tokenize(zh, 72.6236)
  const preset = demoTools({ demo: true, demoLang: 'zh' }, tokens, buildPlan(tokens, 72.6236), false)!
  const items = roughItems(tokens, preset.suggestions)
  assert.deepEqual(
    items.filter((i) => i.kind !== 'gap').map((i) => [i.kind, tokens[i.start].text]),
    [
      ['filler', '嗯，'],
      ['filler', '呃，'],
    ],
  )
  assert.equal(items.length, 5)
  const edited = edit(initial(tokens), roughAction(items))
  assert.match(transcript(edited.tokens), /就是有一天/)
  assert.match(transcript(edited.tokens), /然后/)
  const gapsOnly = roughItems(tokens, preset.suggestions, { fillers: [] })
  assert.deepEqual(
    gapsOnly,
    items.filter((i) => i.kind === 'gap'),
  )
  assert.deepEqual(
    roughItems(tokens, [], { fillers: ['就是'] })
      .filter((i) => i.kind === 'filler')
      .map((i) => tokens[i.start].text),
    ['就是'],
  )
})

test('local phrase matching requires adjacent, same-speaker repetition or an explicit restart', () => {
  assert.deepEqual(spans(script('We fixed it. We fixed it.')), [['repeat', 0, 2]])
  assert.deepEqual(spans(script('这 是 第一 组。 我 重说 一遍。 这 是 第一 个。')), [['repeat', 0, 6]])
  for (const text of [
    'Cut it cut it',
    'yes yes yes yes yes yes',
    'Did we win? Did we win?',
    'We like the sun. We like the moon.',
  ]) {
    assert.deepEqual(spans(script(text)), [])
  }
  const tokens = script('Who knows why Who knows why')
  tokens[3].speaker = 'B'
  assert.deepEqual(spans(tokens, [mark(0, 3)]), [])
  tokens[3].speaker = 'A'
  tokens[2].deleted = true
  assert.deepEqual(spans(tokens, [mark(0, 2)]), [])
})

test('overlapping, invalid and all-speech model suggestions cannot wipe the script or double-count a filler', () => {
  const tokens = script('Um, wrong take sorry actual take')
  const items = roughItems(tokens, [
    mark(1, 3),
    mark(0, 2),
    mark(0, 2),
    mark(-1, 3),
    mark(3, 2),
    mark(1, 98),
    mark(3, 5),
  ])
  assert.deepEqual(
    items.map((i) => [i.kind, i.start, i.end]),
    [['repeat', 0, 2]],
  )
  assert.equal(items[0].reason, 'Discarded take')
  assert.deepEqual(spans(script('One whole line'), [mark(0, 2)]), [])
  const h = initial(script('Um uh'))
  assert.equal(roughItems(h.tokens).length, 1)
  assert.equal(edit(h, { type: 'rough', indices: [0, 1], gaps: [], keep: 0.3 }), h)
  assert.equal(edit(h, roughAction([])), h)
})

test('strict threshold, individual opt-outs and protected tails all survive review', () => {
  const tokens = tokenize(
    [
      { text: 'umm', start: 0, end: 1, speaker: 'A' },
      { text: 'uh', start: 1.8, end: 2, speaker: 'A' },
      { text: 'fine', start: 3, end: 4, speaker: 'A' },
    ],
    200,
  )
  const h = initial(tokens)
  assert.deepEqual(spans(tokens), [
    ['filler', 2, 2],
    ['gap', 3, 3],
  ])
  const selected = roughItems(tokens, [], { threshold: 0.75, keep: 0.25 }).filter(
    (i) => i.kind === 'gap' && i.start !== 3,
  )
  const partial = edit(h, roughAction(selected, 0.25))
  assert.deepEqual(
    partial.tokens.map((t) => t.keep),
    [undefined, 0.25, undefined, undefined, undefined, undefined],
  )
  assert.ok(partial.tokens.every((t) => !t.deleted))
  assert.equal(tokens[5].protected, true)
  assert.equal(edit(h, { type: 'rough', indices: [5], gaps: [5], keep: 0.3 }), h)
  assert.equal(edit(h, roughAction(selected, 0)), h)
  const previous = edit(h, { type: 'toggle', indices: [2, 3] })
  assert.equal(edit(previous, roughAction(roughItems(tokens))), previous)
})

test('a rough cut is a single draft-safe history entry including the previous gap length', async () => {
  const h = initial(tokenize(en, 30))
  const first = edit(h, { type: 'shorten', indices: [13], keep: 0.9 })
  const applied = edit(first, roughAction(roughItems(first.tokens)))
  assert.equal(applied.tokens[13].keep, 0.3)
  const file = new File(['test'], 'demo.wav')
  const track = { duration: 30, demo: false, title: 'Draft', hash: 'rough', name: file.name, file } as Track
  const reload = async () => (await loadDraft('rough', undefined, undefined, async () => track)).history
  const rev = await saveDraft('rough', 0, track, applied)
  const restored = await reload()
  assert.deepEqual(restored, applied)
  const undone = edit(restored, { type: 'undo' })
  assert.deepEqual(undone.tokens, first.tokens)
  assert.deepEqual(undone.undo, first.undo)
  await saveDraft('rough', rev, track, undone)
  assert.deepEqual(edit(await reload(), { type: 'redo' }), applied)
  assert.equal(edit(undone, { type: 'toggle', indices: [0] }).redo.length, 0)
})

test('a damaged rough cut with a word listed as a pause is rejected on restore', async () => {
  const file = new File(['test'], 'broken.wav')
  const track = {
    duration: 3,
    demo: false,
    title: 'Corrupt',
    hash: 'invalid',
    name: file.name,
    file,
  } as Track
  const h = initial(script('one two three'))
  h.undo.push({ type: 'rough', indices: [0], gaps: [1], keep: 0.3, prior: [null] })
  await saveDraft('broken', 0, track, h)
  await assert.rejects(
    loadDraft('broken', undefined, undefined, async () => track),
    /草稿数据不完整|Draft data is incomplete/,
  )
})

function buildLongChineseTranscript(wordCount = 15000) {
  const pool = '今天我们讨论一下这个项目在产品设计开发测试上线复盘过程中的关键细节与用户体验优化方法'
  let seed = 20261227
  const nextChar = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return pool[seed % pool.length]
  }
  const words: { text: string; start: number; end: number; speaker: string }[] = []
  let time = 0
  const pushWord = (text: string) => {
    words.push({ text, start: time, end: time + 0.2, speaker: 'A' })
    time += 0.2
  }
  for (let i = 0; i < wordCount; i++) {
    if (i > 0 && i % 20 === 0) time += 0.8
    if (i === 600) {
      for (const ch of ['这', '一', '句', '不', '要', '了', '重', '新', '说', '一', '遍', '嗯', '正', '式', '开', '始。'])
        pushWord(ch)
      continue
    }
    if (i === 4200) {
      for (const ch of ['他', '说', '“嗯', '这', '个', '好”', '然', '后', '继', '续。']) pushWord(ch)
      continue
    }
    if (i === 9800) {
      for (const ch of ['是', '三', '个', '人', '我', '说', '错', '了', '应', '该', '是', '五', '个', '人', '嗯。'])
        pushWord(ch)
      continue
    }
    if (i > 0 && i % 181 === 0) pushWord('嗯')
    else pushWord(nextChar())
  }
  return { tokens: tokenize(words, time + 1), duration: time + 1 }
}

test('60-minute Chinese transcript incremental quickEditGuards matches full scan bit-for-bit across edits and undos at a fraction of cold cost', () => {
  const { tokens: base } = buildLongChineseTranscript(15000)
  const t0 = performance.now()
  const initialUncached = uncachedQuickEditGuards(base)
  const coldMs = performance.now() - t0
  const initialCached = quickEditGuards(base)
  assert.deepEqual(initialCached.quoted, initialUncached.quoted)
  assert.deepEqual(initialCached.reserved, initialUncached.reserved)
  // Retake replacement and quoted filler must stay protected
  assert.ok(initialCached.reserved.some(Boolean))
  assert.ok(initialCached.quoted.some(Boolean))

  let h = initial(base)
  const editTargets = [50, 625, 4210, 7500, 9820, 14900]
  const samples: number[] = []
  for (const target of editTargets) {
    let idx = target
    while (h.tokens[idx] && h.tokens[idx].kind !== 'word') idx++
    h = edit(h, { type: 'toggle', indices: [idx] })
    const start = performance.now()
    const fast = quickEditGuards(h.tokens)
    samples.push(performance.now() - start)
    const full = uncachedQuickEditGuards(h.tokens)
    assert.deepEqual(fast.quoted, full.quoted, `quoted mismatch after toggling ${idx}`)
    assert.deepEqual(fast.reserved, full.reserved, `reserved mismatch after toggling ${idx}`)
  }
  // Undo and redo must also stay bit-identical and fast
  const undone = edit(h, { type: 'undo' })
  const uStart = performance.now()
  const fastUndo = quickEditGuards(undone.tokens)
  samples.push(performance.now() - uStart)
  assert.deepEqual(fastUndo, uncachedQuickEditGuards(undone.tokens))

  // Editing an opening quote propagates cleanly across the turn
  const quoteIdx = undone.tokens.findIndex((t) => t.text.includes('“'))
  assert.ok(quoteIdx > 0)
  const unquoted = edit(undone, { type: 'correct', index: quoteIdx, to: '嗯' })
  assert.deepEqual(quickEditGuards(unquoted.tokens), uncachedQuickEditGuards(unquoted.tokens))

  samples.sort((a, b) => a - b)
  const medianMs = samples[Math.floor(samples.length / 2)]
  assert.ok(
    medianMs < Math.max(12, coldMs * 0.35),
    `expected incremental median (${medianMs.toFixed(2)} ms) << cold scan (${coldMs.toFixed(2)} ms)`,
  )
})

test('closed Quick Edits panel defers computation and async guard scheduling binds results strictly to matching tokens', async () => {
  const { tokens, duration } = buildLongChineseTranscript(3000)
  const plan = buildPlan(tokens, duration)
  const collapsedHtml = renderToStaticMarkup(
    createElement(Tools, {
      active: false,
      toolsLocked: false,
      pauses: { threshold: 0.8, keep: 0.3 },
      setPauses: () => {},
      studio: () => {},
      rough: () => {},
      preview: () => {},
      checkWord: () => {},
      tokens,
      duration,
      quiet: 0,
      edited: plan,
      clear: () => {},
      shorten: () => {},
      sample: false,
      opened: false,
      close: () => {},
      ai: () => {},
      suggestions: [],
      review: () => {},
    }),
  )
  assert.match(collapsedHtml, /id="quick-edits"/)
  assert.doesNotMatch(collapsedHtml, /filler-card/)

  // Out-of-order / superseded token schedules must never deliver stale guards
  const nextTokens = edit(initial(tokens), { type: 'toggle', indices: [0] }).tokens
  const delivered: (readonly Token[])[] = []
  const cancelFirst = scheduleQuickEditGuards(tokens, (resolvedTokens) => {
    delivered.push(resolvedTokens)
  })
  cancelFirst()
  await new Promise<void>((resolve) => {
    scheduleQuickEditGuards(nextTokens, (resolvedTokens, guards) => {
      delivered.push(resolvedTokens)
      assert.equal(resolvedTokens, nextTokens)
      assert.deepEqual(guards, uncachedQuickEditGuards(nextTokens))
      resolve()
    })
  })
  assert.deepEqual(delivered, [nextTokens])
})

for (const [n, idx, anchor] of [
  [2400, 1250, 580],
  [3500, 1780, 1020],
  [3200, 1650, 1010],
  [2600, 1348, 750],
  [3200, 1450, 992],
  [4400, 1990, 1120],
  [1800, 950, 445],
]) {
  test('full restart context after distant deletion ' + idx, () => {
    let time = 0
    const labels = new Map([
      [anchor - 1, '我们今天读书。'],
      [anchor, '这一句不要了重新说一遍'],
      [idx - 164, '嗯'],
      [idx - 2, '重录'],
    ])
    const words = Array.from({ length: n }, (_, i) => {
      if ([idx - 75, idx - 30, idx + 55, idx + 115].includes(i)) time++
      return {
        text: labels.get(i) ?? String.fromCodePoint(0x4e00 + i),
        speaker: 'A',
        start: time,
        end: (time += 0.17),
      }
    })
    const tokens = tokenize(words, time)
    const old = quickEditGuards(tokens)
    assert.equal(old.reserved[idx - 164], 1)
    const copy = tokens.slice()
    copy[idx] = { ...copy[idx], deleted: true }
    const actual = quickEditGuards(copy)
    const full = uncachedQuickEditGuards(copy)
    assert.equal(full.reserved[idx - 164], 1)
    assert.equal(actual.reserved.filter((v, i) => v !== full.reserved[i]).length, 0)
    assert.deepEqual(actual, full)
    assert.deepEqual(quickEditGuards(tokens), uncachedQuickEditGuards(tokens))
  })
}

test('exact guards across quiet gaps, quoted turns, edits, undo and redo', () => {
  let time = 0
  const words = Array.from({ length: 120 }, (_, i) => {
    if (i) time += 0.8
    const phrase =
      i === 48 || i === 49 ? '今天一起去学校' : i === 60 ? '“开始。' : i === 65 ? '结束。”' : '接着讲嗯'
    return Array.from(phrase, (text) => ({ text, speaker: 'A', start: time, end: (time += 0.2) }))
  }).flat()
  let h = initial(tokenize(words, time))
  function verify() {
    const fast = quickEditGuards(h.tokens)
    assert.deepEqual(fast, uncachedQuickEditGuards(h.tokens))
    assert.equal(quickEditGuards(h.tokens), fast)
    return fast
  }
  const base = verify()
  const first = h.tokens.findIndex((t) => t.text === '今')
  const quote = h.tokens.findIndex((t) => t.text === '“')
  assert.equal(base.quoted[quote + 8], 1)
  assert.equal(base.reserved[first + 8], 1)
  for (const index of [first + 8, first, quote + 8, first + 8]) {
    h = edit(h, { type: 'toggle', indices: [index] })
    verify()
  }
  h = edit(h, { type: 'correct', index: quote, to: '好' })
  verify()
  for (const type of ['undo', 'undo', 'redo', 'redo'] as const) {
    h = edit(h, { type })
    verify()
  }
})

test('unsure fillers and repeats are never preselected or applied without explicit confirmation', async () => {
  const { registerHooks } = await import('node:module')
  registerHooks({
    load(url, context, next) {
      if (url.endsWith('.css')) return { format: 'module', shortCircuit: true, source: 'export default {}' }
      return next(url, context)
    },
  })
  const { RoughDialog } = await import('../src/RoughDialog')
  const { roughCut } = await import('../src/sdk')
  const { refreshSelection } = await import('../src/rough')

  const fillerTokens = tokenize(
    [
      { text: '今天', start: 0, end: 0.4, speaker: 'S1' },
      { text: '呃', start: 0.4, end: 0.8, speaker: 'S1', unsure: true },
      { text: '我们出发。', start: 0.8, end: 1.4, speaker: 'S1' },
    ],
    1.6,
  )
  const fillerRows = roughItems(fillerTokens, [], { threshold: 0.8, keep: 0.3 })
  assert.equal(fillerRows.length, 1)
  assert.equal(fillerRows[0].kind, 'filler')
  assert.equal(fillerRows[0].reviewFirst, true)
  const fillerSelected = selectRows(new Set(), fillerRows, true)
  assert.deepEqual([...fillerSelected], [])
  const fillerBypass = edit(
    initial(fillerTokens),
    roughAction(fillerRows, 0.3, { threshold: 0.8, confirmedGaps: [], confirmedRepeats: [] }),
  )
  assert.deepEqual(
    fillerBypass.tokens.filter((t) => t.deleted).map((t) => t.text),
    [],
  )
  const fillerConfirmed = edit(
    initial(fillerTokens),
    roughAction(fillerRows, 0.3, {
      threshold: 0.8,
      confirmedGaps: [],
      confirmedRepeats: [],
      confirmedFillers: [fillerRows[0].id],
    }),
  )
  assert.deepEqual(
    fillerConfirmed.tokens.filter((t) => t.deleted).map((t) => t.text),
    ['呃'],
  )
  const fakeTrack: any = {
    title: 'Test',
    name: 't.wav',
    duration: 1.6,
    hash: 'a'.repeat(64),
    demo: true,
    file: new File([], 't.wav'),
    buffer: {
      sampleRate: 8000,
      numberOfChannels: 1,
      length: 12800,
      duration: 1.6,
      peaks: new Float32Array(16),
      read: async (a: number, b: number) => [new Float32Array(b - a)],
    },
  }
  const html = renderToStaticMarkup(
    createElement(RoughDialog, {
      options: { threshold: 0.8, keep: 0.3, fillers: ['呃'] },
      current: buildPlan(fillerTokens, 1.6),
      history: initial(fillerTokens),
      track: fakeTrack,
      demo: true,
      initialSuggestions: [],
      close: () => {},
      apply: () => {},
    }),
  )
  assert.ok(!/停顿较长|gaps? with long or uncertain/i.test(html), 'review-required filler miscounted as gap in UI')
  assert.ok(!/缩短 .* 的停顿|Shorten gap at/i.test(html), 'review-required filler labeled as gap in aria-label')

  const retainedUnsureWords = [
    { text: 'we', start: 0, end: 0.2, speaker: 'S1' },
    { text: 'should', start: 0.2, end: 0.4, speaker: 'S1' },
    { text: 'leave.', start: 0.4, end: 0.7, speaker: 'S1' },
    { text: 'we', start: 0.8, end: 1.0, speaker: 'S1' },
    { text: 'should', start: 1.0, end: 1.2, speaker: 'S1', unsure: true },
    { text: 'leave.', start: 1.2, end: 1.5, speaker: 'S1' },
  ]
  const repeatTokens = tokenize(retainedUnsureWords, 1.8)
  const repeatRows = roughItems(repeatTokens, [], { threshold: 0.8, keep: 0.3 })
  assert.equal(repeatRows.length, 1)
  assert.equal(repeatRows[0].reviewFirst, true)
  assert.deepEqual([...selectRows(new Set(), repeatRows, true)], [])
  assert.deepEqual([...refreshSelection(repeatRows, new Set(), repeatRows)], [])
  const repeatBypass = edit(
    initial(repeatTokens),
    roughAction(repeatRows, 0.3, { threshold: 0.8, confirmedGaps: [], confirmedRepeats: [] }),
  )
  assert.deepEqual(
    repeatBypass.tokens.filter((t) => t.deleted).map((t) => t.text),
    [],
  )
  const repeatConfirmed = edit(
    initial(repeatTokens),
    roughAction(repeatRows, 0.3, { threshold: 0.8, confirmedGaps: [], confirmedRepeats: [repeatRows[0].id] }),
  )
  assert.deepEqual(
    repeatConfirmed.tokens.filter((t) => t.deleted).map((t) => t.text),
    ['we', 'should', 'leave.'],
  )
  const sdkResult = roughCut({
    version: 1,
    sources: [{ name: 'clip.wav', duration: 1.8, words: retainedUnsureWords }],
  })
  assert.equal(sdkResult.applied.length, 0)
  assert.equal(sdkResult.review.some((r) => r.kind === 'repeat' && r.reviewFirst), true)
})

test('uncertain differing tail in second take requires review without affecting unrelated following sentences or certain retakes', async () => {
  const { roughCut, plan } = await import('../src/sdk')
  const makeWords = (phrase: string, mark?: { index: number; flag: 'unsure' | 'reviewBefore' }) =>
    phrase.split(' ').map((text, i): {
      text: string
      speaker: string
      start: number
      end: number
      unsure?: boolean
      reviewBefore?: boolean
    } => ({
      text,
      speaker: 'S1',
      start: i * 0.3,
      end: (i + 1) * 0.3,
      ...(mark && i === mark.index ? { [mark.flag]: true } : {}),
    }))

  const votePhrase = 'We should vote yes. Let me start over. We should vote no.'
  const voteUnsureTail = makeWords(votePhrase, { index: 11, flag: 'unsure' })
  const voteSdk = roughCut({
    version: 1,
    sources: [{ name: 'vote.wav', duration: voteUnsureTail.length * 0.3, words: voteUnsureTail }],
  })
  assert.deepEqual(voteSdk.applied, [])
  assert.deepEqual(
    voteSdk.review.map((r) => r.id),
    ['repeat-0-7'],
  )
  assert.equal(plan(voteSdk.job).text, `S1: ${votePhrase}`)

  const voteTokens = tokenize(voteUnsureTail, voteUnsureTail.length * 0.3)
  const voteRows = roughItems(voteTokens, [], { threshold: 0.8, keep: 0.3 })
  assert.equal(voteRows.length, 1)
  assert.equal(voteRows[0].reviewFirst, true)
  assert.deepEqual([...selectRows(new Set(), voteRows, true)], [])
  const voteConfirmed = edit(
    initial(voteTokens),
    roughAction(voteRows, 0.3, { threshold: 0.8, confirmedRepeats: [voteRows[0].id] }),
  )
  assert.deepEqual(
    voteConfirmed.tokens.filter((t) => !t.deleted && t.kind === 'word').map((t) => t.text),
    ['We', 'should', 'vote', 'no.'],
  )

  const bakeryPhrase = 'I found a bakery last Friday. Wait, let me start over. I found a bakery last Sunday.'
  const bakeryParts = bakeryPhrase.split(' ')
  const bakeryUnsureTail = makeWords(bakeryPhrase, { index: bakeryParts.length - 1, flag: 'unsure' })
  const bakerySdk = roughCut({
    version: 1,
    sources: [{ name: 'bakery.wav', duration: bakeryUnsureTail.length * 0.3, words: bakeryUnsureTail }],
  })
  assert.deepEqual(bakerySdk.applied, [])
  assert.deepEqual(
    bakerySdk.review.map((r) => r.id),
    ['repeat-0-10'],
  )
  assert.equal(plan(bakerySdk.job).text, `S1: ${bakeryPhrase}`)

  const voteReviewWords = makeWords(votePhrase, { index: 11, flag: 'reviewBefore' })
  voteReviewWords[11] = { ...voteReviewWords[11], start: 11 * 0.3 + 0.2, end: 12 * 0.3 + 0.2 }
  const voteReviewBefore = tokenize(voteReviewWords, 12 * 0.3 + 0.3)
  assert.equal(voteReviewBefore[11].reviewBefore, true)
  const voteReviewRows = roughItems(voteReviewBefore, [], { threshold: 0.8, keep: 0.3 })
  assert.equal(voteReviewRows.length, 1)
  assert.equal(voteReviewRows[0].reviewFirst, true)
  assert.deepEqual([...selectRows(new Set(), voteReviewRows, true)], [])

  const voteGapWords = makeWords(votePhrase)
  voteGapWords[11] = { ...voteGapWords[11], start: 11 * 0.3 + 0.5, end: 12 * 0.3 + 0.5, reviewBefore: true }
  const voteGapTokens = tokenize(voteGapWords, 12 * 0.3 + 0.6)
  const voteGapRows = roughItems(voteGapTokens, [], { threshold: 0.8, keep: 0.3 }).filter((r) => r.kind === 'repeat')
  assert.equal(voteGapRows.length, 1)
  assert.equal(voteGapRows[0].reviewFirst, true)

  const zhRetake = [
    { text: '我们应该投赞成票。', speaker: 'S1', start: 0, end: 1 },
    { text: '我重说一遍。', speaker: 'S1', start: 1, end: 2 },
    { text: '我们应该投', speaker: 'S1', start: 2, end: 2.6 },
    { text: '反对票。', speaker: 'S1', start: 2.6, end: 3.4, unsure: true },
  ]
  const zhSdk = roughCut({ version: 1, sources: [{ name: 'zh.wav', duration: 3.5, words: zhRetake }] })
  assert.deepEqual(zhSdk.applied, [])
  assert.equal(zhSdk.review.some((r) => r.kind === 'repeat' && r.reviewFirst), true)

  const followPhrase = 'We should vote yes. Let me start over. We should vote no. Tomorrow maybe.'
  const followParts = followPhrase.split(' ')
  for (const flag of ['unsure', 'reviewBefore'] as const) {
    const followWords = makeWords(followPhrase, { index: followParts.length - 1, flag })
    if (flag === 'reviewBefore') {
      const last = followWords[followWords.length - 1]
      followWords[followWords.length - 1] = { ...last, start: last.start + 0.2, end: last.end + 0.2 }
    }
    const followTokens = tokenize(followWords, followWords.length * 0.3 + 0.3)
    assert.equal(followTokens.at(-1)?.[flag], true)
    const followRows = roughItems(followTokens, [], { threshold: 0.8, keep: 0.3 }).filter((r) => r.kind === 'repeat')
    assert.equal(followRows.length, 1)
    assert.equal(followRows[0].id, 'repeat-0-7')
    assert.equal(followRows[0].reviewFirst, undefined, `unrelated following sentence flag=${flag}`)
  }

  const certainVote = roughCut({
    version: 1,
    sources: [{ name: 'certain.wav', duration: 12 * 0.3, words: makeWords(votePhrase) }],
  })
  assert.deepEqual(
    certainVote.applied.map((r) => r.id),
    ['repeat-0-7'],
  )
  assert.deepEqual(certainVote.review, [])
  assert.equal(plan(certainVote.job).text, 'S1: We should vote no.')

  const certainBakery = roughCut({
    version: 1,
    sources: [{ name: 'certain-bakery.wav', duration: bakeryParts.length * 0.3, words: makeWords(bakeryPhrase) }],
  })
  assert.deepEqual(
    certainBakery.applied.map((r) => r.id),
    ['repeat-0-10'],
  )
  assert.deepEqual(certainBakery.review, [])
})

test('short unproven English repeats require review while preserving suggestions, confirmation and clear retakes', async () => {
  const { roughCut, plan } = await import('../src/sdk')
  const tightWords = (parts: string[]) =>
    parts.map((text, i) => ({ text, speaker: 'S1', start: i * 0.3, end: (i + 1) * 0.3 }))

  for (const [parts, expectedStart, expectedEnd] of [
    [['it.', 'More', 'drop', '-downs.', 'More', 'drop', '-downs.', 'And'], 1, 3],
    [['safeguards', 'and', 'so', 'on', 'and', 'so', 'on.', 'But'], 1, 3],
    [['done.', 'Small', 'plug', '-ins.', 'Small', 'plug', '-ins.', 'Next'], 1, 3],
    [['done.', 'Small', 'plug-', 'ins.', 'Small', 'plug-', 'ins.', 'Next'], 1, 3],
    [['checks', 'over', 'and', 'over', 'over', 'and', 'over.', 'Then'], 1, 3],
  ] as [string[], number, number][]) {
    const words = tightWords(parts)
    const tokens = tokenize(words, words.length * 0.3)
    const rows = roughItems(tokens, [], { threshold: 0.8, keep: 0.3 })
    assert.equal(rows.length, 1, parts.join(' '))
    assert.equal(rows[0].kind, 'repeat', parts.join(' '))
    assert.deepEqual([rows[0].start, rows[0].end], [expectedStart, expectedEnd], parts.join(' '))
    assert.equal(rows[0].reviewFirst, true, parts.join(' '))
    assert.deepEqual([...selectRows(new Set(), rows, true)], [], parts.join(' '))
    const before = initial(tokens)
    assert.equal(edit(before, roughAction(rows)), before, parts.join(' '))
    const confirmed = edit(before, roughAction(rows, 0.3, { confirmedRepeats: [rows[0].id] }))
    assert.deepEqual(
      confirmed.tokens.filter((t) => t.deleted).map((t) => t.text),
      parts.slice(expectedStart, expectedEnd + 1),
      parts.join(' '),
    )
    const job = {
      version: 1 as const,
      sources: [{ name: 'lecture.wav', duration: words.length * 0.3, words }],
    }
    const sdk = roughCut(job)
    assert.deepEqual(sdk.applied, [], parts.join(' '))
    assert.deepEqual(
      sdk.review.map((r) => [r.kind, r.start, r.end, r.reviewFirst]),
      [['repeat', expectedStart, expectedEnd, true]],
      parts.join(' '),
    )
    assert.equal(plan(sdk.job).text, plan(job).text, parts.join(' '))
  }

  for (const [parts, expectedStart, expectedEnd] of [
    [['We', 'fixed', 'it.', 'We', 'fixed', 'it.'], 0, 2],
    [['it.', 'Small', 'plug', '-ins', 'work.', 'Small', 'plug', '-ins', 'work.', 'Next'], 1, 4],
    [['We', 'missed', 'a', 'step.', 'Wait,', 'let', 'me', 'start', 'over.', 'We', 'missed', 'a', 'turn.'], 0, 8],
    [['我们今天回家。', '我们今天回家。', '晚点见。'], 0, 0],
  ] as [string[], number, number][]) {
    const words = tightWords(parts)
    const tokens = tokenize(words, words.length * 0.3)
    const rows = roughItems(tokens, [], { threshold: 0.8, keep: 0.3 })
    assert.equal(rows.length, 1, parts.join(' '))
    assert.equal(rows[0].kind, 'repeat', parts.join(' '))
    assert.deepEqual([rows[0].start, rows[0].end], [expectedStart, expectedEnd], parts.join(' '))
    assert.equal(rows[0].reviewFirst, undefined, parts.join(' '))
    assert.deepEqual([...selectRows(new Set(), rows, true)], [rows[0].id], parts.join(' '))
    const sdk = roughCut({
      version: 1,
      sources: [{ name: 'clear.wav', duration: words.length * 0.3, words }],
    })
    assert.deepEqual(
      sdk.applied.map((r) => [r.kind, r.start, r.end]),
      [['repeat', expectedStart, expectedEnd]],
      parts.join(' '),
    )
    assert.deepEqual(sdk.review, [], parts.join(' '))
  }
})

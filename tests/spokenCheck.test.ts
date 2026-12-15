import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

// Handwritten examples only. No third-party transcripts are shipped with WordCut.
test('spoken text check distinguishes exact spans, the other copy and missed repairs', () => {
  const rows = [
    { content: '我我出发', disfluency_label: '0200' },
    { content: '他他先来', disfluency_label: '2000' },
    { content: '明早今晚来', disfluency_label: '22000' },
    { content: '她她回家', disfluency_label: '0000' },
    { content: '试一下', disfluency_label: '00' },
    { content: '人 人', disfluency_label: '020' },
    { content: '私密', disfluency_label: '00' },
  ]
  const report = execFileSync(process.execPath, ['--import', 'tsx', 'scripts/eval-spoken.mjs'], {
    input: rows.map((row) => JSON.stringify(row)).join('\n'),
    encoding: 'utf8',
  })
  assert.doesNotMatch(report, /私密|明早|出发/)
  assert.deepEqual(JSON.parse(report), {
    rows: 7,
    skipped: 2,
    rSpans: 3,
    adjacent: 2,
    proposals: 3,
    reviewOnly: 3,
    exact: 1,
    adjacentExact: 1,
    otherCopy: 1,
    unmatched: 1,
  })
})

test('the optional spoken check scores extra pairs and keeps the default report unchanged', () => {
  const lines = [
    { content: '原来原来有事', disfluency_label: '220000' },
    { content: '姐姐姐姐快看', disfluency_label: '000000' },
    { content: '去西安去西安吧', disfluency_label: '0002220' },
    { content: '他他先来', disfluency_label: '0200' },
  ]
    .map((row) => JSON.stringify(row))
    .join('\n')
  const run = (...args: string[]) =>
    JSON.parse(
      execFileSync(process.execPath, ['--import', 'tsx', 'scripts/eval-spoken.mjs', ...args], {
        input: lines,
        encoding: 'utf8',
      }),
    )
  assert.equal(run().proposals, 1)
  assert.deepEqual(run('--more-chinese'), {
    rows: 4,
    skipped: 0,
    rSpans: 3,
    adjacent: 3,
    proposals: 3,
    reviewOnly: 3,
    exact: 2,
    adjacentExact: 2,
    otherCopy: 1,
    unmatched: 0,
  })
})

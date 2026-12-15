// Optional local text-only diagnostic. See docs/evaluate-retakes.md.
// node --import tsx scripts/eval-spoken.mjs < /path/to/CS2W/data/val.jsonl
import { createInterface } from 'node:readline'
import { tokenize } from '../src/edl.ts'
import { roughItems } from '../src/rough.ts'

const moreChinese = process.argv[2] === '--more-chinese'
if (process.argv.length !== (moreChinese ? 3 : 2))
  throw Error('Usage: node --import tsx scripts/eval-spoken.mjs [--more-chinese] < file.jsonl')

const report = {
  rows: 0,
  skipped: 0,
  rSpans: 0,
  adjacent: 0,
  proposals: 0,
  reviewOnly: 0,
  exact: 0,
  adjacentExact: 0,
  otherCopy: 0,
  unmatched: 0,
}

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  report.rows++
  let row
  try {
    row = JSON.parse(line)
  } catch {
    throw new Error('Invalid JSON at record ' + report.rows)
  }
  const { content, disfluency_label: labels } = row ?? {}
  if (typeof content !== 'string' || typeof labels !== 'string' || !/^[012]+$/.test(labels))
    throw new Error('Expected CS2W fields at record ' + report.rows)
  const chars = Array.from(content)
  if (chars.length !== labels.length || /\s/u.test(content)) {
    report.skipped++
    continue
  }

  // No labels, references or other annotation fields enter the detector.
  const words = chars.map((text, i) => ({ text, start: i / 4, end: (i + 1) / 4, speaker: 'A' }))
  const proposals = roughItems(tokenize(words, words.length / 4), [], {
    threshold: Infinity,
    fillers: [],
    moreChinese,
  }).filter((row) => row.kind === 'repeat')
  report.proposals += proposals.length
  report.reviewOnly += proposals.filter((p) => p.reviewFirst).length
  const pending = new Set(proposals.map(({ start, end }) => start + '-' + (end + 1)))
  const otherCopies = []
  for (const match of labels.matchAll(/2+/g)) {
    const start = match.index
    const length = match[0].length
    const end = start + length
    const text = chars.slice(start, end).join('')
    const copies = [start - length, end].filter(
      (i) => i >= 0 && chars.slice(i, i + length).join('') === text,
    )
    report.rSpans++
    if (copies.length) report.adjacent++
    if (pending.delete(start + '-' + end)) {
      report.exact++
      if (copies.length) report.adjacentExact++
    } else {
      otherCopies.push(copies.map((i) => i + '-' + (i + length)))
    }
  }
  // Give exact locations priority. Matching the neighboring text does not
  // mean its intonation is interchangeable with the labeled recording.
  for (const copies of otherCopies) if (copies.some((key) => pending.delete(key))) report.otherCopy++
  report.unmatched += pending.size
}
if (!report.rows || report.rows === report.skipped) throw new Error('No usable records on standard input')
console.log(JSON.stringify(report, null, 2))

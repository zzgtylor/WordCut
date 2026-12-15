import assert from 'node:assert/strict'
import { exportEdit, plan } from '../build/wordcut/index.js'

const discarded = 'That was the wrong take.'
const job = {
  version: 1,
  sources: [
    {
      name: 'example.srt',
      duration: 4,
      captions: `1
00:00:00,000 --> 00:00:01,000
Meet at the library.

2
00:00:01,500 --> 00:00:02,500
${discarded}

3
00:00:02,500 --> 00:00:04,000
Bring the blue notebook.`,
    },
  ],
  edits: [],
}

const { tokens } = plan(job)
console.table(tokens.map(({ kind, text, start, end }, index) => ({ index, kind, text, start, end })))

// The gap before the second cue creates a pause token. Find the cue by text,
// not by its SRT number or position among the speech cues.
const matches = tokens
  .map((token, index) => ({ token, index }))
  .filter(({ token }) => token.kind === 'word' && token.text === discarded)
assert.equal(matches.length, 1, 'Expected exactly one cue to cut')

const edited = { ...job, edits: [{ op: 'cut', indices: [matches[0].index] }] }
const vtt = exportEdit(edited, 'vtt')
assert.match(vtt, /^WEBVTT\b/)
assert.ok(vtt.includes('Meet at the library.'))
assert.ok(vtt.includes('Bring the blue notebook.'))
assert.ok(!vtt.includes(discarded))
assert.equal(plan(edited).duration, 3)
assert.match(vtt, / --> 00:00:03\.000\n/)
console.log(vtt)

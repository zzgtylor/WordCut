// What an assistant does with the wordcut tools, step by step.
// Run `npm run build:tools` first. No recording, model or key is needed.
import assert from 'node:assert/strict'
import { exportEdit, plan, roughCut } from '../build/wordcut/index.js'

const say = (text, start, end) => ({ text, start, end, speaker: 'Mia' })
const job = {
  version: 1,
  sources: [
    {
      name: 'talk.wav',
      duration: 24,
      words: [
        ...[say('Um,', 0, 0.4), say('welcome', 0.5, 0.9), say('everyone.', 0.9, 1.5)],
        ...[say('Today', 3, 3.4), say('we', 3.4, 3.5), say('plant', 3.5, 3.9), say('trees.', 3.9, 4.5)],
        ...[say('My', 5, 5.2), say('car', 5.2, 5.5), say('is', 5.5, 5.6), say('blue.', 5.6, 6)],
        ...[say('Dig', 16, 16.3), say('a', 16.3, 16.4), say('wide', 16.4, 16.8), say('hole.', 16.8, 17.3)],
      ],
    },
  ],
}

// 1. Everything that needs no ear.
const { job: rough, applied, review } = roughCut(job)
console.log('Applied:', applied.map((s) => `${s.kind} (${s.reason})`).join(', '))

// 2. What a person should listen to. An assistant only lists these.
const { tokens } = plan(rough)
for (const { start, end } of review)
  console.log(`Please listen: ${tokens[start].start} s to ${tokens[end].end} s`)

// 3. A cut by meaning, agreed with the editor. Indices come from the latest plan.
const from = tokens.findIndex((t) => t.text === 'My')
const to = tokens.findIndex((t) => t.text === 'blue.')
const indices = Array.from({ length: to - from + 1 }, (_, i) => from + i).filter(
  (i) => tokens[i].kind === 'word',
)
const edited = { ...rough, edits: [...rough.edits, { op: 'cut', indices }] }

const text = exportEdit(edited, 'txt')
console.log(text)
assert.doesNotMatch(text, /Um|car/)
assert.ok(review.length, 'The long silence is left for a person')
assert.ok(plan(edited).duration < plan(rough).duration)

import test from 'node:test'
import assert from 'node:assert/strict'
import { quietLimit, soundEnd } from '../src/wordSound'

const HZ = 16000
/** One second. Each pair is a time and the level from there on. */
function levels(...steps: [number, number][]) {
  const samples = new Float32Array(HZ)
  for (const [from, level] of steps)
    for (let i = Math.round(from * HZ); i < HZ; i++) samples[i] = i % 2 ? level : -level
  return samples
}

test('a short stop inside a word is not its end, but 100 ms of quiet are', () => {
  const stop = (length: number) => levels([0, 0.1], [0.2, 0], [0.2 + length, 0.1], [0.5, 0])
  assert.equal(soundEnd(stop(0.08), 0.1, 1, 0.01), 0.5)
  assert.equal(soundEnd(stop(0.1), 0.1, 1, 0.01), 0.2)
  // Several short stops in a row do not add up.
  const twice = levels([0, 0.1], [0.2, 0], [0.26, 0.1], [0.3, 0], [0.36, 0.1], [0.5, 0])
  assert.equal(soundEnd(twice, 0.1, 1, 0.01), 0.5)
})

test('the sound ends at the given limit or where the audio ends', () => {
  const loud = levels([0, 0.1])
  assert.equal(soundEnd(loud, 0.1, 0.4, 0.01), 0.4)
  assert.equal(soundEnd(loud, 0.1, 5, 0.01), 1)
  assert.equal(soundEnd(loud, 0.4, 0.3, 0.01), 0.4)
})

test('a noisy room is not taken for a voice', () => {
  assert.equal(quietLimit(new Float32Array()), 0.01)
  assert.equal(quietLimit(levels([0, 0.001])), 0.01)
  const noisy = levels([0, 0.1], [0.5, 0.02])
  assert.ok(Math.abs(quietLimit(noisy) - 0.04) < 1e-6)
  assert.equal(soundEnd(noisy, 0.1, 1, quietLimit(noisy)), 0.5)
})

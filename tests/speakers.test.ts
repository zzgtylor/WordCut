import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPlan, tokenize, edit, initial, type Token } from '../src/edl'
import { fromTrack } from '../src/sequence'
import type { AudioSource } from '../src/source'
import { detectSpeakers, applySpeakers, speechPassages, speakerNames } from '../src/speakers'

const transcript = (count: number) =>
  tokenize(
    Array.from({ length: count }, (_, i) => ({
      start: i,
      end: i + 1,
      text: 'Turn ' + i + '.',
      speaker: 'Reader',
    })),
    count,
  )
function recording(pitch: number[], sampleRate = 16000, channels = 1): AudioSource {
  const length = pitch.length * sampleRate
  return {
    length,
    duration: pitch.length,
    sampleRate,
    numberOfChannels: channels,
    peaks: new Float32Array(),
    async read(a, b) {
      assert.ok(a >= 0 && b <= length && b - a <= sampleRate * 5)
      const x = Float32Array.from({ length: b - a }, (_, i) => {
        const time = (i + a) / sampleRate
        const freq = pitch[Math.floor(time)]
        const angle = 2 * Math.PI * time * freq
        return (
          (Math.sin(angle) + 0.24 * Math.sin(2 * angle) + 0.12 * Math.sin(3 * angle)) *
          (Math.floor(time) % 2 ? 0.08 : 0.24)
        )
      })
      return channels === 1 ? [x] : [x, x.map((v) => -v)]
    },
  }
}
test('automatic grouping follows two returning pitches despite loudness, sample rate and phase changes', async () => {
  const t = transcript(5),
    p = [117, 226, 120, 230, 116]
  const progress: number[] = []
  const result = await detectSpeakers(recording(p, 24000, 2), t, 0, undefined, (n) => progress.push(n))
  assert.deepEqual(
    result.map((x) => x.group),
    [0, 1, 0, 1, 0],
  )
  assert.equal(progress.at(-1), 1)
  assert.ok(progress.every((n, i) => n >= 0 && n <= 1 && n >= (progress[i - 1] ?? 0)))
  const names = speakerNames(t, result)
  assert.equal(names.length, 2)
  const out = applySpeakers(t, result, ['Host', 'Guest'])
  assert.deepEqual(
    out.map((w) => w.speaker),
    ['Host', 'Guest', 'Host', 'Guest', 'Host'],
  )
  assert.deepEqual(buildPlan(t, 5), buildPlan(out, 5))
  const h = edit(initial(t), { type: 'compose', document: fromTrack(out, 5) })
  assert.deepEqual(edit(h, { type: 'undo' }).tokens, t)
})
test('single stable voice stays together and silence is marked for review rather than assigned', async () => {
  const t = transcript(5)
  const result = await detectSpeakers(recording([152, 160, 0, 151, 149], 8000), t)
  assert.deepEqual(
    result.map((p) => p.group),
    [0, 0, null, 0, 0],
  )
  const out = applySpeakers(t, result, ['New'])
  assert.equal(out[2].speaker, 'Reader')
  assert.equal(out[1].speaker, 'New')
  await assert.rejects(detectSpeakers(recording([0, 0]), transcript(2)))
})
test('explicit counts, manual reassignment, editable names and grouped original labels', async () => {
  const t = transcript(6)
  const p = await detectSpeakers(recording([110, 175, 267, 180, 108, 268]), t, 3)
  assert.deepEqual(
    p.map((q) => q.group),
    [0, 1, 2, 1, 0, 2],
  )
  const real = applySpeakers(t, p, ['Host', 'Guest', 'Expert'])
  assert.deepEqual(speakerNames(real, p), ['Host', 'Guest', 'Expert'])
  const adjusted = p.map((q, i) => (i === 0 ? { ...q, group: 2 } : q))
  assert.equal(applySpeakers(real, adjusted, ['A', 'B', 'C'])[0].speaker, 'C')
  assert.throws(() => applySpeakers(t, p, ['A', 'B']))
  assert.throws(() => applySpeakers(t, p, ['A', ' ', 'C']))
  assert.throws(() => applySpeakers(t, p, ['A', 'A', 'C']))
  await assert.rejects(detectSpeakers(recording([110, 225]), transcript(2), 11))
})
test('skip locked, deleted or untimed material and never read it as a speech sample', async () => {
  const t = transcript(5)
  t[1].protected = true
  t[2].deleted = true
  t[3].mediaOnly = true
  const s = recording([120, 210, 120, 230, 180])
  const read = s.read
  s.read = async (a, b) => {
    assert.ok(b <= 16000 || a >= 64000)
    return read(a, b)
  }
  const turns = await detectSpeakers(s, t, 2)
  assert.deepEqual(
    turns.map((p) => p.first),
    [0, 4],
  )
  const out = applySpeakers(t, turns, ['A', 'B'])
  assert.deepEqual(out.slice(1, 4), t.slice(1, 4))
  const multi = transcript(4).map((t, i) => ({ ...t, text: 'hi', breakBefore: i === 2 }))
  assert.deepEqual(
    speechPassages(multi).map((p) => [p.first, p.last]),
    [
      [0, 1],
      [2, 3],
    ],
  )
  await assert.rejects(detectSpeakers(s, t, 2, AbortSignal.abort()))
  await assert.rejects(detectSpeakers({ ...s, read: async () => [new Float32Array()] }, t, 2))
})
test('long caption uses bounded PCM. A missed speaker can be added without modifying the source', async () => {
  const s = recording(Array(30).fill(123))
  const t = [{ ...transcript(1)[0], end: 30 }]
  const p = await detectSpeakers(s, t)
  assert.equal(p.length, 1)
  assert.equal(p[0].group, 0)
  assert.equal(applySpeakers(t, [{ ...p[0], group: 1 }], ['A', 'B'])[0].speaker, 'B')
  assert.equal(t[0].speaker, 'Reader')
})

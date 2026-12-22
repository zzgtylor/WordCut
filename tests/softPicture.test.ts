import assert from 'node:assert/strict'
import { test } from 'node:test'
import { frameReader } from '../src/softPicture'

function source(times: number[]) {
  const starts: number[] = []
  let closed = 0
  let decoded = 0
  async function* frames(from: number) {
    starts.push(from)
    try {
      const first = Math.max(0, times.filter((t) => t <= from).length - 1)
      for (const timestamp of times.slice(first)) {
        decoded++
        yield { timestamp }
      }
    } finally {
      closed++
    }
  }
  return { frames, starts, counts: () => ({ closed, decoded }) }
}
const clip = Array.from({ length: 100 }, (_, i) => i / 25)

test('playing forward decodes every frame once', async () => {
  const s = source(clip)
  const reader = frameReader(s.frames)
  const seen = []
  for (let t = 0; t < 1; t += 0.02) seen.push((await reader.read(t))!.timestamp)
  assert.deepEqual([...new Set(seen)], clip.slice(0, 25))
  assert.equal(s.starts.length, 1)
  assert.ok(s.counts().decoded <= 27)
  await reader.close()
  assert.equal(s.counts().closed, 1)
})

test('jumping back or far ahead starts again there and releases the old decoder', async () => {
  const s = source(clip)
  const reader = frameReader(s.frames)
  assert.equal((await reader.read(3))?.timestamp, 3)
  assert.equal((await reader.read(1.01))?.timestamp, 1)
  // The player's clock may step back a little within one frame.
  assert.equal((await reader.read(1.005))?.timestamp, 1)
  assert.equal((await reader.read(3.5))?.timestamp, 3.48)
  assert.deepEqual(s.starts, [3, 1.01, 3.5])
  assert.equal(s.counts().closed, 2)
})

test('the last frame stays until the end and a time before the first frame shows the first one', async () => {
  const s = source([0.5, 0.54, 0.58])
  const reader = frameReader(s.frames)
  assert.equal((await reader.read(0))?.timestamp, 0.5)
  assert.equal((await reader.read(0.9))?.timestamp, 0.58)
  assert.equal((await reader.read(0.95))?.timestamp, 0.58)
  assert.equal(s.starts.length, 1)
  assert.equal(await frameReader(source([]).frames).read(1), undefined)
})

test('closing while a frame is being decoded ends the read quietly', async () => {
  const s = source(clip)
  const reader = frameReader(s.frames)
  await reader.read(0)
  const pending = reader.read(0.5)
  await reader.close()
  assert.equal(await pending, undefined)
  assert.equal(s.counts().closed, 1)
})

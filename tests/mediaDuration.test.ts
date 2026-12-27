import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveObjectURL } from 'node:buffer'
import { mediaDuration } from '../src/mediaDuration'

class Media extends EventTarget {
  src = ''
  duration = 0
  preload = ''
  released = 0
  removeAttribute(key: string) {
    if (key === 'src') this.src = ''
  }
  load() {
    if (!this.src) this.released++
  }
}

const wav = new File([new Uint8Array(44)], 'clip.wav', { type: 'audio/wav' })

function probe(timeout = 5000) {
  const ac = new AbortController()
  const element = new Media()
  const result = mediaDuration(wav, ac.signal, element as unknown as HTMLMediaElement, timeout)
  const url = element.src
  assert.match(url, /^blob:/)
  assert.equal(element.preload, 'metadata')
  assert.equal(resolveObjectURL(url)?.size, wav.size)
  const released = () => {
    assert.equal(element.src, '')
    assert.equal(element.released, 1)
    assert.equal(resolveObjectURL(url), undefined)
  }
  return { result, element, ac, released }
}

test('the cloud preflight reads only local metadata and releases the object URL', async () => {
  for (const value of [0.2, 300, 301, 3600.125]) {
    const { element, result, released } = probe()
    element.duration = value
    element.dispatchEvent(new Event('loadedmetadata'))
    assert.equal(await result, value)
    released()
  }
})

test('unknown, unavailable or slow metadata defers the final decision to the renderer', async () => {
  for (const duration of [Infinity, NaN, 0, -1]) {
    const { element, result, released } = probe()
    element.duration = duration
    element.dispatchEvent(new Event('loadedmetadata'))
    assert.equal(await result, undefined)
    released()
  }
  for (const reason of ['error', 'timeout']) {
    const { element, result, released } = probe(5)
    if (reason === 'error') element.dispatchEvent(new Event('error'))
    assert.equal(await result, undefined)
    released()
  }
})

test('replacing the selected clip revokes the old URL and ignores late browser events', async () => {
  const { element, result, ac, released } = probe()
  ac.abort()
  element.duration = 900
  element.dispatchEvent(new Event('loadedmetadata'))
  assert.equal(await result, undefined)
  released()
  const skipped = new Media()
  assert.equal(await mediaDuration(wav, ac.signal, skipped as unknown as HTMLMediaElement), undefined)
  assert.equal(skipped.src, '')
})

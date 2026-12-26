import { test } from 'node:test'
import assert from 'node:assert/strict'
import { watchPlaybackClock } from '../src/playbackClock'

test('a frozen audio device stops playback only after queued sound waits six seconds', () => {
  const check = watchPlaybackClock()
  assert.equal(check(0, 0, true), false)
  assert.equal(check(0, 5999, true), false)
  assert.equal(check(0, 6000, true), true)
})
test('real clock movement, even after a long pause in JavaScript, resets the deadline', () => {
  const check = watchPlaybackClock()
  assert.equal(check(2, 10, true), false)
  assert.equal(check(2.001, 9000, true), false)
  assert.equal(check(2.001, 12000, true), false)
  assert.equal(check(2.001, 15000, true), true)
})
test('slow reads, background tabs and a new playback session do not use a stale deadline', () => {
  const check = watchPlaybackClock()
  assert.equal(check(0, 100, true), false)
  assert.equal(check(0, 6200, false), false)
  assert.equal(check(0, 69000, false), false)
  assert.equal(check(0, 90000, true), false)
  assert.equal(check(0, 96000, true), true)
  assert.equal(watchPlaybackClock()(0, 99000, true), false)
})

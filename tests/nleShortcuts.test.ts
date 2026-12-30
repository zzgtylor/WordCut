import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PLAYBACK_RATES, stepPlaybackRate, resolveNleKeyAction, type NleKeyInput } from '../src/nleShortcuts'

const baseInput: NleKeyInput = {
  key: '',
  mod: false,
  altKey: false,
  shiftKey: false,
  repeat: false,
  playing: false,
  rate: 1,
}

test('PLAYBACK_RATES lists the six studio speed steps in ascending order', () => {
  assert.deepEqual(PLAYBACK_RATES, [0.5, 0.75, 1, 1.25, 1.5, 2])
})

test('stepPlaybackRate steps cleanly across presets, snaps non-preset rates, and clamps to [0.5, 2]', () => {
  assert.equal(stepPlaybackRate(0.5, -1), 0.5)
  assert.equal(stepPlaybackRate(0.5, 1), 0.75)
  assert.equal(stepPlaybackRate(0.75, -1), 0.5)
  assert.equal(stepPlaybackRate(0.75, 1), 1)
  assert.equal(stepPlaybackRate(1, -1), 0.75)
  assert.equal(stepPlaybackRate(1, 1), 1.25)
  assert.equal(stepPlaybackRate(1.25, -1), 1)
  assert.equal(stepPlaybackRate(1.25, 1), 1.5)
  assert.equal(stepPlaybackRate(1.5, -1), 1.25)
  assert.equal(stepPlaybackRate(1.5, 1), 2)
  assert.equal(stepPlaybackRate(2, -1), 1.5)
  assert.equal(stepPlaybackRate(2, 1), 2)

  // Snaps off-grid values to nearest preset before stepping, clamped within [0.5, 2]
  assert.equal(stepPlaybackRate(1.04, 1), 1.25)
  assert.equal(stepPlaybackRate(1.04, -1), 0.75)
  assert.equal(stepPlaybackRate(1.2, 1), 1.5)
  assert.equal(stepPlaybackRate(1.2, -1), 1)
  assert.equal(stepPlaybackRate(0.2, -1), 0.5)
  assert.equal(stepPlaybackRate(4, 1), 2)
  assert.equal(stepPlaybackRate(Number.NaN, 1), 1.25)
  assert.equal(stepPlaybackRate(Number.NaN, -1), 0.75)
})

test('resolveNleKeyAction opens find-and-replace on Cmd/Ctrl+H without repeat or Alt', () => {
  assert.deepEqual(resolveNleKeyAction({ ...baseInput, key: 'h', mod: true }), { type: 'open-replace' })
  assert.deepEqual(resolveNleKeyAction({ ...baseInput, key: 'H', mod: true, shiftKey: true }), {
    type: 'open-replace',
  })
  assert.equal(resolveNleKeyAction({ ...baseInput, key: 'h', mod: true, repeat: true }), null)
  assert.equal(resolveNleKeyAction({ ...baseInput, key: 'h', mod: true, altKey: true }), null)
  assert.equal(resolveNleKeyAction({ ...baseInput, key: 'h', mod: false }), null)
})

test('resolveNleKeyAction triggers next-doubt on Alt+D across Windows/Linux key and macOS Option+KeyD', () => {
  assert.deepEqual(resolveNleKeyAction({ ...baseInput, key: 'd', altKey: true }), { type: 'next-doubt' })
  assert.deepEqual(resolveNleKeyAction({ ...baseInput, key: 'D', altKey: true }), { type: 'next-doubt' })
  assert.deepEqual(resolveNleKeyAction({ ...baseInput, key: '∂', code: 'KeyD', altKey: true }), {
    type: 'next-doubt',
  })
  assert.equal(resolveNleKeyAction({ ...baseInput, key: 'd', code: 'KeyD', altKey: true, repeat: true }), null)
  assert.equal(resolveNleKeyAction({ ...baseInput, key: 'd', code: 'KeyD', altKey: true, mod: true }), null)
  assert.equal(
    resolveNleKeyAction({ ...baseInput, key: 'D', code: 'KeyD', altKey: true, shiftKey: true }),
    null,
  )
})

test('resolveNleKeyAction steps playback speed down and up on [ and ]', () => {
  assert.deepEqual(resolveNleKeyAction({ ...baseInput, key: '[', rate: 1 }), { type: 'rate', rate: 0.75 })
  assert.deepEqual(resolveNleKeyAction({ ...baseInput, key: ']', rate: 1 }), { type: 'rate', rate: 1.25 })
  assert.deepEqual(resolveNleKeyAction({ ...baseInput, key: '[', rate: 0.5 }), { type: 'rate', rate: 0.5 })
  assert.deepEqual(resolveNleKeyAction({ ...baseInput, key: ']', rate: 2 }), { type: 'rate', rate: 2 })

  assert.equal(resolveNleKeyAction({ ...baseInput, key: '[', repeat: true }), null)
  assert.equal(resolveNleKeyAction({ ...baseInput, key: ']', repeat: true }), null)
  assert.equal(resolveNleKeyAction({ ...baseInput, key: '[', mod: true }), null)
  assert.equal(resolveNleKeyAction({ ...baseInput, key: ']', altKey: true }), null)
  assert.equal(resolveNleKeyAction({ ...baseInput, key: '[', shiftKey: true }), null)
})

test('resolveNleKeyAction implements NLE J / K / L shuttle transport and speed transitions', () => {
  // K toggles pause/play regardless of playback state, but leaves Cmd/Ctrl+K to command palette
  assert.deepEqual(resolveNleKeyAction({ ...baseInput, key: 'k', playing: false }), { type: 'shuttle-pause' })
  assert.deepEqual(resolveNleKeyAction({ ...baseInput, key: 'K', playing: true, rate: 1.5 }), {
    type: 'shuttle-pause',
  })
  assert.equal(resolveNleKeyAction({ ...baseInput, key: 'k', mod: true }), null)
  assert.equal(resolveNleKeyAction({ ...baseInput, key: 'k', repeat: true }), null)

  // L starts playback at current rate when paused, and accelerates rate when already playing
  assert.deepEqual(resolveNleKeyAction({ ...baseInput, key: 'l', playing: false, rate: 1 }), {
    type: 'shuttle-play',
    rate: 1,
  })
  assert.deepEqual(resolveNleKeyAction({ ...baseInput, key: 'L', playing: false, rate: 1.25 }), {
    type: 'shuttle-play',
    rate: 1.25,
  })
  assert.deepEqual(resolveNleKeyAction({ ...baseInput, key: 'l', playing: true, rate: 0.75 }), {
    type: 'rate',
    rate: 1,
  })
  assert.deepEqual(resolveNleKeyAction({ ...baseInput, key: 'l', playing: true, rate: 1 }), {
    type: 'rate',
    rate: 1.25,
  })
  assert.deepEqual(resolveNleKeyAction({ ...baseInput, key: 'l', playing: true, rate: 1.5 }), {
    type: 'rate',
    rate: 2,
  })
  assert.deepEqual(resolveNleKeyAction({ ...baseInput, key: 'l', playing: true, rate: 2 }), {
    type: 'rate',
    rate: 2,
  })

  // J decelerates when playing faster than 1x, otherwise jumps back 5 seconds
  assert.deepEqual(resolveNleKeyAction({ ...baseInput, key: 'j', playing: true, rate: 2 }), {
    type: 'rate',
    rate: 1.5,
  })
  assert.deepEqual(resolveNleKeyAction({ ...baseInput, key: 'J', playing: true, rate: 1.5 }), {
    type: 'rate',
    rate: 1.25,
  })
  assert.deepEqual(resolveNleKeyAction({ ...baseInput, key: 'j', playing: true, rate: 1.25 }), {
    type: 'rate',
    rate: 1,
  })
  assert.deepEqual(resolveNleKeyAction({ ...baseInput, key: 'j', playing: true, rate: 1 }), {
    type: 'shuttle-back',
    seconds: -5,
  })
  assert.deepEqual(resolveNleKeyAction({ ...baseInput, key: 'j', playing: true, rate: 0.75 }), {
    type: 'shuttle-back',
    seconds: -5,
  })
  assert.deepEqual(resolveNleKeyAction({ ...baseInput, key: 'j', playing: false, rate: 1 }), {
    type: 'shuttle-back',
    seconds: -5,
  })
  assert.deepEqual(resolveNleKeyAction({ ...baseInput, key: 'j', playing: false, rate: 1.5 }), {
    type: 'shuttle-back',
    seconds: -5,
  })

  // Modifiers and key repeat on J/L are ignored
  assert.equal(resolveNleKeyAction({ ...baseInput, key: 'j', repeat: true, playing: true, rate: 1.5 }), null)
  assert.equal(resolveNleKeyAction({ ...baseInput, key: 'l', repeat: true, playing: true }), null)
  assert.equal(resolveNleKeyAction({ ...baseInput, key: 'j', mod: true }), null)
  assert.equal(resolveNleKeyAction({ ...baseInput, key: 'l', altKey: true }), null)
  assert.equal(resolveNleKeyAction({ ...baseInput, key: 'L', shiftKey: true }), null)
  assert.equal(resolveNleKeyAction({ ...baseInput, key: 'J', shiftKey: true }), null)
  assert.equal(resolveNleKeyAction({ ...baseInput, key: 'K', shiftKey: true }), null)
})

test('resolveNleKeyAction returns null for unrelated studio shortcuts', () => {
  for (const key of [' ', 'm', 'f', 'z', 'ArrowLeft', 'ArrowRight', 'Escape', '?']) {
    assert.equal(resolveNleKeyAction({ ...baseInput, key }), null)
  }
})

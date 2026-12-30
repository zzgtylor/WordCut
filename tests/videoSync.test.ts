import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPlan, tokenize } from '../src/edl'
import {
  activeCaptionCue,
  activePreviewPlan,
  followAudio,
  inDeletedCut,
  previewCue,
  syncedSourceAfterCut,
} from '../src/videoSync'

const tokens = tokenize(
  [
    { text: 'Before', speaker: 'A', start: 0, end: 1 },
    { text: 'Cut', speaker: 'A', start: 1, end: 3 },
    { text: 'After', speaker: 'A', start: 3, end: 4 },
    { text: 'End', speaker: 'A', start: 4, end: 5 },
  ],
  5,
)
tokens[1].deleted = true
tokens[3].deleted = true
const plan = buildPlan(tokens, 5)

test('preview maps skipped source words, original mode, the final cut and an empty plan', () => {
  assert.equal(previewCue(plan, 2)?.target, 3)
  assert.equal(previewCue(plan, 3.25)?.target, 3.25)
  assert.equal(previewCue(buildPlan(tokens, 5, true), 2)?.target, 2)
  assert.equal(previewCue(plan, 5)?.target, 3.999)
  assert.equal(
    previewCue(
      buildPlan(
        tokens.map((t) => ({ ...t, deleted: true })),
        5,
      ),
      2,
    ),
    null,
  )
})

function player() {
  return {
    paused: true,
    seeking: false,
    currentTime: 0,
    playbackRate: 1,
    async play() {
      this.paused = false
    },
    pause() {
      this.paused = true
    },
  }
}

test('picture follows rate changes and every cut, tolerating small clock jitter during normal play', async () => {
  const video = player()
  const sync = followAudio(video)
  sync.update(previewCue(plan, 0.6)!, true, 1)
  await Promise.resolve()
  assert.equal(video.currentTime, 0.6)
  assert.equal(video.paused, false)
  video.currentTime = 0.8
  sync.update(previewCue(plan, 0.82)!, true, 1.5)
  assert.equal(video.currentTime, 0.8)
  assert.equal(video.playbackRate, 1.5)
  video.seeking = true
  sync.update(previewCue(plan, 3.01)!, true, 1.5)
  assert.equal(video.currentTime, 3.01)
  sync.update(previewCue(plan, 3.02)!, false, 1.5)
  assert.equal(video.currentTime, 3.02)
  assert.equal(video.paused, true)
})

test('a stalled audio clock pauses video before it can run through a cut', async () => {
  const video = player()
  const sync = followAudio(video)
  sync.update(previewCue(plan, 0.98)!, true, 1)
  assert.equal(video.paused, false)
  await new Promise((resolve) => setTimeout(resolve, 35))
  assert.equal(video.paused, true)
  sync.update(previewCue(plan, 3)!, true, 1)
  assert.equal(video.currentTime, 3)
  assert.equal(video.paused, false)
  sync.pause()
})

test('autoplay denial falls back to silent frame seeks without retrying play every frame', async () => {
  const video = player()
  let calls = 0
  video.play = async () => {
    calls++
    throw new DOMException('Denied', 'NotAllowedError')
  }
  const sync = followAudio(video)
  sync.update(previewCue(plan, 0.1)!, true, 1)
  await Promise.resolve()
  sync.update(previewCue(plan, 0.2)!, true, 1)
  sync.update(previewCue(plan, 0.3)!, true, 1)
  assert.equal(video.paused, true)
  assert.equal(video.currentTime, 0.3)
  assert.equal(calls, 1)
  sync.pause()
})

test('crossing a backward reordered cut while video seek is still in flight does not freeze playback, and paused Show Cuts selection reveals the deleted frame', async () => {
  // Reordered sequence: clip A [20, 30] (offset 0..10), clip B [0, 10] (offset 10..20)
  const reorderedPlan = {
    total: 20,
    cuts: [],
    clips: [
      { start: 20, end: 30, offset: 0 },
      { start: 0, end: 10, offset: 10 },
    ],
  }
  // Simulate mobile/hardware decoder where assigning currentTime starts seeking asynchronously
  let internalTime = 0
  const asyncVideo = {
    paused: true,
    seeking: false,
    playbackRate: 1,
    targetTime: 0,
    get currentTime() {
      return internalTime
    },
    set currentTime(val: number) {
      this.seeking = true
      this.targetTime = val
    },
    async play() {
      this.paused = false
    },
    pause() {
      this.paused = true
    },
  }
  const sync = followAudio(asyncVideo)
  // Playing near end of clip A (source 29.95)
  internalTime = 29.95
  sync.update({ clip: reorderedPlan.clips[0], target: 29.95, audioOnly: false }, true, 1)
  await Promise.resolve()
  assert.equal(asyncVideo.paused, false)

  // Cross cut into clip B (target 0.02); browser starts async seek while currentTime still reads 29.95
  sync.update({ clip: reorderedPlan.clips[1], target: 0.02, audioOnly: false }, true, 1)
  assert.equal(asyncVideo.targetTime, 0.02)
  assert.equal(asyncVideo.paused, false)

  // Next audio tick arrives 25ms later while video.seeking is STILL true and currentTime still reads 29.95!
  // Must NOT compute remaining = 10 - max(0.05, 29.95) = -19.95 <= 0 and pause the video!
  sync.update({ clip: reorderedPlan.clips[1], target: 0.05, audioOnly: false }, true, 1)
  assert.equal(asyncVideo.paused, false)
  sync.pause()

  // Show Cuts + paused + deleted word selected inspects uncut frame; playback or kept word uses edited plan
  const uncutPlan = buildPlan(tokens, 5, true)
  const inspectPlan = activePreviewPlan(plan, uncutPlan, {
    original: false,
    playing: false,
    showCuts: true,
    selectedDeleted: true,
  })
  assert.equal(previewCue(inspectPlan, 1.5)?.target, 1.5)
  const playingPlan = activePreviewPlan(plan, uncutPlan, {
    original: false,
    playing: true,
    showCuts: true,
    selectedDeleted: true,
  })
  assert.equal(previewCue(playingPlan, 1.5)?.target, 3)
})

test('paused playhead inside a deleted cut keeps preview and cursor aligned, deleting advances cursor past cut, and Edited playback always skips cuts', () => {
  const uncutPlan = buildPlan(tokens, 5, true)

  // inDeletedCut identifies interior and trailing cuts with right-open epsilon tolerance
  assert.equal(inDeletedCut(plan, 0.5), false)
  assert.equal(inDeletedCut(plan, 1), true)
  assert.equal(inDeletedCut(plan, 2.4), true)
  assert.equal(inDeletedCut(plan, 3 - 5e-8), false)
  assert.equal(inDeletedCut(plan, 3), false)
  assert.equal(inDeletedCut(plan, 3.5), false)
  assert.equal(inDeletedCut(plan, 4), true)
  assert.equal(inDeletedCut(plan, 4.6), true)
  assert.equal(inDeletedCut(plan, 5), false)

  // Paused inside a deleted cut (e.g. waveform click at 1.7s even without Show Cuts or token selection):
  // activePreviewPlan selects uncut so video frame matches cursor source 1.7s
  const pausedInCut = activePreviewPlan(plan, uncutPlan, {
    original: false,
    playing: false,
    showCuts: false,
    selectedDeleted: false,
    source: 1.7,
  })
  assert.equal(pausedInCut, uncutPlan)
  assert.equal(previewCue(pausedInCut, 1.7)?.target, 1.7)

  // Edited playback always uses edited plan and skips cuts even if source / selection sits on a cut
  const playingInCut = activePreviewPlan(plan, uncutPlan, {
    original: false,
    playing: true,
    showCuts: true,
    selectedDeleted: true,
    source: 1.7,
  })
  assert.equal(playingInCut, plan)
  assert.equal(previewCue(playingInCut, 1.7)?.target, 3)

  // Deleting a word under the paused playhead advances playhead/cursor to post-cut frame in Edited mode
  const advanced = syncedSourceAfterCut(plan, 1.7, false)
  assert.equal(advanced, 3)
  const afterDeletePlan = activePreviewPlan(plan, uncutPlan, {
    original: false,
    playing: false,
    showCuts: true,
    selectedDeleted: false,
    source: advanced,
  })
  assert.equal(afterDeletePlan, plan)
  assert.equal(previewCue(afterDeletePlan, advanced)?.target, 3)

  // Original mode or kept timestamps or empty edited plan keep source unchanged
  assert.equal(syncedSourceAfterCut(plan, 1.7, true), 1.7)
  assert.equal(syncedSourceAfterCut(plan, 0.4, false), 0.4)
  const emptyPlan = buildPlan(
    tokens.map((t) => ({ ...t, deleted: true })),
    5,
  )
  assert.equal(syncedSourceAfterCut(emptyPlan, 1.7, false), 1.7)
})

test('activeCaptionCue locates the active cue in O(log N) across empty lists, gaps, and exact start/end boundaries', () => {
  assert.equal(activeCaptionCue([], 0), null)
  assert.equal(activeCaptionCue([], 500), null)

  const list = [
    { speaker: 'A', text: 'First line', start: 500, end: 1500 },
    { speaker: 'A', text: 'Touching second', start: 1500, end: 2500 },
    { speaker: 'B', text: 'After gap', start: 3200, end: 4100 },
  ]
  assert.equal(activeCaptionCue(list, 0), null)
  assert.equal(activeCaptionCue(list, 499), null)
  assert.equal(activeCaptionCue(list, 500), list[0])
  assert.equal(activeCaptionCue(list, 1200), list[0])
  assert.equal(activeCaptionCue(list, 1499), list[0])
  // Right boundary is exclusive; touching next cue takes over at 1500ms
  assert.equal(activeCaptionCue(list, 1500), list[1])
  assert.equal(activeCaptionCue(list, 2499), list[1])
  assert.equal(activeCaptionCue(list, 2500), null)
  assert.equal(activeCaptionCue(list, 3000), null)
  assert.equal(activeCaptionCue(list, 3200), list[2])
  assert.equal(activeCaptionCue(list, 4099), list[2])
  assert.equal(activeCaptionCue(list, 4100), null)
  assert.equal(activeCaptionCue(list, Number.NaN), null)
})

test('preview restores the active speaker after nested interruptions', () => {
  const rows = [{ start: 0, end: 4000 }, { start: 1000, end: 2000 }]
  assert.equal(activeCaptionCue(rows, 1500), rows[1])
  for (const t of [2000, 2500, 3999]) assert.equal(activeCaptionCue(rows, t), rows[0])
  assert.equal(activeCaptionCue(rows, 4000), null)
})

test('preview displays the same simultaneous speakers as burn-in', async () => {
  const { activeCues, activeCaptionRows } = await import('../src/captionStyle')
  const rows = [
    { speaker: 'A', text: '主讲', start: 0, end: 4000 },
    { speaker: 'B', text: '插话', start: 1000, end: 2000 },
  ]
  for (const ms of [0, 999.9, 1000, 1500, 1999.9, 2000, 3999.9, 4000]) {
    const text = activeCaptionRows(rows, ms)
      .map((r) => r.text)
      .join('\n')
    assert.equal(text, activeCues(rows, ms, false))
  }
  assert.deepEqual(activeCaptionRows(rows, 1500), rows)
})

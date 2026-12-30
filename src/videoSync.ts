import { splitPlan } from './sequence'
import { editedAt, lastBefore, sourceAt, type Clip, type Plan } from './edl'
import { frameAt, recordingRate, type Rate } from './frameRate'
import type { Player } from './player'
import type { Track } from './project'

export type PreviewClock = Pick<Player, 'source' | 'playing' | 'rate'>

export function hasPicture(time: number, range: Track['picture']) {
  return !range || (time >= range.start && time < range.end)
}

export function inDeletedCut(plan: Plan, source: number): boolean {
  return plan.cuts.some((c) => source >= c.start && source < c.end - 1e-7)
}

// Each link skips all earlier cues that end no later than this one.
// Build lazily on the first gap, then reuse across preview frames.
const earlierEnds = new WeakMap<readonly { end: number }[], Int32Array>()

export function activeCaptionCue<T extends { start: number; end: number }>(
  cues: readonly T[],
  editedTimeMs: number,
): T | null {
  if (!cues.length || !Number.isFinite(editedTimeMs)) return null
  const index = lastBefore(cues, (c) => c.start <= editedTimeMs)
  if (index < 0) return null
  if (cues[index].end > editedTimeMs) return cues[index]
  let links = earlierEnds.get(cues)
  if (!links) {
    links = new Int32Array(cues.length)
    for (let i = 0; i < cues.length; i++) {
      let prior = i - 1
      while (prior >= 0 && cues[prior].end <= cues[i].end) prior = links[prior]
      links[i] = prior
    }
    earlierEnds.set(cues, links)
  }
  for (let i = links[index]; i >= 0; i = links[i])
    if (cues[i].end > editedTimeMs) return cues[i]
  return null
}

export function syncedSourceAfterCut(plan: Plan, source: number, original: boolean): number {
  return !original && inDeletedCut(plan, source) && plan.total > 0
    ? sourceAt(plan, editedAt(plan, source))
    : source
}

/** While paused on a deleted cut (or with Show Cuts enabled and a deleted token
 * selected), preview that cut's original video frame instead of jumping past the cut. */
export function activePreviewPlan(
  edited: Plan,
  uncut: Plan,
  state: {
    original: boolean
    playing: boolean
    showCuts?: boolean
    selectedDeleted?: boolean
    source?: number
  },
): Plan {
  return state.original ||
    (!state.playing &&
      ((state.source !== undefined && inDeletedCut(edited, state.source)) ||
        (!!state.showCuts && !!state.selectedDeleted)))
    ? uncut
    : edited
}

function frameLeftEdge(frame: number, rate: Rate): number {
  let t = (frame * rate.denominator) / rate.numerator
  if ((t * rate.numerator) / rate.denominator < frame) t += 1e-9
  return t
}

function frameRightHold(lastFrame: number, rate: Rate): number {
  const rightEdge = ((lastFrame + 1) * rate.denominator) / rate.numerator
  const step = Math.min(0.001, rate.denominator / (rate.numerator * 4))
  return Math.max(frameLeftEdge(lastFrame, rate), rightEdge - step)
}

function retainedSpan(
  clip: { start: number; end: number },
  rate: Rate,
  duration?: number,
  picture?: Track['picture'],
) {
  const inside = picture && clip.start >= picture.start - 1e-7 && clip.end <= picture.end + 1e-7
  const floor = inside ? frameAt(picture.start, rate) : 0
  const limit = inside
    ? frameAt(picture.end, rate)
    : duration !== undefined
      ? Math.max(1, frameAt(duration, rate))
      : Infinity
  const first = Math.max(floor, frameAt(clip.start, rate, true))
  const stop = Math.min(limit, frameAt(clip.end, rate, true))
  return { first, stop }
}

export type CutEdgeOptions = {
  fps?: number
  duration?: number
  picture?: Track['picture']
  hasCuts?: boolean
  afterCut?: boolean
  beforeCut?: boolean
  visualLeadGuardFrames?: 0 | 1
  fallbackFrame?: number
}

export type ResolvedCutEdge = {
  target: number
  frame: number | null
  firstFrame: number | null
  lastFrame: number | null
  guarded: boolean
}

export function resolveCutEdgeFrame(
  clip: { start: number; end: number },
  rawTarget: number,
  options: CutEdgeOptions = {},
): ResolvedCutEdge {
  const { fps, duration, picture, hasCuts = false, visualLeadGuardFrames = 0, fallbackFrame } = options
  if (fps === undefined || !(fps > 0) || !Number.isFinite(fps) || !hasPicture(rawTarget, picture)) {
    return { target: rawTarget, frame: null, firstFrame: null, lastFrame: null, guarded: false }
  }
  const rate = recordingRate(fps)
  if (!hasCuts) {
    return {
      target: rawTarget,
      frame: Math.floor((rawTarget * rate.numerator) / rate.denominator),
      firstFrame: null,
      lastFrame: null,
      guarded: false,
    }
  }
  const { first, stop: rawStop } = retainedSpan(clip, rate, duration, picture)
  if (rawStop <= first) {
    if (fallbackFrame !== undefined) {
      const target = frameLeftEdge(fallbackFrame, rate)
      return { target, frame: fallbackFrame, firstFrame: null, lastFrame: null, guarded: false }
    }
    return {
      target: rawTarget,
      frame: Math.floor((rawTarget * rate.numerator) / rate.denominator),
      firstFrame: null,
      lastFrame: null,
      guarded: false,
    }
  }
  const isBeforeCut = options.beforeCut ?? (duration === undefined || clip.end < duration - 1e-6)
  const guarded = visualLeadGuardFrames === 1 && isBeforeCut && rawStop - 1 > first
  const stop = guarded ? rawStop - 1 : rawStop
  const last = stop - 1
  const rawPos = (rawTarget * rate.numerator) / rate.denominator
  let target = rawTarget
  let frame: number
  if (rawPos < first) {
    target = frameLeftEdge(first, rate)
    frame = first
  } else if (rawPos >= last + 1) {
    target = frameRightHold(last, rate)
    frame = last
  } else {
    frame = Math.floor(rawPos)
  }
  return { target, frame, firstFrame: first, lastFrame: last, guarded }
}

function findNeighborRetainedFrame(
  clips: readonly { start: number; end: number }[],
  index: number,
  rate: Rate,
  duration?: number,
  picture?: Track['picture'],
): number | undefined {
  for (let j = index - 1; j >= 0; j--) {
    const span = retainedSpan(clips[j], rate, duration, picture)
    if (span.stop > span.first) return span.stop - 1
  }
  for (let j = index + 1; j < clips.length; j++) {
    const span = retainedSpan(clips[j], rate, duration, picture)
    if (span.stop > span.first) return span.first
  }
  return undefined
}

// Match the player's right-continuous edited clock even while paused. Selecting
// a removed word then switching to Original should reveal its original frame.
export function previewCue(
  plan: Plan,
  source: number,
  picture?: Track['picture'],
  fps?: number,
  duration?: number,
) {
  const time = editedAt(plan, source)
  const index = lastBefore(plan.clips, (item) => item.offset <= time + 1e-8)
  const clip = plan.clips[index]
  if (!clip) return null
  const at = Math.min(clip.end, clip.start + Math.max(0, time - clip.offset))
  // The right edge is exclusive, including after deleting the end of a video.
  const rawTarget = at >= clip.end ? Math.max(clip.start, clip.end - 0.001) : at
  if (fps === undefined || !plan.cuts.length) {
    return { clip, target: rawTarget, audioOnly: !hasPicture(rawTarget, picture) }
  }
  let resolved = resolveCutEdgeFrame(clip, rawTarget, {
    fps,
    duration,
    picture,
    hasCuts: true,
    beforeCut: index < plan.clips.length - 1 || (duration !== undefined && clip.end < duration - 1e-6),
    afterCut: index > 0 || clip.start > 1e-6,
  })
  if (resolved.firstFrame === null && hasPicture(rawTarget, picture)) {
    const fallbackFrame = findNeighborRetainedFrame(
      plan.clips,
      index,
      recordingRate(fps),
      duration,
      picture,
    )
    if (fallbackFrame !== undefined) {
      resolved = resolveCutEdgeFrame(clip, rawTarget, {
        fps,
        duration,
        picture,
        hasCuts: true,
        fallbackFrame,
      })
    }
  }
  return { clip, target: resolved.target, audioOnly: !hasPicture(resolved.target, picture) }
}

type Video = Pick<
  HTMLVideoElement,
  'currentTime' | 'playbackRate' | 'paused' | 'seeking' | 'play' | 'pause'
>

// Audio is authoritative. Native video playback handles the frames between
// playhead updates. Re-seek on every EDL boundary, including very short cuts.
// Never let an independent media clock keep running through a wait for PCM.
export function followAudio(video: Video) {
  let lastClip: Clip | undefined
  let stop: ReturnType<typeof setTimeout> | undefined
  let request = 0
  let pending = false
  let framesOnly = false

  function pause() {
    clearTimeout(stop)
    request++
    pending = false
    if (!video.paused) video.pause()
  }

  function update(
    { clip, target, audioOnly }: NonNullable<ReturnType<typeof previewCue>>,
    playing: boolean,
    rate: number,
  ) {
    if (audioOnly) return pause()
    clearTimeout(stop)
    const jump = lastClip !== clip
    lastClip = clip
    if (!playing) pause()
    if (video.playbackRate !== rate) video.playbackRate = rate
    const inClip = video.currentTime >= clip.start - 0.05 && video.currentTime <= clip.end + 0.05
    const drift = Math.abs(video.currentTime - target)
    const exact = !playing || jump || (video.paused && !pending)
    if (exact ? drift > 0.0001 : !video.seeking && (!inClip || drift > 0.065)) video.currentTime = target
    if (!playing || framesOnly) return
    const effectiveTime = !jump && !video.seeking && inClip ? Math.max(target, video.currentTime) : target
    const remaining = clip.end - effectiveTime
    if (remaining <= 0) return pause()
    // A suspended audio context (or a slow read) may not emit a new position.
    // Stop at the cut, or after a few missing player updates, whichever is first.
    stop = setTimeout(pause, Math.min(150, (remaining * 1000) / rate))
    if (!video.paused || pending) return
    pending = true
    const id = ++request
    void video.play().then(
      () => {
        if (request === id) pending = false
      },
      (e) => {
        if (request !== id) return
        pending = false
        // Muted autoplay may still be disabled. Paused seeks continue to
        // follow audio even then. AbortError is normal during rapid seeks.
        if (e?.name !== 'AbortError') framesOnly = true
      },
    )
  }
  return { update, pause }
}

const cache = new WeakMap<Plan, { sequence: Track['sequence']; pieces: ReturnType<typeof splitPlan> }>()
export function mappedCue(track: Track, plan: Plan, source: number) {
  if (!track.sequence || !track.assets) {
    const cue = previewCue(plan, source, track.picture, track.video?.fps, track.duration)
    return cue ? { ...cue, asset: 0 } : null
  }
  let value = cache.get(plan)
  if (!value || value.sequence !== track.sequence) {
    value = { sequence: track.sequence, pieces: splitPlan(track.sequence, plan) }
    cache.set(plan, value)
  }
  const time = editedAt(plan, source)
  const index = lastBefore(value.pieces, (p) => p.offset <= time + 1e-8)
  const clip = value.pieces[index]
  if (!clip) return null
  const t = track.assets[clip.asset]
  const position = Math.min(clip.end, clip.start + Math.max(0, time - clip.offset))
  const rawTarget = position >= clip.end ? Math.max(clip.start, clip.end - 0.001) : position
  const hasCuts = plan.cuts.length > 0 || clip.start > 1e-7 || clip.end < t.duration - 1e-7
  if (!t.video?.fps || !hasCuts) {
    return { clip, target: rawTarget, asset: clip.asset, audioOnly: !t.video || !hasPicture(rawTarget, t.picture) }
  }
  let resolved = resolveCutEdgeFrame(clip, rawTarget, {
    fps: t.video.fps,
    duration: t.duration,
    picture: t.picture,
    hasCuts: true,
    beforeCut: index < value.pieces.length - 1 || clip.end < t.duration - 1e-6,
    afterCut: index > 0 || clip.start > 1e-6,
  })
  if (resolved.firstFrame === null && hasPicture(rawTarget, t.picture)) {
    const sameAssetPieces = value.pieces.filter((p) => p.asset === clip.asset)
    const localIdx = sameAssetPieces.indexOf(clip)
    const fallbackFrame = findNeighborRetainedFrame(
      sameAssetPieces,
      localIdx,
      recordingRate(t.video.fps),
      t.duration,
      t.picture,
    )
    if (fallbackFrame !== undefined) {
      resolved = resolveCutEdgeFrame(clip, rawTarget, {
        fps: t.video.fps,
        duration: t.duration,
        picture: t.picture,
        hasCuts: true,
        fallbackFrame,
      })
    }
  }
  return {
    clip,
    target: resolved.target,
    asset: clip.asset,
    audioOnly: !t.video || !hasPicture(resolved.target, t.picture),
  }
}

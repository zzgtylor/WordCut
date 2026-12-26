/** A ready queue is not proof that the audio output is running. Compare
 * consecutive samples only while foreground playback has audio to play. */
export function watchPlaybackClock() {
  let previous: number | undefined
  let since = 0
  return (audioTime: number, nowMs: number, ready: boolean) => {
    if (!ready || previous !== audioTime) {
      previous = ready ? audioTime : undefined
      since = nowMs
      return false
    }
    return nowMs - since >= 6000
  }
}

/** A pending read has no audio clock once the queue runs dry. Count only
 * continuous foreground observations of the same missing source frame. */
export function watchPlaybackRead() {
  let frame: number | undefined
  let since = 0,
    tick = 0
  return (cursor: number, nowMs: number, waiting: boolean) => {
    // A busy or sleeping machine can miss many of the half-second polls.
    const gap = nowMs - tick
    tick = nowMs
    if (!waiting || frame !== cursor || gap > 2000 || gap < 0) {
      frame = waiting ? cursor : undefined
      since = nowMs
      return false
    }
    return nowMs - since >= 30000
  }
}

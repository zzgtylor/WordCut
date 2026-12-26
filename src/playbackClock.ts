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

/** A seekable, bounded-memory PCM reader. All indices are in source frames. */
export interface AudioSource {
  sampleRate: number
  numberOfChannels: number
  length: number
  duration: number
  read(startFrame: number, endFrame: number): Promise<Float32Array[]>
  peaks: Float32Array
  /** The editing stream has fewer channels than the recording. */
  downmixed?: boolean
  /** Use for rendering only. Closing this reader never closes the editing stream. */
  original?: { sampleRate: number; numberOfChannels: number; open: () => AudioSource }
  dispose?: () => void
  onPeaks?: (fn: () => void) => () => void
}

export function isDownmixed(source: AudioSource) {
  return !!source.downmixed || (source.original?.numberOfChannels ?? 0) > source.numberOfChannels
}

/** BlobSource may read ahead after it has fulfilled every pending request.
 * Those speculative failures have no caller. A requested read still rejects. */
export function readOptions(maxCacheSize: number) {
  let warned = false
  return {
    maxCacheSize,
    handleUnhandledError(error: unknown) {
      if (warned) return
      warned = true
      // Avoid including source paths or file names in the console.
      console.warn(
        'WordCut: media read-ahead failed.',
        error instanceof DOMException ? error.name : 'ReadError',
      )
    },
  }
}

/** Dispose readers before WebKit tears down file access. A bfcache entry
 * can resume without remounting its editor, so keep those buffers alive. */
export function releaseOnExit(page: Window, readers: () => Iterable<Pick<AudioSource, 'dispose'>>) {
  function release(event: PageTransitionEvent) {
    if (event.persisted) return
    for (const reader of new Set(readers())) reader.dispose?.()
  }
  page.addEventListener('pagehide', release)
  return () => page.removeEventListener('pagehide', release)
}

/** Shared bin count for waveform scans and verified remote overviews. */
export const peakCount=(duration:number)=> Math.max(1,Math.min(240000,Math.ceil(duration*200)))
export type Overview = {duration:number;peaks:Float32Array}

/** A seekable, bounded-memory PCM reader. All indices are in source frames. */
export interface AudioSource {
  sampleRate: number
  numberOfChannels: number
  length: number
  duration: number
  read(startFrame: number, endFrame: number, signal?: AbortSignal): Promise<Float32Array[]>
  peaks: Float32Array
  /** The editing stream has fewer channels than the recording. */
  downmixed?: boolean
  /** Use for rendering only. Closing this reader never closes the editing stream. */
  original?: { sampleRate: number; numberOfChannels: number; open: () => AudioSource }
  dispose?: () => void
  /** Fills `peaks` in the background as long as somebody listens. */
  onPeaks?: (fn: () => void) => () => void
  /** False while more of `peaks` will be filled. */
  peaksReady?: () => boolean
  /** The pieces of recordings that follow each other here, if there are several. */
  parts?: Part[]
}

/** One piece of a recording. Unlike the joined reader, `read` continues into
 * the same recording beyond the piece, so a mixer can fade from one to the next. */
export interface Part {
  start: number
  stop: number
  recording: unknown
  /** Position of `start` in the recording. */
  origin: number
  /** Frames that exist before `start` and after `stop`. */
  before: number
  after: number
  read(from: number, to: number, signal?: AbortSignal): Promise<Float32Array[]>
}

/** End one consumer's wait without closing a decoder shared by other readers.
 * A timeout may invalidate a pending cache entry. A normal seek must not. */
export function waitForPage<T>(pending: Promise<T>, signal: AbortSignal | undefined, expired?: () => void) {
  if (!signal) return pending
  return new Promise<T>((resolve, reject) => {
    const stop = () => {
      if (signal.reason?.name === 'TimeoutError') expired?.()
      reject(signal.reason)
    }
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
    pending.then(
      (value) => {
        signal.removeEventListener('abort', stop)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', stop)
        reject(error)
      },
    )
  })
}

/** Wait until the volume of the whole recording is known, as far as it can be read. */
export function wholeOverview(source: AudioSource, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    let off: (() => void) | undefined
    let done = false
    const stop = () => {
      done = true
      off?.()
      signal.removeEventListener('abort', cancel)
    }
    const cancel = () => {
      stop()
      reject(signal.reason)
    }
    const check = () => {
      if (done || source.peaksReady?.() === false) return
      stop()
      resolve()
    }
    signal.addEventListener('abort', cancel, { once: true })
    off = source.onPeaks?.(check)
    check()
    // It can be complete before there is something to unsubscribe.
    if (done) off?.()
  })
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

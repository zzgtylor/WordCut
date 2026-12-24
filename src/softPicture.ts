import { canDecodeVideo } from './hevc'

type Frame = { timestamp: number }

/** The frame shown at a time. Reads on while playing and starts again after a jump. */
export function frameReader<T extends Frame>(frames: (from: number) => AsyncGenerator<T, void, unknown>) {
  let source: AsyncGenerator<T, void, unknown> | undefined
  let shown: T | undefined
  let next: T | undefined
  let at = 0
  let ended = false

  async function stop() {
    const old = source
    source = shown = next = undefined
    await old?.return()
  }
  /** The next frame, or none if the reader was closed or moved meanwhile. */
  async function advance() {
    const from = source
    const { value } = (await from?.next()) ?? {}
    next = from === source ? (value ?? undefined) : undefined
    return !!from && from === source
  }
  async function read(time: number) {
    const back = time < at && !(shown && shown.timestamp <= time)
    if (!source || back || time > at + 1) {
      await stop()
      if (ended) return
      source = frames(time)
      if (!(await advance())) return
    }
    at = time
    while (next && (!shown || next.timestamp <= time)) {
      shown = next
      if (!(await advance())) return
    }
    return shown
  }
  async function close() {
    ended = true
    await stop()
  }
  return { read, close }
}

/** Draw a file's picture on a canvas, for video that the browser cannot play. */
export async function openPicture(file: File, target: HTMLCanvasElement) {
  const { Input, BlobSource, ALL_FORMATS, CanvasSink } = await import('mediabunny')
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  try {
    const video = await input.getPrimaryVideoTrack()
    if (!video || !(await canDecodeVideo(video))) throw new Error('picture')
    // Software decoding is slow enough. A preview needs no more than 480 lines.
    const [width, height] = [await video.getDisplayWidth(), await video.getDisplayHeight()]
    const scale = Math.min(1, 480 / Math.min(width, height))
    target.width = Math.round(width * scale)
    target.height = Math.round(height * scale)
    const context = target.getContext('2d')
    if (!context) throw new Error('picture')
    const sink = new CanvasSink(video, {
      width: target.width,
      height: target.height,
      fit: 'fill',
      poolSize: 3,
    })
    const reader = frameReader((from) => sink.canvases(from))
    let wanted: number | undefined
    let busy = false
    let closed = false
    return {
      /** Show this time next. Times that arrive while decoding replace each other. */
      async show(time: number) {
        wanted = time
        if (busy) return
        busy = true
        try {
          while (wanted !== undefined && !closed) {
            const time = wanted
            wanted = undefined
            const frame = await reader.read(time)
            if (frame && !closed) context.drawImage(frame.canvas, 0, 0)
          }
        } catch (error) {
          // Closing takes the file away from a frame that is being decoded.
          if (!closed) throw error
        } finally {
          busy = false
        }
      },
      close() {
        closed = true
        void reader.close().catch(() => {})
        input.dispose()
      },
    }
  } catch (error) {
    input.dispose()
    throw error
  }
}

import { inputOptions, type MovieFormat } from './ffmpegInput'
import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { once } from 'node:events'
import type { Readable } from 'node:stream'
import type { createMixer } from '../src/mix'
import type { AudioSource } from '../src/source'

export const RATE = 48000
const FRAME = 8 // Two channels of 32-bit samples.
const SKIP = 5 * RATE
const quiet = ['-hide_banner', '-loglevel', 'error', '-nostdin']

function failure(reason: string) {
  return new Error(reason.trim() || 'FFmpeg could not process the sound')
}

/** Decode one recording as 48 kHz stereo. Reads normally go forward, so one
 * process can serve many of them. It starts again to go back or far ahead. */
export function decodeSound(file: string, stream: number, duration: number, format?: MovieFormat): AudioSource {
  type Decoder = ChildProcessByStdio<null, Readable, Readable>
  let task: Decoder | undefined
  let chunks: AsyncIterator<Buffer> | undefined
  let rest: Buffer = Buffer.alloc(0)
  let at = 0
  let problem = ''
  function stop() {
    task?.kill('SIGKILL')
    task = chunks = undefined
  }
  function start(frame: number) {
    stop()
    problem = ''
    rest = Buffer.alloc(0)
    at = frame
    const next = spawn(
      'ffmpeg',
      [
        ...quiet,
        ...[
          '-threads',
          '1',
          ...inputOptions(format, file),
          '-ss',
          (frame / RATE).toFixed(9),
          '-i',
          file,
        ],
        ...['-map', '0:' + stream],
        // Keep short packet gaps (e.g. the second AAC packet on Android)
        // on the same clock as later -ss seeks. The default ignores up to 100 ms.
        '-af',
        `aresample=${RATE}:async=1:first_pts=0:min_hard_comp=0.001,aformat=channel_layouts=stereo`,
        ...['-f', 'f32le', 'pipe:1'],
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    next.stderr.on('data', (text) => {
      if (task === next) problem = (problem + text).slice(-2000)
    })
    // Without FFmpeg the stream just ends. Report the reason below.
    next.on('error', (error) => {
      if (task === next) problem = error.message
    })
    task = next
    chunks = next.stdout[Symbol.asyncIterator]() as AsyncIterator<Buffer>
  }
  /** At most this many bytes. Nothing at the end of the recording. */
  async function take(bytes: number) {
    while (!rest.length) {
      const next = await chunks!.next()
      if (next.done) {
        const { exitCode, signalCode } = task!
        const [code] = (exitCode ?? signalCode) !== null ? [exitCode] : await once(task!, 'close')
        if (code === 0) return undefined
        // Also after a crash, which has no exit code. The next read starts again.
        stop()
        throw failure(problem)
      }
      rest = next.value
    }
    const part = rest.subarray(0, bytes)
    rest = rest.subarray(part.length)
    return part
  }
  return {
    sampleRate: RATE,
    numberOfChannels: 2,
    length: Math.round(duration * RATE),
    duration,
    peaks: new Float32Array(0),
    dispose: stop,
    async read(from, to) {
      if (!task || from < at || from > at + SKIP) start(from)
      for (let skip = (from - at) * FRAME; skip > 0;) {
        const part = await take(skip)
        if (!part) break
        skip -= part.length
      }
      const bytes = Buffer.alloc((to - from) * FRAME)
      for (let filled = 0; filled < bytes.length;) {
        const part = await take(bytes.length - filled)
        // The container can be a little longer than its sound.
        if (!part) break
        part.copy(bytes, filled)
        filled += part.length
      }
      at = to
      const pcm = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4)
      const planes = [new Float32Array(to - from), new Float32Array(to - from)]
      for (let i = 0; i < to - from; i++) {
        planes[0][i] = pcm[2 * i]
        planes[1][i] = pcm[2 * i + 1]
      }
      return planes
    },
  }
}

/** Run FFmpeg with the mixed sound as its first input. */
export async function encodeSound(mix: ReturnType<typeof createMixer>, args: string[], progress?: (n: number) => void) {
  const task = spawn(
    'ffmpeg',
    [...quiet, '-n', '-f', 'f32le', '-ar', String(RATE), '-ac', '2', '-i', 'pipe:0', ...args],
    { stdio: ['pipe', 'ignore', 'pipe'] },
  )
  let problem = ''
  task.stderr.on('data', (text) => {
    problem = (problem + text).slice(-2000)
  })
  const done = new Promise<number | null>((resolve, reject) => {
    task.on('error', reject)
    task.on('close', resolve)
  })
  // Handled below. It can fail while a block is still being mixed.
  done.catch(() => {})
  let broken = false
  task.stdin.on('error', () => {
    broken = true
  })
  try {
    for (let from = 0; from < mix.length && !broken; from += 65536) {
      const to = Math.min(mix.length, from + 65536)
      const [left, right] = await mix.read(from, to)
      progress?.(to / mix.length)
      const block = new Float32Array(2 * (to - from))
      for (let i = 0; i < to - from; i++) {
        block[2 * i] = left[i]
        block[2 * i + 1] = right[i]
      }
      if (!task.stdin.write(new Uint8Array(block.buffer)))
        await Promise.race([once(task.stdin, 'drain'), done]).catch(() => {})
    }
    task.stdin.end()
  } catch (error) {
    task.kill('SIGKILL')
    throw error
  }
  // A crash has no exit code.
  if ((await done) !== 0) throw failure(problem)
}

/** Keep the last seconds of a recording. Noise reduction looks back a little
 * for every block, which would otherwise start FFmpeg again each time. */
export function remembered(source: AudioSource, blocks = 8): AudioSource {
  const { length, sampleRate: size } = source
  const recent = new Map<number, Promise<Float32Array[]>>()
  function block(index: number) {
    const known = recent.get(index)
    recent.delete(index)
    const data = known ?? source.read(index * size, Math.min(length, (index + 1) * size))
    recent.set(index, data)
    if (recent.size > blocks) recent.delete(recent.keys().next().value!)
    return data
  }
  return {
    ...source,
    async read(from, to) {
      const planes = Array.from({ length: source.numberOfChannels }, () => new Float32Array(to - from))
      for (let index = Math.floor(from / size); index * size < to; index++) {
        const start = index * size
        const [a, b] = [Math.max(from, start), Math.min(to, start + size)]
        const part = await block(index)
        part.forEach((plane, c) => planes[c].set(plane.subarray(a - start, b - start), a - from))
      }
      return planes
    },
  }
}

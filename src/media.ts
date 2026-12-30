import { aacSamples, firstAacGap, restoreAacGap, type AacGap } from './aacTiming'
import { aacPresentationEnd } from './movieTiming'
import { PAD, converter } from './resample'
import type { Input, InputAudioTrack, InputVideoTrack } from 'mediabunny'
import { mp3Windows, type SampleReader } from './mp3Windows'
import { tr } from './i18n'
import { fingerprint, type Track } from './project'
import { peakCount, readOptions, waitForPage, type AudioSource, type Overview } from './source'

type Progress = (text: string) => void
type Bunny = typeof import('mediabunny')
const MiB = 1024 ** 2
const PAGE_SECONDS = 8
const MAX_PAGES = 4
const PARALLEL_SEEKS = 2
const MAX_UPLOAD = 2048 * MiB
const percent = (n: number) => Math.min(100, Math.floor(n * 100)) + '%'

// An embedding page can pass its own window's File through DataTransfer.
// BlobSource checks instanceof Blob in this window. Rewrap without reading bytes.
export function localMediaFile(file: File) {
  const { name, type, lastModified } = file
  return file instanceof Blob ? file : new File([file], name, { type, lastModified })
}

function openMedia(m: Bunny, file: File) {
  // A stream over the remainder of a large WAV can outlive the WebKit
  // document on reload. Read only bounded decoder requests for these files.
  const largeWave =
    file.size > 400e6 &&
    (/\.wave?$/i.test(file.name) || /^audio\/(?:x-)?(?:wav|wave|vnd\.wave)$/i.test(file.type))
  return new m.Input({
    // Only standalone formats. In particular, do not follow URLs from playlist inputs.
    formats: [m.MP4, m.QTFF, m.MP3, m.WAVE, m.ADTS, m.OGG, m.FLAC, m.WEBM, m.MATROSKA],
    source: new m.BlobSource(file, { ...readOptions(8 * MiB), useStreamReader: !largeWave }),
  })
}

class MediaError extends Error {}
const errorDecode = () =>
  new MediaError(
    tr(
      '无法分段解码此音轨。请用新版 Chrome 打开，或先把音轨转换为 WAV、MP3 或 AAC。',
      'This audio track cannot be decoded in chunks. Use a recent Chrome browser or convert the audio to WAV, MP3 or AAC.',
    ),
  )
const incompleteAudio = () =>
  new MediaError(tr('读取到不完整的音频，已停止处理。', 'Audio data was incomplete. Processing stopped.'))
const errorLength = () => new MediaError(tr('媒体时长无效。', 'Invalid media duration.'))

function peaksFor(duration: number) {
  return new Float32Array(peakCount(duration))
}
function addPeaks(peaks: Float32Array, channel: Float32Array, first: number, total: number) {
  const width = total / peaks.length
  const stride = Math.max(1, Math.floor(width / 160))
  for (let i = 0; i < channel.length; i += stride) {
    const idx = Math.floor((first + i) / width)
    const x = Math.abs(channel[i])
    if (x > peaks[idx]) peaks[idx] = x
  }
}

function checkRange(from: number, to: number, length: number) {
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from || to > length)
    throw new RangeError(tr('音频区间超出范围。', 'Audio range is out of bounds.'))
}

async function movieGap(m: Bunny, track: InputAudioTrack) {
  if ((await track.getDecoderConfig())?.codec !== 'mp4a.40.2') return
  const packets = new m.EncodedPacketSink(track)
  const options = { metadataOnly: true }
  const first = await packets.getFirstPacket(options)
  if (!first) return
  const second = await packets.getNextPacket(first, options)
  return firstAacGap(first, second, await track.getSampleRate())
}

// Gapless 24 kHz PCM frame count and strongest sample in the first half
// second of each bundled recording. Different MP3 decoders retain different
// amounts of encoder padding. Never infer a cut from a name or a quiet intro.
const demoClocks = [
  { hash: 'be567296c6d0df8437461a61d2fde6efce523c5c139ae4e9a8f82f0b7767a56d', frames: 1742966, peak: 2208 },
  { hash: '6fe50c4e06d7400fc6915b0e22a197a1b3f610c0cfb8255c3afda8fe61b9789c', frames: 720000, peak: 4298 },
]

async function demoSamples(file: File, data: Float32Array, signal?: AbortSignal) {
  const clock = demoClocks.find(({ frames }) => data.length > frames && data.length <= frames + 2304)
  if (!clock || (await fingerprint(file, signal)) !== clock.hash) return data
  signal?.throwIfAborted()
  // Only a unique, finite maximum is a reliable anchor. Keep all samples
  // when the decoder produces silence, clipping ties or an invalid window.
  let peak = -1
  let maximum = 0
  for (let i = 0; i < 12000; i++) {
    const value = Math.abs(data[i])
    if (!Number.isFinite(value)) return data
    if (value > maximum) {
      maximum = value
      peak = i
    } else if (value === maximum) peak = -1
  }
  const start = peak - clock.peak
  if (start < 0 || start + clock.frames > data.length) return data
  return data.subarray(start, start + clock.frames)
}

/** Only called on the bundled demo and small, duration-checked files. */
async function decodeSmall(
  file: File,
  sampleRate: number,
  signal?: AbortSignal,
  movie?: { audioStart: number; audioEnd: number; packetEnd: number; duration: number; gap?: AacGap },
  demo = false,
): Promise<AudioSource> {
  signal?.throwIfAborted()
  const ctx = new OfflineAudioContext(1, 1, sampleRate)
  const bytes = await file.arrayBuffer()
  signal?.throwIfAborted()
  const pcm = await ctx.decodeAudioData(bytes)
  signal?.throwIfAborted()
  // Native decoding may strip timestamps. Only align the returned samples
  // when the decoded length matches the actual span of audio packets.
  const { numberOfChannels } = pcm
  const offset = movie ? Math.round(movie.audioStart * pcm.sampleRate) : 0
  // Some native decoders apply edit lists. Others return full AAC packets.
  // Accept only those two known endpoints, never a partial decode.
  const spans = movie ? [movie.audioEnd - movie.audioStart, movie.packetEnd - movie.audioStart] : []
  const channels = Array.from({ length: numberOfChannels }, (_, i) =>
    restoreAacGap(pcm.getChannelData(i), movie?.gap, pcm.sampleRate, spans),
  )
  if (
    movie &&
    [movie.audioEnd, movie.packetEnd].every(
      (end) => Math.abs(offset + channels[0].length - end * pcm.sampleRate) > 1,
    )
  )
    throw new MediaError(
      tr(
        '浏览器无法按原始时间完整解码音轨。请使用新版 Chrome 或先把视频转为 MP4（H.264 和 AAC）。',
        'The browser cannot decode the complete audio track in sync. Use a recent Chrome or convert to MP4 (H.264 and AAC).',
      ),
    )
  if (demo && !movie && numberOfChannels === 1 && pcm.sampleRate === 24000)
    channels[0] = await demoSamples(file, channels[0], signal)
  const length = movie ? Math.round(movie.duration * pcm.sampleRate) : channels[0].length
  const valid = movie ? Math.round(movie.audioEnd * pcm.sampleRate) - offset : length
  const duration = length / pcm.sampleRate
  const peaks = peaksFor(duration)
  const data = channels.map((c) => c.subarray(0, valid))
  for (const c of data) addPeaks(peaks, c, offset, length)
  return {
    sampleRate: pcm.sampleRate,
    length,
    numberOfChannels,
    duration,
    peaks,
    async read(start, end) {
      checkRange(start, end, length)
      if (!offset && length === data[0].length) return data.map((c) => c.slice(start, end))
      return data.map((c) => {
        const out = new Float32Array(end - start)
        const from = Math.max(offset, start)
        const to = Math.min(offset + c.length, end)
        if (from < to) out.set(c.subarray(from - offset, to - offset), from - start)
        return out
      })
    },
  }
}

/** Keep a short LRU of decoded pages, never a full AudioBuffer for long media.
 *  AudioSampleSink is the PCM-level variant of AudioBufferSink and also decodes
 *  MOV/WAV PCM natively. Its iterator handles codec seek pre-roll separately. */
function pagedSource(
  input: Input,
  sink: SampleReader,
  origin: number,
  duration: number,
  rate: number,
  channels: number,
  long: boolean,
  audioSeconds: number,
  overview: {
    peaks: Float32Array
    decoded: Set<number>
    complete?: boolean
    continuousMp3: boolean
  },
  ownsInput = true,
): AudioSource {
  const sampleRate = long ? 24000 : outputRate(rate)
  const numberOfChannels = long ? 1 : channels
  const length = Math.round(duration * sampleRate)
  const pageSize = sampleRate * PAGE_SECONDS

  const { peaks, decoded: covered } = overview
  const pages = new Map<number, ReturnType<typeof loadPage>>()
  // Only completed pages compete for storage. Evicting an unresolved seek
  // from the LRU would let another reader enqueue the same work twice.
  const inFlight = new Map<number, ReturnType<typeof loadPage>>()
  const resample = rate === sampleRate ? null : converter(rate, sampleRate)
  let closed = false
  const active = new Set<AbortController>()
  const waiting = new Map<AbortController, () => void>()
  let unsettled = 0
  const listeners = new Set<() => void>()
  let scanning = false
  let scanFrom = overview.complete ? duration : 0
  let unreadable = false

  async function decodePage(page: number, signal: AbortSignal) {
    // Native decodes may outlive return(). Allow both slots to recover, but
    // bound the number of abandoned buffers if the device never responds.
    if (unsettled >= PARALLEL_SEEKS * 2) throw errorDecode()
    unsettled++
    let stop: (() => void) | undefined
    let ended = false
    try {
      signal.throwIfAborted()
      const start = page * pageSize,
        end = Math.min(length, start + pageSize)
      const srcStart = resample ? Math.floor((start * rate) / sampleRate) - PAD - 1 : start
      const srcEnd = resample ? Math.ceil((end * rate) / sampleRate) + PAD + 1 : end
      const data = Array.from({ length: numberOfChannels }, () => new Float32Array(srcEnd - srcStart))
      const temp = new Float32Array(Math.min(16384, srcEnd - srcStart))
      // One extra packet of margin avoids missing the sample that straddles a page edge.
      const from = origin + srcStart / rate
      const to = origin + srcEnd / rate
      // Standalone MP3 timestamps are continuous. Unlike a movie soundtrack,
      // there is no intentional silence between packets or at the end.
      const requiredEnd = Math.min(srcEnd, Math.round(audioSeconds * rate))
      let through = Math.max(0, srcStart)
      const iter = sink.samples(from - 0.05, to + 0.001)[Symbol.asyncIterator]()
      // Stop only this seek, never the Input used by exports and other pages.
      // A generator may queue return() behind a stuck next(). Do not await it.
      stop = async () => {
        if (ended) return
        ended = true
        try {
          await iter.return?.()
        } catch {
          // A retiring iterator can reject after its consumer has already left.
        }
      }
      signal.addEventListener('abort', stop, { once: true })
      while (true) {
        // The iterator factory itself can synchronously close the reader.
        signal.throwIfAborted()
        const next = await iter.next()
        if (next.done) {
          ended = true
          break
        }
        const sample = next.value
        try {
          signal.throwIfAborted()
          if (sample.sampleRate !== rate || sample.numberOfChannels !== channels) throw errorDecode()
          const base = Math.round((sample.timestamp - origin) * rate) - srcStart
          signal.throwIfAborted()
          const last = Math.min(sample.numberOfFrames, requiredEnd - srcStart - base)
          if (overview.continuousMp3 && through < requiredEnd) {
            if (srcStart + base > through) throw incompleteAudio()
            through = Math.max(through, srcStart + base + last)
          }
          for (let f = Math.max(0, -base); f < last; f += temp.length) {
            const n = Math.min(temp.length, last - f)
            for (let c = 0; c < channels; c++) {
              const dest = data[long ? 0 : c]
              const segment = dest.subarray(base + f, base + f + n)
              sample.copyTo(long && channels > 1 ? temp : segment, {
                format: 'f32-planar',
                planeIndex: c,
                frameOffset: f,
                frameCount: n,
              })
              if (long && channels > 1) for (let i = 0; i < n; i++) segment[i] += temp[i] / channels
            }
          }
        } finally {
          sample.close()
        }
      }
      signal.throwIfAborted()
      if (overview.continuousMp3 && through < requiredEnd) throw incompleteAudio()
      const decoded = resample ? data.map((d) => resample(d, srcStart, start, end)) : data
      if(!overview.complete) for (const channel of decoded) addPeaks(peaks, channel, start, length)
      covered.add(page)
      return decoded
    } finally {
      unsettled--
      if (stop) {
        signal.removeEventListener('abort', stop)
        stop()
      }
    }
  }

  function startWaiting() {
    for (const [controller, start] of waiting) {
      if (closed || active.size >= PARALLEL_SEEKS) break
      waiting.delete(controller)
      if (!controller.signal.aborted) start()
    }
  }

  function loadPage(index: number) {
    const controller = new AbortController()
    const decoding = new Promise<Float32Array[]>((resolve) => {
      waiting.set(controller, () => {
        active.add(controller)
        resolve(decodePage(index, controller.signal))
      })
      startWaiting()
    })
    const pending = waitForPage(decoding, controller.signal).finally(() => {
      waiting.delete(controller)
      active.delete(controller)
      startWaiting()
    })
    return { pending, controller, readers: 0 }
  }

  function getPage(index: number) {
    const cached = pages.get(index)
    if (cached) {
      pages.delete(index)
      pages.set(index, cached)
      return cached
    }
    const existing = inFlight.get(index)
    if (existing) return existing
    const entry = loadPage(index)
    inFlight.set(index, entry)
    void entry.pending.then(
      () => {
        if (inFlight.get(index) !== entry) return
        inFlight.delete(index)
        pages.set(index, entry)
        if (pages.size > MAX_PAGES) pages.delete(pages.keys().next().value!)
      },
      () => {
        if (inFlight.get(index) === entry) inFlight.delete(index)
      },
    )
    return entry
  }

  /** Scan missing waveform intervals without retaining or resampling PCM. */
  async function scanPeaks() {
    if (scanning || closed || scanFrom >= duration) return
    scanning = true
    unreadable = false
    let interrupted = false
    let stamp = performance.now(),
      lastYield = stamp
    const plane = new Float32Array(16384)
    try {
      // The editor and the original-quality reader cover the same eight-second
      // intervals at different sample rates. Skip only fully decoded pages.
      while (scanFrom < duration) {
        if (closed || !listeners.size) return
        const firstPage = Math.floor(scanFrom / PAGE_SECONDS)
        if (covered.has(firstPage)) {
          scanFrom = (firstPage + 1) * PAGE_SECONDS
          continue
        }
        // Bound a decoder's lifetime even on a multi-hour recording and
        // stop before a page already read by a seek or an export.
        let limit = firstPage + 1
        while (limit < firstPage + 8 && !covered.has(limit)) limit++
        const until = Math.min(duration, limit * PAGE_SECONDS)
        for await (const sample of sink.samples(origin + scanFrom, origin + until)) {
          try {
            if (closed || !listeners.size) {
              interrupted = true
              return
            }
            const at = sample.timestamp - origin
            const first = Math.round(at * sample.sampleRate)
            const last = Math.min(
              sample.numberOfFrames,
              Math.round(audioSeconds * sample.sampleRate) - first,
            )
            for (let f = Math.max(0, -first); f < last; f += plane.length) {
              const n = Math.min(plane.length, last - f)
              for (let c = 0; c < sample.numberOfChannels; c++) {
                sample.copyTo(plane, { format: 'f32-planar', planeIndex: c, frameOffset: f, frameCount: n })
                addPeaks(peaks, plane.subarray(0, n), first + f, duration * sample.sampleRate)
              }
            }
            scanFrom = at + sample.duration
          } finally {
            sample.close()
          }
          const now = performance.now()
          if (now - stamp >= 400) {
            for (const fn of listeners) fn()
            stamp = now
          }
          if (now - lastYield >= 20) {
            await new Promise<void>((resolve) => setTimeout(resolve, 4))
            lastYield = performance.now()
          }
        }
        scanFrom = Math.max(scanFrom, until)
      }
      scanFrom = duration
      for (const fn of listeners) fn()
    } catch {
      // A background scan is optional. Foreground reads propagate decode errors.
      unreadable = true
      if (!closed) for (const fn of listeners) fn()
    } finally {
      scanning = false
      // A listener can arrive while the old iterator is closing asynchronously.
      if (interrupted && listeners.size && !closed) void scanPeaks()
    }
  }
  return {
    length,
    duration: length / sampleRate,
    numberOfChannels,
    downmixed: numberOfChannels < channels,
    sampleRate,
    peaks,
    async read(start, end, signal) {
      checkRange(start, end, length)
      if (closed) throw new DOMException('Closed', 'AbortError')
      const out = Array.from({ length: numberOfChannels }, () => new Float32Array(end - start))
      for (let i = start; i < end;) {
        const page = Math.floor(i / pageSize),
          offset = i - page * pageSize
        signal?.throwIfAborted()
        const entry = getPage(page)
        entry.readers++
        let released = false
        const release = (timedOut: boolean) => {
          // Count timeouts synchronously, even if several readers leave and
          // retry in the same turn. The finally block accounts for all others.
          if (released) return
          released = true
          entry.readers--
          if (!signal?.aborted) return
          // Share queued work while it has consumers. A timeout during an
          // active seek needs a fresh retry, but must not stop a shared export.
          if (entry.readers && (!timedOut || waiting.has(entry.controller))) return
          if (inFlight.get(page) === entry) inFlight.delete(page)
          if (!entry.readers) entry.controller.abort()
        }
        let pcm: Float32Array[]
        try {
          pcm = await waitForPage(entry.pending, signal, () => release(true))
        } finally {
          release(false)
        }
        // Even a cache hit resumes asynchronously. Closing the source in
        // that turn must not allow a new page to join the closed queue.
        if (closed) throw new DOMException('Closed', 'AbortError')
        signal?.throwIfAborted()
        const n = Math.min(end - i, pcm[0].length - offset)
        if (n <= 0) throw errorDecode()
        for (let c = 0; c < numberOfChannels; c++)
          out[c].set(pcm[c].subarray(offset, offset + n), i - start)
        i += n
      }
      return out
    },
    peaksReady: () => unreadable || scanFrom >= duration,
    onPeaks(fn) {
      listeners.add(fn)
      void scanPeaks()
      return () => listeners.delete(fn)
    },
    dispose() {
      if (closed) return
      closed = true
      // A seek can remain stuck below the browser's decoder. Release all
      // consumers now and wake queued jobs to see that the reader is closed.
      for (const controller of active) controller.abort()
      for (const controller of waiting.keys()) controller.abort()
      waiting.clear()
      listeners.clear()
      pages.clear()
      inFlight.clear()
      if (ownsInput) input.dispose()
    },
  }
}

function outputRate(rate: number) {
  return rate === 44100 || rate === 24000 ? rate : 48000
}

export async function videoInfo(video: InputVideoTrack): Promise<NonNullable<Track['video']>> {
  const m = await import('mediabunny')
  const [width, height, format, metaDuration] = await Promise.all([
    video.getDisplayWidth(),
    video.getDisplayHeight(),
    video.input.getFormat(),
    video.getDurationFromMetadata(),
  ])
  const indexed = (format === m.MP4 || format === m.QTFF) && metaDuration !== null
  let fps: number
  if (!indexed) {
    fps = (await video.computePacketStats(240)).averagePacketRate
  } else {
    const sink = new m.EncodedPacketSink(video)
    let totalStart = Infinity,
      totalEnd = -Infinity,
      totalPackets = 0,
      winStart = Infinity,
      winEnd = -Infinity,
      winPackets = 0
    const windows: { rate: number; packets: number }[] = []
    for await (const packet of sink.packets(undefined, undefined, { metadataOnly: true })) {
      if (winPackets >= 120 && packet.timestamp >= winEnd && winEnd - winStart >= 2) {
        windows.push({ rate: winPackets / (winEnd - winStart), packets: winPackets })
        winStart = Infinity
        winEnd = -Infinity
        winPackets = 0
      }
      const end = packet.timestamp + packet.duration
      totalStart = Math.min(totalStart, packet.timestamp)
      totalEnd = Math.max(totalEnd, end)
      totalPackets++
      winStart = Math.min(winStart, packet.timestamp)
      winEnd = Math.max(winEnd, end)
      winPackets++
    }
    if (winPackets >= 60 && winEnd - winStart >= 1) {
      windows.push({ rate: winPackets / (winEnd - winStart), packets: winPackets })
    }
    const overall =
      totalPackets > 0 && totalEnd > totalStart
        ? Number((totalPackets / (totalEnd - totalStart)).toPrecision(16))
        : 0
    if (windows.length >= 2) {
      windows.sort((a, b) => a.rate - b.rate)
      const half = windows.reduce((sum, w) => sum + w.packets, 0) * 0.5
      let acc = 0
      fps = overall
      for (const w of windows) {
        acc += w.packets
        if (acc >= half) {
          fps = Number(w.rate.toPrecision(16))
          break
        }
      }
    } else {
      fps = overall
    }
  }
  return { width, height, fps: Number.isFinite(fps) && fps > 0 ? fps : 30 }
}

// An untagged VBR file can look like CBR. The metadata estimate then
// extrapolates from its first bitrate, sometimes losing most of a recording.
// Index actual frame headers once. The page reader reuses that seek index.
async function mp3End(
  input: Input,
  track: InputAudioTrack,
  bytes: number,
  signal?: AbortSignal,
  progress?: Progress,
) {
  const label = tr('核对 MP3 时长 ', 'Checking MP3 duration ')
  let reported = 0
  const off = input.source.on('read', ({ end }) => {
    const n = Math.min(99, Math.floor((end * 100) / bytes))
    if (n > reported && !signal?.aborted) {
      reported = n
      progress?.(label + n + '%')
    }
  })
  try {
    progress?.(label + '0%')
    signal?.throwIfAborted()
    const end = await track.computeDuration()
    signal?.throwIfAborted()
    if (!(end > 0 && Number.isFinite(end))) throw errorLength()
    progress?.(label + '100%')
    return end
  } catch {
    signal?.throwIfAborted()
    throw new MediaError(
      tr(
        '无法确认 MP3 的完整时长。请检查原文件，或转为 WAV 后重试。',
        'Could not verify the full MP3 duration. Check the original or convert it to WAV and retry.',
      ),
    )
  } finally {
    off()
  }
}

async function readMedia(file: File, demo: boolean, signal?: AbortSignal, progress?: Progress, remote?: Overview) {
  if (demo && file.size < 2 * MiB && typeof OfflineAudioContext !== 'undefined') {
    const buffer = await decodeSmall(file, 24000, signal, undefined, true)
    return { buffer, audio: { sampleRate: 24000, numberOfChannels: buffer.numberOfChannels } }
  }
  const m = await import('mediabunny')
  const input = openMedia(m, file)
  let keepInput = false
  const abort = () => input.dispose()
  signal?.addEventListener('abort', abort, { once: true })
  try {
    signal?.throwIfAborted()
    if (!(await input.canRead())) throw errorDecode()
    const audioTrack = await input.getPrimaryAudioTrack()
    if (!audioTrack)
      throw new MediaError(tr('文件没有可读取的音轨。', 'The file has no readable audio track.'))
    const v = await input.getPrimaryVideoTrack()
    // The selected track may be neither the first nor the first default.
    // Keep its ordinal and the stream counts so cloud export can reject a
    // demuxer mismatch instead of publishing the wrong picture or language.
    const movieTracks = v ? {
      audio: audioTrack.number, video: v.number,
      audioCount: (await input.getAudioTracks()).length, videoCount: (await input.getVideoTracks()).length,
    } : undefined
    // Keep the container clock for movies. The first picture can arrive after
    // speech starts, and the last picture need not be the end of the audio.
    const picture = v
      ? { start: Math.max(0, await v.getFirstTimestamp()), end: await v.computeDuration() }
      : undefined
    const audioStart = Math.max(0, await audioTrack.getFirstTimestamp())
    const origin = picture ? 0 : audioStart
    const format = await input.getFormat()
    const mp3 = format === m.MP3
    const packetEnd = v
      ? await audioTrack.computeDuration()
      : mp3
        ? await mp3End(input, audioTrack, file.size, signal, progress)
        : ((await audioTrack.getDurationFromMetadata()) ?? (await audioTrack.computeDuration()))
    const aac = (format === m.MP4 || format === m.QTFF) && (await audioTrack.getCodec()) === 'aac'
    const gap = aac && picture ? await movieGap(m, audioTrack) : undefined
    const audioEnd = aac ? await aacPresentationEnd(file, packetEnd, signal, gap) : packetEnd
    if (!(audioEnd > audioStart) || (picture && !(picture.end > picture.start))) throw errorLength()
    const duration = Math.max(audioEnd, picture?.end ?? 0) - origin
    if (!(Number.isFinite(duration) && duration > 0 && Number.isSafeInteger(Math.round(duration * 384000))))
      throw errorLength()
    const [sampleRate, numberOfChannels] = await Promise.all([
      audioTrack.getSampleRate(),
      audioTrack.getNumberOfChannels(),
    ])
    if (!(sampleRate >= 1000 && sampleRate <= 384000 && numberOfChannels >= 1 && numberOfChannels <= 32))
      throw errorDecode()
    const audio = { sampleRate, numberOfChannels }
    const video = v ? await videoInfo(v) : undefined
    const canDecode = await audioTrack.canDecode()
    const small =
      file.size <= 24 * MiB &&
      duration < 300 &&
      duration * outputRate(sampleRate) * numberOfChannels * 4 <= 72 * MiB
    // Native Web Audio divides positive signed PCM by 32767 in some engines.
    // Use the same exact PCM reader as the CLI for unresampled WAVE files.
    const pcm = format === m.WAVE && canDecode && (await audioTrack.getCodec())?.startsWith('pcm-')
    const directPcm = pcm && outputRate(sampleRate) === sampleRate
    // Cloud recognition has already read every page. Only reuse a complete, matching
    // overview when the local decoder can still seek in the original recording.
    const reuse=canDecode && remote && Math.abs(remote.duration-duration)<=1/outputRate(sampleRate)
      && remote.peaks.length===peakCount(duration) ? remote.peaks : undefined
    if (!reuse && small && !directPcm && (!v || !canDecode) && typeof OfflineAudioContext !== 'undefined') {
      try {
        const buffer = await decodeSmall(
          file,
          outputRate(sampleRate),
          signal,
          picture || audioEnd < packetEnd
            ? {
                audioStart: audioStart - origin,
                audioEnd: audioEnd - origin,
                packetEnd: packetEnd - origin,
                gap,
                duration,
              }
            : undefined,
        )
        // A PCM WAV has an exact sample count. Native resamplers may trim or
        // add a few frames. In that case read the original samples below.
        const exact =
          buffer.sampleRate === outputRate(sampleRate) &&
          buffer.length === Math.round(duration * buffer.sampleRate)
        if (pcm ? exact : Math.abs(buffer.duration - duration) <= 0.05)
          return { buffer, audio, video, picture, mp3, ...(movieTracks ? { movieTracks } : {}) }
      } catch (error) {
        signal?.throwIfAborted()
        if (error instanceof MediaError) throw error
      }
    }
    if (!canDecode) throw errorDecode()
    const windowed =
      mp3 &&
      duration >= 300 &&
      typeof OfflineAudioContext !== 'undefined' &&
      typeof navigator !== 'undefined' &&
      /apple/i.test(navigator.vendor)
    // Share timing only. Preview and export keep separate decoder buffers.
    const mp3Clock = {}
    const reader = () => {
      const sink = new m.AudioSampleSink(audioTrack)
      return windowed
        ? mp3Windows(
            new m.EncodedPacketSink(audioTrack),
            audioTrack,
            sampleRate,
            numberOfChannels,
            audioEnd,
            sink,
            mp3Clock,
          )
        : aac
          ? aacSamples(
              audioTrack,
              new m.EncodedPacketSink(audioTrack),
              sink,
              sampleRate,
              numberOfChannels,
              origin,
            )
          : sink
    }
    const overview = {
      peaks: reuse ?? peaksFor(duration),
      complete: !!reuse,
      decoded: new Set<number>(),
      continuousMp3: mp3,
    }
    const buffer = pagedSource(
      input,
      reader(),
      origin,
      duration,
      sampleRate,
      numberOfChannels,
      duration >= 3600,
      audioEnd - origin,
      overview,
    )
    // The editor and render readers have independent page caches and sinks.
    // Retain stereo and the native 44.1/48 kHz clock when the source supports it.
    if (
      duration >= 3600 &&
      numberOfChannels <= 2 &&
      (outputRate(sampleRate) !== buffer.sampleRate || numberOfChannels !== buffer.numberOfChannels)
    ) {
      buffer.original = {
        sampleRate: outputRate(sampleRate),
        numberOfChannels,
        open: () =>
          pagedSource(
            input,
            reader(),
            origin,
            buffer.duration,
            sampleRate,
            numberOfChannels,
            false,
            audioEnd - origin,
            overview,
            false,
          ),
      }
    }
    // Validate the first page before committing a new project or uploading anything.
    await buffer.read(0, Math.min(buffer.length, 1))
    signal?.throwIfAborted()
    keepInput = true
    return { buffer, audio, video, picture, mp3, ...(movieTracks ? { movieTracks } : {}) }
  } finally {
    signal?.removeEventListener('abort', abort)
    if (!keepInput) input.dispose()
  }
}

export async function makeTrack(
  file: File,
  demo = false,
  signal?: AbortSignal,
  onStatus?: Progress,
  cachedHash?: string,
  deferHash = false,
  overview?: Overview,
): Promise<Track> {
  signal?.throwIfAborted()
  file = localMediaFile(file)
  if (!file.size) throw new Error(tr('文件为空，请重新选择。', 'This file is empty. Choose another file.'))
  onStatus?.(tr('读取媒体信息…', 'Reading media information…'))
  let media: Awaited<ReturnType<typeof readMedia>>
  try {
    media = await readMedia(file, demo, signal, onStatus,overview)
  } catch (e) {
    signal?.throwIfAborted()
    if (e instanceof MediaError) throw e
    throw errorDecode()
  }
  try {
    signal?.throwIfAborted()
    // A cached hash is valid only with the exact immutable Blob from the same local draft.
    let hash = cachedHash && /^[0-9a-f]{64}$/.test(cachedHash) ? cachedHash : ''
    let pendingHash: Promise<string> | undefined
    if (!hash && deferHash) {
      // Local recognition can run concurrently. The editor awaits the original
      // promise before saving, but import may be cancelled before that happens.
      pendingHash = fingerprint(file, signal)
      void pendingHash.catch(() => {})
    } else if (!hash) {
      hash = await fingerprint(file, signal, (f) =>
        onStatus?.(tr('校验原始媒体 ', 'Verifying original media ') + percent(f)),
      )
    }
    signal?.throwIfAborted()
    return {
      ...media,
      hash,
      ...(pendingHash ? { pendingHash } : {}),
      file,
      name: file.name,
      duration: media.buffer.duration,
      demo,
      title: demo
        ? tr('城市漫游 · 下班后的两站路', 'City Walks')
        : file.name.replace(/\.[^.]+$/, '') || tr('未命名录音', 'Untitled recording'),
    }
  } catch (e) {
    media.buffer.dispose?.()
    throw e
  }
}

/** Fast path for the usual MP4/MOV AAC track. Stream the AAC packets to ADTS
 *  in bounded chunks. No image frames, metadata, or auxiliary tracks are copied. */
async function extractAAC(track: Track, signal?: AbortSignal, progress?: Progress): Promise<File | null> {
  const m = await import('mediabunny')
  const input = openMedia(m, track.file)
  try {
    signal?.throwIfAborted()
    const format = await input.getFormat()
    if (format !== m.MP4 && format !== m.QTFF) return null
    const audio = await input.getPrimaryAudioTrack()
    if (!audio || (await audio.getCodec()) !== 'aac') return null
    const sampleRate = await audio.getSampleRate()
    if (!(sampleRate > 0)) return null
    const start = await audio.getFirstTimestamp()
    const audioEnd = await audio.computeDuration()
    if (Math.abs(start) > 1 / sampleRate || Math.abs(audioEnd - track.duration) > 0.005) return null
    const packets = new m.EncodedPacketSink(audio)
    let index = 0
    for await (const packet of packets.packets(undefined, undefined, { metadataOnly: true })) {
      signal?.throwIfAborted()
      if (Math.abs(packet.timestamp - (index * 1024) / sampleRate) > 2 / sampleRate) return null
      index++
    }
    if (!index || Math.abs((index * 1024) / sampleRate - audioEnd) > 0.005) return null
    const bitrate = await audio.getAverageBitrate()
    if (bitrate && (bitrate * track.duration) / 8 > MAX_UPLOAD * 0.95) return null
    const parts: Blob[] = []
    let position = 0
    const target = new m.StreamTarget(
      new WritableStream({
        write(chunk) {
          signal?.throwIfAborted()
          if (position !== chunk.position || position + chunk.data.length > MAX_UPLOAD) throw errorDecode()
          parts.push(new Blob([chunk.data]))
          position += chunk.data.length
        },
      }),
      { chunked: true, chunkSize: MiB },
    )
    const output = new m.Output({ format: new m.AdtsOutputFormat(), target })
    const conversion = await m.Conversion.init({
      input,
      output,
      tracks: 'primary',
      video: { discard: true },
      copy: { mode: 'forced', shiftTolerance: 0.05 },
      trim: { start: 0, end: track.duration },
      tags: {},
      showWarnings: false,
    })
    if (!conversion.isValid) return null
    let prev = ''
    conversion.onProgress = (f) => {
      const value = percent(f)
      if (value !== prev) progress?.(tr('提取音轨 ', 'Extracting audio ') + value)
      prev = value
    }
    const cancel = () => {
      void conversion.cancel().catch(() => {})
    }
    signal?.throwIfAborted()
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      await conversion.execute()
    } finally {
      signal?.removeEventListener('abort', cancel)
    }
    signal?.throwIfAborted()
    return position ? new File(parts, 'audio.aac', { type: 'audio/aac' }) : null
  } catch {
    signal?.throwIfAborted()
    return null
  } finally {
    input.dispose()
  }
}

/** Prepare just the audio for Google. The original File remains bound to the project. */
export async function transcriptionAudio(
  track: Track,
  signal?: AbortSignal,
  onStatus?: Progress,
): Promise<File> {
  signal?.throwIfAborted()
  if (track.duration > 8 * 3600)
    throw new Error(
      tr(
        '一次转写最多 8 小时，请分段导入。',
        'Transcription is limited to 8 hours per file. Split the recording first.',
      ),
    )
  const video = track.video || /^video\//i.test(track.file.type) || /\.(mp4|mov|m4v|mkv)$/i.test(track.name)
  if (!video && track.file.size <= MAX_UPLOAD) return track.file
  onStatus?.(tr('正在本地提取音轨…', 'Extracting the audio track locally…'))
  if (video) {
    const audio = await extractAAC(track, signal, onStatus)
    if (audio) return audio
  }
  // PCM MOV, unsupported AAC layouts and >2 GiB audio take a bounded MP3 path.
  const { encodeMp3 } = await import('./mp3')
  signal?.throwIfAborted()
  const src = track.buffer
  const sound: AudioSource =
    src.numberOfChannels <= 2
      ? src
      : {
          ...src,
          numberOfChannels: 1,
          async read(start, end) {
            const channels = await src.read(start, end)
            const mono = new Float32Array(end - start)
            for (const c of channels)
              for (let i = 0; i < mono.length; i++) mono[i] += c[i] / channels.length
            return [mono]
          },
        }
  const audio = await encodeMp3(
    sound,
    [{ start: 0, end: track.duration }],
    (n) => onStatus?.(tr('生成转写音轨 ', 'Encoding transcription audio ') + percent(n)),
    signal,
  )
  signal?.throwIfAborted()
  return new File([audio], 'audio.mp3', { type: 'audio/mpeg' })
}

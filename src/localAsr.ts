import { openCheckpoint, type PendingCheckpoints } from './localCheckpoint'
import { alignPauses, quietZones, retryBoundary } from './speechGaps'
import { isDownmixed } from './source'
import { alignRestartCues } from './restartTiming'
import { type LocalModel, modelStatus } from './localModel'
import { MIN_PAUSE, TIME_EPSILON, type Word } from './edl'
import { language, tr, type Language } from './i18n'
import { decodingLoop, alignedWords, mergeWindow, readMono, windows, type Chunk } from './localAsrAudio'
import type { AudioSource } from './source'
import type { Span } from './recognize'
import type { Expected } from './senseVoice'
import { traceRun } from './tracing'

export type LocalLanguage = 'auto' | Language
export type DeviceChoice = 'cpu' | 'auto'
export function preferredDevice(): DeviceChoice {
  try {
    return localStorage.getItem('wordcut:engine') === 'auto' ? 'auto' : 'cpu'
  } catch {
    return 'cpu'
  }
}
export function rememberDevice(device: DeviceChoice) {
  try {
    localStorage.setItem('wordcut:engine', device)
  } catch {
    /* session only */
  }
}

// A script change alone can be entirely legitimate. Retry only a decoder
// loop or a fragmented output that changes script repeatedly inside words.
function unreliable(chunks: Chunk[]) {
  const text = chunks.map((c) => c.text).join(' ')
  if (decodingLoop(text)) return true
  const scripts = [
    /\p{Script=Han}/u,
    /\p{Script=Latin}/u,
    /\p{Script=Arabic}/u,
    /\p{Script=Hebrew}/u,
    /\p{Script=Cyrillic}/u,
    /\p{Script=Devanagari}/u,
    /\p{Script=Hangul}/u,
  ]
  return (
    text.length >= 24 &&
    scripts.filter((s) => s.test(text)).length >= 4 &&
    text.split(/\s+/u).filter((word) => scripts.filter((s) => s.test(word)).length >= 2).length >= 2
  )
}
export type LocalAsrOptions = {
  device?: DeviceChoice
  language?: LocalLanguage
  model?: LocalModel
  /** Only a verified hash may resume work. A preview can run while hashing. */
  mediaHash?: string | Promise<string>
  /** The editor releases these only after all its inputs are usable. */
  pendingCheckpoints?: PendingCheckpoints
  signal?: AbortSignal
  startSeconds?: number
  /** Length, measured from startSeconds. */
  maxSeconds?: number
  onProgress?: (text: string) => void
}

type Device = 'webgpu' | 'wasm'
export type AsrRequest =
  | {
      type: 'load'
      base: string
      tryGpu: boolean
      language: LocalLanguage
      fallback: Language
      model?: LocalModel
      detectedLanguage?: string
      /** Only to hear cuts, without the voice detector. */
      listen?: boolean
    }
  | { type: 'run'; pcm: Float32Array; rate: number; pause?: number }
/** Hear cuts. See cutListener.ts. The samples have 16 kHz. */
export type HearRequest =
  | { type: 'expect'; samples: Float32Array; words: { text: string; kept: boolean }[] }
  | { type: 'compare'; samples: Float32Array; expected: Expected }
export type AsrResponse =
  | { type: 'loading'; device: Device; bytes: number; total?: number; cached?: boolean; eta?: number }
  | { type: 'result'; chunks: Chunk[]; detectedLanguage?: string; unread?: Span[]; skipped?: boolean }
  | ({ type: 'expected'; found: number } & Expected)
  | { type: 'loss'; loss: number }
  /** One decoding pass ended. A difficult window needs several. */
  | { type: 'pass' }
  | { type: 'error' }

/** Mark the pauses that contain unreadable voice, so they are heard before a cut. */
function markUnread(words: Word[], unread: Span[], start: number, end: number) {
  // Only these pauses exist in the editor. A mark elsewhere would not show.
  const pauses: { at: number; from: number; to: number }[] = []
  let last = start
  for (let at = 0; at <= words.length; at++) {
    const to = words[at]?.start ?? end
    if (to - last > MIN_PAUSE + TIME_EPSILON) pauses.push({ at, from: last, to })
    last = Math.max(last, words[at]?.end ?? end)
  }
  for (const [from, to] of unread) {
    const distance = (p: { from: number; to: number }) => Math.max(p.from - to, from - p.to)
    const inside = pauses.filter((p) => distance(p) < -0.02 || (from === to && distance(p) <= 0))
    // Without a pause at that place, use the closest one rather than say nothing.
    const closest = pauses.reduce<(typeof pauses)[0] | undefined>(
      (best, p) => (best && distance(best) <= distance(p) ? best : p),
      undefined,
    )
    if (inside.length) inside.forEach((p) => mark(p.at))
    else mark(closest?.at ?? words.length)
  }
  function mark(i: number) {
    if (i < words.length) words[i] = { ...words[i], reviewBefore: true }
    else if (i) words[i - 1] = { ...words[i - 1], reviewAfter: true }
  }
}

function unreliableError() {
  return new Error(
    tr(
      '检测到异常转写，已停止。请指定录音语言或换用其他模型。',
      'Unreliable transcription. Select the recording language or another model and retry.',
    ),
  )
}

function localError(loading: boolean) {
  return new Error(
    loading
      ? tr(
          '无法加载本地识别模型。请检查网络连接后重试，或导入逐词 JSON。媒体未上传。',
          'Could not load the local speech model. Check your connection and retry or import timed JSON. No media was uploaded.',
        )
      : tr(
          '本地转写失败。请尝试较短的录音，或导入逐词 JSON。媒体未上传。',
          'Local transcription failed. Try a shorter recording or import timed JSON. No media was uploaded.',
        ),
  )
}

/** Sequential local inference. Only a bounded mono window enters the worker.
 * Termination also cancels in-flight model downloads or synchronous WASM inference. */
export async function transcribeLocal(source: AudioSource, options: LocalAsrOptions = {}): Promise<Word[]> {
  const start = Date.now()
  const inputs = {
    model: options.model ?? 'tiny',
    language: options.language ?? 'auto',
    duration_s: Math.round(source.duration),
  }
  try {
    const words = await transcribeLocalInner(source, options)
    void traceRun(inputs, 'ok', Date.now() - start, words.length)
    return words
  } catch (err) {
    void traceRun(inputs, options.signal?.aborted ? 'cancelled' : 'error', Date.now() - start)
    throw err
  }
}

async function transcribeLocalInner(source: AudioSource, options: LocalAsrOptions = {}): Promise<Word[]> {
  const { signal, startSeconds = 0, maxSeconds = Infinity, onProgress } = options
  signal?.throwIfAborted()
  const end = Math.min(source.duration, startSeconds + maxSeconds)
  if (!(Number.isFinite(end) && startSeconds >= 0 && startSeconds < end)) throw localError(false)
  if (typeof Worker === 'undefined' || typeof WebAssembly === 'undefined')
    throw new Error(
      tr('请使用支持 WebAssembly 的现代浏览器。', 'Use a modern browser with WebAssembly support.'),
    )

  let worker: Worker | undefined
  let gpu = options.device !== 'cpu'
  const model = options.model ?? 'tiny'
  const spoken = options.language ?? 'auto'
  let detectedLanguage: string | undefined
  const speaker = tr('说话人 1', 'Speaker 1')

  function request(task: Worker, data: AsrRequest) {
    let timer: ReturnType<typeof setTimeout>
    let abort: (() => void) | undefined
    return new Promise<Extract<AsrResponse, { type: 'result' }>>((resolve, reject) => {
      abort = () => reject(signal?.reason)
      const fail = () => reject(localError(data.type === 'load'))
      const resetTimeout = () => {
        clearTimeout(timer)
        timer = setTimeout(fail, gpu ? (data.type === 'load' ? 60000 : 35000) : 300000)
      }
      signal?.throwIfAborted()
      signal?.addEventListener('abort', abort, { once: true })
      task.onmessage = ({ data: msg }: MessageEvent<AsrResponse>) => {
        if (msg.type === 'error') fail()
        else if (msg.type === 'result') resolve(msg)
        else if (msg.type === 'pass') resetTimeout()
        else if (msg.type === 'loading') {
          gpu = msg.device === 'webgpu'
          resetTimeout()
          onProgress?.(modelStatus(model, msg))
        }
      }
      task.onerror = (event) => {
        event.preventDefault()
        fail()
      }
      task.onmessageerror = fail
      resetTimeout()
      // Do not transfer the caller's PCM, which may be needed again after GPU loss.
      task.postMessage(data)
    }).finally(() => {
      clearTimeout(timer)
      if (abort) signal?.removeEventListener('abort', abort)
      task.onmessage = task.onmessageerror = task.onerror = null
    })
  }

  async function load() {
    worker = new Worker(new URL('./localAsr.worker.ts', import.meta.url), { type: 'module' })
    await request(worker, {
      type: 'load',
      base: document.baseURI,
      tryGpu: gpu,
      language: spoken,
      model,
      detectedLanguage,
      fallback: language(),
    })
  }

  try {
    onProgress?.(tr('正在准备本地识别模型…', 'Preparing the local speech model…'))
    // Do not wait for a multi-gigabyte source hash on a 60 s preview.
    const hash = options.mediaHash
    const first = windows(startSeconds, end).next()
    const resumable = typeof hash === 'string' && !first.done && first.value.to < end
    const checkpoint = resumable
      ? await openCheckpoint(hash, spoken, model, startSeconds, end, speaker, signal).catch(() => undefined)
      : undefined
    signal?.throwIfAborted()
    let canSave = !!checkpoint
    const words = checkpoint?.words ?? []
    const from = checkpoint?.from ?? startSeconds
    detectedLanguage = checkpoint?.detectedLanguage
    const resume = from > startSeconds ? tr(` · 从 ${from} 秒继续`, ` · Resumed at ${from} s`) : ''
    // Estimate inference time from completed windows in this run only.
    // Model transfer and work restored from an earlier session are excluded.
    let started = 0
    const pending = Array.from(windows(from, end))
    let partNumber = 0
    const unread = checkpoint?.unread ?? []
    let skipped = checkpoint?.skipped ?? false
    let measuredThrough = from
    let estimatedFinish = 0
    function progress(at: number, elapsed?: number) {
      const device = gpu ? 'WebGPU' : 'CPU (WASM)'
      const step =
        elapsed === undefined
          ? ''
          : tr(
              ' · 第 ' + partNumber + '/' + pending.length + ' 段 · 已用 ' + elapsed + ' 秒',
              ' · Part ' + partNumber + '/' + pending.length + ' · ' + elapsed + ' s elapsed',
            )
      const percent = Math.floor((100 * (at - startSeconds)) / (end - startSeconds))
      const now = performance.now()
      // Estimate speed only from completed audio. A tick during inference
      // counts down to that deadline, then hides a stale estimate.
      if (at > measuredThrough) {
        measuredThrough = at
        estimatedFinish = now + ((now - started) * (end - at)) / (at - from)
      }
      const eta = Math.max(0, Math.ceil((estimatedFinish - now) / 1000))
      const remaining = !eta
        ? ''
        : eta >= 60
          ? tr(' · 还需约 ' + Math.ceil(eta / 60) + ' 分钟', ' · ~' + Math.ceil(eta / 60) + ' min left')
          : tr(' · 还需约 ' + eta + ' 秒', ' · ~' + eta + ' s left')
      const warning = resumable && !canSave ? tr(' · 无法保存转写进度', ' · Resume unavailable') : ''
      onProgress?.(
        tr(`本地转写 · ${device} · ${percent}%`, `Transcribing locally · ${device} · ${percent}%`) +
          step +
          remaining +
          resume +
          warning,
      )
    }
    for (const window of pending) {
      partNumber++
      const peaks = isDownmixed(source)
        ? undefined
        : new Float32Array(Math.ceil((window.end - window.start) * 100) + 1)
      const pcm = await readMono(source, window, signal, peaks)
      const zones = peaks ? quietZones(peaks) : []
      const pause = retryBoundary(zones, window.end - window.start)
      for (;;) {
        signal?.throwIfAborted()
        try {
          if (!worker) await load()
          if (!started) started = performance.now()
          const tick = () => {
            if (!signal?.aborted) progress(window.from, Math.floor((performance.now() - started) / 1000))
          }
          tick()
          const clock = setInterval(tick, 1000)
          let result: Extract<AsrResponse, { type: 'result' }>
          try {
            result = await request(worker!, { type: 'run', pcm, rate: source.sampleRate, pause })
          } finally {
            clearInterval(clock)
          }
          const bad = unreliable(result.chunks) || (!!result.skipped && !result.chunks.length)
          // A fresh CPU worker may still read what the GPU got wrong. After
          // that, leave the voice for review and keep the other windows.
          if (bad && gpu) throw unreliableError()
          const lost: number[] = []
          const part = bad ? [] : alignedWords(result.chunks, window, speaker, gpu ? undefined : lost)
          // Each window answers for its own range. Its neighbors read the overlap.
          const gaps = (bad ? [[0, Infinity]] : (result.unread ?? [])).flatMap(([a, b]): Span[] => {
            const from = Math.max(window.from, window.start + a)
            const to = Math.min(window.to, window.start + b)
            // A single point stands for words whose place is unknown. Resampling
            // can put it a few microseconds after the end.
            if (a === b && Math.abs(from - to) < 0.01) return [[to, to]]
            return to > from ? [[from, to]] : []
          })
          gaps.push(...lost.map((at): Span => [at, at]))
          const nonsense = bad || !!result.skipped || lost.length > 0
          skipped ||= nonsense
          unread.push(...gaps)
          alignPauses(part, zones, window)
          mergeWindow(words, part, window.from)
          // Only accepted windows may influence a fresh worker or a checkpoint.
          if (!bad && result.detectedLanguage) detectedLanguage = result.detectedLanguage
          if (
            checkpoint &&
            canSave &&
            !(await checkpoint.save(window, part, detectedLanguage, gaps, nonsense).catch(() => false))
          ) {
            canSave = false
            progress(window.to)
          }
          break
        } catch (error) {
          signal?.throwIfAborted()
          if (!gpu) throw error
          // A new worker gives WASM a clean runtime even if the GPU device
          // failed during inference. Retry just this window, keeping earlier words.
          worker?.terminate()
          worker = undefined
          gpu = false
          estimatedFinish = 0
          onProgress?.(
            tr('WebGPU 不可用，切换至本地 WASM…', 'WebGPU unavailable. Switching to local WASM…'),
          )
        }
      }
    }
    signal?.throwIfAborted()
    if (skipped && !words.length) {
      // Saved windows would make every retry return this same empty result.
      await checkpoint?.clear(signal).catch(() => false)
      signal?.throwIfAborted()
      throw unreliableError()
    }
    markUnread(words, unread, startSeconds, end)
    if (spoken === 'zh' || (spoken === 'auto' && detectedLanguage === 'zh'))
      await alignRestartCues(words, source, startSeconds, end, signal)
    signal?.throwIfAborted()
    if (checkpoint) {
      if (options.pendingCheckpoints) options.pendingCheckpoints.push(checkpoint.clear)
      else if (!(await checkpoint.clear(signal).catch(() => false))) signal?.throwIfAborted()
    }
    onProgress?.(tr('本地转写 · 100%', 'Transcribed locally · 100%'))
    return words
  } finally {
    worker?.terminate()
  }
}

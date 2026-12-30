import { captionSeparator } from './captionWrap'
import type { Word, Token } from './edl'
import { isDownmixed, type AudioSource } from './source'
import { tr } from './i18n'

export function isCaptionFile(file: File) {
  return /\.(?:srt|vtt)$/i.test(file.name)
}

// With no word alignment, a whole cue is the smallest safe editing unit.
// Keep text inert even if a caption contains HTML, voice or timestamp tags.
export function parseCaptions(input: string, duration: number): Word[] {
  const words: Word[] = []
  function bad(): never {
    throw new Error(
      tr(
        '第 ' + (words.length + 1) + ' 条字幕的内容、顺序或时间与素材不符，请检查 UTF-8 字幕文件。',
        'Invalid or mismatched caption at cue ' +
          (words.length + 1) +
          '. Check UTF-8 text, order and timing.',
      ),
    )
  }
  const clock = (str: string) => {
    const match = /^(?:(\d+):)?([0-5]?\d):([0-5]\d)[,.](\d{1,3})$/.exec(str)
    if (!match) return bad()
    return Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number('0.' + match[4])
  }
  if (!Number.isFinite(duration) || duration <= 0 || input.includes('\uFFFD')) bad()
  const body = input
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim()
  for (const block of body.split(/\n[ \t]*\n+/)) {
    let lines = block.trim().split('\n')
    if (/^(?:NOTE|STYLE|REGION)(?:[ \t]|$)/.test(lines[0]) && !block.includes('-->')) continue
    if (/^WEBVTT(?:[ \t]|$)/.test(lines[0])) {
      const idx = lines.findIndex((l) => l.includes('-->'))
      if (idx < 0) continue
      lines = lines.slice(idx)
    }
    if (!lines[0]?.includes('-->')) lines.shift()
    const timing = /^(\S+)\s+-->\s+(\S+)(?:\s+.*)?$/.exec((lines.shift() ?? '').trim())
    if (!timing) return bad()
    const start = clock(timing[1]),
      end = clock(timing[2])
    const raw = lines
      .map((line, i) => (i ? captionSeparator(lines[i - 1], line) + line : line))
      .join('')
      .trim()
    const voice = /^<v(?:\.[^\s>]*)?\s+([^>]+)>/i.exec(raw)?.[1]?.trim()
    const text = raw
      // Voice, style and karaoke time tags. A bare "3 < 5" is speech.
      .replace(/<\/?(?:[a-z]|\d{2,}:)[^>]*>/gi, '')
      .replace(
        /&(amp|lt|gt|quot|nbsp|#39);/gi,
        (_, code: string) =>
          (({ amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ', '#39': "'" }) as Record<string, string>)[
            code.toLowerCase()
          ],
      )
      .replace(/\s+/g, ' ')
      .trim()
    if (
      !text ||
      raw.includes('-->') ||
      start < (words.at(-1)?.start ?? 0) ||
      start >= end ||
      start >= duration ||
      end > duration + 0.25
    )
      bad()
    // WordCut writes visible [name] prefixes in both subtitle formats.
    // Honor explicit WebVTT voices first and leave sound descriptions intact.
    const prefix = !voice ? /^\[([^\][\n]{1,120})\]\s+(.+)$/u.exec(text) : null
    const tag = prefix?.[1]?.trim()
    const speaker =
      tag &&
      !/^(?:music|applause|laugh(?:ter|s|ing)?|silence|clapping|cheering|noise|inaudible|sighs?|coughs?|sound effects?|音乐|背景音乐|掌声|笑声|欢呼|静音|杂音|音效|听不清)$/iu.test(
        tag,
      )
        ? tag
        : undefined
    words.push({
      start,
      end: Math.min(end, duration),
      text: speaker ? prefix![2] : text,
      speaker: voice || speaker || tr('说话人 1', 'Speaker 1'),
    })
  }
  if (!words.length) bad()
  return words
}

const FRAME = 0.02
const QUIET = 0.000064
/** Pauses to compare with on each side. */
const NEAR = 4
/** A person has to check longer pauses anyway. */
const LONG = 60

/** Power of 20 ms frames without DC, for every channel. Bounded memory. */
async function* framePower(source: AudioSource, [lo, hi]: number[], signal?: AbortSignal) {
  const channels = source.numberOfChannels
  if (!(channels >= 1 && Number.isInteger(channels))) throw new Error('Invalid channels')
  const frame = Math.max(1, Math.round(source.sampleRate * FRAME))
  const step = Math.min(
    2 * source.sampleRate,
    Math.max(frame, Math.floor(1048576 / channels / frame) * frame),
  )
  for (let pos = lo; pos < hi; pos += step) {
    signal?.throwIfAborted()
    const end = Math.min(pos + step, hi)
    const data = await source.read(pos, end, signal)
    signal?.throwIfAborted()
    if (!Array.isArray(data) || data.length !== channels || data.some((channel) => channel.length !== end - pos))
      throw new Error('Short read')
    for (const channel of data) {
      for (let k = 0; k < channel.length; k++) {
        if (!Number.isFinite(channel[k])) throw new Error('Invalid sample')
      }
    }
    for (let i = 0; i + frame <= end - pos; i += frame)
      yield data.map((channel) => {
        let s = 0,
          sq = 0
        for (let j = i; j < i + frame; j++) {
          s += channel[j]
          sq += channel[j] ** 2
        }
        const power = sq / frame - (s / frame) ** 2
        if (!Number.isFinite(power)) throw new Error('Invalid sample')
        return power
      })
  }
}

/** Ignore the edges, which can still belong to the neighboring words. */
function inside(t: Token, source: AudioSource) {
  if (!(source.sampleRate > 0 && Number.isFinite(source.sampleRate))) throw new Error('Invalid sample rate')
  const frame = Math.max(1, Math.round(source.sampleRate * FRAME))
  const margin = Math.min(0.04, (t.end - t.start) * 0.1)
  const lo = Math.max(0, Math.round((t.start + margin) * source.sampleRate))
  const wantHi = Math.round((t.end - margin) * source.sampleRate)
  if (source.length < wantHi || wantHi - lo < frame) throw new Error('Short read')
  return [lo, wantHi]
}

type Measured = { frames: number[][]; levels: number[] }

/** The frames of one pause, and what steady noise stays below in every channel.
 * Noise that varies gets a little more room, but speech has clear gaps between
 * its syllables. */
async function measure(t: Token, source: AudioSource, signal?: AbortSignal): Promise<Measured> {
  const [lo, hi] = inside(t, source)
  const frames: number[][] = []
  const until = Math.min(hi, lo + LONG * source.sampleRate)
  for await (const powers of framePower(source, [lo, until], signal)) frames.push(powers)
  const levels = Array.from({ length: source.numberOfChannels }, (_, c) => {
    const all = frames.map((powers) => powers[c]).sort((a, b) => a - b)
    const at = (part: number) => all[Math.floor(all.length * part)] ?? 0
    return Math.min(3 * at(0.1), 1.8 * at(0.5))
  })
  return { frames, levels }
}

/** Ignore isolated clicks. */
function activity(need: number, quiet: (power: number, channel: number) => boolean) {
  let active = 0
  return (powers: number[]) => {
    active = powers.every(quiet) ? Math.max(0, active - 1) : active + 1
    return active >= need
  }
}

// Examine each channel independently, ignoring the word edges, isolated
// clicks and DC. This flags possible speech; music can trigger a review too.
async function hasActivity(t: Token, source: AudioSource, signal?: AbortSignal) {
  const [lo, hi] = inside(t, source)
  // A single syllable can be shorter than the surrounding silence.
  const heard = activity(3, (power) => power <= QUIET)
  for await (const powers of framePower(source, [lo, hi], signal)) if (heard(powers)) return true
  return false
}

/** A fan or a cheap microphone makes every pause as loud as a quiet voice. A
 * pause is only noise if every channel stays as steady as the quiet moments of
 * this pause and of its neighbors. Anything else is marked. */
function isNoise({ frames, levels }: Measured, near: Measured[]) {
  const limits = levels.map((own, c) => {
    const others = near.map((m) => m.levels[c]).sort((a, b) => a - b)
    const limit = Math.min(own, others[(others.length - 1) >> 1])
    // Close to the volume of speech nobody can tell.
    return limit <= 0.00125 ? Math.max(QUIET, limit) : QUIET
  })
  // Little is left of a short reply above the noise.
  return !frames.some(activity(3, (power, c) => power <= limits[c]))
}

export async function inspectGaps(
  tokens: Token[],
  source: AudioSource,
  signal?: AbortSignal,
): Promise<Token[]> {
  signal?.throwIfAborted()
  const next = tokens.slice()
  const pauses = tokens.flatMap((t, i) => (t.kind === 'pause' && !t.protected ? [i] : []))
  if (!pauses.some((i) => !tokens[i].deleted)) return next
  let opened: AudioSource | undefined
  if (isDownmixed(source)) {
    try {
      opened = source.original?.open()
    } catch {
      opened = undefined
    }
    if (
      !opened ||
      isDownmixed(opened) ||
      opened.numberOfChannels < Math.max(2, source.original?.numberOfChannels ?? 2)
    ) {
      if (opened && opened !== source) opened.dispose?.()
      for (const i of pauses) if (!tokens[i].deleted) next[i] = { ...tokens[i], reviewBefore: true }
      return next
    }
  }
  const reader = opened ?? source
  try {
    const active: number[] = []
    // A decoding failure cannot establish silence.
    const unread = (index: number) => {
      signal?.throwIfAborted()
      next[index] = { ...tokens[index], reviewBefore: true }
    }
    for (const [at, i] of pauses.entries()) {
      if (tokens[i].deleted || tokens[i].audible) continue
      try {
        if (await hasActivity(tokens[i], reader, signal)) active.push(at)
      } catch {
        unread(i)
      }
    }
    // Only a noisy recording needs the second look. It goes forward, too.
    const measured = new Map<number, Measured>()
    for (const at of active) {
      const i = pauses[at]
      const mark = () => (next[i] = { ...tokens[i], reviewBefore: true, audible: true })
      // Without neighbors there is nothing to compare with.
      if (pauses.length < 3 || tokens[i].end - tokens[i].start > LONG) {
        mark()
        continue
      }
      const [from, to] = [Math.max(0, at - NEAR), Math.min(pauses.length - 1, at + NEAR)]
      for (const old of measured.keys()) if (old < from) measured.delete(old)
      try {
        for (let p = from; p <= to; p++)
          if (!measured.has(p)) measured.set(p, await measure(tokens[pauses[p]], reader, signal))
        const near = [...measured].filter(([p]) => p !== at).map(([, m]) => m)
        if (!isNoise(measured.get(at)!, near)) mark()
      } catch {
        unread(i)
      }
    }
    return next
  } finally {
    if (opened && opened !== source) opened.dispose?.()
  }
}

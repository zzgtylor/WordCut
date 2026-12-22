import { captionSeparator } from './captionWrap'
import type { Word, Token } from './edl'
import type { AudioSource } from './source'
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

// Examine each channel independently, ignoring the word edges, isolated
// clicks and DC. This flags possible speech; music can trigger a review too.
async function hasActivity(t: Token, source: AudioSource, signal?: AbortSignal) {
  const rate = source.sampleRate
  const frame = Math.max(1, Math.round(rate * 0.02))
  const margin = Math.min(0.18, (t.end - t.start) * 0.2)
  const lo = Math.max(0, Math.round((t.start + margin) * rate))
  const hi = Math.min(source.length, Math.round((t.end - margin) * rate))
  const need = Math.max(5, Math.min(12, Math.floor(((hi - lo) / frame) * 0.42)))
  let active = 0
  const step = Math.min(
    2 * rate,
    Math.max(frame, Math.floor(1048576 / source.numberOfChannels / frame) * frame),
  )
  for (let pos = lo; pos < hi; pos += step) {
    signal?.throwIfAborted()
    const end = Math.min(pos + step, hi)
    const data = await source.read(pos, end)
    signal?.throwIfAborted()
    if (!data.length || data.some((channel) => channel.length !== end - pos)) throw new Error('Short read')
    for (let i = 0; i + frame <= end - pos; i += frame) {
      const voiced = data.some((channel) => {
        let s = 0,
          sq = 0
        for (let j = i; j < i + frame; j++) {
          s += channel[j]
          sq += channel[j] ** 2
        }
        return sq / frame - (s / frame) ** 2 > 0.000064
      })
      if (voiced && ++active >= need) return true
      if (!voiced) active = Math.max(0, active - 1)
    }
  }
  return false
}

export async function inspectGaps(
  tokens: Token[],
  source: AudioSource,
  signal?: AbortSignal,
): Promise<Token[]> {
  signal?.throwIfAborted()
  const next = tokens.slice()
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.kind !== 'pause' || t.protected || t.deleted || t.audible) continue
    try {
      if (await hasActivity(t, source, signal)) next[i] = { ...t, reviewBefore: true, audible: true }
    } catch {
      signal?.throwIfAborted()
      // A decoding failure cannot establish silence.
      next[i] = { ...t, reviewBefore: true }
    }
  }
  return next
}

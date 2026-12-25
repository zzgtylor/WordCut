// Scoring for Mandarin transcripts. A different way to write the same number
// or punctuation is not a recognition error, so normalize both sides equally.
const digits = '零一二三四五六七八九'
const readDigits = (s: string) => s.replace(/\d/g, (d) => digits[Number(d)])

function readNumber(value: string) {
  if (value.length > 12) return readDigits(value)
  const groups = value.replace(/^0+(?=\d)/, '').match(/\d{1,4}(?=(?:\d{4})*$)/g)!
  let out = ''
  let gap = false
  groups.forEach((group, g) => {
    let part = ''
    let zero = gap || (g > 0 && group[0] === '0')
    for (let i = 0; i < group.length; i++) {
      const d = Number(group[i])
      if (!d) zero = zero || !!(out || part)
      else {
        if (zero && (out || part)) part += '零'
        zero = false
        part += digits[d] + ['', '十', '百', '千'][group.length - 1 - i]
      }
    }
    gap = !part
    if (part) out += part + ['', '万', '亿'][groups.length - 1 - g]
  })
  return (out || '零').replace(/^一十/, '十')
}
const spokenNumber = (s: string) => {
  const [whole, fraction] = s.replaceAll(',', '').split('.')
  return readNumber(whole) + (fraction ? '点' + readDigits(fraction) : '')
}

const smallNumber = (s: string) => {
  let sum = 0
  let digit = 0
  for (const c of s) {
    const unit = { 十: 10, 百: 100, 千: 1000 }[c]
    if (unit) {
      sum += (digit || 1) * unit
      digit = 0
    } else digit = digits.indexOf(c)
  }
  return sum + digit
}
/** 一点五万 is 一万五千. Keep it if the fraction does not end at a whole number. */
const wholeNumber = (text: string, whole: string, fraction: string, unit: string) => {
  const zeros = unit === '亿' ? 8 : 4
  if (fraction.length > zeros) return text
  const tail = [...fraction].map((c) => digits.indexOf(c)).join('')
  return readNumber(smallNumber(whole) + tail.padEnd(zeros, '0'))
}

/** Lowercase text with every number spelled the way it is usually read. */
export function spoken(text: string) {
  // A Chinese comma separates numbers. Only 1,234 groups thousands.
  return text
    .replaceAll('，', '、')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/<[^>]*>/g, '')
    .replace(
      /(\d{1,2}):(\d{2})/g,
      (_, h: string, m: string) =>
        readNumber(h) + '点' + (m === '00' ? '' : (m[0] === '0' ? '零' : '') + readNumber(m)),
    )
    .replace(/(?<!\d)\d{4}(?=\s*年)/g, readDigits)
    .replace(/((?:\d{1,3}(?:,\d{3})+(?!\d)|\d+)(?:\.\d+)?)%/g, (_, n: string) => '百分之' + spokenNumber(n))
    .replace(/(?:\d{1,3}(?:,\d{3})+(?!\d)|\d+)(?:\.\d+)?/g, spokenNumber)
    .replace(/〇/g, '零')
    .replace(/[两兩](?=[百千万亿])/g, '二')
    .replace(/([零一二三四五六七八九十百千]+)点([零一二三四五六七八九]+)([万亿])/g, wholeNumber)
}

/** One unit for each Han character and for each word in another script. */
export const units = (text: string): string[] =>
  spoken(text).match(/\p{Script=Han}|[^\P{L}\p{Script=Han}]+/gu) ?? []

const numeral = /(?:百分之)?[零一二三四五六七八九十百千万亿]+(?:点[零一二三四五六七八九]+[万亿]*)?/gu
/** Numbers with at least two numerals. A single 一 is usually not a quantity. */
export const numbersIn = (text: string) => (spoken(text).match(numeral) ?? []).filter((s) => s.length > 1)
/** Reference numbers without a whole number of the same value in the transcript. */
export function missedNumbers(reference: string, transcript: string) {
  const heard = numbersIn(transcript)
  return numbersIn(reference).filter((n) => {
    const at = heard.indexOf(n)
    if (at >= 0) heard.splice(at, 1)
    return at < 0
  })
}

export type Alignment = { sub: number; del: number; ins: number; n: number; pairs: [string, string][] }
export function align(ref: string[], hyp: string[]) {
  const width = hyp.length + 1
  const cost = new Uint32Array((ref.length + 1) * width)
  for (let j = 0; j < width; j++) cost[j] = j
  for (let i = 1; i <= ref.length; i++) {
    cost[i * width] = i
    for (let j = 1; j < width; j++) {
      const at = i * width + j
      cost[at] = Math.min(
        cost[at - width - 1] + Number(ref[i - 1] !== hyp[j - 1]),
        cost[at - width] + 1,
        cost[at - 1] + 1,
      )
    }
  }
  const result: Alignment = { sub: 0, del: 0, ins: 0, n: ref.length, pairs: [] }
  for (let i = ref.length, j = hyp.length; i || j;) {
    const at = i * width + j
    const same = i && j && ref[i - 1] === hyp[j - 1]
    if (i && j && cost[at] === cost[at - width - 1] + Number(!same)) {
      if (!same) {
        result.sub++
        result.pairs.unshift([ref[i - 1], hyp[j - 1]])
      }
      i--
      j--
    } else if (i && cost[at] === cost[at - width] + 1) {
      result.del++
      result.pairs.unshift([ref[--i], ''])
    } else {
      result.ins++
      result.pairs.unshift(['', hyp[--j]])
    }
  }
  return result
}

type Counts = Pick<Alignment, 'sub' | 'del' | 'ins' | 'n'>
const pooled = (clips: Counts[]) => {
  let errors = 0
  let n = 0
  for (const c of clips) {
    errors += c.sub + c.del + c.ins
    n += c.n
  }
  return errors / n
}
/** Pooled rate with a 95% interval from resampling whole clips. */
export function errorRate(clips: Counts[], rounds = 2000) {
  let seed = 1
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
  const samples = Array.from({ length: rounds }, () =>
    pooled(clips.map(() => clips[Math.floor(random() * clips.length)])),
  ).sort((a, b) => a - b)
  return {
    rate: pooled(clips),
    low: samples[Math.floor(rounds * 0.025)],
    high: samples[Math.floor(rounds * 0.975)],
  }
}

export type Segment = { start: number; end: number; speaker: string; text: string }
/** Join annotated segments up to the next shared silence. */
export function regions(segments: Segment[], silence = 0.5) {
  const out: { start: number; end: number; text: string; overlap: boolean }[] = []
  for (const s of [...segments].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1)
    if (last && s.start - last.end < silence) {
      if (s.start < last.end - 0.05) last.overlap = true
      last.text += s.text
      last.end = Math.max(last.end, s.end)
    } else out.push({ start: s.start, end: s.end, text: s.text, overlap: false })
  }
  return out
}

export type SpeakerTurn = { start: number; end: number; group: number | null }
/** Seconds with one real voice: all of them, those inside a labeled passage and
 * those whose group maps to the right person. */
export function speakerShare(segments: Segment[], turns: SpeakerTurn[]) {
  const people = [...new Set(segments.map((s) => s.speaker))]
  const groups = [...new Set(turns.flatMap((t) => (t.group === null ? [] : [t.group])))]
  const shared = groups.map(() => people.map(() => 0))
  const end = segments.reduce((n, s) => Math.max(n, s.end), 0)
  let all = 0
  let covered = 0
  for (let step = 0; step < end * 10; step++) {
    const at = step / 10 + 0.05
    const active = new Set(segments.filter((s) => s.start <= at && at < s.end).map((s) => s.speaker))
    if (active.size !== 1) continue
    all++
    const group = turns.find((t) => t.start <= at && at < t.end)?.group ?? null
    if (group === null) continue
    covered++
    shared[groups.indexOf(group)][people.indexOf([...active][0])]++
  }
  // Best one-to-one mapping. A group cannot stand for two people.
  const best = (g: number, used: number): number =>
    g === groups.length
      ? 0
      : Math.max(
          best(g + 1, used),
          ...people.map((_, i) => (used & (1 << i) ? 0 : shared[g][i] + best(g + 1, used | (1 << i)))),
        )
  return {
    all: all / 10,
    covered: covered / 10,
    right: best(0, 0) / 10,
    groups: groups.length,
    people: people.length,
  }
}

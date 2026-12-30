const clusters =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : undefined
const wide =
  /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Extended_Pictographic}\p{Regional_Indicator}\u3000-\u303f\uff01-\uff60\u20e3]/u
const closing = /^[\p{Pe}\p{Pf}，。、：；！？…,.!?;:%]/u
const opening = /[\p{Ps}\p{Pi}]$/u
const word = /^[\p{L}\p{N}\p{M}'’_-]/u
const together = (a: string, b: string) => !wide.test(a) && !wide.test(b) && word.test(a) && word.test(b)
function* glyphs(line: string) {
  if (/^[\x20-\x7e]*$/.test(line)) yield* line
  else if (clusters) for (const { segment } of clusters.segment(line)) yield segment
  else yield line // Keep an unbreakable line on engines without Unicode segmentation.
}

/** Display columns, not UTF-16 units. An emoji sequence occupies one wide cell. */
export function captionColumns(value: string) {
  let width = 0
  for (const g of glyphs(value)) width += wide.test(g) ? 2 : 1
  return width
}

/** Prefer a word boundary. Only split a long word when it cannot fit by itself. */
export function linesForCaption(text: string, width: number, measure: (s: string) => number) {
  const result: string[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    if (measure(line) <= width) {
      result.push(line.trim())
      continue
    }
    const current: string[] = []
    let overhang = false
    for (const glyph of glyphs(line.trim())) {
      if (!current.length && !glyph.trim()) continue
      current.push(glyph)
      while (current.length > 1 && measure(current.join('').trimEnd()) > width) {
        let cut = current.length - 1
        let fallback = 0
        for (; cut > 0; cut--) {
          const a = current[cut - 1],
            b = current[cut]
          if (closing.test(b) || opening.test(a)) continue
          fallback ||= cut
          if (!together(a, b)) break
        }
        cut ||= fallback
        // Prefer a small overhang to an orphaned closing mark or broken grapheme.
        if (!cut && !overhang) {
          overhang = true
          break
        }
        cut ||= current.length - 1
        overhang = false
        const part = current.splice(0, cut).join('').trim()
        if (part) result.push(part)
        while (current.length && !current[0].trim()) current.shift()
      }
    }
    const last = current.join('').trim()
    if (last) result.push(last)
  }
  return result
}

// File line breaks are part of the interchange format. Preserve a space
// between Latin words and concatenate adjacent CJK clusters on reimport.
const endsWide = new RegExp(wide.source + '[\\p{M}\\p{Emoji_Modifier}]*$', 'u')
const beginsWide = new RegExp('^' + wide.source, 'u')
export function captionSeparator(left: string, right: string) {
  return endsWide.test(left) && beginsWide.test(right) ? '' : ' '
}

/** Screen text may hard-wrap at a grapheme. Do not hard-wrap a URL or long
 * identifier in a file when the reader would infer an extra space. */
export function wrapSubtitle(text: string) {
  const lines = linesForCaption(text, 42, captionColumns)
  let result = lines[0] ?? ''
  let cursor = result.length
  for (let i = 1; i < lines.length; i++) {
    const hadSpace = text[cursor] === ' '
    const inferred = captionSeparator(lines[i - 1], lines[i])
    if (hadSpace) {
      result += (inferred ? '' : ' ') + '\n'
      cursor++
    } else if (!inferred) result += '\n'
    result += lines[i]
    cursor += lines[i].length
  }
  return result
}

export function cleanCaptionText(s: string) {
  // Remove invalid XML characters and prevent a forged extra cue via newlines.
  return s
    .replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
}

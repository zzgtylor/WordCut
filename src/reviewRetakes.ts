import type { Suggestion } from './ai'
import { needsGapReview, TIME_EPSILON, type Token } from './edl'
import { tr } from './i18n'

// A speaker can change the entire sentence after a repair cue. In this case
// we can locate the cue, but cannot infer which earlier facts to discard.
const cueStart = /^[哎诶誒欸唉呃哦嗯等不抱对對说說刚剛我那这這口卡打停念]/u
// Require both an interruption and a restart. An apology or a request
// to repeat something is meaningful speech on its own.
const interruption =
  /^[哎诶誒欸唉呃哦嗯]?(?:卡一下|打住|停一下|等(?:等|一?下|一等|一?[会會][儿兒]?)|(?:不[对對]){1,2}|抱歉|[对對]不起|不好意思|我?(?:[刚剛][才刚剛]我?)?(?:[这這那]一?句)?(?:[说說][错錯岔反]|念[错錯]|口[误誤])了)[啊呀]?/u
const restart =
  /^(?:[让讓]?我|咱[们們])?(?:再?重(?:新)?[说說講讲錄录来來]|[从從][头頭]再?[说說讲講])(?:一遍|一次|一下)$/u
function isRestart(lead: string, rest: string, stopped: boolean) {
  if (restart.test(rest)) return true
  if (/(?:不[对對]|[说說][错錯]了|口[误誤]了)/u.test(lead))
    return (
      /^(?:我)?(?:重(?:新)?[来來][过過]|再[来來]一[遍次])$/u.test(rest) ||
      /^(?:[让讓]?我)再[说說讲講](?:一遍|一次)$/u.test(rest) ||
      (stopped && /^(?:[让讓]?我)?重(?:新)?[来來说說讲講录錄]$/u.test(rest))
    )
  return stopped && /^[让讓]?我重(?:新)?[说說录錄讲講]$/u.test(rest)
}
const joinedSubject = /^([我你他她])(?:[觉覺]得|[认認][为為]|打算|希望|想|[准準][备備]|知道)/u
const speech = /[\p{L}\p{N}]/u
const negativeStart = /^[不未勿没沒别別無无非莫甭禁唔]/u
const pronoun = /^(?:我|你|他|她|I)$/u
const stop = /[。．.…⋯]$/u
const sentenceBoundary = /[\p{Sentence_Terminal};；…⋯\r\n]/u
export const restartContext =
  /(?:[说說讲講读讀写寫问問叫讓让]|例如|比如|不是|不要|[没沒]有?|不能|[别別])[哎诶誒欸唉呃哦嗯]?我?(?:[刚剛][才刚剛]我?)?(?:[这這那]一?句)?$/u

// Only grammatical openings. Ordinary reduplication (看看, 慢慢, 妈妈),
// repeated numbers, emphasis and negation should not become retakes.
const shortOpening =
  /^(?:因[为為]|所以|如果|然[后後]|但是|其[实實]|[现現]在|[当當][时時]|而且|[虽雖]然|[还還]有|[已曾][经經]|以前|只有|可能|[应應][该該]|或者|[这這]些|[我你他她它咱][们們]|[我你他她它](?:就|也|[觉覺]得?|[认認][为為]))$/u
const incompleteWord =
  /^(?:因[为為]|如果|所以|然[后後]|但是|其[实實]|[现現]在|[当當][时時]|[这這](?:些|[个個])|[虽雖]然|已[经經]|或者|可能|比[较較])/u
const clauseLead =
  /(?:但是|可是|其[实實]|如果|因[为為]|所以|然[后後]|就是|[觉覺]得|[认認][为為]|[当當][时時]|[现現]在|的[话話]|[后後][来來]|[时時]候|今天|那|[，,])$/u

type Review = Suggestion & { preserve?: [number, number]; takeStart?: number }

/** Only return spans that can be removed at real word timestamps. These are
 * ambiguous suggestions: a user must select each one, even after a rescan. */
export function reviewRetakes(tokens: readonly Token[], quoted: Uint8Array) {
  const found: Review[] = []
  const clean = (i: number) => {
    const t = tokens[i]
    return (
      t &&
      !quoted[i] &&
      t.kind === 'word' &&
      !t.mediaOnly &&
      !t.protected &&
      !t.deleted &&
      !t.breakBefore &&
      !t.reviewBefore &&
      !t.trim &&
      !t.waveCut &&
      t.keep === undefined &&
      t.text.length <= 100 &&
      t.end > t.start
    )
  }
  const follows = (i: number, max: number) =>
    clean(i) &&
    tokens[i].speaker === tokens[i - 1].speaker &&
    tokens[i].start >= tokens[i - 1].end - 1e-6 &&
    tokens[i].start - tokens[i - 1].end <= max + TIME_EPSILON
  const untouchedGap = (index: number, speaker: string) => {
    const gap = tokens[index]
    return (
      !quoted[index] &&
      !gap.deleted &&
      !gap.protected &&
      !gap.breakBefore &&
      !gap.trim &&
      !gap.waveCut &&
      !gap.mediaOnly &&
      gap.keep === undefined &&
      !needsGapReview(gap) &&
      gap.speaker === speaker
    )
  }
  // tokenize() inserts a pause for gaps over 400 ms. Look through at most
  // one short, unedited gap, measuring the whole interval between words.
  const adjacent = (index: number, step: -1 | 1) => {
    let j = index + step
    const gap = tokens[j]
    if (gap?.kind === 'pause') {
      if (!untouchedGap(j, tokens[index].speaker)) return -1
      j += step
    }
    if (!clean(j) || tokens[j].speaker !== tokens[index].speaker) return -1
    const duration = step === 1 ? tokens[j].start - tokens[index].end : tokens[index].start - tokens[j].end
    return duration >= -1e-6 && duration <= 0.75 + TIME_EPSILON ? j : -1
  }
  // Offer a wider choice only when both takes begin the same way, at a
  // sentence boundary. Never infer a wider cut across an edit or a pause.
  const sameOpening = (cue: number, end: number, replacement: number) => {
    if (replacement !== end + 1 || cue === 0) return
    let first = cue - 1
    while (first > 0 && !sentenceBoundary.test(tokens[first - 1].text.trimEnd().slice(-1))) {
      if (cue - first > 60 || !follows(first, 0.4)) return
      first--
    }
    if (!clean(first) || tokens[end].end - tokens[first].start > 10 || end - first > 120) return
    let before = ''
    for (let i = first; i <= end; i++) {
      if (i > first && !follows(i, 0.4)) return
      if (i < cue) before += tokens[i].text
    }
    if (
      sentenceBoundary.test(before) ||
      /[：“”「」『』"'\p{N}不没沒未否无無别別勿非甭禁莫]|(?:星期|礼拜|禮拜|[周週]|[一二三四五六七八九十百千万萬亿億两兩零〇]+[年月日元点點号號])/u.test(
        before,
      )
    )
      return
    const head = /^\p{Script=Han}{5,}/u.exec(before.replace(/\s+/gu, ''))?.[0]
    if (!head) return
    const prefix = head.slice(0, Math.min(head.length, 8))
    let after = ''
    for (let i = replacement; i < tokens.length && i < replacement + 12; i++) {
      if (!follows(i, 0.4)) return
      after += tokens[i].text.replace(/\s+/gu, '')
      if (after.length >= prefix.length) {
        if (after.startsWith(prefix))
          return { takeStart: first, preserve: [replacement, i] as [number, number] }
        return
      }
      if (!prefix.startsWith(after)) return
    }
  }
  // Compare up to four characters of a timed false start with the next
  // words. Only the second copy may share a timestamp with the continuation.
  const shortRestart = (start: number) => {
    if (!/^\p{Script=Han}{1,4}[,，]?$/u.test(tokens[start].text.trim())) return
    let before = ''
    for (let j = start - 1; j >= 0 && j >= start - 5; j--) {
      if (!clean(j) || !follows(j + 1, 0.35) || stop.test(tokens[j].text)) break
      before = tokens[j].text.trim() + before
    }
    if (restartContext.test(before.replace(/[,，:：]/gu, '')) || /[问問:：]$/u.test(before)) return
    let fragment = ''
    for (let end = start; end < start + 4; end++) {
      if (end > start && (!follows(end, 0.35) || /[,，]$/u.test(tokens[end - 1].text))) break
      const word = tokens[end].text.trim()
      if (!/^\p{Script=Han}{1,4}[,，]?$/u.test(word)) break
      fragment += word.replace(/[,，]$/u, '')
      const n = fragment.length
      if (n > 4 || tokens[end].end - tokens[start].start > n * 0.46 + TIME_EPSILON) break
      if (n > 1 && !shortOpening.test(fragment)) continue
      if (before.replace(/[,，]$/u, '').endsWith(fragment)) continue
      // A brief quiet hesitation can separate two complete openings.
      // Never include it in either proposed cut, or bridge it for one syllable.
      const second = adjacent(end, 1)
      if (second < 0 || (n === 1 && (second !== end + 1 || !follows(second, 0.35)))) continue
      let next = '',
        last = second
      for (let k = second; next.length <= 2 * n && (k === second || follows(k, 0.35)); k++) {
        const part = tokens[k].text.trim()
        if (!part) break
        if (next.length < n) last = k
        next += part
        if (!fragment.startsWith(next) && !next.startsWith(fragment)) break
      }
      if (!next.startsWith(fragment) || /[!?！？]/u.test(next)) continue
      const rest = next.slice(n)
      if (!/^\p{Script=Han}/u.test(rest) || negativeStart.test(rest) || rest.startsWith(fragment)) continue
      if (n === 1) {
        const subject =
          /^[我你他她它]$/u.test(fragment) && clauseLead.test(before) && !/^[们們的]/u.test(rest)
        const functionWord = /^[就也]$/u.test(fragment) && !/[成迁遷造讲講将將铸鑄]/u.test(before)
        if (
          !subject &&
          !functionWord &&
          !(incompleteWord.test(next) && (!before || clauseLead.test(before)))
        )
          continue
      }
      return { end, second, last }
    }
  }
  for (let i = 0; i < tokens.length; i++) {
    if (!clean(i)) continue
    const t = tokens[i],
      prev = tokens[i - 1],
      word = t.text.trim()
    // A pause belongs to the preceding sentence. Look behind one intact,
    // quiet gap only for context, never between the two repeated words.
    const sentenceStart =
      prev?.kind === 'pause'
        ? untouchedGap(i - 1, tokens[i - 2]?.speaker ?? t.speaker) &&
          (i === 1 || (clean(i - 2) && (prev.speaker !== t.speaker || stop.test(tokens[i - 2].text))))
        : !prev || prev.speaker !== t.speaker || stop.test(prev.text)
    if (
      pronoun.test(word) &&
      sentenceStart &&
      t.end - t.start <= 0.45 + TIME_EPSILON &&
      follows(i + 1, 0.35) &&
      tokens[i + 1].text.trim() === word &&
      tokens[i + 1].end - tokens[i + 1].start <= 0.45 + TIME_EPSILON &&
      follows(i + 2, 0.45)
    ) {
      const next = tokens[i + 2].text.trim()
      if (speech.test(next) && !pronoun.test(next) && !/^[?!！？]/u.test(next) && !next.startsWith(word)) {
        found.push({
          start: i + 1,
          end: i + 1,
          preserve: [i, i],
          reviewFirst: true,
          reason: tr(
            '开头的代词可能说了两次。请试听，确认是否删去第二次。',
            'A repeated subject may be a stutter. Listen before removing the second one.',
          ),
        })
      }
    }
    // A recognizer may attach the second subject to a whole clause. Only
    // the first, separately timed pronoun can be offered for removal.
    if (
      /^[我你他她][,，]?$/.test(word) &&
      sentenceStart &&
      t.end - t.start <= 0.45 + TIME_EPSILON &&
      follows(i + 1, 0.35)
    ) {
      const second = tokens[i + 1].text.trim()
      if (
        joinedSubject.exec(second)?.[1] === word[0] &&
        !/[!?！？]/.test(second) &&
        !tokens[i + 2]?.text.trim().startsWith(second)
      ) {
        found.push({
          start: i,
          end: i,
          preserve: [i + 1, i + 1],
          reviewFirst: true,
          reason: tr(
            '开头的代词可能重复。请试听单独的第一个词，保留后面完整的句子。',
            'The sentence may start twice. Check the isolated first word and keep the full clause.',
          ),
        })
      }
    }
    const short = shortRestart(i)
    if (short) {
      found.push({
        start: i,
        end: short.end,
        preserve: [short.second, short.last],
        reviewFirst: true,
        reason: tr(
          '短语连续起了两次头。请试听，确认是否保留后一遍。',
          'A short phrase starts twice. Listen before keeping the second take.',
        ),
      })
      i = short.last
      continue
    }
    if (!cueStart.test(word)) continue
    const previous = adjacent(i, -1)
    const before = tokens[previous]
    if (!before || !speech.test(before.text) || /[!?！？]$/u.test(before.text)) continue
    // ASR may split 没有 or the start of 我说错了. Check the preceding
    // phrase so a blocked quotation cannot match again one token later.
    let lead = before.text
    let k = previous
    for (let n = 0; n < 8 && lead.length < 18; n++) {
      k = adjacent(k, -1)
      if (k < 0) break
      lead = tokens[k].text + lead
    }
    const otherSpeaker = /[他她你您它](?:[刚剛][才刚剛])?(?:[这這那]一?句)?$/u.test(lead)
    if (restartContext.test(lead.replace(/[\s,，：:。．.…⋯]/gu, ''))) continue
    let key = ''
    for (let j = i; j < Math.min(i + 22, tokens.length);) {
      const cur = tokens[j]
      if (cur.end - t.start > 7 + TIME_EPSILON || /[?!！？:：]/u.test(cur.text)) break
      key += cur.text.replace(/[\s，,。．.…⋯、]/gu, '')
      if (key.length > 19) break
      const next = adjacent(j, 1)
      if (next < 0) break
      const opening = interruption.exec(key)?.[0]
      if (
        opening &&
        !(otherSpeaker && /口[误誤]了/u.test(opening) && !opening.includes('我')) &&
        isRestart(opening, key.slice(opening.length), stop.test(cur.text)) &&
        speech.test(tokens[next].text) &&
        !/^[!?！？]/u.test(tokens[next].text)
      ) {
        found.push({
          start: i,
          end: j,
          ...sameOpening(i, j, next),
          reviewFirst: true,
          reason: tr(
            '只标记重录提示，保留前面的信息。请先试听。',
            'Only the restart cue is marked. Listen first and keep the earlier details.',
          ),
        })
        i = j
        break
      }
      if ((stop.test(cur.text) && opening !== key) || tokens[next].start - cur.end > 0.55 + TIME_EPSILON)
        break
      j = next
    }
  }
  return found
}

// A second, explicitly requested list. Ambiguous repetitions must not
// become automatic cuts in the normal detector or Quick edits.
// Match only complete, separately timed copies, even when their ASR word
// boundaries differ. Never invent a cut point inside a word.
const single = /^[我你他她它咱就在这這那是有还還会會也都要为為]$/u
// An isolated start of a function word can repeat without the whole word
// repeating. Require the completion too, so 反反复复 stays intact.
const lexicalWords = (() => {
  if (typeof Intl.Segmenter !== 'function') return null
  const words = new Intl.Segmenter('zh-Hans', { granularity: 'word' })
  return typeof words.segment('').containing === 'function' ? words : null
})()
// These particles need a grammatical continuation: neither a bare
// doubled character nor a repeated verb (看看, 走走) is enough.
const particleContinuations: Record<string, RegExp> = {
  又: /^(?:[开開]始|重新|回到|[发發][现現]|[变變]成|比[较較]|出[现現]|想起|[会會把要是有在能去来來])/u,
  被: /^(?:[选選]中|要求|安排|邀请|邀請|通知|重新|[称稱][作為为]|[发發][现現]|[认認][为為]|[这這那他她人])/u,
  把: /^[这這那它他她]/u,
  才: /^(?:知道|[发發][现現]|[开開]始|[准準][备備]|明白|看到)/u,
  所: /^(?:知道|[说說做想需提指謂谓])/u,
  像: /^(?:[现現]在|[我你他她][们們]|[这這那][样樣])/u,
  给: /^[我你他她它][们們]?\p{Script=Han}/u,
  給: /^[我你他她它][们們]?\p{Script=Han}/u,
}
const clipped =
  /^(?:所[以有]|自[己身]|每[个個次天年周月]|反正|另外|特[别別]|[当當][然时時初]|可[能以]|只[有是要]|[虽雖]然|[应應][该該]|其[实實]|[现現]在|[然以][后後]|比[较較]|因[为為]|如果|而且|包括|或[者是]|[总總]之)/u
const protectedText = /[不勿未没沒别別無无非莫甭禁唔零〇一二三四五六七八九十百千万萬亿億两兩]/u
// In the optional list both takes read the same, so keeping either one preserves
// a negation inside a longer phrase. Real numbers, and the short forms people
// repeat on purpose (没有没有, 一个一个), still never become suggestions.
const number = /[零〇一二三四五六七八九十百千万萬亿億两兩]/u
const notCounted = /[周期第]一|一(?:些|般|直|[样樣]|起|定)|[有是]一[个個]/gu
function safeToRepeat(text: string) {
  const rest = text.replace(notCounted, (s) => (/^[周期第]/u.test(s) ? s : ''))
  if (!protectedText.test(rest)) return true
  return !number.test(rest) && text.length >= 3
}
const deliberate =
  /^(?:非常|特别|特別|真的|小心|注意|加油|再[见見]|[谢謝][谢謝]|[对對]的|[可真]好|太好|[请請]停|停下|快点|快點|[赶趕][紧緊]|重要|[很更最].*)$/u
const recent = /^最[近後后終终初]/u

// A repeated verb can be an invitation to do something briefly (读读书).
// Segmenters can also split nouns at common suffixes (办公 | 室). In either
// case a repeated character alone is too weak a reason to propose a cut.
const commonDoubling =
  /[好很最太多慢快真小大对對老少高低常特单單仅僅等看想听聽说說试試读讀写寫爬弹彈遛开開摆擺游遊帮幫握讲講填浇澆扫掃理吃喝玩走跑下敲见見唱跳练練找坐聊逛买買卖賣问問做打放洗画畫学學拉拿换換摸散转轉]/u
// An apparent restart can straddle a name and the following word, as in
// 李强 | 强调. Check the local clause even when a timestamp spans sentences.
const commonSurname =
  /^[李王张張刘劉陈陳赵趙黄黃周吴吳徐孙孫胡朱高林何郭马馬罗羅梁宋郑鄭谢謝韩韓唐冯馮于董萧蕭程曹袁邓鄧许許傅沈曾彭吕呂苏蘇卢盧蔡蒋蔣贾賈丁魏薛叶葉余潘杜戴夏钟鍾汪田任姜范方石姚谭譚金陆陸文]$/u
const nounEnding = /[室章馆館店厅廳屋厂廠校站型院园園区區路市县縣村镇鎮场場门門局所]/u
const digitEnd = /[零〇一二三四五六七八九十百千万萬亿億两兩壹贰貳叁參肆伍陆陸柒捌玖拾佰仟\p{N}]$/u

// In 经 | 经 | 济 the second 经 starts a word. In 请 | 看 | 看 | 电影
// both 看 can be intentional. Ask for review only when the same word starts
// at the second syllable and survives removing the first one.
function repeatsWordStart(before: string, syllable: string, after: string) {
  if (
    !lexicalWords ||
    /(?:^|[，,。．.？?！!；;：:])\p{Script=Han}$/u.test(before) ||
    /[这這那每哪]$/u.test(before) ||
    !/^\p{Script=Han}/u.test(after) ||
    after[0] === after[1] ||
    commonDoubling.test(syllable) ||
    (before.length > 0 && nounEnding.test(syllable))
  )
    return false
  const pair = syllable + syllable
  if (lexicalWords.segment(pair).containing(0)?.segment === pair) return false
  const pos = before.length
  const original = lexicalWords.segment(before + pair + after)
  if (original.containing(pos)?.segment !== syllable) return false
  if (pos && commonSurname.test(original.containing(pos - 1)?.segment ?? '')) return false
  const word = original.containing(pos + 1)?.segment
  if (!word || !/^\p{Script=Han}{2,4}$/u.test(word) || protectedText.test(word)) return false
  const remaining = lexicalWords.segment(before + syllable + after).containing(pos)
  return remaining?.index === pos && remaining.segment === word
}

type Pair = {
  first: number
  end: number
  /** Start of the other take. A hesitation between the two belongs to neither. */
  second: number
  last: number
  width: number
  onlyFirst?: boolean
}
const hesitation = /^(?:[嗯啊呃额額哦唉哎]{1,2}[,，]?|[,，、])$/u

export function moreChinesePairs(tokens: readonly Token[], blocked: (i: number) => boolean, wide = false) {
  const pairs: Pair[] = []
  // Do not bridge punctuation, edited gaps or uncertain time boundaries.
  const terminal = (i: number) => wide && /[。.]$/u.test(tokens[i].text.trim())
  const parts = tokens.map((t, i) => {
    if (
      blocked(i) ||
      t.kind !== 'word' ||
      t.protected ||
      t.mediaOnly ||
      t.deleted ||
      t.breakBefore ||
      t.keep !== undefined ||
      t.reviewBefore ||
      t.trim ||
      t.waveCut ||
      t.text.length > 9
    )
      return ''
    const text = t.text.trim().replace(terminal(i) ? /[。.]$/u : /[,，]$/u, '')
    return /^\p{Script=Han}{1,8}$/u.test(text) &&
      t.end > t.start &&
      t.end - t.start <= 0.48 * text.length + TIME_EPSILON
      ? text
      : ''
  })
  const follows = (i: number) => {
    const prev = tokens[i - 1],
      t = tokens[i]
    return (
      t &&
      !t.breakBefore &&
      t.kind === 'word' &&
      !t.deleted &&
      !t.mediaOnly &&
      !t.protected &&
      !t.reviewBefore &&
      prev.speaker === t.speaker &&
      t.start >= prev.end - 1e-6 &&
      t.start - prev.end <= 0.35 + TIME_EPSILON
    )
  }
  function nearby(i: number, step: 1 | -1) {
    let text = ''
    while (text.length < 8 && (step === 1 ? follows(i + 1) : i > 0 && follows(i))) {
      i += step
      const part = tokens[i].text.trim()
      text = step === 1 ? text + part : part + text
      if (/[。！？.!?，,]/u.test(part)) break
    }
    return text
  }
  // The optional list can look past a comma, a hesitation or a short quiet
  // pause between two takes. None of these is part of either proposed cut,
  // so each can keep its own filler or pause row.
  function otherStart(end: number, width: number) {
    const next = end + 1
    if (parts[next] && follows(next) && !(wide && hesitation.test(tokens[next].text.trim()))) return next
    if (!wide) return -1
    let spoken = false
    for (let i = next; i < Math.min(next + 4, tokens.length); i++) {
      const t = tokens[i]
      if (
        t.speaker !== tokens[end].speaker ||
        t.start < tokens[i - 1].end - 1e-6 ||
        t.end - tokens[end].end > 1.8 ||
        t.protected ||
        t.mediaOnly ||
        t.deleted ||
        t.breakBefore ||
        t.reviewBefore ||
        t.keep !== undefined ||
        t.trim ||
        t.waveCut
      )
        return -1
      if (t.kind === 'pause') {
        if (needsGapReview(t) || t.end - t.start > 0.75 + TIME_EPSILON) return -1
      } else if (hesitation.test(t.text.trim())) spoken = true
      // One syllable on both sides of a silence is too often a real answer.
      else return parts[i] && (spoken || width > 1) ? i : -1
    }
    return -1
  }
  // A run of clipped subjects can lead into one intact sentence. The
  // second take is not interchangeable when its timestamp also contains
  // the predicate. Reserve it from overlapping automatic suggestions.
  function firstOnly(i: number) {
    const subject = parts[i][0]
    if (!/^[我你他她它咱]$/u.test(subject)) return
    if (i) {
      const prev = tokens[i - 1]
      if (
        !follows(i) ||
        blocked(i - 1) ||
        prev.protected ||
        prev.deleted ||
        !/[，,。.]$/u.test(prev.text.trim()) ||
        restartContext.test(nearby(i, -1).replace(/[,，.。]/gu, ''))
      )
        return
    }
    let opening = ''
    for (let j = i; j < i + 4 && parts[j] && (j === i || follows(j)); j++) {
      if (terminal(j)) break // A sentence that ends here is already complete.
      opening += parts[j]
      const run = opening.length >= 2 && opening === subject.repeat(opening.length)
      const restart =
        /^[我你他她咱][们們]?(?:本[来來]|原本|打算|[准準][备備]|[计計][划劃]|希望|[决決]定|[发發][现現]|[觉覺]得|知道|[记記]得)$/u.test(
          opening,
        )
      // A single clipped pronoun can precede a joined timestamp such
      // as 我 | 我当时… . Never offer the joined take as an alternative.
      const joined =
        opening === subject &&
        tokens[j + 1]?.text.trim().startsWith(subject) &&
        tokens[j + 1].text.trim().length > 1
      if (!run && !restart && !joined) continue
      const lead = run ? subject : opening
      let phrase = '',
        last = j
      for (let k = j + 1; k <= j + 10 && follows(k) && phrase.length < 14; k++) {
        const t = tokens[k]
        if (
          blocked(k) ||
          !(t.end > t.start) ||
          t.waveCut ||
          t.trim ||
          t.keep !== undefined ||
          t.text.length > 80 ||
          /[?!！？“”「」:：]/u.test(t.text)
        )
          return
        if (phrase.length < lead.length) last = k
        phrase += t.text.trim()
        if (/[，,。．.；;]/u.test(t.text)) break
      }
      if (!phrase.startsWith(lead)) continue
      const tail = phrase.slice(lead.length)
      if (
        joined &&
        (!/^(?:[当當][时時]|[现現]在|之前|以前|已[经經]|本[来來]|原本|[刚剛]才)\p{Script=Han}/u.test(
          tail,
        ) ||
          /[不未勿没沒别別無无非莫甭禁唔]/u.test(tail) ||
          tail.slice(2).startsWith(phrase.slice(0, 3)))
      )
        continue
      if (
        !/^\p{Script=Han}/u.test(tail) ||
        tail.startsWith(lead) ||
        negativeStart.test(tail) ||
        /[吗嗎呢吧]/u.test(tail.slice(0, 10))
      )
        continue
      if (
        run &&
        !/^(?:当[时時]|當時|[记記]得|喜[歡欢]|就[是要想]|其[实實]|原本|本[来來]|[觉覺]得|[认認][为為]|[计計][划劃]|以前|[现現]在|[经經]常|知道|希望|[准準][备備]|打算|[还還]是|[发發][现現]|比[较較]|之前|已[经經]|有[个個])/u.test(
          tail,
        )
      )
        continue
      if (
        !run &&
        tokens
          .slice(j + 1, last + 1)
          .map((t) => t.text.trim())
          .join('') === lead
      )
        continue
      pairs.push({ first: i, end: j, second: j + 1, last, width: opening.length, onlyFirst: true })
      return
    }
  }
  const comma = (i: number) => /[,，]$/u.test(tokens[i].text.trim())
  for (let i = 0; i < parts.length - 1; i++) {
    if (!parts[i] || terminal(i)) continue
    firstOnly(i)
    let text = ''
    for (let j = i; parts[j] && (j === i || (!comma(j - 1) && follows(j))); j++) {
      if (terminal(j)) break
      text += parts[j]
      if (text.length > 8 || (!wide && protectedText.test(text))) break
      if (wide && !safeToRepeat(text)) continue
      const from = otherStart(j, text.length)
      if (from < 0 || comma(from) || parts[from][0] !== text[0]) continue
      if (
        text.length > 1 &&
        (/^(.+)\1+$/u.test(text) || (deliberate.test(text) && !(wide && recent.test(text))))
      )
        continue
      let second = parts[from],
        last = from
      while (
        second.length < text.length &&
        !terminal(last) &&
        parts[last + 1] &&
        !comma(last + 1) &&
        follows(last + 1)
      ) {
        second += parts[++last]
      }
      if (second !== text) continue
      const before = nearby(i, -1).replace(/[,，]$/u, '')
      const after = nearby(last, 1)
      // A sentence-final repeat lacks a following word. Require a lead-in
      // and two complete copies. Never offer the closing punctuation as
      // the alternate cut or join a repeat across a sentence boundary.
      const ends =
        terminal(last) ||
        last === tokens.length - 1 ||
        (follows(last + 1) && !blocked(last + 1) && /^[。.]$/u.test(tokens[last + 1].text.trim()))
      const finalPair =
        wide &&
        ends &&
        text.length >= 2 &&
        !protectedText.test(text) &&
        i > 0 &&
        follows(i) &&
        !blocked(i - 1) &&
        /\p{Script=Han}$/u.test(before) &&
        !/[。.]$/u.test(tokens[i - 1].text.trim()) &&
        !/^(?:各位|大家|一定|朋友|再来|再來)$/u.test(text)
      if (terminal(last) && !finalPair) continue
      if (text.length === 1 && !single.test(text)) {
        const next = tokens[last + 1]
        if (
          !next ||
          next.trim ||
          next.waveCut ||
          next.keep !== undefined ||
          blocked(last + 1) ||
          before.length > 64 ||
          after.length > 64 ||
          digitEnd.test(before)
        )
          continue
        const particle = Object.hasOwn(particleContinuations, text)
          ? particleContinuations[text].exec(after)
          : null
        if (particle) {
          // 给 can belong to the previous word (自给, 补给, 交给).
          if (/[给給]/u.test(text) && /[自供补補交留送还還付分移转轉]/u.test(before.slice(-1))) continue
          if (
            /[吗嗎呢吧不未勿没沒别別無无非莫甭禁唔]/u.test(after) ||
            (text === '又' && after.includes('又'))
          )
            continue
          // A two-character cue may span two ASR timestamps. Both must
          // be usable; an edited or locked suffix is not evidence.
          let n = 0
          for (let k = last + 1; n < particle[0].length && follows(k); k++) {
            const t = tokens[k]
            if (blocked(k) || t.trim || t.waveCut || t.keep !== undefined || !(t.end > t.start)) break
            n += t.text.trim().length
          }
          if (n < particle[0].length) continue
        } else if (!clipped.test(text + after) && !repeatsWordStart(before, text, after)) continue
        // Some segmenters join 我把 and 我又. A stand-alone subject
        // is already a boundary, unlike the end of a noun (人才, 棉被).
        const subjectBoundary = particle && /^[我你他她它咱][们們]?$/u.test(before)
        if (
          before &&
          !subjectBoundary &&
          lexicalWords?.segment(before + text).containing(before.length)?.index !== before.length
        )
          continue
      }
      if (
        (!finalPair && !/^\p{Script=Han}/u.test(after)) ||
        (negativeStart.test(after) && !(text === '特' && /^[别別]/u.test(after))) ||
        /[!?！？]/u.test(after) ||
        after.startsWith(text) ||
        before.endsWith(text) ||
        restartContext.test(before) ||
        /[问問:：不未勿没沒别別無无非莫甭禁唔“‘「『«"'＂＇]$/u.test(before) ||
        (text === '有' && /^[效限关關益用]/u.test(after))
      )
        continue
      // The two pronouns may be the object of one clause and the subject of
      // the next ("请告诉我我哪里错了"). Keep both in that case.
      if (
        /^[我你他她它咱]$/u.test(text) &&
        (/^[的們们]/u.test(after) ||
          /(?:[告给給让讓教找帮幫对對问問听聽看请請诉訴爱愛]|喜[欢歡]|支持|[认認][识識])$/u.test(before))
      )
        continue
      pairs.push({
        first: i,
        end: j,
        second: from,
        last,
        width: text.length,
        ...(finalPair ? { onlyFirst: true } : {}),
      })
    }
  }
  // A single repeated character can straddle a word boundary. Prefer
  // the longer complete phrase, as in “我有 | 有效 | 有效 | 证件”.
  const used = new Uint8Array(tokens.length)
  return pairs
    .sort((a, b) => b.width - a.width)
    .filter(({ first, last }) => {
      if (used.subarray(first, last + 1).some(Boolean)) return false
      used.fill(1, first, last + 1)
      return true
    })
}

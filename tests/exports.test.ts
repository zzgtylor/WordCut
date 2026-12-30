import { parseCaptions } from '../src/intake'
import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { registerHooks } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { buildPlan, edit, initial, tokenize, type Plan, type Token } from '../src/edl'
import {
  captions,
  cues,
  markdownShowNotes,
  pacingStats,
  timelineXml,
  timelineRates,
} from '../src/exports'
import { captionColumns } from '../src/captionWrap'
import { setLanguage, withLanguage } from '../src/i18n'
import type { Track } from '../src/project'

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) return { format: 'module', shortCircuit: true, source: 'export default {}' }
    return nextLoad(url, context)
  },
})

const source = {
  name: '剪辑 #1 & tea.mov',
  title: 'Preview "test" <ok> & 🎙',
  audio: { sampleRate: 48000, numberOfChannels: 2 },
  buffer: { sampleRate: 24000, numberOfChannels: 1 },
  video: { width: 1080, height: 1920, fps: 29.97 },
  duration: 4,
} as Track
const tokens = tokenize(
  [
    { speaker: '小林', text: '你好。', start: 0, end: 1 },
    { speaker: 'James', text: 'um', start: 2, end: 2.2 },
    { speaker: 'James', text: 'Good', start: 2.4, end: 3 },
    { speaker: 'James', text: 'morning.', start: 3, end: 4 },
  ],
  source.duration,
)
const trimmed = edit(initial(tokens), { type: 'shorten', indices: [1], keep: 0.28 })
const edited = edit(trimmed, { type: 'toggle', indices: [2] })
const named = edit(edited, { type: 'rename', from: 'James', to: 'Jim' })
const plan = buildPlan(named.tokens, source.duration)

test('SRT follows the actual timeline including a shortened gap, pre-roll and speaker renames', () => {
  const srt = captions(named.tokens, plan, 'srt')
  assert.equal(
    srt,
    '1\n00:00:00,000 --> 00:00:01,000\n[小林] 你好。\n\n2\n00:00:01,310 --> 00:00:02,910\n[Jim] Good morning.\n\n',
  )
  assert.doesNotMatch(srt, /um|James/)
})
test('WebVTT separates speakers, escapes markup and prevents fake cue injection', () => {
  const lines = tokenize(
    [
      { start: 0, end: 1, speaker: 'Host >', text: 'Look <b> &\n\n12 -->' },
      { start: 1, end: 2, speaker: 'Guest', text: '清楚吗？' },
      { start: 2, end: 2.99, speaker: 'Guest', text: '好。' },
    ],
    3,
  )
  const vtt = captions(lines, buildPlan(lines, 3), 'vtt')
  assert.ok(vtt.startsWith('WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n'))
  assert.equal(vtt.match(/-->/g)?.length, 3)
  assert.ok(vtt.includes('[Host &gt;] Look &lt;b&gt; &amp; 12 --&gt;'))
  assert.ok(vtt.endsWith('[Guest] 好。\n\n'))
})
test('SRT keeps a plain ampersand because players show entities literally, and still reimports exactly', () => {
  const said = ['AT&T Q&A, 3 < 5 > 2.', 'Use <b> or &lt; here.', 'Then 12 --> 13.']
  const lines = tokenize(
    said.map((text, i) => ({ start: i, end: i + 1, speaker: 'R&D', text })),
    3,
  )
  const srt = captions(lines, buildPlan(lines, 3), 'srt')
  assert.ok(srt.includes('[R&D] AT&T Q&A, 3 < 5 > 2.'), srt)
  // Only text a parser would swallow as a tag, entity or time line is escaped.
  assert.ok(srt.includes('Use &lt;b> or &amp;lt; here.'), srt)
  assert.equal(srt.match(/-->/g)?.length, 3)
  for (const format of ['srt', 'vtt'] as const) {
    const back = parseCaptions(captions(lines, buildPlan(lines, 3), format), 3)
    assert.deepEqual(
      back.map((w) => [w.speaker, w.text]),
      said.map((text) => ['R&D', text]),
      format,
    )
  }
})
test('millisecond rounding carries across hours and does not collapse positive-length cues', () => {
  const lines = tokenize([{ text: '开始', start: 3599.9999, end: 3600.5851, speaker: 'A' }], 3601)
  const srt = captions(lines, buildPlan(lines, 3601), 'srt')
  assert.ok(srt.includes('01:00:00,000 --> 01:00:00,585'))
  const none: Token[] = tokens.map((t) => ({ ...t, deleted: true }))
  const empty = buildPlan(none, 4)
  assert.throws(() => captions(none, empty, 'srt'))
  assert.throws(() => timelineXml(source, empty, 'fcpxml'))
})
test('FCPXML encodes NTSC rational timing, original (not proxy) audio and a safe source filename', () => {
  const xml = timelineXml(source, plan, 'fcpxml')
  assert.ok(xml.includes('<fcpxml version="1.10">'))
  assert.ok(xml.includes('frameDuration="1001/30000s" width="1080" height="1920"'))
  assert.ok(xml.includes('audioChannels="2" audioRate="48000"'))
  assert.ok(xml.includes('Preview &quot;test&quot; &lt;ok&gt; &amp; 🎙'))
  assert.ok(xml.includes('src="file:///' + encodeURIComponent(source.name) + '"'))
  assert.equal(xml.match(/<asset-clip /g)?.length, 3)
  assert.ok(xml.includes('<sequence format="r1" duration="87087/30000s"'))
})
test('FCPXML gives HDR footage an HDR timeline and lets Final Cut convert the other clips', () => {
  for (const [hdr, name] of [
    ['hlg', '9-18-9 (Rec. 2020 HLG)'],
    ['pq', '9-16-9 (Rec. 2020 PQ)'],
  ] as const) {
    const xml = timelineXml(source, plan, 'fcpxml', { hdr })
    // Without this element, which version 1.11 added, Final Cut imports clips with no conversion.
    assert.ok(xml.includes('<fcpxml version="1.11">'))
    assert.ok(xml.includes(`height="1920" colorSpace="${name}"/>`))
    assert.equal(xml.match(/<adjust-colorConform autoOrManual="automatic"/g)?.length, 3)
    assert.equal(xml.match(/<\/asset-clip>/g)?.length, 3)
  }
  assert.doesNotMatch(timelineXml(source, plan, 'fcpxml'), /colorConform|2020/)
})
test('FCP7 XML emits linked, frame-aligned picture and stereo channels referencing a single file', () => {
  const out = timelineXml(source, plan, 'xml', { fps: 25, path: 'C:\\Shooting\\原 片 1.mov' })
  assert.ok(out.includes('<xmeml version="5">'))
  assert.ok(out.includes('<timebase>25</timebase><ntsc>FALSE</ntsc>'))
  assert.ok(out.includes('file://localhost/C:/Shooting/%E5%8E%9F%20%E7%89%87%201.mov'))
  assert.equal(out.match(/<pathurl>/g)?.length, 1)
  const ids = new Set([...out.matchAll(/<clipitem id="(.*?)">/g)].map((m) => m[1]))
  assert.equal(ids.size, 9)
  const refs = [...out.matchAll(/<linkclipref>(.*?)<\/linkclipref>/g)].map((m) => m[1])
  assert.equal(refs.length, 27)
  assert.ok(refs.every((id) => ids.has(id)))
  const clocks = [
    ...out.matchAll(/<start>(\d+)<\/start><end>(\d+)<\/end><in>(\d+)<\/in><out>(\d+)<\/out>/g),
  ].map((m) => m.slice(1).map(Number))
  assert.deepEqual(clocks.slice(0, 3), clocks.slice(3, 6))
  assert.deepEqual(clocks.slice(0, 3), clocks.slice(6, 9))
  for (const [start, end, i, o] of clocks) assert.equal(end - start, o - i)
  assert.equal(clocks.at(-1)?.[1], Math.round(plan.total * 25))
})
test('audio-only timelines use a sound asset; foreign URL schemes are rejected', () => {
  const audio = { ...source, video: undefined }
  const out = timelineXml(audio, plan, 'fcpxml', { path: 'file:///Users/Editor/Work%20files/Voice.m4a' })
  assert.ok(out.includes('name="FFFrameRateUndefined"'))
  assert.ok(out.includes('hasVideo="0"'))
  assert.ok(out.includes('file:///Users/Editor/Work%20files/Voice.m4a'))
  assert.doesNotMatch(timelineXml(audio, plan, 'xml'), /<video>/)
  for (const path of [
    'relative/file.mp4',
    'https://example.org/voice.mp3',
    'file://other.host/video.mov',
    '//other.host/file.mp4',
    '/home/../file.mov',
  ]) {
    assert.throws(() => timelineXml(source, plan, 'fcpxml', { path }))
  }
  assert.throws(() => timelineXml(source, plan, 'xml', { fps: NaN }))
  assert.throws(() => timelineXml(source, plan, 'xml', { fps: 27.123 }))
})
test('1,000 cuts across all listed rates keep rounded cumulative time; no source frame repeats', () => {
  const n = 1000
  const len = 0.14123
  const many: Plan = {
    clips: Array.from({ length: n }, (_, i) => ({
      offset: i * len,
      start: i * 0.301,
      end: i * 0.301 + len,
    })),
    cuts: [],
    total: n * len,
  }
  for (const fps of timelineRates) {
    const trueFps = Number.isInteger(fps) ? fps : (Math.round(fps) * 1000) / 1001
    const track = {
      ...source,
      duration: n * 0.301,
      audio: { numberOfChannels: 1, sampleRate: 48000 },
      video: undefined,
    }
    const out = timelineXml(track, many, 'xml', { fps })
    const clocks = [
      ...out.matchAll(/<start>(\d+)<\/start><end>(\d+)<\/end><in>(\d+)<\/in><out>(\d+)<\/out>/g),
    ]
    assert.equal(clocks.length, n)
    let last = 0,
      lastSource = 0
    for (const [idx, m] of clocks.entries()) {
      const [a, b, c, d] = m.slice(1).map(Number)
      assert.equal(a, last)
      assert.ok(c >= lastSource)
      assert.ok(Math.abs(a - idx * len * trueFps) <= 0.50001)
      assert.equal(b - a, d - c)
      last = b
      lastSource = d
    }
    assert.equal(last, Math.round(n * len * trueFps))
  }
})
test('sub-frame retained islands do not produce zero-length or overlapping edits', () => {
  const tiny: Plan = {
    clips: [
      { start: 0, end: 0.001, offset: 0 },
      { start: 0.21, end: 1.002, offset: 0.001 },
      { start: 1.004, end: 3.999, offset: 0.793 },
    ],
    cuts: [],
    total: 3.788,
  }
  const out = timelineXml(source, tiny, 'xml', { fps: 25 })
  assert.doesNotMatch(out, /<end>0<\/end>/)
  assert.ok(out.includes('<duration>95</duration>'))
  assert.equal(out.match(/<clipitem id=/g)?.length, 3)
})

import { linesForCaption } from '../src/captionStyle'

test('wrap mixed subtitles after shortening a gap without changing clocks or breaking text', () => {
  const speaker = '小林 & Ana'
  const phrase = '请打开最新版本的WordCut👩🏽‍💻，看看Cafe\u0301里的〈视频〉和 <A&B>。'
  const raw = tokenize(
    [
      { speaker: '小林', text: '准备。', start: 0, end: 1 },
      { speaker, text: phrase, start: 3, end: 6 },
      { speaker: 'Joe', text: 'Done.', start: 6, end: 6.5 },
    ],
    6.5,
  )
  const { tokens: rows } = edit(initial(raw), { type: 'shorten', indices: [1], keep: 0.25 })
  const track = buildPlan(rows, 6.5)
  const srt = captions(rows, track, 'srt')
  const vtt = captions(rows, track, 'vtt')
  assert.deepEqual(
    srt
      .trim()
      .split('\n\n')
      .map((x) => x.split('\n')[1]),
    ['00:00:00,000 --> 00:00:01,000', '00:00:01,250 --> 00:00:04,250', '00:00:04,250 --> 00:00:04,750'],
  )
  // Same cues and line breaks. Only WebVTT needs every special character escaped.
  const plain = (s: string) => s.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
  assert.equal(
    plain(vtt),
    'WEBVTT\n\n' + plain(srt.replace(/^\d+\n/gm, '').replace(/:(\d\d),(\d{3})/g, ':$1.$2')),
  )
  const body = srt.split('\n\n')[1].split('\n').slice(2)
  assert.equal(body.length, 2, body.join('|'))
  assert.equal(
    body.join(''),
    '[小林 & Ana] 请打开最新版本的WordCut👩🏽‍💻，看看Cafe\u0301里的〈视频〉和 &lt;A&B>。',
  )
  assert.ok(body.some((line) => line.includes('WordCut')))
  assert.ok(body.some((line) => line.includes('👩🏽‍💻，')))
  assert.ok(body.some((line) => line.includes('Cafe\u0301')))
  for (const line of body) assert.doesNotMatch(line, /^[，。、！？〉]/u)
})
test('screen wrapping also respects graphemes, punctuation and Latin names at narrow widths', () => {
  const measure = (s: string) => Array.from(s).length
  assert.deepEqual(linesForCaption('前👩🏽‍💻后', 2, measure), ['前', '👩🏽‍💻', '后'])
  assert.deepEqual(linesForCaption('甲乙丙，丁', 3, measure), ['甲乙', '丙，丁'])
  assert.deepEqual(linesForCaption('甲乙「视频」', 3, measure), ['甲乙', '「视', '频」'])
  assert.deepEqual(linesForCaption('试用WordCut编辑', 7, measure), ['试用', 'WordCut', '编辑'])
  assert.deepEqual(linesForCaption('Ae\u0301B', 2, measure), ['A', 'e\u0301', 'B'])
})

test('a long run of punctuation still makes progress in a narrow viewport', () => {
  const source = '好' + '！'.repeat(80)
  const lines = linesForCaption(source, 6, (s) => s.length)
  assert.equal(lines.join(''), source)
  assert.ok(lines.every((line) => line.length <= 7))
})

test('FCPXML declares the SDR project independently of the original camera color space', () => {
  const doc = timelineXml(source, plan, 'fcpxml')
  assert.match(doc, /<format id="r1"[^>]*colorSpace="1-1-1 \(Rec\. 709\)"/)
  const ref = doc.match(/<asset id="r2"[^>]*format="([^"]+)"/)?.[1]
  assert.ok(ref && ref !== 'r1')
  const camera = doc.split('\n').find((row) => row.includes('<format id="' + ref + '"'))
  assert.ok(camera?.includes('width="1080" height="1920"'))
  assert.ok(!camera?.includes('colorSpace'))
  assert.doesNotMatch(doc, /colorSpaceOverride/)
})

test('short-video maxColumns splits CJK and bilingual cues cleanly while default options stay byte-identical', () => {
  assert.deepEqual(cues(named.tokens, plan, {}), cues(named.tokens, plan))
  assert.equal(captions(named.tokens, plan, 'srt', {}), captions(named.tokens, plan, 'srt'))
  assert.equal(captions(named.tokens, plan, 'vtt', {}), captions(named.tokens, plan, 'vtt'))

  const verticalWords = [
    '今天',
    '我们',
    '用',
    'WordCut',
    '剪一段',
    '竖屏短视频，',
    '每一行',
    '字幕',
    '都清晰',
    '好读！',
  ]
  const verticalTokens = tokenize(
    verticalWords.map((text, i) => ({
      speaker: '主播',
      text,
      start: i * 0.4,
      end: (i + 1) * 0.4,
    })),
    verticalWords.length * 0.4,
  )
  const verticalPlan = buildPlan(verticalTokens, verticalWords.length * 0.4)
  const standardCues = cues(verticalTokens, verticalPlan)
  const compactCues = cues(verticalTokens, verticalPlan, { maxColumns: 28 })
  assert.equal(standardCues.length, 2)
  assert.ok(captionColumns(standardCues[0].text) > 28)
  assert.equal(compactCues.length, 3)
  for (let i = 0; i < compactCues.length; i++) {
    const c = compactCues[i]
    assert.ok(captionColumns(c.text) <= 28, `cue "${c.text}" exceeded 28 columns (${captionColumns(c.text)})`)
    assert.ok(c.end > c.start)
    if (i > 0) assert.ok(c.start >= compactCues[i - 1].end)
  }
  assert.equal(compactCues.map((c) => c.text).join(''), verticalWords.join(''))

  // A single long ASR clause token also splits cleanly at <= 28 columns.
  const singleClause = tokenize(
    [{ speaker: '主播', text: '请打开最新版本的WordCut看看这里的竖屏字幕效果', start: 0, end: 3 }],
    3,
  )
  const splitSingle = cues(singleClause, buildPlan(singleClause, 3), { maxColumns: 28 })
  assert.ok(splitSingle.length >= 2)
  assert.ok(splitSingle.every((c) => captionColumns(c.text) <= 28 && c.end > c.start))
  assert.equal(splitSingle.map((c) => c.text).join(''), '请打开最新版本的WordCut看看这里的竖屏字幕效果')
})

test('WebVTT karaoke mode emits escaped edited-timeline word tags without affecting SRT', () => {
  const karaokeVtt = captions(named.tokens, plan, 'vtt', { karaoke: true })
  assert.ok(karaokeVtt.startsWith('WEBVTT\n\n'))
  assert.ok(karaokeVtt.includes('[小林] <00:00:00.000>你好。'), karaokeVtt)
  assert.ok(karaokeVtt.includes('[Jim] <00:00:01.310>Good <00:00:01.910>morning.'), karaokeVtt)
  assert.doesNotMatch(karaokeVtt, /um|James/)

  // SRT ignores WebVTT karaoke tags.
  assert.equal(captions(named.tokens, plan, 'srt', { karaoke: true }), captions(named.tokens, plan, 'srt'))

  const tricky = tokenize(
    [
      { speaker: 'Host >', text: 'R&D', start: 0, end: 0.5 },
      { speaker: 'Host >', text: '<tag>', start: 0.5, end: 1.0 },
    ],
    1,
  )
  const escapedVtt = captions(tricky, buildPlan(tricky, 1), 'vtt', { karaoke: true })
  assert.ok(escapedVtt.includes('[Host &gt;] <00:00:00.000>R&amp;D <00:00:00.500>&lt;tag&gt;'), escapedVtt)
})

test('pacingStats and markdownShowNotes compute bilingual pace, pause ratio, speaker shares and YouTube chapters', () => {
  const stats = pacingStats(named.tokens, plan, source.duration)
  assert.equal(stats.rawDuration, 4)
  assert.ok(Math.abs(stats.editedDuration - 2.91) < 1e-6)
  assert.ok(Math.abs(stats.savedSeconds - 1.09) < 1e-6)
  assert.ok(Math.abs(stats.savedRatio - 1.09 / 4) < 1e-6)
  assert.equal(stats.wordUnits, 4)
  assert.equal(stats.wordsPerMinute, Math.round(4 / (2.91 / 60)))
  assert.ok(Math.abs(stats.pauseSeconds - 0.28) < 1e-6)
  assert.ok(Math.abs(stats.pauseRatio - 0.28 / 2.91) < 1e-6)
  assert.equal(stats.speakers.length, 2)
  assert.equal(stats.speakers[0].speaker, 'Jim')
  assert.ok(Math.abs(stats.speakers[0].seconds - 1.6) < 1e-6)
  assert.equal(stats.speakers[1].speaker, '小林')
  assert.ok(Math.abs(stats.speakers[1].seconds - 1.0) < 1e-6)
  assert.ok(Math.abs(stats.speakers[0].share + stats.speakers[1].share - 1) < 1e-9)

  const chaptered = edit(named, { type: 'chapter', index: 3, label: 'Morning Greeting' })
  const mdEn = withLanguage('en', () =>
    markdownShowNotes('Episode 12: Bilingual Cut', chaptered.tokens, plan, source.duration),
  )
  assert.match(mdEn, /^# Episode 12: Bilingual Cut\n/)
  assert.match(mdEn, /Edited length: 00:02/)
  assert.match(mdEn, /Saved 00:01 \(27%\)/)
  assert.match(mdEn, /## Chapters\n- 00:00 Intro\n- 00:01 Morning Greeting/)
  assert.match(mdEn, /## Speakers\n- \*\*Jim\*\*.*\n- \*\*小林\*\*/)
  assert.match(mdEn, /## Transcript/)
  assert.match(mdEn, /### Morning Greeting/)
  assert.match(mdEn, /你好。/)
  assert.match(mdEn, /Good morning\./)
  assert.doesNotMatch(mdEn, /\bum\b|James/)

  const mdZh = withLanguage('zh', () =>
    markdownShowNotes('第 12 期：双语剪辑', chaptered.tokens, plan, source.duration),
  )
  assert.match(mdZh, /^# 第 12 期：双语剪辑\n/)
  assert.match(mdZh, /## 章节时间轴\n- 00:00 开场\n- 00:01 Morning Greeting/)
  assert.match(mdZh, /## 说话人占比/)
  assert.match(mdZh, /## 文稿正文/)
  setLanguage('en', false)
})

test('ExportDialog renders Markdown show notes copy action, short-video/karaoke caption controls and pacing summary card', async () => {
  const { ExportDialog } = await import('../src/ExportDialog')
  const audioTrack = {
    ...source,
    video: undefined,
    hash: 'a'.repeat(64),
    file: new File(['wav'], 'talk.wav', { type: 'audio/wav' }),
    buffer: {
      sampleRate: 24000,
      numberOfChannels: 1,
      length: 96000,
      duration: 4,
      peaks: new Float32Array(40),
      read: async () => [new Float32Array(0)],
    },
  } as Track
  const renderKind = (initialKind: string) =>
    renderToStaticMarkup(
      createElement(ExportDialog, {
        track: audioTrack,
        tokens: named.tokens,
        plan,
        close: () => {},
        done: () => {},
        sample: false,
        initialKind,
      }),
    )

  const mdHtml = withLanguage('en', () => renderKind('md'))
  assert.match(mdHtml, /Pacing &amp; speaker summary/)
  assert.match(mdHtml, /82<\/strong> WPM/)
  assert.match(mdHtml, /Saved <strong>27%<\/strong>/)
  assert.match(mdHtml, /Jim<\/strong><em>62%<\/em>/)
  assert.match(mdHtml, /小林<\/strong><em>38%<\/em>/)
  assert.match(mdHtml, /Show notes \(\.md\)/)
  assert.match(mdHtml, /Copy Markdown/)
  assert.match(mdHtml, /Export MD/)

  const vttHtml = withLanguage('en', () => renderKind('vtt'))
  assert.match(vttHtml, /Caption width/)
  assert.match(vttHtml, /Standard/)
  assert.match(vttHtml, /Short-video compact/)
  assert.match(vttHtml, /Karaoke word timing/)

  const zhHtml = withLanguage('zh', () => renderKind('vtt'))
  assert.match(zhHtml, /成片节奏与说话人占比/)
  assert.match(zhHtml, /竖屏短句/)
  assert.match(zhHtml, /逐词卡拉 OK 时间标签/)
  setLanguage('en', false)
})

test('timelineXml exports frame-accurate chapter markers in FCPXML and Premiere XMEML and respects includeMarkers: false', () => {
  const ch1 = edit(named, { type: 'chapter', index: 0, label: 'Intro & Hook' })
  const ch2 = edit(ch1, { type: 'chapter', index: 3, label: 'Main <Point>' })

  const fcp = timelineXml(source, plan, 'fcpxml', { fps: 25, tokens: ch2.tokens })
  assert.ok(
    fcp.includes('<chapter-marker start="0s" duration="1/25s" value="Intro &amp; Hook" posterOffset="0s"/>'),
    fcp,
  )
  assert.ok(
    fcp.includes(
      '<chapter-marker start="60/25s" duration="1/25s" value="Main &lt;Point&gt;" posterOffset="0s"/>',
    ),
    fcp,
  )

  const fcpHdr = timelineXml(source, plan, 'fcpxml', { fps: 25, hdr: 'hlg', tokens: ch2.tokens })
  assert.ok(fcpHdr.includes('<adjust-colorConform autoOrManual="automatic"'))
  assert.ok(fcpHdr.includes('<chapter-marker start="60/25s"'))

  const premiere = timelineXml(source, plan, 'xml', { fps: 25, tokens: ch2.tokens })
  assert.ok(
    premiere.includes('<marker><name>Intro &amp; Hook</name><comment></comment><in>0</in><out>-1</out></marker>'),
    premiere,
  )
  assert.ok(
    premiere.includes(
      '<marker><name>Main &lt;Point&gt;</name><comment></comment><in>33</in><out>-1</out></marker>',
    ),
    premiere,
  )

  const fcpNoMarkers = timelineXml(source, plan, 'fcpxml', {
    fps: 25,
    tokens: ch2.tokens,
    includeMarkers: false,
  })
  assert.doesNotMatch(fcpNoMarkers, /chapter-marker/)
  assert.equal(fcpNoMarkers, timelineXml(source, plan, 'fcpxml', { fps: 25 }))

  const premiereNoMarkers = timelineXml(source, plan, 'xml', {
    fps: 25,
    tokens: ch2.tokens,
    includeMarkers: false,
  })
  assert.doesNotMatch(premiereNoMarkers, /<marker>/)
  assert.equal(premiereNoMarkers, timelineXml(source, plan, 'xml', { fps: 25 }))
})

test('timelineXml hardens multi-asset sequences with leading audio-only clips and mixed camera frame rates', async () => {
  const introAudio = {
    name: 'intro.wav',
    title: 'Intro',
    duration: 2,
    video: undefined,
    buffer: { sampleRate: 48000, numberOfChannels: 1 },
  }
  const cam4k24 = {
    name: 'camA-4k.mov',
    title: 'Cam A',
    duration: 3,
    video: { width: 3840, height: 2160, fps: 24 },
    buffer: { sampleRate: 48000, numberOfChannels: 2 },
  }
  const cam1080p30 = {
    name: 'camB.mp4',
    title: 'Cam B',
    duration: 2,
    video: { width: 1920, height: 1080, fps: 30 },
    buffer: { sampleRate: 48000, numberOfChannels: 2 },
  }
  const multiTrack = {
    ...introAudio,
    title: 'Multi-Cam Cut',
    duration: 7,
    assets: [introAudio, cam4k24, cam1080p30],
    sequence: [
      { asset: 0, start: 0, end: 2 },
      { asset: 1, start: 0, end: 3 },
      { asset: 2, start: 0, end: 2 },
    ],
  }
  const multiPlan = buildPlan([], 7)

  const fcp = timelineXml(multiTrack, multiPlan, 'fcpxml', { fps: 30 })
  assert.ok(
    fcp.includes('<format id="r1" frameDuration="1/30s" width="3840" height="2160" colorSpace="1-1-1 (Rec. 709)"/>'),
    fcp,
  )
  assert.ok(fcp.includes('<format id="r3" name="FFFrameRateUndefined"/>'), fcp)
  assert.ok(fcp.includes('<format id="r7" frameDuration="1/24s" width="3840" height="2160"/>'), fcp)
  assert.ok(fcp.includes('<format id="r9" frameDuration="1/30s" width="1920" height="1080"/>'), fcp)
  assert.equal(fcp.match(/<asset id=/g)?.length, 3)
  assert.equal(fcp.match(/<asset-clip /g)?.length, 3)

  const premiere = timelineXml(multiTrack, multiPlan, 'xml', { fps: 30 })
  assert.ok(premiere.includes('<video><format><samplecharacteristics><rate><timebase>30</timebase><ntsc>FALSE</ntsc></rate><width>3840</width><height>2160</height>'), premiere)
  assert.equal(premiere.match(/<pathurl>/g)?.length, 3)

  const { ExportDialog } = await import('../src/ExportDialog')
  const chaptered = edit(edit(named, { type: 'chapter', index: 0, label: 'Part 1' }), {
    type: 'chapter',
    index: 3,
    label: 'Part 2',
  })
  const audioTrack = {
    ...source,
    video: undefined,
    hash: 'a'.repeat(64),
    file: new File(['wav'], 'talk.wav', { type: 'audio/wav' }),
    buffer: {
      sampleRate: 24000,
      numberOfChannels: 1,
      length: 96000,
      duration: 4,
      peaks: new Float32Array(40),
      read: async () => [new Float32Array(0)],
    },
  } as Track
  const xmlWithChaptersEn = withLanguage('en', () =>
    renderToStaticMarkup(
      createElement(ExportDialog, {
        track: audioTrack,
        tokens: chaptered.tokens,
        plan,
        close: () => {},
        done: () => {},
        sample: false,
        initialKind: 'fcpxml',
      }),
    ),
  )
  assert.match(xmlWithChaptersEn, /Include chapter markers \(2\)/)

  const xmlWithChaptersZh = withLanguage('zh', () =>
    renderToStaticMarkup(
      createElement(ExportDialog, {
        track: audioTrack,
        tokens: chaptered.tokens,
        plan,
        close: () => {},
        done: () => {},
        sample: false,
        initialKind: 'fcpxml',
      }),
    ),
  )
  assert.match(xmlWithChaptersZh, /包含章节标记（2 处）/)

  const xmlWithoutChapters = withLanguage('en', () =>
    renderToStaticMarkup(
      createElement(ExportDialog, {
        track: audioTrack,
        tokens: named.tokens,
        plan,
        close: () => {},
        done: () => {},
        sample: false,
        initialKind: 'fcpxml',
      }),
    ),
  )
  assert.doesNotMatch(xmlWithoutChapters, /Include chapter markers/)
  setLanguage('en', false)
})

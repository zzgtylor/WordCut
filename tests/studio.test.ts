import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import 'fake-indexeddb/auto'
import { buildPlan, edit, editedAt, initial, tokenize } from '../src/edl'
import { fromTrack, reorderParagraphs, validateArrangement } from '../src/sequence'
import { openDocument, projectData, type Track } from '../src/project'
import { saveDraft, loadDraft, deleteDraft } from '../src/drafts'
import { fineTiming, applyTiming } from '../src/textTiming'
import { markers, chapterText, targetWord, parseClock, versionFor, saveVersion, removeVersion, MAX_VERSIONS } from '../src/studio'
import { delivery } from '../src/delivery'
import { captions } from '../src/exports'

const file = new File(['private recording'], 'original-01.wav', { type: 'audio/wav' })
function source(): Track {
  return {
    demo: false, file, title: 'Interview', hash: 'clip-a', name: file.name, duration: 8,
    buffer: { duration: 8, length: 128000, sampleRate: 16000, numberOfChannels: 1,
      read: async () => [], peaks: new Float32Array() },
  }
}
function original() {
  return initial(tokenize([
    { start: 0, end: 2, text: 'Private', speaker: 'S' },
    { start: 2, end: 3, text: 'Hello', speaker: 'S' },
    { start: 5, end: 6, text: 'City', speaker: 'T' },
    { start: 6, end: 8, text: 'walks!', speaker: 'T' },
  ], 8))
}
const withMark = () => edit(original(), { type: 'chapter', index: 3, label: '  出发  ' })
test('the M action tags a spoken word, follows the cut clock, and has independent undo', () => {
  const start = original(), marked = withMark()
  assert.equal(marked.tokens[3].chapter, '出发')
  assert.deepEqual(buildPlan(marked.tokens, 8), buildPlan(start.tokens, 8))
  assert.equal(targetWord(start.tokens, 2), 3)
  assert.equal(targetWord([], 0), -1)
  const cut = edit(marked, { type: 'toggle', indices: [0] })
  const plan = buildPlan(cut.tokens, 8)
  assert.deepEqual(markers(cut.tokens, plan), [{ index: 3, title: '出发', time: editedAt(plan, 5) }])
  assert.ok(markers(cut.tokens, plan)[0].time < 5)
  const muted = edit(cut, { type: 'toggle', indices: [3] })
  assert.equal(markers(muted.tokens, buildPlan(muted.tokens, 8)).length, 0)
  const back = edit(muted, { type: 'undo' })
  assert.deepEqual(back.tokens, cut.tokens)
  const renamed = edit(back, { type: 'chapter', index: 3, label: 'Renamed' })
  assert.equal(renamed.tokens[3].chapter, 'Renamed')
  const cleared = edit(renamed, { type: 'chapter', index: 3, label: '' })
  assert.equal(cleared.tokens[3].chapter, undefined)
  assert.deepEqual(edit(cleared, { type: 'undo' }).tokens, renamed.tokens)
  assert.deepEqual(edit(edit(cleared, { type: 'undo' }), { type: 'redo' }).tokens, cleared.tokens)
  for (const [index, label] of [[2, 'Pause'], [-1, 'Invalid'], [0, 'Line\n02:03'], [0, 'x'.repeat(121)], [3,'出发']] as const)
    assert.equal(edit(marked, { type: 'chapter', index, label }), marked)
  assert.equal(edit(muted, { type: 'chapter', index: 3, label: 'Hidden' }), muted)
})
test('chapter anchors survive rearranging and a portable project round trip', () => {
  const h = withMark(), track = source()
  const doc = reorderParagraphs(fromTrack(h.tokens, 8), [1, 0])
  assert.equal(markers(doc.tokens, buildPlan(doc.tokens, 8))[0].index, 0)
  assert.equal(doc.tokens[0].chapter, '出发')
  const timing = applyTiming(doc, 0, 0, fineTiming(doc, 0, 0))
  assert.equal(timing.tokens[0].chapter, '出发')
  const exported = JSON.parse(projectData(track, h.tokens))
  assert.equal(openDocument(exported, track).tokens[3].chapter, '出发')
  exported.tokens[3].chapter = { html: 'not a title' }
  assert.throws(() => openDocument(exported, track))
  const bad = structuredClone(doc)
  bad.tokens[0].chapter = '\nnew cue'
  assert.throws(() => validateArrangement(bad, [8]))
})
test('typed navigation accepts an edited time and rejects malformed or out-of-range clocks', () => {
  assert.equal(parseClock(' 0:23.5 ', 45), 23.5)
  assert.equal(parseClock('1:00:01', 3800), 3601)
  assert.equal(parseClock('12：03', 799), 723)
  assert.equal(parseClock('0:00', 5), 0)
  for (const bad of ['-2', '0:60', '0:1:2', '10:06', '1:01.22.2', 'Infinity', '12', '0:01s'])
    assert.equal(parseClock(bad, 50), undefined)
})
test('draft versions contain no private bytes, stay with their media and restore in one undo step', async () => {
  const track = source()
  const saved = saveVersion(withMark(), track, 'Before cut', 42)
  const changed = edit(saved, {type:'toggle', indices:[0]})
  assert.ok(!JSON.stringify(saved.versions).includes('private recording'))
  const savedCopy = versionFor(changed.versions![0], [track])
  assert.equal(savedCopy.tokens[0].deleted, false)
  assert.throws(() => versionFor(changed.versions![0], [{...track, hash: 'other'}]))
  assert.throws(() => saveVersion(saved, track, ' \n ', 43))
  const next = edit(changed, {type:'compose', document:savedCopy})
  assert.deepEqual(next.tokens, original().tokens.map((t,i)=>i===3 ? {...t, chapter:'出发'}:t))
  assert.deepEqual(edit(next,{type:'undo'}).tokens, changed.tokens)
  await saveDraft('studio', 0, track, changed)
  const data = await loadDraft('studio', undefined, undefined, async () => source())
  assert.deepEqual(data.history.versions, saved.versions)
  assert.equal(data.history.tokens[3].chapter, '出发')
  assert.equal(edit(edit(data.history, {type:'undo'}),{type:'undo'}).tokens[3].chapter, undefined)
  const erased = removeVersion(data.history,0)
  assert.equal(erased.versions?.length ?? 0,0)
  assert.equal(erased.undo.length, data.history.undo.length)
  assert.equal(removeVersion(erased, 14), erased)
  await deleteDraft('studio', 1)
  await assert.rejects(loadDraft('studio'))
  let many = original()
  for (let i=0;i<MAX_VERSIONS;i++) many = saveVersion(many,track,'Cut '+i,100+i)
  assert.throws(() => saveVersion(many,track,'Full',300))
})
test('one text delivery has exactly the kept transcript, both caption formats and actual chapter timestamps', async () => {
  const cut = edit(withMark(), {type:'toggle', indices:[0]})
  const plan = buildPlan(cut.tokens, 8)
  const files = await delivery(cut.tokens,plan)
  assert.equal(files.type,'application/zip')
  const view = new DataView(await files.arrayBuffer())
  let at=0
  const read=(i:number)=>view.getUint16(i,true)
  const text=(i:number,n:number)=>new TextDecoder().decode(new Uint8Array(view.buffer,i,n))
  const items = new Map<string,string>()
  while(view.getUint32(at,true)===0x04034b50){
    const size=view.getUint32(at+18,true), title=text(at+30,read(at+26))
    at+=30+read(at+26)+read(at+28)
    items.set(title,text(at,size))
    at+=size
  }
  assert.equal(view.getUint32(at,true),0x02014b50)
  assert.deepEqual([...items.keys()].sort(),['captions.srt','captions.vtt','chapters.txt','transcript.txt'])
  assert.equal(items.get('captions.srt'),captions(cut.tokens,plan,'srt'))
  assert.equal(items.get('captions.vtt'),captions(cut.tokens,plan,'vtt'))
  assert.match(items.get('transcript.txt')!,/Hello/)
  assert.match(items.get('chapters.txt')!,/^00:00 .*\n00:0[23] 出发/m)
  assert.doesNotMatch([...items.values()].join(''), /Private|original-01|clip-a/)
  assert.equal(chapterText([],plan), '')
  assert.ok((await delivery(original().tokens,buildPlan(original().tokens,8))).size>0)
})

test('chapter targeting skips media-only regions in both directions',()=>{
 const marked=original().tokens.map((t)=>({...t,mediaOnly:t.kind==='word'}))
 assert.equal(targetWord(marked,0),-1)
 marked[1].mediaOnly=false
 assert.equal(targetWord(marked,0),1)
 assert.equal(targetWord(marked,marked.length-1),1)
})

test('versionMetrics computes edited duration, retained words, cuts and delta, falling back safely for unmounted external assets', async () => {
  const { versionMetrics } = await import('../src/studio')
  const track = source()
  const base = withMark()
  const savedFull = saveVersion(base, track, 'Full cut', 100)
  const shorter = edit(savedFull, { type: 'toggle', indices: [0, 2] })
  const currentPlan = buildPlan(shorter.tokens, 8)
  const fullCut = shorter.versions![0]

  const fromDurations = versionMetrics(fullCut, [8], currentPlan.total)
  assert.equal(fromDurations.duration, 8)
  assert.equal(fromDurations.words, 4)
  assert.equal(fromDurations.cuts, 0)
  assert.ok(Math.abs(fromDurations.delta - (8 - currentPlan.total)) < 1e-6)

  const savedShorter = saveVersion(shorter, track, 'Tighter intro', 200)
  const tightMetrics = versionMetrics(savedShorter.versions![0], [8], 8)
  assert.ok(Math.abs(tightMetrics.duration - currentPlan.total) < 1e-6)
  assert.equal(tightMetrics.words, 3)
  assert.ok(tightMetrics.cuts >= 1)
  assert.ok(tightMetrics.delta < 0)

  const externalCut = {
    ...fullCut,
    hashes: ['clip-a', 'unmounted-clip-b'],
    document: {
      tokens: fullCut.document.tokens,
      sequence: [
        { asset: 0, start: 0, end: 4 },
        { asset: 1, start: 0, end: 4 },
      ],
    },
  }
  assert.deepEqual(versionMetrics(externalCut, [8], currentPlan.total), {
    duration: 0,
    words: 0,
    cuts: 0,
    delta: 0,
  })
})

test('searchStudioTargets supports #chapter and @transcript prefix filters, deduplicates hits, skips deleted words and ignores pure clocks', async () => {
  const { searchStudioTargets } = await import('../src/studio')
  const h = edit(
    edit(withMark(), { type: 'chapter', index: 1, label: 'Greeting Intro' }),
    { type: 'toggle', indices: [0] },
  )
  const plan = buildPlan(h.tokens, 8)

  // Deleted words ("Private") never appear in search results.
  assert.deepEqual(searchStudioTargets(h.tokens, plan, 'Private'), [])
  assert.deepEqual(searchStudioTargets(h.tokens, plan, '@Private'), [])

  // Pure clock queries yield to direct timecode jump; 1-char general queries stay quiet.
  assert.deepEqual(searchStudioTargets(h.tokens, plan, '00:02'), [])
  assert.deepEqual(searchStudioTargets(h.tokens, plan, 'c'), [])

  // # prefix filters exclusively to chapters (case-insensitive).
  const chapterOnly = searchStudioTargets(h.tokens, plan, '#greeting')
  assert.equal(chapterOnly.length, 1)
  assert.equal(chapterOnly[0].kind, 'chapter')
  assert.equal(chapterOnly[0].index, 1)
  assert.equal(chapterOnly[0].label, 'Greeting Intro')
  assert.ok(Math.abs(chapterOnly[0].time - editedAt(plan, 2)) < 1e-6)

  // @ prefix filters exclusively to transcript lines / speakers (no chapter items).
  const lineOnly = searchStudioTargets(h.tokens, plan, '@city walks')
  assert.equal(lineOnly.length, 1)
  assert.equal(lineOnly[0].kind, 'line')
  assert.equal(lineOnly[0].index, 3)
  assert.equal(lineOnly[0].label, 'T')
  assert.match(lineOnly[0].snippet, /City walks!/)

  // General query (>= 2 chars) returns matching chapters and lines capped by limit.
  const combined = searchStudioTargets(h.tokens, plan, '出发', 5)
  assert.ok(combined.some((item) => item.kind === 'chapter' && item.label === '出发'))
  const capped = searchStudioTargets(h.tokens, plan, '#', 1)
  assert.equal(capped.length, 1)
})

test('Commands, Chapters, Versions and Timeline render live jump targets, copy timestamps, version diffs, GPU playhead and chapter pins', async () => {
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { withLanguage } = await import('../src/i18n')
  const { Commands, Chapters, Versions } = await import('../src/StudioActions')
  const { Timeline } = await import('../src/Timeline')

  const track = source()
  const saved = saveVersion(withMark(), track, 'Opening draft', 1000)
  const editedHistory = edit(saved, { type: 'toggle', indices: [0] })
  const plan = buildPlan(editedHistory.tokens, 8)
  const noop = () => {}

  const commandsHtml = withLanguage('en', () =>
    renderToStaticMarkup(
      createElement(Commands, {
        open: noop,
        plan,
        seek: noop,
        locked: false,
        tokens: editedHistory.tokens,
        focus: noop,
        close: noop,
      }),
    ),
  )
  assert.match(commandsHtml, /#chapter|@transcript/i)

  const chaptersHtml = withLanguage('en', () =>
    renderToStaticMarkup(
      createElement(Chapters, {
        tokens: editedHistory.tokens,
        plan,
        index: 1,
        close: noop,
        save: noop,
        focus: noop,
        locked: false,
      }),
    ),
  )
  assert.match(chaptersHtml, /Copy timestamps/i)

  const versionsHtml = withLanguage('en', () =>
    renderToStaticMarkup(
      createElement(Versions, {
        history: editedHistory,
        track,
        assets: [track],
        update: noop,
        restore: noop,
        close: noop,
        locked: false,
      }),
    ),
  )
  assert.match(versionsHtml, /4 words/)
  assert.match(versionsHtml, /\+00:0[12]/)

  const playerStub = {
    playing: false,
    source: 2.5,
    pause: noop,
    seek: noop,
    play: noop,
    volume: 0.85,
    setVolume: noop,
    rate: 1,
    toggle: noop,
    jump: noop,
    changeRate: noop,
    changePlan: noop,
  }
  const pts = markers(editedHistory.tokens, plan).map((m) => ({
    ...m,
    source: editedHistory.tokens[m.index].start,
  }))
  const timelineHtml = withLanguage('en', () =>
    renderToStaticMarkup(
      createElement(Timeline, {
        buffer: track.buffer,
        edited: plan,
        original: false,
        swap: noop,
        navigate: noop,
        p: playerStub,
        chapterItems: pts,
        onChapterClick: noop,
        selection: { start: 2, end: 6 },
      }),
    ),
  )
  assert.match(timelineHtml, /translate3d\(/)
  assert.match(timelineHtml, /Jump to chapter.*出发/)
  assert.match(timelineHtml, /Play selection/i)
  assert.match(timelineHtml, /aria-label="Go to edited time"/)
})

test('long Chinese search keeps code point offsets and short context', async () => {
  const { searchStudioTargets } = await import('../src/studio')
  const words = Array.from({ length: 16000 }, (_, i) => ({
    text: i === 200 || i === 15998 ? '关键词' : '𠀀',
    start: i / 4,
    end: (i + 1) / 4,
    speaker: 'A',
  }))
  const tokens = tokenize(words, 4000)
  const hits = searchStudioTargets(tokens, buildPlan(tokens, 4000), '@关键词')
  assert.deepEqual(
    hits.map((h) => h.index),
    [200],
  )
  assert.ok(hits[0].snippet.includes('关键词'))
  assert.ok(Array.from(hits[0].snippet).length <= 38)
})

test('long token snippets center the visible in-word match', async () => {
  const { searchStudioTargets } = await import('../src/studio')
  for (const prefix of ['前置内容'.repeat(22), '  ' + '𠀀 İ '.repeat(70)]) {
    const tokens = tokenize(
      [{ text: prefix + '关键词' + '尾'.repeat(50), start: 0, end: 1, speaker: 'A' }],
      1,
    )
    const [hit] = searchStudioTargets(tokens, buildPlan(tokens, 1), '关键词')
    assert.ok(hit.snippet.includes('关键词'))
    assert.ok(Array.from(hit.snippet).length <= 38)
    assert.doesNotMatch(hit.snippet, /[\uD800-\uDFFF]/u)
  }
})

test('the closest cut uses source boundaries and resolves ties to the earlier cut', async () => {
  const { nearestCut } = await import('../src/studio')
  const cuts = [
    { start: 1, end: 2 },
    { start: 8, end: 18 },
    { start: 20, end: 21 },
  ]
  assert.equal(nearestCut([], 0), -1)
  assert.equal(nearestCut(cuts, 0), 0)
  assert.equal(nearestCut(cuts, 2), 0)
  assert.equal(nearestCut(cuts, 5), 0)
  assert.equal(nearestCut(cuts, 5.01), 1)
  assert.equal(nearestCut(cuts, 17.9), 1)
  assert.equal(nearestCut(cuts, 21), 2)
  assert.equal(nearestCut(cuts, 99), 2)
})

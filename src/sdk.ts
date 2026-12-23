/** WordCut's headless entry point. No file reads, network calls or player. */
import {
  buildPlan,
  edit,
  initial,
  needsGapReview,
  paragraphs,
  transcript,
  type History,
  type Edit,
  type Arrangement,
} from './edl'
import { tr, withLanguage } from './i18n'
import { parseCaptions } from './intake'
import { openDocument, projectData } from './project'
import {
  fromTrack,
  join,
  reorderParagraphs,
  sequenceLength,
  splitPlan,
  validateArrangement,
} from './sequence'
import { captions, cues, timelineXml } from './exports'
import { roughAction, roughItems } from './rough'
import {
  jobSchema,
  edlSchema,
  optionsSchema,
  formats,
  type Job,
  type Operation,
  type Format,
  type ExportOptions,
} from './job'

export { formats }
export type { Job, Operation, Format, ExportOptions }
export { buildPlan, edit, initial, tokenize, transcript, paragraphs, sourceAt, editedAt } from './edl'
export type { Word, Token, Plan, History, Edit, Arrangement, Span } from './edl'
export { parseCaptions } from './intake'
export { captions, cues, timelineRates } from './exports'
export { localRetakes, roughItems } from './rough'
export { splitPlan, reorderParagraphs, validateArrangement } from './sequence'

function apply(history: History, action: Operation): History {
  const { tokens, sequence } = history
  let command: Edit
  switch (action.op) {
    case 'cut':
    case 'restore': {
      const deleting = action.op === 'cut'
      const indices = [...new Set(action.indices)]
      for (const i of indices) {
        const token = tokens[i]
        if (!token || token.deleted === deleting) throw new Error('Unknown or stale token index ' + i)
        if (token.protected) throw new Error('Token ' + i + ' is protected')
        if (deleting && needsGapReview(token))
          throw new Error('Gap ' + i + ' needs review. Use a reviewed shorten operation.')
      }
      command = { type: 'toggle', indices }
      break
    }
    case 'shorten': {
      const { index, keep, reviewed } = action
      const gap = tokens[index]
      if (!gap || gap.kind !== 'pause' || gap.protected || gap.deleted)
        throw new Error('Expected an editable pause at ' + index)
      if (needsGapReview(gap) && !reviewed) throw new Error('Gap ' + index + ' needs review')
      command = { type: 'rough', indices: [], gaps: [index], confirmedGaps: reviewed ? [index] : [], keep }
      break
    }
    case 'correct':
      command = { type: 'correct', index: action.index, to: action.to }
      break
    case 'rename':
      command = { type: 'rename', from: action.from, to: action.to }
      break
    case 'undo':
    case 'redo':
      command = { type: action.op }
      break
    case 'reorder':
      command = {
        type: 'compose',
        document: reorderParagraphs({ tokens, sequence: sequence! }, action.order),
      }
      break
  }
  const changed = edit(history, command)
  if (changed === history) throw new Error('No applicable change for ' + action.op)
  if (!changed.tokens.some((t) => !t.deleted && t.kind === 'word'))
    throw new Error('Keep at least one word or media clip')
  return changed
}

function prepare(job: Job) {
  const { project, sources } = job
  const media = sources.map(({ name, duration, sha256, video, audio, picture }) => {
    if (picture && (!video || picture.start >= picture.end || picture.end > duration))
      throw new Error('Invalid picture range')
    return {
      name,
      title: name.replace(/\.[^.]+$/, '').slice(0, 120) || 'WordCut',
      duration,
      hash: sha256 ?? '',
      video,
      picture,
      buffer: audio ?? { sampleRate: 48000, numberOfChannels: 2 },
    }
  })
  const first = media[0]
  let title = first.title
  let doc: Arrangement
  if (project) {
    if (sources.some((s) => s.words || s.captions))
      throw new Error('Choose a project or source transcripts')
    if (project.version !== 5 && sources.length !== 1) throw new Error('Legacy projects require one source')
    const opened = openDocument(
      project.version === 5 ? edlSchema.parse(project) : project,
      first,
      media.slice(1),
    )
    opened.assetDurations?.forEach((duration, i) => {
      media[i].duration = duration
    })
    title = opened.title
    doc = {
      tokens: opened.tokens,
      sequence: opened.sequence ?? fromTrack(opened.tokens, first.duration).sequence,
    }
  } else {
    const clips = sources.map((source, i) => {
      const { words, captions, duration } = source
      if (Boolean(words) === Boolean(captions))
        throw new Error('Provide either words or captions for source ' + i)
      if (
        words?.some((w, j) => w.start >= w.end || w.end > duration || w.start < (words[j - 1]?.start ?? 0))
      ) {
        throw new Error('Check word order, positive lengths and bounds in source ' + i)
      }
      const input = words ?? parseCaptions(captions!, duration)
      return fromTrack(openDocument(input, media[i]).tokens, duration, i)
    })
    doc = clips.length === 1 ? clips[0] : join(clips)
  }
  const base = { ...initial(doc.tokens), sequence: doc.sequence }
  const state = (job.edits ?? []).reduce<History>((h, action, i) => {
    try {
      return apply(h, action)
    } catch (e) {
      throw new Error('edits[' + i + '] ' + (e instanceof Error ? e.message : 'cannot apply edit'))
    }
  }, base)
  const { tokens } = state
  const sequence = state.sequence!
  validateArrangement(
    { sequence, tokens },
    media.map((m) => m.duration),
  )
  const duration = sequenceLength(sequence)
  const timeline = buildPlan(tokens, duration)
  if (!timeline.clips.length) throw new Error('The edited timeline is empty')
  const track = {
    ...first,
    assets: media,
    sequence,
    duration,
    title: job.title ?? title,
    video: media.find((m) => m.video)?.video,
  }
  return { track, tokens, timeline }
}

function inspect({ track, tokens, timeline }: ReturnType<typeof prepare>) {
  return {
    format: 'wordcut-plan' as const,
    version: 1 as const,
    title: track.title,
    duration: timeline.total,
    clips: splitPlan(track.sequence, timeline),
    sequence: track.sequence,
    tokens,
    paragraphs: paragraphs(tokens),
    cues: cues(tokens, timeline).map((c) => ({ ...c, start: c.start / 1000, end: c.end / 1000 })),
    text: transcript(tokens),
    suggestions: roughItems(tokens),
  }
}
export type CutPlan = ReturnType<typeof inspect>

/** All times are seconds. Each clip offset is on the edited clock. */
export function plan(input: Job): CutPlan {
  const job = jobSchema.parse(input)
  return withLanguage(job.locale ?? 'en', () => inspect(prepare(job)))
}

/** A Studio backup retains deleted words. Use txt/srt/vtt for clean text. */
export function exportEdit(input: Job, format: Format, options: ExportOptions = {}): string {
  const job = jobSchema.parse(input)
  const parsed = optionsSchema.parse(options)
  if (parsed.fps !== undefined && (parsed.fps > 240 || (format !== 'xml' && format !== 'fcpxml')))
    throw new Error('Use fps up to 240 only with timeline XML')
  return withLanguage(job.locale ?? 'en', () => {
    const data = prepare(job)
    const { track, tokens, timeline } = data
    switch (format) {
      case 'plan':
        return JSON.stringify(inspect(data), null, 2)
      case 'txt':
        return transcript(tokens)
      case 'srt':
      case 'vtt':
        return captions(tokens, timeline, format)
      case 'xml':
      case 'fcpxml':
        if (parsed.paths && parsed.paths.length !== track.assets.length)
          throw new Error('Provide one path per source')
        return timelineXml(track, timeline, format, parsed)
      case 'edl': {
        if (track.assets.some((m) => !m.hash))
          throw new Error('Provide the original sha256 for every source')
        const edl = projectData(track, tokens)
        edlSchema.parse(JSON.parse(edl))
        return edl
      }
      default:
        throw new Error('Unknown export format')
    }
  })
}

/** Apply the suggestions that need no human ear, as in Studio's rough cut.
 * Everything else is returned for review and stays in the recording. There is
 * no sound here, so pauses are only shortened if the job says that they were
 * checked for voices, as `wordcut init --listen` does. */
export function roughCut(input: Job) {
  const job = jobSchema.parse(input)
  return withLanguage(job.locale ?? 'en', () => {
    const { tokens } = prepare(job)
    const reason = tr(
      '还没有听过这段停顿，里面可能有文稿漏掉的话',
      'Nobody has listened to this pause. It may hold words the transcript missed',
    )
    const rows = roughItems(tokens).map((row) =>
      row.kind === 'gap' && !row.reviewFirst && !job.listened ? { ...row, reviewFirst: true, reason } : row,
    )
    const safe = rows.filter((row) => !row.reviewFirst)
    const before = initial(tokens)
    let after = edit(before, roughAction(safe))
    // One proposal that cannot be applied must not stop the others.
    if (after === before) after = safe.reduce((h, row) => edit(h, roughAction([row])), before)
    const cut: number[] = []
    const edits: Operation[] = []
    after.tokens.forEach((t, index) => {
      if (t.deleted && !tokens[index].deleted) cut.push(index)
      if (t.keep !== undefined && t.keep !== tokens[index].keep)
        edits.push({ op: 'shorten', index, keep: t.keep })
    })
    if (cut.length) edits.unshift({ op: 'cut', indices: cut })
    const changed = new Set(
      edits.flatMap((e) => (e.op === 'cut' ? e.indices : e.op === 'shorten' ? [e.index] : [])),
    )
    const done = new Set(safe.filter((row) => changed.has(row.start)))
    return {
      job: { ...job, edits: [...(job.edits ?? []), ...edits] } as Job,
      applied: rows.filter((row) => done.has(row)),
      review: rows.filter((row) => !done.has(row)),
    }
  })
}

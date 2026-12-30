import { z } from 'zod'

const time = z.number().nonnegative()
const duration = z.number().positive()
const index = z.int().nonnegative()
const label = z
  .string()
  .trim()
  .min(1)
  // JSON Schema cannot express trim(), so also require visible content in the pattern.
  .regex(/^(?=[\s\S]*\S)[^\x00-\x1f\x7f]+$/u)
const name = label.max(255)
const sha256 = z.string().regex(/^[a-f0-9]{64}$/)
const word = z.strictObject({
  text: label,
  start: time,
  end: duration,
  speaker: label.optional(),
  reviewBefore: z.boolean().optional(),
  reviewAfter: z.boolean().optional(),
  unsure: z.boolean().optional(),
})
const media = z.strictObject({
  name,
  duration,
  sha256: sha256.optional(),
  video: z
    .strictObject({
      width: z.int().positive(),
      height: z.int().positive(),
      fps: z.number().positive().max(1000),
    })
    .optional(),
  audio: z
    .strictObject({ sampleRate: z.int().positive(), numberOfChannels: z.int().positive() })
    .optional(),
  picture: z.strictObject({ start: time, end: duration }).optional(),
  words: z.array(word).min(1).optional(),
  captions: z.string().min(1).optional(),
})
const indices = z.array(index).min(1)
const operation = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('cut'), indices }),
  z.strictObject({ op: z.literal('restore'), indices }),
  z.strictObject({ op: z.literal('correct'), index, to: label.max(120) }),
  z.strictObject({ op: z.literal('rename'), from: label, to: label.max(120) }),
  z.strictObject({ op: z.literal('shorten'), index, keep: duration, reviewed: z.boolean().optional() }),
  z.strictObject({ op: z.literal('reorder'), order: indices }),
  z.strictObject({ op: z.literal('undo') }),
  z.strictObject({ op: z.literal('redo') }),
])
export const jobSchema = z.strictObject({
  version: z.literal(1),
  title: label.max(120).optional(),
  locale: z.enum(['en', 'zh']).optional(),
  listened: z
    .boolean()
    .optional()
    .describe('The recordings were checked for voices without words, as by "wordcut init --listen"'),
  sources: z.array(media).min(1),
  // The Studio reader checks version-specific rules, including old backups.
  project: z.looseObject({ format: z.literal('wordcut-edl'), version: z.int().min(1).max(5) }).optional(),
  edits: z.array(operation).optional(),
})
export const formats = ['plan', 'txt', 'srt', 'vtt', 'fcpxml', 'xml', 'edl'] as const
export const optionsSchema = z.strictObject({
  fps: z.number().positive().optional(),
  paths: z.array(z.string()).optional(),
})
const asset = z.strictObject({ name, duration, sha256 })
const flag = z.boolean().optional()
const ms = z.int().min(-250).max(250)
const span = z.strictObject({
  asset: index,
  start: time,
  end: duration,
  noBorrow: z.literal(true).optional(),
})
const token = z.strictObject({
  kind: z.enum(['word', 'pause']),
  text: z.string(),
  start: time,
  end: duration,
  speaker: label,
  deleted: z.boolean(),
  protected: flag,
  originalText: z.string().optional(),
  originalPart: index.max(239).optional(),
  spaceBefore: flag,
  keep: duration.optional(),
  keepSide: z.enum(['start', 'end', 'both']).optional(),
  chapter: z
    .string()
    .min(1)
    .max(120)
    .regex(/^[^\x00-\x1f\x7f-\x9f\u2028\u2029]+$/u)
    .optional(),
  reviewBefore: flag,
  reviewAfter: flag,
  unsure: flag,
  breakBefore: flag,
  mediaOnly: flag,
  waveCut: flag,
  audible: flag,
  leadIn: time.optional(),
  trim: z.strictObject({ left: ms, right: ms, keep: time }).optional(),
})
const savedCut = z.strictObject({
  name: label.max(120),
  createdAt: index,
  hashes: z.array(sha256).min(1),
  document: z.strictObject({
    sequence: z.array(span).min(1),
    tokens: z.array(token).min(1),
  }),
})
export const edlSchema = z.strictObject({
  format: z.literal('wordcut-edl'),
  version: z.literal(5),
  title: label.max(120),
  audio: asset,
  assets: z.array(asset).min(1),
  sequence: z.array(span).min(1),
  tokens: z.array(token).min(1),
  versions: z.array(savedCut).max(10).optional(),
})
export type Job = z.infer<typeof jobSchema>
export type Operation = z.infer<typeof operation>
export type Format = (typeof formats)[number]
export type ExportOptions = z.infer<typeof optionsSchema>

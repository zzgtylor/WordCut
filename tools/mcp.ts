#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'
import { plan, exportEdit, roughCut } from '../src/sdk'
import { jobSchema, formats } from '../src/job'
import pkg from '../package.json'

// Only in-memory transformations. Deliberately no media paths, file API,
// process execution, network listener or credentials in this server.
const annotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
}
const inputSchema = z.strictObject({ job: jobSchema })
const timelines: readonly string[] = ['xml', 'fcpxml']
const exportSchema = z
  .strictObject({
    job: jobSchema,
    format: z.enum(formats),
    fps: z.number().positive().max(240).optional().describe('Frame rate for xml and fcpxml only'),
  })
  .refine(({ format, fps }) => fps === undefined || timelines.includes(format), {
    path: ['fps'],
    message: 'Use fps only with xml or fcpxml export',
  })
  // A Zod refinement alone does not expose this condition to MCP clients.
  .meta({
    if: { required: ['fps'] },
    then: { properties: { format: { enum: timelines } } },
  })
function respond(run: () => string) {
  try {
    return { content: [{ type: 'text' as const, text: run() }] }
  } catch (error) {
    return {
      isError: true,
      content: [
        { type: 'text' as const, text: error instanceof Error ? error.message : 'Invalid WordCut request' },
      ],
    }
  }
}

serveStdio(() => {
  const server = new McpServer({ name: 'wordcut', version: pkg.version }, { capabilities: { tools: {} } })
  server.registerTool(
    'wordcut_plan',
    {
      description:
        'Check a WordCut job and return edited clips, speakers, cues and tokens. Indices include pauses. Output contains deleted text.',
      annotations,
      inputSchema,
    },
    ({ job }) => respond(() => JSON.stringify(plan(job))),
  )
  server.registerTool(
    'wordcut_suggest',
    {
      description:
        'Suggest retakes, fillers and pauses in timed words. Returns proposed token ranges for human review. Does not apply them.',
      annotations,
      inputSchema,
    },
    ({ job }) => respond(() => JSON.stringify(plan(job).suggestions)),
  )
  server.registerTool(
    'wordcut_rough_cut',
    {
      description:
        'Return the job with all suggestions applied that need no listening, plus the ones left for a person to review. Pauses are only shortened in a job from "wordcut init --listen", which checks the recording for voices. Undo by dropping the added edits.',
      annotations,
      inputSchema,
    },
    ({ job }) => respond(() => JSON.stringify(roughCut(job))),
  )
  server.registerTool(
    'wordcut_export',
    {
      description:
        'Return text, subtitles, timeline XML or a project backup. Plan and EDL contain deleted words. EDL requires original SHA-256 values.',
      annotations,
      inputSchema: exportSchema,
    },
    ({ job, format, fps }) => respond(() => exportEdit(job, format, { fps })),
  )
  return server
})

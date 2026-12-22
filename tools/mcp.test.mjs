import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { plan, exportEdit, roughCut } from '../build/wordcut/index.js'
import job from '../examples/two-takes.json' with { type: 'json' }

test(
  'MCP stdio handshake, discovery, review and export agree with the installed SDK',
  { timeout: 20000 },
  async (t) => {
    const client = new Client({ name: 'wordcut-test', version: '1.0.0' })
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [resolve('build/wordcut/mcp.js')],
      stderr: 'pipe',
    })
    t.after(() => client.close())
    await client.connect(transport)
    const { tools } = await client.listTools()
    assert.deepEqual(tools.map((t) => t.name).sort(), [
      'wordcut_export',
      'wordcut_plan',
      'wordcut_rough_cut',
      'wordcut_suggest',
    ])
    for (const tool of tools) {
      assert.ok(tool.inputSchema.properties.job)
      assert.ok(tool.annotations.readOnlyHint)
    }
    const call = (name, args) => client.callTool({ name, arguments: args })
    const checked = await call('wordcut_plan', { job })
    assert.ok(!checked.isError, JSON.stringify(checked.content).slice(0, 200))
    assert.deepEqual(JSON.parse(checked.content[0].text), plan(job))
    const suggestions = await call('wordcut_suggest', { job: { ...job, edits: [] } })
    assert.deepEqual(JSON.parse(suggestions.content[0].text), plan({ ...job, edits: [] }).suggestions)
    const rough = await call('wordcut_rough_cut', { job: { ...job, edits: [] } })
    assert.deepEqual(JSON.parse(rough.content[0].text), roughCut({ ...job, edits: [] }))
    const exported = await call('wordcut_export', { job, format: 'vtt' })
    assert.equal(exported.content[0].text, exportEdit(job, 'vtt'))
    const bad = await call('wordcut_plan', { job: { ...job, edits: [{ op: 'cut', indices: [100] }] } })
    assert.equal(bad.isError, true)
    assert.match(bad.content[0].text, /index/)
    assert.equal((await call('wordcut_export', { job, format: 'txt' })).content[0].text, plan(job).text)
  },
)

test('MCP rejects an ignored subtitle fps like the CLI and supports XML fps', async (t) => {
  const client = new Client({ name: 'wordcut-test', version: '1.0.0' })
  t.after(() => client.close())
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve('build/wordcut/mcp.js')],
      stderr: 'pipe',
    }),
  )
  const { tools } = await client.listTools()
  const schema = tools.find((tool) => tool.name === 'wordcut_export').inputSchema
  assert.deepEqual(schema.if, { required: ['fps'] })
  assert.deepEqual(schema.then.properties.format.enum, ['xml', 'fcpxml'])
  // A tool host may only forward properties and required to a model.
  const { properties, required } = schema
  assert.match(properties.fps.description, /xml and fcpxml only/i)
  assert.equal(properties.fps.type, 'number')
  assert.equal(properties.fps.exclusiveMinimum, 0)
  assert.equal(properties.fps.maximum, 240)
  assert.ok(!required.includes('fps'))
  const withHash = { ...job, sources: job.sources.map((s) => ({ ...s, sha256: 'a'.repeat(64) })) }
  const run = (format, fps) =>
    client.callTool({ name: 'wordcut_export', arguments: { job: withHash, format, fps } })
  for (const format of ['txt', 'srt', 'vtt', 'edl', 'plan', 'xml', 'fcpxml']) {
    assert.ok(!(await run(format)).isError, format)
  }
  for (const format of ['txt', 'srt', 'vtt', 'edl', 'plan']) {
    const bad = await run(format, 25)
    assert.ok(bad.isError)
    assert.match(bad.content[0].text, /fps only with xml or fcpxml/i)
  }
  for (const format of ['xml', 'fcpxml']) {
    assert.match((await run(format, 240)).content[0].text, /<(xmeml|fcpxml)/)
    assert.match((await run(format, 29.97)).content[0].text, /<(xmeml|fcpxml)/)
    for (const fps of [0, -1, 241, '25', null]) assert.ok((await run(format, fps)).isError)
  }
  assert.equal((await run('srt')).content[0].text, exportEdit(job, 'srt'))
})

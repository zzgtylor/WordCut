import test from 'node:test'
import assert from 'node:assert/strict'
import type { Interactions } from '@google/genai/web'
import { parseTranscript, transcribe } from '../src/gemini'
import { setLanguage } from '../src/i18n'

const result = {
  status: 'completed',
  steps: [
    { type: 'user_input', content: [{ type: 'audio', uri: 'files/abc' }] },
    {
      type: 'model_output',
      content: [
        {
          type: 'text',
          text: '你好，',
          annotations: [
            {
              type: 'word_info',
              speaker: 'spk:0',
              start_offset: '0s',
              end_offset: '0.123s',
              start_index: 0,
              end_index: 6,
            },
            { type: 'word_info', text: '，' },
          ],
        },
        {
          type: 'text',
          text: '世界。',
          annotations: [
            {
              type: 'word_info',
              speaker: 'spk:1',
              start_offset: '0.9s',
              end_offset: '1.125s',
              text: '世界。',
            },
          ],
        },
      ],
    },
  ],
} satisfies Pick<Interactions.Interaction, 'status' | 'steps'>

const words = [
  { text: '你好，', start: 0, end: 0.123, speaker: '说话人 1' },
  { text: '世界。', start: 0.9, end: 1.125, speaker: '说话人 2' },
]

test('Gemini handles UTF-8 ranges, zero start, multiple text parts and speaker labels', () => {
  assert.deepEqual(parseTranscript(result), words)
})

test('Gemini rejects incomplete or untimed transcripts', () => {
  assert.throws(() => parseTranscript({ ...result, status: 'incomplete' }), /未完成/)
  assert.throws(() => parseTranscript({ status: 'completed', steps: [] }), /时间戳/)
  assert.throws(
    () =>
      parseTranscript({
        status: 'completed',
        steps: [
          {
            type: 'model_output',
            content: [{ type: 'text', text: '你好', annotations: [{ type: 'word_info', text: '你好' }] }],
          },
        ],
      }),
    /时间戳/,
  )
})

test('a completed interaction warns only when the unchecked tail exceeds 120 seconds', (t) => {
  const notices: string[] = []
  assert.deepEqual(
    parseTranscript(result, 121.125, (s) => notices.push(s)),
    words,
  )
  assert.equal(notices.length, 0)
  assert.deepEqual(
    parseTranscript(result, 121.126, (s) => notices.push(s)),
    words,
  )
  assert.match(notices[0], /转写可能提前结束/)
  setLanguage('en')
  t.after(() => setLanguage('zh'))
  const parsed = parseTranscript(result, 900, (s) => notices.push(s))
  assert.equal(parsed[0].speaker, 'Speaker 1')
  assert.match(notices[1], /899 seconds/)
  assert.throws(() => parseTranscript({ ...result, status: 'incomplete' }), /did not finish/)
})

test('cancelling reports when removal of the uploaded audio could not be confirmed', async (t) => {
  const host = 'https://generativelanguage.googleapis.com'
  const controller = new AbortController()
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, options?: RequestInit) => {
    const req = new Request(input, options)
    if (req.url === host + '/upload/v1beta/files')
      return Response.json({}, { headers: { 'x-goog-upload-url': host + '/upload/session' } })
    if (req.url.startsWith(host + '/upload/session')) {
      controller.abort()
      return Response.json(
        { file: { name: 'files/abc', uri: host + '/v1beta/files/abc', state: 'ACTIVE' } },
        { headers: { 'x-goog-upload-status': 'final' } },
      )
    }
    return Response.json({ error: { code: 403, message: 'redact-this' } }, { status: 403 })
  })
  const warnings: string[] = []
  await assert.rejects(
    transcribe(
      new File(['test'], 'a.wav'),
      'redact-this',
      () => {},
      controller.signal,
      90,
      (s) => warnings.push(s),
    ),
    { name: 'AbortError' },
  )
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /48/)
  assert.doesNotMatch(warnings[0], /redact-this/)
})

// Exercise the browser SDK end to end with only the network boundary mocked.
for (const scenario of ['short', 'long', 'processing', 'failure', 'cancel'] as const) {
  test('Gemini browser SDK uploads, transcribes and cleans up: ' + scenario, async (t) => {
    const host = 'https://generativelanguage.googleapis.com'
    const fileURI = host + '/v1beta/files/abc'
    const controller = new AbortController()
    const calls: Request[] = []
    t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, options?: RequestInit) => {
      const req = new Request(input, options)
      calls.push(req)
      if (req.url === host + '/upload/v1beta/files') {
        return Response.json({}, { headers: { 'x-goog-upload-url': host + '/upload/session' } })
      }
      if (req.url.startsWith(host + '/upload/session')) {
        if (scenario === 'cancel') controller.abort()
        return Response.json(
          {
            file: {
              name: 'files/abc',
              uri: fileURI,
              state: scenario === 'processing' ? 'PROCESSING' : 'ACTIVE',
            },
          },
          {
            headers: { 'x-goog-upload-status': 'final' },
          },
        )
      }
      if (req.url === fileURI && req.method === 'GET') {
        return Response.json({ name: 'files/abc', uri: fileURI, state: 'ACTIVE' })
      }
      if (req.url === host + '/v1beta/interactions') {
        if (scenario === 'failure') {
          return Response.json({ error: { code: 429, message: 'redact-this' } }, { status: 429 })
        }
        return Response.json({ ...result, id: 'abc', model: 'gemini-transcribe-1' })
      }
      if (req.url === fileURI && req.method === 'DELETE') return Response.json({})
      return Response.json({}, { status: 400 })
    })

    const file = new File(['test'], '示例.m4a', { type: 'audio/mp4' })
    const warnings: string[] = []
    const pending = transcribe(
      file,
      'redact-this',
      () => {},
      controller.signal,
      scenario === 'long' ? 901 : 90,
      (s) => warnings.push(s),
    )
    if (scenario === 'cancel') await assert.rejects(pending, { name: 'AbortError' })
    else if (scenario === 'failure')
      await assert.rejects(pending, (error) => {
        assert.match(String(error), /配额/)
        assert.doesNotMatch(String(error), /redact-this/)
        return true
      })
    else assert.deepEqual(await pending, words)
    assert.equal(warnings.length, scenario === 'long' ? 1 : 0)
    assert.equal(calls.at(-1)?.method, 'DELETE')
    assert.equal(calls.at(-1)?.url, fileURI)
    assert.ok(calls.every((req) => !req.url.includes('redact-this')))
    if (scenario === 'cancel') {
      assert.equal(calls.length, 3)
      return
    }
    assert.equal(calls.length, scenario === 'processing' ? 5 : 4)
    if (scenario === 'processing') assert.equal(calls[2].method, 'GET')
    const interaction = calls.at(-2)!
    assert.equal(interaction.headers.get('x-goog-api-key'), 'redact-this')
    const request = await interaction.json()
    assert.equal(request.model, 'gemini-transcribe-1')
    assert.equal(request.store, false)
    assert.deepEqual(request.input, [{ type: 'audio', uri: fileURI, mime_type: 'audio/m4a' }])
    assert.deepEqual(request.generation_config.transcription_config.mode, {
      type: 'verbatim',
      timestamp_granularities: ['word'],
      ...(scenario === 'long' ? {} : { diarization_mode: 'speaker' }),
    })
  })
}

import test from 'node:test'
import assert from 'node:assert/strict'
import { recordUnexpectedRequests } from '../e2e/browserRequests'

test('browser checks allow reads only from the configured origin, including on a second test port', () => {
  const unexpected: string[] = []
  const inspect = recordUnexpectedRequests('http://127.0.0.1:43675/WordCut/', unexpected)
  const send = (url: string, method = 'GET') => inspect({ url: () => url, method: () => method })
  const sample = 'http://127.0.0.1:43675/WordCut/demo.mp3'
  send(sample)
  send('blob:http://127.0.0.1:43675/file')
  send('data:text/plain,example')
  assert.deepEqual(unexpected, [])
  const crossPort = 'http://127.0.0.1:4198/WordCut/demo.mp3'
  const elsewhere = 'https://example.org/'
  const tls = 'https://127.0.0.1:43675/'
  send(crossPort)
  send(elsewhere)
  send(tls)
  send(sample, 'POST')
  assert.deepEqual(unexpected, [crossPort, elsewhere, tls, sample])
  assert.throws(() => recordUnexpectedRequests(undefined, []))
  assert.throws(() => recordUnexpectedRequests('file:///index.html', []))
})

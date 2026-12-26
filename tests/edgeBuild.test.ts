import assert from 'node:assert/strict'
import { test } from 'node:test'
import { describeParts } from '../scripts/edgeModels'
import { createHash } from 'node:crypto'
test('a revisioned model is split reproducibly, including the final short piece', () => {
  const hash = (s: string) => createHash('sha256').update(s).digest('hex')
  const bytes = new TextEncoder().encode('abcd12')
  assert.deepEqual(describeParts(bytes, hash('abcd12'), 4), [
    { size: 4, hash: hash('abcd') },
    { size: 2, hash: hash('12') },
  ])
  assert.throws(() => describeParts(bytes, hash('abcd13'), 4))
})

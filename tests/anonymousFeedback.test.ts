import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { onRequest } from '../functions/api/feedback'
import { version } from '../package.json'
const origin = 'https://editor.example'
const input = { task: 'export', result: 'ok', device: 'other', length: '' }
const send = (data: unknown, db?: DatabaseSync, site = origin) =>
  onRequest({
    request: new Request(origin + '/api/feedback', {
      method: 'POST',
      headers: { origin: site, 'content-type': 'application/json' },
      body: JSON.stringify(data),
    }),
    env: {
      FEEDBACK: db && {
        prepare: (sql: string) => ({
          bind: (...values: string[]) => ({ run: async () => db.prepare(sql).run(...values) }),
        }),
      },
    },
  })
test('the feedback endpoint counts only reviewed choices and never stores a recording or a visitor id', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(readFileSync('scripts/feedback.sql', 'utf8'))
  for (let n = 0; n < 2; n++) {
    const r = await send(input, db)
    assert.equal(r.status, 204)
    assert.equal(r.headers.get('cache-control'), 'no-store')
  }
  assert.deepEqual(
    db
      .prepare('select * from feedback')
      .all()
      .map((r) => ({ ...r })),
    [{ version, task: 'export', result: 'ok', device: 'other', duration: '', votes: 2 }],
  )
  assert.equal(
    (await send({ ...input, task: 'word', result: 'conflict', device: 'firefox', length: 'long' }, db))
      .status,
    204,
  )
})
test('do not tally private text, mismatched options, a bad origin, or an unbound database', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(readFileSync('scripts/feedback.sql', 'utf8'))
  for (const data of [
    null,
    [],
    { ...input, task: 'toString' },
    { ...input, task: '__proto__' },
    { ...input, result: 'rotated' },
    { ...input, device: 42 },
    { ...input, device: 'Customer name' },
    { ...input, transcript: 'a song' },
    { ...input, length: 'x'.repeat(900) },
  ]) {
    const res = await send(data, db)
    assert.ok([400, 413].includes(res.status))
  }
  assert.equal((await send(input, db, 'https://elsewhere.example')).status, 403)
  assert.equal((await send(input)).status, 503)
  assert.equal(db.prepare('select count(*) as n from feedback').get()?.n, 0)
})
test('HEAD checks the deployed counter schema without adding a response', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const check = () =>
    onRequest({
      request: new Request(origin + '/api/feedback', { method: 'HEAD' }),
      env: {
        FEEDBACK: { prepare: (sql) => ({ bind: () => ({ run: async () => db.prepare(sql).all() }) }) },
      },
    })
  assert.equal((await check()).status, 503)
  db.exec(readFileSync('scripts/feedback.sql', 'utf8'))
  assert.equal((await check()).status, 204)
  assert.equal(db.prepare('select count(*) as n from feedback').get()?.n, 0)
})

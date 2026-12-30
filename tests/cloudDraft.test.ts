import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cloudGateway, type Bindings } from '../cloud/worker'
import { type DraftSpace } from '../cloud/store'
import { readDraft, saveDraft, deleteDraft, type DraftFetch, details } from '../src/cloudDraft'
import { partSize, parseTicket, DRAFT_PART, DRAFT_LIMIT } from '../src/draftProtocol'

const origin = 'https://studio.test'
const endpoint = '/api/cloud/drafts'
async function space() {
  const files = new Map<string, { body: ArrayBuffer; expiration: number }>()
  const db: DraftSpace = {
    async put(k, body, { expiration }) {
      files.set(k, { body, expiration })
    },
    async get(k) {
      return files.get(k)?.body ?? null
    },
    async delete(k) {
      files.delete(k)
    },
  }
  const env: Bindings = { WORDCUT_ACCESS: 'example-'.repeat(5), DRAFTS: db }
  const call = (path: string, init: RequestInit) => cloudGateway(new Request(origin + path, init), env)
  const cookie = (
    await call('/api/cloud/unlock', {
      method: 'POST',
      headers: { origin, Authorization: 'Bearer ' + env.WORDCUT_ACCESS },
    })
  ).headers
    .get('set-cookie')!
    .split(';')[0]
  const log: string[] = []
  const request =
    (user = true): DraftFetch =>
    async (path, init) => {
      assert.equal(path, endpoint)
      const headers = new Headers(init.headers)
      log.push(path + JSON.stringify([...headers]))
      headers.set('Origin', origin)
      if (user) headers.set('cookie', cookie)
      const response = await call(path, { ...init, headers })
      assert.match(response.headers.get('cache-control')!, /no-store/)
      return response
    }
  return { files, log, request, call, cookie }
}
const noop = () => {}
test('one explicit save encrypts each piece independently, permits device transfer and expires at 24 hours', async () => {
  const { files, log, request } = await space()
  const signal = new AbortController().signal
  const original = new Blob(['UNIQUE private project', new Uint8Array(DRAFT_PART), 'private word 2'])
  const now = Math.floor(Date.now() / 1000)
  const receipt = await saveDraft(original, signal, noop, request())
  const { expires, size } = details(receipt.code)
  assert.ok(expires >= now + 86400 && expires <= Math.floor(Date.now() / 1000) + 86400)
  assert.equal(size, original.size)
  assert.equal(files.size, 2)
  const rawKey = receipt.code.split('.').at(-1)!
  assert.equal(
    log.some((s) => s.includes(rawKey)),
    false,
  )
  for (const [path, { body, expiration }] of files) {
    assert.equal(expiration, expires)
    assert.ok(!path.includes(rawKey))
    assert.ok(!Buffer.from(body).includes('private'))
  }
  const opened = await readDraft(' ' + receipt.code + ' ', signal, noop, request(false))
  assert.equal(opened.size, original.size)
  assert.ok(Buffer.from(await opened.arrayBuffer()).equals(Buffer.from(await original.arrayBuffer())))
  const bad = receipt.code.slice(0, -43) + (rawKey[0] === 'A' ? 'B' : 'A') + rawKey.slice(1)
  await assert.rejects(readDraft(bad, signal, noop, request()), /damaged/)
  const part = [...files.values()][0]
  new Uint8Array(part.body)[13] ^= 1
  await assert.rejects(readDraft(receipt.code, signal, noop, request()), /damaged/)
  await assert.rejects(deleteDraft(receipt.code, signal, request(false)), /locked/)
  assert.equal(files.size, 2)
  await deleteDraft(receipt.code, signal, request())
  assert.equal(files.size, 0)
  await assert.rejects(readDraft(receipt.code, signal, noop, request(false)), /missing/)
})
test('tickets are explicit, bounded and cannot be extended, forged or used across origins', async (t) => {
  const { files, request, call, cookie } = await space()
  for (const size of ['0', 'NaN', String(DRAFT_LIMIT + 1)]) {
    assert.equal(
      (await request()(endpoint, { method: 'POST', headers: { 'X-WordCut-Size': size } })).status,
      400,
    )
  }
  const init = { method: 'POST', headers: { 'X-WordCut-Size': '15' } }
  assert.equal((await request(false)(endpoint, init)).status, 401)
  assert.equal(
    (
      await call(endpoint, {
        ...init,
        headers: { ...init.headers, cookie, origin: 'https://foreign.example' },
      })
    ).status,
    403,
  )
  const { ticket } = await (await request()(endpoint, init)).json()
  const part = { 'X-WordCut-Draft': ticket, 'X-WordCut-Part': '0' }
  assert.equal((await request()(endpoint, { method: 'PUT', headers: part, body: 'x' })).status, 400)
  assert.equal(
    (await request()(endpoint, { method: 'GET', headers: { ...part, 'X-WordCut-Part': '1' } })).status,
    400,
  )
  assert.equal(
    (
      await request(false)(endpoint, {
        method: 'GET',
        headers: { ...part, 'X-WordCut-Draft': ticket + 'a' },
      })
    ).status,
    403,
  )
  assert.equal(files.size, 0)
  const ac = new AbortController()
  const receipt = await saveDraft(new Blob(['speech']), ac.signal, noop, request())
  const time = details(receipt.code).expires
  t.mock.method(Date, 'now', () => time * 1000)
  await assert.rejects(readDraft(receipt.code, ac.signal, noop, request(false)), /expired/)
  assert.equal((await request(false)(endpoint, { method: 'GET', headers: part })).status, 410)
})
test('cancelled and interrupted uploads never produce a recovery code or leave completed chunks behind', async () => {
  const { files, request, log } = await space()
  const c = new AbortController()
  const original = new Blob([new Uint8Array(DRAFT_PART + 5)])
  await assert.rejects(
    saveDraft(original, c.signal, () => c.abort(), request()),
    { name: 'AbortError' },
  )
  assert.equal(files.size, 0)
  await assert.rejects(saveDraft(new Blob([]), new AbortController().signal, noop, request()), /limit/)
  const before = log.length
  for (const wrong of ['', 'https://other/site', 'WC1.', 'A'.repeat(300)])
    assert.throws(() => details(wrong), /code/)
  assert.equal(log.length, before)
  const unreliable: DraftFetch = (path, init) =>
    init.method === 'PUT' ? Promise.resolve(new Response('', { status: 503 })) : request()(path, init)
  await assert.rejects(saveDraft(original, new AbortController().signal, noop, unreliable), /storage/)
  assert.equal(files.size, 0)
})

test('storage budgets are exact at each boundary including authentication overhead', async () => {
  const { request } = await space()
  for (const size of [1, DRAFT_PART - 1, DRAFT_PART, DRAFT_PART + 1, DRAFT_LIMIT]) {
    const reply = await request()(endpoint, { method: 'POST', headers: { 'X-WordCut-Size': String(size) } })
    const { parts } = parseTicket((await reply.json()).ticket)
    assert.equal(parts, Math.ceil(size / DRAFT_PART))
    assert.equal(
      Array.from({ length: parts }, (_, i) => partSize(size, i)).reduce((a, b) => a + b),
      size + 28 * parts,
    )
  }
})
test('a lost write acknowledgement is verified by matching the ciphertext, never resubmitted', async () => {
  const { request } = await space()
  const original = new Blob(['interrupted save'])
  const events: string[] = []
  const ac = new AbortController()
  const send: DraftFetch = async (path, init) => {
    events.push(init.method!)
    const r = await request()(path, init)
    if (init.method === 'PUT') throw new TypeError('connection dropped after write')
    return r
  }
  const progress: number[] = []
  const saved = await saveDraft(original, ac.signal, (n) => progress.push(n), send)
  assert.deepEqual(events, ['POST', 'PUT', 'GET'])
  assert.deepEqual(progress, [1])
  assert.equal(
    await (await readDraft(saved.code, ac.signal, noop, request(false))).text(),
    'interrupted save',
  )
})
test('failed verification after a lost response retains the original failure and attempts cleanup', async () => {
  const { request } = await space()
  const events: string[] = []
  const send: DraftFetch = async (path, init) => {
    events.push(init.method!)
    if (init.method === 'GET') return new Response(new Uint8Array(31))
    if (init.method === 'PUT') throw new TypeError('offline')
    if (init.method === 'DELETE') throw Error('cleanup unavailable')
    return request()(path, init)
  }
  await assert.rejects(
    saveDraft(new Blob(['abc']), new AbortController().signal, () => assert.fail(), send),
    /network/,
  )
  assert.deepEqual(events, ['POST', 'PUT', 'GET', 'DELETE'])
})
test('a transient read is retried once, a permanent failure or cancellation is not', async () => {
  const { request } = await space()
  const ac = new AbortController()
  const { code } = await saveDraft(new Blob(['recording']), ac.signal, noop, request())
  let attempts = 0
  const opened = await readDraft(code, ac.signal, noop, (path, init) => {
    attempts++
    if (attempts === 1) return Promise.resolve(new Response('', { status: 502 }))
    return request(false)(path, init)
  })
  assert.equal(await opened.text(), 'recording')
  assert.equal(attempts, 2)
  for (const status of [401, 403, 404, 410, 503, 504]) {
    attempts = 0
    await assert.rejects(
      readDraft(code, ac.signal, noop, async () => {
        attempts++
        return new Response('', { status })
      }),
    )
    assert.equal(attempts, status === 504 ? 2 : 1)
  }
  attempts = 0
  await assert.rejects(
    readDraft(code, ac.signal, noop, async () => {
      attempts++
      ac.abort()
      throw new TypeError('network')
    }),
    { name: 'AbortError' },
  )
  assert.equal(attempts, 1)
})
test('the shorter upload window is distinct from the 24-hour recovery deadline', async () => {
  const { request } = await space()
  await assert.rejects(
    saveDraft(new Blob(['test']), new AbortController().signal, noop, async (path, init) => {
      if (init.method === 'PUT') return new Response('', { status: 410 })
      return request()(path, init)
    }),
    /upload-timeout/,
  )
})

test('a downloaded recovery file can be imported locally without reading arbitrary files or starting a transfer', async () => {
  const { readRecoveryFile } = await import('../src/cloudDraft')
  const { request, log } = await space()
  const signal = new AbortController().signal
  const { code } = await saveDraft(new Blob(['test']), signal, noop, request())
  const count = log.length
  for (const text of [code, code + '\n', '\ufeff' + code + '\r\n']) {
    assert.equal(await readRecoveryFile(new File([text], 'WordCut-recovery.txt')), code)
  }
  for (const text of ['', code + '\n' + code, 'https://example.test/' + code, 'garbled']) {
    await assert.rejects(readRecoveryFile(new File([text], 'test.txt')), /code-file/)
  }
  const huge = new File(['x'.repeat(1024)], 'recording.wav')
  huge.text = () => {
    throw Error('should not read')
  }
  await assert.rejects(readRecoveryFile(huge), /code-file/)
  assert.equal(log.length, count)
})

test('unsaved local edits defer cloud draft download until resolved, and backing up never drops a decrypted package or bypasses ImportDialog', async () => {
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { withLanguage } = await import('../src/i18n')
  const { tokenize } = await import('../src/edl')
  const { VaultDialog } = await import('../src/VaultDialog')
  const { initialSwitchGuard, stepSwitchGuard } = await import('../src/SaveGuard')
  const { request } = await space()
  const signal = new AbortController().signal
  const payload = new Blob(['recovered cloud zip package'])
  const receipt = await saveDraft(payload, signal, noop, request())

  let getCount = 0
  const countedFetch: DraftFetch = async (path, init) => {
    if ((init.method ?? 'GET') === 'GET') getCount++
    return request(false)(path, init)
  }

  const tokens = tokenize([{ text: 'Hello', start: 0, end: 1, speaker: 'Host' }], 2)
  const stubTrack = {
    title: 'Local Unsaved Cut',
    name: 'local.wav',
    hash: 'a'.repeat(64),
    duration: 2,
    demo: false,
    file: new File(['audio'], 'local.wav', { type: 'audio/wav' }),
    buffer: {
      sampleRate: 8000,
      numberOfChannels: 1,
      length: 16000,
      duration: 2,
      peaks: new Float32Array(8),
      read: async () => [new Float32Array(0)],
    },
  }

  const zhRead = withLanguage('zh', () =>
    renderToStaticMarkup(
      createElement(VaultDialog, {
        track: stubTrack,
        tokens,
        connected: true,
        unavailable: false,
        hasUnsaved: true,
        initialMode: 'read',
        initialCode: receipt.code,
        close: noop,
        open: noop,
      }),
    ),
  )
  assert.match(zhRead, /未保存/)
  const enRead = withLanguage('en', () =>
    renderToStaticMarkup(
      createElement(VaultDialog, {
        track: stubTrack,
        tokens,
        connected: true,
        unavailable: false,
        hasUnsaved: true,
        initialMode: 'read',
        initialCode: receipt.code,
        close: noop,
        open: noop,
      }),
    ),
  )
  assert.match(enRead, /unsaved/i)
  assert.equal(getCount, 0)

  // Step 1: User clicks Decrypt while local edits are unsaved -> SaveGuard opens BEFORE any cloud download.
  let step = stepSwitchGuard(initialSwitchGuard(), {
    type: 'request-vault-decrypt',
    code: receipt.code,
    pending: true,
  })
  assert.equal(step.modal, 'guard')
  assert.equal(step.state.switchTo, 'vault')
  assert.equal(step.state.vault.code, receipt.code)
  assert.equal(getCount, 0)

  // Step 2: User clicks Back up JSON in SaveGuard -> opens ExportDialog without losing recovery code or target.
  step = stepSwitchGuard(step.state, { type: 'start-backup' })
  assert.equal(step.modal, 'export')
  assert.equal(step.state.backup, true)
  assert.equal(step.state.switchTo, 'vault')
  assert.equal(step.state.vault.code, receipt.code)

  // Cancelling ExportDialog returns to SaveGuard instead of losing the pending restore.
  const cancelledExport = stepSwitchGuard(step.state, { type: 'cancel-export' })
  assert.equal(cancelledExport.modal, 'guard')
  assert.equal(cancelledExport.state.switchTo, 'vault')
  assert.equal(cancelledExport.state.vault.code, receipt.code)

  // Completing the backup approves the guard and resumes VaultDialog with autoRead.
  step = stepSwitchGuard(step.state, { type: 'finish-backup' })
  assert.equal(step.modal, 'vault')
  assert.equal(step.state.guardApproved, true)
  assert.equal(step.state.vault.code, receipt.code)
  assert.equal(step.state.vault.autoRead, true)

  // VaultDialog now downloads & decrypts ONCE, then stages the file for ImportDialog user confirmation.
  step = stepSwitchGuard(step.state, { type: 'vault-read-started' })
  const decrypted = await readDraft(step.state.vault.code, signal, noop, countedFetch)
  assert.equal(getCount, 1)
  step = stepSwitchGuard(step.state, {
    type: 'stage-import',
    files: [decrypted],
    device: true,
    recovered: true,
    pending: true,
  })
  assert.equal(step.modal, 'import')
  assert.equal(step.device, true)
  assert.equal(step.state.stagedImport?.files[0], decrypted)

  // Step 3: Even if a new edit makes pending=true AFTER decryption, backing up JSON or cancelling SaveGuard never drops the decrypted package or causes a second download.
  step = stepSwitchGuard(step.state, { type: 'edit-made' })
  step = stepSwitchGuard(step.state, {
    type: 'stage-import',
    files: [decrypted],
    device: true,
    recovered: true,
    pending: true,
  })
  assert.equal(step.modal, 'guard')
  step = stepSwitchGuard(step.state, { type: 'start-backup' })
  assert.equal(step.modal, 'export')
  assert.equal(step.state.stagedImport?.files[0], decrypted)
  assert.equal(step.state.recoveredDraft, decrypted)

  const afterBackup = stepSwitchGuard(step.state, { type: 'finish-backup' })
  assert.equal(afterBackup.modal, 'import')
  assert.equal(afterBackup.state.stagedImport?.files[0], decrypted)
  assert.equal(getCount, 1)

  const afterCancel = stepSwitchGuard(step.state, { type: 'cancel-guard' })
  assert.equal(afterCancel.state.recoveredDraft, decrypted)
  const recoveredHtml = withLanguage('en', () =>
    renderToStaticMarkup(
      createElement(VaultDialog, {
        track: stubTrack,
        tokens,
        connected: true,
        unavailable: false,
        initialMode: 'read',
        recovered: afterCancel.state.recoveredDraft,
        close: noop,
        open: noop,
      }),
    ),
  )
  assert.match(recoveredHtml, /decrypted draft/i)
  assert.equal(getCount, 1)
})

test('checkedDraft and VaultDialog migrate only portable named versions for active sources, never upload unused media, and surface clear scope notes', async () => {
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { withLanguage } = await import('../src/i18n')
  const { tokenize } = await import('../src/edl')
  const { fromTrack } = await import('../src/sequence')
  const { openDocument, fingerprint } = await import('../src/project')
  const { checkedDraft } = await import('../src/cloudProject')
  const { packProject, unpackProject } = await import('../src/projectPackage')
  const { versionFor } = await import('../src/studio')
  const { VaultDialog } = await import('../src/VaultDialog')
  const { request } = await space()
  const signal = new AbortController().signal

  const unusedFile = new File(['unused historical take'], 'unused.wav', { type: 'audio/wav' })
  const activeFile = new File(['kept active interview'], 'active.wav', { type: 'audio/wav' })
  const unusedHash = await fingerprint(unusedFile)
  const activeHash = await fingerprint(activeFile)

  const buffer = {
    sampleRate: 8000,
    numberOfChannels: 1,
    length: 16000,
    duration: 2,
    peaks: new Float32Array(8),
    read: async () => [new Float32Array(0)],
  }
  const unusedTrack = {
    title: 'Unused',
    name: unusedFile.name,
    hash: unusedHash,
    duration: 2,
    demo: false,
    file: unusedFile,
    buffer,
  }
  const activeTrack = {
    title: 'Active',
    name: activeFile.name,
    hash: activeHash,
    duration: 2,
    demo: false,
    file: activeFile,
    buffer,
  }
  const tokens = tokenize([{ text: 'Kept', start: 0, end: 1.5, speaker: 'Host' }], 2)
  const editedTrack = {
    ...unusedTrack,
    title: 'Cloud Interview',
    assets: [unusedTrack, activeTrack],
    sequence: [{ asset: 1, start: 0, end: 2 }],
  }
  const portableVersion = {
    name: 'Tight intro',
    createdAt: 1000,
    hashes: [activeHash],
    document: fromTrack(tokens, 2),
  }
  const omittedVersion = {
    name: 'With old take',
    createdAt: 900,
    hashes: [unusedHash, activeHash],
    document: {
      tokens,
      sequence: [
        { asset: 0, start: 0, end: 1 },
        { asset: 1, start: 0, end: 1 },
      ],
    },
  }

  const checked = checkedDraft(editedTrack, tokens, [portableVersion, omittedVersion])
  assert.deepEqual(checked.assets, [activeTrack])
  assert.deepEqual(
    checked.portable.map((v) => v.name),
    ['Tight intro'],
  )
  assert.deepEqual(
    checked.omitted.map((v) => v.name),
    ['With old take'],
  )

  const zip = await packProject(
    checked.document,
    checked.assets.map((t) => t.file),
    signal,
  )
  const receipt = await saveDraft(zip, signal, noop, request())
  const downloaded = await readDraft(receipt.code, signal, noop, request(false))
  const unpacked = await unpackProject(downloaded, signal)
  assert.deepEqual(
    unpacked.map((f) => f.name),
    ['project.wordcut.json', 'active.wav'],
  )
  const reopened = openDocument(JSON.parse(await unpacked[0].text()), activeTrack)
  assert.equal(reopened.versions?.length, 1)
  assert.equal(reopened.versions?.[0].name, 'Tight intro')
  assert.deepEqual(versionFor(reopened.versions![0], [activeTrack]).tokens, tokens)

  const zhSave = withLanguage('zh', () =>
    renderToStaticMarkup(
      createElement(VaultDialog, {
        track: editedTrack,
        tokens,
        versions: [portableVersion, omittedVersion],
        connected: true,
        unavailable: false,
        close: noop,
        open: noop,
      }),
    ),
  )
  assert.match(zhSave, /包含 1 个历史版本/)
  assert.match(zhSave, /1 个版本.*仅留在本机/)

  const enSave = withLanguage('en', () =>
    renderToStaticMarkup(
      createElement(VaultDialog, {
        track: editedTrack,
        tokens,
        versions: [portableVersion, omittedVersion],
        connected: true,
        unavailable: false,
        close: noop,
        open: noop,
      }),
    ),
  )
  assert.match(enSave, /Includes 1 saved version/)
  assert.match(enSave, /1 referencing other unbundled media stays on this device/)
})

test('closing a switch consumes consent even without a new edit', async () => {
  const { initialSwitchGuard, stepSwitchGuard } = await import('../src/SaveGuard')
  for (const target of ['import', 'drafts', 'vault'] as const) {
    const guard = stepSwitchGuard(
      initialSwitchGuard(),
      target === 'vault'
        ? { type: 'request-vault-decrypt', code: 'draft', pending: true }
        : { type: 'request-switch', target, pending: true },
    )
    assert.equal(guard.modal, 'guard')
    const backup = stepSwitchGuard(guard.state, { type: 'start-backup' })
    assert.equal(stepSwitchGuard(backup.state, { type: 'cancel-export' }).modal, 'guard')
    for (const approved of [
      stepSwitchGuard(guard.state, { type: 'discard-unsaved' }),
      stepSwitchGuard(backup.state, { type: 'finish-backup' }),
    ]) {
      assert.equal(approved.modal, target)
      for (const type of ['close-modal', 'cancel-guard', 'cancel-export'] as const) {
        const closed = stepSwitchGuard(approved.state, { type })
        assert.equal(closed.modal, null)
        assert.equal(closed.state.guardApproved, false)
        for (const next of ['drafts', 'import'] as const) {
          assert.equal(
            stepSwitchGuard(closed.state, {
              type: 'request-switch',
              target: next,
              pending: true,
            }).modal,
            'guard',
          )
        }
      }
    }
  }
})

test('only a vault continuation can consume switch approval, exactly once', async () => {
  const { initialSwitchGuard, stepSwitchGuard } = await import('../src/SaveGuard')
  const request = { type: 'request-vault-decrypt', code: 'draft', pending: true } as const
  const guard = stepSwitchGuard(initialSwitchGuard(), request)
  const approved = stepSwitchGuard(guard.state, { type: 'discard-unsaved' }).state
  const changed = stepSwitchGuard(approved, { type: 'set-vault-code', code: 'different' })
  assert.equal(changed.state.guardApproved, false)
  const stage = {
    type: 'stage-import' as const,
    files: [new File(['x'], 'x.json')],
    device: true,
    pending: true,
  }
  assert.equal(stepSwitchGuard(approved, stage).modal, 'guard')
  assert.equal(stepSwitchGuard(approved, request).modal, 'guard')
  assert.equal(
    stepSwitchGuard(approved, { type: 'request-switch', target: 'drafts', pending: true }).modal,
    'guard',
  )
  const opened = stepSwitchGuard(approved, { ...stage, recovered: true })
  assert.equal(opened.modal, 'import')
  assert.equal(opened.state.guardApproved, false)
  assert.equal(stepSwitchGuard(opened.state, { ...stage, recovered: true }).modal, 'guard')
})

test('a different vault read cannot authorize a previously staged draft', async () => {
  const { initialSwitchGuard, stepSwitchGuard } = await import('../src/SaveGuard')
  const draft = new File(['A'], 'draft.zip')
  const resume = { type: 'stage-import' as const, files: [draft], device: true, recovered: true, pending: true }
  const request = { type: 'request-vault-decrypt', code: 'B', pending: true } as const
  const guard = stepSwitchGuard({ ...initialSwitchGuard(), recoveredDraft: draft }, request)
  const backup = stepSwitchGuard(guard.state, { type: 'start-backup' })
  for (const approval of [
    stepSwitchGuard(guard.state, { type: 'discard-unsaved' }),
    stepSwitchGuard(backup.state, { type: 'finish-backup' }),
  ]) {
    const reading = stepSwitchGuard(approval.state, { type: 'vault-read-started' })
    assert.equal(stepSwitchGuard(reading.state, resume).modal, 'guard')
    for (const action of [
      { type: 'vault-read-failed' },
      { type: 'close-modal' },
      { type: 'set-vault-code', code: 'C' },
    ] as const) {
      const stopped = stepSwitchGuard(reading.state, action).state
      assert.equal(stopped.guardApproved, false)
      assert.equal(stopped.recoveredDraft, draft)
      assert.equal(stepSwitchGuard(stopped, request).modal, 'guard')
      assert.equal(stepSwitchGuard(stopped, resume).modal, 'guard')
    }
  }
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stageAudio, cleanAudioFiles, wavParts } from '../src/audioDownload'
function folder(onStorage?: (step: string) => void) {
  const removed: string[] = []
  let aborted = 0,
    closed = 0
  const bytes: BlobPart[] = []
  const dir = {
    async getFileHandle(name: string) {
      onStorage?.('handle')
      return {
        async createWritable() {
          onStorage?.('open')
          return new WritableStream<Uint8Array>({
            write(b) {
              bytes.push(new Uint8Array(b))
            },
            close() {
              closed++
            },
            abort() {
              aborted++
            },
          })
        },
        async getFile() {
          onStorage?.('read')
          return new File(bytes, name)
        },
      }
    },
    async removeEntry(name: string) {
      removed.push(name)
    },
    async *keys() {
      yield 'notes.wav'
      yield '0-other.wav'
      yield '0-0123456789abcdef.wav'
      yield Date.now() + '-0123456789abcdef.mp3'
    },
  } as unknown as FileSystemDirectoryHandle
  return { dir, removed, closed: () => closed, aborted: () => aborted }
}
test('private storage failures explain WAV sections without masking decoder errors', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  try {
    for (const failure of ['directory', 'handle', 'open', 'read', 'decoder']) {
      const transient = new DOMException('transient failure', 'UnknownError')
      const check = (step: string) => {
        if (step === failure) throw transient
      }
      const f = folder(check)
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
          storage: {
            getDirectory: async () => {
              check('directory')
              return { getDirectoryHandle: async () => f.dir }
            },
          },
        },
      })
      await assert.rejects(
        stageAudio(
          'wav',
          new AbortController().signal,
          async (stream) => {
            check('decoder')
            await stream.close()
          },
          () => assert.fail('unexpected download'),
        ),
        (error: unknown) => {
          if (failure === 'decoder') assert.equal(error, transient)
          else {
            assert.ok(error instanceof Error)
            assert.match(error.message, /WAV.*导出范围/)
            assert.equal(error.cause, transient)
          }
          return true
        },
      )
      assert.equal(f.removed.length, failure === 'directory' || failure === 'handle' ? 0 : 1)
    }
  } finally {
    if (previous) Object.defineProperty(globalThis, 'navigator', previous)
    else Reflect.deleteProperty(globalThis, 'navigator')
  }
})
test('a staged download hands off a committed file and limits cleanup to its scratch name', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = folder()
  let download: File | undefined
  await stageAudio(
    'wav',
    new AbortController().signal,
    async (stream) => {
      const w = stream.getWriter()
      await w.write(Uint8Array.of(9, 2, 8))
      await w.close()
      w.releaseLock()
    },
    (file) => {
      assert.equal(f.closed(), 1)
      download = file
    },
    f.dir,
  )
  assert.equal(f.aborted(), 0)
  assert.match(download!.name, /^[0-9]+-[a-f0-9]{16}\.wav$/)
  assert.deepEqual([...new Uint8Array(await download!.arrayBuffer())], [9, 2, 8])
  assert.deepEqual(f.removed, [])
  t.mock.timers.tick(120001)
  assert.deepEqual(f.removed, [download!.name])
  await cleanAudioFiles(f.dir)
  assert.deepEqual(f.removed, [download!.name, '0-0123456789abcdef.wav'])
})
test('quota failure, empty output and cancellation never download a partial file or leave it behind', async () => {
  for (const mode of ['quota', 'cancel', 'empty', 'handoff']) {
    const f = folder()
    let delivered = 0
    const control = new AbortController()
    await assert.rejects(
      stageAudio(
        'mp3',
        control.signal,
        async (stream) => {
          if (mode === 'quota') throw new DOMException('disk full', 'QuotaExceededError')
          const w = stream.getWriter()
          if (mode !== 'empty') await w.write(Uint8Array.of(1))
          await w.close()
          w.releaseLock()
          if (mode === 'cancel') control.abort()
        },
        () => {
          if (mode === 'handoff') throw new Error('download refused')
          delivered++
        },
        f.dir,
      ),
    )
    assert.equal(delivered, 0)
    assert.equal(f.removed.length, 1)
    if (mode === 'quota') assert.equal(f.aborted(), 1)
  }
})
test('WAV part boundaries partition the edited clock in whole frames below the memory budget', () => {
  for (const [rate, channels] of [
    [24000, 1],
    [48000, 2],
    [44100, 6],
  ]) {
    const seconds = 8 * 3600 + 0.145
    const pieces = wavParts(seconds, rate, channels)
    assert.ok(pieces.length > 1)
    assert.equal(pieces[0].start, 0)
    pieces.forEach((r, i) => {
      if (i) assert.equal(r.start, pieces[i - 1].end)
      assert.ok(r.end > r.start && (r.end - r.start) * 2 * channels <= 128e6)
    })
    assert.equal(pieces.at(-1)!.end, Math.round(seconds * rate))
  }
})

test('MP3 padding cannot become a separate sub-second WAV download', () => {
  const parts = wavParts(28800.024, 24000, 1)
  assert.equal(parts.length, 17)
  for (const part of parts) {
    const seconds = (part.end - part.start) / 24000
    assert.ok(seconds >= 1500 && seconds <= 1800)
  }
  assert.equal(parts.at(-1)?.end, 691200576)
  assert.deepEqual(wavParts(0, 24000, 1), [])
  assert.deepEqual(wavParts(Infinity, 24000, 1), [])
})

test('reload resumes cleanup of finished files while a second tab is still writing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const now = Date.now()
  const records = [
    { key: now - 180000 + '-0123456789abcdef.wav', bytes: 'ready', mtime: now - 125000 },
    { key: now - 900000 + '-1234567890abcdef.mp3', bytes: 'just finished', mtime: now - 1000 },
    { key: now - 190000 + '-1234567890abcdef.wav', bytes: '', mtime: now - 190000 },
    { key: 'private.wav', bytes: 'not ours', mtime: 0 },
  ]
  const removed: string[] = []
  const dir = {
    async *keys() {
      for (const r of records) yield r.key
    },
    async getFileHandle(key: string) {
      const r = records.find((r) => r.key === key)!
      return { getFile: async () => new File([r.bytes], r.key, { lastModified: r.mtime }) }
    },
    async removeEntry(key: string) {
      removed.push(key)
    },
  } as unknown as FileSystemDirectoryHandle
  await cleanAudioFiles(dir)
  assert.deepEqual(removed, [records[0].key])
  t.mock.timers.tick(60000)
  assert.equal(removed.length, 1)
  t.mock.timers.tick(61000)
  assert.deepEqual(
    removed,
    records.slice(0, 2).map((r) => r.key),
  )
})

test('a rejected file picker offers WAV downloads and cancelling stays quiet', async () => {
  const { audioSaveHint } = await import('../src/audioDownload')
  assert.match(audioSaveHint({ name: 'QuotaExceededError' }, false) ?? '', /空间.*WAV/)
  assert.match(audioSaveHint(new DOMException('blocked', 'SecurityError'), false) ?? '', /WAV/)
  assert.match(audioSaveHint(new DOMException('blocked', 'NotAllowedError'), true) ?? '', /临时文件/)
  assert.equal(audioSaveHint({ name: 'AbortError' }, false), '')
  assert.equal(audioSaveHint(new Error('decoder failed'), true), undefined)
  assert.equal(audioSaveHint(null, true), undefined)
})

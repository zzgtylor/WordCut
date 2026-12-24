import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { keepStorage, keepStorageOnce, storageState } from '../src/storage'

function browser(t: TestContext, storage: unknown) {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { storage } })
  t.after(() => {
    if (before) Object.defineProperty(globalThis, 'navigator', before)
    else Reflect.deleteProperty(globalThis, 'navigator')
  })
}

test('reports used and remaining space and whether the browser may evict drafts', async (t) => {
  browser(t, {
    persisted: async () => false,
    estimate: async () => ({ usage: 300, quota: 1000 }),
  })
  assert.deepEqual(await storageState(), { persisted: false, usage: 300, free: 700 })
})

test('a stale estimate above the quota never reports negative space', async (t) => {
  browser(t, { persisted: async () => true, estimate: async () => ({ usage: 1200, quota: 1000 }) })
  assert.deepEqual(await storageState(), { persisted: true, usage: 1200, free: 0 })
})

test('unsupported or blocked storage APIs leave the capacity unknown instead of failing', async (t) => {
  browser(t, undefined)
  assert.deepEqual(await storageState(), { persisted: false })
  assert.equal(await keepStorage(), false)
  browser(t, {
    persisted: async () => {
      throw new DOMException('no', 'SecurityError')
    },
    estimate: async () => ({}),
    persist: async () => {
      throw new DOMException('no', 'SecurityError')
    },
  })
  assert.deepEqual(await storageState(), { persisted: false })
  assert.equal(await keepStorage(), false)
})

test('does not ask again once the browser already keeps the data', async (t) => {
  let asked = 0
  let granted = false
  browser(t, {
    persisted: async () => granted,
    persist: async () => {
      asked++
      granted = true
      return true
    },
  })
  assert.equal(await keepStorage(), true)
  assert.equal(await keepStorage(), true)
  assert.equal(asked, 1)
})

test('autosaves ask at most once per visit, while the button can ask again', async (t) => {
  let asked = 0
  browser(t, {
    persisted: async () => false,
    persist: async () => {
      asked++
      return false
    },
  })
  await Promise.all([keepStorageOnce(), keepStorageOnce()])
  await keepStorageOnce()
  assert.equal(asked, 1)
  assert.equal(await keepStorage(), false)
  assert.equal(asked, 2)
})

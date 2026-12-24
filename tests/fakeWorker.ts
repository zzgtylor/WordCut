import type { TestContext } from 'node:test'

/** Answers messages in place of a real worker, until the test ends. */
export function fakeWorker<Request, Response>(
  t: TestContext,
  respond: (msg: Request, reply: (r: Response) => void) => void,
) {
  const state = { opened: 0, closed: 0 }
  class FakeWorker {
    onmessage?: ((e: { data: Response }) => void) | null
    constructor() {
      state.opened++
    }
    postMessage(msg: Request) {
      respond(msg, (data) => queueMicrotask(() => this.onmessage?.({ data })))
    }
    terminate() {
      state.closed++
    }
  }
  for (const [key, value] of Object.entries({
    Worker: FakeWorker,
    document: { baseURI: 'https://example.org/WordCut/' },
  })) {
    const prev = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (prev) Object.defineProperty(globalThis, key, prev)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  return state
}

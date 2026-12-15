import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'

/** Streaming in both the worker and the fallback path. Never materialize the entire File. */
export async function digestBlob(file: Blob, signal?: AbortSignal, progress?: (n: number) => void) {
  signal?.throwIfAborted()
  const reader = file.stream().getReader()
  const hash = sha256.create()
  const cancel = () => {
    void reader.cancel().catch(() => {})
  }
  signal?.addEventListener('abort', cancel, { once: true })
  let doneBytes = 0
  let stamp = performance.now()
  try {
    for (;;) {
      const part = await reader.read()
      signal?.throwIfAborted()
      if (part.done) break
      hash.update(part.value)
      doneBytes += part.value.byteLength
      if (performance.now() - stamp > 100) {
        progress?.(doneBytes / file.size)
        stamp = performance.now()
        if (typeof document !== 'undefined') await new Promise<void>((resolve) => setTimeout(resolve, 0))
      }
    }
    // A clean EOF on a short stream still cannot identify the original.
    if (doneBytes !== file.size)
      throw new DOMException('Media size changed during verification.', 'NotReadableError')
    return bytesToHex(hash.digest())
  } finally {
    signal?.removeEventListener('abort', cancel)
    reader.releaseLock()
    hash.destroy()
  }
}

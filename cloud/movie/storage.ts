import { AwsClient } from 'aws4fetch'
import { setTimeout as wait } from 'node:timers/promises'
import type { Blocks } from './stage'
import { MOVIE_PART } from '../../src/movieProtocol'

const prefix = 'wordcut-v1/'
const validKey = /^wordcut-v1\/[0-9a-f-]{36}\/(?:source\.bin|part\d{1,4}\.mkv)\/\d{1,5}$/

// This is a dedicated Railway bucket. Never forward arbitrary URLs, credentials
// or redirects from a request. The media subprocess sees none of these values.
export function railwayStorage(
  env: Record<string, string | undefined>,
  send: typeof fetch = fetch,
): (Blocks & { sweep(): Promise<void> }) | undefined {
  const { WORDCUT_BUCKET: name, WORDCUT_STORE_ID: accessKeyId, WORDCUT_STORE_SECRET: secretAccessKey } = env
  if (!name && !accessKeyId && !secretAccessKey) return undefined
  if (!name || !/^[a-z0-9-]{3,63}$/.test(name) || !accessKeyId || !secretAccessKey) throw Error('storage')
  const origin = 'https://' + name + '.t3.storageapi.dev/'
  const signer = new AwsClient({ accessKeyId, secretAccessKey, region: 'auto', service: 's3', retries: 0 })
  async function call(method: string, key: string, data?: Buffer, list = false) {
    if (!list && !validKey.test(key)) throw Error('storage')
    for (let n = 0; n < 3; n++) {
      try {
        const req = await signer.sign(origin + key, {
          method,
          redirect: 'error',
          signal: AbortSignal.timeout(18000),
          ...(data ? { body: new Uint8Array(data) } : {}),
        })
        const res = await send(req)
        if (res.ok) {
          if (Number(res.headers.get('content-length')) > MOVIE_PART + 28) {
            await res.body?.cancel()
            throw Error('storage')
          }
          const buf = Buffer.from(await res.arrayBuffer())
          if (buf.length > MOVIE_PART + 28) throw Error('storage')
          return buf
        }
        await res.body?.cancel()
        if (res.status < 500 && res.status !== 429) break
      } catch {
        /* retry the same key, never print request headers */
      }
      if (n < 2) await wait(200 * (n + 1))
    }
    throw Error('storage')
  }
  async function remove(keys: string[]) {
    if (!keys.every((key) => validKey.test(key))) throw Error('storage')
    for (let i = 0; i < keys.length; i += 8) {
      const batch = await Promise.allSettled(keys.slice(i, i + 8).map((key) => call('DELETE', key)))
      if (batch.some((entry) => entry.status === 'rejected')) throw Error('storage')
    }
  }
  return {
    get: (key) => call('GET', key),
    async put(key, data) {
      await call('PUT', key, data)
    },
    remove,
    // Only one worker owns this dedicated prefix. Recover after a hard stop
    // where the in-memory decryption key and process have already been lost.
    async sweep() {
      for (let pass = 0; pass < 64; pass++) {
        const raw = (
          await call(
            'GET',
            '?list-type=2&max-keys=500&prefix=' + encodeURIComponent(prefix),
            undefined,
            true,
          )
        ).toString()
        if (!raw.includes('<ListBucketResult')) throw Error('storage')
        const keys = [...raw.matchAll(/<Key>([^<]+)<\/Key>/g)].map((match) => match[1])
        if (!keys.length) return
        await remove(keys)
      }
      throw Error('storage')
    },
  }
}

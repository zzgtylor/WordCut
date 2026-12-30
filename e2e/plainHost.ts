import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, join } from 'node:path'
import { previewRoot } from '../scripts/previewRoot'

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
}

export async function listen(answer: RequestListener) {
  const server = createServer(answer)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve)
        server.closeAllConnections()
      }),
  }
}

type Task = { script: string; call?: string; answer?: string }

/** Serve the build like GitHub Pages: no content policy in the headers. A
 * careless library in every background task calls another server first. The
 * task answers only after this host knows how that call ended. */
export async function plainHost() {
  const reached: string[] = []
  const tasks: Record<string, Task> = {}
  const outside = await listen((req, res) => {
    reached.push(req.url!)
    res.writeHead(200, { 'access-control-allow-origin': '*' }).end()
  })
  const careless = (task: string) => `{
    const tell = (what) => fetch(new URL('../told/${task}/' + what, import.meta.url))
    let last = fetch(${JSON.stringify(outside.url + '?key=secret&from=' + task)})
      .then(() => 'sent', () => 'refused')
      .then((call) => tell('call/' + call))
    const post = self.postMessage.bind(self)
    self.postMessage = (...message) => {
      const failed = message[0]?.error || message[0]?.type === 'error'
      last = last.then(() => tell('answer/' + (failed ? 'failed' : 'worked'))).then(() => post(...message))
    }
  }\n`
  const site = await listen(async (req, res) => {
    const path = new URL(req.url!, 'http://site').pathname
    const told = path.match(/^\/WordCut\/told\/(\w+)\/(call|answer)\/(\w+)$/)
    if (told) {
      tasks[told[1]][told[2] as 'call' | 'answer'] = told[3]
      return res.writeHead(204).end()
    }
    const file = join(previewRoot, path.replace(/^\/WordCut\//, '').replace(/(^|\/)$/, '$1index.html'))
    const found = path.startsWith('/WordCut/') && (await stat(file).catch(() => undefined))
    if (!found || !found.isFile()) return res.writeHead(404).end()
    res.setHeader('content-type', types[extname(file)] ?? 'application/octet-stream')
    const worker = path.match(/\/(\w+)\.worker-[^/]+\.js$/)
    if (worker) {
      tasks[worker[1]] = { script: path }
      return res.end(careless(worker[1]) + (await readFile(file, 'utf8')))
    }
    res.setHeader('content-length', found.size)
    createReadStream(file).pipe(res)
  })
  return {
    url: site.url + 'WordCut/',
    reached,
    tasks,
    close: () => Promise.all([site.close(), outside.close()]),
  }
}

// Asks for a LangSmith key, sends one made-up run through the same relay that
// `npm run dev` uses and says whether LangSmith took it. The key is not shown,
// stored or passed on the command line.
import { createInterface } from 'node:readline/promises'
import { pathToFileURL } from 'node:url'
import { createServer } from 'vite'
import { localMetrics } from './localMetrics'

type Settings = { region: string; key: string; workspace?: string }
const regions = ['us', 'eu', 'apac', 'aws']

export async function sendSample({ region, key, workspace }: Settings) {
  if (!regions.includes(region)) throw new Error('Unknown region. Use ' + regions.join(', ') + '.')
  if (!key.trim()) throw new Error('No key entered.')
  const settings = {
    WORDCUT_LANGSMITH_TRACING: 'true',
    WORDCUT_LANGSMITH_REGION: region,
    WORDCUT_LANGSMITH_API_KEY: key,
    WORDCUT_LANGSMITH_WORKSPACE_ID: workspace ?? '',
  }
  // Not through process.env, which every program that Vite starts would inherit.
  const server = await createServer({
    configFile: false,
    plugins: [localMetrics(settings)],
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    logLevel: 'silent',
  })
  try {
    await server.listen()
    const { origin } = new URL(server.resolvedUrls!.local[0])
    const response = await fetch(origin + '/__wordcut/metrics', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'tiny',
        language: 'auto',
        duration_s: 1,
        elapsed_ms: 1000,
        status: 'ok',
      }),
    })
    return response.status === 204
  } finally {
    await server.close()
  }
}

/** Read one line without showing it. */
function secret(question: string) {
  const { stdin, stdout } = process
  stdout.write(question)
  return new Promise<string>((resolve, reject) => {
    let text = ''
    const finish = (done: () => void) => {
      stdin.off('data', read)
      stdin.setRawMode(false)
      stdin.pause()
      stdout.write('\n')
      done()
    }
    const read = (data: Buffer) => {
      for (const char of data.toString()) {
        if (char === '\r' || char === '\n') return finish(() => resolve(text))
        if (char === '\u0003') return finish(() => reject(new Error('Stopped.')))
        if (char === '\u007f') text = text.slice(0, -1)
        else if (char >= ' ') text += char
      }
    }
    stdin.setRawMode(true)
    stdin.resume()
    stdin.on('data', read)
  })
}

async function main() {
  if (!process.stdin.isTTY) throw new Error('Run this in a terminal, so that the key can be typed in.')
  const lines = createInterface({ input: process.stdin, output: process.stdout })
  const region = (await lines.question(`LangSmith region (${regions.join(', ')}) [us]: `)).trim() || 'us'
  const workspace = (await lines.question('Workspace ID, only for a key with several [none]: ')).trim()
  lines.close()
  const key = await secret('API key (not shown): ')
  if (!(await sendSample({ region, key, workspace })))
    throw new Error('LangSmith did not accept the run. Check the region, the key and the connection.')
  console.log('Accepted. Look for wordcut.transcribe_local in the "wordcut" project in LangSmith.')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((error: Error) => {
    console.error(error.message)
    process.exitCode = 1
  })

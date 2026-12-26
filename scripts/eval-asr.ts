// Prepare, serve and score the public clips described in docs/evaluate-asr.md.
import { execFileSync } from 'node:child_process'
import { appendFile, copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import {
  align,
  errorRate,
  missedNumbers,
  numbersIn,
  regions,
  speakerShare,
  units,
  type Alignment,
  type Segment,
} from './asrScore'

type Clip = { id: string; set: string; file: string; seconds: number; speakers?: number }
type Reference = { text: string; segments?: Segment[] }
type Timed = { text: string; start: number; end: number }
type Turn = { start: number; end: number; group: number | null; uncertain: boolean }
type Result = {
  id: string
  model: string
  seconds?: number
  words?: Timed[]
  turns?: Turn[]
  error?: string
  speakerError?: string
}

const [command, dir, rawOption, ...extra] = process.argv.slice(2)
const option = rawOption === undefined ? undefined : Number(rawOption)
const json = async <T>(name: string): Promise<T> => JSON.parse(await readFile(join(dir, name), 'utf8'))

function duration(file: string) {
  const args = ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]
  return Number(execFileSync('ffprobe', args, { encoding: 'utf8' }))
}

function textGrid(body: string): Segment[] {
  const out: Segment[] = []
  for (const tier of body.split(/item \[\d+\]:/).slice(1)) {
    const speaker = /name = "([^"]*)"/.exec(tier)?.[1] ?? ''
    const row = /xmin = ([\d.]+)\s+xmax = ([\d.]+)\s+text = "([^"]*)"/g
    for (const [, start, end, text] of tier.matchAll(row))
      if (units(text).length) out.push({ start: Number(start), end: Number(end), speaker, text })
  }
  return out
}

async function prepare() {
  const clips: Clip[] = []
  const refs: Record<string, Reference> = {}
  await mkdir(join(dir, 'audio'), { recursive: true })
  const list = (path: string) => readdir(join(dir, path)).catch(() => [])
  // Either set may be missing. One reading of each sentence. Bracketed notes
  // are often not read aloud.
  const rows = (await readFile(join(dir, 'fleurs/test.tsv'), 'utf8').catch(() => ''))
    .split('\n')
    .map((r) => r.split('\t'))
  const present = new Set(await list('fleurs/x/test'))
  const seen = new Set<string>()
  for (const [sentence, name, text] of rows) {
    if (seen.size >= (option ?? 90) || !present.has(name) || seen.has(sentence) || /[()（）]/.test(text))
      continue
    seen.add(sentence)
    const id = 'read-' + sentence
    const file = 'audio/' + id + '.wav'
    await copyFile(join(dir, 'fleurs/x/test', name), join(dir, file))
    clips.push({ id, set: 'read', file, seconds: duration(join(dir, file)) })
    refs[id] = { text }
  }
  for (const name of (await list('meet')).filter((f) => f.endsWith('.wav')).sort()) {
    const all = textGrid(await readFile(join(dir, 'meet', name.replace('.wav', '.TextGrid')), 'utf8'))
    // End in a shared silence so no annotated sentence is cut in half.
    const last = regions(all)
      .filter((r) => r.end < 295)
      .at(-1)?.end
    if (last === undefined) {
      console.log(name, 'left out: no speech that ends within 295 s')
      continue
    }
    const id = 'meeting-' + name.slice(0, -4)
    const file = 'audio/' + id + '.wav'
    const cut = ['-t', String(last + 0.2), '-c:a', 'pcm_s16le', join(dir, file)]
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', join(dir, 'meet', name), ...cut])
    const segments = all.filter((s) => s.end <= last).sort((a, b) => a.start - b.start)
    const speakers = new Set(segments.map((s) => s.speaker)).size
    clips.push({ id, set: 'meeting', file, seconds: last + 0.2, speakers })
    refs[id] = { text: segments.map((s) => s.text).join(''), segments }
  }
  await writeFile(join(dir, 'clips.json'), JSON.stringify(clips))
  await writeFile(join(dir, 'refs.json'), JSON.stringify(refs))
  for (const set of ['read', 'meeting']) {
    const part = clips.filter((c) => c.set === set)
    console.log(set, part.length, 'clips', Math.round(part.reduce((n, c) => n + c.seconds, 0)), 's')
  }
}

function serve() {
  const origin = 'http://127.0.0.1:5173'
  const server = createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', origin)
    try {
      if (req.method === 'POST' && req.url === '/result') {
        if (req.headers.origin !== origin) throw new Error('origin')
        // A character can be split between two parts of the request.
        req.setEncoding('utf8')
        let body = ''
        for await (const part of req) body += part
        await appendFile(join(dir, 'results.jsonl'), JSON.stringify(JSON.parse(body)) + '\n')
        res.end('ok')
        return
      }
      const path = new URL(req.url ?? '', 'http://x').pathname
      if (!/^\/(?:clips\.json|audio\/[\w-]+\.wav)$/.test(path)) throw new Error('path')
      res.end(await readFile(join(dir, path)))
    } catch {
      res.statusCode = 404
      res.end()
    }
  })
  server.listen(option ?? 5199, '127.0.0.1', () =>
    console.log('http://127.0.0.1:' + (server.address() as AddressInfo).port),
  )
}

const percent = (n: number) => (n * 100).toFixed(1) + '%'
const describe = (clips: Alignment[]) => {
  const { rate, low, high } = errorRate(clips)
  const sum = (key: 'sub' | 'del' | 'ins' | 'n') => clips.reduce((n, c) => n + c[key], 0)
  const parts = `sub ${percent(sum('sub') / sum('n'))}, del ${percent(sum('del') / sum('n'))}, ins ${percent(sum('ins') / sum('n'))}`
  return `${percent(rate)} [${percent(low)}, ${percent(high)}] ${parts}, ${sum('n')} characters`
}
const fillers = /[嗯呃啊哦唉诶哎噢额呀哈]/gu

async function score() {
  const clips = await json<Clip[]>('clips.json')
  const refs = await json<Record<string, Reference>>('refs.json')
  const lines = (await readFile(join(dir, 'results.jsonl'), 'utf8')).trim().split('\n')
  const latest = new Map<string, Result>()
  for (const line of lines) {
    const r = JSON.parse(line) as Result
    latest.set(r.model + ' ' + r.id, r)
  }
  for (const model of new Set([...latest.values()].map((r) => r.model)))
    for (const set of ['read', 'meeting']) {
      const part = clips.filter((c) => c.set === set)
      const rows = part.flatMap((clip) => {
        const result = latest.get(model + ' ' + clip.id)
        return result ? [{ clip, result, ref: refs[clip.id] }] : []
      })
      if (!rows.length) continue
      // A failed run leaves the user with nothing, so it counts as all missing.
      const heardWords = (r: Result) => (r.error ? [] : (r.words ?? []))
      const text = (r: Result) =>
        heardWords(r)
          .map((w) => w.text)
          .join('')
      const failed = rows.filter((r) => r.result.error)
      console.log(`\n${model} · ${set}: ${rows.length}/${part.length} clips, ${failed.length} failed`)
      for (const r of failed) console.log('  failed', r.clip.id, r.result.error)
      const scored = rows.map((r) => align(units(r.ref.text), units(text(r.result))))
      console.log('  CER', describe(scored))
      const timed = rows.filter((r) => r.result.seconds !== undefined)
      const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)
      const pace = sum(timed.map((r) => r.result.seconds!)) / sum(timed.map((r) => r.clip.seconds))
      if (timed.length) console.log('  time', pace.toFixed(2), '× audio')
      const confusions = new Map<string, number>()
      for (const [a, b] of scored.flatMap((s) => s.pairs))
        confusions.set(a + '→' + b, (confusions.get(a + '→' + b) ?? 0) + 1)
      const top = [...confusions].sort((a, b) => b[1] - a[1]).slice(0, 14)
      console.log('  common', top.map(([k, n]) => k + '×' + n).join(' '))
      if (set === 'read') {
        console.log('  clips without an error', scored.filter((s) => !(s.sub + s.del + s.ins)).length)
        const total = rows.reduce((n, r) => n + numbersIn(r.ref.text).length, 0)
        const wrong = rows.flatMap((r) => missedNumbers(r.ref.text, text(r.result)))
        console.log('  numbers', total - wrong.length + '/' + total, 'missed', wrong.join(' '))
      } else {
        const plain = (s: string) => units(s.replace(fillers, ''))
        console.log(
          '  without fillers',
          describe(rows.map((r) => align(plain(r.ref.text), plain(text(r.result))))),
        )
        for (const overlap of [false, true]) {
          const counts = rows.flatMap((r) => {
            const all = regions(r.ref.segments!)
            const heard = all.map(() => '')
            for (const w of heardWords(r.result)) {
              const at = (w.start + w.end) / 2
              const away = all.map((x) => Math.max(0, x.start - at, at - x.end))
              heard[away.indexOf(Math.min(...away))] += w.text
            }
            return all.flatMap((x, i) =>
              x.overlap === overlap ? [align(plain(x.text), plain(heard[i]))] : [],
            )
          })
          console.log(overlap ? '  overlapping speech' : '  one voice at a time', describe(counts))
        }
        for (const r of rows) {
          if (r.result.speakerError) console.log('  speakers', r.clip.id, 'failed:', r.result.speakerError)
          if (!r.result.turns || r.result.error) continue
          const s = speakerShare(r.ref.segments!, r.result.turns)
          console.log(
            `  speakers ${r.clip.id} ${percent(s.right / s.all)} of ${s.all.toFixed(0)} s with one voice,`,
            `${percent(s.right / (s.covered || 1))} of the ${s.covered.toFixed(0)} s transcribed,`,
            `${s.groups} groups for ${s.people} people`,
          )
        }
      }
    }
}

const commands: Record<string, () => unknown> = { prepare, serve, score }
if (
  !dir ||
  !Object.hasOwn(commands, command) ||
  extra.length > 0 ||
  (option !== undefined &&
    (command === 'score' ||
      !/^\d+$/.test(rawOption) ||
      !Number.isSafeInteger(option) ||
      (command === 'serve' && option > 65535)))
)
  throw new Error(
    'Usage: eval-asr.ts prepare <folder> [sentences] | serve <folder> [port] | score <folder>',
  )
await commands[command]()

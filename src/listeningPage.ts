import './listening.css'
import { canSubmit, sendFeedback } from './submitFeedback'
import { feedbackNote, type Feedback } from './feedback'
import { copyText } from './copyNote'
import { prepareListening, levelPair } from './listening'
import { makeTrack } from './media'

function get<T extends HTMLElement = HTMLElement>(id: string) {
  return document.getElementById(id) as T
}
const mode = get<HTMLSelectElement>('mode')
const buttons = ['a', 'b'].map((id) => get<HTMLButtonElement>(id))
const reveal = get<HTMLButtonElement>('reveal')
const stop = get<HTMLButtonElement>('stop')
const form = document.querySelector('form')!
const report = get('report')
const notes = get<HTMLTextAreaElement>('notes')
const send = get<HTMLButtonElement>('send-vote')
let comparison: Feedback | undefined
let state: 'ready' | 'sending' | 'sent' | 'failed' = 'ready'
function updateVote() {
  get('vote').hidden = !canSubmit || !comparison
  get('vote-note').textContent = comparison ? feedbackNote(comparison, zh ? 'zh' : 'en') : ''
  send.disabled = !comparison || state !== 'ready'
  get('vote-state').textContent =
    state === 'sent'
      ? tr('Comparison received. Thank you!', '已收到对比结果，谢谢！')
      : state === 'sending'
        ? tr('Sending…', '发送中…')
        : state === 'failed'
          ? tr(
              'Delivery unconfirmed. Your local notes are still available.',
              '无法确认是否送达。本机记录仍可用。',
            )
          : ''
}
send.onclick = async () => {
  const first = comparison
  if (!canSubmit || !first || report.hidden || state !== 'ready') return
  state = 'sending'
  updateVote()
  const ok = await sendFeedback(first)
  if (comparison !== first) return
  state = ok ? 'sent' : 'failed'
  updateVote()
}
const shared = get<HTMLTextAreaElement>('share-note')
let copyId = 0
function resetCopy() {
  copyId++
  shared.hidden = true
  shared.value = ''
  get('copy-state').textContent = ''
}
const defects = [
  ['click', 'Click or pop', '爆音或咔哒声'],
  ['attack', 'Missing consonant', '字头被吞'],
  ['double', 'Doubled syllable', '音节重复'],
  ['pause', 'Unnatural pause', '停顿不自然'],
]
let zh = navigator.language.startsWith('zh')
let order = 0
const heard = new Set<number>()
const tr = (en: string, cn: string) => (zh ? cn : en)
let playing: AudioBufferSourceNode | undefined
let context: AudioContext | undefined
let example: ReturnType<typeof load> | undefined
let prepared: AudioBuffer[] | undefined
let busy = false
let round = 0

async function load() {
  const [voice, json] = await Promise.all([fetch('./voice/before.wav'), fetch('./voice/words.json')])
  if (!voice.ok || !json.ok) throw Error('Missing fixture')
  const track = await makeTrack(new File([await voice.blob()], 'voice.wav', { type: 'audio/wav' }))
  try {
    return await prepareListening(track.buffer, await json.json())
  } finally {
    track.buffer.dispose?.()
  }
}

async function clips(ctx: AudioContext) {
  const data = await (example ??= load())
  const format = mode.value
  const samples =
    format === 'preview'
      ? data.preview
      : await Promise.all(
          [0, 1].map(async (index) => {
            const blob = await data.encode(index, format === 'mp3' ? 'mp3' : 'wav')
            const decoded = await ctx.decodeAudioData(await blob.arrayBuffer())
            return decoded.getChannelData(0)
          }),
        )
  return levelPair(samples).map((pcm) => {
    const sound = ctx.createBuffer(1, pcm.length, format === 'preview' ? data.rate : ctx.sampleRate)
    sound.getChannelData(0).set(pcm)
    return sound
  })
}

function refresh() {
  document.documentElement.lang = zh ? 'zh' : 'en'
  get('lang').textContent = tr('中文', 'English')
  get('progress').textContent =
    tr('Listening test', '剪口盲听') + '  ·  0' + (mode.selectedIndex + 1) + ' / 03'
  get('status').textContent =
    heard.size === 2
      ? tr('Both heard. Record your notes.', '已听完两版，可以记录感受。')
      : heard.size
        ? tr(
            (heard.has(0) ? 'A' : 'B') + ' heard. Listen to the other version.',
            (heard.has(0) ? 'A' : 'B') + ' 已听完，请听另一版。',
          )
        : tr('Play both versions to the end.', '请依次听完两版。')
  buttons.forEach((b) => {
    b.disabled = busy
    b.setAttribute('aria-pressed', 'false')
  })
  mode.disabled = busy
  get<HTMLButtonElement>('again').disabled = busy
  get<HTMLButtonElement>('lang').disabled = busy
  stop.disabled = !playing
  reveal.disabled = busy || heard.size !== 2
}

function start() {
  round++
  order = crypto.getRandomValues(new Uint8Array(1))[0] & 1
  prepared = undefined
  heard.clear()
  form.querySelectorAll('input[type=checkbox]').forEach((box) => {
    ;(box as HTMLInputElement).checked = false
  })
  report.hidden = true
  comparison = undefined
  state = 'ready'
  updateVote()
  notes.value = ''
  resetCopy()
  refresh()
}

function halt() {
  if (playing) {
    playing.onended = null
    playing.stop()
    playing.disconnect()
    playing = undefined
  }
  busy = false
  refresh()
}

async function play(index: number) {
  if (busy) return
  busy = true
  refresh()
  get('status').textContent = tr('Preparing local audio…', '正在本机准备音频…')
  try {
    const ctx = (context ??= new AudioContext())
    await ctx.resume()
    prepared ??= await clips(ctx)
    const source = ctx.createBufferSource()
    source.buffer = prepared[index ^ order]
    source.connect(ctx.destination)
    playing = source
    source.onended = () => {
      source.disconnect()
      if (playing !== source) return
      playing = undefined
      heard.add(index)
      busy = false
      refresh()
    }
    source.start()
    const key = index ? 'B' : 'A'
    buttons[index].setAttribute('aria-pressed', 'true')
    stop.disabled = false
    get('status').textContent = tr('Playing ', '正在播放 ') + key + '…'
  } catch {
    example = undefined
    halt()
    get('status').textContent = tr(
      'Playback failed. Check audio access and try again.',
      '播放失败，请检查音频权限后重试。',
    )
  }
}

for (const [id, en, cn] of defects) {
  const row = document.createElement('tr')
  row.innerHTML = '<th scope="row"><span lang="en">' + en + '</span><span lang="zh">' + cn + '</span></th>'
  for (const key of ['a', 'b']) {
    const box = document.createElement('input')
    box.id = key + '-' + id
    box.type = 'checkbox'
    box.setAttribute('aria-label', key.toUpperCase() + ' · ' + en + ' / ' + cn)
    row.insertCell().appendChild(document.createElement('label')).append(box)
  }
  get('observations').append(row)
}

function noteText(share: boolean) {
  const format = ['preview', 'wav', 'mp3'].includes(mode.value) ? mode.value : 'preview'
  const lines = ['WordCut · ' + format + ' · mono 24 kHz · 1 listener · round ' + round]
  if (!share) lines.push('Device / 设备 = ' + (get<HTMLInputElement>('device').value.trim() || '—'))
  for (const [i, key] of ['a', 'b'].entries()) {
    const heard = defects.filter(([id]) => get<HTMLInputElement>(key + '-' + id).checked).map(([id]) => id)
    const version =
      (i ^ order) === 1
        ? tr('WordCut, 3840–4370 ms, 30 ms overlap', '字剪，3840–4370 毫秒，30 毫秒交叠')
        : tr('Hard cut, 3840–4400 ms', '直接拼接，3840–4400 毫秒')
    lines.push(key.toUpperCase() + ' · ' + (heard.join(', ') || tr('none', '无')) + ' · ' + version)
  }
  return lines.join('\n')
}
function note() {
  resetCopy()
  notes.value = noteText(false)
}

get('copy').onclick = async () => {
  if (report.hidden) return
  resetCopy()
  const id = copyId
  const text = noteText(true)
  const message = await copyText(text, zh, () => {
    // The browser can reject permission after the next listening round.
    // Only select the redacted copy of the still-current comparison.
    if (id !== copyId) return
    shared.value = text
    shared.hidden = false
    shared.focus()
    shared.select()
  })
  if (id === copyId) get('copy-state').textContent = message
}
mode.onchange = start
get('again').onclick = () => {
  start()
  buttons[0].focus()
}
get('lang').onclick = () => {
  zh = !zh
  refresh()
  if (!report.hidden) note()
  updateVote()
}
stop.onclick = halt
buttons.forEach((b, i) => (b.onclick = () => void play(i)))
form.oninput = () => {
  if (!report.hidden) note()
}
form.onsubmit = (e) => {
  e.preventDefault()
  if (heard.size !== 2 || busy) return
  if (canSubmit && !comparison) {
    // Freeze the first blind observation before revealing A and B. Further
    // edits are private notes, never a revision to the original comparison.
    const marked = (i: number) =>
      defects.some(([id]) => get<HTMLInputElement>((i ? 'b-' : 'a-') + id).checked)
    const hard = marked(order)
    const wordcut = marked(1 ^ order)
    comparison = {
      task: 'blind-' + mode.value,
      result: hard ? (wordcut ? 'both' : 'hard') : wordcut ? 'wordcut' : 'clean',
      device: 'other',
      length: '',
    }
    updateVote()
  }
  note()
  report.hidden = false
  notes.focus()
  notes.select()
}
window.addEventListener('pagehide', () => {
  if (playing) halt()
})
start()

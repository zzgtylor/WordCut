import './listening.css'
import { language } from './i18n'
import { devices, lengths, tasks, outcomes, label, feedbackNote } from './feedback'
import { copyNote } from './copyNote'

const task = document.querySelector<HTMLSelectElement>('#task')!
const result = document.querySelector<HTMLSelectElement>('#result')!
const device = document.querySelector<HTMLSelectElement>('#device')!
const length = document.querySelector<HTMLSelectElement>('#length')!
const note = document.querySelector<HTMLTextAreaElement>('#note')!
const copy = document.querySelector<HTMLButtonElement>('#copy')!
const toggle = document.querySelector<HTMLButtonElement>('#lang')!
const status = document.querySelector<HTMLElement>('#status')!
let lang = language()

function options(field: HTMLSelectElement, choices: typeof tasks, keep = true) {
  const key = field.value
  const placeholder =
    field === length ? (lang === 'zh' ? '不填写' : 'Skip') : lang === 'zh' ? '请选择' : 'Choose one'
  field.replaceChildren(
    new Option(placeholder, ''),
    ...Object.keys(choices).map((k) => new Option(label(choices, k, lang), k)),
  )
  if (keep && Object.hasOwn(choices, key)) field.value = key
}
function refresh() {
  note.value = feedbackNote(
    { task: task.value, device: device.value, result: result.value, length: length.value },
    lang,
  )
  copy.disabled = !note.value
  status.textContent = ''
}
function results(keep: boolean) {
  result.disabled = !task.value
  options(result, Object.hasOwn(outcomes, task.value) ? outcomes[task.value] : {}, keep)
  refresh()
}
function translate() {
  document.documentElement.lang = lang
  toggle.textContent = lang === 'zh' ? 'English' : '中文'
  options(device, devices)
  options(task, tasks)
  options(length, lengths)
  results(true)
}
toggle.onclick = () => {
  lang = lang === 'en' ? 'zh' : 'en'
  translate()
}
task.onchange = () => results(false)
device.onchange = result.onchange = length.onchange = refresh
copy.onclick = async () => {
  refresh()
  const original = note.value
  const message = await copyNote(note, lang === 'zh')
  if (note.value === original) status.textContent = message
}
translate()

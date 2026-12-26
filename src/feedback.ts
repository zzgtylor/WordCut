import { version } from '../package.json'
import type { Language } from './i18n'

type Labels = Record<string, readonly [string, string]>
export const devices: Labels = {
  macSafari: ['Safari on Mac', 'Mac 上的 Safari'],
  iosSafari: ['Safari on iPhone', 'iPhone 上的 Safari'],
  ipadSafari: ['Safari on iPad', 'iPad 上的 Safari'],
  android: ['Chrome on Android', '安卓手机上的 Chrome'],
  chrome: ['Desktop Chrome or Edge', '桌面 Chrome 或 Edge'],
  firefox: ['Firefox', 'Firefox'],
  cli: ['Command line', '命令行'],
  other: ['Other or prefer not to say', '其他或不便透露'],
}
export const lengths: Labels = {
  short: ['Under 10 min', '不到 10 分钟'],
  medium: ['10 min to 1 h', '10 分钟至 1 小时'],
  long: ['1–3 h', '1 至 3 小时'],
  longer: ['Over 3 h', '超过 3 小时'],
}
export type Feedback = { device: string; task: string; result: string; length: string }
export const tasks: Labels = {
  word: ['Word document editing', 'Word 文档剪辑'],
  premiere: ['Premiere Pro XML import', 'Premiere Pro 导入 XML'],
  finalCut: ['Final Cut Pro timeline import', 'Final Cut Pro 导入时间线'],
  export: ['Time saved on export', '导出后是否节省了时间'],
  edit: ['Cut and undo', '删词再撤销'],
  retakes: ['Chinese retakes', '中文重录检测'],
  recording: ['Long recording', '长录音'],
  phone: ['Phone video', '手机视频'],
  draft: ['Reopen a draft', '重开草稿'],
}
const unsure = ['Not sure', '无法判断'] as const
const timeline: Labels = {
  ok: ['Media linked and cuts matched', '原片已连接，剪辑点一致'],
  relink: ['Could not relink the media', '无法重连原片'],
  sync: ['Cuts or sound out of sync', '剪辑点或音画不同步'],
  open: ['Editor could not import the timeline', '剪辑软件无法导入时间线'],
  unsure,
}
export const outcomes: Record<string, Labels> = {
  premiere: timeline,
  finalCut: timeline,
  word: {
    ok: ['Word edits matched the cut', '文档和剪辑一致'],
    conflict: ['Could not match the edited document', '无法匹配修订后的文档'],
    timing: ['Wrong cut or timing', '剪错内容或时间'],
    open: ['Could not open the document', '打不开文档'],
    unsure,
  },
  export: {
    ok: ['Saved time', '节省时间'],
    no: ['Did not save time', '没有节省时间'],
    failed: ['Could not finish exporting', '未能完成导出'],
    unsure,
  },
  edit: {
    ok: ['Cut and undo worked', '剪辑与撤销正常'],
    missing: ['Lost part of a word', '剪掉了部分发音'],
    click: ['Heard a click or jump', '听到爆音或跳变'],
    undo: ['Undo did not restore the audio', '撤销后原声没有恢复'],
    unsure,
  },
  retakes: {
    ok: ['Found the intended retake', '找到了需要处理的重录'],
    missed: ['Missed a retake', '漏掉了重录'],
    intentional: ['Flagged intentional repetition', '把刻意重复当作重录'],
    wrong: ['Suggested the wrong range', '建议的剪辑范围不准'],
    unsure,
  },
  recording: {
    ok: ['Edit and export worked', '剪辑和导出正常'],
    open: ['Could not import', '无法导入'],
    playback: ['Playback stalled', '播放卡住'],
    save: ['Saving stalled or failed', '保存卡住或失败'],
    missing: ['Export incomplete or failed', '导出不完整或失败'],
    unsure,
  },
  phone: {
    ok: ['Upright and in sync', '画面方向正确，声音同步'],
    open: ['Could not import', '无法导入'],
    rotated: ['Wrong orientation', '画面方向错误'],
    sync: ['Sound out of sync', '音画不同步'],
    color: ['Colors looked wrong', '色彩异常'],
    export: ['Could not export MP4', '无法导出 MP4'],
    unsure,
  },
  draft: {
    ok: ['Reopened with edits', '重新打开后剪辑还在'],
    relinked: ['Reopened after relinking', '重连原片后恢复'],
    save: ['Saving stalled or failed', '保存卡住或失败'],
    lost: ['Edits missing on reopen', '重新打开后缺少剪辑'],
    mismatch: ['Could not relink the original', '无法重连原片'],
    unsure,
  },
}

export function label(choices: Labels, key: string, lang: Language) {
  return Object.hasOwn(choices, key) ? choices[key][lang === 'zh' ? 1 : 0] : ''
}

// Blind comparisons are offered only after the two clips have played.
const comparisons: Labels = {
  'blind-preview': ['Preview', '预览'],
  'blind-wav': ['WAV', 'WAV'],
  'blind-mp3': ['MP3', 'MP3'],
}
const observations: Labels = {
  clean: ['No issues marked', '两版都未标记问题'],
  hard: ['Issue marked only on hard cut', '只标记了直接拼接版的问题'],
  wordcut: ['Issue marked only on WordCut', '只标记了字剪版的问题'],
  both: ['Issues marked on both versions', '两版都标记了问题'],
}

// Build from allowed choices only. No filenames, error strings, query
// parameters, browser fingerprints or project data enter the note.
export function feedbackNote(input: Feedback, lang: Language) {
  const comparison = label(comparisons, input.task, lang)
  if (comparison) {
    if (input.device !== 'other' || input.length !== '') return ''
    const observation = label(observations, input.result, lang)
    return observation ? [comparison, observation].join(' · ') : ''
  }
  const device = label(devices, input.device, lang)
  const task = label(tasks, input.task, lang)
  const length = label(lengths, input.length, lang)
  if (!device || !task || (input.length && !length)) return ''
  const result = label(outcomes[input.task], input.result, lang)
  if (!result) return ''
  return ['WordCut ' + version, [device, length].filter(Boolean).join(' · '), task + ' · ' + result].join(
    '\n',
  )
}

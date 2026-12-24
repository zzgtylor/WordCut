import { GoogleGenAI, type Interactions } from '@google/genai/web'
import { TAIL_LIMIT, type Word } from './edl'
import { tr } from './i18n'

// https://aistudio.google.com/docs/transcribe
const audioTypes = new Map(
  Object.entries({
    wav: 'audio/wav',
    wave: 'audio/wav',
    mp3: 'audio/mp3',
    mpeg: 'audio/mpeg',
    m4a: 'audio/m4a',
    aac: 'audio/aac',
    ogg: 'audio/ogg',
    oga: 'audio/ogg',
    flac: 'audio/flac',
    webm: 'audio/webm',
    opus: 'audio/opus',
    aif: 'audio/aiff',
    aiff: 'audio/aiff',
  }),
)

class TranscriptionError extends Error {}

function audioType(file: File) {
  const extension = file.name.split('.').pop()?.toLowerCase() || ''
  const type = audioTypes.get(extension) || file.type.toLowerCase().split(';')[0]
  if (type === 'audio/mp4' || type === 'audio/x-m4a') return 'audio/m4a'
  if (type === 'audio/x-wav') return 'audio/wav'
  if (![...audioTypes.values()].includes(type)) {
    throw new TranscriptionError(
      tr(
        'Gemini 不支持此音频格式，请先转换为 MP3 或 WAV。',
        'Unsupported audio format for Gemini. Convert to MP3 or WAV and try again.',
      ),
    )
  }
  return type
}

function seconds(value: unknown) {
  if (typeof value === 'number') return value
  if (typeof value !== 'string' || !/^\d+(?:\.\d+)?s?$/.test(value)) return NaN
  return Number(value.replace(/s$/, ''))
}

export function parseTranscript(
  result: Pick<Interactions.Interaction, 'status' | 'steps'>,
  durationSeconds?: number,
  onWarning?: (message: string) => void,
): Word[] {
  if (result.status !== 'completed') {
    throw new TranscriptionError(
      tr(
        'Gemini 未完成整段转写，请重试或使用短一些的音频。',
        'Gemini did not finish transcribing. Retry or use a shorter recording.',
      ),
    )
  }
  const speakers = new Map<string, string>()
  const words: Word[] = []
  for (const step of result.steps ?? []) {
    if (step.type !== 'model_output') continue
    for (const part of step.content ?? []) {
      if (part.type !== 'text') continue
      let bytes: Uint8Array | undefined
      for (const a of part.annotations ?? []) {
        if (a.type !== 'word_info') continue
        let text = a.text?.trim()
        if (!text && a.start_index != null && a.end_index != null) {
          // The indices refer to UTF-8 bytes. JS string.slice would break CJK.
          bytes ??= new TextEncoder().encode(part.text)
          text = new TextDecoder().decode(bytes.subarray(a.start_index, a.end_index)).trim()
        }
        if (!text) continue
        const start = seconds(a.start_offset)
        const end = seconds(a.end_offset)
        if (!(Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start)) {
          if (words.length && /^\p{P}+$/u.test(text)) {
            words[words.length - 1].text += text
            continue
          }
          throw new TranscriptionError(
            tr(
              'Gemini 返回的逐词时间戳不完整，无法准确剪辑，请重新转写。',
              'Gemini returned incomplete word timings. Transcribe again to edit accurately.',
            ),
          )
        }
        const id = a.speaker || ''
        if (!speakers.has(id)) speakers.set(id, tr('说话人 ', 'Speaker ') + (speakers.size + 1))
        words.push({ text, start, end, speaker: speakers.get(id)! })
      }
    }
  }
  if (!words.length)
    throw new TranscriptionError(
      tr(
        '未识别到带时间戳的语音，请确认录音中有人声。',
        'No timed speech was found. Check that the recording contains voices.',
      ),
    )
  // A completed interaction can still end early. The EDL independently protects this span.
  // Speaker segments may arrive grouped by channel rather than by time.
  words.sort((a, b) => a.start - b.start)
  const last = words.reduce((end, w) => Math.max(end, w.end), 0)
  if (durationSeconds != null && durationSeconds - last > TAIL_LIMIT + 1e-7) {
    const secondsMissing = Math.ceil(durationSeconds - last)
    onWarning?.(
      tr(
        `转写可能提前结束。末尾 ${secondsMissing} 秒未识别到文字，已保留原音并排除在批量剪辑之外。请试听尾段或重新转写。`,
        `The transcript may be incomplete. The final ${secondsMissing} seconds have no words. Audio is protected from batch edits. Check the ending or transcribe again.`,
      ),
    )
  }
  return words
}

export function geminiError(error: unknown, analysis = false) {
  if (error instanceof TranscriptionError) return error
  // Never expose raw SDK errors. They may contain sensitive request metadata.
  const api = error as { status?: number; statusCode?: number }
  const code = api?.status ?? api?.statusCode
  if (code === 401 || code === 403 || /API_KEY_INVALID|API key not valid/i.test(String(error))) {
    return new Error(
      tr(
        '无法使用此 API Key，请检查密钥、访问限制和所在地区。',
        'Could not use this API key. Check the key, access restrictions and region.',
      ),
    )
  }
  if (code === 429)
    return new Error(
      tr(
        'Gemini 配额或请求频率已达上限，请稍后再试。',
        'Gemini quota or request limit reached. Try again later.',
      ),
    )
  if (analysis) {
    if (code === 404 || code === 400)
      return new Error(
        tr(
          '无法使用 AI 文稿分析，请检查此项目能否调用 Gemini 3.5 Flash-Lite。',
          'Transcript analysis is unavailable. Check access to Gemini 3.5 Flash-Lite.',
        ),
      )
    if (code === 408 || code === 504 || /timeout|timed out/i.test(String(error)))
      return new Error(tr('AI 分析超时，请稍后重试。', 'Analysis timed out. Try again later.'))
    return new Error(
      tr(
        '无法完成 AI 分析。请检查网络连接和 Gemini 服务是否可用。',
        'Could not analyze the transcript. Check your connection and Gemini availability.',
      ),
    )
  }
  if (code === 400)
    return new Error(
      tr(
        'Gemini 拒绝了请求，请检查密钥和音频格式。',
        'Gemini rejected the request. Check the key and audio format.',
      ),
    )
  if (code === 404)
    return new Error(
      tr(
        '未找到录音或转写模型，请确认此项目可使用 Gemini Transcribe 1。',
        'Recording or model unavailable. Check access to Gemini Transcribe 1.',
      ),
    )
  if (code === 408 || code === 504 || /timeout|timed out/i.test(String(error))) {
    return new Error(
      tr(
        '转写超时，请稍后重试或使用短一些的音频。',
        'Transcription timed out. Retry later or use a shorter recording.',
      ),
    )
  }
  if (code && code >= 500)
    return new Error(
      tr('Gemini 服务暂时不可用，请稍后重试。', 'Gemini is temporarily unavailable. Try again later.'),
    )
  return new Error(
    tr(
      '无法完成转写，请检查网络和浏览器对 Google API 的访问权限。',
      'Could not finish transcribing. Check your network and browser access to Google APIs.',
    ),
  )
}

function waitForPoll(signal: AbortSignal) {
  signal.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, 1500)
    const abort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
  })
}

export async function transcribe(
  file: File,
  apiKey: string,
  onStatus: (s: string) => void,
  signal: AbortSignal,
  durationSeconds?: number,
  onWarning?: (message: string) => void,
): Promise<Word[]> {
  signal.throwIfAborted()
  if (!apiKey.trim())
    throw new Error(tr('请先填写 Google AI Studio API Key。', 'Enter a Google AI Studio API key first.'))
  if (!file.size) throw new Error(tr('音频文件为空。', 'The recording is empty.'))
  if (file.size > 2 * 1024 ** 3)
    throw new Error(
      tr('Google Files API 的单个文件上限为 2 GB。', 'Google Files API accepts files up to 2 GB.'),
    )
  if (durationSeconds && durationSeconds > 8 * 3600)
    throw new Error(
      tr('单次转写最多支持 8 小时音频。', 'Each transcription supports up to 8 hours of audio.'),
    )

  const mimeType = audioType(file)
  const diarize = durationSeconds != null && durationSeconds > 0 && durationSeconds <= 900
  let client: GoogleGenAI | undefined
  let name: string | undefined
  try {
    client = new GoogleGenAI({ apiKey: apiKey.trim(), httpOptions: { apiVersion: 'v1beta' } })
    onStatus(tr('正在上传到 Google Files…', 'Uploading to Google Files…'))
    let uploaded = await client.files.upload({ file, config: { mimeType, abortSignal: signal } })
    name = uploaded.name
    signal.throwIfAborted()
    if (!name)
      throw new TranscriptionError(
        tr('Google 未返回文件标识，请重新上传。', 'Google did not return a file ID. Try uploading again.'),
      )
    if (uploaded.state === 'PROCESSING')
      onStatus(tr('Google 正在处理音频…', 'Google is processing the audio…'))
    const deadline = Date.now() + 10 * 60_000
    while (uploaded.state === 'PROCESSING') {
      if (Date.now() > deadline)
        throw new TranscriptionError(
          tr('音频处理超时，请稍后重试。', 'Audio processing timed out. Try again later.'),
        )
      await waitForPoll(signal)
      uploaded = await client.files.get({ name, config: { abortSignal: signal } })
    }
    signal.throwIfAborted()
    if (!uploaded.uri || uploaded.state === 'FAILED') {
      throw new TranscriptionError(
        tr(
          'Google 无法读取此文件，请转换为 MP3 或 WAV 后重试。',
          'Google could not read the file. Convert to MP3 or WAV and retry.',
        ),
      )
    }

    onStatus(
      diarize
        ? tr('正在逐词转写并区分说话人…', 'Transcribing words and identifying speakers…')
        : tr('正在逐词转写…', 'Transcribing words…'),
    )
    const result = await client.interactions.create(
      {
        model: 'gemini-transcribe-1',
        store: false,
        input: [{ type: 'audio', uri: uploaded.uri, mime_type: mimeType }],
        generation_config: {
          transcription_config: {
            mode: {
              type: 'verbatim',
              timestamp_granularities: ['word'],
              ...(diarize ? { diarization_mode: 'speaker' } : {}),
            },
          },
        },
      },
      { signal, timeout_ms: 30 * 60_000, retries: { strategy: 'none' } },
    )
    signal.throwIfAborted()
    return parseTranscript(result, durationSeconds, onWarning ?? onStatus)
  } catch (error) {
    signal.throwIfAborted()
    throw geminiError(error)
  } finally {
    // Cleanup must still run if the user cancels. Do not pass the aborted signal.
    if (name && client) {
      try {
        await client.files.delete({ name, config: { httpOptions: { timeout: 8000 } } })
      } catch {
        // The upload may still exist after a cancel too. Progress text is
        // stale by then, so use only the dedicated warning channel.
        const warn = onWarning ?? (signal.aborted ? undefined : onStatus)
        warn?.(
          tr(
            '未能确认云端文件已删除。Google Files 会在上传后 48 小时自动清理。',
            'Could not confirm remote file removal. Google Files deletes uploads after 48 hours.',
          ),
        )
      }
    }
    signal.throwIfAborted()
  }
}

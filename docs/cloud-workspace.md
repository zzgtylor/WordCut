# WordCut workspace

[English](#english) · [中文](#中文) · [Deployment](#deployment)

## English

The public editor runs locally. A separate, private build offers Cloudflare processing and encrypted transfers. Open the workspace URL your operator gave you. The public demo and a private workspace have separate browser storage. Keep every original and a project backup when switching sites.

### Edit a short clip

1. Choose **Cloud → Connect** and enter the workspace access code on a trusted device. The connection lasts up to seven days. On a narrow screen, open **Commands** in the transcript toolbar.
2. Choose **Import**, select one recording and click **Upload & transcribe**. Cloudflare returns timed words and a waveform overview. Check names and cut boundaries while listening. The device first checks the duration using local media metadata. A known overlong clip is blocked before upload. If the browser cannot read the duration, the service checks it after you confirm the upload.
3. Select a sentence and press Backspace. Use **⌘K** or **Ctrl+K** and enter a time such as `01:20` to jump in the edited cut. Press **M** for chapters. Save a named version before experimenting. Each local draft holds up to ten versions, and restoring one is undoable.
4. Choose **Export** and confirm **Upload & render** for MP4, WAV or MP3. Cloud exports can reduce steady background noise and normalize loudness to −16 LUFS across all three formats, and MP4 exports support aspect-ratio cropping (`9:16`, `4:5`, `1:1`, `16:9`) with crop focus positioning as well as optional burned-in captions. For sidecar captions without uploading transcript text, choose **Transcript & captions ZIP** — the bundle contains the retained transcript, SRT, WebVTT and a chapter list when available. For HDR 10-bit hardware encoding, speaker-name caption burn-in, FCPXML / Premiere XML timelines, Word (`.docx`) files, or clips above the cloud limits, click **More export options** to switch to local device export in one click.
5. **Install** shows the steps for your browser. Use **Enable offline editing** to cache the app, editing tools and samples. This cache excludes your files, speech models and private API responses. Cloud processing and transfers require a network connection.

**Cloud processing** sends the original recording for transcription. Rendering sends the required originals, including removed passages, and an edit list with timings and hashes. By default, the export list strips all words, speaker names, original filenames, corrections, chapters and project history. If you turn on **Burn captions into MP4**, WordCut shows a privacy disclosure and requires an explicit opt-in before enabling upload; even after opting in, only retained non-deleted caption words and spacing are sent for rendering, while deleted words, speaker names, text-correction history (`originalText`), chapters, filenames, API keys and undo history are never sent. Media may still contain identifying information. Cloudflare can process the unencrypted media in these sessions over an encrypted connection. WordCut closes the processing session after use and does not put these files in draft storage. Disconnect on shared devices and remove any local drafts or downloaded files you no longer need.

### Move a cut between devices

- On the connected device, wait for transcription and source verification. Choose **Transfer → Save current cut → Encrypt & save to cloud**. Copy the recovery code or download `WordCut-recovery.txt` before closing the dialog. Save the expiry time too.
- On another device open the **same site** and choose **Transfer** (or **Commands → Encrypted drafts** on a narrow screen). A signed-out device opens the recovery form directly. If already connected, select **Restore or delete** first. Paste the code or choose **Load code file**. Select **Decrypt project**, check the project and open it. Restoring needs only the recovery code. Cloud processing, saving and deletion also need a workspace connection.
- To remove a copy early, enter that code in **Restore or delete** while connected, choose **Delete cloud copy** and confirm. For a new cut, save again and keep the new code. Earlier saves have their own codes and deadlines.

**Anyone with the recovery code can read the originals.** Keep it private. It includes the decryption key, which the app never sends to storage. WordCut cannot recover a lost code. The device encrypts the current project, transcript, chapter information and referenced originals, including deleted material. Undo history stays on this device. Named versions stay here by default. Select **Also include portable named versions** to transfer versions that use only the current media. Versions requiring extra originals stay here. Open **Saved versions** after recovery to restore a transferred cut. Saving and opening a transfer are explicit actions. There is no background synchronization.

The transfer expires **24 hours after the server issues its ticket**, even if you reopen it. Upload the parts within 15 minutes. The server rejects expired tickets and each stored part has the same absolute expiry. [KV propagation](https://developers.cloudflare.com/kv/concepts/how-kv-works/) across locations can take a minute or longer. If the new device cannot see a recent save, wait briefly and retry on the original URL. Early deletion can also take time to propagate and cannot remove downloaded copies. Keep separate permanent backups.

### Limits for a personal deployment

| Operation | Limits |
| --- | --- |
| Transcription | One original, at most 64 MiB and 5 minutes. Choose English, Chinese · Simplified (converts output to simplified characters) or automatic detection (preserves the model's original script). Unlabelled gaps are checked locally for audible activity before batch shortening. |
| Media export | Up to 8 originals. Total upload including the edit list at most 64 MiB. Edit list at most 8 MiB. Each source and the finished cut at most 5 minutes. Output up to 96 MiB. MP4 offers 480p, 720p or 1080p SDR H.264 with optional aspect-ratio framing (`9:16`, `4:5`, `1:1`, `16:9`), noise reduction, −16 LUFS loudness normalization, and opt-in anonymous caption burn-in. HDR 10-bit hardware encoding, speaker-name burn-in, and XML / Word exports run locally on your device. |
| Processing time | 120 seconds for upload, processing and download. A slow network or a complex clip can exceed this window even within the size limits. |
| Encrypted transfer | At most 64 MiB for the entire package before encryption, including metadata. Up to 8 parts of 8 MiB each. Separate from the media processing limits. |

WordCut checks the shared [Browser Run allowance](https://developers.cloudflare.com/browser-run/limits/) and requires 125 seconds remaining before a new job. The Free plan provides ten browser minutes per day. These measure actual session time, independent of clip duration. The [Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/) and [KV](https://developers.cloudflare.com/kv/platform/limits/) quotas also apply. The browser allowance display covers Browser Run only. If the workspace is busy, wait and check again. If a job fails, the editor keeps your cut. You decide whether to retry or process on your device.

## 中文

公开站默认在本机处理。私人工作台需使用单独的网址。浏览器按网址分别保存草稿，换站前请留好原片和工程备份。

### 剪一段口播

1. 在可信设备打开私人工作台，点「云端 → 连接」，输入访问码，最长可保持连接 7 天。小屏设备可从文稿栏的「命令」进入。
2. 点「导入」选一份录音或视频，确认「上传并转写」后才开始上传。云端返回带时间的文字和波形概览。请边听边核对人名和剪口。选文件时浏览器先在本机读取时长，确认超限会直接拦截。若时长无法读取，仍可主动上传，由服务端核验。
3. 选中一句话，按退格键删掉对应的音视频。按 **⌘K** 或 **Ctrl+K**，输入 `01:20` 可跳到成片的对应位置。按 **M** 打开章节。大改前可以先保存一个版本，每份本机草稿最多留 10 个版本，恢复后还能撤销。
4. 点「导出」，选择 MP4、WAV 或 MP3，可开启降低持续底噪和 −16 LUFS 响度统一；MP4 还可选 `9:16`、`4:5`、`1:1`、`16:9` 画面裁切与保留位置，以及可选烧录字幕，确认后点「上传并生成」。只要文字和外挂字幕时，直接在本机生成「文稿与字幕 ZIP」，可打包保留的文字、SRT、WebVTT 及已添加的章节，无需上传文字。若需要 HDR 10 位硬件编码、烧录说话人姓名、FCPXML / Premiere XML 时间轴、Word 文档或导出超长素材，点「更多导出选项」即可一键切回本机导出。
5. 点「安装」按浏览器提示操作。选择「启用离线编辑」会缓存界面、剪辑工具和示例，缓存中不含个人文件、转写模型或私人接口响应。云处理和云草稿需联网。

**云处理会把原片交给 Cloudflare。** 转写上传一份原片。生成成片时上传用到的完整原片（包括剪掉的内容），以及包含时间和文件校验值的剪辑清单。默认情况下，清单会剥离全部文字、说话人姓名、原文件名、修正原词、章节名和历史记录。仅当你在 MP4 导出中主动勾选「将字幕烧录到 MP4」并阅读提示、明确勾选同意后，才会随清单发送必要的保留字幕文字与空格信息；即便开启烧录，已删字词、说话人姓名、校正原词（`originalText`）、章节名、原文件名、密钥与撤销历史也绝不发送。原片本身仍可包含隐私信息。传输过程加密，云端处理时能读取素材。WordCut 在处理结束后关闭会话，转写和导出不会顺带保存云草稿。共用设备用完请断开连接，并清理不需要的本机草稿和下载文件。

### 换台设备接着剪

- 等转写和原片校验结束，点「云草稿 → 保存当前剪辑 → 加密并存到云端」。关闭前复制恢复码，或下载 `WordCut-recovery.txt`，记好过期时间。
- 在另一台设备打开**相同网址**，点「云草稿」，小屏设备可选「命令 → 加密云草稿」。未连接时直接显示恢复框，已连接时先选「恢复或删除」。粘贴恢复码或点「读取恢复码文件」，再点「解密工程」，核对后打开。恢复只需要恢复码，使用云端算力、再保存或删除还需连接工作台。
- 想提前删除，在已连接的设备上输入对应恢复码，点「删除云端副本」并确认。每次保存都会生成独立副本、新恢复码和新的过期时间。

**拿到恢复码就能读取整份原片。** 恢复码包含解密密钥，应用不会将该密钥交给存储服务，丢失后无法找回。工程、文字、章节和用到的原片在设备上加密，原片包含被剪掉的部分。撤销记录仅留本机。命名版本默认留在本机，主动勾选「同时包含可迁移的命名版本」后，仅迁移只引用当前素材的版本。需要其他原片的版本留在本机。恢复工程后可在「历史版本」中查看和恢复。云草稿按次保存，不会后台自动同步。

从服务签发凭证时算起，**24 小时后过期**，重新打开不会续期。须在 15 分钟内上传各分块。每块都有相同的过期时间，服务端也会拒绝过期凭证。[跨地区缓存更新](https://developers.cloudflare.com/kv/concepts/how-kv-works/)可能需要一分钟或更久。刚保存还读不到时，请核对网址，稍后重试。提前删除也有传播延迟，已下载的副本仍会保留。请另存长期备份。

### 个人版额度

| 操作 | 限制 |
| --- | --- |
| 云端转写 | 每次 1 个原片，最多 64 MiB、5 分钟。自动识别保留模型原始字形，选「中文 · 简体」可转为简体字；空白段会在本机核对声音，避免批量缩短误剪未识别人声。 |
| 云端导出 | 最多 8 个原片，含剪辑清单合计最多 64 MiB，清单最多 8 MiB。每个原片和成片各限 5 分钟。下载文件最多 96 MiB，MP4 可选 480p、720p 或 1080p SDR（支持 `9:16` / `4:5` / `1:1` / `16:9` 裁切、降噪、−16 LUFS 响度统一及主动确认后的匿名烧录字幕）；HDR 10 位硬件编码、烧录说话人姓名与 XML / Word 导出在本机执行。 |
| 单次处理 | 上传、处理和下载合计最多 120 秒。网速慢或剪辑复杂时，即使体积合规也可能超时。 |
| 加密云草稿 | 加密前整个工程包最多 64 MiB，含原片和工程信息。最多 8 块，每块最多 8 MiB。 |

[Browser Run 免费额度](https://developers.cloudflare.com/browser-run/limits/)每天共享 10 分钟，按实际会话耗时计。新任务启动前需至少剩余 125 秒。面板显示这一项余量，[Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/) 和 [KV](https://developers.cloudflare.com/kv/platform/limits/) 另有配额。忙时请稍后重试，失败后剪辑仍会保留，可自行决定重试或切换到本机。

## Deployment

This build is for a single trusted operator. The editor shell is public. A workspace access code authorizes processing, saves and deletion. A transfer recovery code only grants read access to that cut. Do not put either code in a URL, a repository, build variables, analytics, screenshots or issue reports.

1. Use a **separate** Cloudflare Pages [Direct Upload project](https://developers.cloudflare.com/pages/get-started/direct-upload/) at the origin root. Keep the public editor and the private build on different origins. Check the Free plan, account usage and the limits above before enabling remote jobs. The application guard cannot enforce billing rules for other services in a shared account.
2. Build in a clean checkout with Node.js 24. Run `npm ci --ignore-scripts`, `npm test` and `npm run build:cloud`. Alternatively run the [Pages workflow](../.github/workflows/pages.yml) manually on a non-main branch with suite `preview`. Within one day, extract the tested `wordcut-cloud` artifact into `build/`. The `checks` suite runs coverage. The `full` suite covers the ordinary local build. Browser tests use public fixtures and simulated cloud endpoints. Test the deployed service with a non-sensitive clip as well.
3. Check `build/verified-cloud.json` against the checkout and the SHA-256 digests of all files under `build/cloud/`. Local builds use `local` as their commit marker unless you set `GITHUB_SHA`. Only deploy `build/cloud/`. The intermediate `dist/` lacks the gateway. The cloud build proxies allowlisted public model and runtime files from WordCut's public model host when local transcription is selected.
4. In a **private staging directory** keep the same relative paths for `build/cloud/` and a copy of [cloud/wrangler.jsonc](../cloud/wrangler.jsonc). Set `name` to your new project. Preserve the `BROWSER` and `AI` [bindings](https://developers.cloudflare.com/pages/functions/bindings/). For encrypted transfers create a fresh KV namespace and add the following top-level property to this staged [configuration](https://developers.cloudflare.com/pages/functions/wrangler-configuration/), replacing the placeholder with that namespace ID. If omitted, processing still works and cloud saves stay unavailable.

```json
{
  "kv_namespaces": [
    { "binding": "DRAFTS", "id": "<your-namespace-id>" }
  ]
}
```

5. In the new Pages project's settings create an encrypted secret named `WORDCUT_ACCESS`. Generate a high-entropy, URL-safe random code of 32–256 characters in a password manager. Keep it out of client assets. A successful login establishes a Secure, HttpOnly, SameSite=Strict session scoped to this origin. Changing the secret or moving to a different origin invalidates existing session signatures and draft tickets. Export backups first.
6. With Wrangler authenticated to the intended account, run the command below **from the staged `cloud/` directory**, replacing both placeholders with the exact project and its configured branch. The Worker is already bundled. Check the resulting deployment and bindings.

```sh
wrangler pages deploy ../build/cloud --project-name "<project>" --branch "<branch>" --no-bundle
```

7. On the target origin, `GET /api/cloud/health` should show `studio` and `ready` as true. A fresh, signed-out browser should get HTTP 401 from `/api/cloud/session`. Connect and check that `/api/cloud/session` returns `drafts: true` if enabled, then inspect `/api/cloud/quota`. Test a short clip, review the result, save a transfer, restore it in a different browser profile and delete the test transfer from the connected browser. Disconnect and confirm the session is denied. Inspect status codes and errors without logging cookies, access codes, tickets, recovery codes, audio or transcripts.

### Transfer format

The device generates a fresh 256-bit AES-GCM key per transfer and an independent 96-bit nonce per part. Each authentication tag binds the signed ticket and part index. The server sees a random identifier, sizes, expiry and encrypted parts. A valid read ticket yields encrypted bytes. Only the recovery code contains the secret needed to decrypt them. For the implementation see [client](../src/cloudDraft.ts), [format](../src/draftProtocol.ts), [gateway](../cloud/worker.ts) and [storage](../cloud/store.ts).

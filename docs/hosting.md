# Run WordCut online or offline

The [main site](https://wordcut-studio-an7.pages.dev/) serves its player, models and examples from the same origin. Use the [GitHub Pages mirror](https://zzgtylor.github.io/WordCut/) if the main site is unavailable. Open a demo before choosing your own recording to skip model downloads. Drafts and cached models belong to the browser and origin. Save a project ZIP before switching sites. To reopen it, choose Import and select the ZIP.

## Offline

**Install** lets you open the editor in its own window on supported browsers. **Enable offline editing** caches the editor, tools and samples for this site. Wait for **Offline editing is ready** before disconnecting. To activate an update, save your draft, close all WordCut windows and reopen the same site. This cache does not include personal media or transcription models.

### Download the editor with all local models

1. Download the offline ZIP and SHA256SUMS from the same [GitHub release](https://github.com/zzgtylor/WordCut/releases/latest). Compare the ZIP hash with its entry using `shasum -a 256` or PowerShell `Get-FileHash`. Extract it into an empty folder.
2. In that folder run `python3 -m http.server 8000 --bind 127.0.0.1 --directory WordCut` (Windows uses `py -3` in place of `python3`). Python 3.9 or newer is recommended.
3. Open [127.0.0.1:8000](http://127.0.0.1:8000/) in a current browser. Keep the server running. Use **On device** for transcription. Double-clicking the HTML file will prevent worker startup. Stop the local server with Ctrl+C.

The archive contains the demo recordings, runtime, model files, license notices and editor. Gemini, community links and the online feedback form need a connection. A browser can clear local storage. Keep a separate backup of your project and original recordings.

## Maintainers

- `npm run package:offline` builds all models and verifies the model and runtime digests, file list and public assets before producing the ZIP in `build/offline`. Run from a clean checkout with Node 24 and no model filter. Archive the previous ZIP elsewhere before rebuilding.
- `npm run build:edge` produces `build/edge`. The three large model files are split at 8 MiB boundaries and pinned in the bundle by SHA-256. Browser storage permitting, an interrupted download can reuse verified parts. Private windows may fetch them again. Complete files remain in ordinary self-hosted builds.
- The dedicated Cloudflare Pages deployment uses `build/edge` as its root with the repository's Pages Function and a D1 binding named `FEEDBACK`. Initialize an empty database with [feedback.sql](../scripts/feedback.sql). Only `/api/feedback` invokes the function. A HEAD request checks the binding and table without recording a vote. A rejected request never counts. Static editor assets remain available even when feedback is unavailable.
- After export an optional choice records one answer. The [feedback form](https://wordcut-studio-an7.pages.dev/feedback) allows a task, a result and optionally a device class and length band. The database increments a count by those choices and app version. It stores no IP address, account, media, filename, free-form text, transcript or per-user identifier. Hosting providers handle network requests in the usual way. Counts are voluntary responses and can include repeat answers. They cannot measure unique users or success rates across all editors.

The [listening page](https://wordcut-studio-an7.pages.dev/listening) also offers an anonymous comparison after both clips have played. A separate click records the format and which version had a problem, from the choices made before revealing the order. The mirror and offline builds make no feedback requests.

## 中文

[专用站点](https://wordcut-studio-an7.pages.dev/) 支持大模型分块校验。浏览器允许缓存时，中断后可以复用已下载的部分。[备用站点](https://zzgtylor.github.io/WordCut/) 和离线版保留完整模型。不同站点的草稿不互通，切换前请导出项目 ZIP，换站后从「导入」打开。

「安装」可以让字剪在独立窗口中打开，具体方式取决于浏览器。「启用离线编辑」会缓存当前站点的编辑器、工具和示例。看到「离线编辑已就绪」再断网。这份缓存不含原片和转写模型。更新时先保存草稿，关闭所有字剪窗口，再从同一站点打开。

需要离线转写时，下载同一版的离线 ZIP 和校验文件，核对后解压。在解压出的 WordCut 文件夹的上一级运行上方命令，打开本机地址，选择本地转写。没有网络时也能编辑和导出。匿名反馈仅在你主动点选时发送。服务按版本和固定选项计数，不保存录音、文稿、文件名或账号。盲听页面也可以在揭晓顺序后主动提交对比，只统计格式和揭晓前标出哪一版有问题，不包含设备备注。反馈次数可能包含重复提交。

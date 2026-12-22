import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Plugin } from 'vite'

// The page can hold a Gemini key and private recordings. Only this site's own
// code runs, and the only other server it can reach is Gemini, when asked to.
const policy = {
  'default-src': "'self'",
  'script-src': "'self' 'wasm-unsafe-eval'",
  // The audio and HEVC libraries start their workers from memory.
  'worker-src': "'self' blob:",
  'connect-src': "'self' blob: data: https://generativelanguage.googleapis.com",
  'img-src': "'self' blob: data:",
  'media-src': "'self' blob:",
  // React sets positions and colors from code, which this allows.
  'style-src': "'self'",
  'object-src': "'none'",
  'base-uri': "'none'",
  'form-action': "'none'",
}

const content = Object.entries(policy)
  .map((entry) => entry.join(' '))
  .join('; ')

export function contentPolicy(): Plugin {
  return {
    name: 'wordcut-content-policy',
    // The development server needs inline code of its own.
    apply: (_, { command, isPreview }) => command === 'build' || !!isPreview,
    transformIndexHtml: () => [
      {
        tag: 'meta',
        attrs: { 'http-equiv': 'Content-Security-Policy', content },
        injectTo: 'head-prepend',
      },
    ],
    // Vite copies the pages under public/ as they are.
    async writeBundle({ dir }) {
      for (const page of ['voice', 'examples']) {
        const file = join(dir!, page, 'index.html')
        const html = await readFile(file, 'utf8')
        const tag = `<meta http-equiv="Content-Security-Policy" content="${content}">`
        if (!html.includes('<head>')) throw new Error(`${file} has no <head> for its content policy.`)
        await writeFile(
          file,
          html.replace('<head>', () => `<head>\n${tag}`),
        )
      }
    },
    // A background task follows the header of its own script, not the page, and
    // only a header can stop framing. docker/nginx.conf sends the same one.
    configurePreviewServer(server) {
      server.middlewares.use((_req, res, next) => {
        res.setHeader('Content-Security-Policy', content + "; frame-ancestors 'self'")
        next()
      })
    },
  }
}

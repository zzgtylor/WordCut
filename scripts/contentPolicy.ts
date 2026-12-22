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
  // React writes positions and colors as style attributes.
  'style-src': "'self' 'unsafe-inline'",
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
    // A background task follows the header of its own script, not the page.
    // docker/nginx.conf sends the same one.
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        if (/\.m?js($|\?)/.test(req.url ?? '')) res.setHeader('Content-Security-Policy', content)
        next()
      })
    },
  }
}

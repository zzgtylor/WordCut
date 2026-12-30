import type { Track } from './project'
import { buildPlan, type Token } from './edl'
import { renderDocument } from './cloudClient'
import { MOVIE_SECONDS, MOVIE_JSON, movieManifest, type MovieResolution } from './movieProtocol'

export function movieEdit(track: Track, tokens: Token[], resolution: MovieResolution) {
  if (!track.video) throw Error('media')
  if (track.duration > MOVIE_SECONDS) throw Error('movie-duration')
  const { docText, media } = renderDocument(track, tokens, false, MOVIE_SECONDS)
  if (media.length !== 1) throw Error('sources')
  const file = media[0]
  const data = movieManifest({
    version: 1,
    bytes: file.size,
    expected: buildPlan(tokens, track.duration).total,
    resolution,
    doc: JSON.parse(docText),
  })
  const manifest = new Blob([JSON.stringify(data)], { type: 'application/json' })
  if (manifest.size > MOVIE_JSON) throw Error('document')
  return { file, manifest }
}

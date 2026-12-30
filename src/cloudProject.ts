import { partitionPortableVersions, projectData, openDocument, type Track } from './project'
import type { SavedCut, Token } from './edl'

/** Local undo can retain the old base. Never include it in a transfer unless a span uses it. */
export function activeSources(track: Track) {
  const order = track.sequence ? [...new Set(track.sequence.map((s) => s.asset))] : [0]
  const index = new Map(order.map((asset, i) => [asset, i]))
  const assets = track.sequence ? order.map((i) => track.assets?.[i]) : [track]
  if (!assets.length || !assets.every((t): t is Track => !!t)) throw Error('source')
  const sequence = track.sequence?.map(({ start, end, asset, noBorrow }) => ({
    start,
    end,
    asset: index.get(asset)!,
    noBorrow,
  }))
  return { assets, sequence }
}

export function canArchive(track: Track, assets: Track[]) {
  return !track.partial && assets.every((t) => !t.pendingHash && !!t.hash)
}

export function cloudVersionScope(track: Track, versions: readonly SavedCut[] | undefined = track.versions) {
  if (!versions?.length) return { portable: [] as SavedCut[], omitted: [] as SavedCut[] }
  if (track.partial) return { portable: [] as SavedCut[], omitted: [...versions] }
  try {
    const { assets, sequence } = activeSources(track)
    if (!canArchive(track, assets)) return { portable: [] as SavedCut[], omitted: [...versions] }
    return partitionPortableVersions({ ...assets[0], title: track.title, assets, sequence }, versions)
  } catch {
    return { portable: [] as SavedCut[], omitted: [...versions] }
  }
}

export function checkedDraft(
  track: Track,
  tokens: Token[],
  versions: readonly SavedCut[] = [],
) {
  try {
    const { assets, sequence } = activeSources(track)
    if (!canArchive(track, assets)) throw Error()
    const source = { ...assets[0], title: track.title, assets, sequence }
    const { portable, omitted } = partitionPortableVersions(source, versions)
    // Match the package reader's metadata, including the decoder clock of each recording.
    const document = projectData(source, tokens, portable)
    openDocument(JSON.parse(document), assets[0], assets.slice(1))
    return { document, assets, portable, omitted }
  } catch {
    throw Error('invalid')
  }
}

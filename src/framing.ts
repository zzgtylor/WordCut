import type { Track } from './project'

export type Shape = 'source' | '9:16' | '4:5' | '1:1' | '16:9'
/** Which part of the picture stays: 0 is left or top, 1 is right or bottom. */
export type Framing = { shape: Shape; focus: number }
export const wholePicture: Framing = { shape: 'source', focus: 0.5 }

type Size = { width: number; height: number }
const sizes: Record<Exclude<Shape, 'source'>, Size> = {
  '9:16': { width: 1080, height: 1920 },
  '4:5': { width: 1080, height: 1350 },
  '1:1': { width: 1080, height: 1080 },
  '16:9': { width: 1920, height: 1080 },
}

/** The picture that an export starts from. Platforms expect the full size,
 * so a cropped small recording is enlarged instead of being delivered tiny. */
export function framedVideo(video: NonNullable<Track['video']>, { shape }: Framing) {
  return shape === 'source' ? video : { ...video, ...sizes[shape] }
}

/** Where to draw a picture so that it fills the frame. The rest is cut off. */
export function coverBox(picture: Size, frame: Size, focus: number) {
  const at = Number.isFinite(focus) ? Math.max(0, Math.min(1, focus)) : 0.5
  const scale = Math.max(frame.width / picture.width, frame.height / picture.height)
  const width = picture.width * scale
  const height = picture.height * scale
  // Adding 0 turns a negative zero into a plain one.
  return { x: (frame.width - width) * at + 0, y: (frame.height - height) * at + 0, width, height }
}

/** The direction in which the picture can be moved inside the frame. */
export function cropAxis(picture: Size, shape: Shape): 'x' | 'y' | undefined {
  if (shape === 'source') return
  const difference = picture.width / picture.height - sizes[shape].width / sizes[shape].height
  if (Math.abs(difference) < 0.005) return
  return difference > 0 ? 'x' : 'y'
}

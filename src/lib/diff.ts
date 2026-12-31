import pixelmatch from 'pixelmatch'
import { PNG } from 'pngjs'
import type { Box, Tile } from './types.ts'

/**
 * Changed pixels one area may hold before the tile fails, whatever the page ratio. The ratio
 * alone lets a changed icon pass on a long page. In repeat captures of unchanged screens, noise
 * left at most 26 such pixels; a clipped 12x23 px outline left 65.
 */
export const DEFAULT_MAX_REGION_PIXELS = 30

/** Regions left out of a comparison: masks set at capture plus masks saved with the baseline. */
export const ignoredBoxes = (tile: Pick<Tile, 'masks'>, approved: Box[] = []): Box[] => [
  ...(tile.masks ?? []).flatMap((mask) => mask.boxes),
  ...approved,
]

export interface DiffResult {
  sizeMismatch: boolean
  diffPixels: number
  ratio: number
  exceeds: boolean
  diff?: PNG
  regions?: Box[]
  /** Pixels in the largest changed area that a one-pixel move does not explain. */
  largestRegion?: number
  /** Pixels whose RGBA bytes differ at all, after masks. Ignores pixelmatch's perceptual threshold. */
  exactDiffPixels?: number
  /** exactDiffPixels over the image area. */
  exactRatio?: number
  /**
   * Within the perceptual threshold, yet more than `threshold` of the pixels changed exactly:
   * a low-contrast change such as a token color shift that pixelmatch's YIQ tolerance hides.
   */
  subtle?: boolean
}

/** Count pixels whose RGBA bytes differ. Both buffers have the same length. */
function countExact(a: Uint8Array, b: Uint8Array): number {
  let n = 0
  for (let i = 0; i < a.length; i += 4)
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3])
      n++
  return n
}

const isChanged = (diff: PNG, i: number): boolean =>
  diff.data[i] === 255 && diff.data[i + 1] === 0 && diff.data[i + 2] === 0

/**
 * Whether the pixel is one of the colors around the same spot in the other image, or a blend of
 * two of them. All channels are matched together: separate ranges would let black pass between a
 * red pixel and a blue one.
 */
function hasNearbyMatch(
  from: Uint8Array,
  to: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  tolerance: number,
): boolean {
  const near: number[] = []
  for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++)
    for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++)
      near.push((ny * width + nx) * 4)
  const i = (y * width + x) * 4
  return near.some((a, at) =>
    near.slice(at).some((b) => {
      let dot = 0
      let length = 0
      for (let c = 0; c < 4; c++) {
        const step = (to[b + c] ?? 0) - (to[a + c] ?? 0)
        dot += ((from[i + c] ?? 0) - (to[a + c] ?? 0)) * step
        length += step * step
      }
      // How far along the way from a to b the closest blend lies.
      const t = length ? Math.min(1, Math.max(0, dot / length)) : 0
      for (let c = 0; c < 4; c++) {
        const blend = (to[a + c] ?? 0) * (1 - t) + (to[b + c] ?? 0) * t
        if (Math.abs((from[i + c] ?? 0) - blend) > tolerance) return false
      }
      return true
    }),
  )
}

/**
 * Size of the largest changed area, in pixels, not counting pixels that a move of up to one pixel
 * explains. Browsers place text and borders on fractional pixels, so an unchanged label can land
 * one pixel away in the next capture. A shape that appeared, vanished or changed color has no
 * match nearby in one of the two images. Changed rows at most 8 unchanged rows apart form one
 * area, the grouping the review's Changed area uses.
 */
function largestChangedRegion(
  diff: PNG,
  base: Uint8Array,
  current: Uint8Array,
  tolerance: number,
): number {
  const { width, height } = diff
  let largest = 0
  let area = 0
  let lastRow = Number.NEGATIVE_INFINITY
  for (let y = 0; y < height; y++) {
    let changed = false
    let row = 0
    for (let x = 0; x < width; x++) {
      if (!isChanged(diff, (y * width + x) * 4)) continue
      changed = true
      if (
        !hasNearbyMatch(base, current, width, height, x, y, tolerance) ||
        !hasNearbyMatch(current, base, width, height, x, y, tolerance)
      )
        row++
    }
    if (!changed) continue
    area = y - lastRow <= 9 ? area + row : row
    lastRow = y
    largest = Math.max(largest, area)
  }
  return largest
}

/** No resizing: a size mismatch counts as changed. */
export function compareImages(
  base: PNG,
  cur: PNG,
  threshold: number,
  pixelThreshold = 0.1,
  ignored: Box[] = [],
  withRegions = true,
): DiffResult {
  if (base.width !== cur.width || base.height !== cur.height) {
    return { sizeMismatch: true, diffPixels: -1, ratio: 1, exceeds: true }
  }
  const diff = new PNG({ width: base.width, height: base.height })
  const baseData = ignored.length ? Buffer.from(base.data) : base.data
  const currentData = ignored.length ? Buffer.from(cur.data) : cur.data
  for (const box of ignored) {
    if (![box.x, box.y, box.w, box.h].every(Number.isFinite) || box.w <= 0 || box.h <= 0) continue
    for (
      let y = Math.max(0, Math.floor(box.y));
      y < Math.min(base.height, Math.ceil(box.y + box.h));
      y++
    ) {
      const start = (y * base.width + Math.max(0, Math.floor(box.x))) * 4
      const end = (y * base.width + Math.min(base.width, Math.ceil(box.x + box.w))) * 4
      if (end > start) {
        baseData.fill(0, start, end)
        currentData.fill(0, start, end)
      }
    }
  }
  const diffPixels = pixelmatch(baseData, currentData, diff.data, base.width, base.height, {
    threshold: pixelThreshold,
  })
  const total = base.width * base.height
  const ratio = diffPixels / total
  const exceeds = ratio > threshold
  // Only count exactly when pixelmatch stayed under the threshold; above it the answer is already "changed".
  const exactDiffPixels = exceeds ? diffPixels : countExact(baseData, currentData)
  const exactRatio = exactDiffPixels / total
  const subtle = !exceeds && exactRatio > threshold
  // Above the threshold the tile has already changed, so the size of one area decides nothing.
  const largestRegion =
    diffPixels && !exceeds
      ? largestChangedRegion(diff, baseData, currentData, pixelThreshold * 255)
      : diffPixels
  // Group nearby changed rows into navigable regions; cap fragmentation at 100 regions.
  if (!withRegions)
    return {
      sizeMismatch: false,
      diffPixels,
      ratio,
      exceeds,
      diff,
      largestRegion,
      exactDiffPixels,
      exactRatio,
      subtle,
    }
  const regions: Box[] = []
  if (diffPixels)
    for (let y = 0; y < base.height; y++) {
      let left = base.width
      let right = -1
      for (let x = 0; x < base.width; x++) {
        const i = (y * base.width + x) * 4
        if (isChanged(diff, i)) {
          left = Math.min(left, x)
          right = x
        }
      }
      if (right < 0) continue
      const prev = regions[regions.length - 1]
      if (prev && (y - (prev.y + prev.h) <= 8 || regions.length >= 100)) {
        const end = Math.max(prev.x + prev.w, right + 1)
        prev.x = Math.min(prev.x, left)
        prev.w = end - prev.x
        prev.h = y - prev.y + 1
      } else regions.push({ x: left, y, w: right - left + 1, h: 1 })
    }
  return {
    sizeMismatch: false,
    diffPixels,
    ratio,
    exceeds,
    diff,
    regions,
    largestRegion,
    exactDiffPixels,
    exactRatio,
    subtle,
  }
}

/** Bounding box of the pixels for which `changed(i)` holds, or null when none do. */
function boundsOf(width: number, height: number, changed: (i: number) => boolean): Box | null {
  let left = width
  let top = height
  let right = -1
  let bottom = -1
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (!changed((y * width + x) * 4)) continue
      if (x < left) left = x
      if (x > right) right = x
      if (y < top) top = y
      bottom = y
    }
  return right < 0 ? null : { x: left, y: top, w: right - left + 1, h: bottom - top + 1 }
}

/** Bounding box of every pixel pixelmatch marked changed in a diff image, or null if none. */
export function changedBounds(diff: PNG): Box | null {
  return boundsOf(diff.width, diff.height, (i) => isChanged(diff, i))
}

/**
 * Bounding box of pixels whose RGBA bytes differ at all. For a subtle change the perceptual diff
 * image is empty, so the box has to come from the images themselves. Same-sized images only.
 */
export function exactChangedBounds(a: PNG, b: PNG): Box | null {
  return boundsOf(
    a.width,
    a.height,
    (i) =>
      a.data[i] !== b.data[i] ||
      a.data[i + 1] !== b.data[i + 1] ||
      a.data[i + 2] !== b.data[i + 2] ||
      a.data[i + 3] !== b.data[i + 3],
  )
}

export type PixelVerdict = 'size-changed' | 'changed' | 'subtle' | 'unchanged'

/**
 * What a pixel comparison means. `spine diff` and the review UI both call this, so CI and the
 * reviewer never disagree about a tile. A change over the region cap is a change even when its
 * exact bytes also count as subtle.
 */
export function pixelVerdict(r: DiffResult, maxRegionPixels?: number): PixelVerdict {
  if (r.sizeMismatch) return 'size-changed'
  const regionTooLarge = maxRegionPixels !== undefined && (r.largestRegion ?? 0) > maxRegionPixels
  if (r.exceeds || regionTooLarge) return 'changed'
  return r.subtle ? 'subtle' : 'unchanged'
}

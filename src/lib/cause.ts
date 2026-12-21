import type { PNG } from 'pngjs'
import type { Box } from './types.ts'

/** What the signature needs from one compared tile. Sizes and regions are in image pixels. */
export interface CauseInput {
  id: string
  viewport: number
  theme: string
  browser?: string
  width: number
  height: number
  /** Changed pixels over total pixels. */
  ratio: number
  regions: Box[]
  /** Coarse picture of the changed pixels (see changeShape). Tiles with different shapes never group. */
  shape?: string | null
}

export interface CauseGroup {
  signature: string
  /** Members in the order they were given. Always at least two. */
  tileIds: string[]
  /** Vertical extent of the shared change in image pixels, snapped to bands. */
  yRange: [number, number]
  position: 'top' | 'middle' | 'bottom'
  label: string
}

const BAND = 40
const COLUMNS = 10

/**
 * Heuristic for "same cause": one change (a dependency bump, a header tweak) paints the same area
 * of every page it touches. The signature is the viewport width, the theme, the union box of the
 * changed regions (x snapped to tenths of the tile width, y rounded to the nearest 40px) and a coarse
 * changed-pixel bucket. The route and state are left out on purpose, so /pricing and /about group
 * when the same header moved. It is loose on exact position and strict on shape; tiles whose
 * content was pushed down by different amounts will not group. Returns null when nothing changed.
 *
 * When the caller supplies `shape`, it is part of the signature, so two tiles group only when the
 * viewport, theme, bounding box, size of change AND the coarse pattern of changed pixels inside
 * that box all agree. Anything less is left ungrouped: a missed group costs one more click, a
 * wrong group risks approving a change nobody looked at.
 */
export function changeSignature(input: CauseInput): string | null {
  const { regions, width, height } = input
  if (!regions.length || width <= 0 || height <= 0) return null
  const x0 = Math.min(...regions.map((r) => r.x))
  const x1 = Math.max(...regions.map((r) => r.x + r.w))
  const y0 = Math.min(...regions.map((r) => r.y))
  const y1 = Math.max(...regions.map((r) => r.y + r.h))
  const col0 = Math.floor((x0 / width) * COLUMNS)
  const col1 = Math.ceil((x1 / width) * COLUMNS)
  const band0 = Math.round(y0 / BAND) * BAND
  const band1 = Math.round(y1 / BAND) * BAND
  const bucket =
    input.ratio < 0.005 ? 'xs' : input.ratio < 0.02 ? 's' : input.ratio < 0.1 ? 'm' : 'l'
  return `${input.viewport}|${input.theme}${input.browser && input.browser !== 'chromium' ? `|${input.browser}` : ''}|x${col0}-${col1}|y${band0}-${band1}|${bucket}${input.shape ? `|s${input.shape}` : ''}`
}

/** Group tiles with equal signatures. Groups of one are dropped; biggest groups come first. */
export function groupByCause(inputs: CauseInput[]): CauseGroup[] {
  const bySignature = new Map<string, CauseInput[]>()
  for (const input of inputs) {
    const signature = changeSignature(input)
    if (!signature) continue
    const members = bySignature.get(signature)
    if (members) members.push(input)
    else bySignature.set(signature, [input])
  }
  const groups: CauseGroup[] = []
  for (const [signature, members] of bySignature) {
    const first = members[0]
    if (!first || members.length < 2) continue
    const match = signature.match(/\|y(\d+)-(\d+)\|/)
    const yRange: [number, number] = [Number(match?.[1]), Number(match?.[2])]
    const centre = (yRange[0] + yRange[1]) / 2 / first.height
    const position = centre < 0.25 ? 'top' : centre > 0.75 ? 'bottom' : 'middle'
    groups.push({
      signature,
      tileIds: members.map((m) => m.id),
      yRange,
      position,
      label: `${members.length} tiles, same change near ${position} ${yRange[0]}-${yRange[1]}px`,
    })
  }
  return groups.sort((a, b) => b.tileIds.length - a.tileIds.length)
}

const SHAPE_COLS = 8
const SHAPE_ROWS = 4

/**
 * Fingerprint of what changed inside `box`: the box is cut into an 8x4 grid and each cell is on
 * when at least a quarter of its pixels are pixelmatch's changed-pixel red. Position-independent
 * (the box is relative to itself), so the same header restyle matches on every page, while a
 * different pattern in an equal-sized box does not. Returns null when the box is empty.
 */
export function changeShape(diff: PNG, box: Box): string | null {
  const x0 = Math.max(0, Math.floor(box.x))
  const y0 = Math.max(0, Math.floor(box.y))
  const x1 = Math.min(diff.width, Math.ceil(box.x + box.w))
  const y1 = Math.min(diff.height, Math.ceil(box.y + box.h))
  const w = x1 - x0
  const h = y1 - y0
  if (w <= 0 || h <= 0) return null
  const hits = new Array<number>(SHAPE_COLS * SHAPE_ROWS).fill(0)
  const area = new Array<number>(SHAPE_COLS * SHAPE_ROWS).fill(0)
  for (let y = y0; y < y1; y++) {
    const row = Math.min(SHAPE_ROWS - 1, Math.floor(((y - y0) / h) * SHAPE_ROWS))
    for (let x = x0; x < x1; x++) {
      const cell =
        row * SHAPE_COLS + Math.min(SHAPE_COLS - 1, Math.floor(((x - x0) / w) * SHAPE_COLS))
      area[cell] = (area[cell] ?? 0) + 1
      const i = (y * diff.width + x) * 4
      if (diff.data[i] === 255 && diff.data[i + 1] === 0 && diff.data[i + 2] === 0)
        hits[cell] = (hits[cell] ?? 0) + 1
    }
  }
  return hits.map((n, c) => ((area[c] ?? 0) > 0 && n * 4 >= (area[c] ?? 0) ? '1' : '0')).join('')
}

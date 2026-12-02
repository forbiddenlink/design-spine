import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { PNG } from 'pngjs'

/**
 * Fleet sameness: does a screen in this project look like a screen in another project you own?
 *
 * Two signals, kept separate so a report can say why two screens match:
 * - `look`: cosine of CLIP image embeddings. Catches a shared recipe (layout, type, composition)
 *   even when the colors differ.
 * - `palette`: cosine of a 64-bin color histogram. Catches a shared palette only.
 *
 * Calibration (2026-12-02):
 * - 24 labelled hero crops plus recolored twins: palette alone gave 0.13 for a same-layout
 *   recolor and 0.35+ for a different layout in the same colors, so palette never flags.
 * - 31 live homepages at 1440px: look p50 0.57, p90 0.71, p97 0.75, max 0.82; palette p90 0.96
 *   (most sites are white or near-black, so palette cannot separate them). A rule that mixed
 *   palette in flagged 21 of 31 projects. Look >= 0.78 flags about 9 pairs, all above the p97.
 * This is warn-level evidence: the command warns by default and only `--strict` exits non-zero.
 * Known limit: the CLIP processor center-crops to a square, so the outer sides of a wide fold
 * do not count.
 */

export const EMBED_MODEL = 'Xenova/clip-vit-base-patch32'
export const FLAG_LOOK = 0.78

export interface FleetFingerprint {
  hist: number[]
  /** Embedding model id; null when no model was available. */
  model: string | null
  embedding: number[] | null
}

export interface FleetTile {
  route: string
  state: string
  viewport: number
  theme: 'light' | 'dark'
  fingerprint: FleetFingerprint
}

export interface FleetIndex {
  version: 1
  project: string
  runId: string
  indexedAt: string
  tiles: FleetTile[]
}

export interface Judgement {
  look: number | null
  palette: number
  score: number
  flagged: boolean
}

const unit = (v: number[]): number[] => {
  const n = Math.hypot(...v)
  return n ? v.map((x) => x / n) : v
}

const cosine = (a: number[], b: number[]): number => {
  if (a.length !== b.length) return 0
  let s = 0
  for (let i = 0; i < a.length; i++) s += (a[i] as number) * (b[i] as number)
  return s
}

/** First screen of a full-page capture, at a 16:10 fold. */
export function cropFold(img: PNG): PNG {
  const height = Math.min(img.height, Math.round(img.width * 0.625))
  if (height === img.height) return img
  const out = new PNG({ width: img.width, height })
  img.data.copy(out.data, 0, 0, img.width * height * 4)
  return out
}

/** Box-average to a small grid, then a 4x4x4 RGB histogram, square-rooted and unit length. */
export function colorHistogram(img: PNG, gw = 64, gh = 40): number[] {
  const bins = new Array<number>(64).fill(0)
  for (let gy = 0; gy < gh; gy++) {
    const y0 = Math.floor((gy * img.height) / gh)
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * img.height) / gh))
    for (let gx = 0; gx < gw; gx++) {
      const x0 = Math.floor((gx * img.width) / gw)
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * img.width) / gw))
      let r = 0
      let g = 0
      let b = 0
      let n = 0
      for (let y = y0; y < y1 && y < img.height; y++) {
        for (let x = x0; x < x1 && x < img.width; x++) {
          const i = (y * img.width + x) * 4
          r += img.data[i] as number
          g += img.data[i + 1] as number
          b += img.data[i + 2] as number
          n++
        }
      }
      if (!n) continue
      const q = (v: number): number => Math.min(3, Math.round(v / n) >> 6)
      bins[q(r) * 16 + q(g) * 4 + q(b)] = (bins[q(r) * 16 + q(g) * 4 + q(b)] as number) + 1
    }
  }
  return unit(bins.map(Math.sqrt))
}

export function judge(a: FleetFingerprint, b: FleetFingerprint): Judgement {
  const palette = cosine(a.hist, b.hist)
  const look =
    a.embedding && b.embedding && a.model && a.model === b.model
      ? cosine(a.embedding, b.embedding)
      : null
  if (look === null) return { look, palette, score: palette, flagged: false }
  return { look, palette, score: look, flagged: look >= FLAG_LOOK }
}

export const compareFingerprints = (a: FleetFingerprint, b: FleetFingerprint): number =>
  judge(a, b).score

const PROJECT_RE = /^[\w.@-]+$/

const indexPath = (fleetDir: string, project: string): string => {
  if (!PROJECT_RE.test(project) || project.startsWith('.')) {
    throw new Error(`Invalid project name "${project}". Use letters, digits, ".", "_", "-", "@".`)
  }
  return join(fleetDir, `${project}.json`)
}

export function saveFleetIndex(fleetDir: string, index: FleetIndex): string {
  const path = indexPath(fleetDir, index.project)
  mkdirSync(fleetDir, { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(index)}\n`)
  renameSync(tmp, path)
  return path
}

export function loadFleet(fleetDir: string): FleetIndex[] {
  if (!existsSync(fleetDir)) return []
  const out: FleetIndex[] = []
  for (const f of readdirSync(fleetDir).sort()) {
    if (!f.endsWith('.json')) continue
    try {
      const v = JSON.parse(readFileSync(join(fleetDir, f), 'utf8')) as FleetIndex
      if (v?.version === 1 && typeof v.project === 'string' && Array.isArray(v.tiles)) out.push(v)
    } catch {
      // One broken index must not hide the rest of the fleet.
    }
  }
  return out
}

export interface FleetHit extends Judgement {
  project: string
  route: string
  state: string
  viewport: number
}

/** Best match for one fingerprint among other projects' tiles of the same theme. */
export function nearestInFleet(
  fp: FleetFingerprint,
  fleet: FleetIndex[],
  opts: { exclude?: string; theme?: 'light' | 'dark' } = {},
): FleetHit | null {
  let best: FleetHit | null = null
  for (const entry of fleet) {
    if (entry.project === opts.exclude) continue
    for (const t of entry.tiles) {
      if (opts.theme && t.theme !== opts.theme) continue
      const j = judge(fp, t.fingerprint)
      if (!best || j.score > best.score) {
        best = {
          ...j,
          project: entry.project,
          route: t.route,
          state: t.state,
          viewport: t.viewport,
        }
      }
    }
  }
  return best
}

type Extractor = (img: PNG) => Promise<number[]>

let extractor: Promise<Extractor | null> | null = null

/**
 * CLIP embedder, loaded on first use. The model library is optional: when it is not installed
 * (for example in the compiled binary) this returns null and fleet falls back to palette only.
 */
export function loadEmbedder(): Promise<Extractor | null> {
  extractor ??= (async () => {
    try {
      const name = '@huggingface/transformers'
      const t = (await import(name)) as {
        pipeline: (
          task: string,
          model: string,
          o: object,
        ) => Promise<(x: unknown) => Promise<{ data: Float32Array }>>
        RawImage: new (data: Uint8ClampedArray, w: number, h: number, c: number) => unknown
      }
      const pipe = await t.pipeline('image-feature-extraction', EMBED_MODEL, { dtype: 'fp32' })
      return async (img: PNG) => {
        const raw = new t.RawImage(new Uint8ClampedArray(img.data), img.width, img.height, 4)
        const out = await pipe(raw)
        return unit(Array.from(out.data))
      }
    } catch {
      return null
    }
  })()
  return extractor
}

export async function fingerprintPng(
  buffer: Buffer,
  embed: Extractor | null,
): Promise<FleetFingerprint> {
  const fold = cropFold(PNG.sync.read(buffer))
  return {
    hist: colorHistogram(fold),
    model: embed ? EMBED_MODEL : null,
    embedding: embed ? await embed(fold) : null,
  }
}

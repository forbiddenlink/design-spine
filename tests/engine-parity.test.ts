import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { afterEach, describe, expect, it } from 'vitest'
import { buildComparison } from '../src/lib/comparison.ts'
import { diffRun } from '../src/lib/diff-run.ts'
import type { RunRecord } from '../src/lib/types.ts'

// `spine diff` (the CI gate) and the review app classify tiles separately. They must agree,
// or a reviewer sees "unchanged" or "subtle" on a screen CI fails, or the other way round.
const reviewLabel: Record<string, string> = {
  ok: 'unchanged',
  CHANGED: 'changed',
  subtle: 'subtle',
  'size-changed': 'size-changed',
  new: 'new',
  'no-capture': 'no-capture',
  'structure-changed': 'structure-changed',
}

const W = 400
const H = 3000

/** A white page with optional dark block (perceptual change) and faint band (exact-only change). */
function page(o: { block?: boolean; faint?: boolean; width?: number } = {}): Buffer {
  const width = o.width ?? W
  const png = new PNG({ width, height: H })
  png.data.fill(255)
  const set = (x: number, y: number, v: number): void => {
    const i = (y * width + x) * 4
    png.data[i] = v
    png.data[i + 1] = v
    png.data[i + 2] = v
  }
  // 1,600 px: under the 0.2% page ratio (2,400 px), over a 500 px region cap.
  if (o.block) for (let y = 100; y < 140; y++) for (let x = 100; x < 140; x++) set(x, y, 0)
  // 4,000 px shifted by one level: invisible to the perceptual diff, counted by the exact one.
  if (o.faint) for (let y = 1000; y < 1010; y++) for (let x = 0; x < 400; x++) set(x, y, 254)
  return PNG.sync.write(png)
}

let root = ''
afterEach(() => rmSync(root, { recursive: true, force: true }))

async function both(
  current: Buffer | null,
  baseline: Buffer | null,
  maxRegionPixels?: number,
): Promise<{ cli: string; review: string }> {
  root = mkdtempSync(join(tmpdir(), 'spine-parity-'))
  const dir = join(root, '.design-spine/runs/r')
  const bdir = join(root, '.design-spine/baselines')
  mkdirSync(dir, { recursive: true })
  mkdirSync(bdir, { recursive: true })
  if (current) writeFileSync(join(dir, 'home.png'), current)
  if (baseline) writeFileSync(join(bdir, 'home.png'), baseline)
  const run = { id: 'r', tiles: [{ id: 'home', file: 'home.png' }] } as RunRecord
  writeFileSync(join(dir, 'run.json'), JSON.stringify(run))
  const config = { threshold: 0.002, pixelThreshold: 0.1, maxRegionPixels }
  // The review app reads the last diff's settings from diff.json.
  writeFileSync(join(dir, 'diff.json'), JSON.stringify(config))
  const result = await diffRun({ root, dir, ...config })
  const cli = result.rows[0]?.result ?? 'missing'
  const review = buildComparison(dir, run).report.tiles.home?.status ?? 'missing'
  return { cli, review }
}

describe('spine diff and the review app classify a tile the same way', () => {
  const cases: [string, () => Buffer | null, () => Buffer | null, number?][] = [
    ['identical', () => page(), () => page()],
    ['big change', () => page({ block: true, faint: true }), () => page()],
    ['block under the page ratio', () => page({ block: true }), () => page()],
    ['block over the region cap', () => page({ block: true }), () => page(), 500],
    ['faint change only', () => page({ faint: true }), () => page()],
    [
      'faint change plus a block over the region cap',
      () => page({ block: true, faint: true }),
      () => page(),
      500,
    ],
    ['size change', () => page({ width: 401 }), () => page()],
    ['no baseline', () => page(), () => null],
    ['no capture', () => null, () => page()],
  ]
  for (const [name, current, baseline, cap] of cases)
    it(name, async () => {
      const { cli, review } = await both(current(), baseline(), cap)
      expect(review).toBe(reviewLabel[cli])
    })
})

import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'
import {
  colorHistogram,
  compareFingerprints,
  cropFold,
  type FleetFingerprint,
  type FleetIndex,
  judge,
  loadFleet,
  nearestInFleet,
  saveFleetIndex,
} from '../src/lib/fleet.ts'

// 24 hero crops from the 2026-10-30 fleet design hunt, in three hand-labelled groups:
// paper-* share one recipe (cream paper, serif headline, right-side card), navy-* share a
// generic dark SaaS recipe, strong-* are distinct sites. A similarity signal is useful only
// if paper/navy pairs score above pairs across groups.
const dir = join(import.meta.dirname, '../fixtures/fleet')
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.png'))
  .sort()
const group = (f: string): string => f.split('-')[0] as string
const png = (f: string): PNG => PNG.sync.read(readFileSync(join(dir, f)))

function fp(hist: number[]): FleetFingerprint {
  return { hist, model: null, embedding: null }
}

describe('colorHistogram', () => {
  it('separates the labelled recipes (AUC >= 0.9, every nearest neighbour in its own group)', () => {
    const vecs = files.map((f) => fp(colorHistogram(png(f))))
    const pos: number[] = []
    const neg: number[] = []
    for (let i = 0; i < files.length; i++) {
      for (let j = i + 1; j < files.length; j++) {
        const s = compareFingerprints(vecs[i] as FleetFingerprint, vecs[j] as FleetFingerprint)
        const same = group(files[i] as string) === group(files[j] as string)
        if (same && group(files[i] as string) !== 'strong') pos.push(s)
        else neg.push(s)
      }
    }
    let wins = 0
    for (const p of pos) for (const n of neg) wins += p > n ? 1 : p === n ? 0.5 : 0
    expect(wins / (pos.length * neg.length)).toBeGreaterThanOrEqual(0.9)

    for (let i = 0; i < files.length; i++) {
      const g = group(files[i] as string)
      if (g === 'strong') continue
      let best = -2
      let bestJ = -1
      for (let j = 0; j < files.length; j++) {
        if (i === j) continue
        const s = compareFingerprints(vecs[i] as FleetFingerprint, vecs[j] as FleetFingerprint)
        if (s > best) {
          best = s
          bestJ = j
        }
      }
      expect(group(files[bestJ] as string), files[i]).toBe(g)
    }
  })

  it('returns a unit vector', () => {
    const h = colorHistogram(png(files[0] as string))
    expect(Math.hypot(...h)).toBeCloseTo(1, 6)
  })
})

describe('cropFold', () => {
  it('keeps the first screen of a full-page capture', () => {
    const tall = new PNG({ width: 100, height: 1000 })
    const out = cropFold(tall)
    expect(out.width).toBe(100)
    expect(out.height).toBe(63)
  })
  it('leaves a short image whole', () => {
    const short = new PNG({ width: 100, height: 40 })
    expect(cropFold(short).height).toBe(40)
  })
})

describe('compareFingerprints', () => {
  it('ranks by look, not palette, when both carry the same model', () => {
    const a: FleetFingerprint = { hist: [1, 0], model: 'm@1', embedding: [1, 0] }
    const b: FleetFingerprint = { hist: [1, 0], model: 'm@1', embedding: [0, 1] }
    expect(compareFingerprints(a, b)).toBeCloseTo(0, 6)
  })
  it('falls back to the histogram when the embedding models differ', () => {
    const a: FleetFingerprint = { hist: [1, 0], model: 'm@1', embedding: [1, 0] }
    const b: FleetFingerprint = { hist: [1, 0], model: 'm@2', embedding: [0, 1] }
    expect(compareFingerprints(a, b)).toBeCloseTo(1, 6)
  })
})

describe('judge', () => {
  it('never flags on palette alone', () => {
    const a = fp([1, 0])
    expect(judge(a, a)).toMatchObject({ look: null, palette: 1, flagged: false })
  })
  it('flags a near-identical look even when the palette differs', () => {
    const a: FleetFingerprint = { hist: [1, 0], model: 'm', embedding: [1, 0] }
    const b: FleetFingerprint = { hist: [0, 1], model: 'm', embedding: [0.9, Math.sqrt(0.19)] }
    expect(judge(a, b).flagged).toBe(true)
  })
  it('does not flag a shared palette with a different look', () => {
    const a: FleetFingerprint = { hist: [1, 0], model: 'm', embedding: [1, 0] }
    const b: FleetFingerprint = {
      hist: [1, 0],
      model: 'm',
      embedding: [0.55, Math.sqrt(1 - 0.3025)],
    }
    expect(judge(a, b).flagged).toBe(false)
  })
})

describe('fleet index', () => {
  const entry = (project: string, hist: number[]): FleetIndex => ({
    version: 1,
    project,
    runId: 'r1',
    indexedAt: '2026-12-02T00:00:00Z',
    tiles: [
      {
        route: '/',
        state: 'ideal',
        viewport: 1280,
        theme: 'light',
        fingerprint: fp(hist),
      },
    ],
  })

  it('round-trips and finds the nearest tile in another project only', () => {
    const fleetDir = mkdtempSync(join(tmpdir(), 'spine-fleet-'))
    saveFleetIndex(fleetDir, entry('alpha', [1, 0]))
    saveFleetIndex(fleetDir, entry('beta', [0.8, 0.6]))
    saveFleetIndex(fleetDir, entry('self', [1, 0]))
    const fleet = loadFleet(fleetDir)
    expect(fleet.map((f) => f.project).sort()).toEqual(['alpha', 'beta', 'self'])
    const hit = nearestInFleet(fp([1, 0]), fleet, { exclude: 'self', theme: 'light' })
    expect(hit?.project).toBe('alpha')
    expect(hit?.score).toBeCloseTo(1, 6)
  })

  it('compares only tiles of the same theme', () => {
    const fleetDir = mkdtempSync(join(tmpdir(), 'spine-fleet-'))
    saveFleetIndex(fleetDir, entry('alpha', [1, 0]))
    expect(nearestInFleet(fp([1, 0]), loadFleet(fleetDir), { theme: 'dark' })).toBeNull()
  })

  it('rejects a project name that would escape the fleet directory', () => {
    const fleetDir = mkdtempSync(join(tmpdir(), 'spine-fleet-'))
    expect(() => saveFleetIndex(fleetDir, entry('../evil', [1, 0]))).toThrow(/project name/)
  })

  it('skips unreadable index files instead of failing the whole fleet', () => {
    const fleetDir = mkdtempSync(join(tmpdir(), 'spine-fleet-'))
    saveFleetIndex(fleetDir, entry('alpha', [1, 0]))
    writeFileSync(join(fleetDir, 'broken.json'), '{not json')
    expect(loadFleet(fleetDir).map((f) => f.project)).toEqual(['alpha'])
  })
})

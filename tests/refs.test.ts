import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildNorms,
  compareToNorms,
  loadRefSet,
  type PageTokens,
  type RawSamples,
  saveRefSet,
  summarize,
} from '../src/lib/refs.ts'

const raw = (over: Partial<RawSamples> = {}): RawSamples => ({
  viewport: 1440,
  fold: 900,
  headings: [{ size: 64, top: 120 }],
  text: [
    { size: 16, chars: 900 },
    { size: 14, chars: 100 },
  ],
  sectionPads: [96, 80, 112],
  containers: [1120, 1120, 720],
  radii: [8, 8, 9999],
  accents: [
    { hex: '#ff5a1f', area: 5000 },
    { hex: '#2244ff', area: 800 },
  ],
  ...over,
})

const tokens = (over: Partial<PageTokens> = {}): PageTokens => ({
  headingPx: 64,
  bodyPx: 16,
  scale: 4,
  sectionPadPx: 96,
  containerPx: 1120,
  radiusPx: 8,
  accents: [],
  ...over,
})

describe('summarize', () => {
  it('turns raw page samples into one token set', () => {
    expect(summarize(raw())).toEqual({
      headingPx: 64,
      bodyPx: 16,
      scale: 4,
      sectionPadPx: 96,
      containerPx: 1120,
      radiusPx: 8,
      accents: ['#ff5a1f', '#2244ff'],
    })
  })

  it('weights body size by how much text uses it', () => {
    const t = summarize(
      raw({
        text: [
          { size: 18, chars: 40 },
          { size: 15, chars: 2000 },
        ],
      }),
    )
    expect(t.bodyPx).toBe(15)
  })

  it('takes the widest constrained box as the container, not a narrow prose column', () => {
    expect(summarize(raw({ containers: [560, 600, 640, 1280] })).containerPx).toBe(1280)
  })

  it('caps pill radii so one pill button does not read as a huge radius', () => {
    expect(summarize(raw({ radii: [9999, 9999, 4] })).radiusPx).toBe(64)
  })

  it('uses the largest heading in the first screen only', () => {
    const t = summarize(
      raw({
        headings: [
          { size: 40, top: 200 },
          { size: 96, top: 2400 },
        ],
      }),
    )
    expect(t.headingPx).toBe(40)
  })

  it('returns null for a value the page does not have', () => {
    const t = summarize(raw({ headings: [], sectionPads: [], containers: [], radii: [] }))
    expect(t).toMatchObject({
      headingPx: null,
      scale: null,
      sectionPadPx: null,
      containerPx: null,
      radiusPx: null,
    })
  })
})

describe('buildNorms', () => {
  it('reports quartiles per metric and skips missing values', () => {
    const n = buildNorms([
      tokens({ headingPx: 40 }),
      tokens({ headingPx: 56 }),
      tokens({ headingPx: 64 }),
      tokens({ headingPx: 72 }),
      tokens({ headingPx: null }),
    ])
    expect(n.headingPx).toEqual({ p25: 52, median: 60, p75: 66, n: 4 })
    expect(n.bodyPx?.n).toBe(5)
  })
})

describe('compareToNorms', () => {
  const norms = buildNorms([
    tokens({ headingPx: 48, sectionPadPx: 80 }),
    tokens({ headingPx: 56, sectionPadPx: 96 }),
    tokens({ headingPx: 64, sectionPadPx: 112 }),
    tokens({ headingPx: 72, sectionPadPx: 128 }),
  ])

  it('says whether each value sits below, inside or above the middle half', () => {
    const rows = compareToNorms(tokens({ headingPx: 32, sectionPadPx: 100, bodyPx: 16 }), norms)
    const by = Object.fromEntries(rows.map((r) => [r.metric, r.verdict]))
    expect(by.headingPx).toBe('below')
    expect(by.sectionPadPx).toBe('within')
  })

  it('marks a metric with fewer than 3 references as thin instead of judging it', () => {
    const thin = buildNorms([tokens(), tokens()])
    expect(compareToNorms(tokens(), thin).every((r) => r.verdict === 'thin')).toBe(true)
  })

  it('marks a value the page lacks as missing', () => {
    const row = compareToNorms(tokens({ headingPx: null }), norms).find(
      (r) => r.metric === 'headingPx',
    )
    expect(row?.verdict).toBe('missing')
  })
})

describe('reference sets', () => {
  it('round-trips a set and replaces a site measured twice', () => {
    const dir = mkdtempSync(join(tmpdir(), 'spine-refs-'))
    saveRefSet(dir, 'calm', [{ url: 'https://a.test/', measuredAt: 't1', tokens: tokens() }])
    saveRefSet(dir, 'calm', [
      { url: 'https://a.test/', measuredAt: 't2', tokens: tokens({ headingPx: 40 }) },
    ])
    const set = loadRefSet(dir, 'calm')
    expect(set.sites).toHaveLength(1)
    expect(set.sites[0]?.tokens.headingPx).toBe(40)
  })

  it('rejects a set name that would escape the refs directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'spine-refs-'))
    expect(() => saveRefSet(dir, '../evil', [])).toThrow(/set name/)
  })

  it('explains a missing set instead of throwing a file error', () => {
    const dir = mkdtempSync(join(tmpdir(), 'spine-refs-'))
    expect(() => loadRefSet(dir, 'nope')).toThrow(/spine refs add/)
  })

  it('reports a corrupt set clearly', () => {
    const dir = mkdtempSync(join(tmpdir(), 'spine-refs-'))
    writeFileSync(join(dir, 'bad.json'), '{oops')
    expect(() => loadRefSet(dir, 'bad')).toThrow(/bad/)
  })
})

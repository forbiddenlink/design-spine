import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'
import { type CauseInput, changeShape, changeSignature, groupByCause } from '../src/lib/cause.ts'

const tile = (id: string, over: Partial<CauseInput> = {}): CauseInput => ({
  id,
  viewport: 1280,
  theme: 'light',
  width: 1280,
  height: 2000,
  ratio: 0.004,
  regions: [{ x: 0, y: 10, w: 1280, h: 60 }],
  ...over,
})

describe('changeSignature', () => {
  it('is deterministic and ignores route-like identity', () => {
    expect(changeSignature(tile('a'))).toBe(changeSignature(tile('b')))
  })
  it('tolerates a couple of pixels of jitter but not a different place', () => {
    const jitter = tile('b', { regions: [{ x: 2, y: 12, w: 1276, h: 58 }] })
    expect(changeSignature(jitter)).toBe(changeSignature(tile('a')))
    const lower = tile('c', { regions: [{ x: 0, y: 900, w: 1280, h: 60 }] })
    expect(changeSignature(lower)).not.toBe(changeSignature(tile('a')))
  })
  it('separates viewport, theme and size of change', () => {
    const base = changeSignature(tile('a'))
    expect(changeSignature(tile('b', { viewport: 390 }))).not.toBe(base)
    expect(changeSignature(tile('b', { theme: 'dark' }))).not.toBe(base)
    expect(changeSignature(tile('b', { ratio: 0.3 }))).not.toBe(base)
  })
  it('returns null with nothing changed', () => {
    expect(changeSignature(tile('a', { regions: [] }))).toBeNull()
  })
})

describe('groupByCause', () => {
  it('groups equal signatures, drops singletons, orders big groups first', () => {
    const lower = { regions: [{ x: 0, y: 900, w: 1280, h: 60 }] }
    const groups = groupByCause([
      tile('a'),
      tile('x', lower),
      tile('b'),
      tile('c'),
      tile('y', lower),
      tile('lonely', { regions: [{ x: 600, y: 1500, w: 50, h: 50 }] }),
    ])
    expect(groups.map((g) => g.tileIds)).toEqual([
      ['a', 'b', 'c'],
      ['x', 'y'],
    ])
    expect(groups[0]?.label).toBe('3 tiles, same change near top 0-80px')
    expect(groups[0]?.position).toBe('top')
  })
})

/** A diff image with `rows` of pixelmatch-red marking at the given [y, x0, x1] spans. */
function diffImage(spans: [number, number, number][]): {
  png: PNG
  box: { x: number; y: number; w: number; h: number }
} {
  const png = new PNG({ width: 160, height: 120 })
  png.data.fill(255)
  for (const [y, x0, x1] of spans)
    for (let x = x0; x < x1; x++) {
      const i = (y * 160 + x) * 4
      png.data[i] = 255
      png.data[i + 1] = 0
      png.data[i + 2] = 0
    }
  const ys = spans.map((s) => s[0])
  const xs0 = Math.min(...spans.map((s) => s[1]))
  const xs1 = Math.max(...spans.map((s) => s[2]))
  const y0 = Math.min(...ys)
  return { png, box: { x: xs0, y: y0, w: xs1 - xs0, h: Math.max(...ys) - y0 + 1 } }
}
const band = (y0: number, h: number, x0: number, x1: number): [number, number, number][] =>
  Array.from({ length: h }, (_, k) => [y0 + k, x0, x1])

describe('changeShape', () => {
  it('matches the same change painted at different places on different pages', () => {
    const a = diffImage(band(10, 20, 0, 160))
    const b = diffImage(band(50, 20, 0, 160))
    expect(changeShape(a.png, a.box)).toBe(changeShape(b.png, b.box))
  })
  it('differs when the bounding box matches but the painted content does not', () => {
    // Same 160x20 box; one is a solid bar, the other only its two ends.
    const bar = diffImage(band(10, 20, 0, 160))
    const ends = diffImage([...band(10, 20, 0, 20), ...band(10, 20, 140, 160)])
    expect(ends.box).toEqual(bar.box)
    expect(changeShape(ends.png, ends.box)).not.toBe(changeShape(bar.png, bar.box))
  })
  it('is null without a usable box', () => {
    expect(changeShape(new PNG({ width: 4, height: 4 }), { x: 0, y: 0, w: 0, h: 0 })).toBeNull()
  })
})

describe('signature with shape', () => {
  it('keeps same-box tiles with a different shape out of one group', () => {
    const groups = groupByCause([
      tile('a', { shape: 'aaaa' }),
      tile('b', { shape: 'aaaa' }),
      tile('near-miss', { shape: 'aaab' }),
    ])
    expect(groups.map((g) => g.tileIds)).toEqual([['a', 'b']])
  })
})

import { readFileSync } from 'node:fs'
import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'
import {
  changedBounds,
  compareImages,
  DEFAULT_MAX_REGION_PIXELS,
  exactChangedBounds,
  pixelVerdict,
} from '../src/lib/diff.ts'

function solid(w: number, h: number, v: number): PNG {
  const p = new PNG({ width: w, height: h })
  p.data.fill(v)
  for (let i = 3; i < p.data.length; i += 4) p.data[i] = 255
  return p
}

describe('compareImages', () => {
  it('reports identical images as unchanged', () => {
    const r = compareImages(solid(100, 100, 200), solid(100, 100, 200), 0.002)
    expect(r).toMatchObject({ sizeMismatch: false, diffPixels: 0, ratio: 0, exceeds: false })
  })
  it('flags a size mismatch as changed without resizing', () => {
    const r = compareImages(solid(100, 100, 200), solid(100, 120, 200), 0.5)
    expect(r).toMatchObject({ sizeMismatch: true, exceeds: true })
    expect(r.diff).toBeUndefined()
  })
  it('applies the ratio threshold', () => {
    const a = solid(100, 100, 255)
    const b = solid(100, 100, 255)
    for (let y = 0; y < 5; y++)
      for (let x = 0; x < 100; x++) {
        const i = (y * 100 + x) * 4
        b.data[i] = b.data[i + 1] = b.data[i + 2] = 0
      }
    const r = compareImages(a, b, 0.002)
    expect(r.diffPixels).toBe(500)
    expect(r.ratio).toBeCloseTo(0.05)
    expect(r.exceeds).toBe(true)
    expect(compareImages(a, b, 0.1).exceeds).toBe(false)
  })
  it('locates a small lower-page change even below the global threshold', () => {
    const a = solid(100, 2000, 255)
    const b = solid(100, 2000, 255)
    for (let y = 1900; y < 1904; y++)
      for (let x = 20; x < 24; x++) {
        const i = (y * 100 + x) * 4
        b.data[i] = b.data[i + 1] = b.data[i + 2] = 0
      }
    const result = compareImages(a, b, 0.002)
    expect(result.exceeds).toBe(false)
    expect(result.regions).toEqual([{ x: 20, y: 1900, w: 4, h: 4 }])
    const before = Buffer.from(b.data)
    const masked = compareImages(a, b, 0, 0.1, [{ x: 20, y: 1900, w: 3, h: 4 }])
    expect(masked.diffPixels).toBe(4)
    expect(b.data.equals(before)).toBe(true)
  })
})

it('can skip region grouping for callers that only need the ratio', () => {
  const a = solid(10, 10, 0)
  const b = solid(10, 10, 255)
  expect(compareImages(a, b, 0, 0.1, [], false).regions).toBeUndefined()
  expect(compareImages(a, b, 0).regions?.length).toBeGreaterThan(0)
})

describe('subtle changes', () => {
  // #16181d -> #1d1f26 is the body-text shift that pixelmatch's default tolerance ignored.
  function text(color: [number, number, number]): PNG {
    const p = solid(100, 100, 255)
    for (let y = 10; y < 30; y++)
      for (let x = 10; x < 90; x++) {
        const i = (y * 100 + x) * 4
        p.data[i] = color[0]
        p.data[i + 1] = color[1]
        p.data[i + 2] = color[2]
      }
    return p
  }
  it('flags a faint color shift that the perceptual tolerance hides', () => {
    const r = compareImages(text([0x16, 0x18, 0x1d]), text([0x1d, 0x1f, 0x26]), 0.002)
    expect(r.diffPixels).toBe(0)
    expect(r.exceeds).toBe(false)
    expect(r.exactDiffPixels).toBe(1600)
    expect(r.exactRatio).toBeCloseTo(0.16)
    expect(r.subtle).toBe(true)
  })
  it('catches the same shift as changed with a lower per-pixel tolerance', () => {
    const r = compareImages(text([0x16, 0x18, 0x1d]), text([0x1d, 0x1f, 0x26]), 0.002, 0)
    expect(r.exceeds).toBe(true)
    expect(r.subtle).toBe(false)
  })
  it('does not call identical or masked differences subtle', () => {
    expect(compareImages(solid(10, 10, 9), solid(10, 10, 9), 0).subtle).toBe(false)
    const a = text([0x16, 0x18, 0x1d])
    const b = text([0x1d, 0x1f, 0x26])
    expect(compareImages(a, b, 0, 0.1, [{ x: 0, y: 0, w: 100, h: 40 }]).subtle).toBe(false)
  })
  it('stays quiet when exact differences are within the ratio threshold', () => {
    const a = solid(100, 100, 200)
    const b = solid(100, 100, 200)
    b.data[0] = 201
    expect(compareImages(a, b, 0.002).subtle).toBe(false)
  })
})

describe('changedBounds', () => {
  it('returns the bounding box of the pixels pixelmatch marked changed', () => {
    const a = solid(20, 20, 255)
    const b = solid(20, 20, 255)
    for (const { x, y } of [
      { x: 3, y: 4 },
      { x: 9, y: 12 },
    ]) {
      const i = (y * 20 + x) * 4
      b.data[i] = b.data[i + 1] = b.data[i + 2] = 0
    }
    const r = compareImages(a, b, 0, 0.1, [], false)
    expect(changedBounds(r.diff as PNG)).toEqual({ x: 3, y: 4, w: 7, h: 9 })
  })
  it('returns null when nothing changed', () => {
    const r = compareImages(solid(8, 8, 9), solid(8, 8, 9), 0.002, 0.1, [], false)
    expect(changedBounds(r.diff as PNG)).toBeNull()
  })
})

describe('exactChangedBounds', () => {
  it('finds a change smaller than the perceptual tolerance', () => {
    const a = solid(10, 10, 100)
    const b = solid(10, 10, 100)
    const i = (5 * 10 + 2) * 4
    b.data[i] = 101
    expect(exactChangedBounds(a, b)).toEqual({ x: 2, y: 5, w: 1, h: 1 })
    expect(exactChangedBounds(a, a)).toBeNull()
  })
})

describe('the default limit on one changed area', () => {
  // Crops of real captures, placed on a page of the given height. A page ratio of 0.2% passes all three.
  const verdict = (name: string, height: number): string => {
    const page = (side: string): PNG => {
      const png = solid(1280, height, 255)
      const crop = PNG.sync.read(readFileSync(`tests/fixtures/local-change/${name}-${side}.png`))
      PNG.bitblt(crop, png, 0, 0, crop.width, crop.height, 100, 300)
      return png
    }
    const r = compareImages(page('before'), page('after'), 0.002)
    expect(r.exceeds).toBe(false)
    return pixelVerdict(r, DEFAULT_MAX_REGION_PIXELS)
  }
  for (const height of [900, 3000, 12000]) {
    it(`fails a clipped outline on a ${height} px page`, () => {
      expect(verdict('clipped-ring', height)).toBe('changed')
    })
    it(`passes text that landed one pixel away on a ${height} px page`, () => {
      expect(verdict('moved-text', height)).toBe('unchanged')
      expect(verdict('moved-label', height)).toBe('unchanged')
    })
  }

  const withBlock = (color: number, x: number, w = 8, h = 8): PNG => {
    const png = solid(400, 3000, 255)
    for (let y = 100; y < 100 + h; y++)
      for (let px = x; px < x + w; px++)
        png.data.fill(color, (y * 400 + px) * 4, (y * 400 + px) * 4 + 3)
    return png
  }
  const of = (a: PNG, b: PNG): string =>
    pixelVerdict(compareImages(a, b, 0.002), DEFAULT_MAX_REGION_PIXELS)
  it('fails an 8 px dot that vanished or changed color', () => {
    expect(of(withBlock(0, 50), solid(400, 3000, 255))).toBe('changed')
    expect(of(withBlock(0, 50), withBlock(150, 50))).toBe('changed')
  })
  it('fails a hairline that vanished and passes one that moved by a pixel', () => {
    expect(of(withBlock(0, 50, 1, 60), solid(400, 3000, 255))).toBe('changed')
    expect(of(withBlock(0, 50, 1, 60), withBlock(0, 51, 1, 60))).toBe('unchanged')
    expect(of(withBlock(0, 50, 1, 60), withBlock(0, 53, 1, 60))).toBe('changed')
  })
})

describe('one-pixel movement allowance', () => {
  it('does not take a red and a blue line for a moved black one', () => {
    const a = solid(400, 900, 255)
    const b = solid(400, 900, 255)
    for (let y = 0; y < 100; y++) {
      a.data.set([0, 0, 0, 255], (y * 400 + 200) * 4)
      b.data.set([255, 0, 0, 255], (y * 400 + 200) * 4)
      b.data.set([0, 0, 255, 255], (y * 400 + 201) * 4)
    }
    const result = compareImages(a, b, 0.002)
    expect(result.exceeds).toBe(false)
    expect(result.largestRegion).toBeGreaterThanOrEqual(100)
  })
})

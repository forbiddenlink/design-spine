import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'
import { explainFlake } from '../src/lib/flake.ts'

function png(width: number, height: number, paint?: (x: number, y: number) => boolean): Buffer {
  const image = new PNG({ width, height })
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const on = paint?.(x, y) ?? false
      image.data[i] = on ? 0 : 255
      image.data[i + 1] = on ? 0 : 255
      image.data[i + 2] = on ? 0 : 255
      image.data[i + 3] = 255
    }
  return PNG.sync.write(image)
}

describe('explainFlake', () => {
  it('locates the region that changed between the last two attempts', () => {
    const a = png(20, 20)
    const b = png(20, 20, (x, y) => x >= 4 && x < 8 && y >= 10 && y < 12)
    const flake = explainFlake(a, b, 3, { animations: 'disabled' })
    expect(flake).toMatchObject({
      attempts: 3,
      changedPixels: 8,
      region: { x: 4, y: 10, w: 4, h: 2 },
      sizeChanged: false,
    })
    expect(flake.hint).toBe(
      'Something kept changing at 4,10 (4x2 px) with animations disabled: a clock, carousel, video, canvas or live data. Mask that element.',
    )
  })

  it('suggests disabling animations when they were allowed', () => {
    const flake = explainFlake(
      png(4, 4),
      png(4, 4, (x) => x === 0),
      2,
      { animations: 'allow' },
    )
    expect(flake.hint).toMatch(/^Something animated at 0,0 .*capture\.animations to "disabled"/)
  })

  it('blames fonts first when they had not settled', () => {
    const flake = explainFlake(
      png(4, 4),
      png(4, 4, (x) => x === 0),
      2,
      { fontsUnsettled: true },
    )
    expect(flake.hint).toMatch(/^Fonts were still loading/)
  })

  it('reports a page that grew between attempts', () => {
    const flake = explainFlake(png(10, 10), png(10, 14), 3)
    expect(flake).toMatchObject({ sizeChanged: true, changedPixels: 0 })
    expect(flake.region).toBeUndefined()
    expect(flake.hint).toMatch(/^The page size changed between attempts \(10x10 to 10x14\)/)
  })
})

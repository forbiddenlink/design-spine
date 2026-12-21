import { PNG } from 'pngjs'
import { exactChangedBounds } from './diff.ts'
import type { Box, Flake } from './types.ts'

/**
 * Why a screenshot kept changing between stability attempts, from the last two attempts. The
 * reviewer otherwise sees only "did not stabilize" and has to guess what moved.
 */
export function explainFlake(
  previous: Buffer,
  latest: Buffer,
  attempts: number,
  context: { animations?: 'allow' | 'disabled'; fontsUnsettled?: boolean } = {},
): Flake {
  const a = PNG.sync.read(previous)
  const b = PNG.sync.read(latest)
  if (a.width !== b.width || a.height !== b.height)
    return {
      attempts,
      changedPixels: 0,
      sizeChanged: true,
      hint: `The page size changed between attempts (${a.width}x${a.height} to ${b.width}x${b.height}), so content was still loading or growing. Wait for it with a ready selector.`,
    }
  let changedPixels = 0
  for (let i = 0; i < a.data.length; i += 4)
    if (
      a.data[i] !== b.data[i] ||
      a.data[i + 1] !== b.data[i + 1] ||
      a.data[i + 2] !== b.data[i + 2] ||
      a.data[i + 3] !== b.data[i + 3]
    )
      changedPixels++
  const region = exactChangedBounds(a, b) ?? undefined
  return { attempts, changedPixels, region, sizeChanged: false, hint: flakeHint(region, context) }
}

function flakeHint(
  region: Box | undefined,
  context: { animations?: 'allow' | 'disabled'; fontsUnsettled?: boolean },
): string {
  const where = region ? ` at ${region.x},${region.y} (${region.w}x${region.h} px)` : ''
  if (context.fontsUnsettled)
    return `Fonts were still loading${where}. Preload the fonts or wait for document.fonts.ready in a ready step.`
  if (context.animations !== 'disabled')
    return `Something animated${where}. Set capture.animations to "disabled", or mask the element if it never stops.`
  return `Something kept changing${where} with animations disabled: a clock, carousel, video, canvas or live data. Mask that element.`
}

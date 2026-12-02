import { mkdirSync, renameSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Command } from 'commander'
import { chromium } from 'playwright'
import { loadManifest } from '../lib/capture.ts'
import { validateManifest } from '../lib/manifest.ts'
import {
  type CombinedMotion,
  combineRuns,
  describeProfile,
  installMotionObservers,
  judgeMotion,
  loadForMotion,
  type MotionIssue,
  type MotionProfile,
  type MotionSummary,
  motionProfile,
  newMotionPage,
  openThrottled,
  scrollAndSample,
  summarizeMotion,
} from '../lib/motion.ts'
import { routeSlug } from '../lib/names.ts'
import { plainPages } from '../lib/plain-pages.ts'
import { spineDir, writeJson } from '../lib/runs.ts'
import { guard, root } from './shared.ts'

/** Let entrance animations run before scrolling, so their frames count. */
const SETTLE_MS = 1500

interface MotionPage {
  route: string
  url: string
  summary?: CombinedMotion
  issues: MotionIssue[]
  video?: string
  error?: string
}

export function registerMotion(program: Command): void {
  program
    .command('motion')
    .description(
      'Load and scroll each page, and report dropped frames, long frames and layout shift',
    )
    .option('--manifest <file>', 'manifest path', 'design-spine.json')
    .option('--runs <n>', 'measure each page this many times and report the median', '3')
    .option('--phone', 'measure at phone speed: 4x slower CPU, 390px touch window')
    .option('--video', 'also record a scroll-through clip per page (a second pass)')
    .option('--strict', 'exit 1 when any page has a motion issue')
    .action(
      guard(
        async (o: {
          manifest: string
          runs: string
          phone?: boolean
          video?: boolean
          strict?: boolean
        }) => {
          const profile = motionProfile(Boolean(o.phone))
          const runs = Number(o.runs)
          if (!Number.isInteger(runs) || runs < 1 || runs > 20) {
            throw new Error(`--runs must be a whole number from 1 to 20, got "${o.runs}".`)
          }
          const manifest = validateManifest(loadManifest(resolve(root, o.manifest)), root)
          const targets = plainPages(manifest)
          if (!targets.length) throw new Error('No plain page load to measure in this manifest.')
          const outDir = join(spineDir(root), 'motion')
          mkdirSync(outDir, { recursive: true })

          const browser = await chromium.launch()
          const pages: MotionPage[] = []
          try {
            for (const t of targets) {
              const row: MotionPage = { ...t, issues: [] }
              pages.push(row)
              try {
                const summaries: MotionSummary[] = []
                for (let i = 0; i < runs; i++)
                  summaries.push(await measureOnce(browser, t.url, profile))
                row.summary = combineRuns(summaries)
                row.issues = judgeMotion(row.summary)
              } catch (e) {
                row.error = (e as Error).message.split('\n')[0]
              }
              if (o.video && !row.error) row.video = await recordClip(browser, t, outDir, profile)
            }
          } finally {
            await browser.close()
          }

          writeJson(join(outDir, 'motion.json'), {
            measuredAt: new Date().toISOString(),
            profile: profile.name,
            viewport: profile.viewport,
            cpuSlowdown: profile.cpuSlowdown,
            runs,
            pages,
          })
          console.log(
            `Scrolled ${pages.length} page${pages.length === 1 ? '' : 's'} at ${describeProfile(profile)}, ${runs} run${runs === 1 ? '' : 's'} each (median shown).\n`,
          )
          for (const p of pages) {
            const f = p.summary?.frames
            const frames = f
              ? `frames p50 ${f.p50} p95 ${f.p95} p99 ${f.p99} worst ${f.worst}ms`
              : 'no frames'
            console.log(
              p.error
                ? `${p.route}  ERROR ${p.error}`
                : `${p.route}  ${frames}  shift ${p.summary?.cls.toFixed(3)}  long frames ${p.summary?.longFrames}`,
            )
            for (const i of p.issues) console.log(`  ${i.kind.toUpperCase()}  ${i.detail}`)
            const s = p.summary
            if (s && s.runs > 1 && s.maxLongFrameMs >= 200 && s.worstLongFrameMs < 200) {
              console.log(`  note: one run froze for ${s.maxLongFrameMs}ms; the median run did not`)
            }
            if (p.video) console.log(`  clip ${p.video}`)
          }
          const flagged = pages.filter((p) => p.issues.length).length
          console.log(
            flagged
              ? `\n${flagged} page${flagged === 1 ? '' : 's'} with motion issues. Details in ${join(outDir, 'motion.json')}.`
              : '\nNo motion issues.',
          )
          if (o.strict && (flagged || pages.some((p) => p.error))) process.exitCode = 1
        },
      ),
    )
}

async function measureOnce(
  browser: import('playwright').Browser,
  url: string,
  profile: MotionProfile,
): Promise<MotionSummary> {
  const { viewport, isMobile, hasTouch } = profile
  const context = await browser.newContext({ viewport, isMobile, hasTouch })
  try {
    await installMotionObservers(context)
    const page = await openThrottled(context, profile)
    await loadForMotion(page, url)
    await page.waitForTimeout(SETTLE_MS)
    return summarizeMotion(await scrollAndSample(page))
  } finally {
    await context.close()
  }
}

async function recordClip(
  browser: import('playwright').Browser,
  t: { route: string; url: string },
  outDir: string,
  profile: MotionProfile,
): Promise<string | undefined> {
  const { context, page } = await newMotionPage(browser, profile, {
    recordVideo: { dir: outDir, size: profile.viewport },
  })
  try {
    await loadForMotion(page, t.url)
    await page.waitForTimeout(SETTLE_MS)
    await scrollAndSample(page)
  } catch {
    // The metrics pass already reported this page; a failed clip is not worth a second error.
  }
  await context.close()
  const tmp = await page.video()?.path()
  if (!tmp) return undefined
  const file = join(outDir, `${routeSlug(t.route)}.webm`)
  renameSync(tmp, file)
  return file
}

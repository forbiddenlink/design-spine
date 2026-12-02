import { mkdirSync, renameSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Command } from 'commander'
import { chromium } from 'playwright'
import { loadManifest } from '../lib/capture.ts'
import { validateManifest } from '../lib/manifest.ts'
import {
  installMotionObservers,
  judgeMotion,
  loadForMotion,
  type MotionIssue,
  type MotionSummary,
  scrollAndSample,
  summarizeMotion,
} from '../lib/motion.ts'
import { routeSlug } from '../lib/names.ts'
import { plainPages } from '../lib/plain-pages.ts'
import { spineDir, writeJson } from '../lib/runs.ts'
import { guard, root } from './shared.ts'

const VIEWPORT = { width: 1280, height: 800 }
/** Let entrance animations run before scrolling, so their frames count. */
const SETTLE_MS = 1500

interface MotionPage {
  route: string
  url: string
  summary?: MotionSummary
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
    .option('--video', 'also record a scroll-through clip per page (a second pass)')
    .option('--strict', 'exit 1 when any page has a motion issue')
    .action(
      guard(async (o: { manifest: string; video?: boolean; strict?: boolean }) => {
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
            const context = await browser.newContext({ viewport: VIEWPORT })
            try {
              await installMotionObservers(context)
              const page = await context.newPage()
              await loadForMotion(page, t.url)
              await page.waitForTimeout(SETTLE_MS)
              row.summary = summarizeMotion(await scrollAndSample(page))
              row.issues = judgeMotion(row.summary)
            } catch (e) {
              row.error = (e as Error).message.split('\n')[0]
            } finally {
              await context.close()
            }
            if (o.video && !row.error) row.video = await recordClip(browser, t, outDir)
          }
        } finally {
          await browser.close()
        }

        writeJson(join(outDir, 'motion.json'), {
          measuredAt: new Date().toISOString(),
          viewport: VIEWPORT,
          pages,
        })
        console.log(
          `Scrolled ${pages.length} page${pages.length === 1 ? '' : 's'} at ${VIEWPORT.width}px.\n`,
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
          if (p.video) console.log(`  clip ${p.video}`)
        }
        const flagged = pages.filter((p) => p.issues.length).length
        console.log(
          flagged
            ? `\n${flagged} page${flagged === 1 ? '' : 's'} with motion issues. Details in ${join(outDir, 'motion.json')}.`
            : '\nNo motion issues.',
        )
        if (o.strict && (flagged || pages.some((p) => p.error))) process.exitCode = 1
      }),
    )
}

async function recordClip(
  browser: import('playwright').Browser,
  t: { route: string; url: string },
  outDir: string,
): Promise<string | undefined> {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    recordVideo: { dir: outDir, size: VIEWPORT },
  })
  const page = await context.newPage()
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

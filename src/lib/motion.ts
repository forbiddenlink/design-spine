import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { BrowserContext, Page } from 'playwright'

/**
 * Motion pass: load a page as a visitor would, scroll it top to bottom, and measure what a still
 * screenshot cannot show: dropped frames while scrolling, long animation frames (main-thread work
 * that blocks paint) and layout shift. Frame times are reported as a distribution (p50, p95, p99,
 * worst) because a smooth median hides the stutter people notice.
 *
 * Metrics come from a run without video recording: recording costs CPU and would make every page
 * look slower than it is. Video, when asked for, is a second pass.
 */

/** One frame at 60Hz. A frame longer than two of these dropped at least one frame. */
export const FRAME_MS = 16.7
const DROPPED_MS = FRAME_MS * 2
/** p95 above this means at least 1 frame in 20 dropped while scrolling. */
const JANK_P95_MS = DROPPED_MS
/** A single frame this long is a visible freeze (the INP "good" boundary). */
const LONG_FRAME_MS = 200
/** Core Web Vitals "good" boundary for cumulative layout shift. */
const CLS_LIMIT = 0.1

export interface MotionSamples {
  /** Time between animation frames while the page scrolled, in ms. */
  frameDeltas: number[]
  /** Long animation frame entries (LoAF), in ms. */
  longFrames: { duration: number; blockingDuration: number; startTime: number }[]
  shifts: { value: number; hadRecentInput: boolean }[]
  /** performance.now() when scrolling began; earlier long frames happened while loading. */
  scrollStartMs: number
}

export interface FrameStats {
  frames: number
  p50: number
  p95: number
  p99: number
  worst: number
  /** Frames longer than two 60Hz frames. */
  dropped: number
}

export interface MotionSummary {
  frames: FrameStats | null
  longFrames: number
  blockingMs: number
  worstLongFrameMs: number
  /** When the worst long frame happened, and how much of it was script. */
  worstLongFrame: { phase: 'loading' | 'scrolling'; scriptMs: number } | null
  cls: number
}

export interface MotionIssue {
  kind: 'jank' | 'long-frame' | 'layout-shift'
  detail: string
}

const round = (n: number, places = 1): number => Math.round(n * 10 ** places) / 10 ** places

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 1) return sorted[0] as number
  const i = (sorted.length - 1) * p
  const lo = Math.floor(i)
  const hi = Math.ceil(i)
  return (sorted[lo] as number) + ((sorted[hi] as number) - (sorted[lo] as number)) * (i - lo)
}

export function frameStats(deltas: number[]): FrameStats | null {
  if (!deltas.length) return null
  const sorted = [...deltas].sort((a, b) => a - b)
  return {
    frames: sorted.length,
    p50: round(percentile(sorted, 0.5)),
    p95: round(percentile(sorted, 0.95)),
    p99: round(percentile(sorted, 0.99)),
    worst: round(sorted[sorted.length - 1] as number),
    dropped: sorted.filter((d) => d > DROPPED_MS).length,
  }
}

export function summarizeMotion(s: MotionSamples): MotionSummary {
  const worst = s.longFrames.reduce<MotionSamples['longFrames'][number] | null>(
    (w, f) => (!w || f.duration > w.duration ? f : w),
    null,
  )
  return {
    frames: frameStats(s.frameDeltas),
    longFrames: s.longFrames.length,
    blockingMs: round(s.longFrames.reduce((t, f) => t + f.blockingDuration, 0)),
    worstLongFrameMs: round(worst?.duration ?? 0),
    worstLongFrame: worst
      ? {
          phase: worst.startTime < s.scrollStartMs ? 'loading' : 'scrolling',
          scriptMs: round(worst.blockingDuration),
        }
      : null,
    cls: s.shifts.filter((x) => !x.hadRecentInput).reduce((t, x) => t + x.value, 0),
  }
}

export interface CombinedMotion extends MotionSummary {
  runs: number
  /** Longest single frame seen in any run, kept for context; judging uses the median. */
  maxLongFrameMs: number
}

/** Middle value; the lower middle for an even count, so every value is one that was measured. */
function middle(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor((sorted.length - 1) / 2)] as number
}

/**
 * Fold repeated runs of one page into one summary by taking the median of each value. Long frames
 * during load are noisy (a 500ms freeze can appear in one run and not the next), so a single run
 * should not raise a flag on its own. The worst long frame and its cause come from the median run.
 */
export function combineRuns(runs: MotionSummary[]): CombinedMotion {
  if (!runs.length) throw new Error('combineRuns needs at least one run')
  const byFreeze = [...runs].sort((a, b) => a.worstLongFrameMs - b.worstLongFrameMs)
  const mid = byFreeze[Math.floor((byFreeze.length - 1) / 2)] as MotionSummary
  const withFrames = runs.flatMap((r) => (r.frames ? [r.frames] : []))
  const pick = (f: (x: FrameStats) => number): number => middle(withFrames.map(f))
  return {
    frames: withFrames.length
      ? {
          frames: pick((f) => f.frames),
          p50: pick((f) => f.p50),
          p95: pick((f) => f.p95),
          p99: pick((f) => f.p99),
          worst: pick((f) => f.worst),
          dropped: pick((f) => f.dropped),
        }
      : null,
    longFrames: middle(runs.map((r) => r.longFrames)),
    blockingMs: middle(runs.map((r) => r.blockingMs)),
    worstLongFrameMs: mid.worstLongFrameMs,
    worstLongFrame: mid.worstLongFrame,
    cls: middle(runs.map((r) => r.cls)),
    runs: runs.length,
    maxLongFrameMs: Math.max(...runs.map((r) => r.worstLongFrameMs)),
  }
}

export function judgeMotion(m: MotionSummary): MotionIssue[] {
  const issues: MotionIssue[] = []
  if (m.frames && m.frames.p95 > JANK_P95_MS) {
    issues.push({
      kind: 'jank',
      detail: `scrolling drops frames: p95 ${m.frames.p95}ms, worst ${m.frames.worst}ms, ${m.frames.dropped} of ${m.frames.frames} frames dropped`,
    })
  }
  if (m.worstLongFrameMs >= LONG_FRAME_MS) {
    issues.push({
      kind: 'long-frame',
      detail: `page freezes for ${m.worstLongFrameMs}ms in one frame while ${m.worstLongFrame?.phase ?? 'loading'}: ${
        m.worstLongFrame?.scriptMs
          ? `${m.worstLongFrame.scriptMs}ms in scripts`
          : 'no script time, so style, layout or paint work'
      }`,
    })
  }
  if (m.cls > CLS_LIMIT) {
    issues.push({
      kind: 'layout-shift',
      detail: `content moves while loading: layout shift ${round(m.cls, 3)} (limit ${CLS_LIMIT})`,
    })
  }
  return issues
}

/** Start observers before any page script runs, so early shifts and long frames are kept. */
export async function installMotionObservers(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const store = {
      longFrames: [] as { duration: number; blockingDuration: number; startTime: number }[],
      shifts: [] as { value: number; hadRecentInput: boolean }[],
    }
    ;(window as unknown as { __spineMotion: typeof store }).__spineMotion = store
    const observe = (type: string, fn: (e: PerformanceEntry) => void): void => {
      try {
        new PerformanceObserver((list) => list.getEntries().forEach(fn)).observe({
          type,
          buffered: true,
        })
      } catch {
        // Entry type not supported by this browser: that metric stays empty.
      }
    }
    observe('long-animation-frame', (e) => {
      const f = e as PerformanceEntry & { blockingDuration?: number }
      store.longFrames.push({
        duration: f.duration,
        blockingDuration: f.blockingDuration ?? 0,
        startTime: f.startTime,
      })
    })
    observe('layout-shift', (e) => {
      const s = e as PerformanceEntry & { value: number; hadRecentInput: boolean }
      store.shifts.push({ value: s.value, hadRecentInput: s.hadRecentInput })
    })
  })
}

/** Scroll the loaded page to the bottom, a step per frame, recording frame times. */
export async function scrollAndSample(page: Page, maxMs = 6000): Promise<MotionSamples> {
  return page.evaluate(
    (limit) =>
      new Promise<MotionSamples>((resolve) => {
        const deltas: number[] = []
        const start = performance.now()
        let last = start
        const step = (now: number): void => {
          deltas.push(now - last)
          last = now
          const bottom =
            window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1
          if (bottom || now - start > limit) {
            const store = (
              window as unknown as {
                __spineMotion?: Pick<MotionSamples, 'longFrames' | 'shifts'>
              }
            ).__spineMotion ?? { longFrames: [], shifts: [] }
            // The first delta measures the wait for the first frame, not a frame.
            resolve({ frameDeltas: deltas.slice(1), scrollStartMs: start, ...store })
            return
          }
          window.scrollBy(0, Math.max(24, window.innerHeight / 30))
          requestAnimationFrame(step)
        }
        requestAnimationFrame((t) => {
          last = t
          requestAnimationFrame(step)
        })
      }),
    maxMs,
  )
}

export async function loadForMotion(page: Page, url: string): Promise<void> {
  await page.goto(url, { waitUntil: 'load', timeout: 30_000 })
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {})
}

export interface MotionReportPage {
  route: string
  summary?: CombinedMotion
  issues: MotionIssue[]
  error?: string
  /** Clip file name inside the motion folder, when `spine motion --video` recorded one. */
  clip?: string
}

export interface MotionReport {
  measuredAt: string
  runs: number
  /** Older reports predate --phone and were all desktop runs. */
  profile: 'desktop' | 'phone'
  cpuSlowdown: number
  pages: MotionReportPage[]
}

/** `spine motion` writes per project, beside the run history: .design-spine/motion. */
const motionDirFor = (runDir: string): string =>
  join(dirname(dirname(realpathSync(runDir))), 'motion')

/** The project's latest motion report, for the review app, or null when there is none to show. */
export function loadMotionReport(runDir: string): MotionReport | null {
  try {
    const dir = motionDirFor(runDir)
    const raw = JSON.parse(readFileSync(join(dir, 'motion.json'), 'utf8')) as {
      measuredAt?: string
      runs?: number
      profile?: string
      cpuSlowdown?: number
      pages?: (Omit<MotionReportPage, 'clip'> & { video?: string })[]
    }
    if (!Array.isArray(raw.pages)) return null
    return {
      measuredAt: String(raw.measuredAt ?? ''),
      runs: Number(raw.runs ?? 1),
      profile: raw.profile === 'phone' ? 'phone' : 'desktop',
      cpuSlowdown: Number(raw.cpuSlowdown ?? 1),
      pages: raw.pages.map(({ video, ...p }) => {
        const clip = video ? basename(video) : undefined
        return {
          ...p,
          issues: Array.isArray(p.issues) ? p.issues : [],
          ...(clip && existsSync(join(dir, clip)) ? { clip } : {}),
        }
      }),
    }
  } catch {
    return null
  }
}

/** Path of a clip the report lists; null for anything else, so the server cannot be walked. */
export function motionClipPath(runDir: string, name: string): string | null {
  if (!/^[\w.@-]+\.webm$/.test(name)) return null
  const report = loadMotionReport(runDir)
  if (!report?.pages.some((p) => p.clip === name)) return null
  return join(motionDirFor(runDir), name)
}

export interface MotionProfile {
  name: 'desktop' | 'phone'
  viewport: { width: number; height: number }
  isMobile: boolean
  hasTouch: boolean
  /** Chrome CPU throttling rate: 4 means every task takes four times as long. */
  cpuSlowdown: number
}

/**
 * The machine running spine is usually a fast laptop, which hides most stutter. `--phone` slows the
 * processor 4x (Lighthouse's mobile default) and uses a phone-sized touch window, so a clean result
 * says something about visitors on mid-range phones.
 */
export function motionProfile(phone: boolean): MotionProfile {
  return phone
    ? {
        name: 'phone',
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        cpuSlowdown: 4,
      }
    : {
        name: 'desktop',
        viewport: { width: 1280, height: 800 },
        isMobile: false,
        hasTouch: false,
        cpuSlowdown: 1,
      }
}

export const describeProfile = (p: MotionProfile): string =>
  p.cpuSlowdown > 1
    ? `${p.viewport.width}px ${p.name}, ${p.cpuSlowdown}x slower CPU`
    : `${p.viewport.width}px ${p.name}`

/** A browser context set up for the profile; the CPU slowdown is applied per page via CDP. */
export async function newMotionPage(
  browser: import('playwright').Browser,
  profile: MotionProfile,
  extra: import('playwright').BrowserContextOptions = {},
): Promise<{ context: BrowserContext; page: Page }> {
  const { viewport, isMobile, hasTouch } = profile
  const context = await browser.newContext({ viewport, isMobile, hasTouch, ...extra })
  return { context, page: await openThrottled(context, profile) }
}

export async function openThrottled(
  context: BrowserContext,
  profile: MotionProfile,
): Promise<Page> {
  const page = await context.newPage()
  if (profile.cpuSlowdown > 1) {
    const cdp = await context.newCDPSession(page)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpuSlowdown })
  }
  return page
}

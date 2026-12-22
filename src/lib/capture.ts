import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import {
  type Browser,
  type BrowserContext,
  type BrowserType,
  chromium,
  firefox,
  type Request,
  webkit,
} from 'playwright'
import { PNG } from 'pngjs'
import { ariaFileFor } from './aria.ts'
import { findBlankBoxes, findBlankPage } from './blank.ts'
import { explainFlake } from './flake.ts'
import { sha256 } from './hash.ts'
import { fingerprint, validateManifest } from './manifest.ts'
import { type BrowserName, DEFAULT_BROWSER, routeSlug, tileFilename, tileId } from './names.ts'
import { redactUrls, safeUrl } from './redact.ts'
import { carryReview } from './review.ts'
import { fillParams } from './routes.ts'
import {
  createRunDirectory,
  loadReview,
  loadRun,
  resolveRunDir,
  setLatest,
  writeJson,
} from './runs.ts'
import { assignShards, OTHER_SHARD } from './shard.ts'
import type {
  Box,
  CoverageEntry,
  Manifest,
  Provenance,
  RunRecord,
  ShardInfo,
  StateDef,
  StressKind,
  Tile,
} from './types.ts'

/** FNV-1a, so a tile id maps to a stable 32-bit PRNG seed. */
function hashSeed(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return h >>> 0
}

export interface CaptureJob {
  route: string
  path: string
  state: StateDef
  viewport: number
  theme: 'light' | 'dark'
  browser: BrowserName
}

/**
 * capture.stress adds a stress-<kind> state per route, copied from its ideal state (or its first
 * state), so the same data and steps render under that condition. A state the manifest already
 * names stress-<kind> takes precedence. A todo or excluded source makes the copy todo or excluded.
 */
export function withStressStates(states: StateDef[], kinds: StressKind[] = []): StateDef[] {
  const source = states.find((s) => s.name === 'ideal') ?? states[0]
  if (!source) return states
  const generated = kinds
    .filter((kind) => !states.some((s) => s.name === `stress-${kind}`))
    .map((kind) => ({ ...source, name: `stress-${kind}`, stress: kind }))
  return [...states, ...generated]
}

const THEMES = ['light', 'dark'] as const

export function planJobs(
  manifest: Manifest,
  onlyRoutes?: string[],
  browsers: readonly BrowserName[] = manifest.browsers ?? [DEFAULT_BROWSER],
): { jobs: CaptureJob[]; skipped: string[]; coverage: CoverageEntry[] } {
  const jobs: CaptureJob[] = []
  const skipped: string[] = []
  const coverage: CoverageEntry[] = []
  for (const r of manifest.routes) {
    for (const st of withStressStates(r.states, manifest.capture?.stress)) {
      const path = fillParams(r.path, r.params)
      const filteredOut = !!onlyRoutes?.length && !onlyRoutes.includes(r.path)
      const unfilled = path.includes('[') || Object.values(r.params ?? {}).some((v) => v === 'TODO')
      const reason = filteredOut
        ? 'Outside selected routes'
        : st.exclude ||
          (st.todo ? st.setup || 'State unfinished' : unfilled ? 'Unfilled params' : undefined)
      const outcome = filteredOut
        ? 'filtered'
        : st.exclude
          ? 'excluded'
          : st.todo || unfilled
            ? 'skipped'
            : 'planned'
      if (outcome === 'skipped') skipped.push(`${r.path} / ${st.name}: ${reason}`)
      const withQuery = st.query ? `${path}${st.query.startsWith('?') ? '' : '?'}${st.query}` : path
      for (const viewport of manifest.viewports)
        for (const browser of browsers)
          for (const theme of THEMES.filter(
            (t) => !manifest.themes.only || t === manifest.themes.only,
          )) {
            coverage.push({
              id: tileId(r.path, st.name, viewport, theme, browser),
              route: r.path,
              state: st.name,
              viewport,
              theme,
              browser,
              outcome,
              reason,
              ...(outcome === 'excluded' ? { exclusionSource: 'manifest' as const } : {}),
            })
            if (outcome === 'planned')
              jobs.push({ route: r.path, path: withQuery, state: st, viewport, theme, browser })
          }
    }
  }
  const files = new Map<string, CaptureJob>()
  for (const job of jobs) {
    const file = tileFilename(job.route, job.state.name, job.viewport, job.theme, job.browser)
    // Case-insensitive filesystems treat About.png and about.png as one file.
    const key = file.toLowerCase()
    const other = files.get(key)
    if (other) {
      const hint =
        other.route === job.route
          ? 'Use distinct state names for colliding combinations.'
          : `Routes ${other.route} and ${job.route} share the slug ${routeSlug(job.route)}, so renaming states cannot fix it. Exclude one route (state "exclude") or capture them in separate runs with --routes.`
      throw new Error(
        `Multiple route/state combinations produce the same capture filename: ${file}. ${hint}`,
      )
    }
    files.set(key, job)
  }
  return { jobs, skipped, coverage }
}

export function captureProvenance(
  root: string,
  manifest: Manifest,
  browser: string,
  engines?: Partial<Record<BrowserName, string>>,
): Provenance {
  let commit: string | null = null
  let dirty: boolean | null = null
  try {
    commit = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    dirty = !!execFileSync('git', ['status', '--porcelain'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {}
  return {
    commit,
    dirty,
    browser,
    ...(engines ? { engines } : {}),
    runtime: process.versions.bun ? `Bun ${process.versions.bun}` : `Node ${process.versions.node}`,
    platform: `${process.platform}/${process.arch}`,
    manifestHash: fingerprint(manifest),
    policy: { animations: 'allow', ...manifest.capture },
  }
}

async function applyThemeAndInit(
  ctx: BrowserContext,
  manifest: Manifest,
  theme: 'light' | 'dark',
  initScripts = manifest.initScripts ?? [],
): Promise<void> {
  for (const s of initScripts) {
    await ctx.addInitScript((kv: Record<string, string>) => {
      try {
        for (const [k, v] of Object.entries(kv)) localStorage.setItem(k as string, v as string)
      } catch {}
    }, s.localStorage)
  }
  const t = manifest.themes
  const value = theme === 'dark' ? t.dark : t.light
  if (t.method === 'localStorage') {
    await ctx.addInitScript(
      ([k, v]: string[]) => {
        try {
          localStorage.setItem(k as string, v as string)
        } catch {}
      },
      [t.key ?? 'theme', value],
    )
  } else if (t.method === 'class') {
    await ctx.addInitScript(
      ([on, off]: string[]) => {
        const apply = (): void => {
          const el = document.documentElement
          if (!el) return
          if (off) el.classList.remove(off)
          if (on) el.classList.add(on)
        }
        apply()
        document.addEventListener('DOMContentLoaded', apply)
      },
      theme === 'dark' ? [t.dark, t.light] : [t.light, t.dark],
    )
  }
}

// Runs inside the page. Kept as a string-free function so Playwright serializes it.
function pageMetrics(): {
  overflowX: boolean
  offenders: { selector: string; box: Box }[]
  candidates: Box[]
  brokenImages: string[]
  textClipped: { selector: string; text: string }[]
} {
  const de = document.documentElement
  const sx = window.scrollX
  const sy = window.scrollY
  const sel = (el: Element): string => {
    const cls =
      typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''
    return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${cls ? `.${cls}` : ''}`
  }
  // Short, deterministic CSS path to an element: climbs to the nearest ancestor-or-self with an
  // id (or <main>/<body>), at most 4 steps and ~80 chars, up to 2 classes per step, and an
  // :nth-of-type only when same-tag siblings make the step ambiguous.
  const pathTo = (target: Element): string => {
    const steps: string[] = []
    for (let el: Element | null = target; el && el !== document.body; el = el.parentElement) {
      if (el === document.documentElement) break
      const tag = el.tagName.toLowerCase()
      if (el.id && !/\s/.test(el.id)) {
        steps.unshift(`#${el.id}`)
        break
      }
      const cls =
        typeof el.className === 'string'
          ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.')
          : ''
      const same = el.parentElement
        ? Array.from(el.parentElement.children).filter((c) => c.tagName === el.tagName)
        : []
      const nth = same.length > 1 ? `:nth-of-type(${same.indexOf(el) + 1})` : ''
      steps.unshift(`${tag}${cls ? `.${cls}` : ''}${nth}`)
      if (steps.length >= 4) break
    }
    while (steps.length > 1 && steps.join(' > ').length > 80) steps.shift()
    return steps.join(' > ').slice(0, 120)
  }
  const CONTENT = 'img,svg,video,canvas,picture,iframe,input,textarea,select,button,object,embed'
  const candidates: Box[] = []
  const clipped: { selector: string; text: string }[] = []
  for (const el of Array.from(document.body.querySelectorAll('*'))) {
    const cs = getComputedStyle(el)
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue
    if (cs.position === 'fixed') continue
    const r = el.getBoundingClientRect()
    const text = (el.textContent ?? '').trim()
    if (
      r.width >= 120 &&
      r.height >= 80 &&
      !text &&
      !el.matches(CONTENT) &&
      !el.querySelector(CONTENT)
    ) {
      candidates.push({ x: r.left + sx, y: r.top + sy, w: r.width, h: r.height })
    }
    const hidden = cs.overflowX === 'hidden' || cs.overflow === 'hidden'
    // Intentional clipping is not a defect: screen-reader-only text (1px box or a
    // zero clip rect), `truncate`/line-clamp, and text-overflow: ellipsis. On the
    // first real run (testimoniq) these were every single textClipped hit.
    const intentional =
      r.width <= 1 ||
      r.height <= 1 ||
      cs.clip === 'rect(0px, 0px, 0px, 0px)' ||
      cs.textOverflow === 'ellipsis' ||
      el.matches('.sr-only, .truncate, [class*="line-clamp"]')
    // A few px of glyph overhang (display fonts) is not clipped content.
    if (hidden && !intentional && el.scrollWidth > el.clientWidth + 4 && text && r.width > 0) {
      clipped.push({ selector: sel(el), text: text.slice(0, 60) })
    }
  }
  // Keep outermost candidates only.
  const outer = candidates.filter(
    (a, i) =>
      !candidates.some(
        (b, j) =>
          j !== i &&
          b.x <= a.x &&
          b.y <= a.y &&
          b.x + b.w >= a.x + a.w &&
          b.y + b.h >= a.y + a.h &&
          (b.w > a.w || b.h > a.h),
      ),
  )
  // Name what makes the page scroll sideways: elements past the right edge whose parent is not,
  // and that no clipping ancestor hides. The outermost one is what to fix.
  const offenders: { selector: string; box: Box }[] = []
  if (de.scrollWidth > de.clientWidth) {
    const limit = de.clientWidth + 1
    const clips = (el: Element): boolean => {
      for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
        if (getComputedStyle(a).overflowX !== 'visible') return true
      }
      return false
    }
    for (const el of Array.from(document.body.querySelectorAll('*'))) {
      if (offenders.length >= 5) break
      const r = el.getBoundingClientRect()
      if (r.width === 0 || r.right + sx <= limit) continue
      const parent = el.parentElement
      if (parent && parent !== document.body && parent.getBoundingClientRect().right + sx > limit)
        continue
      if (getComputedStyle(el).position === 'fixed' || clips(el)) continue
      offenders.push({
        selector: pathTo(el),
        box: { x: r.left + sx, y: r.top + sy, w: r.width, h: r.height },
      })
    }
  }
  const broken = Array.from(document.images)
    .filter((i) => i.complete && i.naturalWidth === 0 && (i.currentSrc || i.getAttribute('src')))
    .map((i) => (i.currentSrc || i.getAttribute('src') || '').slice(0, 160))
  return {
    overflowX: de.scrollWidth > de.clientWidth,
    offenders,
    candidates: outer,
    brokenImages: broken,
    textClipped: clipped.slice(0, 10),
  }
}

/**
 * Runs inside the page: stretch every visible string by about 40% with accented letters, the
 * usual pseudo-localization stand-in for German or Finnish copy, so truncation and wrapping show.
 */
function pseudoLocalize(): void {
  const accents: Record<string, string> = {
    a: 'á',
    e: 'é',
    i: 'í',
    o: 'ö',
    u: 'ü',
    c: 'ç',
    n: 'ñ',
    s: 'š',
    y: 'ý',
    z: 'ž',
    A: 'Á',
    E: 'É',
    I: 'Í',
    O: 'Ö',
    U: 'Ü',
    C: 'Ç',
    N: 'Ñ',
    S: 'Š',
    Y: 'Ý',
    Z: 'Ž',
  }
  const stretch = (text: string): string => {
    const core = text.trim()
    if (!core) return text
    const accented = Array.from(core, (ch) => accents[ch] ?? ch).join('')
    const pad = Math.max(1, Math.round(core.length * 0.4))
    const filler = 'ëxtrá ŵörðš '
      .repeat(Math.ceil(pad / 12))
      .slice(0, pad)
      .trimEnd()
    return text.replace(core, `${accented} ${filler}`)
  }
  const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'CODE', 'PRE'])
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement && !skip.has(node.parentElement.tagName) && node.nodeValue?.trim()
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_REJECT,
  })
  const nodes: Text[] = []
  while (walker.nextNode()) nodes.push(walker.currentNode as Text)
  for (const node of nodes) node.nodeValue = stretch(node.nodeValue ?? '')
  for (const field of Array.from(
    document.querySelectorAll('input[placeholder], textarea[placeholder]'),
  ))
    field.setAttribute('placeholder', stretch(field.getAttribute('placeholder') ?? ''))
}

/** Runs inside the page at the initial viewport: large fixed/sticky layers (cookie banners, chat widgets, modals). */
function fixedOverlays(moveBottomBars: boolean): string[] {
  const vw = window.innerWidth
  const vh = window.innerHeight
  // Name the overlay so a reader can find it: selector, role or label, and its opening text.
  const sel = (el: Element): string => {
    const cls =
      typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''
    const role = el.getAttribute('role')
    const label = el.getAttribute('aria-label')
    const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)
    return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${cls ? `.${cls}` : ''}${role ? `[role=${role}]` : ''}${label ? ` "${label}"` : text ? ` "${text}"` : ''}`
  }
  const hits: { el: Element; r: DOMRect; pct: number; position: string }[] = []
  // Toasts, chat bubbles and corner badges: too small to cover the viewport, but a full-page
  // screenshot paints them once at their viewport position, over whatever content is there.
  const small: { el: Element; pct: number; bottomBar: boolean }[] = []
  for (const el of Array.from(document.body.querySelectorAll('*'))) {
    const cs = getComputedStyle(el)
    if (cs.position !== 'fixed' && cs.position !== 'sticky') continue
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue
    const r = el.getBoundingClientRect()
    // Headers: anchored at the top and slim.
    if (r.top <= 8 && r.height <= 120) continue
    const w = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0))
    const h = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0))
    const pct = (w * h) / (vw * vh)
    if (pct >= 0.15) hits.push({ el, r, pct, position: cs.position })
    // Sticky elements scroll with the page, so only fixed ones land on unrelated content.
    // Empty toast regions and visually hidden helpers have no paintable size.
    else if (cs.position === 'fixed' && w >= 24 && h >= 16) {
      const bottomBar = r.width >= vw * 0.9 && Math.abs(vh - r.bottom) <= 8
      if (bottomBar && moveBottomBars) el.setAttribute('data-spine-bottom-bar', '')
      else small.push({ el, pct, bottomBar })
    }
  }
  hits.sort((a, b) => b.pct - a.pct)
  // Report outermost layers only; a fixed child of a reported layer is the same overlay.
  const outer = hits
    .filter((h, i) => !hits.slice(0, i).some((o) => o.el.contains(h.el)))
    .slice(0, 3)
  small.sort((a, b) => b.pct - a.pct)
  const covered = (el: Element): boolean =>
    outer.some((o) => o.el.contains(el)) || small.some((o) => o.el !== el && o.el.contains(el))
  return [
    ...outer.map(
      (h) =>
        `${h.position === 'sticky' ? 'Sticky' : 'Fixed'} overlay covers ${Math.round(h.pct * 100)}% of viewport: ${sel(h.el)}. Dismiss it with initScripts or a steps click.`,
    ),
    ...small
      .filter((h) => !covered(h.el))
      .slice(0, 3)
      .map(
        (h) =>
          `Fixed element is painted over page content in full-page screenshots: ${sel(h.el)}. ${h.bottomBar ? 'If it is a permanent bar, set capture.bottomBars to "page-end". Otherwise dismiss' : 'Dismiss'} it with initScripts or a steps click, or mask it.`,
      ),
  ]
}

/**
 * Runs inside the page: shifts the bars fixedOverlays marked from the end of the first screen to
 * the end of the page, where a visitor who scrolled down sees them.
 */
function moveBottomBarsToPageEnd(): void {
  const distance = document.documentElement.scrollHeight - window.innerHeight
  if (distance <= 0) return
  for (const bar of Array.from(document.querySelectorAll<HTMLElement>('[data-spine-bottom-bar]'))) {
    const { translate } = getComputedStyle(bar)
    const [x = '0px', y = '0px'] = translate === 'none' ? [] : translate.split(' ')
    bar.style.setProperty('transition', 'none', 'important')
    bar.style.setProperty('translate', `${x} calc(${y} + ${distance}px)`, 'important')
  }
}

/** A Next.js link prefetch (or RSC fetch) that Chromium cancelled; users never see it. */
export function isAbortedPrefetch(
  errorText: string | undefined,
  url: string,
  headers: Record<string, string>,
): boolean {
  if (!errorText?.includes('ERR_ABORTED')) return false
  if (
    headers['next-router-prefetch'] !== undefined ||
    headers.rsc !== undefined ||
    /prefetch/i.test(headers.purpose ?? headers['sec-purpose'] ?? '')
  )
    return true
  try {
    return new URL(url).searchParams.has('_rsc')
  } catch {
    return false
  }
}

/**
 * How capture treats a request that failed with no HTTP status.
 * - ignore: a cancel users never see (router prefetch), or an aborted image; the DOM check
 *   (brokenImages) still flags any img that did not load.
 * - warn: a cancelled Server Action. Not a server failure, but an action that never finished
 *   can leave state wrong, so review should see it without the tile turning red.
 * - flag: everything else, including an aborted main document.
 */
export function classifyFailedRequest(
  errorText: string | undefined,
  url: string,
  headers: Record<string, string>,
  resourceType: string,
): 'ignore' | 'warn' | 'flag' {
  if (isAbortedPrefetch(errorText, url, headers)) return 'ignore'
  if (!errorText?.includes('ERR_ABORTED')) return 'flag'
  if (resourceType === 'image') return 'ignore'
  if (headers['next-action'] !== undefined) return 'warn'
  return 'flag'
}

export function requestFailureCode(errorText?: string): string {
  return errorText?.match(/^net::ERR_[A-Z0-9_]+\b/)?.[0] ?? 'Network request failed'
}

/** Wait before retrying a 429: Retry-After seconds (max 10), else 2s. */
export function retryDelayMs(retryAfter?: string): number {
  const seconds = retryAfter?.trim() ? Number(retryAfter) : Number.NaN
  return Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds, 10) * 1000 : 2000
}

async function scrollThrough(page: import('playwright').Page): Promise<void> {
  const vh = page.viewportSize()?.height ?? 800
  let height = await page.evaluate(() => document.documentElement.scrollHeight)
  let steps = 0
  for (let y = 0; y < height; y += Math.floor(vh * 0.8)) {
    if (++steps > 100 || height > 100000)
      throw new Error('Page exceeds bounded scroll capture limit')
    await page.evaluate((yy) => window.scrollTo(0, yy), y)
    await page.waitForTimeout(150)
    height = await page.evaluate(() => document.documentElement.scrollHeight)
  }
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.waitForTimeout(300)
}

/** Lazy assets may start loading only after scrolling; never wait indefinitely. */
export async function waitForCaptureAssets(
  page: import('playwright').Page,
  timeoutMs = 3000,
): Promise<boolean> {
  return page.evaluate(async (timeout) => {
    const assets = Promise.all([
      document.fonts.ready,
      ...Array.from(document.images, (image) => image.decode().catch(() => {})),
    ])
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), timeout)
      void (async () => {
        await assets
        clearTimeout(timer)
        resolve(true)
      })()
    })
  }, timeoutMs)
}

async function captureTile(
  browser: Browser,
  manifest: Manifest,
  job: CaptureJob,
  outDir: string,
  cwd: string,
): Promise<Tile> {
  const file = tileFilename(job.route, job.state.name, job.viewport, job.theme, job.browser)
  const tile: Tile = {
    id: tileId(job.route, job.state.name, job.viewport, job.theme, job.browser),
    file,
    route: job.route,
    path: job.path,
    state: job.state.name,
    viewport: job.viewport,
    theme: job.theme,
    browser: job.browser,
    recipeHash: fingerprint({
      route: job.route,
      path: job.path,
      state: job.state,
      // `only` picks which tiles exist, not how they render, so it must not invalidate baselines.
      themes: { ...manifest.themes, only: undefined },
      initScripts: job.state.initScripts ?? manifest.initScripts ?? [],
      policy: manifest.capture ?? {},
    }),
    status: 0,
    ...(job.state.expectStatus ? { expectedStatus: job.state.expectStatus } : {}),
    consoleErrors: [],
    pageErrors: [],
    overflowX: false,
    blankRegions: { count: 0, boxes: [] },
    brokenImages: [],
    textClipped: [],
  }
  // Page geometry is in CSS pixels; screenshots, masks and outlines are in image pixels.
  const dpr = manifest.capture?.deviceScaleFactor ?? 1
  // 200% zoom is half the CSS width at twice the density: the screenshot keeps its pixel width.
  const zoom = job.state.stress === 'zoom-200' ? 2 : 1
  const scale = dpr * zoom
  const toImage = (b: Box): Box => ({
    x: Math.round(b.x * scale),
    y: Math.round(b.y * scale),
    w: Math.round(b.w * scale),
    h: Math.round(b.h * scale),
  })
  let ctx: BrowserContext | undefined
  let collectingRequests = true
  let stage = 'context initialization'
  // Playwright's timeouts do not cover page.evaluate, so a page stuck in a script loop would hang
  // the run and run.json would never be written. Closing the context rejects whatever is pending.
  const deadlineMs = manifest.capture?.tileTimeoutMs ?? DEFAULT_TILE_TIMEOUT_MS
  let timedOut = false
  const watchdog = setTimeout(() => {
    timedOut = true
    void ctx?.close().catch(() => {})
  }, deadlineMs)
  try {
    ctx = await browser.newContext({
      viewport: {
        width: Math.round(job.viewport / zoom),
        height: Math.round((job.viewport < 600 ? 844 : 900) / zoom),
      },
      deviceScaleFactor: scale,
      reducedMotion: 'reduce',
      colorScheme: job.theme,
      storageState: job.state.storageState ? join(cwd, job.state.storageState) : undefined,
    })
    if (timedOut) throw new Error('timed out')
    stage = 'navigation'
    await applyThemeAndInit(
      ctx,
      manifest,
      job.theme,
      job.state.initScripts ?? manifest.initScripts ?? [],
    )
    if (job.state.stress === 'rtl')
      await ctx.addInitScript(() => {
        // Init scripts can run before <html> exists; set it again once the document parses.
        const apply = (): void => {
          if (document.documentElement) document.documentElement.dir = 'rtl'
        }
        apply()
        document.addEventListener('DOMContentLoaded', apply)
      })
    if (manifest.capture?.clock) {
      // A pinned clock means the author wants repeatable pixels, so pin Math.random too. The seed
      // is fixed per tile (a hash of the tile id): each tile is repeatable between runs, and
      // different tiles stay independent. Context-level init scripts run before page scripts on
      // every navigation.
      const seed = hashSeed(tileId(job.route, job.state.name, job.viewport, job.theme, job.browser))
      await ctx.addInitScript((initial: number) => {
        let a = initial
        Math.random = () => {
          // mulberry32
          a = (a + 0x6d2b79f5) | 0
          let t = Math.imul(a ^ (a >>> 15), 1 | a)
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296
        }
      }, seed)
    }
    const page = await ctx.newPage()
    page.setDefaultTimeout(manifest.capture?.timeoutMs ?? 5000)
    if (manifest.capture?.clock) await page.clock.setFixedTime(new Date(manifest.capture.clock))
    // Requests answered by a state mock carry the status the author chose, so they are not
    // request failures even when that status is 500.
    const mocked = new WeakSet<Request>()
    const mockedUrls = new Set<string>()
    for (const response of job.state.responses ?? []) {
      await page.route(response.url, (route) => {
        mocked.add(route.request())
        mockedUrls.add(route.request().url())
        return route.fulfill({
          status: response.status,
          body: response.body ?? '',
          contentType: response.contentType ?? 'text/plain',
        })
      })
    }
    page.on('console', (m) => {
      // The browser logs "Failed to load resource" for a mocked error status too. The author chose
      // that status to reach an error state, so it is not a defect of the screen.
      if (m.type() === 'error' && mockedUrls.has(m.location().url)) return
      // Likewise for the main document when the state expects its status (a 404 page).
      if (
        m.type() === 'error' &&
        expectedDocument(m.location().url) &&
        m.text().includes(`status of ${job.state.expectStatus}`)
      )
        return
      if (m.type() === 'error' && tile.consoleErrors.length < 20)
        tile.consoleErrors.push(redactUrls(m.text()).slice(0, 200))
    })
    page.on('pageerror', (e) => {
      if (tile.pageErrors.length < 20) tile.pageErrors.push(redactUrls(e.message).slice(0, 200))
    })
    const navigationStarted = performance.now()
    const documentUrl = manifest.baseUrl.replace(/\/$/, '') + job.path
    const expectedDocument = (u: string): boolean =>
      job.state.expectStatus !== undefined && u.split('#')[0] === documentUrl
    const recordedRequests = new WeakSet<Request>()
    const requestErrors: NonNullable<Tile['requestErrors']> = []
    tile.requestErrors = requestErrors
    const recordRequestError = (request: Request, status?: number): void => {
      if (
        !collectingRequests ||
        mocked.has(request) ||
        recordedRequests.has(request) ||
        requestErrors.length >= 20
      )
        return
      // A client cancelling its own request is not a server defect: Next.js aborts link
      // prefetches and Server Actions, which flagged every tile of healthy apps (#124).
      if (status === undefined) {
        const kind = classifyFailedRequest(
          request.failure()?.errorText,
          request.url(),
          request.headers(),
          request.resourceType(),
        )
        if (kind === 'ignore') return
        if (kind === 'warn') {
          recordedRequests.add(request)
          const warning = `Server Action cancelled before it finished: ${safeUrl(request.url()).slice(0, 200)}`
          if (!tile.warnings?.includes(warning)) tile.warnings = [...(tile.warnings ?? []), warning]
          return
        }
      }
      recordedRequests.add(request)
      requestErrors.push({
        url: safeUrl(request.url()).slice(0, 500),
        resourceType: request.resourceType(),
        ...(status !== undefined
          ? { status }
          : { failure: requestFailureCode(request.failure()?.errorText) }),
        elapsedMs: Math.round(performance.now() - navigationStarted),
      })
    }
    page.on('response', (response) => {
      const request = response.request()
      // A state that expects this status (a 404 page) chose it; the document is not a defect.
      if (
        request.resourceType() === 'document' &&
        request.frame() === page.mainFrame() &&
        expectedDocument(request.url()) &&
        response.status() === job.state.expectStatus
      )
        return
      if (response.status() >= 400) recordRequestError(request, response.status())
    })
    page.on('requestfailed', (request) => recordRequestError(request))
    // `load` first, then a bounded wait for network idle. Pages that poll (live
    // embeds) never go idle; waiting on networkidle alone timed out and lost the tile.
    const url = manifest.baseUrl.replace(/\/$/, '') + job.path
    const go = (): Promise<import('playwright').Response | null> =>
      page.goto(url, { waitUntil: 'load', timeout: 30000 })
    let resp = await go()
    if (resp?.status() === 429) {
      const limited = resp.request()
      await page.waitForTimeout(retryDelayMs(resp.headers()['retry-after']))
      const before = requestErrors.length
      resp = await go()
      // A recovered retry means the first 429 says nothing about this screen; drop its entry.
      if (resp && resp.status() < 400) {
        const first = requestErrors
          .slice(0, before)
          .findIndex(
            (e) =>
              e.status === 429 &&
              e.resourceType === 'document' &&
              e.url === safeUrl(limited.url()).slice(0, 500),
          )
        if (first !== -1) requestErrors.splice(first, 1)
      }
    }
    tile.status = resp?.status() ?? 0
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {
      tile.warnings = [...(tile.warnings ?? []), 'network never went idle; captured after load']
    })
    const finalPath = new URL(page.url()).pathname
    if (finalPath.replace(/\/$/, '') !== new URL(url).pathname.replace(/\/$/, '')) {
      tile.redirectedTo = finalPath
    }
    stage = 'state recipe'
    for (const step of job.state.steps ?? []) {
      const locator = page.locator(step.selector)
      const options = { timeout: step.timeoutMs ?? manifest.capture?.timeoutMs ?? 5000 }
      if (step.action === 'click') await locator.click(options)
      else if (step.action === 'hover') await locator.hover(options)
      else if (step.action === 'fill') await locator.fill(step.value, options)
      else if (step.action === 'press') await locator.press(step.key, options)
      else await locator.waitFor({ ...options, state: 'visible' })
    }
    stage = 'readiness'
    if (job.state.ready)
      // Ready means "something to show has rendered": a list selector matching many items counts.
      await page
        .locator(job.state.ready.selector)
        .first()
        .waitFor({
          state: 'visible',
          timeout: job.state.ready.timeoutMs ?? manifest.capture?.timeoutMs ?? 5000,
        })
    if (job.state.stress === 'long-text') await page.evaluate(pseudoLocalize)
    await page.waitForTimeout(400)
    const moveBottomBars = manifest.capture?.bottomBars === 'page-end'
    const overlays = await page.evaluate(fixedOverlays, moveBottomBars)
    if (overlays.length) tile.warnings = [...(tile.warnings ?? []), ...overlays]
    await scrollThrough(page)
    if (!(await waitForCaptureAssets(page))) {
      tile.warnings = [
        ...(tile.warnings ?? []),
        'fonts or images did not settle within 3 seconds; captured available content',
      ]
    }
    if (moveBottomBars) await page.evaluate(moveBottomBarsToPageEnd)
    stage = 'screenshot'
    const screenshot = (): Promise<Buffer> =>
      page.screenshot({
        fullPage: true,
        animations: manifest.capture?.animations ?? 'allow',
        style: HIDE_DEV_TOOLBARS,
        timeout: 10000,
      })
    let buf = await screenshot()
    if (manifest.capture?.stabilityAttempts) {
      tile.stability = 'unstable'
      let previous = buf
      for (let attempt = 1; attempt < manifest.capture.stabilityAttempts; attempt++) {
        await page.waitForTimeout(150)
        const next = await screenshot()
        if (next.equals(buf)) {
          tile.stability = 'stable'
          buf = next
          break
        }
        previous = buf
        buf = next
      }
      if (tile.stability === 'unstable') {
        tile.flake = explainFlake(previous, buf, manifest.capture.stabilityAttempts, {
          animations: manifest.capture.animations,
          fontsUnsettled: tile.warnings?.some((w) =>
            w.startsWith('fonts or images did not settle'),
          ),
        })
        tile.warnings = [
          ...(tile.warnings ?? []),
          `Screenshot did not stabilize within the configured attempt budget. ${tile.flake.hint}`,
        ]
      }
    }
    writeFileSync(join(outDir, file), buf)
    tile.imageHash = sha256(buf)
    if (manifest.capture?.ariaSnapshots) {
      stage = 'structure snapshot'
      const aria = `${await page.locator('body').ariaSnapshot({ timeout: 10000 })}\n`
      writeFileSync(join(outDir, ariaFileFor(file)), aria)
      tile.ariaHash = sha256(aria)
      stage = 'screenshot'
    }
    tile.masks = []
    for (const mask of job.state.masks ?? []) {
      const boxes = await page.locator(mask.selector).evaluateAll((elements) =>
        elements
          .map((el) => {
            const r = el.getBoundingClientRect()
            return {
              x: r.left + window.scrollX,
              y: r.top + window.scrollY,
              w: r.width,
              h: r.height,
            }
          })
          .filter((box) => box.w > 0 && box.h > 0),
      )
      if (!boxes.length) throw new Error('Configured mask did not match a visible element')
      tile.masks.push({ ...mask, boxes: boxes.map(toImage) })
    }
    const m = await page.evaluate(pageMetrics)
    if (manifest.capture?.accessibility) {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const result = await Promise.race([
          new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('Accessibility scan timed out')), 15000)
          }),
        ])
        tile.accessibility = {
          engine: `axe ${result.testEngine.version}`,
          violations: result.violations.slice(0, 100).map((issue) => ({
            id: issue.id,
            impact: issue.impact ?? null,
            help: issue.help,
            targets: issue.nodes.slice(0, 20).map((node) => node.target.join(' ')),
          })),
        }
      } catch {
        tile.accessibility = {
          engine: 'axe',
          violations: [],
          error: 'Accessibility scan unavailable; retry this capture.',
        }
      } finally {
        clearTimeout(timer)
      }
    }
    tile.overflowX = m.overflowX
    if (m.offenders.length)
      tile.overflowOffenders = m.offenders.map(({ selector, box }) => ({
        selector,
        box: toImage(box),
        cssWidth: Math.round(box.w),
      }))
    tile.brokenImages = m.brokenImages.map(redactUrls)
    tile.textClipped = m.textClipped
    const shot = PNG.sync.read(buf)
    const boxes = findBlankBoxes(shot, m.candidates.map(toImage))
    // A fully blank page has no candidates to contrast with, so check the whole screenshot.
    if (!boxes.length) {
      const page = findBlankPage(shot)
      if (page) boxes.push(page)
    }
    tile.blankRegions = { count: boxes.length, boxes }
    tile.consoleErrors = [...new Set(tile.consoleErrors)].slice(0, 5)
    tile.pageErrors = [...new Set(tile.pageErrors)].slice(0, 5)
    // A stage that swallows its own errors (the accessibility scan) can outlive the deadline;
    // the tile still timed out and must not pass as captured.
    if (timedOut) throw new Error('timed out')
  } catch (e) {
    tile.error = timedOut
      ? `Tile timed out after ${deadlineMs / 1000} s during ${stage}`
      : redactUrls((e as Error).message.split('\n')[0] ?? '').slice(0, 200)
    tile.diagnostic = {
      stage,
      message: timedOut
        ? `Capture did not finish within capture.tileTimeoutMs (${deadlineMs} ms). A script loop or a page that never settles is the usual cause.`
        : `Capture failed during ${stage}. Inspect the configured condition and retry.`,
    }
  } finally {
    clearTimeout(watchdog)
    collectingRequests = false
    await ctx?.close().catch(() => {})
  }
  return tile
}

const DEFAULT_TILE_TIMEOUT_MS = 120_000

export interface CaptureOptions {
  root: string
  manifest: Manifest
  baseUrl: string
  /** Written to run.json instead of baseUrl when the capture reaches the app by another name. */
  recordedBaseUrl?: string
  routes?: string[]
  /** Overrides the manifest's `browsers`. */
  browsers?: BrowserName[]
  /** Capture only this slice of the planned tiles; see assignShards. */
  shard?: ShardInfo
  concurrency: number
  log?: (s: string) => void
}

/**
 * Fail before launching a browser or creating a run when nothing answers at the base URL, so a
 * stopped dev server does not produce a run of failed tiles that replaces the last good "latest".
 * Any HTTP response counts, including 404 or 500: the app is up and its pages are judged per tile.
 */
/**
 * Framework dev-server toolbars (the Next.js "N" badge, Astro's toolbar, Nuxt DevTools) appear in a
 * dev capture and not in a production one, so a baseline approved from `next dev` failed every
 * later diff against `next start` at the badge. Hidden for the screenshot only; a runtime error
 * these overlays would show is still recorded in pageErrors and consoleErrors.
 */
export const HIDE_DEV_TOOLBARS =
  'nextjs-portal, astro-dev-toolbar, #nuxt-devtools-container { visibility: hidden !important; }'

export async function assertReachable(baseUrl: string, timeoutMs = 10000): Promise<void> {
  try {
    await fetch(baseUrl, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) })
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string }; name?: string }
    const cause = err.cause?.code ?? err.code ?? err.name
    throw new Error(
      `Nothing answered at ${redactUrls(baseUrl)} (${cause}). Start the app, or pass --base with its URL.`,
    )
  }
}

const ENGINES: Record<BrowserName, BrowserType> = { chromium, firefox, webkit }

/** A launch failure for an engine whose binary is missing says how to install it, not a stack. */
export function explainLaunchError(name: BrowserName, error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error)
  if (/Executable doesn't exist|playwright install/i.test(message))
    return new Error(
      `${name} is not installed. Run \`npx playwright install ${name}\` (add --with-deps on Linux), or capture with --docker.`,
    )
  return new Error(`Could not launch ${name}: ${message.split('\n')[0]}`)
}

/** One browser per engine, shared by every tile of that engine. All close if any fails to launch. */
async function launchEngines(names: readonly BrowserName[]): Promise<Map<BrowserName, Browser>> {
  const launched = new Map<BrowserName, Browser>()
  try {
    for (const name of names) {
      try {
        launched.set(name, await ENGINES[name].launch())
      } catch (e) {
        throw explainLaunchError(name, e)
      }
    }
  } catch (e) {
    await Promise.all([...launched.values()].map((b) => b.close().catch(() => {})))
    throw e
  }
  return launched
}

function provenanceFor(
  root: string,
  manifest: Manifest,
  engines: Map<BrowserName, Browser>,
): Provenance {
  const versions = Object.fromEntries(
    [...engines].map(([name, b]) => [name, b.version()]),
  ) as Partial<Record<BrowserName, string>>
  const primary = engines.has(DEFAULT_BROWSER) ? DEFAULT_BROWSER : [...engines.keys()][0]
  return captureProvenance(
    root,
    manifest,
    primary ? (versions[primary] as string) : '',
    engines.size > 1 || primary !== DEFAULT_BROWSER ? versions : undefined,
  )
}

/** Keep this shard's jobs; tiles of other shards stay in coverage as `filtered`, not failed. */
function applyShard(
  all: CaptureJob[],
  coverage: CoverageEntry[],
  shard?: ShardInfo,
): { jobs: CaptureJob[]; shardCoverage: CoverageEntry[] } {
  if (!shard) return { jobs: all, shardCoverage: coverage }
  const owners = assignShards(all, shard.total)
  const jobs = all.filter((_, i) => owners[i] === shard.index)
  const mine = new Set(
    jobs.map((j) => tileId(j.route, j.state.name, j.viewport, j.theme, j.browser)),
  )
  return {
    jobs,
    shardCoverage: coverage.map((entry) =>
      entry.outcome === 'planned' && !mine.has(entry.id)
        ? { ...entry, outcome: 'filtered', reason: OTHER_SHARD }
        : entry,
    ),
  }
}

export async function runCapture(
  opts: CaptureOptions,
): Promise<{ run: RunRecord; dir: string; skipped: string[] }> {
  const manifest = validateManifest({ ...opts.manifest, baseUrl: opts.baseUrl }, opts.root)
  const browsers = opts.browsers ?? manifest.browsers ?? [DEFAULT_BROWSER]
  const planned = planJobs(manifest, opts.routes, browsers)
  const { skipped, coverage } = planned
  if (!planned.jobs.length)
    throw new Error('No capturable tiles (all states are todo, or routes filter matched nothing).')
  const { jobs, shardCoverage } = applyShard(planned.jobs, coverage, opts.shard)
  await assertReachable(manifest.baseUrl)
  const previous = previousReviewed(opts.root)
  const startedAt = new Date()
  const dir = createRunDirectory(opts.root, startedAt)
  const id = basename(dir)
  // Every selected engine launches, even one this shard has no tiles for, so shards record the same
  // provenance and `spine merge` accepts them.
  const engines = await launchEngines(browsers)
  const tiles: Tile[] = new Array(jobs.length)
  let next = 0
  let done = 0
  const worker = async (): Promise<void> => {
    while (next < jobs.length) {
      const i = next++
      const job = jobs[i] as CaptureJob
      const tile = await captureTile(
        engines.get(job.browser) as Browser,
        manifest,
        job,
        dir,
        opts.root,
      )
      tiles[i] = tile
      opts.log?.(
        `[${++done}/${jobs.length}] ${tile.id} status=${tile.status}${tile.error ? ` ERROR ${tile.error}` : ''}`,
      )
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.max(1, opts.concurrency) }, worker))
  } finally {
    await Promise.all([...engines.values()].map((b) => b.close()))
  }
  markUnappliedDarkTheme(tiles)
  const run: RunRecord = {
    schemaVersion: 2,
    id,
    startedAt: startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    baseUrl: redactUrls(opts.recordedBaseUrl ?? manifest.baseUrl),
    tiles,
    ...(manifest.themes.only ? { themesOnly: manifest.themes.only } : {}),
    browsers,
    ...(opts.shard ? { shard: opts.shard } : {}),
    coverage: shardCoverage.map((entry) => {
      if (entry.outcome !== 'planned') return entry
      const tile = tiles.find((t) => t.id === entry.id)
      return { ...entry, outcome: tile && !tile.error ? 'captured' : 'failed', reason: tile?.error }
    }),
    provenance: provenanceFor(opts.root, manifest, engines),
  }
  writeJson(join(dir, 'run.json'), run)
  if (previous) {
    const carried = carryReview(previous.tiles, previous.review, tiles)
    const count = Object.keys(carried.tiles).length
    if (count) {
      writeJson(join(dir, 'review.json'), carried)
      opts.log?.(`Kept ${count} review decision(s) from ${previous.id} for unchanged screenshots.`)
    }
  }
  setLatest(opts.root, id)
  return { run, dir, skipped }
}

/** The latest run's tiles and decisions, or null when there is none or its files are unreadable. */
export function previousReviewed(
  root: string,
): { id: string; tiles: Tile[]; review: ReturnType<typeof loadReview> } | null {
  try {
    const dir = resolveRunDir(root, 'latest')
    const review = loadReview(dir)
    if (!Object.keys(review.tiles).length) return null
    return { id: basename(dir), tiles: loadRun(dir).tiles, review }
  } catch {
    return null
  }
}

/**
 * A dark capture byte-identical to its light twin means the theme never applied: the manifest's
 * theme method does not match the app, or the route has no dark styles. Warn rather than flag,
 * since a route can legitimately look the same in both.
 */
export function markUnappliedDarkTheme(tiles: Tile[]): void {
  const light = new Map(
    tiles
      .filter((t) => t.theme === 'light' && t.imageHash)
      .map((t) => [tileId(t.route, t.state, t.viewport, 'light', t.browser), t.imageHash]),
  )
  for (const t of tiles) {
    if (t.theme !== 'dark' || !t.imageHash) continue
    if (light.get(tileId(t.route, t.state, t.viewport, 'light', t.browser)) !== t.imageHash)
      continue
    t.warnings = [
      ...(t.warnings ?? []),
      'Dark capture is identical to light; the theme may not have applied. Check themes.method and key in the manifest.',
    ]
  }
}

/** Parse a manifest file without validating it, naming the file on failure. */
export function readManifestJson(path: string): unknown {
  if (!existsSync(path)) throw new Error(`Manifest ${path} not found. Run \`spine plan\` first.`)
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (e) {
    throw new Error(`Manifest ${path} is not valid JSON: ${(e as Error).message}`)
  }
}

/** Read and validate a manifest; `root` also checks paths it names against the project. */
export function loadManifest(path: string, root?: string): Manifest {
  return validateManifest(readManifestJson(path), root)
}

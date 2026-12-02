import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright'

/**
 * Reference-anchored critique: measure the same design values on your pages and on reference
 * sites you pick, then say where each of your values sits against the references' middle half
 * (p25 to p75). Both sides go through one extractor, so the comparison is like for like; numbers
 * copied from a gallery would be measured some other way.
 */

/** Raw values read off a rendered page. Kept separate from summarize() so the math is testable. */
export interface RawSamples {
  viewport: number
  /** Height of the first screen, in CSS px. */
  fold: number
  /** Visible h1/h2 elements: font size and distance from the top of the page, in CSS px. */
  headings: { size: number; top: number }[]
  /** Paragraph and list text: font size and how many characters use it. */
  text: { size: number; chars: number }[]
  /** Vertical padding of top-level sections, averaged top and bottom. */
  sectionPads: number[]
  /** Widths of elements with a max-width; the widest is the page container. */
  containers: number[]
  /** Corner radius of buttons, inputs and bordered cards. */
  radii: number[]
  /** Saturated button and link backgrounds, by painted area. */
  accents: { hex: string; area: number }[]
}

export interface PageTokens {
  headingPx: number | null
  bodyPx: number | null
  /** headingPx / bodyPx. */
  scale: number | null
  sectionPadPx: number | null
  containerPx: number | null
  radiusPx: number | null
  accents: string[]
}

export type Metric = 'headingPx' | 'bodyPx' | 'scale' | 'sectionPadPx' | 'containerPx' | 'radiusPx'
export const METRICS: Metric[] = [
  'headingPx',
  'bodyPx',
  'scale',
  'sectionPadPx',
  'containerPx',
  'radiusPx',
]

/** Pill buttons report radii like 9999px; count them as 64 so one pill does not swamp the median. */
const PILL_RADIUS = 64
/** Fewer references than this and a quartile describes those sites, not a norm. */
const MIN_REFS = 3

const round = (n: number, places = 0): number => {
  const f = 10 ** places
  return Math.round(n * f) / f
}

/** Linear-interpolated percentile of sorted numbers. */
function percentile(sorted: number[], p: number): number {
  if (sorted.length === 1) return sorted[0] as number
  const i = (sorted.length - 1) * p
  const lo = Math.floor(i)
  const hi = Math.ceil(i)
  return (sorted[lo] as number) + ((sorted[hi] as number) - (sorted[lo] as number)) * (i - lo)
}

const median = (values: number[]): number | null =>
  values.length
    ? percentile(
        [...values].sort((a, b) => a - b),
        0.5,
      )
    : null

export function summarize(raw: RawSamples): PageTokens {
  const fold = raw.headings.filter((h) => h.top < raw.fold)
  const headingPx = fold.length ? Math.max(...fold.map((h) => h.size)) : null

  const bySize = new Map<number, number>()
  for (const t of raw.text) bySize.set(t.size, (bySize.get(t.size) ?? 0) + t.chars)
  let bodyPx: number | null = null
  let most = 0
  for (const [size, chars] of bySize) {
    if (chars > most) {
      most = chars
      bodyPx = size
    }
  }

  const sectionPad = median(raw.sectionPads)
  const container = raw.containers.length ? Math.max(...raw.containers) : null
  const radius = median(raw.radii.map((r) => Math.min(r, PILL_RADIUS)))

  return {
    headingPx,
    bodyPx,
    scale: headingPx && bodyPx ? round(headingPx / bodyPx, 2) : null,
    sectionPadPx: sectionPad === null ? null : round(sectionPad),
    containerPx: container === null ? null : round(container),
    radiusPx: radius === null ? null : round(radius),
    accents: [...raw.accents]
      .sort((a, b) => b.area - a.area)
      .map((a) => a.hex)
      .filter((h, i, all) => all.indexOf(h) === i)
      .slice(0, 3),
  }
}

export interface Quartiles {
  p25: number
  median: number
  p75: number
  n: number
}
export type Norms = Partial<Record<Metric, Quartiles>>

export function buildNorms(sets: PageTokens[]): Norms {
  const out: Norms = {}
  for (const m of METRICS) {
    const values = sets
      .map((s) => s[m])
      .filter((v): v is number => v !== null)
      .sort((a, b) => a - b)
    if (!values.length) continue
    out[m] = {
      p25: round(percentile(values, 0.25), 2),
      median: round(percentile(values, 0.5), 2),
      p75: round(percentile(values, 0.75), 2),
      n: values.length,
    }
  }
  return out
}

export type Verdict = 'below' | 'within' | 'above' | 'thin' | 'missing'
export interface NormRow {
  metric: Metric
  value: number | null
  norm: Quartiles | null
  verdict: Verdict
}

export function compareToNorms(tokens: PageTokens, norms: Norms): NormRow[] {
  return METRICS.map((metric) => {
    const value = tokens[metric]
    const norm = norms[metric] ?? null
    let verdict: Verdict
    if (value === null) verdict = 'missing'
    else if (!norm || norm.n < MIN_REFS) verdict = 'thin'
    else if (value < norm.p25) verdict = 'below'
    else if (value > norm.p75) verdict = 'above'
    else verdict = 'within'
    return { metric, value, norm, verdict }
  })
}

export interface RefSite {
  url: string
  measuredAt: string
  tokens: PageTokens
}
export interface RefSet {
  version: 1
  set: string
  sites: RefSite[]
}

const SET_RE = /^[\w.@-]+$/

function setPath(dir: string, name: string): string {
  if (!SET_RE.test(name) || name.startsWith('.')) {
    throw new Error(`Invalid set name "${name}". Use letters, digits, ".", "_", "-", "@".`)
  }
  return join(dir, `${name}.json`)
}

export function loadRefSet(dir: string, name: string): RefSet {
  const path = setPath(dir, name)
  if (!existsSync(path)) {
    throw new Error(
      `No reference set "${name}". Add sites with \`spine refs add <url> --set ${name}\`.`,
    )
  }
  try {
    const v = JSON.parse(readFileSync(path, 'utf8')) as RefSet
    if (v?.version !== 1 || !Array.isArray(v.sites)) throw new Error('unexpected shape')
    return v
  } catch (e) {
    throw new Error(`Reference set "${name}" at ${path} is unreadable: ${(e as Error).message}`)
  }
}

/** Add sites to a set, replacing any site with the same URL. Creates the set when needed. */
export function saveRefSet(dir: string, name: string, sites: RefSite[]): string {
  const path = setPath(dir, name)
  const existing = existsSync(path) ? loadRefSet(dir, name).sites : []
  const urls = new Set(sites.map((s) => s.url))
  const set: RefSet = {
    version: 1,
    set: name,
    sites: [...existing.filter((s) => !urls.has(s.url)), ...sites],
  }
  mkdirSync(dir, { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(set, null, 2)}\n`)
  renameSync(tmp, path)
  return path
}

/** Read raw design values off the page currently loaded. */
export async function sampleTokens(page: Page): Promise<RawSamples> {
  return page.evaluate(() => {
    const px = (v: string): number => Number.parseFloat(v) || 0
    const visible = (el: Element): boolean => {
      const r = el.getBoundingClientRect()
      const cs = getComputedStyle(el)
      return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'
    }
    const top = (el: Element): number => el.getBoundingClientRect().top + window.scrollY

    const headings = [...document.querySelectorAll('h1, h2')]
      .filter(visible)
      .map((el) => ({ size: px(getComputedStyle(el).fontSize), top: top(el) }))

    const text = [...document.querySelectorAll('p, li')]
      .filter(visible)
      .map((el) => ({
        size: px(getComputedStyle(el).fontSize),
        chars: (el.textContent ?? '').trim().length,
      }))
      .filter((t) => t.chars > 0)

    const sectionPads = [
      ...document.querySelectorAll('section, main > *, body > header, body > footer'),
    ]
      .filter(visible)
      .map((el) => {
        const cs = getComputedStyle(el)
        return (px(cs.paddingTop) + px(cs.paddingBottom)) / 2
      })
      .filter((p) => p > 0)

    const containers = [...document.querySelectorAll('body *')]
      .filter((el) => getComputedStyle(el).maxWidth.endsWith('px') && visible(el))
      .map((el) => el.getBoundingClientRect().width)
      .filter((w) => w >= 320 && w < window.innerWidth * 0.98)

    const radii = [
      ...document.querySelectorAll('button, input, select, textarea, a[class], [class*="card"]'),
    ]
      .filter(visible)
      .filter((el) => {
        const cs = getComputedStyle(el)
        const painted = cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || px(cs.borderTopWidth) > 0
        return painted
      })
      .map((el) => px(getComputedStyle(el).borderTopLeftRadius))

    const hex = (rgb: string): string | null => {
      const m = rgb.match(/\d+(\.\d+)?/g)
      if (!m || m.length < 3 || (m[3] !== undefined && Number(m[3]) < 0.5)) return null
      const [r, g, b] = m.slice(0, 3).map(Number) as [number, number, number]
      const max = Math.max(r, g, b)
      const min = Math.min(r, g, b)
      if (max - min < 40) return null // gray, white or black: not an accent
      return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`
    }
    const accents = [...document.querySelectorAll('button, a')]
      .filter(visible)
      .map((el) => {
        const r = el.getBoundingClientRect()
        return { hex: hex(getComputedStyle(el).backgroundColor), area: r.width * r.height }
      })
      .filter((a): a is { hex: string; area: number } => a.hex !== null)

    return {
      viewport: window.innerWidth,
      fold: window.innerHeight,
      headings,
      text,
      sectionPads,
      containers,
      radii,
      accents,
    }
  })
}

export async function measureUrl(page: Page, url: string): Promise<PageTokens> {
  await page.goto(url, { waitUntil: 'load', timeout: 30_000 })
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {})
  return summarize(await sampleTokens(page))
}

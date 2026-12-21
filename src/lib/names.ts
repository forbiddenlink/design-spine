import { join } from 'node:path'

const clean = (s: string): string =>
  s
    .replace(/[^a-zA-Z0-9[\]._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')

// Non-ASCII characters would be stripped and collapse distinct routes onto one slug.
const asciiSafe = (s: string): string =>
  Array.from(s, (ch) => {
    const cp = ch.codePointAt(0) as number
    return cp > 0x7f ? `u${cp.toString(16)}` : ch
  }).join('')

export function routeSlug(path: string): string {
  const p = asciiSafe(path.split('?')[0] ?? '')
  const slug = clean(p.replace(/^\/+|\/+$/g, '').replace(/\//g, '-'))
  return slug || 'home'
}

export const BROWSERS = ['chromium', 'firefox', 'webkit'] as const
export type BrowserName = (typeof BROWSERS)[number]
export const DEFAULT_BROWSER: BrowserName = 'chromium'

/**
 * Chromium tiles keep the id and filename they had before browsers existed, so approved baselines
 * keep matching. Only another engine adds a trailing browser segment.
 */
export function tileId(
  route: string,
  state: string,
  viewport: number,
  theme: string,
  browser: BrowserName = DEFAULT_BROWSER,
): string {
  const id = `${routeSlug(route)}__${clean(state) || 'ideal'}__${viewport}__${theme}`
  return browser === DEFAULT_BROWSER ? id : `${id}__${browser}`
}

export function tileFilename(
  route: string,
  state: string,
  viewport: number,
  theme: string,
  browser: BrowserName = DEFAULT_BROWSER,
): string {
  return `${tileId(route, state, viewport, theme, browser)}.png`
}

/** Engine and theme of a tile id; the browser segment, when present, is always last. */
export function parseTileId(id: string): { browser: BrowserName; theme: string } {
  const parts = id.split('__')
  const last = parts[parts.length - 1] as string
  const browser = (BROWSERS as readonly string[]).includes(last) ? (last as BrowserName) : undefined
  return {
    browser: browser ?? DEFAULT_BROWSER,
    theme: (browser ? parts[parts.length - 2] : last) as string,
  }
}

export function runIdFromDate(d: Date): string {
  return d.toISOString().replace(/[:.]/g, '-')
}

const STORE_NAME_RE = /^[\w.@-]+$/

/**
 * A user-chosen name that becomes `<dir>/<name>.json` (fleet project, refs set). Letters, digits,
 * ".", "_", "-", "@" only and no leading dot, so it can never climb out of the directory or hide.
 */
export function storeFile(dir: string, name: string, kind: string): string {
  if (!STORE_NAME_RE.test(name) || name.startsWith('.')) {
    throw new Error(`Invalid ${kind} name "${name}". Use letters, digits, ".", "_", "-", "@".`)
  }
  return join(dir, `${name}.json`)
}

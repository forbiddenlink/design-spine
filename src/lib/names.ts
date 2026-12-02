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

export function tileId(route: string, state: string, viewport: number, theme: string): string {
  return `${routeSlug(route)}__${clean(state) || 'ideal'}__${viewport}__${theme}`
}

export function tileFilename(
  route: string,
  state: string,
  viewport: number,
  theme: string,
): string {
  return `${tileId(route, state, viewport, theme)}.png`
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

import { lstatSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { ScannedRoutes } from './routes.ts'

/** File-based routers that plan reads besides the Next.js App Router. */
export type FileRouter = 'next-pages' | 'sveltekit' | 'astro' | 'nuxt'

export const ROUTER_LABEL: Record<FileRouter, string> = {
  'next-pages': 'Next.js Pages Router',
  sveltekit: 'SvelteKit',
  astro: 'Astro',
  nuxt: 'Nuxt',
}

export interface DetectedRouter {
  router: FileRouter
  dir: string
}

const isRealDir = (path: string): boolean => {
  try {
    return lstatSync(path).isDirectory()
  } catch {
    return false
  }
}
const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function dependencies(root: string): Set<string> {
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Record<
      string,
      Record<string, unknown> | undefined
    >
    return new Set([
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ])
  } catch {
    return new Set()
  }
}

const firstDir = (root: string, candidates: string[]): string | null =>
  candidates.map((c) => join(root, c)).find(isRealDir) ?? null

/**
 * Find a file-based router other than the Next.js App Router. The framework comes from
 * package.json, because the folder names overlap: Nuxt 4 keeps pages in app/pages/, and a
 * pages/ folder alone does not say whether Next.js or Nuxt serves it.
 */
export function detectFileRouter(root: string): DetectedRouter | null {
  const deps = dependencies(root)
  const pick = (router: FileRouter, candidates: string[]): DetectedRouter | null => {
    const dir = firstDir(root, candidates)
    return dir ? { router, dir } : null
  }
  if (deps.has('@sveltejs/kit')) return pick('sveltekit', ['src/routes'])
  if (deps.has('astro')) return pick('astro', ['src/pages'])
  if (deps.has('nuxt')) return pick('nuxt', ['app/pages', 'pages'])
  if (deps.has('next')) return pick('next-pages', ['pages', 'src/pages'])
  return null
}

const PAGE_FILE: Record<Exclude<FileRouter, 'sveltekit'>, RegExp> = {
  'next-pages': /^(.+)\.(tsx|jsx|ts|js|mdx)$/,
  astro: /^(.+)\.(astro|md|mdx|html)$/,
  nuxt: /^(.+)\.vue$/,
}

/** Normalize a URL segment: drop SvelteKit param matchers (`[id=integer]` reads as `[id]`). */
const cleanSegment = (seg: string): string => seg.replace(/\[([^\]=]+)=[^\]]+\]/g, '[$1]')

/** Directory or file names that never become a URL segment, or that hide a whole subtree. */
function segmentFor(name: string): string | null | 'skip' {
  if (/^\(.*\)$/.test(name)) return null // route group (SvelteKit, Nuxt)
  if (name.startsWith('_') || name.startsWith('.')) return 'skip' // private / Next special files
  return cleanSegment(name)
}

/**
 * Scan a SvelteKit, Astro, Nuxt or Next.js pages/ directory. Params use the same bracket
 * syntax the App Router uses, so draftManifest and fillParams handle the result unchanged.
 */
export function scanFileRoutes({ router, dir }: DetectedRouter): ScannedRoutes {
  const found = new Set<string>()
  const special: Record<string, { loading: boolean; error: boolean }> = {}
  let notFound = false
  const add = (segs: string[], error: boolean): void => {
    const route = `/${segs.join('/')}`
    found.add(route)
    special[route] = { loading: false, error }
    // `[[optional]]` and Next's `[[...slug]]` also serve the bare parent path.
    if (/^\[\[.+\]\]$/.test(segs[segs.length - 1] ?? '')) {
      const base = `/${segs.slice(0, -1).join('/')}`
      found.add(base)
      special[base] ??= { loading: false, error }
    }
  }
  const walk = (current: string, segs: string[], inheritedError: boolean): void => {
    let entries: string[]
    try {
      entries = readdirSync(current).sort()
    } catch {
      return
    }
    // SvelteKit: +error.svelte wraps its own folder and everything below it.
    const error =
      router === 'sveltekit' &&
      (inheritedError || entries.some((e) => e === '+error.svelte' && isFile(join(current, e))))
    for (const e of entries) {
      const full = join(current, e)
      // Only the root pages/api holds API routes; deeper down "api" is an ordinary page name.
      if (router === 'next-pages' && current === dir && e.split('.')[0] === 'api') continue
      if (isRealDir(full)) {
        if (e === 'node_modules') continue
        const seg = segmentFor(e)
        if (seg === 'skip') continue
        // As with the App Router, a root +error.svelte is the catch-all boundary, so only `/`
        // gets the error todo from it.
        walk(full, seg === null ? segs : [...segs, seg], current === dir ? inheritedError : error)
        continue
      }
      if (!isFile(full)) continue
      if (router === 'sveltekit') {
        if (e === '+page.svelte') add(segs, error)
        continue
      }
      const match = PAGE_FILE[router].exec(e)
      if (!match) continue
      const stem = match[1] as string
      // Tests, type declarations and Next's 404/500/_app files are not pages.
      if (/\.(test|spec|d)$/.test(stem)) continue
      if (segs.length === 0 && stem === '404' && router !== 'nuxt') {
        notFound = true
        continue
      }
      if (segs.length === 0 && stem === '500') continue
      const seg = segmentFor(stem)
      if (seg === 'skip' || seg === null) continue
      add(seg === 'index' ? segs : [...segs, seg], false)
    }
  }
  walk(dir, [], false)
  const all = [...found].sort()
  const isDyn = (p: string): boolean => /\[/.test(p)
  return { static: all.filter((p) => !isDyn(p)), dynamic: all.filter(isDyn), special, notFound }
}

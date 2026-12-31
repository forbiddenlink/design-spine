import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Command } from 'commander'
import { detectFileRouter, ROUTER_LABEL, scanFileRoutes } from '../lib/file-routes.ts'
import { devServerPort } from '../lib/init.ts'
import { validateManifest } from '../lib/manifest.ts'
import {
  draftManifest,
  findAppDir,
  isManifestSafeRoute,
  type ScannedRoutes,
  scanRoutes,
  slugCollisions,
} from '../lib/routes.ts'
import { writeJson } from '../lib/runs.ts'
import { readSitemap } from '../lib/sitemap.ts'
import {
  readStoryIndex,
  renamedStories,
  SKIP_TAG,
  storybookManifest,
  storybookRoot,
} from '../lib/storybook.ts'
import { guard, hasDependency, packageScripts, root } from './shared.ts'

export function registerPlan(program: Command): void {
  program
    .command('plan')
    .description(
      'Scan file routes (Next.js app/ or pages/, SvelteKit, Astro, Nuxt), read a sitemap, or read a Storybook index, and write a draft design-spine.json',
    )
    .option('--app <dir>', 'Next.js app router directory (default: app or src/app)')
    .option('--sitemap <url>', 'read routes from a sitemap.xml URL instead of app/ (any framework)')
    .option('--storybook <url>', 'plan one tile per story from a running or hosted Storybook')
    .option(
      '--limit <n>',
      'with --sitemap or --storybook: keep at most this many routes or stories',
      '200',
    )
    .option('--out <file>', 'manifest path', 'design-spine.json')
    .option('--base <url>', 'base URL (default: http://localhost:3000, or the sitemap origin)')
    .option('--force', 'overwrite an existing manifest')
    .option('--all-states', 'add empty/loading/error/partial todo states to every route')
    .option(
      '--static-only',
      'leave out dynamic routes, which need params before they can be captured',
    )
    .action(guard(planAction))
}

export interface PlanOptions {
  app?: string
  sitemap?: string
  storybook?: string
  limit: string
  out: string
  base?: string
  force?: boolean
  allStates?: boolean
  staticOnly?: boolean
}

/**
 * One GET to the base URL so a typo or a dead deployment shows up at plan time, not after a
 * full capture. Plan still writes the manifest: a local dev server may simply not be running yet.
 */
export async function baseUrlProblem(
  base: string,
  get: (url: string) => Promise<{ status: number }> = (url) =>
    fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(5000) }),
): Promise<string | undefined> {
  try {
    const response = await get(base)
    if (response.status >= 400) return `${base} answered HTTP ${response.status}`
    return undefined
  } catch (e) {
    const cause = (e as { cause?: { code?: string } }).cause?.code
    return `${base} did not answer${cause ? ` (${cause})` : ''}`
  }
}

async function warnUnreachable(base: string): Promise<void> {
  const problem = await baseUrlProblem(base)
  if (problem)
    console.warn(
      `Warning: ${problem}. Start the app (or fix --base) before spine capture; the manifest was written anyway.`,
    )
}

/** The `--limit` count and `--out` path for a plan that reads routes from a URL. */
function limitAndOut(raw: PlanOptions): { limit: number; out: string } {
  const limit = Number(raw.limit)
  if (!Number.isInteger(limit) || limit < 1 || limit > 2000)
    throw new Error('--limit: expected an integer 1–2000')
  const out = resolve(root, raw.out)
  if (existsSync(out) && !raw.force)
    throw new Error(`${raw.out} exists. Pass --force to overwrite.`)
  return { limit, out }
}

async function planStorybook(raw: PlanOptions, target: string): Promise<void> {
  let url: URL
  try {
    url = new URL(target)
  } catch {
    throw new Error('--storybook: expected the Storybook URL, such as http://localhost:6006')
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error('--storybook: expected http or https')
  const { limit, out } = limitAndOut(raw)
  const base = storybookRoot(url)
  const index = await readStoryIndex(base, async (u) => {
    const response = await fetch(u, { signal: AbortSignal.timeout(15000) })
    return { status: response.status, json: () => response.json() as Promise<unknown> }
  })
  if (!index.ids.length) throw new Error('No stories found in the Storybook index.')
  const ids = index.ids.slice(0, limit)
  const manifest = storybookManifest(raw.base ?? base, ids)
  writeJson(out, manifest)
  const states = manifest.routes[0]?.states ?? []
  console.log(`Stories from Storybook (${ids.length}):`)
  for (const id of ids.slice(0, 10)) console.log(`  ${id}`)
  if (ids.length > 10) console.log(`  ... and ${ids.length - 10} more`)
  if (index.ids.length > ids.length)
    console.warn(
      `Kept the first ${ids.length} of ${index.ids.length} stories. Raise --limit to keep more.`,
    )
  const left = [
    index.docs && `${index.docs} docs pages`,
    index.tests && `${index.tests} component-test variants`,
    index.tagged && `${index.tagged} tagged ${SKIP_TAG}`,
  ].filter(Boolean)
  if (left.length) console.log(`Skipped ${left.join(', ')}.`)
  const renamed = renamedStories(ids, states)
  if (renamed.length)
    console.warn(
      `${renamed.length} stories share a tile filename with another story, so their state names carry a numeric suffix: ${renamed.slice(0, 5).join(', ')}.`,
    )
  console.log(
    `Wrote ${raw.out} with baseUrl ${manifest.baseUrl}: one state per story on ${manifest.routes[0]?.path}, each waiting for the story to render. Dark tiles use themes.method "media"; a story iframe only changes with the OS color scheme if a Storybook theme addon or global reads it.`,
  )
}

export async function planAction(raw: PlanOptions): Promise<void> {
  {
    if (raw.storybook) {
      if (raw.sitemap) throw new Error('Pass --storybook or --sitemap, not both.')
      return planStorybook(raw, raw.storybook)
    }
    if (raw.sitemap) {
      let sitemap: URL
      try {
        sitemap = new URL(raw.sitemap)
      } catch {
        throw new Error('--sitemap: expected a full URL such as https://example.com/sitemap.xml')
      }
      if (!/^https?:$/.test(sitemap.protocol)) throw new Error('--sitemap: expected http or https')
      const { limit, out } = limitAndOut(raw)
      const found = await readSitemap(sitemap.href, async (url) => {
        const response = await fetch(url, { signal: AbortSignal.timeout(15000) })
        if (!response.ok)
          throw new Error(`Sitemap request failed: HTTP ${response.status} for ${url}`)
        return response.text()
      })
      if (!found.paths.length) throw new Error('No routes on the sitemap host were found.')
      const paths = found.paths.slice(0, limit)
      const manifest = draftManifest(
        { static: paths, dynamic: [] },
        raw.base ?? sitemap.origin,
        raw.allStates,
      )
      // A sitemap says nothing about how the app stores its theme, so follow the OS setting.
      manifest.themes = { light: 'light', dark: 'dark', method: 'media' }
      writeJson(out, validateManifest(manifest))
      await warnUnreachable(manifest.baseUrl)
      console.log(`Routes from sitemap (${paths.length}):`)
      for (const path of paths) console.log(`  ${path}`)
      if (found.paths.length > paths.length)
        console.warn(
          `Kept the first ${paths.length} of ${found.paths.length} routes. Raise --limit to keep more.`,
        )
      if (found.skipped)
        console.warn(
          `Skipped ${found.skipped} sitemap entries on another host, with a query string, or with a path a manifest cannot hold.`,
        )
      for (const group of slugCollisions(paths))
        console.warn(
          `Slug collision: ${group.join(' and ')} produce the same tile filenames, so they cannot be captured together. Exclude one route or capture them separately with --routes.`,
        )
      console.log(
        `Wrote ${raw.out} with baseUrl ${manifest.baseUrl} and themes.method "media". Every route has the ideal state only; add empty, loading and error states by hand.`,
      )
      return
    }
    const explicitApp = raw.app ? resolve(root, raw.app) : undefined
    const appDir = findAppDir(root, explicitApp)
    if (explicitApp && !appDir) throw new Error(`--app: ${raw.app} is not a directory.`)
    // Nuxt 4 keeps its pages in app/pages/, so a detected framework wins over a bare app/ folder.
    const detected = explicitApp ? null : detectFileRouter(root)
    const useApp = appDir && (!detected || detected.router === 'next-pages')
    if (!useApp && !detected)
      throw new Error(
        'No file routes found: plan reads the Next.js app/ and pages/ routers, SvelteKit src/routes, Astro src/pages and Nuxt pages/. For any other framework, pass --sitemap <url> to read routes from a sitemap, or write design-spine.json by hand with baseUrl and routes (spine init writes a one-route starter). For an app router in another folder, pass --app <dir>.',
      )
    const sources: string[] = []
    let all: ScannedRoutes = { static: [], dynamic: [], special: {}, notFound: false }
    const merge = (next: ScannedRoutes): void => {
      all = {
        static: [...new Set([...all.static, ...next.static])].sort(),
        dynamic: [...new Set([...all.dynamic, ...next.dynamic])].sort(),
        special: { ...next.special, ...all.special },
        notFound: all.notFound || next.notFound,
      }
    }
    if (useApp && appDir) {
      merge(scanRoutes(appDir))
      sources.push('Next.js App Router')
    }
    // A Next.js app can serve app/ and pages/ routes side by side.
    if (detected) {
      merge(scanFileRoutes(detected))
      sources.push(ROUTER_LABEL[detected.router])
    }
    const isNext = useApp || detected?.router === 'next-pages'
    const o = {
      ...raw,
      base: raw.base ?? `http://localhost:${devServerPort(packageScripts())}`,
    }
    const unsafe = [...all.static, ...all.dynamic].filter((r) => !isManifestSafeRoute(r))
    const scanned = {
      ...all,
      static: all.static.filter(isManifestSafeRoute),
      dynamic: o.staticOnly ? [] : all.dynamic.filter(isManifestSafeRoute),
    }
    const leftOut = o.staticOnly ? all.dynamic.filter(isManifestSafeRoute).length : 0
    const out = resolve(root, o.out)
    if (existsSync(out) && !o.force) throw new Error(`${o.out} exists. Pass --force to overwrite.`)
    const manifest = draftManifest(scanned, o.base, o.allStates)
    if (!manifest.routes.length)
      throw new Error(
        `No routes to write, so ${o.out} was not changed.${leftOut ? ' --static-only left out every route. Run plan without it and fill in params.' : ''}`,
      )
    // localStorage "theme" is the next-themes default. Without next-themes there is no known
    // storage key, so follow the OS setting (#126: three of three demo apps needed media).
    const themeMethod = isNext && hasDependency('next-themes') ? 'localStorage' : 'media'
    if (themeMethod === 'media') manifest.themes = { light: 'light', dark: 'dark', method: 'media' }
    writeJson(out, manifest)
    console.log(`Read ${sources.join(' and ')} routes.`)
    console.log(`Static routes (${scanned.static.length}):`)
    for (const r of scanned.static) console.log(`  ${r}`)
    if (leftOut) console.log(`Left out ${leftOut} dynamic routes (--static-only).`)
    else {
      console.log(`Dynamic routes (${scanned.dynamic.length}), need params:`)
      for (const r of scanned.dynamic) console.log(`  ${r}`)
    }
    console.log(
      themeMethod === 'localStorage'
        ? 'Themes: next-themes found, so dark mode is set through localStorage key "theme".'
        : 'Themes: following the OS color scheme (themes.method "media").',
    )
    if (unsafe.length)
      console.warn(
        `Skipped ${unsafe.length} routes containing #, ? or a backslash, which a manifest cannot hold: ${unsafe.join(', ')}`,
      )
    for (const group of slugCollisions([...scanned.static, ...scanned.dynamic]))
      console.warn(
        `Slug collision: ${group.join(' and ')} produce the same tile filenames, so they cannot be captured together. Renaming states does not help; exclude one route (state "exclude") or capture them separately with --routes.`,
      )
    console.log(
      o.allStates
        ? `Wrote ${o.out}. Every route has empty/loading/error/partial states as todo:true; seed them, then drop the flag.`
        : `Wrote ${o.out}. Static routes have ideal only (plus loading/error where a loading or error file exists); dynamic routes need params and have todo states (--static-only leaves them out). Pass --all-states to add empty/loading/error/partial todo states to every route.`,
    )
    await warnUnreachable(manifest.baseUrl)
  }
}

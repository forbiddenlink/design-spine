import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Command } from 'commander'
import { chromium } from 'playwright'
import { loadManifest, planJobs } from '../lib/capture.ts'
import { validateManifest } from '../lib/manifest.ts'
import {
  buildNorms,
  compareToNorms,
  loadRefSet,
  measureUrl,
  type NormRow,
  type PageTokens,
  type RefSite,
  saveRefSet,
} from '../lib/refs.ts'
import { spineDir, writeJson } from '../lib/runs.ts'
import { guard, root } from './shared.ts'

const WIDTH = 1440
const HEIGHT = 900

export const defaultRefsDir = (): string =>
  resolve(process.env.SPINE_REFS_DIR ?? join(homedir(), '.design-spine', 'refs'))

const LABEL: Record<NormRow['metric'], string> = {
  headingPx: 'heading size',
  bodyPx: 'body size',
  scale: 'heading:body',
  sectionPadPx: 'section padding',
  containerPx: 'container width',
  radiusPx: 'corner radius',
}

const fmt = (n: number | null | undefined): string => (n == null ? '-' : String(n))

async function measureAll(urls: string[]): Promise<{ url: string; tokens: PageTokens }[]> {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } })
    const out: { url: string; tokens: PageTokens }[] = []
    for (const url of urls) {
      try {
        out.push({ url, tokens: await measureUrl(page, url) })
      } catch (e) {
        console.warn(`spine: could not measure ${url}: ${(e as Error).message.split('\n')[0]}`)
      }
    }
    return out
  } finally {
    await browser.close()
  }
}

/** One plain page load per route: the first state that needs no login, clicks or mocked data. */
function projectUrls(manifestPath: string): { route: string; url: string }[] {
  const manifest = validateManifest(loadManifest(resolve(root, manifestPath)), root)
  const seen = new Set<string>()
  const out: { route: string; url: string }[] = []
  for (const job of planJobs(manifest).jobs) {
    const s = job.state
    if (seen.has(job.route) || s.storageState || s.steps?.length || s.responses?.length) continue
    seen.add(job.route)
    out.push({ route: job.route, url: new URL(job.path, manifest.baseUrl).toString() })
  }
  return out
}

export function registerRefs(program: Command): void {
  const refs = program
    .command('refs')
    .description('Compare your pages against reference sites you pick, measured the same way')

  refs
    .command('add')
    .description('Measure reference sites and add them to a named set')
    .argument('<urls...>', 'reference pages to measure')
    .requiredOption('--set <name>', 'reference set name, for example calm-saas')
    .option('--refs-dir <dir>', 'reference sets directory (default: ~/.design-spine/refs)')
    .action(
      guard(async (urls: string[], o: { set: string; refsDir?: string }) => {
        for (const u of urls) {
          if (!/^https?:\/\//.test(u)) throw new Error(`Not an http(s) URL: ${u}`)
        }
        const measured = await measureAll(urls)
        if (!measured.length) throw new Error('No reference page could be measured.')
        const now = new Date().toISOString()
        const sites: RefSite[] = measured.map((m) => ({ ...m, measuredAt: now }))
        const path = saveRefSet(resolve(o.refsDir ?? defaultRefsDir()), o.set, sites)
        const total = loadRefSet(resolve(o.refsDir ?? defaultRefsDir()), o.set).sites.length
        console.log(
          `Measured ${measured.length} of ${urls.length}; set ${o.set} now has ${total} sites (${path}).`,
        )
      }),
    )

  refs
    .command('check')
    .description('Measure this project and show where each value sits against a reference set')
    .requiredOption('--set <name>', 'reference set to compare against')
    .option('--manifest <file>', 'manifest path', 'design-spine.json')
    .option('--refs-dir <dir>', 'reference sets directory (default: ~/.design-spine/refs)')
    .action(
      guard(async (o: { set: string; manifest: string; refsDir?: string }) => {
        const set = loadRefSet(resolve(o.refsDir ?? defaultRefsDir()), o.set)
        const norms = buildNorms(set.sites.map((s) => s.tokens))
        const targets = projectUrls(o.manifest)
        if (!targets.length) throw new Error('No plain page load to measure in this manifest.')
        const measured = await measureAll(targets.map((t) => t.url))
        const pages = measured.map((m) => ({
          route: targets.find((t) => t.url === m.url)?.route ?? m.url,
          tokens: m.tokens,
          rows: compareToNorms(m.tokens, norms),
        }))
        writeJson(join(spineDir(root), 'refs.json'), {
          set: o.set,
          references: set.sites.map((s) => s.url),
          checkedAt: new Date().toISOString(),
          norms,
          pages,
        })
        console.log(
          `Compared ${pages.length} page${pages.length === 1 ? '' : 's'} with ${set.sites.length} references in "${o.set}" at ${WIDTH}px.`,
        )
        console.log('Range = the middle half of the references (p25 to p75).\n')
        for (const p of pages) {
          console.log(p.route)
          for (const r of p.rows) {
            const range = r.norm ? `${fmt(r.norm.p25)}-${fmt(r.norm.p75)}` : '-'
            const mark = r.verdict === 'within' ? '' : `  ${r.verdict.toUpperCase()}`
            console.log(
              `  ${LABEL[r.metric].padEnd(16)} ${fmt(r.value).padStart(6)}   refs ${range.padEnd(11)}${mark}`,
            )
          }
          if (p.tokens.accents.length)
            console.log(`  accents          ${p.tokens.accents.join(' ')}`)
        }
        if (set.sites.length < 3) {
          console.log(
            `\nOnly ${set.sites.length} references: add at least 3 for a range worth judging.`,
          )
        }
      }),
    )

  refs
    .command('list')
    .description('List the sites in a reference set with their measured values')
    .requiredOption('--set <name>', 'reference set name')
    .option('--refs-dir <dir>', 'reference sets directory (default: ~/.design-spine/refs)')
    .action(
      guard((o: { set: string; refsDir?: string }) => {
        const set = loadRefSet(resolve(o.refsDir ?? defaultRefsDir()), o.set)
        for (const s of set.sites) {
          const t = s.tokens
          console.log(
            `${s.url}\n  heading ${fmt(t.headingPx)}  body ${fmt(t.bodyPx)}  pad ${fmt(t.sectionPadPx)}  container ${fmt(t.containerPx)}  radius ${fmt(t.radiusPx)}  ${t.accents.join(' ')}`,
          )
        }
      }),
    )
}

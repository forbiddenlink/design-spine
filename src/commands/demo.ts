import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Command } from 'commander'
import { runCapture } from '../lib/capture.ts'
import { demoManifest, startDemoSite } from '../lib/demo.ts'
import { validateManifest } from '../lib/manifest.ts'
import { flagReasons, isFlagged, runIdOf, writeJson } from '../lib/runs.ts'
import { startReviewServer } from '../lib/server.ts'
import type { RunRecord } from '../lib/types.ts'
import { guard, numberOption } from './shared.ts'

interface DemoOptions {
  dir?: string
  port: string
  review: boolean
}

const shellQuote = (s: string): string =>
  /^[\w./:@%+=-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`

function summarize(label: string, run: RunRecord): void {
  const flagged = run.tiles.filter(isFlagged)
  console.log(`${label}: run ${run.id}, ${run.tiles.length} tiles, ${flagged.length} flagged`)
  for (const t of flagged.slice(0, 6)) console.log(`  ${t.id}  ${flagReasons(t).join('; ')}`)
  if (flagged.length > 6) console.log(`  ${flagged.length - 6} more flagged tiles`)
}

export function registerDemo(program: Command): void {
  program
    .command('demo')
    .description('Try Design Spine on a bundled demo site: no app of your own needed')
    .option('--dir <path>', 'write the demo project here (default: a new temp directory)')
    .option('--port <n>', 'port for the review app', '4747')
    .option('--no-review', 'capture both versions, print the next steps, and exit')
    .action(guard(demoAction))
}

export async function demoAction(o: DemoOptions): Promise<void> {
  const port = numberOption(o.port, 'port', 0, 65535)
  const dir = o.dir
    ? resolve(o.dir)
    : realpathSync(mkdtempSync(join(tmpdir(), 'design-spine-demo-')))
  mkdirSync(dir, { recursive: true })

  const site = await startDemoSite()
  let review: { stop(force?: boolean): unknown } | undefined
  let stopped = false
  const cleanup = async (): Promise<void> => {
    if (stopped) return
    stopped = true
    review?.stop(true)
    await site.close()
  }
  // Ctrl+C or kill: stop both servers, then leave with the conventional signal exit code.
  const onSignal = (code: number) => () => void cleanup().finally(() => process.exit(code))
  process.on('SIGINT', onSignal(130))
  process.on('SIGTERM', onSignal(143))

  try {
    const manifest = demoManifest(site.url)
    writeJson(join(dir, 'design-spine.json'), manifest)
    console.log(`Demo project: ${dir}`)
    console.log(`Demo site: ${site.url} (served from this process, stopped when it exits)\n`)

    const capture = (): ReturnType<typeof runCapture> =>
      runCapture({
        root: dir,
        manifest: validateManifest(manifest, dir),
        baseUrl: site.url,
        concurrency: 4,
        log: () => {},
      })

    console.log('1/2 Capturing version 1 of the demo site...')
    const first = await capture()
    summarize('Version 1', first.run)

    site.setVariant('v2')
    console.log('\n2/2 The site gets a redesign. Capturing version 2...')
    const second = await capture()
    summarize('Version 2', second.run)

    const cd = `cd ${shellQuote(dir)}`
    const firstId = runIdOf(first.dir)
    console.log(`
Nothing has been approved. Design Spine never approves a baseline for you.
Version 1 is the run you approve; version 2 is the change you review against it.

Next steps:
  Review version 2 now (flagged screens first): the review app below opens on it.
  To see pixel changes, make version 1 the baseline the normal way:
    ${cd}
    spine review --run ${firstId}   # press a on each screen, or approve them all
    spine approve --run ${firstId}  # copy the approved screens into baselines
    spine diff                      # compares version 2 to those baselines (exit 1 on drift)
  Files are under ${join(dir, '.design-spine')}. Delete ${shellQuote(dir)} when done.`)

    // The site is no longer needed once both versions are captured.
    await site.close()
    if (!o.review) {
      await cleanup()
      return
    }
    const server = startReviewServer(second.dir, port)
    review = server
    console.log(`\nReviewing version 2 at http://localhost:${server.port}   (Ctrl+C to stop)`)
    await new Promise<void>(() => {})
  } catch (e) {
    await cleanup()
    throw e
  }
}

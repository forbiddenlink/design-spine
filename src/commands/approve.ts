import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Command } from 'commander'
import { baselineManifestPath, promoteBaselines, selectApproved } from '../lib/baselines.ts'
import {
  baselinesDir,
  loadBaselineManifest,
  loadReview,
  loadRun,
  resolveRunDir,
} from '../lib/runs.ts'
import type { BaselineEntry } from '../lib/types.ts'
import { guard, root } from './shared.ts'

export function registerApprove(program: Command): void {
  program
    .command('approve')
    .description('Copy approved tiles into baselines')
    .option('--run <id>', 'run id or path', 'latest')
    .option('--dry-run', 'list the tiles that would be promoted without writing')
    .action(
      guard((o: { run: string; dryRun?: boolean }) => {
        const dir = resolveRunDir(root, o.run)
        const run = loadRun(dir)
        const review = loadReview(dir)
        const bdir = baselinesDir(root)
        const manifest = loadBaselineManifest<BaselineEntry>(baselineManifestPath(root))
        const selected = selectApproved(dir, run, review)
        if (o.dryRun) {
          for (const { tile } of selected)
            console.log(
              `${existsSync(join(bdir, tile.file)) ? 'replace' : 'add'} ${tile.id} (${tile.file})`,
            )
          console.log(`Dry run: ${selected.length} tiles would be promoted into ${bdir}`)
          return
        }
        if (!selected.length) {
          console.log('No approved tiles in this run. Approve screens in `spine review` first.')
          return
        }
        const n = promoteBaselines(root, run, selected, manifest)
        console.log(`Approved ${n} tiles into ${bdir}`)
        warnIgnored(selected.map(({ tile }) => join(bdir, tile.file)))
      }),
    )
}

/** Baselines that git ignores never reach CI, which then sees every screen as new. */
function warnIgnored(files: string[]): void {
  const r = spawnSync('git', ['check-ignore', '--', ...files], { cwd: root, encoding: 'utf8' })
  // 0: some paths ignored. 1: none. Anything else: no git or not a repository, so nothing to say.
  if (r.status !== 0) return
  const n = r.stdout.split('\n').filter(Boolean).length
  console.warn(
    `Warning: ${n} baseline file${n === 1 ? ' is' : 's are'} ignored by git and will not be committed, so CI will treat ${n === 1 ? 'that screen' : 'those screens'} as new. Add this line to .gitignore after the rule that matches them:\n  !/.design-spine/baselines/*.png`,
  )
}

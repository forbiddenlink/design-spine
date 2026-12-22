import { appendFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Command } from 'commander'
import { DEFAULT_MAX_REGION_PIXELS } from '../lib/diff.ts'
import { diffRun } from '../lib/diff-run.ts'
import { groupReasons } from '../lib/gate.ts'
import { resolveRunDir, writeJson } from '../lib/runs.ts'
import { buildSummary } from '../lib/summary.ts'
import { guard, numberOption, root } from './shared.ts'

interface DiffOptions {
  run: string
  threshold: string
  pixelThreshold: string
  allowSubtle?: boolean
  strict?: boolean
  allowNew?: boolean
  maxRegion: string
  summary?: string
  reportArtifact?: string
  json?: boolean
}

export function registerDiff(program: Command): void {
  program
    .command('diff')
    .description('Compare a run to baselines; exit 1 when any tile exceeds the threshold')
    .option('--run <id>', 'run id or path', 'latest')
    .option('--threshold <ratio>', 'changed-pixel ratio', '0.002')
    .option(
      '--pixel-threshold <0-1>',
      'per-pixel color tolerance passed to pixelmatch; lower catches fainter changes',
      '0.1',
    )
    .option(
      '--max-region <pixels>',
      'also fail when one changed area holds more than this many changed pixels, whatever the page ratio; 0 turns it off',
      String(DEFAULT_MAX_REGION_PIXELS),
    )
    .option(
      '--allow-subtle',
      'report changes hidden by the per-pixel tolerance as "subtle" without failing',
    )
    .option(
      '--allow-new',
      'report a captured tile with no baseline as "new" without failing (the default fails it)',
    )
    // Missing baselines fail by default since 0.7; the flag stays so existing workflows keep running.
    .option('--require-baselines', 'default; kept for existing workflows')
    .option(
      '--strict',
      'also require complete coverage, human approval and compatible baseline provenance',
    )
    .option(
      '--json',
      'print one JSON object (policy, failed, gateReasons, rows with diffImage and box) instead of the table; warnings go to stderr',
    )
    .option('--summary <file>', 'append a GitHub-flavoured Markdown summary to this file')
    .option(
      '--report-artifact <name>',
      'artifact name the summary tells reviewers to download',
      'design-spine-report',
    )
    .action(
      guard(async (o: DiffOptions) => {
        const threshold = numberOption(o.threshold, 'threshold', 0, 1, false)
        const pixelThreshold = numberOption(o.pixelThreshold, 'pixel-threshold', 0, 1, false)
        const maxRegion = numberOption(o.maxRegion, 'max-region', 0, Number.MAX_SAFE_INTEGER)
        const maxRegionPixels = maxRegion || undefined
        const dir = resolveRunDir(root, o.run)
        const {
          rows,
          failedComparisons,
          policy,
          gateReasons: reasons,
          orphans,
        } = await diffRun({
          root,
          dir,
          threshold,
          pixelThreshold,
          allowSubtle: o.allowSubtle,
          strict: o.strict,
          allowNew: o.allowNew,
          maxRegionPixels,
        })
        const failed = failedComparisons + (reasons.length ? 1 : 0)
        if (o.json) {
          console.log(JSON.stringify({ policy, failed, gateReasons: reasons, rows }))
        } else {
          const w = Math.max(4, ...rows.map((r) => r.id.length))
          console.log(`${'tile'.padEnd(w)}  ${'result'.padEnd(12)}  ratio`)
          for (const r of rows) console.log(`${r.id.padEnd(w)}  ${r.result.padEnd(12)}  ${r.ratio}`)
          console.log(
            `\n${rows.length} tiles, ${failedComparisons} failed comparisons; threshold ${threshold}, max region ${maxRegion || 'off'}`,
          )
        }
        const subtle = rows.filter((r) => r.result === 'subtle').length
        if (subtle)
          console.warn(
            `${subtle} tiles changed below the per-pixel tolerance (${pixelThreshold}), such as a faint color shift. Inspect them in \`spine review\`.${o.allowSubtle ? ' --allow-subtle: not counted as failures.' : ' Pass --allow-subtle to report them without failing.'}`,
          )
        const fresh = rows.filter((r) => r.result === 'new').length
        if (fresh && !o.strict)
          console.warn(
            `${fresh} tiles have no baseline. Run \`spine approve\` after review. ${o.allowNew ? 'They do not fail the run (--allow-new).' : 'Pass --allow-new to report them without failing.'}`,
          )
        if (orphans.length && !o.strict)
          console.warn(
            `${orphans.length} approved baselines have no screen in this run (${orphans.slice(0, 5).join(', ')}${orphans.length > 5 ? ', ...' : ''}). A route or state was removed or renamed; --strict fails on this.`,
          )
        for (const line of groupReasons(reasons)) console.error(`gate: ${line}`)
        writeJson(join(dir, 'diff.json'), {
          threshold,
          pixelThreshold,
          maxRegionPixels: maxRegion,
          rows,
          policy,
          gateReasons: reasons,
          orphans,
        })
        if (o.summary)
          appendFileSync(
            resolve(root, o.summary),
            buildSummary({
              rows,
              threshold,
              maxRegionPixels,
              policy,
              gateReasons: reasons,
              failed,
              orphans,
              reportArtifact: o.reportArtifact,
            }),
          )
        process.exit(failed ? 1 : 0)
      }),
    )
}

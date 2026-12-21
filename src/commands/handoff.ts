import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import type { Command } from 'commander'
import {
  buildHandoff,
  cropAroundAnchor,
  postPrComment,
  renderHandoffMarkdown,
} from '../lib/handoff.ts'
import { containedPng, loadReview, loadRun, resolveRunDir } from '../lib/runs.ts'
import type { HandoffBrief } from '../lib/types.ts'
import { guard, numberOption, root } from './shared.ts'

interface HandoffOptions {
  run: string
  format: string
  includeFlagged?: boolean
  out?: string
  force?: boolean
  crop?: boolean
  pr?: string
}

/** Write one cropped PNG per tile with a fresh anchor; stale or missing anchors get no crop. */
function writeCrops(dir: string, brief: HandoffBrief, cropDir: string, force: boolean): void {
  for (const t of brief.tiles) {
    if (!t.anchor || t.anchor.stale || !t.screenshot) continue
    const source = containedPng(dir, basename(t.screenshot))
    if (!source) continue
    mkdirSync(cropDir, { recursive: true })
    const path = join(cropDir, `${t.id}.png`)
    try {
      writeFileSync(path, cropAroundAnchor(readFileSync(source), t.anchor), {
        flag: force ? 'w' : 'wx',
      })
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST')
        throw new Error(`Crop already exists at ${path}; choose a new --out path or pass --force.`)
      throw e
    }
    t.crop = path
  }
}

export function registerHandoff(program: Command): void {
  program
    .command('handoff')
    .description(
      'Turn rejected screens and their pinned notes into a fix brief for an agent, or a PR comment',
    )
    .option('--run <id>', 'run id or directory', 'latest')
    .option('--format <format>', 'md or json', 'md')
    .option('--include-flagged', 'also include pending screens with automatic findings')
    .option('--out <file>', 'write the brief here instead of stdout')
    .option('--force', 'overwrite an existing output file')
    .option('--crop', 'write a 400x300 PNG around each fresh pin next to the brief (needs --out)')
    .option('--pr <number>', 'post or update the Markdown brief as a comment on this pull request')
    .action(
      guard((o: HandoffOptions) => {
        if (o.format !== 'md' && o.format !== 'json')
          throw new Error('--format must be md or json.')
        if (o.crop && !o.out)
          throw new Error('--crop writes files next to the brief, so pass --out.')
        const pr = o.pr === undefined ? undefined : numberOption(o.pr, 'pr', 1)
        if (pr !== undefined && o.format === 'json')
          throw new Error('--pr posts the Markdown brief; drop --format json.')
        const dir = resolveRunDir(root, o.run)
        const brief = buildHandoff({
          root,
          dir,
          run: loadRun(dir),
          review: loadReview(dir),
          includeFlagged: o.includeFlagged,
        })
        const out = o.out ? resolve(root, o.out) : undefined
        if (o.crop && out)
          writeCrops(
            dir,
            brief,
            join(dirname(out), `${basename(out, extname(out))}-crops`),
            !!o.force,
          )
        const text =
          o.format === 'json' ? `${JSON.stringify(brief, null, 2)}\n` : renderHandoffMarkdown(brief)
        if (out) {
          try {
            // 'wx' fails on any existing path, including a dangling symlink.
            writeFileSync(out, text, { flag: o.force ? 'w' : 'wx' })
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'EEXIST')
              throw new Error('Output already exists; choose a new --out path or pass --force.')
            throw e
          }
          console.log(`Handoff saved to ${out}`)
        }
        if (pr !== undefined) {
          const result = postPrComment(pr, text)
          console.log(`${result === 'created' ? 'Posted' : 'Updated'} handoff comment on PR #${pr}`)
        } else if (!out) process.stdout.write(text)
      }),
    )
}

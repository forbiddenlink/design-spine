import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import type { Command } from 'commander'
import {
  type FleetHit,
  type FleetIndex,
  type FleetTile,
  fingerprintPng,
  loadEmbedder,
  loadFleet,
  nearestInFleet,
  saveFleetIndex,
} from '../lib/fleet.ts'
import { containedPng, loadRun, resolveRunDir, spineDir, writeJson } from '../lib/runs.ts'
import type { Tile } from '../lib/types.ts'
import { guard, root } from './shared.ts'

interface FleetOptions {
  project?: string
  run: string
  fleetDir?: string
}

export const defaultFleetDir = (): string =>
  resolve(process.env.SPINE_FLEET_DIR ?? join(homedir(), '.design-spine', 'fleet'))

/** Tiles worth comparing across projects: captured, widest viewport only. */
function fleetTiles(tiles: Tile[]): Tile[] {
  const ok = tiles.filter((t) => !t.error)
  const widest = Math.max(0, ...ok.map((t) => t.viewport))
  return ok.filter((t) => t.viewport === widest)
}

async function fingerprintRun(o: FleetOptions): Promise<{ runId: string; tiles: FleetTile[] }> {
  const dir = resolveRunDir(root, o.run)
  const run = loadRun(dir)
  const embed = await loadEmbedder()
  if (!embed) {
    console.warn(
      'spine: @huggingface/transformers is not installed, so fleet compares palette only and flags nothing. Install it next to spine to compare looks.',
    )
  }
  const tiles: FleetTile[] = []
  for (const t of fleetTiles(run.tiles)) {
    const path = containedPng(dir, t.file)
    if (!path) continue
    tiles.push({
      route: t.route,
      state: t.state,
      viewport: t.viewport,
      theme: t.theme,
      fingerprint: await fingerprintPng(readFileSync(path), embed),
    })
  }
  return { runId: run.id, tiles }
}

const pct = (n: number | null): string =>
  n === null ? '  -' : `${Math.round(n * 100)}%`.padStart(4)

export function registerFleet(program: Command): void {
  const fleet = program
    .command('fleet')
    .description('Compare this project against the other projects you have indexed')

  const common = (c: Command): Command =>
    c
      .option('--project <name>', 'project name in the fleet (default: folder name)')
      .option('--run <id>', 'run to read', 'latest')
      .option('--fleet-dir <dir>', 'fleet index directory (default: ~/.design-spine/fleet)')

  common(
    fleet.command('index').description('Add or replace this project in the fleet index'),
  ).action(
    guard(async (o: FleetOptions) => {
      const project = o.project ?? basename(root)
      const { runId, tiles } = await fingerprintRun(o)
      if (!tiles.length) throw new Error('No captured tiles to index in this run.')
      const index: FleetIndex = {
        version: 1,
        project,
        runId,
        indexedAt: new Date().toISOString(),
        tiles,
      }
      const path = saveFleetIndex(resolve(o.fleetDir ?? defaultFleetDir()), index)
      console.log(`Indexed ${tiles.length} tiles of ${project} (run ${runId}) into ${path}`)
    }),
  )

  common(fleet.command('check').description('Flag screens that look like another project'))
    .option('--strict', 'exit 1 when any screen is flagged')
    .option('--top <n>', 'closest matches to print', '5')
    .action(
      guard(async (o: FleetOptions & { strict?: boolean; top: string }) => {
        const project = o.project ?? basename(root)
        const others = loadFleet(resolve(o.fleetDir ?? defaultFleetDir())).filter(
          (f) => f.project !== project,
        )
        if (!others.length) {
          throw new Error(
            'The fleet index has no other projects. Run `spine fleet index` in them first.',
          )
        }
        const { runId, tiles } = await fingerprintRun(o)
        const rows: (FleetHit & { tile: string })[] = []
        for (const t of tiles) {
          const hit = nearestInFleet(t.fingerprint, others, { theme: t.theme })
          if (hit) rows.push({ ...hit, tile: `${t.route} ${t.state} ${t.theme}` })
        }
        rows.sort((a, b) => b.score - a.score)
        const flagged = rows.filter((r) => r.flagged)
        writeJson(join(spineDir(root), 'fleet.json'), {
          project,
          runId,
          checkedAt: new Date().toISOString(),
          compared: others.map((f) => f.project),
          matches: rows,
        })
        const top = Math.max(1, Number.parseInt(o.top, 10) || 5)
        console.log(`Compared ${tiles.length} screens with ${others.length} projects.`)
        console.log('look = layout and type (CLIP), palette = colors only\n')
        for (const r of (flagged.length ? flagged : rows).slice(0, flagged.length || top)) {
          console.log(
            `${r.flagged ? 'LOOKS LIKE' : 'closest   '}  look ${pct(r.look)}  palette ${pct(r.palette)}  ${r.tile}  ~  ${r.project} ${r.route} ${r.state}`,
          )
        }
        console.log(
          flagged.length
            ? `\n${flagged.length} screen${flagged.length === 1 ? '' : 's'} share a recipe with another project. Check them side by side before shipping.`
            : '\nNo screen shares a recipe with another project.',
        )
        if (flagged.length && o.strict) process.exitCode = 1
      }),
    )

  fleet
    .command('list')
    .description('List indexed projects')
    .option('--fleet-dir <dir>', 'fleet index directory (default: ~/.design-spine/fleet)')
    .action(
      guard((o: { fleetDir?: string }) => {
        const all = loadFleet(resolve(o.fleetDir ?? defaultFleetDir()))
        if (!all.length) return console.log('No projects indexed yet.')
        for (const f of all) {
          const model = f.tiles[0]?.fingerprint.model ?? 'palette only'
          console.log(
            `${f.project.padEnd(28)} ${String(f.tiles.length).padStart(4)} tiles  ${f.indexedAt.slice(0, 10)}  ${model}`,
          )
        }
      }),
    )
}

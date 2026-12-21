import { resolve } from 'node:path'
import type { Command } from 'commander'
import { previousReviewed } from '../lib/capture.ts'
import { mergeShards } from '../lib/shard.ts'
import { guard, root } from './shared.ts'

export function registerMerge(program: Command): void {
  program
    .command('merge')
    .description('Combine the runs from `spine capture --shard` into one run and make it latest')
    .argument('<runDirs...>', 'run directories, one per shard')
    .action(
      guard((dirs: string[]) => {
        // Read before merging: the merged run becomes latest.
        const carry = previousReviewed(root)
        const { run, dir } = mergeShards(
          root,
          dirs.map((d) => resolve(root, d)),
          carry,
        )
        console.log(
          `Merged ${dirs.length} shards into run ${run.id}: ${run.tiles.length} tiles -> ${dir}`,
        )
        console.log('Next: spine diff')
      }),
    )
}

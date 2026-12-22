#!/usr/bin/env bun
import { Command } from 'commander'
import { registerApprove } from './commands/approve.ts'
import { registerCapture } from './commands/capture.ts'
import { registerCritique } from './commands/critique.ts'
import { registerDemo } from './commands/demo.ts'
import { registerDiff } from './commands/diff.ts'
import { registerDoctor } from './commands/doctor.ts'
import { registerFleet } from './commands/fleet.ts'
import { registerHandoff } from './commands/handoff.ts'
import { registerImport } from './commands/import.ts'
import { registerInit } from './commands/init.ts'
import { registerLint } from './commands/lint.ts'
import { registerMcp } from './commands/mcp.ts'
import { registerMerge } from './commands/merge.ts'
import { registerMotion } from './commands/motion.ts'
import { registerPlan } from './commands/plan.ts'
import { registerPrune } from './commands/prune.ts'
import { registerRefs } from './commands/refs.ts'
import { registerReport } from './commands/report.ts'
import { registerReview } from './commands/review.ts'
import { registerStatus } from './commands/status.ts'

const program = new Command('spine')
  .description(
    'Screenshot every route, state, viewport and theme of a web app, review them, and fail CI when a screen drifts from its approved baseline',
  )
  .version('0.10.0')
  // Usage errors exit 2 so they never look like doctor's exit 1 (unfinished coverage).
  .exitOverride((err) => process.exit(err.exitCode === 0 ? 0 : 2))

// Workflow order, so --help reads as the path a first run takes; tools that stand alone follow.
registerInit(program)
registerPlan(program)
registerDoctor(program)
registerDemo(program)
registerCapture(program)
registerMerge(program)
registerReview(program)
registerApprove(program)
registerDiff(program)
registerReport(program)
registerHandoff(program)
registerCritique(program)
registerImport(program)
registerStatus(program)
registerPrune(program)
registerLint(program)
registerMotion(program)
registerRefs(program)
registerFleet(program)
registerMcp(program)

program.addHelpText(
  'after',
  `
Typical run:
  spine init            write design-spine.json, check it, capture screenshots
  spine review          approve or reject each screenshot at http://localhost:4747
  spine approve         save the approved screenshots as baselines
  spine diff            later: compare a new capture to the baselines (exit 1 on drift)

Routes: file routes are scanned automatically for Next.js (app/ and pages/),
SvelteKit, Astro and Nuxt. For other frameworks, init writes a one-route starter;
add routes by hand or read them with plan --sitemap <url>.`,
)

await program.parseAsync(process.argv)

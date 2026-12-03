export type PackageManager = 'pnpm' | 'bun' | 'yarn' | 'npm'

/** Package manager from the lockfiles present in a directory; npm when none is found. */
export function packageManagerFor(files: readonly string[]): PackageManager {
  if (files.includes('pnpm-lock.yaml')) return 'pnpm'
  if (files.includes('bun.lock') || files.includes('bun.lockb')) return 'bun'
  if (files.includes('yarn.lock')) return 'yarn'
  return 'npm'
}

/**
 * The shell command that starts the app: the `dev` script, else `start`, run with the package
 * manager the lockfile implies. Undefined when package.json has neither.
 */
export function detectStartCommand(
  scripts: Record<string, unknown> | undefined,
  files: readonly string[],
): string | undefined {
  const name = ['dev', 'start'].find((key) => typeof scripts?.[key] === 'string')
  return name ? `${packageManagerFor(files)} run ${name}` : undefined
}

/**
 * The port a dev script usually serves on, read from the tool it runs: Vite 5173, Astro 4321,
 * Angular 4200, otherwise 3000 (Next, Remix, CRA and most Node servers).
 */
export function devServerPort(scripts: Record<string, unknown> | undefined): number {
  const dev = String(scripts?.dev ?? scripts?.start ?? '')
  if (/\bvite\b/.test(dev)) return 5173
  if (/\bastro\b/.test(dev)) return 4321
  if (/\bng serve\b/.test(dev)) return 4200
  return 3000
}

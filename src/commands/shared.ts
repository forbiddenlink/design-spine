import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const root = resolve(process.env.SPINE_CWD ?? process.cwd())
export const fail = (msg: string): never => {
  console.error(`spine: ${msg}`)
  process.exit(2)
}
export function numberOption(
  value: string,
  name: string,
  min: number,
  max = Infinity,
  integer = true,
): number {
  const number = Number(value)
  if (
    !value.trim() ||
    !Number.isFinite(number) ||
    number < min ||
    number > max ||
    (integer && !Number.isInteger(number))
  ) {
    throw new Error(
      `--${name} must be ${integer ? 'an integer' : 'a number'} between ${min} and ${max === Infinity ? 'a finite maximum' : max}.`,
    )
  }
  return number
}

export const guard =
  <A extends unknown[]>(fn: (...a: A) => Promise<void> | void) =>
  async (...a: A): Promise<void> => {
    try {
      await fn(...a)
    } catch (e) {
      // SPINE_DEBUG=1 shows where an error came from; users see only the message.
      if (process.env.SPINE_DEBUG && e instanceof Error && e.stack) console.error(e.stack)
      fail((e as Error).message)
    }
  }

/** The `scripts` of the project's package.json, or undefined when it is missing or unreadable. */
function packageJson(): Record<string, unknown> | undefined {
  const file = join(root, 'package.json')
  if (!existsSync(file)) return undefined
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

export function packageScripts(): Record<string, unknown> | undefined {
  return packageJson()?.scripts as Record<string, unknown> | undefined
}

/** True when package.json lists the dependency in dependencies or devDependencies. */
export function hasDependency(name: string): boolean {
  const pkg = packageJson()
  return [pkg?.dependencies, pkg?.devDependencies].some(
    (deps) => typeof deps === 'object' && deps !== null && name in deps,
  )
}

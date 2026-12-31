import { validateManifest } from './manifest.ts'
import { tileId } from './names.ts'
import { draftManifest } from './routes.ts'
import type { Manifest, StateDef } from './types.ts'

/** Every story renders in this one document, so a story is a state of one route. */
export const STORYBOOK_ROUTE = '/iframe.html'
/** Opts a story out of capture. Storybook keeps this tag in the index for every story that has it. */
export const SKIP_TAG = 'skip-design-spine'
// Storybook 7+ renders into #storybook-root, 6 into #root. A child means the story rendered.
// Visible children only: a story may render a <style> or hidden input first.
const READY = '#storybook-root > *:visible, #root > *:visible'

interface IndexEntry {
  id?: unknown
  type?: unknown
  subtype?: unknown
  tags?: unknown
}

export interface StoryIndex {
  /** Story ids in index order. */
  ids: string[]
  docs: number
  tests: number
  tagged: number
}

/**
 * Read the story ids from Storybook's `index.json` (`entries`, v4 and v5) or the older
 * `stories.json` (`stories`, v3). Docs pages, component-test variants of a story and stories
 * tagged `skip-design-spine` are counted, not planned.
 */
export function parseStoryIndex(json: unknown): StoryIndex {
  const root = json as { entries?: unknown; stories?: unknown } | null
  const table = root?.entries ?? root?.stories
  if (!table || typeof table !== 'object' || Array.isArray(table))
    throw new Error('Not a Storybook index: expected an "entries" object (index.json).')
  const index: StoryIndex = { ids: [], docs: 0, tests: 0, tagged: 0 }
  for (const [key, raw] of Object.entries(table as Record<string, IndexEntry>)) {
    const entry = raw ?? {}
    const id = typeof entry.id === 'string' ? entry.id : key
    if (entry.type === 'docs') index.docs++
    else if (entry.subtype === 'test') index.tests++
    else if (Array.isArray(entry.tags) && entry.tags.includes(SKIP_TAG)) index.tagged++
    else index.ids.push(id)
  }
  return index
}

/** The Storybook root URL without a trailing slash or any query. */
export function storybookRoot(url: URL): string {
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

/** `index.json`, falling back to `stories.json` only when a pre-7 Storybook answers 404. */
export async function readStoryIndex(
  root: string,
  fetchJson: (url: string) => Promise<{ status: number; json: () => Promise<unknown> }>,
): Promise<StoryIndex> {
  let res = await fetchJson(`${root}/index.json`)
  if (res.status === 404) res = await fetchJson(`${root}/stories.json`)
  if (res.status === 404)
    throw new Error(`No index.json or stories.json at ${root}. Is that the Storybook root URL?`)
  if (res.status >= 400) throw new Error(`Storybook index request failed: HTTP ${res.status}`)
  return parseStoryIndex(await res.json())
}

/**
 * One state per story on `/iframe.html`: the story id travels in the state's `query`, which a
 * route path cannot hold. Names that would share a tile filename get a numeric suffix.
 */
export function storybookStates(ids: string[]): StateDef[] {
  const taken = new Set<string>()
  return ids.map((id) => {
    let name = id
    for (let n = 2; taken.has(tileId(STORYBOOK_ROUTE, name, 0, 'light').toLowerCase()); n++)
      name = `${id}-${n}`
    taken.add(tileId(STORYBOOK_ROUTE, name, 0, 'light').toLowerCase())
    return {
      name,
      query: `id=${encodeURIComponent(id)}&viewMode=story`,
      ready: { selector: READY },
    }
  })
}

/** Story ids whose state name differs from the id because another story shared its filename. */
export function renamedStories(ids: string[], states: StateDef[]): string[] {
  return ids.filter((id, i) => states[i]?.name !== id)
}

export function storybookManifest(root: string, ids: string[]): Manifest {
  const manifest = draftManifest({ static: [STORYBOOK_ROUTE], dynamic: [] }, root)
  // Story iframes read no app-specific key, so follow the OS setting.
  manifest.themes = { light: 'light', dark: 'dark', method: 'media' }
  manifest.routes = [{ path: STORYBOOK_ROUTE, states: storybookStates(ids) }]
  return validateManifest(manifest)
}

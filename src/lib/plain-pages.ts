import { planJobs } from './capture.ts'
import type { Manifest } from './types.ts'

/**
 * One plain page load per route: the first planned state that needs no login, clicks or mocked
 * data, at the URL a browser can open directly. Used by passes that measure a page as a visitor
 * first sees it (refs, motion) rather than replaying a capture state.
 */
export function plainPages(manifest: Manifest): { route: string; url: string }[] {
  const seen = new Set<string>()
  const out: { route: string; url: string }[] = []
  for (const job of planJobs(manifest).jobs) {
    const s = job.state
    if (seen.has(job.route) || s.storageState || s.steps?.length || s.responses?.length) continue
    seen.add(job.route)
    out.push({ route: job.route, url: new URL(job.path, manifest.baseUrl).toString() })
  }
  return out
}

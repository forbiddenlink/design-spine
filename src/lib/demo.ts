import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_THEMES, DEFAULT_VIEWPORTS } from './manifest.ts'

/** The bundled demo site: three pages and one stylesheet per variant, no network needed. */
export const DEMO_SITE_DIR = fileURLToPath(new URL('../demo/site/', import.meta.url))

export type DemoVariant = 'v1' | 'v2'

/** Only these URLs are served, so no request can reach any other file. */
const PAGES: Record<string, string> = {
  '/': 'index.html',
  '/pricing': 'pricing.html',
  '/about': 'about.html',
}

export interface DemoSite {
  /** Origin the site answers on, such as http://127.0.0.1:51234. */
  url: string
  port: number
  /** Switch which stylesheet the pages get; takes effect on the next request. */
  setVariant(variant: DemoVariant): void
  close(): Promise<void>
}

/** Serve the demo site on a free loopback port. Port 0 asks the OS for one nobody is using. */
export function startDemoSite(siteDir = DEMO_SITE_DIR): Promise<DemoSite> {
  let variant: DemoVariant = 'v1'
  const server: Server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname
    const file = path === '/style.css' ? `${variant}.css` : PAGES[path]
    if (req.method !== 'GET' || !file) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found')
      return
    }
    try {
      const body = readFileSync(join(siteDir, file))
      res
        .writeHead(200, {
          'content-type': file.endsWith('.css')
            ? 'text/css; charset=utf-8'
            : 'text/html; charset=utf-8',
          'cache-control': 'no-store',
        })
        .end(body)
    } catch {
      res.writeHead(500, { 'content-type': 'text/plain' }).end('demo site file missing')
    }
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      resolve({
        url: `http://127.0.0.1:${port}`,
        port,
        setVariant: (v) => {
          variant = v
        },
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done())
            // Keep-alive sockets from the browser would otherwise hold close() open.
            server.closeAllConnections()
          }),
      })
    })
  })
}

/** The manifest `spine capture` reads for the demo site. */
export function demoManifest(baseUrl: string): Record<string, unknown> {
  return {
    baseUrl,
    viewports: [...DEFAULT_VIEWPORTS],
    themes: { ...DEFAULT_THEMES },
    routes: ['/', '/pricing', '/about'].map((path) => ({ path, states: [{ name: 'ideal' }] })),
  }
}

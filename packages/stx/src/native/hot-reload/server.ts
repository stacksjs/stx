import { watch, type FSWatcher } from 'node:fs'
import { resolve } from 'node:path'
import { compileNativeBundle, type CompileNativeBundleOptions } from '../compiler/bundle'

export interface NativeHotReloadServerOptions {
  port?: number
  host?: string
  watchDirs: string[]
  bundle: CompileNativeBundleOptions
  onRebuild?: (info: { changedFile: string; durationMs: number; diagnostics: number }) => void
  onError?: (error: Error) => void
}

export interface NativeHotReloadServerHandle {
  url: string
  port: number
  stop: () => void
  broadcastReload: (changedFiles: string[]) => Promise<void>
}

/**
 * Bun WebSocket hot-reload server for Craft macOS & tvOS native development.
 * Watches `.stx` and `.ts` files, recompiles the native bundle, and pushes
 * `HOT_RELOAD` messages to connected native clients.
 */
export function startNativeHotReloadServer(options: NativeHotReloadServerOptions): NativeHotReloadServerHandle {
  const port = options.port ?? 8081
  const host = options.host ?? '0.0.0.0'
  const clients = new Set<{ send: (data: string) => void }>()
  const watchers: FSWatcher[] = []
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  const pendingFiles = new Set<string>()

  const server = Bun.serve({
    port,
    hostname: host,
    fetch(req, srv) {
      if (srv.upgrade(req)) return undefined
      return new Response('STX Native Hot Reload Server', { status: 200 })
    },
    websocket: {
      open(ws) {
        clients.add(ws)
      },
      close(ws) {
        clients.delete(ws)
      },
      message() {},
    },
  })

  const broadcastReload = async (changedFiles: string[]) => {
    const start = performance.now()
    try {
      const result = await compileNativeBundle(options.bundle)
      const payload = JSON.stringify({
        type: 'HOT_RELOAD',
        payload: {
          changedFiles,
          preserveState: true,
          code: result.code,
          routes: result.routes,
        },
      })
      for (const client of clients) {
        try { client.send(payload) }
        catch {}
      }
      options.onRebuild?.({
        changedFile: changedFiles[0] ?? '',
        durationMs: Math.round(performance.now() - start),
        diagnostics: result.diagnostics.length,
      })
    }
    catch (err) {
      const error = err instanceof Error ? err : new Error(String(err))
      const payload = JSON.stringify({
        type: 'ERROR',
        payload: { error: error.message },
      })
      for (const client of clients) {
        try { client.send(payload) }
        catch {}
      }
      options.onError?.(error)
    }
  }

  for (const dir of options.watchDirs) {
    const absDir = resolve(dir)
    const watcher = watch(absDir, { recursive: true }, (_event, filename) => {
      if (!filename || !/\.(?:stx|ts|css)$/.test(filename)) return
      pendingFiles.add(filename)
      if (debounceTimer) clearTimeout(debounceTimer)
      debounceTimer = setTimeout(() => {
        const files = [...pendingFiles]
        pendingFiles.clear()
        void broadcastReload(files)
      }, 80)
    })
    watchers.push(watcher)
  }

  return {
    url: `ws://127.0.0.1:${server.port}`,
    port: server.port ?? port,
    broadcastReload,
    stop: () => {
      if (debounceTimer) clearTimeout(debounceTimer)
      for (const w of watchers) w.close()
      server.stop(true)
    },
  }
}

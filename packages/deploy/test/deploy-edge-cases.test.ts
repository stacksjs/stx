import { afterEach, describe, expect, it, mock } from 'bun:test'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import vm from 'node:vm'
import {
  bunServerAdapter,
  cloudAdapter,
  defineAdapter,
  detectRuntime,
  isEdgeRuntime,
  staticAdapter,
} from '../src/index'

const tempDirs: string[] = []

function makeTempDir(prefix = 'stx-deploy-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

// Helper to save/restore specific process.env keys around a test body
async function withEnv(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<void> | void,
): Promise<void> {
  const saved: Record<string, string | undefined> = {}
  for (const key of Object.keys(overrides)) {
    saved[key] = process.env[key]
    const val = overrides[key]
    if (val === undefined)
      delete process.env[key]
    else
      process.env[key] = val
  }
  try {
    await fn()
  }
  finally {
    for (const key of Object.keys(overrides)) {
      const prev = saved[key]
      if (prev === undefined)
        delete process.env[key]
      else
        process.env[key] = prev
    }
  }
}

describe('bunServerAdapter edge cases', () => {
  it('uses default port 3000, hostname 0.0.0.0, no TLS, and no compression header', async () => {
    const outDir = makeTempDir()
    const adapter = bunServerAdapter()
    const result = await adapter.build({ entry: 'index.html', outDir, production: true })

    expect(result.outputDir).toBe(outDir)
    expect(result.entrypoint).toBe(join(outDir, 'server.ts'))
    expect(result.files).toEqual(['server.ts'])

    const script = readFileSync(result.entrypoint!, 'utf8')
    expect(script).toContain('port: 3000,')
    expect(script).toContain("hostname: '0.0.0.0',")
    expect(script).not.toContain('tls:')
    expect(script).not.toContain('Content-Encoding')
    expect(script).toContain("console.log('Server running at http://0.0.0.0:3000')")

    const transpiler = new Bun.Transpiler({ loader: 'ts' })
    expect(() => transpiler.transformSync(script)).not.toThrow()
  })

  it('supports custom port (including 0), hostname, tls, and compression and emits valid TypeScript', async () => {
    const outDir = makeTempDir()
    const adapter = bunServerAdapter({
      port: 0,
      hostname: '127.0.0.1',
      compression: true,
      tls: { cert: '/etc/ssl/cert.pem', key: '/etc/ssl/key.pem' },
    })

    const result = await adapter.build({ entry: ['a.html', 'b.html'], outDir, production: false })
    const script = readFileSync(result.entrypoint!, 'utf8')

    expect(script).toContain('port: 0,')
    expect(script).toContain("hostname: '127.0.0.1',")
    expect(script).toContain("tls: { cert: Bun.file('/etc/ssl/cert.pem'), key: Bun.file('/etc/ssl/key.pem') },")
    expect(script).toContain("console.log('Server running at https://127.0.0.1:0')")
    expect(script).toContain("headers.set('Content-Encoding', 'identity')")
    expect(script).toContain('Cache-Control')
    expect(script).toContain('image/webp')
    expect(script).toContain('image/avif')

    const transpiler = new Bun.Transpiler({ loader: 'ts' })
    expect(() => transpiler.transformSync(script)).not.toThrow()
  })

  it('creates missing nested outDir and recursively collects files across nested directories', async () => {
    const base = makeTempDir()
    const outDir = join(base, 'nested', 'dist')
    mkdirSync(join(outDir, 'assets', 'js'), { recursive: true })
    mkdirSync(join(outDir, 'blog', 'post'), { recursive: true })
    writeFileSync(join(outDir, 'index.html'), '<h1>Home</h1>')
    writeFileSync(join(outDir, 'assets', 'js', 'app.js'), 'console.log(1)')
    writeFileSync(join(outDir, 'blog', 'post', 'index.html'), '<h1>Post</h1>')

    const adapter = bunServerAdapter({ port: 4100, compression: false })
    const result = await adapter.build({ entry: 'index.html', outDir, production: true })

    expect(result.files.sort()).toEqual([
      join('assets', 'js', 'app.js'),
      join('blog', 'post', 'index.html'),
      'index.html',
      'server.ts',
    ].sort())

    const script = readFileSync(result.entrypoint!, 'utf8')
    expect(script).not.toContain('Content-Encoding')
    const transpiler = new Bun.Transpiler({ loader: 'ts' })
    expect(() => transpiler.transformSync(script)).not.toThrow()
  })
})

describe('staticAdapter edge cases', () => {
  it('copies index.html to fallback when index.html exists and fallback does not exist', async () => {
    const outDir = makeTempDir()
    writeFileSync(join(outDir, 'index.html'), '<h1>SPA Entry</h1>')

    const adapter = staticAdapter({ fallback: '200.html' })
    const result = await adapter.build({ entry: 'index.html', outDir, production: true })

    expect(existsSync(join(outDir, '200.html'))).toBe(true)
    expect(readFileSync(join(outDir, '200.html'), 'utf8')).toBe('<h1>SPA Entry</h1>')
    expect(result.files.sort()).toEqual(['200.html', 'index.html'])
  })

  it('does not create fallback or throw when index.html is missing', async () => {
    const outDir = makeTempDir()
    writeFileSync(join(outDir, 'about.html'), '<h1>About</h1>')

    const adapter = staticAdapter({ fallback: '200.html' })
    const result = await adapter.build({ entry: 'about.html', outDir, production: true })

    expect(existsSync(join(outDir, '200.html'))).toBe(false)
    expect(result.files).toEqual(['about.html'])
  })

  it('does not overwrite an existing fallback file', async () => {
    const outDir = makeTempDir()
    writeFileSync(join(outDir, 'index.html'), '<h1>Index</h1>')
    writeFileSync(join(outDir, '404.html'), '<h1>Custom 404</h1>')

    const adapter = staticAdapter({ fallback: '404.html' })
    const result = await adapter.build({ entry: 'index.html', outDir, production: true })

    expect(readFileSync(join(outDir, '404.html'), 'utf8')).toBe('<h1>Custom 404</h1>')
    expect(result.files.sort()).toEqual(['404.html', 'index.html'])
  })

  it('creates missing nested outDir and collects nested files recursively', async () => {
    const base = makeTempDir()
    const outDir = join(base, 'a', 'b', 'static')

    const adapter = staticAdapter()
    const emptyResult = await adapter.build({ entry: 'index.html', outDir, production: true })
    expect(existsSync(outDir)).toBe(true)
    expect(emptyResult.files).toEqual([])

    mkdirSync(join(outDir, 'sub', 'deep'), { recursive: true })
    writeFileSync(join(outDir, 'sub', 'deep', 'page.html'), '<p>deep</p>')
    const populated = await adapter.build({ entry: 'index.html', outDir, production: true })
    expect(populated.files).toEqual([join('sub', 'deep', 'page.html')])
  })

  it('generateConfig writes _redirects with fallback and does nothing without fallback', async () => {
    const dirWith = makeTempDir()
    const adapterWith = staticAdapter({ fallback: '200.html' })
    await adapterWith.generateConfig!(dirWith)
    expect(readFileSync(join(dirWith, '_redirects'), 'utf8')).toBe('/* /200.html 200\n')

    const dirWithout = makeTempDir()
    const adapterWithout = staticAdapter()
    await adapterWithout.generateConfig!(dirWithout)
    expect(existsSync(join(dirWithout, '_redirects'))).toBe(false)
  })
})

describe('cloudAdapter edge cases', () => {
  it('build creates missing outDir and collects nested files without entrypoint', async () => {
    const base = makeTempDir()
    const outDir = join(base, 'cloud-out')
    mkdirSync(join(outDir, 'assets'), { recursive: true })
    writeFileSync(join(outDir, 'index.html'), '<h1>Hi</h1>')
    writeFileSync(join(outDir, 'assets', 'app.css'), 'body{}')

    const adapter = cloudAdapter({ siteName: 'my-site' })
    const res = await adapter.build({ entry: 'index.html', outDir, production: true })

    expect(res.outputDir).toBe(outDir)
    expect(res.entrypoint).toBeUndefined()
    expect(res.files.sort()).toEqual([join('assets', 'app.css'), 'index.html'].sort())
  })

  it('deploy() catches missing @stacksjs/ts-cloud dependency and reports failure with logs and duration', () => {
    const outDir = makeTempDir()
    // The workspace installs this optional dependency. Exercise the published
    // adapter's missing-dependency path from a standalone consumer instead.
    expect(() => Bun.resolveSync('@stacksjs/ts-cloud', outDir)).toThrow()
    copyFileSync(new URL('../src/adapters/cloud.ts', import.meta.url), join(outDir, 'cloud.ts'))
    const child = Bun.spawnSync([process.execPath, '--no-install', '--eval', `
      import { cloudAdapter } from './cloud.ts'
      const adapter = cloudAdapter({ siteName: 'missing-dep-site' })
      console.log(JSON.stringify(await adapter.deploy({ outputDir: '.', production: true })))
    `], { cwd: outDir, stdout: 'pipe', stderr: 'pipe' })
    expect(child.exitCode).toBe(0)
    const result = JSON.parse(child.stdout.toString())

    expect(result.success).toBe(false)
    expect(result.duration).toBeGreaterThanOrEqual(0)
    expect(result.logs).toEqual([expect.stringMatching(/^Deploy failed: .*@stacksjs\/ts-cloud/)])
  })

  describe('with mocked @stacksjs/ts-cloud', () => {
    interface MockCloudHandlers {
      deployStaticSiteWithExternalDnsFull?: ((cfg: Record<string, unknown>) => Promise<Record<string, unknown>>) | undefined
      deployStaticSiteFull?: ((cfg: Record<string, unknown>) => Promise<Record<string, unknown>>) | undefined
      deployStaticSite?: ((cfg: Record<string, unknown>) => Promise<Record<string, unknown>>) | undefined
    }

    const setMockCloud = (exportsObj: MockCloudHandlers) => {
      mock.module('@stacksjs/ts-cloud', () => ({
        deployStaticSiteWithExternalDnsFull: exportsObj.deployStaticSiteWithExternalDnsFull,
        deployStaticSiteFull: exportsObj.deployStaticSiteFull,
        deployStaticSite: exportsObj.deployStaticSite,
      }))
    }

    it('validates porkbun credentials via explicit config and env var fallbacks (PORKBUN_API_KEY, PORKBUN_SECRET_KEY, PORKBUN_SECRET_API_KEY)', async () => {
      const outDir = makeTempDir()
      const captured: Record<string, unknown>[] = []
      setMockCloud({
        deployStaticSiteWithExternalDnsFull: async (cfg) => {
          captured.push(cfg)
          return { success: true, domain: 'docs.example.com', stackId: 'stk-1' }
        },
      })

      // Missing credentials altogether -> fails
      await withEnv(
        { PORKBUN_API_KEY: undefined, PORKBUN_SECRET_KEY: undefined, PORKBUN_SECRET_API_KEY: undefined },
        async () => {
          const adapter = cloudAdapter({
            siteName: 'docs',
            domain: 'docs.example.com',
            dnsProvider: { provider: 'porkbun' },
          })
          const res = await adapter.deploy!({ outputDir: outDir, production: true })
          expect(res.success).toBe(false)
          expect(res.logs.some(l => l.includes('Porkbun API credentials not found'))).toBe(true)
        },
      )

      // Partial credentials (only apiKey) -> fails
      await withEnv(
        { PORKBUN_API_KEY: 'pk1', PORKBUN_SECRET_KEY: undefined, PORKBUN_SECRET_API_KEY: undefined },
        async () => {
          const adapter = cloudAdapter({
            siteName: 'docs',
            domain: 'docs.example.com',
            dnsProvider: { provider: 'porkbun' },
          })
          const res = await adapter.deploy!({ outputDir: outDir, production: true })
          expect(res.success).toBe(false)
          expect(res.logs.some(l => l.includes('Porkbun API credentials not found'))).toBe(true)
        },
      )

      // Fallback to PORKBUN_SECRET_API_KEY when PORKBUN_SECRET_KEY is unset
      await withEnv(
        { PORKBUN_API_KEY: 'pk-env', PORKBUN_SECRET_KEY: undefined, PORKBUN_SECRET_API_KEY: 'sk-alt' },
        async () => {
          const adapter = cloudAdapter({
            siteName: 'docs',
            domain: 'docs.example.com',
            dnsProvider: { provider: 'porkbun' },
          })
          const res = await adapter.deploy!({ outputDir: outDir, production: true })
          expect(res.success).toBe(true)
          expect(res.url).toBe('https://docs.example.com')
          expect(res.deployId).toBe('stk-1')
          expect(res.logs.some(l => l.includes('with porkbun DNS'))).toBe(true)
          expect(captured.at(-1)?.dnsProvider).toEqual({
            provider: 'porkbun',
            apiKey: 'pk-env',
            secretKey: 'sk-alt',
          })
        },
      )

      // PORKBUN_SECRET_KEY takes precedence over PORKBUN_SECRET_API_KEY
      await withEnv(
        { PORKBUN_API_KEY: 'pk-env', PORKBUN_SECRET_KEY: 'sk-primary', PORKBUN_SECRET_API_KEY: 'sk-alt' },
        async () => {
          const adapter = cloudAdapter({
            siteName: 'docs',
            domain: 'docs.example.com',
            dnsProvider: { provider: 'porkbun' },
          })
          const res = await adapter.deploy!({ outputDir: outDir, production: true })
          expect(res.success).toBe(true)
          expect(captured.at(-1)?.dnsProvider).toEqual({
            provider: 'porkbun',
            apiKey: 'pk-env',
            secretKey: 'sk-primary',
          })
        },
      )

      // Explicit config overrides env vars
      await withEnv(
        { PORKBUN_API_KEY: 'pk-env', PORKBUN_SECRET_KEY: 'sk-env' },
        async () => {
          const adapter = cloudAdapter({
            siteName: 'docs',
            domain: 'docs.example.com',
            dnsProvider: { provider: 'porkbun', apiKey: 'pk-explicit', secretKey: 'sk-explicit' },
          })
          const res = await adapter.deploy!({ outputDir: outDir, production: true })
          expect(res.success).toBe(true)
          expect(captured.at(-1)?.dnsProvider).toEqual({
            provider: 'porkbun',
            apiKey: 'pk-explicit',
            secretKey: 'sk-explicit',
          })
        },
      )
    })

    it('validates godaddy credentials via explicit config and env var fallbacks (GODADDY_API_KEY, GODADDY_API_SECRET, GODADDY_ENVIRONMENT)', async () => {
      const outDir = makeTempDir()
      const captured: Record<string, unknown>[] = []
      setMockCloud({
        deployStaticSiteWithExternalDnsFull: async (cfg) => {
          captured.push(cfg)
          return { success: true, distributionDomain: 'd123.cloudfront.net' }
        },
      })

      // Missing credentials -> fails
      await withEnv(
        { GODADDY_API_KEY: undefined, GODADDY_API_SECRET: undefined, GODADDY_ENVIRONMENT: undefined },
        async () => {
          const adapter = cloudAdapter({
            siteName: 'gd-site',
            domain: 'gd.example.com',
            dnsProvider: { provider: 'godaddy' },
          })
          const res = await adapter.deploy!({ outputDir: outDir, production: true })
          expect(res.success).toBe(false)
          expect(res.logs.some(l => l.includes('GoDaddy API credentials not found'))).toBe(true)
        },
      )

      // Env var fallbacks
      await withEnv(
        { GODADDY_API_KEY: 'gd-key', GODADDY_API_SECRET: 'gd-sec', GODADDY_ENVIRONMENT: 'ote' },
        async () => {
          const adapter = cloudAdapter({
            siteName: 'gd-site',
            domain: 'gd.example.com',
            dnsProvider: { provider: 'godaddy' },
          })
          const res = await adapter.deploy!({ outputDir: outDir, production: true })
          expect(res.success).toBe(true)
          expect(res.url).toBe('https://d123.cloudfront.net')
          expect(captured.at(-1)?.dnsProvider).toEqual({
            provider: 'godaddy',
            apiKey: 'gd-key',
            apiSecret: 'gd-sec',
            environment: 'ote',
          })
        },
      )

      // Explicit config overrides env vars
      await withEnv(
        { GODADDY_API_KEY: 'gd-key', GODADDY_API_SECRET: 'gd-sec', GODADDY_ENVIRONMENT: 'ote' },
        async () => {
          const adapter = cloudAdapter({
            siteName: 'gd-site',
            domain: 'gd.example.com',
            dnsProvider: { provider: 'godaddy', apiKey: 'exp-k', secretKey: 'exp-s', environment: 'production' },
          })
          const res = await adapter.deploy!({ outputDir: outDir, production: true })
          expect(res.success).toBe(true)
          expect(captured.at(-1)?.dnsProvider).toEqual({
            provider: 'godaddy',
            apiKey: 'exp-k',
            apiSecret: 'exp-s',
            environment: 'production',
          })
        },
      )
    })

    it('rejects unknown DNS providers with descriptive error', async () => {
      const outDir = makeTempDir()
      setMockCloud({ deployStaticSiteFull: async () => ({ success: true }) })

      const adapter = cloudAdapter({
        siteName: 'bad-dns',
        domain: 'bad.example.com',
        // eslint-disable-next-line ts/no-explicit-any
        dnsProvider: { provider: 'cloudflare' } as any,
      })
      const res = await adapter.deploy!({ outputDir: outDir, production: true })

      expect(res.success).toBe(false)
      expect(res.logs.some(l => l.includes('Unknown DNS provider: cloudflare'))).toBe(true)
    })

    it('handles route53 hostedZoneId, progress callbacks, result log formatting, and fallback deploy helpers', async () => {
      const outDir = makeTempDir()
      const progressEvents: Array<[string, string | undefined]> = []
      let receivedConfig: Record<string, unknown> | undefined

      setMockCloud({
        deployStaticSiteFull: async (cfg) => {
          receivedConfig = cfg
          const onProgress = cfg.onProgress as (stage: string, detail?: string) => void
          onProgress('upload', 'uploading 2 files')
          onProgress('invalidate')
          return {
            success: true,
            stackName: 'my-stack',
            stackId: 'arn:aws:cf:1',
            bucket: 'my-bucket',
            distributionDomain: 'cdn.example.net',
            domain: 'app.example.com',
            filesUploaded: 0,
            filesSkipped: 0,
            message: 'All up to date',
          }
        },
      })

      const adapter = cloudAdapter({
        siteName: 'r53-site',
        dnsProvider: { provider: 'route53', hostedZoneId: 'Z123456' },
        onProgress: (stage, detail) => progressEvents.push([stage, detail]),
      })
      const res = await adapter.deploy!({ outputDir: outDir, production: true })

      expect(res.success).toBe(true)
      expect(res.url).toBe('https://app.example.com')
      expect(res.deployId).toBe('arn:aws:cf:1')
      expect(res.duration).toBeGreaterThanOrEqual(0)
      expect(receivedConfig?.hostedZoneId).toBe('Z123456')
      expect(receivedConfig?.region).toBe('us-east-1')
      expect(receivedConfig?.defaultRootObject).toBe('index.html')
      expect(receivedConfig?.errorDocument).toBe('404.html')
      expect(progressEvents).toEqual([['upload', 'uploading 2 files'], ['invalidate', undefined]])
      expect(res.logs).toContain('[upload] uploading 2 files')
      expect(res.logs).toContain('[invalidate]')
      expect(res.logs).toContain('Stack: my-stack')
      expect(res.logs).toContain('Bucket: my-bucket')
      expect(res.logs).toContain('CDN: cdn.example.net')
      expect(res.logs).toContain('Domain: app.example.com')
      expect(res.logs).toContain('Files uploaded: 0')
      expect(res.logs).toContain('Files unchanged: 0')
      expect(res.logs).toContain('All up to date')
    })

    it('fails cleanly when external DNS is requested but deployStaticSiteWithExternalDnsFull is unavailable', async () => {
      const outDir = makeTempDir()
      setMockCloud({
        deployStaticSiteWithExternalDnsFull: undefined,
        deployStaticSiteFull: async () => ({ success: true }),
      })

      const adapter = cloudAdapter({
        siteName: 'old-ts-cloud',
        domain: 'ext.example.com',
        dnsProvider: { provider: 'porkbun', apiKey: 'k', secretKey: 's' },
      })
      const res = await adapter.deploy!({ outputDir: outDir, production: true })

      expect(res.success).toBe(false)
      expect(res.logs.some(l => l.includes('deployStaticSiteWithExternalDnsFull'))).toBe(true)
    })

    it('falls back to deployStaticSite when deployStaticSiteFull is absent, and returns url: undefined if no domain/cdn', async () => {
      const outDir = makeTempDir()
      let usedFallback = false

      setMockCloud({
        deployStaticSiteFull: undefined,
        deployStaticSite: async () => {
          usedFallback = true
          return { success: true }
        },
      })

      const adapter = cloudAdapter({ siteName: 'infra-only' })
      const res = await adapter.deploy!({ outputDir: outDir, production: false })

      expect(usedFallback).toBe(true)
      expect(res.success).toBe(true)
      expect(res.url).toBeUndefined()
    })

    it('uses deployStaticSiteFull when external DNS provider is configured without a domain', async () => {
      const outDir = makeTempDir()
      let usedFull = false

      setMockCloud({
        deployStaticSiteFull: async () => {
          usedFull = true
          return { success: true }
        },
      })

      const adapter = cloudAdapter({
        siteName: 'no-domain',
        dnsProvider: { provider: 'porkbun', apiKey: 'k', secretKey: 's' },
      })
      const res = await adapter.deploy!({ outputDir: outDir, production: true })

      expect(usedFull).toBe(true)
      expect(res.success).toBe(true)
    })

    it('catches errors thrown by ts-cloud deploy and records failure log and duration', async () => {
      const outDir = makeTempDir()
      setMockCloud({
        deployStaticSiteFull: async () => {
          throw new Error('AWS AccessDenied')
        },
      })

      const adapter = cloudAdapter({ siteName: 'denied' })
      const res = await adapter.deploy!({ outputDir: outDir, production: true })

      expect(res.success).toBe(false)
      expect(res.logs).toContain('Deploy failed: AWS AccessDenied')
      expect(res.duration).toBeGreaterThanOrEqual(0)
    })
  })
})

describe('detectRuntime and isEdgeRuntime edge cases', () => {
  const g = globalThis as Record<string, unknown>

  function saveGlobals(keys: string[]): Map<string, PropertyDescriptor | undefined> {
    const saved = new Map<string, PropertyDescriptor | undefined>()
    for (const k of keys) {
      saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k))
    }
    return saved
  }

  function restoreGlobals(saved: Map<string, PropertyDescriptor | undefined>): void {
    for (const [k, desc] of saved.entries()) {
      if (desc === undefined) {
        delete g[k]
      }
      else {
        Object.defineProperty(globalThis, k, desc)
      }
    }
  }

  it('detects Cloudflare Workers when both caches and CF globals exist', () => {
    const saved = saveGlobals(['caches', 'CF'])
    try {
      g.caches = {}
      g.CF = {}

      const info = detectRuntime()
      expect(info).toEqual({
        platform: 'cloudflare',
        supportsStreaming: true,
        supportsCrypto: true,
        supportsKV: true,
        supportsCache: true,
        capabilities: ['kv', 'r2', 'd1', 'durable-objects', 'queues'],
      })
      expect(isEdgeRuntime()).toBe(true)
    }
    finally {
      restoreGlobals(saved)
    }
  })

  it('does not detect Cloudflare if only caches or only CF is present', () => {
    const saved = saveGlobals(['caches', 'CF'])
    try {
      g.caches = {}
      delete g.CF
      expect(detectRuntime().platform).toBe('bun')

      delete g.caches
      g.CF = {}
      expect(detectRuntime().platform).toBe('bun')
    }
    finally {
      restoreGlobals(saved)
    }
  })

  it('detects Deno with and without version.deno and gives Cloudflare precedence over Deno', () => {
    const saved = saveGlobals(['Deno', 'caches', 'CF'])
    try {
      delete g.caches
      delete g.CF
      g.Deno = { version: { deno: '2.1.0' } }

      expect(detectRuntime()).toEqual({
        platform: 'deno',
        version: '2.1.0',
        supportsStreaming: true,
        supportsCrypto: true,
        supportsKV: true,
        supportsCache: false,
        capabilities: ['kv', 'deploy'],
      })
      expect(isEdgeRuntime()).toBe(true)

      // Deno without version field
      g.Deno = {}
      expect(detectRuntime().platform).toBe('deno')
      expect(detectRuntime().version).toBeUndefined()

      // Cloudflare takes precedence over Deno when both exist
      g.caches = {}
      g.CF = {}
      expect(detectRuntime().platform).toBe('cloudflare')
    }
    finally {
      restoreGlobals(saved)
    }
  })

  it('gives Bun precedence over EdgeRuntime when running inside Bun', () => {
    const saved = saveGlobals(['EdgeRuntime'])
    try {
      g.EdgeRuntime = 'edge-runtime'
      expect(detectRuntime().platform).toBe('bun')
      expect(isEdgeRuntime()).toBe(false)
    }
    finally {
      restoreGlobals(saved)
    }
  })

  it('detects Vercel Edge, Node.js, and unknown platforms in isolated VM contexts without Bun global', () => {
    const runInSandbox = (sandbox: Record<string, unknown>) => {
      const code = `
        const detectRuntime = ${detectRuntime.toString()};
        const isEdgeRuntime = ${isEdgeRuntime.toString()};
        ({ info: detectRuntime(), edge: isEdgeRuntime() });
      `
      return vm.runInNewContext(code, sandbox) as { info: ReturnType<typeof detectRuntime>, edge: boolean }
    }

    const vercel = runInSandbox({ globalThis: { EdgeRuntime: 'edge-runtime' }, process: undefined })
    expect(vercel.info).toEqual({
      platform: 'vercel',
      supportsStreaming: true,
      supportsCrypto: true,
      supportsKV: true,
      supportsCache: true,
      capabilities: ['edge-config', 'kv'],
    })
    expect(vercel.edge).toBe(true)

    const node = runInSandbox({ globalThis: {}, process: { versions: { node: '22.5.0' } } })
    expect(node.info).toEqual({
      platform: 'node',
      version: '22.5.0',
      supportsStreaming: true,
      supportsCrypto: true,
      supportsKV: false,
      supportsCache: false,
      capabilities: [],
    })
    expect(node.edge).toBe(false)

    const unknown = runInSandbox({ globalThis: {}, process: undefined })
    expect(unknown.info).toEqual({
      platform: 'unknown',
      supportsStreaming: false,
      supportsCrypto: false,
      supportsKV: false,
      supportsCache: false,
      capabilities: [],
    })
    expect(unknown.edge).toBe(false)

    const processNoNode = runInSandbox({ globalThis: {}, process: { versions: {} } })
    expect(processNoNode.info.platform).toBe('unknown')
    expect(processNoNode.edge).toBe(false)
  })
})

describe('defineAdapter', () => {
  it('returns the exact adapter reference with optional deploy and generateConfig hooks', () => {
    const adapter = defineAdapter({
      name: 'custom-edge',
      async build(cfg) {
        return { outputDir: cfg.outDir, files: ['index.js'], entrypoint: 'index.js' }
      },
      async deploy() {
        return { success: true, logs: ['ok'], duration: 1 }
      },
      async generateConfig() {},
    })

    expect(adapter.name).toBe('custom-edge')
    expect(typeof adapter.deploy).toBe('function')
    expect(typeof adapter.generateConfig).toBe('function')
  })
})

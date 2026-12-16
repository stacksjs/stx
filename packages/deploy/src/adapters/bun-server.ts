import type { AdapterBuildConfig, AdapterBuildResult, BunServerConfig, DeployAdapter } from '../types'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
}

function jsSingleQuoted(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, '\\\'').replace(/\r/g, '\\r').replace(/\n/g, '\\n')}'`
}

function collectFiles(dir: string, base: string = dir): string[] {
  const files: string[] = []
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  }
  catch {
    return files
  }
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    const full = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...collectFiles(full, base))
    else files.push(relative(base, full))
  }
  return files
}

// eslint-disable-next-line pickier/no-unused-vars
function generateServerScript(config: BunServerConfig, outDir: string): string {
  const port = config.port ?? 3000
  const hostname = config.hostname ?? '0.0.0.0'
  const hostnameLiteral = jsSingleQuoted(hostname)
  const tlsLine = config.tls
    ? `tls: { cert: Bun.file(${jsSingleQuoted(config.tls.cert)}), key: Bun.file(${jsSingleQuoted(config.tls.key)}) },`
    : ''
  const urlLogLiteral = jsSingleQuoted(`Server running at ${config.tls ? 'https' : 'http'}://${hostname}:${port}`)

  return `import { stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'

const MIME_TYPES: Record<string, string> = ${JSON.stringify(MIME_TYPES, null, 2)}

const PUBLIC_DIR = resolve(import.meta.dir)
const PUBLIC_PREFIX = PUBLIC_DIR.endsWith(sep) ? PUBLIC_DIR : PUBLIC_DIR + sep

async function isRegularFile(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile()
  }
  catch {
    return false
  }
}

function resolveContainedPath(pathname: string): string | null {
  const rel = pathname.replace(/^\\/+/, '')
  const resolved = resolve(PUBLIC_DIR, rel)
  if (resolved !== PUBLIC_DIR && !resolved.startsWith(PUBLIC_PREFIX)) {
    return null
  }
  return resolved
}

Bun.serve({
  port: ${port},
  hostname: ${hostnameLiteral},
  ${tlsLine}
  async fetch(request) {
    const url = new URL(request.url)
    let pathname: string
    try {
      pathname = decodeURIComponent(url.pathname)
    }
    catch {
      return new Response('Bad Request', { status: 400 })
    }
    if (pathname.includes('\\0')) {
      return new Response('Bad Request', { status: 400 })
    }

    // Try exact file, then .html suffix, keeping every candidate contained within PUBLIC_DIR
    let filePath = pathname === '/'
      ? resolve(PUBLIC_DIR, 'index.html')
      : resolveContainedPath(pathname)

    if (!filePath) {
      return new Response('Forbidden', { status: 403 })
    }

    if (pathname !== '/' && !(await isRegularFile(filePath))) {
      const htmlCandidate = resolveContainedPath(\`\${pathname}.html\`)
      if (htmlCandidate && (await isRegularFile(htmlCandidate))) {
        filePath = htmlCandidate
      }
      else {
        filePath = resolve(PUBLIC_DIR, 'index.html')
      }
    }

    if (!(await isRegularFile(filePath))) {
      return new Response('Not Found', { status: 404 })
    }

    const ext = extname(filePath)
    const contentType = Object.hasOwn(MIME_TYPES, ext) ? MIME_TYPES[ext] : 'application/octet-stream'
    const file = Bun.file(filePath)

    const headers = new Headers({ 'Content-Type': contentType })
    ${config.compression ? `headers.set('Content-Encoding', 'identity')` : ''}

    // Cache static assets
    if (ext !== '.html') {
      headers.set('Cache-Control', 'public, max-age=31536000, immutable')
    }

    return new Response(file, { headers })
  },
})

console.log(${urlLogLiteral})
`
}

export function bunServerAdapter(config: BunServerConfig = {}): DeployAdapter {
  return {
    name: 'bun-server',

    async build(buildConfig: AdapterBuildConfig): Promise<AdapterBuildResult> {
      const outDir = buildConfig.outDir
      mkdirSync(outDir, { recursive: true })

      // Generate server entry
      const serverScript = generateServerScript(config, outDir)
      const serverPath = join(outDir, 'server.ts')
      writeFileSync(serverPath, serverScript)

      const files = collectFiles(outDir)

      return {
        outputDir: outDir,
        entrypoint: serverPath,
        files,
      }
    },
  }
}

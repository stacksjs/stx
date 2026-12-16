import type { AdapterBuildConfig, AdapterBuildResult, DeployAdapter, StaticAdapterConfig } from '../types'
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'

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

export function staticAdapter(config: StaticAdapterConfig = {}): DeployAdapter {
  return {
    name: 'static',

    async build(buildConfig: AdapterBuildConfig): Promise<AdapterBuildResult> {
      const outDir = buildConfig.outDir
      mkdirSync(outDir, { recursive: true })

      // If fallback page needed for SPA mode
      if (config.fallback) {
        const resolvedOut = resolve(outDir)
        const outPrefix = resolvedOut.endsWith(sep) ? resolvedOut : `${resolvedOut}${sep}`
        const fallbackSrc = join(resolvedOut, 'index.html')
        const fallbackDest = resolve(resolvedOut, config.fallback)
        if (!fallbackDest.startsWith(outPrefix)) {
          throw new Error(`Invalid fallback path: ${config.fallback}`)
        }
        if (existsSync(fallbackSrc) && !existsSync(fallbackDest)) {
          copyFileSync(fallbackSrc, fallbackDest)
        }
      }

      const files = collectFiles(outDir)

      return {
        outputDir: outDir,
        files,
      }
    },

    async generateConfig(outputDir: string): Promise<void> {
      // Generate _redirects for Netlify-style hosting
      if (config.fallback) {
        const redirects = `/* /${config.fallback} 200\n`
        writeFileSync(join(outputDir, '_redirects'), redirects)
      }
    },
  }
}

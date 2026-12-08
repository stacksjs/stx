import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const TYPESCRIPT_INTEGRATION_BUDGET_MS = 30_000

const cachedCommands = new Map<string, Promise<string[]>>()

/**
 * Resolve the installed TypeScript compiler command directly from node_modules
 * without `bun x` package discovery or an intermediate bin wrapper when native
 * TypeScript provides `lib/getExePath.js`.
 */
export function resolveInstalledTypeScriptCommand(fromUrl = import.meta.url): Promise<string[]> {
  const existing = cachedCommands.get(fromUrl)
  if (existing) return existing
  const pending = (async (): Promise<string[]> => {
    const require = createRequire(fromUrl)
    const tsDir = dirname(require.resolve('typescript/package.json'))
    const exeHelper = join(tsDir, 'lib/getExePath.js')
    if (existsSync(exeHelper)) {
      const mod = await import(pathToFileURL(exeHelper).href) as { default: () => string }
      return [mod.default()]
    }
    return [process.execPath, '--no-env-file', join(tsDir, 'lib/tsc.js')]
  })()
  cachedCommands.set(fromUrl, pending)
  return pending
}

export async function runInstalledTypeScript(
  args: string[],
  options: { cwd?: string, fromUrl?: string } = {},
): Promise<{ code: number, output: string, command: string[] }> {
  const command = await resolveInstalledTypeScriptCommand(options.fromUrl)
  const compiler = Bun.spawn([...command, ...args], {
    cwd: options.cwd ?? process.cwd(),
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [code, stdout, stderr] = await Promise.all([
    compiler.exited,
    new Response(compiler.stdout).text(),
    new Response(compiler.stderr).text(),
  ])
  return { code, output: stdout + stderr, command }
}

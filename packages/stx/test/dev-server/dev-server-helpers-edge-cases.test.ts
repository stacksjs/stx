import { afterEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  collectBundleStats,
  formatBytes,
  parseSize,
  percentage,
} from '../../src/bundle-analyzer/collector'
import {
  cleanupKeyboardShortcuts,
  openInBrowser,
  printServerStatus,
  printShortcutsHelp,
  setupKeyboardShortcuts,
} from '../../src/dev-server/keyboard-shortcuts'
import {
  colorize,
  colors,
  dim,
  error,
  info,
  success,
  warning,
} from '../../src/dev-server/terminal-colors'
import {
  DARK_THEME_KEYWORDS,
  getFrontmatterHtml,
  getThemeSelectorHtml,
  getThemeSelectorScript,
  getThemeSelectorStyles,
  isDarkTheme,
} from '../../src/dev-server/theme-selector'

describe('dev-server terminal-colors', () => {
  it('wraps text with the requested ANSI code and reset sequence', () => {
    expect(colorize('hello', 'cyan')).toBe(`${colors.cyan}hello${colors.reset}`)
    expect(colorize('', 'bright')).toBe(`${colors.bright}${colors.reset}`)
    expect(colorize('bg', 'bgBlue')).toBe(`${colors.bgBlue}bg${colors.reset}`)
    expect(colorize('line1\nline2', 'magenta')).toBe(`${colors.magenta}line1\nline2${colors.reset}`)
  })

  it('maps semantic helpers to their documented colors', () => {
    expect(success('ok')).toBe(`${colors.green}ok${colors.reset}`)
    expect(warning('careful')).toBe(`${colors.yellow}careful${colors.reset}`)
    expect(error('failed')).toBe(`${colors.red}failed${colors.reset}`)
    expect(info('note')).toBe(`${colors.cyan}note${colors.reset}`)
    expect(dim('muted')).toBe(`${colors.gray}muted${colors.reset}`)
  })
})

describe('dev-server theme-selector', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    document.body.className = ''
  })

  it('generates styles, HTML dropdown, and functional theme-switching script', () => {
    const styles = getThemeSelectorStyles()
    expect(styles).toContain('.theme-selector')
    expect(styles).toContain('body.dark-mode')
    expect(styles).toContain('body.dark-mode .frontmatter')

    const html = getThemeSelectorHtml('<option value="github-light">Light</option><option value="dracula">Dracula</option>')
    expect(html).toContain('id="themeSelector"')
    expect(html).toContain('onchange="changeTheme()"')
    expect(html).toContain('value="dracula"')

    const script = getThemeSelectorScript()
    expect(script).toContain('function changeTheme()')
    expect(script).toContain('DOMContentLoaded')

    // Execute generated changeTheme function against DOM
    document.body.innerHTML = html
    const select = document.getElementById('themeSelector') as HTMLSelectElement
    const runChangeTheme = new Function(`${script}; return changeTheme;`)() as () => void

    try {
      select.value = 'dracula'
      runChangeTheme()
      expect(document.body.classList.contains('dark-mode')).toBe(true)

      select.value = 'github-light'
      runChangeTheme()
      expect(document.body.classList.contains('dark-mode')).toBe(false)

      // A page without the selector leaves the theme alone instead of throwing.
      document.body.innerHTML = ''
      document.body.classList.add('dark-mode')
      expect(() => runChangeTheme()).not.toThrow()
      expect(document.body.classList.contains('dark-mode')).toBe(true)
    }
    finally {
      // The script registers itself on the document every test file shares;
      // left there, it runs in any later test that dispatches DOMContentLoaded.
      document.removeEventListener('DOMContentLoaded', runChangeTheme)
      document.body.classList.remove('dark-mode')
      document.body.innerHTML = ''
    }
  })

  it('renders frontmatter HTML for populated objects and empty string for empty data', () => {
    expect(getFrontmatterHtml({})).toBe('')

    const rendered = getFrontmatterHtml({
      title: 'Guide',
      tags: ['stx', 'dev-server'],
      draft: false,
      order: 3,
    })
    expect(rendered).toContain('<div class="frontmatter">')
    expect(rendered).toContain('<span class="frontmatter-label">title:</span>')
    expect(rendered).toContain('<span>Guide</span>')
    expect(rendered).toContain('<span>stx, dev-server</span>')
    expect(rendered).toContain('<span>false</span>')
    expect(rendered).toContain('<span>3</span>')
  })

  it('classifies dark vs light theme names case-insensitively', () => {
    for (const kw of DARK_THEME_KEYWORDS) {
      expect(isDarkTheme(`my-${kw}-theme`)).toBe(true)
      expect(isDarkTheme(kw.toUpperCase())).toBe(true)
    }

    expect(isDarkTheme('github-light')).toBe(false)
    expect(isDarkTheme('solarized-light')).toBe(false)
    expect(isDarkTheme('alabaster')).toBe(false)
    expect(isDarkTheme('')).toBe(false)
  })
})

describe('dev-server keyboard-shortcuts', () => {
  it('prints help, prints server status, and invokes Bun.spawn for openInBrowser', () => {
    const logs: string[] = []
    const origLog = console.log
    const origSpawn = Bun.spawn
    const spawned: Array<{ cmd: string[], opts: unknown }> = []

    console.log = (...args: unknown[]) => {
      logs.push(args.map(String).join(' '))
    }
    ;(Bun as unknown as { spawn: unknown }).spawn = (cmd: string[], opts: unknown) => {
      spawned.push({ cmd, opts })
      return {}
    }

    try {
      printShortcutsHelp()
      expect(logs.some(l => l.includes('Keyboard shortcuts:'))).toBe(true)
      expect(logs.some(l => l.includes('Open in browser'))).toBe(true)

      logs.length = 0
      printServerStatus('http://localhost:3456')
      expect(logs[0]).toContain('http://localhost:3456')
      expect(logs.some(l => l.includes('Ctrl+C'))).toBe(true)

      openInBrowser('http://localhost:3456')
      expect(spawned).toEqual([
        { cmd: ['open', 'http://localhost:3456'], opts: { stderr: 'inherit' } },
      ])
    }
    finally {
      console.log = origLog
      ;(Bun as unknown as { spawn: unknown }).spawn = origSpawn
    }
  })

  it('is a no-op when stdin is not a TTY', () => {
    const stdin = process.stdin as NodeJS.ReadStream & { isTTY?: boolean }
    const origIsTTY = Object.getOwnPropertyDescriptor(stdin, 'isTTY')
    Object.defineProperty(stdin, 'isTTY', { value: false, configurable: true, writable: true })

    let stopped = false
    const beforeCount = stdin.listenerCount('data')
    try {
      setupKeyboardShortcuts('http://localhost:3000', () => { stopped = true })
      expect(stdin.listenerCount('data')).toBe(beforeCount)
      expect(() => cleanupKeyboardShortcuts()).not.toThrow()
      expect(stopped).toBe(false)
    }
    finally {
      if (origIsTTY)
        Object.defineProperty(stdin, 'isTTY', origIsTTY)
      else
        delete (stdin as unknown as Record<string, unknown>).isTTY
    }
  })

  it('handles raw-mode commands (o, c, h, q, unknown, Ctrl+C) and cleans up TTY state', () => {
    const stdin = process.stdin as NodeJS.ReadStream & {
      isTTY?: boolean
      setRawMode?: (mode: boolean) => NodeJS.ReadStream
    }
    const origIsTTY = Object.getOwnPropertyDescriptor(stdin, 'isTTY')
    const origSetRawMode = Object.getOwnPropertyDescriptor(stdin, 'setRawMode')
    const origSetEncoding = stdin.setEncoding
    const origResume = stdin.resume
    const origPause = stdin.pause
    const origLog = console.log
    const origClear = console.clear
    const origExit = process.exit

    const rawModes: boolean[] = []
    let paused = false
    let cleared = 0
    const exitCodes: number[] = []
    const existingListeners = stdin.listeners('data')

    Object.defineProperty(stdin, 'isTTY', { value: true, configurable: true, writable: true })
    Object.defineProperty(stdin, 'setRawMode', {
      value: (mode: boolean) => {
        rawModes.push(mode)
        return stdin
      },
      configurable: true,
      writable: true,
    })
    stdin.setEncoding = (() => stdin) as typeof stdin.setEncoding
    stdin.resume = (() => stdin) as typeof stdin.resume
    stdin.pause = (() => {
      paused = true
      return stdin
    }) as typeof stdin.pause
    console.log = () => {}
    console.clear = () => { cleared++ }
    process.exit = ((code?: number) => {
      exitCodes.push(code ?? 0)
      return undefined as never
    }) as typeof process.exit

    const calls = { open: 0, clear: 0, help: 0, quit: 0, stop: 0 }

    try {
      setupKeyboardShortcuts(
        'http://localhost:4000',
        () => { calls.stop++ },
        {
          onOpen: () => { calls.open++ },
          onClear: () => { calls.clear++ },
          onHelp: () => { calls.help++ },
          onQuit: () => { calls.quit++ },
        },
      )

      expect(rawModes).toEqual([true])

      // Multi-chunk command + newline (uppercase & padded)
      stdin.emit('data', ' O')
      stdin.emit('data', '\n')
      expect(calls.open).toBe(1)

      stdin.emit('data', 'c\r')
      expect(calls.clear).toBe(1)

      stdin.emit('data', 'h\n')
      expect(calls.help).toBe(1)

      // Unknown command is ignored
      stdin.emit('data', 'xyz\n')
      expect(calls.stop).toBe(0)

      // Quit command triggers onQuit, stopServer, and process.exit(0)
      stdin.emit('data', 'q\n')
      expect(calls.quit).toBe(1)
      expect(calls.stop).toBe(1)
      expect(exitCodes).toEqual([0])

      // Ctrl+C triggers onQuit, stopServer, and process.exit(0)
      stdin.emit('data', '\u0003')
      expect(calls.quit).toBe(2)
      expect(calls.stop).toBe(2)
      expect(exitCodes).toEqual([0, 0])

      cleanupKeyboardShortcuts()
      expect(rawModes).toEqual([true, false])
      expect(paused).toBe(true)
      expect(cleared).toBe(0)
    }
    finally {
      // Remove only listeners added during this test
      const currentListeners = stdin.listeners('data')
      for (const listener of currentListeners) {
        if (!existingListeners.includes(listener))
          stdin.removeListener('data', listener as (...args: unknown[]) => void)
      }
      if (origIsTTY)
        Object.defineProperty(stdin, 'isTTY', origIsTTY)
      else
        delete (stdin as unknown as Record<string, unknown>).isTTY
      if (origSetRawMode)
        Object.defineProperty(stdin, 'setRawMode', origSetRawMode)
      else
        delete (stdin as unknown as Record<string, unknown>).setRawMode
      stdin.setEncoding = origSetEncoding
      stdin.resume = origResume
      stdin.pause = origPause
      console.log = origLog
      console.clear = origClear
      process.exit = origExit
    }
  })
})

describe('bundle-analyzer collector', () => {
  const tempDirs: string[] = []

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stx-collector-test-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('formats bytes, parses sizes, and computes percentages accurately', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(1023)).toBe('1023 B')
    expect(formatBytes(1024)).toBe('1.00 KB')
    expect(formatBytes(1536)).toBe('1.50 KB')
    expect(formatBytes(1024 * 1024)).toBe('1.00 MB')
    expect(formatBytes(2.5 * 1024 * 1024)).toBe('2.50 MB')

    expect(parseSize('512')).toBe(512)
    expect(parseSize('512 B')).toBe(512)
    expect(parseSize('2 KB')).toBe(2048)
    expect(parseSize('1.5mb')).toBe(1.5 * 1024 * 1024)
    expect(parseSize('1 GB')).toBe(1024 * 1024 * 1024)
    expect(parseSize('invalid')).toBe(0)
    expect(parseSize('')).toBe(0)
    expect(parseSize('10 TB')).toBe(0)

    expect(percentage(10, 0)).toBe('0%')
    expect(percentage(0, 100)).toBe('0.0%')
    expect(percentage(1, 3)).toBe('33.3%')
    expect(percentage(50, 200)).toBe('25.0%')
  })

  it('throws clear errors for missing directory or non-directory paths', async () => {
    const missing = path.join(os.tmpdir(), `stx-does-not-exist-${Date.now()}`)
    await expect(collectBundleStats(missing)).rejects.toThrow('Build directory not found')

    const dir = makeTempDir()
    const filePath = path.join(dir, 'file.js')
    fs.writeFileSync(filePath, 'console.log(1)')
    await expect(collectBundleStats(filePath)).rejects.toThrow('Not a directory')
  })

  it('handles an empty build directory cleanly', async () => {
    const dir = makeTempDir()
    const stats = await collectBundleStats(dir)
    expect(stats.moduleCount).toBe(0)
    expect(stats.totalSize).toBe(0)
    expect(stats.totalGzipSize).toBe(0)
    expect(stats.chunks).toEqual([])
    expect(stats.duplicates).toEqual([])
    expect(stats.largestModules).toEqual([])
    expect(stats.warnings).toEqual([])
  })

  it('collects stats, classifies types, parses imports, detects duplicates, and respects options', async () => {
    const dir = makeTempDir()

    // Ignored directories & source maps
    fs.mkdirSync(path.join(dir, '.cache'))
    fs.writeFileSync(path.join(dir, '.cache', 'ignored.js'), 'export const hidden = 1')
    fs.mkdirSync(path.join(dir, 'node_modules'))
    fs.writeFileSync(path.join(dir, 'node_modules', 'ignored.js'), 'export const nm = 1')
    fs.writeFileSync(path.join(dir, 'index.js.map'), '{"version":3}')

    // Root entry JS (> 1000 bytes so parsedSize estimates 0.6x)
    const entryJs = [
      `import { foo } from './utils'`,
      `import './polyfill'`,
      `const mod = await import('./lazy')`,
      `const cjs = require('legacy-pkg')`,
      `const dup = require('legacy-pkg')`,
      `export const padding = '${'x'.repeat(1200)}'`,
    ].join('\n')
    fs.writeFileSync(path.join(dir, 'index.js'), entryJs)

    // Large CSS (> 1000 bytes so parsedSize estimates 0.7x)
    fs.mkdirSync(path.join(dir, 'styles'))
    const bigCss = `.box { color: red; }\n/* ${'a'.repeat(1200)} */`
    fs.writeFileSync(path.join(dir, 'styles', 'app.css'), bigCss)

    // HTML, image, font, other
    fs.writeFileSync(path.join(dir, 'index.html'), '<h1>Hi</h1>')
    fs.mkdirSync(path.join(dir, 'assets'))
    fs.writeFileSync(path.join(dir, 'assets', 'logo.svg'), '<svg></svg>')
    fs.writeFileSync(path.join(dir, 'assets', 'font.woff2'), 'WOFF')
    fs.writeFileSync(path.join(dir, 'assets', 'manifest.json'), '{"ok":true}')

    // Duplicate content across two directories (including vendor chunk)
    const sharedPayload = '/* identical shared module payload */ export const shared = 123;'
    fs.mkdirSync(path.join(dir, 'vendor'))
    fs.writeFileSync(path.join(dir, 'vendor', 'lib.js'), sharedPayload)
    fs.writeFileSync(path.join(dir, 'assets', 'lib-copy.js'), sharedPayload)

    const stats = await collectBundleStats(dir, { topModulesCount: 3 })

    // Hidden dir, node_modules, and .map are excluded
    expect(stats.moduleCount).toBe(8)
    expect(stats.byType.js.count).toBe(3)
    expect(stats.byType.css.count).toBe(1)
    expect(stats.byType.html.count).toBe(1)
    expect(stats.byType.image.count).toBe(1)
    expect(stats.byType.font.count).toBe(1)
    expect(stats.byType.other.count).toBe(1)

    // Import parsing deduplicates repeated imports
    const entryMod = stats.chunks.flatMap(c => c.modules).find(m => m.path === 'index.js')!
    expect(entryMod.imports).toEqual(['./utils', './polyfill', './lazy', 'legacy-pkg'])
    expect(entryMod.parsedSize).toBe(Math.round(entryMod.size * 0.6))
    expect(entryMod.gzipSize).toBeLessThanOrEqual(entryMod.size)

    const cssMod = stats.chunks.flatMap(c => c.modules).find(m => m.path.endsWith('app.css'))!
    expect(cssMod.parsedSize).toBe(Math.round(cssMod.size * 0.7))

    // Already-minified .min.js > 1000 bytes keeps parsedSize === raw size
    const minDir = makeTempDir()
    const minContent = `export const a="${'z'.repeat(1500)}";`
    fs.writeFileSync(path.join(minDir, 'vendor.min.js'), minContent)
    const minStats = await collectBundleStats(minDir)
    expect(minStats.chunks[0].modules[0].parsedSize).toBe(minContent.length)

    // Chunk flags & ordering
    const indexChunk = stats.chunks.find(c => c.name === 'index')!
    expect(indexChunk.isEntry).toBe(true)
    expect(indexChunk.isVendor).toBe(false)

    const vendorChunk = stats.chunks.find(c => c.name === 'vendor')!
    expect(vendorChunk.isVendor).toBe(true)

    for (let i = 1; i < stats.chunks.length; i++)
      expect(stats.chunks[i - 1].size).toBeGreaterThanOrEqual(stats.chunks[i].size)

    // Duplicates detection
    expect(stats.duplicates.length).toBe(1)
    expect(stats.duplicates[0].count).toBe(2)
    expect(stats.duplicates[0].wastedBytes).toBe(Buffer.byteLength(sharedPayload))

    // Top modules cap
    expect(stats.largestModules.length).toBe(3)
    expect(stats.largestModules[0].size).toBeGreaterThanOrEqual(stats.largestModules[1].size)

    // With includeSourceMaps=true, parseImports=false, detectDuplicates=false
    const altStats = await collectBundleStats(dir, {
      includeSourceMaps: true,
      parseImports: false,
      detectDuplicates: false,
    })
    expect(altStats.moduleCount).toBe(9)
    expect(altStats.duplicates).toEqual([])
    const altEntry = altStats.chunks.flatMap(c => c.modules).find(m => m.path === 'index.js')!
    expect(altEntry.imports).toEqual([])
  })
})

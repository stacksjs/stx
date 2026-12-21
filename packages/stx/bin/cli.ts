// @ts-nocheck - Skip type checking due to Bun/Node.js type differences
/**
 * stx CLI
 *
 * Command-line interface for the stx templating framework.
 *
 * ## Available Commands
 *
 * ### Development
 * - `stx dev <file>` - Start development server for .stx or .md file
 * - `stx build [files...]` - Bundle STX files using Bun's bundler
 * - `stx watch [patterns...]` - Watch files for changes
 * - `stx debug <file>` - Debug template processing step by step
 *
 * ### Code Quality
 * - `stx format [patterns...]` - Format STX and Markdown files
 * - `stx a11y [directory]` - Scan for accessibility issues
 * - `stx analyze [patterns...]` - Analyze templates for performance/best practices
 * - `stx test [patterns...]` - Run tests with Bun test runner
 *
 * ### Project Management
 * - `stx init [file]` - Create a new STX file
 * - `stx status [directory]` - Show project status
 * - `stx docs` - Generate documentation
 *
 * ### Utilities
 * - `stx iconify <command>` - Generate Iconify icon packages
 * - `stx perf [command...]` - Show performance statistics
 * - `stx doctor` - Diagnose the framework-runtime resolution + staleness chain
 * - `stx version` - Show CLI version
 *
 * ## Examples
 *
 * ```bash
 * # Start dev server
 * stx dev pages/home.stx --port 3000
 *
 * # Format all templates
 * stx format "src/**\/*.stx"
 *
 * # Check accessibility
 * stx a11y ./components
 *
 * # Build for production
 * stx build ./src/index.stx --outdir dist
 * ```
 */

import type { DevServerOptions } from '../src/dev-server'
import type { SyntaxHighlightTheme } from '../src/types'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { CLI } from '@stacksjs/clapp'
import { version } from '../package.json'
import { collectRepeatedFlag } from '../src/cli-flags'
import { scanA11yTargets } from '../src/a11y'
import { serveApp, serveMultipleStxFiles, serveStxFile } from '../src/dev-server'
import { docsCommand } from '../src/docs'
import { initFile } from '../src/init'
import { plugin as stxPlugin } from '../src/plugin'
import { gitHash } from '../src/release'
import { performanceMonitor } from '../src/performance-utils'
import { formatMarkdownContent, formatStxContent } from '../src/formatter'
import { analyzeProject } from '../src/analyzer'
import { buildComponentLibrary } from '../src/component-library'
import { clearBundleFailures, getBundleFailures } from '../src/client-script-bundler'
import { generateStaticSite } from '../src/ssg'
import { formatDoctorReport, runDoctor } from '../src/doctor'

const cli = new CLI('stx')

// Test command utilities
interface TestCommandOptions {
  watch?: boolean
  filter?: string
  reporter?: string
  timeout?: number
  coverage?: boolean
  ui?: boolean
  verbose?: boolean
}

// CLI validation utilities
interface ValidationResult {
  isValid: boolean
  error?: string
  suggestion?: string
}

function validatePort(port: string | number): ValidationResult {
  const portNum = typeof port === 'string' ? Number.parseInt(port, 10) : port

  if (Number.isNaN(portNum)) {
    return { isValid: false, error: 'Port must be a valid number', suggestion: 'Try using a number between 1024 and 65535' }
  }

  if (portNum < 1024 || portNum > 65535) {
    return { isValid: false, error: 'Port must be between 1024 and 65535', suggestion: 'Try using a port between 1024 and 65535' }
  }

  return { isValid: true }
}

function validateFileExists(filePath: string): ValidationResult {
  try {
    if (!fs.existsSync(filePath)) {
      const dir = path.dirname(filePath)
      const filename = path.basename(filePath)

      // Check if directory exists and suggest similar files
      if (fs.existsSync(dir)) {
        const files = fs.readdirSync(dir)
        const similarFiles = files.filter(f =>
          f.toLowerCase().includes(filename.toLowerCase().substring(0, 3)) ||
          f.endsWith('.stx') || f.endsWith('.md')
        )

        const suggestion = similarFiles.length > 0
          ? `File not found. Similar files in ${dir}: ${similarFiles.slice(0, 3).join(', ')}`
          : `File not found. Directory ${dir} exists but doesn't contain the specified file.`

        return { isValid: false, error: `File does not exist: ${filePath}`, suggestion }
      }

      return { isValid: false, error: `File does not exist: ${filePath}`, suggestion: 'Check the file path and try again' }
    }

    const stats = fs.statSync(filePath)
    if (stats.isDirectory()) {
      return { isValid: false, error: `Expected file but got directory: ${filePath}`, suggestion: 'Specify a .stx or .md file path' }
    }

    return { isValid: true }
  }
catch (error) {
    return { isValid: false, error: `Cannot access file: ${filePath}`, suggestion: 'Check file permissions and path' }
  }
}

function validateTimeout(timeout: string | number): ValidationResult {
  const timeoutNum = typeof timeout === 'string' ? Number.parseInt(timeout, 10) : timeout

  if (Number.isNaN(timeoutNum)) {
    return { isValid: false, error: 'Timeout must be a valid number', suggestion: 'Specify timeout in milliseconds (e.g., 5000 for 5 seconds)' }
  }

  if (timeoutNum < 100) {
    return { isValid: false, error: 'Timeout too short (minimum 100ms)', suggestion: 'Use a timeout of at least 100ms' }
  }

  if (timeoutNum > 300000) { // 5 minutes
    return { isValid: false, error: 'Timeout too long (maximum 5 minutes)', suggestion: 'Use a timeout of less than 300000ms (5 minutes)' }
  }

  return { isValid: true }
}

// Helper to check if an argument is a glob pattern
const isGlob = (arg: string) => arg.includes('*') || arg.includes('?') || arg.includes('{') || arg.includes('[')

// Helper to check if we support this file type
const isSupportedFileType = (arg: string) => arg.endsWith('.stx') || arg.endsWith('.md')

// Enhanced error reporting
function reportValidationError(validation: ValidationResult, exitCode = 1): never {
  console.error(`❌ ${validation.error}`)
  if (validation.suggestion) {
    console.error(`💡 suggestion: ${validation.suggestion}`)
  }
  process.exit(exitCode)
}

/**
 * Parse `--info-plist` into the key/value map the native builder merges into
 * the generated `Info.plist`.
 *
 * Fails loudly rather than silently dropping the option: the keys that go here
 * are the usage-description strings macOS requires for permission-gated APIs,
 * and an app missing one is denied at runtime with no diagnostic — the worst
 * possible time to discover a typo'd flag.
 */
function parseInfoPlistOption(raw?: string): Record<string, string | number | boolean> | undefined {
  if (!raw)
    return undefined

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  }
  catch (error) {
    console.error(`❌ --info-plist is not valid JSON: ${(error as Error).message}`)
    process.exit(1)
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    console.error('❌ --info-plist must be a JSON object, e.g. \'{"NSFocusStatusUsageDescription":"…"}\'')
    process.exit(1)
  }

  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      console.error(`❌ --info-plist value for "${key}" must be a string, number or boolean`)
      process.exit(1)
    }
  }

  return parsed as Record<string, string | number | boolean>
}

/**
 * Run tests using Bun's test runner with happy-dom for browser environment
 */
async function runTests(
  patterns: string[],
  options: TestCommandOptions,
): Promise<boolean> {
  try {
    // Prepare command arguments
    const args = ['test']

    // Expand glob patterns to actual files
    const expandedPatterns: string[] = []

    if (patterns && patterns.length > 0) {
      for (const pattern of patterns) {
        if (isGlob(pattern)) {
          // Expand glob pattern to matching files
          try {
            const matches = await Array.fromAsync(new Bun.Glob(pattern).scan({ onlyFiles: true, absolute: true }))
            if (matches.length === 0) {
              console.warn(`Warning: No files found matching pattern: ${pattern}`)
            }
            else {
              expandedPatterns.push(...matches)
              if (options.verbose) {
                console.log(`Found ${matches.length} file(s) matching pattern: ${pattern}`)
              }
            }
          }
          catch (error) {
            console.error(`Error expanding glob pattern ${pattern}:`, error)
            return false
          }
        }
        else {
          // Not a glob, add directly
          expandedPatterns.push(pattern)
        }
      }
    }

    // Check if we have any files to test
    if (expandedPatterns.length === 0) {
      console.error('Error: No test files found matching the provided patterns.')
      return false
    }

    // Add the expanded patterns to args
    args.push(...expandedPatterns)

    // Add options
    if (options.filter) {
      args.push('--pattern', options.filter)
    }

    if (options.timeout) {
      args.push('--timeout', options.timeout.toString())
    }

    // Handle reporter options correctly
    // Bun currently only supports 'junit' reporter with a required output file
    if (options.reporter && options.reporter !== 'default') {
      if (options.reporter === 'junit') {
        // Into the project, where CI and the user can find it. It used to go
        // to a timestamped file in the OS temp folder that nothing read,
        // printed or removed, one more per run.
        const junitOutputFile = path.resolve('stx-test-report.xml')
        args.push('--reporter', options.reporter)
        args.push('--reporter-outfile', junitOutputFile)
        console.log(`JUnit report: ${junitOutputFile}`)
      }
      else {
        console.warn(`Warning: Reporter '${options.reporter}' is not supported. Using default reporter.`)
      }
    }

    if (options.coverage) {
      args.push('--coverage')
    }

    if (options.watch) {
      args.push('--watch')
    }

    // Add happy-dom for DOM environment
    args.push('--preload', path.join(__dirname, '../../../test-utils/happy-dom.ts'))

    // Add environment variables for STX test context
    const env = {
      ...process.env,
      STX_TEST_MODE: 'true',
      STX_TEST_UI: options.ui ? 'true' : 'false',
      STX_TEST_VERBOSE: options.verbose ? 'true' : 'false',
    }

    // Build the full command
    const command = 'bun'

    if (options.verbose) {
      console.log(`Running: ${command} ${args.join(' ')}`)
    }

    // Create timestamp for test timing
    const startTime = performance.now()

    // Execute the command
    const child = spawn(command, args, {
      stdio: 'inherit',
      shell: false,
      env,
    })

    return new Promise((resolve) => {
      child.on('close', (code) => {
        const endTime = performance.now()
        const _duration = ((endTime - startTime) / 1000).toFixed(2)

        if (code === 0) {
          // console.log(`✓ Tests completed successfully in ${_duration}s`);
          resolve(true)
        }
        else {
          // console.error(`✗ Tests failed with code ${_duration} after ${_duration}s`);
          resolve(false)
        }
      })

      // Handle process interruption
      process.on('SIGINT', () => {
        console.log('\nTest run interrupted')
        child.kill('SIGINT')
        process.exit(1)
      })
    })
  }
  catch (error) {
    console.error('Error running tests:', error instanceof Error ? error.message : String(error))
    return false
  }
}

// Check if direct file(s) run mode or glob pattern is provided
const isDirectMode = process.argv.length >= 3 && (
  (isSupportedFileType(process.argv[2]) && fs.existsSync(process.argv[2]))
  || isGlob(process.argv[2])
)

if (isDirectMode) {
  // Direct file mode: stx file.stx, stx file.md or stx **/*.stx
  const fileArg = process.argv[2]

  const options: DevServerOptions = {
    port: 3000,
    watch: true,
    cache: true,
    markdown: {
      syntaxHighlighting: {
        enabled: true,
        serverSide: true,
        defaultTheme: 'github-dark' as SyntaxHighlightTheme,
        highlightUnknownLanguages: true,
      },
    },
  }

  // Parse any options after the file
  for (let i = 3; i < process.argv.length; i++) {
    const arg = process.argv[i]
    if (arg === '--port' && i + 1 < process.argv.length) {
      const portValidation = validatePort(process.argv[++i])
      if (!portValidation.isValid) {
        reportValidationError(portValidation)
      }
      options.port = Number.parseInt(process.argv[i], 10)
    }
    else if (arg === '--no-watch') {
      options.watch = false
    }
    else if (arg === '--highlight-theme' && i + 1 < process.argv.length) {
      if (!options.markdown)
        options.markdown = {}
      if (!options.markdown.syntaxHighlighting)
        options.markdown.syntaxHighlighting = {}
      options.markdown.syntaxHighlighting.defaultTheme = process.argv[++i] as SyntaxHighlightTheme
    }
    else if (arg === '--no-highlight') {
      if (!options.markdown)
        options.markdown = {}
      if (!options.markdown.syntaxHighlighting)
        options.markdown.syntaxHighlighting = {}
      options.markdown.syntaxHighlighting.enabled = false
    }
    else if (arg === '--no-highlight-unknown') {
      if (!options.markdown)
        options.markdown = {}
      if (!options.markdown.syntaxHighlighting)
        options.markdown.syntaxHighlighting = {}
      options.markdown.syntaxHighlighting.highlightUnknownLanguages = false
    }
    else if (arg === '--no-cache') {
      options.cache = false
    }
    else if (arg === '--native') {
      options.native = true
    }
  }

  // Check if we're dealing with a glob pattern
  if (isGlob(fileArg)) {
    // Handle glob pattern

    try {
      // Use Bun.glob to find all matching files
      const files = await Array.fromAsync(new Bun.Glob(fileArg).scan({ onlyFiles: true, absolute: true }))

      // Filter to only include supported file types based on the pattern
      const supportedFiles = fileArg.endsWith('.stx')
        ? files.filter(file => file.endsWith('.stx'))
        : fileArg.endsWith('.md')
          ? files.filter(file => file.endsWith('.md'))
          : files.filter(file => file.endsWith('.stx') || file.endsWith('.md'))

      // Auto-discover dynamic route files ([param].stx) in subdirectories
      const baseDir = fileArg.split('*')[0].replace(/\/$/, '') || '.'
      const absoluteBaseDir = path.resolve(baseDir)
      try {
        const dynamicGlob = new Bun.Glob('**/*.stx')
        const allSubFiles = await Array.fromAsync(dynamicGlob.scan({ cwd: absoluteBaseDir, onlyFiles: true, absolute: true }))
        const dynamicFiles = allSubFiles.filter(f => /\[.+\]/.test(path.basename(f)))
        for (const df of dynamicFiles) {
          if (!supportedFiles.includes(df)) {
            supportedFiles.push(df)
          }
        }
      }
      catch {
        // ignore dynamic route discovery errors
      }

      if (supportedFiles.length === 0) {
        console.error(`Error: No STX or Markdown files found matching pattern: ${fileArg}`)
        process.exit(1)
      }

      // Serve multiple files directly without extra output
      // (the server will handle the pretty output)
      const success = await serveMultipleStxFiles(supportedFiles, options)

      if (!success) {
        process.exit(1)
      }
    }
    catch (error) {
      console.error('Failed to process files:', error)
      process.exit(1)
    }
  }
  else {
    // Single file mode - launch directly without extra output
    // (the server will handle the pretty output)
    serveStxFile(fileArg, options)
      .catch((error) => {
        console.error('Failed to start dev server:', error)
        process.exit(1)
      })
  }
}
else {
  // Normal CLI mode - define all commands
  cli
    .command('docs', 'Generate documentation for components, templates, and directives')
    .option('--output <dir>', 'Output directory for documentation', { default: 'docs' })
    .option('--format <format>', 'Documentation format (markdown, html, json)', { default: 'markdown' })
    .option('--components-dir <dir>', 'Components directory', { default: 'components' })
    .option('--templates-dir <dir>', 'Templates directory', { default: '.' })
    .option('--no-components', 'Disable components documentation')
    .option('--no-templates', 'Disable templates documentation')
    .option('--no-directives', 'Disable directives documentation')
    .option('--extra-content <content>', 'Extra content to include in documentation')
    .example('stx docs --output docs --format html')
    .action(async (options) => {
      try {
        const result = await docsCommand(options)
        if (result) {
          console.log('Documentation generated successfully.')
          process.exit(0)
        }
        else {
          console.error('Documentation generation failed.')
          process.exit(1)
        }
      }
      catch (error) {
        console.error('Error generating documentation:', error)
        process.exit(1)
      }
    })

  cli
    .command('iconify <command>', 'Generate Iconify icon packages')
    .option('--output <dir>', 'Output directory for generated packages', { default: 'packages' })
    .option('--icons <icons>', 'Comma-separated list of specific icons to generate')
    .example('stx iconify list')
    .example('stx iconify generate mdi')
    .example('stx iconify generate lucide --icons home,settings,user')
    .action(async (command: string, options: { output?: string, icons?: string }) => {
      try {
        // Dynamically import the generator to avoid bundle size issues
        const { fetchCollections, generatePackage } = await import('@stacksjs/iconify-generator')

        if (command === 'list') {
          console.log('\n📚 Fetching available icon collections...\n')
          const collections = await fetchCollections()

          const sortedCollections = Object.entries(collections)
            .sort((a, b) => (b[1] as { total: number }).total - (a[1] as { total: number }).total)

          console.log('Available collections:\n')
          for (const [prefix, info] of sortedCollections) {
            const collectionInfo = info as { name: string, total: number }
            console.log(`  ${prefix.padEnd(30)} ${collectionInfo.name} (${collectionInfo.total} icons)`)
          }
          console.log(`\nTotal: ${sortedCollections.length} collections`)
        }
        else if (command.startsWith('generate')) {
          // Extract the prefix from the command or next arg
          const prefix = command === 'generate' ? '' : command.replace('generate:', '').replace('generate-', '').replace('generate', '').trim()

          if (!prefix) {
            console.error('Error: Please specify a collection prefix')
            console.error('Usage: stx iconify generate <prefix> [--icons icon1,icon2,...]')
            process.exit(1)
          }

          const outputDir = options.output || path.join(process.cwd(), 'packages/collections')
          const icons = options.icons ? options.icons.split(',').map(i => i.trim()) : undefined

          await generatePackage(prefix, outputDir, icons)
          console.log('\n✓ Package generated successfully!')
          console.log(`\nTo use the package:`)
          console.log(`  1. cd packages/collections/iconify-${prefix}`)
          console.log(`  2. bun install`)
          console.log(`  3. bun run build`)
        }
        else {
          console.error(`Unknown iconify command: ${command}`)
          console.error('Available commands: list, generate')
          process.exit(1)
        }
      }
      catch (error) {
        console.error('Error:', error instanceof Error ? error.message : String(error))
        process.exit(1)
      }
    })

  cli
    .command('pwa <command>', 'PWA tools - audit configuration and build output')
    .option('--output <dir>', 'Build output directory to audit', { default: 'dist' })
    .example('stx pwa audit')
    .example('stx pwa audit --output build')
    .action(async (command: string, options: { output?: string }) => {
      try {
        if (command === 'audit') {
          const { runPwaAudit, formatAuditResult } = await import('../src/pwa/audit')
          const { loadConfig } = await import('../src/config')

          console.log('\n🔍 Running PWA audit...\n')

          // Load config
          const config = await loadConfig()
          const outputDir = options.output || 'dist'

          // Run audit
          const result = runPwaAudit(config, outputDir)

          // Display results
          console.log(formatAuditResult(result))

          // Exit with error code if critical issues found
          if (result.failed > 0) {
            process.exit(1)
          }
        }
        else {
          console.error(`Unknown pwa command: ${command}`)
          console.error('Available commands: audit')
          process.exit(1)
        }
      }
      catch (error) {
        console.error('Error:', error instanceof Error ? error.message : String(error))
        process.exit(1)
      }
    })

  cli
    .command('dev [file]', 'Start a development server for an STX app or file')
    .option('--port <port>', 'Port to use for the dev server', { default: 3000 })
    // Parity with `stx build --pages` (#1781). Intentionally NO default: an
    // unconditional 'pages' would override `pagesDir` from stx.config.ts, which
    // is how Stacks apps point at views/.
    .option('--pages <dir>', 'Directory containing page templates (default: pagesDir from stx.config.ts, else "pages")')
    .option('--no-watch', 'Disable file watching and auto-reload')
    .option('--native', 'Open in a native desktop window using Zyte')
    .option('--titlebar-hidden', 'Hide the native titlebar but keep the traffic-light buttons (web content draws under a transparent full-size titlebar). Implies --native.')
    .option('--highlight-theme <theme>', 'Syntax highlighting theme for Markdown code blocks', { default: 'github-dark' })
    .option('--no-highlight', 'Disable syntax highlighting for Markdown code blocks')
    .option('--no-highlight-unknown', 'Disable syntax highlighting for unknown languages in Markdown')
    .option('--no-cache', 'Disable caching of parsed files')
    .option('--no-hmr', 'Disable HMR / live-reload script injection (useful for clean network traces)')
    .option('--profile', 'Print per-directive timing for every page render via performanceMonitor')
    .option('--debug-directives', 'Log directive ordering and intermediate template state during rendering')
    .example('stx dev')
    .example('stx dev --port 8080')
    .example('stx dev --pages src/pages')
    .example('stx dev template.stx')
    .example('stx dev components/hero.stx --port 8080')
    .example('stx dev **/*.stx')
    .example('stx dev docs/guide.md')
    .example('stx dev template.stx --native')
    .action(async (filePattern, options) => {
      try {
        // Validate port if provided
        if (options.port !== undefined) {
          const portValidation = validatePort(options.port)
          if (!portValidation.isValid) {
            reportValidationError(portValidation)
          }
          // clapp passes `--port 3456` through as the string "3456".
          // Downstream, findAvailablePort does `startPort + i`, which becomes
          // string concatenation and rolls every port to port * 10 (e.g.
          // "3456" + 0 = "34560"). Coerce once here so all serve* call sites
          // receive a real number.
          options.port = Number.parseInt(String(options.port), 10)
        }

        // Validate timeout if provided
        if (options.timeout !== undefined) {
          const timeoutValidation = validateTimeout(options.timeout)
          if (!timeoutValidation.isValid) {
            reportValidationError(timeoutValidation)
          }
        }

        // Set up markdown options from CLI parameters
        const markdownOptions = {
          syntaxHighlighting: {
            enabled: options.highlight !== false,
            serverSide: true,
            defaultTheme: (options.highlightTheme || 'github-dark') as SyntaxHighlightTheme,
            highlightUnknownLanguages: options.highlightUnknown !== false,
          },
        }

        // If no file provided, use file-based routing (serveApp) on cwd.
        // If a directory is provided (e.g. `stx dev examples/drivly`), serve
        // it as an app — same file-based routing, but rooted at that dir.
        // This is shorthand for `cd <dir> && stx dev`.
        if (!filePattern) {
          const success = await serveApp('.', {
            port: options.port,
            watch: options.watch !== false,
            native: options.native || options.titlebarHidden || false,
            titlebarHidden: options.titlebarHidden === true,
            cache: options.cache !== false,
            hotReload: options.hmr !== false,
            profile: options.profile === true,
            debugDirectives: options.debugDirectives === true,
            // Spread so an omitted --pages stays absent and config wins (#1781)
            ...(options.pages && { pagesDir: options.pages }),
          } as DevServerOptions)

          if (!success) {
            process.exit(1)
          }
          return
        }

        // Treat directory arguments as app roots (not as a single file to serve)
        if (!isGlob(filePattern)) {
          try {
            const fs = await import('node:fs')
            if (fs.existsSync(filePattern) && fs.statSync(filePattern).isDirectory()) {
              const success = await serveApp(filePattern, {
                port: options.port,
                watch: options.watch !== false,
                native: options.native || options.titlebarHidden || false,
                titlebarHidden: options.titlebarHidden === true,
                cache: options.cache !== false,
                hotReload: options.hmr !== false,
                profile: options.profile === true,
                debugDirectives: options.debugDirectives === true,
                ...(options.pages && { pagesDir: options.pages }),
              } as DevServerOptions)

              if (!success) {
                process.exit(1)
              }
              return
            }
          }
          catch { /* fall through to file-mode handling below */ }
        }

        // Check if the input is a glob pattern
        if (isGlob(filePattern)) {
          console.log(`Expanding glob pattern: ${filePattern}`)

          // Use performance monitoring for glob expansion
          const files = await performanceMonitor.timeAsync('glob-expansion', async () => {
            return Array.fromAsync(new Bun.Glob(filePattern).scan({ onlyFiles: true, absolute: true }))
          })

          // Filter to only include supported file types
          const supportedFiles = filePattern.endsWith('.stx')
            ? files.filter(file => file.endsWith('.stx'))
            : filePattern.endsWith('.md')
              ? files.filter(file => file.endsWith('.md'))
              : files.filter(file => file.endsWith('.stx') || file.endsWith('.md'))

          if (supportedFiles.length === 0) {
            console.error(`No STX or Markdown files found matching pattern: ${filePattern}`)
            console.error(`Try using patterns like '*.stx' or 'components/**/*.stx'`)
            process.exit(1)
          }

          // Auto-discover dynamic route files ([param].stx) in subdirectories
          const devBaseDir = filePattern.split('*')[0].replace(/\/$/, '') || '.'
          const devAbsoluteBaseDir = path.resolve(devBaseDir)
          try {
            const devDynamicGlob = new Bun.Glob('**/*.stx')
            const devAllSubFiles = await Array.fromAsync(devDynamicGlob.scan({ cwd: devAbsoluteBaseDir, onlyFiles: true, absolute: true }))
            const devDynamicFiles = devAllSubFiles.filter(f => /\[.+\]/.test(path.basename(f)))
            for (const df of devDynamicFiles) {
              if (!supportedFiles.includes(df)) {
                supportedFiles.push(df)
              }
            }
          }
          catch {
            // ignore dynamic route discovery errors
          }

          console.log(`Found ${supportedFiles.length} ${supportedFiles.length === 1 ? 'file' : 'files'} matching ${filePattern}`)

          // Serve multiple files
          const success = await serveMultipleStxFiles(supportedFiles, {
            port: options.port,
            watch: options.watch !== false,
            native: options.native || options.titlebarHidden || false,
            titlebarHidden: options.titlebarHidden === true,
            markdown: markdownOptions,
            cache: options.cache !== false,
          } as DevServerOptions)

          if (!success) {
            process.exit(1)
          }
        }
        else {
          // Validate single file exists (unless it's a glob)
          if (!isGlob(filePattern)) {
            const fileValidation = validateFileExists(filePattern)
            if (!fileValidation.isValid) {
              reportValidationError(fileValidation)
            }
          }

          // Single file mode
          const success = await serveStxFile(filePattern, {
            port: options.port,
            watch: options.watch !== false,
            native: options.native || options.titlebarHidden || false,
            titlebarHidden: options.titlebarHidden === true,
            markdown: markdownOptions,
            cache: options.cache !== false,
          } as DevServerOptions)

          if (!success) {
            process.exit(1)
          }
        }
      }
      catch (error) {
        console.error('Error starting dev server:', error)
        process.exit(1)
      }
    })

  cli
    .command('a11y [target]', 'Scan .stx files for accessibility issues (directory, file, or glob)')
    .option('--no-recursive', 'Disable recursive scanning of directories')
    .option('--ignore <paths>', 'Comma-separated paths to ignore', { default: '' })
    .option('--json', 'Output results as JSON')
    .option('--output <file>', 'Write results to a file instead of stdout')
    .option('--fix', 'Automatically fix common accessibility issues')
    .example('stx a11y ./templates')
    .example('stx a11y "resources/**/*.stx"')
    .example('stx a11y resources/emails/welcome.stx')
    .example('stx a11y --json --output a11y-report.json')
    .action(async (directory = '.', options) => {
      try {
        console.log(`Scanning ${directory} for accessibility issues...`)

        // Parse ignore paths
        const ignorePaths = options.ignore
          ? options.ignore.split(',').map((p: string) => p.trim())
          : []

        // Scan for issues. Takes a directory, a file, or a glob — whichever was
        // typed. It used to join the argument into a scan pattern, so only a
        // directory worked and the other two shapes matched nothing and were
        // reported as a clean pass (#1918).
        const { results, scannedFiles } = await scanA11yTargets(directory, {
          recursive: options.recursive !== false,
          ignorePaths,
        })

        /*
         * A scan that read nothing has verified nothing.
         *
         * `results` only ever contains files WITH violations, so an empty map
         * meant both "everything is clean" and "nothing matched" — and the
         * success banner was printed for both. That is what let
         * `stx a11y 'resources/**' + '/*.stx'` sit green in CI for the life of a
         * project, indistinguishable from a project with no problems. Non-zero,
         * because a CI step that scanned nothing should not be the one step
         * that never fails.
         */
        if (scannedFiles.length === 0) {
          console.log(`\n  No .stx files matched ${directory}\n`)
          process.exit(1)
        }

        // Count total issues
        const totalFiles = Object.keys(results).length
        const totalIssues = Object.values(results).reduce(
          (sum, issues) => sum + issues.length,
          0,
        )

        // Format and output results
        if (options.json) {
          const jsonOutput = JSON.stringify(results, null, 2)

          if (options.output) {
            await Bun.write(options.output, jsonOutput)
            console.log(`A11y scan results written to ${options.output}`)
          }
          else {
            console.log(jsonOutput)
          }
        }
        else {
          // User-friendly console output
          if (totalFiles === 0) {
            // Says how many files were read, so a clean pass is distinguishable
            // from a scan that never happened (#1918).
            console.log(`\u2713 No accessibility issues found in ${scannedFiles.length} file(s)!`)
          }
          else {
            console.log(`Found ${totalIssues} accessibility issues in ${totalFiles} files:\n`)

            for (const [file, issues] of Object.entries(results)) {
              const relativePath = path.relative(process.cwd(), file)
              console.log(`\n${relativePath} (${issues.length} issues):`)

              for (const issue of issues) {
                console.log(`  • ${issue.impact.toUpperCase()}: ${issue.message}`)
                console.log(`    ${issue.help}`)
                if (issue.helpUrl) {
                  console.log(`    More info: ${issue.helpUrl}`)
                }
                console.log(`    Element: ${issue.element.substring(0, 100)}${issue.element.length > 100 ? '...' : ''}`)
                console.log('')
              }
            }

            console.log(`\nTotal: ${totalIssues} issues in ${totalFiles} files`)

            if (options.output) {
              // Create a simple HTML report
              const htmlReport = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>STX Accessibility Report</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; line-height: 1.6; max-width: 1200px; margin: 0 auto; padding: 20px; }
    h1 { color: #333; }
    .summary { margin-bottom: 30px; padding: 15px; background: #f5f5f5; border-radius: 5px; }
    .file { margin-bottom: 30px; border: 1px solid #ddd; border-radius: 5px; overflow: hidden; }
    .file-header { padding: 10px 15px; background: #eee; font-weight: bold; border-bottom: 1px solid #ddd; }
    .issue { padding: 15px; border-bottom: 1px solid #eee; }
    .issue:last-child { border-bottom: none; }
    .issue-impact { display: inline-block; padding: 2px 8px; border-radius: 3px; font-size: 12px; font-weight: bold; color: white; margin-right: 10px; }
    .critical { background-color: #d00; }
    .serious { background-color: #f50; }
    .moderate { background-color: #e90; }
    .minor { background-color: #0a7; }
    .issue-element { font-family: monospace; padding: 8px; background: #f5f5f5; margin-top: 10px; border-radius: 3px; overflow: auto; }
    .help-url { font-size: 14px; }
  </style>
</head>
<body>
  <h1>STX Accessibility Report</h1>

  <div class="summary">
    <p>Found ${totalIssues} accessibility issues in ${totalFiles} files</p>
    <p>Generated on ${new Date().toLocaleString()}</p>
  </div>

  ${Object.entries(results).map(([file, issues]) => `
    <div class="file">
      <div class="file-header">${path.relative(process.cwd(), file)} (${issues.length} issues)</div>
      ${issues.map(issue => `
        <div class="issue">
          <span class="issue-impact ${issue.impact}">${issue.impact.toUpperCase()}</span>
          <strong>${issue.message}</strong>
          <p>${issue.help}</p>
          ${issue.helpUrl ? `<a class="help-url" href="${issue.helpUrl}" target="_blank">More information</a>` : ''}
          <pre class="issue-element">${issue.element.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</pre>
        </div>
      `).join('')}
    </div>
  `).join('')}
</body>
</html>
              `.trim()

              await Bun.write(options.output, htmlReport)
              console.log(`A11y scan results written to ${options.output}`)
            }
          }
        }

        // Exit with error code if issues found
        process.exit(totalIssues > 0 ? 1 : 0)
      }
      catch (error) {
        console.error('Error scanning for accessibility issues:', error)
        process.exit(1)
      }
    })

  // ==========================================================================
  // Component Library Build Command
  // ==========================================================================
  cli
    .command('components:build [input]', 'Compile .stx files into a progressive web component library')
    .option('--out <dir>', 'Output directory', { default: 'dist/components' })
    .option('--prefix <name>', 'Prefix for inferred custom-element tags', { default: 'stx' })
    .option('--shadow', 'Use open Shadow DOM by default')
    .option('--no-progressive', 'Always render client templates on connection')
    .option('--no-manifest', 'Skip custom-elements.json generation')
    .option('--no-types', 'Skip TypeScript and JSX declarations')
    .option('--no-css', 'Skip CSS output')
    .option('--no-bundle', 'Skip bundle.js generation')
    .option('--no-minify', 'Do not minify bundle.js and CSS')
    .option('--sourcemap', 'Generate an external bundle source map')
    .example('stx components:build components --out dist --prefix acme')
    .example('stx components:build src/components --shadow --sourcemap')
    .action(async (input: string | undefined, options: Record<string, any>) => {
      try {
        const result = await buildComponentLibrary({
          inputDir: input || 'components',
          outputDir: options.out,
          prefix: options.prefix,
          shadowDOM: options.shadow ? 'open' : false,
          progressive: options.progressive !== false,
          manifest: options.manifest !== false,
          declarations: options.types !== false,
          css: options.css !== false,
          bundle: options.bundle !== false,
          minify: options.minify !== false,
          sourcemap: options.sourcemap ? 'external' : false,
        })
        console.log(`Built ${result.components.length} web component${result.components.length === 1 ? '' : 's'} to ${path.resolve(options.out)}`)
        console.log(`Generated ${result.files.length} files (${(result.totalBytes / 1024).toFixed(1)} kB)`)
        for (const component of result.components) console.log(`  ${component.tag} <- ${path.relative(process.cwd(), component.source)}`)
      }
      catch (error) {
        console.error(`Component library build failed: ${(error as Error).message}`)
        process.exit(1)
      }
    })

  // ==========================================================================
  // Build Command - Static Site Generation (SSG)
  // ==========================================================================
  cli
    .command('build [input]', 'Generate static HTML files from STX templates (SSG)')
    .option('--pages <dir>', 'Directory containing page templates', { default: 'pages' })
    .option('--out <dir>', 'Output directory for generated files', { default: 'dist' })
    .option('--domain <url>', 'Site domain for absolute URLs (e.g., https://example.com)')
    .option('--base <path>', 'Base URL path for the site', { default: '/' })
    .option('--sitemap', 'Generate sitemap.xml', { default: true })
    .option('--no-sitemap', 'Disable sitemap generation')
    .option('--rss', 'Generate RSS feed')
    .option('--minify', 'Minify HTML output', { default: true })
    .option('--no-minify', 'Disable HTML minification')
    .option('--no-cache', 'Disable build caching')
    .option('--clean', 'Clean output directory before build', { default: true })
    .option('--no-clean', 'Keep existing files in output directory')
    .option('--concurrency <n>', 'Parallel page generation limit', { default: '10' })
    .option('--public <dir>', 'Directory with static assets to copy', { default: 'public' })
    .option('--trailing-slash', 'Add trailing slashes to URLs')
    .option('--verbose', 'Show detailed build output')
    .option('--port <number>', 'Development server port for preview')
    .option('--timeout <ms>', 'Build timeout in milliseconds')
    .example('stx build')
    .example('stx build --pages src/pages --out public')
    .example('stx build --domain https://example.com --sitemap')
    .example('stx build --no-minify --verbose')
    .action(async (input: string | undefined, options: {
      pages: string
      out: string
      domain?: string
      base: string
      sitemap: boolean
      rss?: boolean
      minify: boolean
      cache?: boolean
      clean: boolean
      concurrency: string
      public: string
      trailingSlash?: boolean
      verbose?: boolean
      port?: string
      timeout?: string
    }) => {
      try {
        const startTime = performance.now()

        // Validate port if provided
        if (options.port !== undefined) {
          const port = Number.parseInt(options.port, 10)
          if (port < 1024 || port > 65535) {
            if (port < 1024) {
              console.error(`\n  Port must be between 1024 and 65535`)
              console.error(`\n  suggestion: Try using a port between 1024 and 65535 (e.g., --port 3000)`)
            }
else {
              console.error(`\n  Port must be between 1024 and 65535`)
            }
            process.exit(1)
          }
        }

        // Validate timeout if provided
        if (options.timeout !== undefined) {
          const timeout = Number.parseInt(options.timeout, 10)
          if (Number.isNaN(timeout)) {
            console.error(`\n  Timeout must be a valid number`)
            process.exit(1)
          }
        }

        // If a specific input file is provided, validate it
        if (input) {
          const inputPath = path.resolve(input)
          if (!fs.existsSync(inputPath)) {
            console.error(`\n  File not found: ${input}`)
            process.exit(1)
          }
          if (!input.endsWith('.stx')) {
            console.error(`\n  File must have .stx extension: ${input}`)
            process.exit(1)
          }
        }

        const pagesDir = path.resolve(options.pages)
        const outputDir = path.resolve(options.out)

        // Check if pages directory exists (only if no specific input file)
        if (!input && !fs.existsSync(pagesDir)) {
          console.error(`\n  Pages directory not found: ${pagesDir}`)
          console.log(`\n  Create a 'pages' directory with .stx files, or use --pages to specify a different directory.`)
          process.exit(1)
        }

        // Auto-detect SSG vs SSR from <script server> presence and dispatch
        const { buildApp } = await import('../src/build')

        // The registry is module-level, so a long-lived process (watch mode, a
        // test run) would otherwise carry a previous build's failures into this
        // one and fail a build that is now clean.
        clearBundleFailures()

        const result = await buildApp({
          root: input ? path.dirname(input) : undefined,
          debug: options.verbose,
          ssg: {
            pagesDir: options.pages,
            outputDir: options.out,
            domain: options.domain,
            baseUrl: options.base,
            sitemap: options.sitemap,
            rss: options.rss,
            minify: options.minify,
            cache: options.cache !== false,
            cleanOutput: options.clean,
            concurrency: Number.parseInt(options.concurrency, 10) || 10,
            publicDir: options.public,
            trailingSlash: options.trailingSlash,
            generate404: true,
            hooks: options.verbose ? {
              onPageStart: (route: string) => console.log(`    Generating: ${route}`),
              onPageEnd: (route: string, html: string) => console.log(`    Generated: ${route} (${html.length} bytes)`),
              onError: (error: Error, route?: string) => console.error(`    Error in ${route}: ${error.message}`),
            } : undefined,
          },
          ssr: {
            outputDir: options.out === 'dist' ? '.output' : options.out,
            debug: options.verbose,
          },
        })

        const buildTime = ((performance.now() - startTime) / 1000).toFixed(2)

        if (result.mode === 'ssr' && result.ssr) {
          console.log(`\n  Build complete! (SSR)\n`)
          console.log(`    Pages compiled: ${result.ssr.pageCount}`)
          console.log(`    Output: ${result.ssr.outputDir}`)
          console.log(`    Duration: ${buildTime}s\n`)
        }
        else if (result.ssg) {
          console.log(`\n  Build complete! (SSG)\n`)
          console.log(`    Pages generated: ${result.ssg.successCount}`)
          if (result.ssg.failedCount > 0) console.log(`    Failed: ${result.ssg.failedCount}`)
          if (result.ssg.cachedCount > 0) console.log(`    From cache: ${result.ssg.cachedCount}`)
          if (result.ssg.sitemapPath) console.log(`    Sitemap: ${path.relative(process.cwd(), result.ssg.sitemapPath)}`)
          if (result.ssg.rssPath) console.log(`    RSS: ${path.relative(process.cwd(), result.ssg.rssPath)}`)
          console.log(`    Build time: ${buildTime}s`)
          console.log(`    Output: ${path.relative(process.cwd(), options.out || 'dist')}/\n`)

          if (result.ssg.errors.length > 0) {
            console.log('  Errors:')
            for (const error of result.ssg.errors) {
              console.error(`    ${error.route}: ${error.error}`)
            }
            console.log('')
          }

          if (options.verbose && result.ssg.pages.length > 0 && result.ssg.pages.length <= 20) {
            console.log('  Generated pages:')
            for (const page of result.ssg.pages) {
              const relativePath = path.relative(process.cwd(), page.outputPath)
              const sizeKb = (page.size / 1024).toFixed(1)
              console.log(`    ${relativePath} (${sizeKb} KB)${page.cached ? ' [cached]' : ''}`)
            }
            console.log('')
          }

          // A client-script bundle failure is not a render failure, so it never
          // reached ssg.failedCount: the bundler warns, falls back to shipping
          // the ORIGINAL unbundled source so the page still renders, and returns
          // a string like nothing happened. The build then exited 0 and CI
          // published a page whose imports never resolve and whose bindings
          // silently do nothing. See #1884.
          const bundleFailures = getBundleFailures()
          if (bundleFailures.length > 0) {
            console.error(`\n  ${bundleFailures.length} client script(s) failed to bundle:\n`)
            for (const failure of bundleFailures)
              console.error(`    ${path.relative(process.cwd(), failure.filePath)}\n      ${failure.message}\n`)
            console.error(`  The unbundled source would have been shipped. Refusing to report success.\n`)
            process.exit(1)
          }

          if (result.ssg.failedCount > 0) {
            console.error(`\n  Build completed with ${result.ssg.failedCount} error(s). Fix the issues above and try again.\n`)
            process.exit(1)
          }

          console.log(`  To preview locally:`)
          console.log(`    cd ${options.out || 'dist'} && npx serve\n`)
        }
      }
      catch (error) {
        console.error('\n  Build failed:', error instanceof Error ? error.message : String(error))
        process.exit(1)
      }
    })

  // Start production server
  cli
    .command('start', 'Start the production server (serves pre-built .output/)')
    .option('--port <number>', 'Server port', { default: '3000' })
    .option('--output <dir>', 'Output directory from stx build', { default: '.output' })
    .example('stx start')
    .example('stx start --port 8080')
    .action(async (options: { port: string, output: string }) => {
      try {
        const outputDir = path.resolve(options.output)
        if (!fs.existsSync(path.join(outputDir, 'manifest.json'))) {
          console.error('\n  No production build found. Run `stx build --out .output` first.\n')
          process.exit(1)
        }
        const { startProductionServer } = await import('../src/production-server')
        await startProductionServer({
          outputDir,
          port: Number.parseInt(options.port, 10) || 3000,
        })
      }
      catch (error) {
        console.error('\n  Failed to start production server:', error instanceof Error ? error.message : String(error))
        process.exit(1)
      }
    })

  // Deploy command
  cli
    .command('deploy [directory]', 'Deploy built site to Netlify')
    .option('--site-id <id>', 'Netlify site ID (or set NETLIFY_SITE_ID env var)')
    .option('--token <token>', 'Auth token (or set NETLIFY_AUTH_TOKEN env var)')
    .option('--production', 'Deploy to production (default: draft preview)')
    .option('--message <msg>', 'Deploy message/title')
    .option('--no-build', 'Skip build step before deploy')
    .option('--open', 'Open deployed URL in browser')
    .option('--dry-run', 'Preview deployment without uploading')
    .option('--init', 'Initialize Netlify configuration for this project')
    .example('stx deploy')
    .example('stx deploy --production')
    .example('stx deploy dist --site-id my-site-abc123')
    .example('stx deploy --init')
    .example('stx deploy --dry-run')
    .action(async (directory: string | undefined, options: {
      siteId?: string
      token?: string
      production?: boolean
      message?: string
      build?: boolean
      open?: boolean
      dryRun?: boolean
      init?: boolean
    }) => {
      try {
        const { deploy, initNetlify, DeployError } = await import('../src/deploy')

        console.log(`\x1B[1mstx deploy\x1B[0m \x1B[2mv${version}\x1B[0m`)

        // Init mode
        if (options.init) {
          console.log('\n📝 Initializing Netlify configuration...\n')

          const result = await initNetlify({
            directory: directory || process.cwd(),
            siteId: options.siteId,
          })

          console.log(`✓ Created ${result.configPath}`)
          if (result.siteId) {
            console.log(`✓ Saved site ID to .env.local`)
          }
          console.log('\nYou can now deploy with: stx deploy')
          return
        }

        // Build first if not disabled
        if (options.build !== false) {
          console.log('\n🔨 Building project...')
          const buildProcess = Bun.spawn(['bun', 'run', 'build'], {
            stdio: ['inherit', 'inherit', 'inherit'],
            cwd: process.cwd(),
          })
          const exitCode = await buildProcess.exited
          if (exitCode !== 0) {
            console.error('❌ Build failed')
            process.exit(1)
          }
          console.log('✓ Build complete\n')
        }

        // Deploy
        console.log('🚀 Deploying to Netlify...\n')

        const result = await deploy({
          directory: directory || 'dist',
          siteId: options.siteId,
          token: options.token,
          production: options.production,
          message: options.message,
          build: false, // We already built above
          open: options.open,
          dryRun: options.dryRun,
          onProgress: (status) => {
            if (status.stage === 'upload' && status.percent !== undefined) {
              process.stdout.write(`\r  Uploading: ${status.percent}%`)
              if (status.percent === 100) {
                process.stdout.write('\n')
              }
            }
          },
        })

        if (result.success) {
          console.log('\n✓ Deployed successfully!\n')
          console.log(`  ${options.dryRun ? 'Would deploy' : 'Draft URL'}:  ${result.url}`)
          if (result.siteUrl) {
            console.log(`  Site URL:   ${result.siteUrl}`)
          }
          if (!options.dryRun) {
            console.log(`\n  Deploy ID:  ${result.deployId}`)
            console.log(`  Duration:   ${(result.duration / 1000).toFixed(1)}s`)
            console.log(`  Files:      ${result.filesUploaded}`)
          }
        }
      }
      catch (error) {
        if (error instanceof Error && error.name === 'DeployError') {
          console.error(`\n❌ ${error.message}`)
          process.exit(1)
        }
        console.error('\n❌ Deploy failed:', error instanceof Error ? error.message : String(error))
        process.exit(1)
      }
    })

  // Images command
  cli
    .command('images <input>', 'Optimize images for production')
    .option('-o, --output <dir>', 'Output directory', { default: 'dist/images' })
    .option('-w, --widths <sizes>', 'Output widths (comma-separated)', { default: '320,640,768,1024,1280,1536,1920' })
    .option('-f, --formats <types>', 'Output formats (comma-separated)', { default: 'webp,jpeg' })
    .option('-q, --quality <n>', 'Output quality (1-100)', { default: '80' })
    .option('--placeholder <type>', 'Placeholder type: blur, dominant-color, none', { default: 'none' })
    .option('--dry-run', 'Preview without processing')
    .option('--verbose', 'Show detailed output')
    .example('stx images public/images')
    .example('stx images public/images -o dist/images')
    .example('stx images public/images --widths 640,1024,1920')
    .example('stx images public/images --formats webp,avif')
    .example('stx images public/images --quality 85')
    .example('stx images public/images --dry-run')
    .action(async (input: string, options: {
      output: string
      widths: string
      formats: string
      quality: string
      placeholder: string
      dryRun?: boolean
      verbose?: boolean
    }) => {
      try {
        const {
          optimizeDirectory,
          isSharpAvailable,
          formatSize,
        } = await import('../src/image-optimization')
        const fs = await import('node:fs')
        const path = await import('node:path')

        console.log(`\x1B[1mstx images\x1B[0m \x1B[2mv${version}\x1B[0m`)

        // Check sharp availability
        const hasSharp = await isSharpAvailable()
        if (!hasSharp) {
          console.error('\n❌ sharp is required for image optimization.')
          console.log('\nInstall sharp with:')
          console.log('  bun add sharp')
          process.exit(1)
        }

        // Parse options
        const widths = options.widths.split(',').map(w => Number.parseInt(w.trim(), 10)).filter(w => !Number.isNaN(w))
        const formats = options.formats.split(',').map(f => f.trim().toLowerCase()) as ('webp' | 'avif' | 'jpeg' | 'png')[]
        const quality = Number.parseInt(options.quality, 10) || 80
        const placeholder = options.placeholder as 'blur' | 'dominant-color' | 'none'

        // Validate input directory
        const inputPath = path.resolve(input)
        if (!fs.existsSync(inputPath)) {
          console.error(`\n❌ Input directory not found: ${inputPath}`)
          process.exit(1)
        }

        const stats = fs.statSync(inputPath)
        if (!stats.isDirectory()) {
          console.error(`\n❌ Input must be a directory: ${inputPath}`)
          process.exit(1)
        }

        console.log(`\n📸 Input:   ${inputPath}`)
        console.log(`📁 Output:  ${path.resolve(options.output)}`)
        console.log(`📐 Widths:  ${widths.join(', ')}`)
        console.log(`🎨 Formats: ${formats.join(', ')}`)
        console.log(`✨ Quality: ${quality}`)

        if (options.dryRun) {
          console.log('\n🔍 Dry run mode - no files will be written\n')

          // Collect and count images
          const collectImages = async (dir: string): Promise<string[]> => {
            const images: string[] = []
            const entries = await fs.promises.readdir(dir, { withFileTypes: true })

            for (const entry of entries) {
              const fullPath = path.join(dir, entry.name)
              if (entry.isDirectory()) {
                images.push(...(await collectImages(fullPath)))
              }
              else if (/\.(jpg|jpeg|png|webp|avif|gif)$/i.test(entry.name)) {
                images.push(fullPath)
              }
            }
            return images
          }

          const images = await collectImages(inputPath)
          console.log(`Found ${images.length} images:`)

          for (const img of images) {
            const relPath = path.relative(inputPath, img)
            const stats = fs.statSync(img)
            console.log(`  ${relPath} (${formatSize(stats.size)})`)
          }

          const expectedVariants = images.length * widths.length * formats.length
          console.log(`\nWould generate ~${expectedVariants} image variants`)
          return
        }

        console.log('\n⏳ Optimizing images...\n')

        const result = await optimizeDirectory(inputPath, options.output, {
          widths,
          formats,
          quality,
          placeholder,
          verbose: options.verbose,
        })

        console.log('\n✓ Optimization complete!\n')
        console.log(`  Images processed: ${result.stats.optimizedImages}/${result.stats.totalImages}`)
        console.log(`  Variants created: ${result.stats.variants}`)

        if (result.stats.savedBytes > 0) {
          console.log(`  Estimated savings: ~${formatSize(result.stats.savedBytes)}`)
        }
      }
      catch (error) {
        console.error('\n❌ Image optimization failed:', error instanceof Error ? error.message : String(error))
        process.exit(1)
      }
    })

  // Bundle analyzer command
  cli
    .command('bundle [directory]', 'Analyze bundle size and composition')
    .option('-o, --output <file>', 'Output file path')
    .option('--json', 'Output as JSON')
    .option('--text', 'Output as text summary')
    .option('--markdown', 'Output as Markdown')
    .option('--no-open', 'Do not open HTML report in browser')
    .option('--no-gzip', 'Do not show gzip sizes')
    .option('--threshold <size>', 'Fail if total size exceeds threshold (e.g., 500KB, 1MB)')
    .option('--top <n>', 'Number of top modules to show', { default: '20' })
    .example('stx bundle')
    .example('stx bundle dist/')
    .example('stx bundle dist/ --json')
    .example('stx bundle dist/ --text')
    .example('stx bundle dist/ --threshold 500KB')
    .example('stx bundle dist/ --no-open')
    .action(async (directory: string | undefined, options: {
      output?: string
      json?: boolean
      text?: boolean
      markdown?: boolean
      open?: boolean
      gzip?: boolean
      threshold?: string
      top?: string
    }) => {
      try {
        const { analyze, formatBytes, parseSize } = await import('../src/bundle-analyzer')
        const path = await import('node:path')

        console.log(`\x1B[1mstx bundle\x1B[0m \x1B[2mv${version}\x1B[0m`)

        const buildDir = directory || 'dist'
        const resolvedDir = path.resolve(buildDir)

        // Check if directory exists
        const fs = await import('node:fs')
        if (!fs.existsSync(resolvedDir)) {
          console.error(`\n❌ Directory not found: ${resolvedDir}`)
          console.log('\nRun `stx build` first to generate build output.')
          process.exit(1)
        }

        // Determine format
        let format: 'html' | 'json' | 'text' | 'markdown' = 'html'
        if (options.json) format = 'json'
        else if (options.text) format = 'text'
        else if (options.markdown) format = 'markdown'

        console.log(`\n📦 Analyzing: ${resolvedDir}`)

        const result = await analyze({
          directory: resolvedDir,
          output: options.output,
          format,
          open: options.open !== false && format === 'html',
          gzip: options.gzip !== false,
          threshold: options.threshold,
          topModules: Number.parseInt(options.top || '20', 10),
          recommendations: true,
        })

        // Output results
        if (format === 'html') {
          console.log(`\n✓ Report generated: ${result.outputPath}`)
          if (options.open !== false) {
            console.log('  Opening in browser...')
          }
        }
        else {
          console.log(result.report)
        }

        // Check threshold
        if (result.exceedsThreshold) {
          const threshold = options.threshold!
          console.error(`\n❌ Bundle size (${formatBytes(result.stats.totalSize)}) exceeds threshold (${threshold})`)
          process.exit(1)
        }

        // Summary
        if (format === 'html') {
          console.log(`\n📊 Summary:`)
          console.log(`   Total Size:  ${formatBytes(result.stats.totalSize)}`)
          console.log(`   Gzip Size:   ${formatBytes(result.stats.totalGzipSize)}`)
          console.log(`   Modules:     ${result.stats.moduleCount}`)
          console.log(`   Chunks:      ${result.stats.chunks.length}`)
          if (result.stats.duplicates.length > 0) {
            console.log(`   Duplicates:  ${result.stats.duplicates.length}`)
          }
        }
      }
      catch (error) {
        console.error('\n❌ Bundle analysis failed:', error instanceof Error ? error.message : String(error))
        process.exit(1)
      }
    })

  cli
    .command('test [patterns...]', 'Run tests with Bun test runner and browser environment')
    .option('--watch', 'Watch for changes and rerun tests')
    .option('--filter <pattern>', 'Only run tests matching the given pattern')
    .option('--reporter <reporter>', 'Test reporter to use: default or junit (junit requires Bun v1.0+)', { default: 'default' })
    .option('--timeout <ms>', 'Test timeout in milliseconds', { default: 5000 })
    .option('--coverage', 'Enable code coverage')
    .option('--ui', 'Coming soon')
    .option('--verbose', 'Show verbose output including test command')
    .example('stx test')
    .example('stx test packages/stx/test/')
    .example('stx test **/*.test.ts --verbose')
    .example('stx test --filter "should process"')
    .example('stx test --watch --verbose')
    .example('stx test --reporter junit')
    .action(async (patterns: string[], options: TestCommandOptions) => {
      try {
        console.log(`\x1B[1mstx test\x1B[0m \x1B[2mv${version} (${gitHash})\x1B[0m`)

        // Validate timeout if provided
        if (options.timeout) {
          const timeoutValidation = validateTimeout(options.timeout)
          if (!timeoutValidation.isValid) {
            reportValidationError(timeoutValidation)
          }
        }

        // Convert patterns to array if it's a string
        const patternArray = typeof patterns === 'string' ? [patterns] : patterns || []

        // Default to finding all test files if no patterns specified
        if (patternArray.length === 0) {
          // Common test file patterns
          patternArray.push('**/*.test.ts', '**/*.test.js', '**/*.spec.ts', '**/*.spec.js')
        }

        if (options.verbose) {
          console.log('Test patterns:', patternArray)
          console.log('Options:', JSON.stringify({
            watch: options.watch || false,
            filter: options.filter || 'none',
            reporter: options.reporter || 'default',
            timeout: options.timeout || 5000,
            coverage: options.coverage || false,
            ui: options.ui || false,
          }, null, 2))
        }

        // Run tests with provided patterns and options
        const success = await performanceMonitor.timeAsync('test-execution', () =>
          runTests(patternArray, options)
        )

        // Exit with appropriate code based on test results
        if (!success && !options.watch) {
          process.exit(1)
        }
      }
      catch (error) {
        console.error('Error running tests:', error)
        process.exit(1)
      }
    })

  cli
    .command('init [file]', 'Create a new STX file')
    .alias('new')
    .option('--force', 'Overwrite existing file')
    .option('--template <file>', 'Path to a template file to use as a base')
    .example('stx init')
    .example('stx init page.stx')
    .example('stx new contact.stx')
    .example('stx new components/button.stx --template examples/components/button.stx')
    .action(async (file = 'index.stx', options) => {
      try {
        const success = await initFile(file, {
          force: options.force,
          template: options.template,
        })

        if (success) {
          console.log(`\n✨ Successfully created file: ${file}`)
          console.log(`\nTo view it in the development server:`)
          console.log(`  stx dev ${file}\n`)
        }
        else {
          console.error(`\n❌ Failed to create file: ${file}`)
          process.exit(1)
        }
      }
      catch (error) {
        console.error('Error creating file:', error)
        process.exit(1)
      }
    })

  cli
    .command('format [patterns...]', 'Format STX and Markdown files automatically')
    .option('--check', 'Check if files are formatted (exit with error if not)')
    .option('--write', 'Write formatted files back to disk (default)')
    .option('--diff', 'Show diff of changes that would be made')
    .option('--ignore <patterns>', 'Comma-separated patterns to ignore')
    .option('--max-attributes-per-line <count>', 'Maximum attributes per line on a component or HTML opening tag before wrapping')
    .example('stx format')
    .example('stx format **/*.stx')
    .example('stx format **/*.md')
    .example('stx format **/*.{stx,md}')
    .example('stx format --check')
    .example('stx format --max-attributes-per-line 3')
    .example('stx format --diff --ignore node_modules/**')
    .action(async (patterns: string[], options: {
      check?: boolean
      write?: boolean
      diff?: boolean
      ignore?: string
      maxAttributesPerLine?: string | number
    }) => {
      try {
        // Validate mutually exclusive options
        if (options.check && options.write) {
          console.error('❌ Options --check and --write are mutually exclusive')
          console.error('💡 Use --check to verify formatting or --write to apply changes, but not both')
          process.exit(1)
        }

        const patternArray = patterns && patterns.length > 0 ? patterns : ['**/*.stx', '**/*.md']
        const ignorePatterns = options.ignore ? options.ignore.split(',').map(p => p.trim()) : ['node_modules/**', 'dist/**', '.git/**']

        let allFiles: string[] = []

        // Expand all patterns
        for (const pattern of patternArray) {
          const files = await Array.fromAsync(new Bun.Glob(pattern).scan({ onlyFiles: true, absolute: true }))
          allFiles.push(...files.filter(f => f.endsWith('.stx') || f.endsWith('.md')))
        }

        // Remove ignored files
        allFiles = allFiles.filter(file => {
          return !ignorePatterns.some(ignore => {
            // Convert glob pattern to regex for matching
            const regexPattern = ignore.replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*')
            return new RegExp(regexPattern).test(file)
          })
        })

        if (allFiles.length === 0) {
          console.log('No STX or Markdown files found to format.')
          return
        }

        const stxFiles = allFiles.filter(f => f.endsWith('.stx'))
        const mdFiles = allFiles.filter(f => f.endsWith('.md'))

        console.log(`Formatting ${allFiles.length} files (${stxFiles.length} .stx, ${mdFiles.length} .md)...`)

        let formattedCount = 0
        let errorCount = 0

        const parsedMaxAttrs = options.maxAttributesPerLine !== undefined
          ? Number(options.maxAttributesPerLine)
          : undefined
        const formatterOpts = parsedMaxAttrs !== undefined && Number.isFinite(parsedMaxAttrs) && parsedMaxAttrs >= 1
          ? { maxAttributesPerLine: Math.floor(parsedMaxAttrs) }
          : {}

        for (const file of allFiles) {
          try {
            const content = await Bun.file(file).text()
            const isMarkdown = file.endsWith('.md')
            const formatted = isMarkdown
              ? formatMarkdownContent(content, formatterOpts)
              : formatStxContent(content, formatterOpts)

            if (content !== formatted) {
              if (options.check) {
                console.log(`❌ ${path.relative(process.cwd(), file)} needs formatting`)
                errorCount++
              }
else if (options.diff) {
                console.log(`\n📝 ${path.relative(process.cwd(), file)}:`)
                // Simple diff display (could be enhanced with a proper diff library)
                console.log('--- Original')
                console.log('+++ Formatted')
                // This is a basic diff - in a real implementation you'd use a proper diff library
                console.log(`@@ Changes in ${path.basename(file)} @@`)
                console.log('+ Formatted content would be applied')
              }
else {
                await Bun.write(file, formatted)
                console.log(`✅ Formatted ${path.relative(process.cwd(), file)}`)
                formattedCount++
              }
            }
          }
catch (error) {
            console.error(`❌ Error formatting ${path.relative(process.cwd(), file)}:`, error)
            errorCount++
          }
        }

        if (options.check && errorCount > 0) {
          console.log(`\n${errorCount} files need formatting. Run 'stx format' to fix.`)
          process.exit(1)
        }
else if (!options.check && !options.diff) {
          console.log(`✨ Formatted ${formattedCount} files successfully`)
        }
      }
catch (error) {
        console.error('Error formatting files:', error)
        process.exit(1)
      }
    })

  cli
    .command('perf [command...]', 'Show performance statistics for STX operations')
    .option('--clear', 'Clear performance statistics')
    .option('--json', 'Output as JSON')
    .example('stx perf')
    .example('stx perf --clear')
    .example('stx perf --json')
    .action(async (command: string[], options: { clear?: boolean, json?: boolean }) => {
      try {
        if (options.clear) {
          performanceMonitor.clear()
          console.log('✅ Performance statistics cleared')
          return
        }

        const stats = performanceMonitor.getStats()

        if (Object.keys(stats).length === 0) {
          if (options.json) {
            console.log(JSON.stringify({}, null, 2))
            return
          }
          console.log('No performance data available. Run some STX commands first.')
          return
        }

        if (options.json) {
          console.log(JSON.stringify(stats, null, 2))
        }
else {
          console.log('\n📊 STX Performance Statistics\n')

          for (const [operation, metrics] of Object.entries(stats)) {
            console.log(`🔧 ${operation}:`)
            console.log(`   Count: ${metrics.count}`)
            console.log(`   Average: ${metrics.avgTime.toFixed(2)}ms`)
            console.log(`   Total: ${metrics.totalTime.toFixed(2)}ms`)
            console.log(`   Min: ${metrics.minTime.toFixed(2)}ms`)
            console.log(`   Max: ${metrics.maxTime.toFixed(2)}ms`)
            console.log('')
          }
        }
      }
catch (error) {
        console.error('Error showing performance stats:', error)
        process.exit(1)
      }
    })

  cli
    .command('typecheck [patterns...]', 'Type-check the TypeScript inside .stx script blocks')
    .option('--no-client', 'Skip <script client> and bare <script> blocks')
    .option('--no-server', 'Skip <script server> blocks')
    .option('--no-templates', 'Skip {{ }} and directive expressions in the markup')
    .option('--lib <path>', 'Extra ambient declaration file (repeatable)')
    .example('stx typecheck')
    .example('stx typecheck "resources/views/**/*.stx"')
    .action(async (patterns: string[] | undefined, options: { client?: boolean, server?: boolean, templates?: boolean, lib?: string | string[] }) => {
      const { formatTypecheckDiagnostics, typecheckStxFiles } = await import('../src/typecheck')
      const { resolveStxTargets } = await import('../src/resolve-stx-targets')

      // A single positional arrives as a bare string, not a one-element array,
      // and `for…of` over a string iterates its CHARACTERS — so an unnormalised
      // value silently globbed for "g", "o", "o", "d" and matched nothing.
      const normalized = Array.isArray(patterns) ? patterns : (patterns ? [patterns] : [])
      const globs = normalized.length ? normalized : ['**/*.stx']
      // A directory now works here too. `typecheck` took a glob and `a11y` took
      // a directory, and each was silent about the shape it did not accept —
      // one resolver so neither can be (#1918).
      const files = await resolveStxTargets(globs)

      // A check that read nothing verified nothing (#1918), so it cannot pass.
      if (files.length === 0) {
        console.log(`\n  No .stx files matched ${globs.join(', ')}\n`)
        process.exit(1)
      }

      /*
       * Read from argv, because the parser keeps only the last `--lib`.
       *
       * `--lib` is documented as repeatable and the `Array.isArray` branch that
       * used to be here could never run — the parser collapses repeats to a
       * string, for `<path>`, `<path...>` and `[path...]` alike. A project
       * splitting its ambient declarations across two files silently got
       * whichever it listed last (#1925, #1926).
       *
       * Falls back to the parsed value so a programmatic caller that never
       * touched argv still works.
       */
      const repeated = collectRepeatedFlag(process.argv, '--lib')
      const extraLibs = repeated.length > 0
        ? repeated
        : (options.lib ? (Array.isArray(options.lib) ? options.lib : [options.lib]) : [])
      const result = await typecheckStxFiles(files, {
        client: options.client !== false,
        server: options.server !== false,
        templates: options.templates !== false,
        extraLibs,
      })

      /*
       * The checker failed rather than the code being clean (#1906).
       *
       * Printed before the counts and exits 2, so it cannot be mistaken for a
       * pass: the counts are still accurate about what was SUBMITTED, which is
       * precisely why "0 errors" beside them read as success when tsc had in
       * fact aborted.
       */
      if (result.failure) {
        console.error(`\n  Type-check did not run.\n\n  ${result.failure.split('\n').join('\n  ')}\n`)
        process.exit(2)
      }

      const errors = result.diagnostics.filter(d => d.category === 'error')
      if (result.diagnostics.length > 0)
        console.error(`\n${formatTypecheckDiagnostics(result.diagnostics)}\n`)

      console.log(
        `  Checked ${result.blockCount} script block(s) and ${result.expressionCount} template `
        + `expression(s) in ${result.checkedFiles.length} file(s) — `
        + `${errors.length} error(s), ${result.diagnostics.length - errors.length} warning(s)\n`,
      )

      // Non-zero on error, so this is usable as a CI gate — which is the entire
      // point of the command. See #1852.
      if (errors.length > 0)
        process.exit(1)
    })

  cli
    .command('codemod [patterns...]', 'Find hand-rolled code that an stx primitive already covers')
    .option('--fix', 'Write the safe rewrites (default is report-only)')
    .option(
      '--rule <rule>',
      'Run one rule only: confirm | tooltip (rewritable) · alert | route-params | search-params | navigate | '
      + 'fetch | polling | debounce | click-outside | focus | clipboard | watch (report-only)',
    )
    .example('stx codemod')
    .example('stx codemod --rule route-params')
    .example('stx codemod --fix "resources/views/**/*.stx"')
    .action(async (patterns: string[] | undefined, options: { fix?: boolean, rule?: string }) => {
      const { codemodSource, formatCodemodFindings } = await import('../src/codemod')
      // `Bun.Glob`, not `await import('bun')`. The bundler rewrites a dynamic
      // import of the bun builtin to `await Promise.resolve(globalThis.Bun)`,
      // and when it lands second in a comma-separated declaration list the
      // space between `await` and `Promise` is dropped — fusing them into the
      // identifier `awaitPromise`, which is not defined. Both CLIs died on the
      // first line of their action in every published build (#1896).
      const Glob = globalThis.Bun.Glob

      // A single positional arrives as a bare string, and `for…of` over a
      // string iterates its CHARACTERS — the same trap `typecheck` documents.
      const normalized = Array.isArray(patterns) ? patterns : (patterns ? [patterns] : [])
      const globs = normalized.length ? normalized : ['**/*.stx', '**/*.ts']

      const rules = options.rule
        ? [options.rule as 'confirm' | 'tooltip']
        : undefined

      if (options.rule && options.rule !== 'confirm' && options.rule !== 'tooltip') {
        console.error(`Unknown rule "${options.rule}". Expected: confirm | tooltip`)
        process.exit(1)
      }

      const seen = new Set<string>()
      const findings = []
      let rewritten = 0

      /*
       * Files git ignores are not the app's to change (stacksjs/stx#1909).
       *
       * In one real repo, `storage/framework/defaults/` is vendored scaffold and
       * accounted for 102 of 114 reported sites — so the headline number was
       * dominated by files nobody can edit, and the report's own total meant
       * nothing. Asking git is better than a hardcoded list: it already knows
       * what this project treats as vendored.
       *
       * Best effort. If git is absent or this is not a repo, `ignored` is empty
       * and every file is scanned, which is the behaviour before this.
       */
      const ignored = new Set<string>()
      try {
        const proc = Bun.spawnSync(['git', 'ls-files', '--others', '--ignored', '--exclude-standard', '-z'], {
          cwd: process.cwd(),
          stdout: 'pipe',
          stderr: 'pipe',
        })
        for (const rel of new TextDecoder().decode(proc.stdout).split('\0')) {
          if (rel)
            ignored.add(path.resolve(process.cwd(), rel))
        }
      }
      catch {
        // Not a git repo, or no git. Scan everything.
      }

      for (const pattern of globs) {
        for await (const file of new Glob(pattern).scan({ cwd: process.cwd(), absolute: true })) {
          if (file.includes('/node_modules/') || file.includes('/dist/') || seen.has(file) || ignored.has(file))
            continue
          seen.add(file)

          const source = await Bun.file(file).text()
          const result = codemodSource(source, { file, rules })
          findings.push(...result.findings)

          if (options.fix && result.code !== source) {
            await Bun.write(file, result.code)
            rewritten++
          }
        }
      }

      console.error(formatCodemodFindings(findings, Boolean(options.fix)))

      if (options.fix)
        console.error(`\n${rewritten} file(s) written.`)

      // Never non-zero: this is a migration aid, not a gate. A repo full of
      // `confirm()` is not broken — it just has not adopted the primitive yet,
      // and failing CI over that would make the tool something people disable.
    })

  cli
    .command('doctor', 'Diagnose the stx framework-runtime resolution + staleness chain')
    .option('--json', 'Output the report as JSON')
    .example('stx doctor')
    .example('stx doctor --json')
    .action(async (options: { json?: boolean }) => {
      try {
        // The runtime-length sanity check is optional — lazy-load the heavy
        // signals module so `stx doctor` stays fast if it's unavailable.
        let generateRuntime: (() => string) | undefined
        try {
          const signals = await import('../src/signals')
          generateRuntime = signals.generateSignalsRuntime
        }
        catch {
          generateRuntime = undefined
        }

        const report = await runDoctor({ generateRuntime })

        if (options.json) {
          console.log(JSON.stringify(report, null, 2))
        }
        else {
          console.log(formatDoctorReport(report))
        }

        if (!report.ok)
          process.exit(1)
      }
      catch (error) {
        console.error('Error running doctor:', error)
        process.exit(1)
      }
    })

  cli
    .command('debug <file>', 'Debug STX template processing step by step')
    .option('--step', 'Step through processing stages interactively')
    .option('--verbose', 'Show detailed processing information')
    .option('--context <data>', 'JSON string of context data to use')
    .option('--save-report <file>', 'Save debug report to file')
    .example('stx debug template.stx')
    .example('stx debug template.stx --step')
    .example('stx debug template.stx --context \'{"name": "John", "items": [1,2,3]}\'')
    .action(async (file: string, options: {
      step?: boolean
      verbose?: boolean
      context?: string
      saveReport?: string
    }) => {
      try {
        // Validate file exists
        const fileValidation = validateFileExists(file)
        if (!fileValidation.isValid) {
          reportValidationError(fileValidation)
        }

        console.log(`🔍 Debugging stx template: ${file}\n`)

        // Parse context if provided
        let context: Record<string, any> = {}
        if (options.context) {
          try {
            context = JSON.parse(options.context)
          }
catch (error) {
            console.error('❌ Invalid JSON in --context option')
            process.exit(1)
          }
        }

        // Read the template
        const content = await Bun.file(file).text()
        console.log(`📄 Template Content (${content.length} chars):`)
        console.log('─'.repeat(50))
        console.log(content.substring(0, 500) + (content.length > 500 ? '\n...\n' : ''))
        console.log('─'.repeat(50))

        // Extract script content if any
        const scriptMatch = content.match(/<script\b[^>]*>([\s\S]*?)<\/script>/i)
        if (scriptMatch) {
          console.log(`\n📜 Script Section Found:`)
          console.log('─'.repeat(30))
          console.log(scriptMatch[1].trim())
          console.log('─'.repeat(30))
        }

        // Show initial context
        console.log(`\n📊 Processing Context:`)
        console.log(JSON.stringify(context, null, 2))

        if (options.step) {
          console.log('\n⚠️  Interactive step-through not yet implemented. Use --verbose for detailed output.')
        }

        if (options.verbose) {
          console.log('\n🔧 Verbose processing information will be shown during template processing.')
        }

        // TODO: Implement actual step-by-step debugging
        // This would require modifying the processDirectives function to support debug callbacks

        console.log('\n✨ Debug analysis complete. Full step-by-step debugging coming soon!')

        if (options.saveReport) {
          const report = {
            file,
            timestamp: new Date().toISOString(),
            templateLength: content.length,
            hasScript: !!scriptMatch,
            context,
            // TODO: Add processing steps, errors, performance metrics
          }

          await Bun.write(options.saveReport, JSON.stringify(report, null, 2))
          console.log(`📋 Debug report saved to: ${options.saveReport}`)
        }

      }
catch (error) {
        console.error('Error debugging template:', error)
        process.exit(1)
      }
    })

  cli
    .command('status [directory]', 'Show status of STX project and files')
    .option('--verbose', 'Show detailed information')
    .option('--json', 'Output as JSON')
    .example('stx status')
    .example('stx status ./src --verbose')
    .action(async (directory = '.', options: { verbose?: boolean, json?: boolean }) => {
      try {
        const projectRoot = path.resolve(directory)
        const configPath = path.join(projectRoot, 'stx.config.ts')
        const packageJsonPath = path.join(projectRoot, 'package.json')

        // Scan for STX files
        const stxFiles = await Array.fromAsync(
          new Bun.Glob('**/*.stx').scan({
            cwd: projectRoot,
            onlyFiles: true,
            absolute: true
          })
        )

        // Scan for markdown files
        const mdFiles = await Array.fromAsync(
          new Bun.Glob('**/*.md').scan({
            cwd: projectRoot,
            onlyFiles: true,
            absolute: true
          })
        )

        const status: any = {
          projectRoot,
          hasConfig: fs.existsSync(configPath),
          hasPackageJson: fs.existsSync(packageJsonPath),
          stxFiles: stxFiles.length,
          markdownFiles: mdFiles.length,
          totalFiles: stxFiles.length + mdFiles.length,
        }

        if (options.verbose) {
          status.stxFileList = stxFiles.map(f => path.relative(projectRoot, f))
          status.markdownFileList = mdFiles.map(f => path.relative(projectRoot, f))
        }

        if (options.json) {
          console.log(JSON.stringify(status, null, 2))
        }
else {
          console.log('\n📋 stx Project Status\n')
          console.log(`📁 Project Root: ${projectRoot}`)
          console.log(`⚙️  Config File: ${status.hasConfig ? '✅ Found' : '❌ Not found'}`)
          console.log(`📦 Package.json: ${status.hasPackageJson ? '✅ Found' : '❌ Not found'}`)
          console.log(`📄 stx Files: ${status.stxFiles}`)
          console.log(`📝 Markdown Files: ${status.markdownFiles}`)
          console.log(`📊 Total Files: ${status.totalFiles}`)

          if (options.verbose && stxFiles.length > 0) {
            console.log('\n📄 STX Files:')
            stxFiles.forEach(file => {
              console.log(`   ${path.relative(projectRoot, file)}`)
            })
          }

          if (options.verbose && mdFiles.length > 0) {
            console.log('\n📝 Markdown Files:')
            mdFiles.forEach(file => {
              console.log(`   ${path.relative(projectRoot, file)}`)
            })
          }
        }
      }
catch (error) {
        console.error('Error getting project status:', error)
        process.exit(1)
      }
    })

  cli
    .command('watch [patterns...]', 'Watch STX files for changes and run commands')
    .option('--command <cmd>', 'Command to run on file changes', { default: 'build' })
    .option('--ignore <patterns>', 'Comma-separated patterns to ignore')
    .option('--debounce <ms>', 'Debounce delay before running command after change', { default: 300 })
    .option('--output <dir>', 'Output directory for command results')
    .option('--verbose', 'Show detailed file change information')
    .option('--clear', 'Clear console before running command')
    .example('stx watch')
    .example('stx watch **/*.stx --command "stx build"')
    .example('stx watch --ignore "node_modules/**,dist/**"')
    .action(async (patterns: string[], options: {
      command?: string
      ignore?: string
      debounce?: number
      output?: string
      verbose?: boolean
      clear?: boolean
    }) => {
      try {
        // Validate that patterns are provided
        if (!patterns || patterns.length === 0) {
          console.error('❌ Input file or pattern is required')
          console.error('💡 Specify a file pattern to watch (e.g., stx watch *.stx)')
          process.exit(1)
        }

        // Ensure patterns is an array
        const watchPatterns = Array.isArray(patterns) ? patterns : [patterns]
        const ignorePatterns = options.ignore ? options.ignore.split(',').map(p => p.trim()) : ['node_modules/**', 'dist/**', '.git/**']

        // Validate debounce parameter
        if (options.debounce !== undefined) {
          const debounceValidation = validateTimeout(options.debounce)
          if (!debounceValidation.isValid) {
            console.error('❌ Debounce must be a valid number')
            console.error('💡 Specify debounce in milliseconds (e.g., --debounce 300)')
            process.exit(1)
          }
        }

        // Validate output directory
        if (options.output) {
          // Check if path tries to go too far up the directory tree
          const upCount = (options.output.match(/\.\.\//g) || []).length
          if (upCount >= 3) {
            console.error('❌ Invalid output directory')
            console.error('💡 Specify a valid output directory path')
            process.exit(1)
          }
        }

        const debounce = options.debounce || 300

        console.log(`👀 Watching files: ${watchPatterns.join(', ')}`)
        console.log(`🚫 Ignoring: ${ignorePatterns.join(', ')}`)
        console.log(`⏱️  Debounce: ${debounce}ms`)
        console.log(`🔧 Command: ${options.command}`)
        console.log(`\nPress Ctrl+C to stop watching...\n`)

        let timeoutId: NodeJS.Timeout | undefined
        let isRunning = false

        // Get all directories to watch
        const watchDirs = new Set<string>()

        // Add current directory
        watchDirs.add(process.cwd())

        // Add directories from patterns
        for (const pattern of watchPatterns) {
          const files = await Array.fromAsync(new Bun.Glob(pattern).scan({ onlyFiles: true, absolute: true }))
          files.forEach(file => {
            watchDirs.add(path.dirname(file))
          })
        }

        const runCommand = async () => {
          if (isRunning) return
          isRunning = true

          if (options.clear) {
            console.clear()
          }

          console.log(`🔄 Running: ${options.command}`)
          const startTime = Date.now()

          try {
            const [command, ...args] = options.command!.split(' ')
            const result = spawn(command, args, {
              stdio: 'inherit',
              shell: true
            })

            result.on('close', (code) => {
              const duration = Date.now() - startTime
              if (code === 0) {
                console.log(`✅ Command completed successfully in ${duration}ms`)
              }
else {
                console.log(`❌ Command failed with exit code ${code} after ${duration}ms`)
              }
              isRunning = false
            })
          }
catch (error) {
            console.error(`❌ Error running command:`, error)
            isRunning = false
          }
        }

        const handleFileChange = (eventType: string, filename: string | null) => {
          if (!filename) return

          // Check if file should be ignored
          const shouldIgnore = ignorePatterns.some(pattern => {
            if (pattern.includes('*')) {
              return filename.match(pattern.replace(/\*/g, '.*'))
            }
            return filename.includes(pattern)
          })

          if (shouldIgnore) {
            if (options.verbose) {
              console.log(`🚫 Ignoring: ${filename}`)
            }
            return
          }

          // Check if file matches watch patterns
          const shouldWatch = watchPatterns.some(pattern => {
            if (pattern.includes('*')) {
              return filename.match(pattern.replace(/\*/g, '.*'))
            }
            return filename.endsWith(pattern)
          })

          if (!shouldWatch) {
            if (options.verbose) {
              console.log(`⏭️  Skipping: ${filename} (doesn't match patterns)`)
            }
            return
          }

          if (options.verbose) {
            console.log(`📝 ${eventType.toUpperCase()}: ${filename}`)
          }

          // Debounce the command execution
          if (timeoutId) {
            clearTimeout(timeoutId)
          }

          timeoutId = setTimeout(runCommand, debounce)
        }

        // Watch all directories
        const watchers: fs.FSWatcher[] = []
        for (const dir of watchDirs) {
          try {
            const watcher = fs.watch(dir, { recursive: true }, handleFileChange)
            watchers.push(watcher)
            if (options.verbose) {
              console.log(`📁 Watching directory: ${dir}`)
            }
          }
catch (error) {
            console.warn(`⚠️  Could not watch directory: ${dir}`)
          }
        }

        // Handle cleanup on exit
        process.on('SIGINT', () => {
          console.log('\n🛑 Stopping file watcher...')
          watchers.forEach(watcher => watcher.close())
          process.exit(0)
        })

      }
catch (error) {
        console.error('Error setting up file watcher:', error)
        process.exit(1)
      }
    })

  cli
    .command('analyze [patterns...]', 'Analyze STX templates for performance and best practices')
    .option('--json', 'Output results as JSON')
    .option('--detailed', 'Show detailed analysis for each file')
    .option('--only-issues', 'Only show files with issues')
    .option('--save-report <file>', 'Save analysis report to file')
    .option('--threshold <level>', 'Only show issues at or above this level (info, warning, error)', { default: 'info' })
    .example('stx analyze')
    .example('stx analyze **/*.stx --detailed')
    .example('stx analyze --only-issues --threshold warning')
    .action(async (patterns: string[], options: {
      json?: boolean
      detailed?: boolean
      onlyIssues?: boolean
      saveReport?: string
      threshold?: 'info' | 'warning' | 'error'
    }) => {
      try {
        const analysisPatterns = patterns && patterns.length > 0 ? patterns : ['**/*.stx']
        const threshold = options.threshold || 'info'
        const thresholdLevels = { info: 0, warning: 1, error: 2 }
        const minLevel = thresholdLevels[threshold]

        if (!options.json) {
          console.log(`🔍 Analyzing stx templates...`)
        }

        const { results, summary } = await analyzeProject(analysisPatterns)

        if (results.length === 0) {
          console.log('No STX files found to analyze.')
          return
        }

        // Filter results if only-issues is specified
        const filteredResults = options.onlyIssues
          ? results.filter(r => r.issues.some(issue => thresholdLevels[issue.type] >= minLevel))
          : results

        if (options.json) {
          const jsonOutput = {
            summary,
            results: filteredResults,
            generatedAt: new Date().toISOString()
          }

          if (options.saveReport) {
            await Bun.write(options.saveReport, JSON.stringify(jsonOutput, null, 2))
            console.log(`📋 Analysis report saved to: ${options.saveReport}`)
          }
else {
            console.log(JSON.stringify(jsonOutput, null, 2))
          }
          return
        }

        // Human-readable output
        console.log(`\n📊 Analysis Summary`)
        console.log(`─`.repeat(50))
        console.log(`📁 Files analyzed: ${summary.totalFiles}`)
        console.log(`📏 Total lines: ${summary.totalLines.toLocaleString()}`)
        console.log(`🧮 Average complexity: ${summary.avgComplexity}/10`)
        console.log(`⚠️  Total issues: ${summary.totalIssues}`)
        console.log(`🚀 Performance score: ${summary.performanceScore}/10`)

        if (Object.keys(summary.issuesByCategory).length > 0) {
          console.log(`\n📋 Issues by category:`)
          for (const [category, count] of Object.entries(summary.issuesByCategory)) {
            console.log(`   ${category}: ${count}`)
          }
        }

        if (summary.recommendations.length > 0) {
          console.log(`\n💡 Project recommendations:`)
          summary.recommendations.forEach(rec => {
            console.log(`   • ${rec}`)
          })
        }

        if (options.detailed) {
          console.log(`\n📄 Detailed File Analysis`)
          console.log(`═`.repeat(60))

          for (const result of filteredResults) {
            console.log(`\n📝 ${path.relative(process.cwd(), result.file)}`)
            console.log(`   Lines: ${result.metrics.lines} | Complexity: ${result.metrics.complexity}/10 | Estimated render: ${result.performance.estimatedRenderTime}ms`)

            if (result.issues.length > 0) {
              const relevantIssues = result.issues.filter(issue => thresholdLevels[issue.type] >= minLevel)
              if (relevantIssues.length > 0) {
                console.log(`   Issues (${relevantIssues.length}):`)
                relevantIssues.forEach(issue => {
                  const icon = issue.type === 'error' ? '❌' : issue.type === 'warning' ? '⚠️' : 'ℹ️'
                  console.log(`     ${icon} ${issue.message}`)
                  if (issue.suggestion) {
                    console.log(`        💡 ${issue.suggestion}`)
                  }
                })
              }
            }

            if (result.suggestions.length > 0) {
              console.log(`   Suggestions (${result.suggestions.length}):`)
              result.suggestions.forEach(suggestion => {
                const icon = suggestion.impact === 'high' ? '🔥' : suggestion.impact === 'medium' ? '⚡' : '💫'
                console.log(`     ${icon} ${suggestion.message} (${suggestion.impact} impact, ${suggestion.effort} effort)`)
              })
            }
          }
        }
else if (filteredResults.length > 0 && !options.onlyIssues) {
          console.log(`\n📄 Files with issues:`)
          filteredResults.forEach(result => {
            const issueCount = result.issues.filter(issue => thresholdLevels[issue.type] >= minLevel).length
            if (issueCount > 0) {
              console.log(`   ${path.relative(process.cwd(), result.file)} (${issueCount} issues)`)
            }
          })
        }

        if (options.saveReport) {
          const report = {
            summary,
            results: filteredResults,
            generatedAt: new Date().toISOString(),
            commandOptions: options
          }

          await Bun.write(options.saveReport, JSON.stringify(report, null, 2))
          console.log(`\n📋 Analysis report saved to: ${options.saveReport}`)
        }

        console.log(`\n✨ Analysis complete! Use --detailed for more information.`)

      }
catch (error) {
        console.error('Error analyzing templates:', error)
        process.exit(1)
      }
    })

  cli
    .command('screenshot [input]', 'Capture PNG screenshot(s) of page(s) via Bun WebView — a file, URL, or dist directory')
    .option('--out <dir>', 'Output directory', { default: 'screenshots' })
    .option('--width <px>', 'Viewport width', { default: '1440' })
    .option('--height <px>', 'Viewport height', { default: '2200' })
    .option('--wait <ms>', 'Settle time after navigation before capture', { default: '800' })
    .option('--timeout <ms>', 'Hard cap on waiting for navigation', { default: '15000' })
    .option('--full-page', 'Capture the entire scrollable page, not just the viewport')
    .option('--wait-selector <sel>', 'Wait until a CSS selector exists before capturing')
    .option('--format <fmt>', 'Image format: png | jpeg | webp', { default: 'png' })
    .option('--backend <name>', 'WebView backend: webkit (macOS, default) | chrome')
    .action(async (input: string | undefined, options: any) => {
      const { captureScreenshots } = await import('../src/screenshot')
      const target = input || 'dist'
      try {
        const results = await captureScreenshots(target, options.out, {
          width: Number.parseInt(options.width, 10),
          height: Number.parseInt(options.height, 10),
          waitMs: Number.parseInt(options.wait, 10),
          timeoutMs: Number.parseInt(options.timeout, 10),
          fullPage: Boolean(options.fullPage),
          waitSelector: options.waitSelector,
          format: options.format,
          backend: options.backend,
        })
        for (const r of results)
          console.log(`📸 ${r.output} (${(r.bytes / 1024).toFixed(0)} KB)`)
        console.log(`\n✨ Captured ${results.length} screenshot(s) to ${options.out}/ via Bun WebView`)
      }
      catch (error: any) {
        console.error(`Screenshot failed: ${error.message}`)
        process.exit(1)
      }
    })

  cli
    .command('screenshot:flow <file>', 'Walk the user flows a module exports in one browser session each, capturing every shot')
    .option('--out <dir>', 'Output directory', { default: 'screenshots' })
    .option('--base-url <url>', 'Origin that relative goto paths resolve against')
    .option('--only <names>', 'Comma-separated flow names to run')
    .option('--width <px>', 'Viewport width for flows that do not set their own', { default: '1280' })
    .option('--height <px>', 'Viewport height for flows that do not set their own', { default: '800' })
    .option('--timeout <ms>', 'How long any one step may take', { default: '15000' })
    .option('--format <fmt>', 'Image format: png | jpeg | webp', { default: 'png' })
    .option('--quality <n>', 'Encoder quality for jpeg and webp, 0 to 100')
    .option('--backend <name>', 'WebView backend: webkit (macOS, default) | chrome')
    .option('--color-scheme <scheme>', 'Emulate prefers-color-scheme: light | dark (chrome backend)')
    .option('--scale <n>', 'Device pixel ratio of the images (chrome backend)')
    .option('--strict', 'Fail when a page reports an error, a rejected promise, a console.error or a 4xx/5xx response')
    .action(async (file: string, options: any) => {
      const { captureFlows, FlowError } = await import('../src/screenshot-flow')
      try {
        const loaded = await import(path.resolve(file))
        const exported = loaded.default ?? loaded.flows
        const all = Array.isArray(exported) ? exported : exported ? [exported] : []
        if (all.length === 0)
          throw new Error(`${file} exports no flows; export default a flow or an array of flows`)
        const only = options.only ? new Set(String(options.only).split(',').map((name: string) => name.trim())) : undefined
        const flows = only ? all.filter((flow: any) => only.has(flow.name)) : all
        if (flows.length === 0)
          throw new Error(`no flow is named ${options.only}; ${file} has ${all.map((flow: any) => flow.name).join(', ')}`)

        const results = await captureFlows(flows, options.out, {
          baseUrl: options.baseUrl,
          viewport: { width: Number.parseInt(options.width, 10), height: Number.parseInt(options.height, 10) },
          timeoutMs: Number.parseInt(options.timeout, 10),
          format: options.format,
          quality: options.quality === undefined ? undefined : Number.parseInt(options.quality, 10),
          backend: options.backend,
          colorScheme: options.colorScheme,
          scale: options.scale === undefined ? undefined : Number.parseFloat(options.scale),
          failOnProblems: Boolean(options.strict),
          onShot: shot => console.log(`📸 ${shot.output} (${(shot.bytes / 1024).toFixed(0)} KB)`),
        })

        const shots = results.reduce((count, result) => count + result.shots.length, 0)
        const problems = results.flatMap(result => result.problems)
        for (const problem of problems)
          console.warn(`⚠️  [${problem.kind}] ${problem.message} (${problem.url})`)
        console.log(`\n✨ Captured ${shots} shot(s) across ${results.length} flow(s) to ${options.out}/`)
      }
      catch (error: any) {
        console.error(error instanceof FlowError ? error.message : `Screenshot flow failed: ${error.message}`)
        process.exit(1)
      }
    })

  cli.command('version', 'Show the version of the CLI').action(() => {
    console.log(version)
  })

  // Interactive mode command
  cli
    .command('interactive', 'Start interactive REPL mode for template development')
    .alias('i')
    .option('--context <file>', 'Load initial context from JSON file')
    .option('--cwd <directory>', 'Set working directory')
    .option('--verbose', 'Show verbose output')
    .action(async (options: { context?: string, cwd?: string, verbose?: boolean }) => {
      // Dynamically import to avoid loading on every CLI invocation
      const { startInteractive } = await import('../src/interactive')

      let initialContext = {}
      if (options.context) {
        const contextPath = path.resolve(options.context)
        if (fs.existsSync(contextPath)) {
          try {
            const content = fs.readFileSync(contextPath, 'utf-8')
            initialContext = JSON.parse(content)
          }
          catch (error) {
            console.error('Error loading context file:', error)
            process.exit(1)
          }
        }
        else {
          console.error(`Context file not found: ${contextPath}`)
          process.exit(1)
        }
      }

      await startInteractive({
        context: initialContext,
        cwd: options.cwd ? path.resolve(options.cwd) : process.cwd(),
        verbose: options.verbose,
      })
    })

  // Native build command
  cli
    .command('build:native <input>', 'Build stx template into a native desktop/mobile app')
    .option('--output <dir>', 'Output directory', { default: 'dist/native' })
    .option('--target <platform>', 'Target platform: macos, windows, linux, ios, android')
    .option('--format <format>', 'Output format: app, dmg, pkg, msi, zip, deb, rpm, appimage, ipa, apk')
    .option('--name <name>', 'Application name (defaults to filename)')
    .option('--version <version>', 'Application version', { default: '1.0.0' })
    .option('--description <desc>', 'Application description')
    .option('--author <author>', 'Author/Maintainer name')
    .option('--bundle-id <id>', 'Bundle identifier (macOS/iOS)')
    .option('--icon <path>', 'Path to application icon')
    .option('--width <width>', 'Window width', { default: '1200' })
    .option('--height <height>', 'Window height', { default: '800' })
    .option('--title <title>', 'Window title')
    .option('--system-tray', 'Enable system tray/menubar mode')
    .option('--menubar-only', 'Run without a dock icon (implied by --system-tray)')
    .option('--category <type>', 'LSApplicationCategoryType (macOS)')
    .option('--copyright <text>', 'NSHumanReadableCopyright (macOS)')
    .option('--min-system-version <v>', 'LSMinimumSystemVersion (macOS)')
    .option('--info-plist <json>', 'Extra Info.plist keys as a JSON object (macOS)')
    .option('--dev-tools', 'Enable developer tools')
    .option('--frameless', 'Create frameless window')
    .option('--always-on-top', 'Keep window always on top')
    .option('--craft-path <path>', 'Path to Craft binary')
    .option('--verbose', 'Show verbose output')
    .example('stx build:native app.stx --target macos')
    .example('stx build:native app.stx --target macos --format dmg')
    .example('stx build:native app.stx --target linux --format appimage')
    .example('stx build:native app.stx --name "My App" --icon icon.png')
    .action(async (input: string, options: {
      output: string
      target?: string
      format?: string
      name?: string
      version: string
      description?: string
      author?: string
      bundleId?: string
      icon?: string
      width: string
      height: string
      title?: string
      systemTray?: boolean
      menubarOnly?: boolean
      category?: string
      copyright?: string
      minSystemVersion?: string
      infoPlist?: string
      devTools?: boolean
      frameless?: boolean
      alwaysOnTop?: boolean
      craftPath?: string
      verbose?: boolean
    }) => {
      try {
        // Dynamically import to avoid circular dependencies
        const { buildNative, getAvailableTargets, getAvailableFormats } = await import('../src/native-build')

        // Validate input file
        const inputPath = path.resolve(input)
        if (!fs.existsSync(inputPath)) {
          console.error(`❌ Input file not found: ${input}`)
          process.exit(1)
        }

        // Validate target
        const availableTargets = getAvailableTargets()
        if (options.target && !['macos', 'windows', 'linux', 'ios', 'android'].includes(options.target)) {
          console.error(`❌ Invalid target: ${options.target}`)
          console.error(`💡 Available targets: macos, windows, linux, ios, android`)
          console.error(`💡 Targets available on this machine: ${availableTargets.join(', ')}`)
          process.exit(1)
        }

        const target = (options.target || availableTargets[0]) as 'macos' | 'windows' | 'linux' | 'ios' | 'android'

        // Validate format
        const availableFormats = getAvailableFormats(target)
        if (options.format && !availableFormats.includes(options.format as any)) {
          console.error(`❌ Invalid format for ${target}: ${options.format}`)
          console.error(`💡 Available formats: ${availableFormats.join(', ')}`)
          process.exit(1)
        }

        console.log(`\n🔨 Building native app...`)
        console.log(`   Input:  ${input}`)
        console.log(`   Target: ${target}`)
        console.log(`   Format: ${options.format || 'default'}`)
        console.log(`   Output: ${options.output}\n`)

        const result = await buildNative({
          input: inputPath,
          output: path.resolve(options.output),
          target,
          format: options.format as any,
          name: options.name,
          version: options.version,
          description: options.description,
          author: options.author,
          bundleId: options.bundleId,
          icon: options.icon ? path.resolve(options.icon) : undefined,
          window: {
            title: options.title,
            width: Number.parseInt(options.width, 10),
            height: Number.parseInt(options.height, 10),
            frameless: options.frameless,
            alwaysOnTop: options.alwaysOnTop,
          },
          systemTray: options.systemTray,
          menubarOnly: options.menubarOnly,
          category: options.category,
          copyright: options.copyright,
          minimumSystemVersion: options.minSystemVersion,
          infoPlist: parseInfoPlistOption(options.infoPlist),
          devTools: options.devTools,
          craftPath: options.craftPath,
          verbose: options.verbose,
        })

        if (result.success) {
          console.log(`✅ Build successful!`)
          console.log(`   Output: ${result.outputPath}`)
          if (result.duration) {
            console.log(`   Duration: ${(result.duration / 1000).toFixed(2)}s`)
          }

          // Platform-specific hints
          if (target === 'macos' && result.format === 'app') {
            console.log(`\n💡 To run: open "${result.outputPath}"`)
          }
else if (target === 'linux' && result.format === 'appimage') {
            console.log(`\n💡 To run: chmod +x "${result.outputPath}" && "${result.outputPath}"`)
          }
        }
else {
          console.error(`❌ Build failed: ${result.error}`)
          process.exit(1)
        }
      }
catch (error) {
        console.error(`❌ Build error: ${(error as Error).message}`)
        process.exit(1)
      }
    })

  // ============================================================================
  // story - Component showcase and testing (Storybook for stx)
  // ============================================================================
  cli
    .command('story', 'Start component showcase and testing server')
    .option('-p, --port <port>', 'Server port', { default: '6006' })
    .option('-o, --open', 'Open browser automatically', { default: false })
    .option('--host <host>', 'Host to bind to', { default: 'localhost' })
    .example('stx story')
    .example('stx story --port 3000 --open')
    .action(async (options: { port?: string, open?: boolean, host?: string }) => {
      try {
        const { devCommand } = await import('../src/story/commands/dev')
        await devCommand({
          port: options.port ? Number.parseInt(options.port, 10) : 6006,
          open: options.open,
          host: options.host,
        })
      }
catch (error) {
        console.error(`❌ Story error: ${(error as Error).message}`)
        process.exit(1)
      }
    })

  cli
    .command('story:build', 'Build static story site')
    .option('-o, --outDir <dir>', 'Output directory', { default: '.stx/dist/story' })
    .example('stx story:build')
    .example('stx story:build --outDir ./docs/components')
    .action(async (options: { outDir?: string }) => {
      try {
        const { buildCommand } = await import('../src/story/commands/build')
        await buildCommand({ outDir: options.outDir })
      }
catch (error) {
        console.error(`❌ Story build error: ${(error as Error).message}`)
        process.exit(1)
      }
    })

  cli
    .command('story:test', 'Run visual regression tests')
    .option('-u, --update', 'Update snapshots', { default: false })
    .option('-f, --filter <name>', 'Filter components by name')
    .example('stx story:test')
    .example('stx story:test --update')
    .example('stx story:test --filter Button')
    .action(async (options: { update?: boolean, filter?: string }) => {
      try {
        const { createContext } = await import('../src/story/context')
        const { runVisualTests, updateSnapshots, formatTestResults } = await import('../src/story/testing')

        const ctx = await createContext({ mode: 'build' })

        if (options.update) {
          const count = await updateSnapshots(ctx, {
            filter: options.filter ? [options.filter] : undefined,
          })
          console.log(`Updated ${count} snapshots`)
        }
else {
          const result = await runVisualTests(ctx, {
            filter: options.filter ? [options.filter] : undefined,
          })
          console.log(formatTestResults(result))
          if (result.failed > 0) {
            process.exit(1)
          }
        }
      }
catch (error) {
        console.error(`❌ Story test error: ${(error as Error).message}`)
        process.exit(1)
      }
    })

  // ============================================================================
  // native - Compile .stx screens for Craft's native (UIKit) renderer
  // ============================================================================
  cli
    .command('native <action> [file]', 'Compile .stx screens into the JavaScriptCore bundle Craft renders natively')
    .option('--format <format>', 'bundle (the JavaScriptCore bundle) or ir (the template as JSON)', { default: 'ir' })
    .option('--output <path>', 'Write to this file instead of stdout')
    .option('--minify', 'Minify the bundle', { default: false })
    .option('--config <file>', 'Screens config (default: native.config.json in the working directory)')
    .example('stx native compile Screen.stx --format bundle --output native-screen.js')
    .example('stx native compile --format bundle --output native-screen.js --minify')
    .example('stx native compile Screen.stx')
    .action(async (action: string, file: string | undefined, options: { format?: string, output?: string, minify?: boolean, config?: string }) => {
      if (action !== 'compile') {
        console.error(`Unknown native command: ${action}`)
        console.error('Usage: stx native compile [file.stx] --format bundle|ir [--output <file>] [--minify] [--config <file>]')
        process.exit(1)
      }
      try {
        const { runNativeCompile } = await import('../src/native/cli')
        const result = await runNativeCompile(file, {
          format: options.format as 'ir' | 'bundle',
          output: options.output,
          minify: Boolean(options.minify),
          config: options.config,
        })
        for (const diagnostic of result.diagnostics)
          console.warn(`${diagnostic.level}: ${diagnostic.message}`)
        if (result.written)
          console.log(`Compiled: ${file ?? 'screens'} → ${path.relative(process.cwd(), result.written) || result.written}`)
        else
          console.log(result.output)
      }
      catch (error) {
        console.error(error instanceof Error ? error.message : String(error))
        process.exit(1)
      }
    })

  // ============================================================================
  // compile - Compile stx templates to native Craft code
  // ============================================================================
  cli
    .command('compile <input>', 'Compile stx template to native Craft component code')
    .option('--target <platform>', 'Target platform: macos, windows, linux, ios, android, universal', { default: 'universal' })
    .option('--format <format>', 'Output format: zig, typescript, json', { default: 'zig' })
    .option('--output <path>', 'Output directory for compiled files', { default: './dist' })
    .option('--optimize', 'Enable optimizations', { default: true })
    .option('--tree-shake', 'Enable tree shaking', { default: true })
    .option('--hot-reload', 'Enable hot reload support', { default: false })
    .option('--sourcemaps', 'Generate source maps', { default: false })
    .option('--bundle', 'Bundle all dependencies', { default: true })
    .option('--minify', 'Minify output', { default: false })
    .option('--verbose', 'Show detailed output', { default: false })
    .example('stx compile app.stx')
    .example('stx compile app.stx --target macos --format zig')
    .example('stx compile app.stx --format typescript --output ./native')
    .example('stx compile app.stx --optimize --tree-shake --minify')
    .action(async (input: string, options: Record<string, any>) => {
      try {
        // Import the compiler module
        const { compileToNative } = await import('../src/craft-compiler')

        // Validate input file
        const inputPath = path.resolve(input)
        if (!fs.existsSync(inputPath)) {
          console.error(`❌ Input file not found: ${input}`)
          process.exit(1)
        }

        // Validate target
        const validTargets = ['macos', 'windows', 'linux', 'ios', 'android', 'universal']
        if (!validTargets.includes(options.target)) {
          console.error(`❌ Invalid target: ${options.target}`)
          console.error(`💡 Available targets: ${validTargets.join(', ')}`)
          process.exit(1)
        }

        // Validate format
        const validFormats = ['zig', 'typescript', 'json']
        if (!validFormats.includes(options.format)) {
          console.error(`❌ Invalid format: ${options.format}`)
          console.error(`💡 Available formats: ${validFormats.join(', ')}`)
          process.exit(1)
        }

        console.log(`\n🔧 Compiling stx template to native code...`)
        console.log(`   Input:  ${input}`)
        console.log(`   Target: ${options.target}`)
        console.log(`   Format: ${options.format}`)
        console.log(`   Output: ${options.output}\n`)

        // Read template
        const template = fs.readFileSync(inputPath, 'utf-8')

        // Compile
        const result = await compileToNative(template, {
          target: options.target,
          format: options.format,
          optimize: options.optimize,
          treeShake: options.treeShake,
          hotReload: options.hotReload,
          debug: options.verbose,
          sourceMaps: options.sourcemaps,
          bundle: options.bundle,
          minify: options.minify,
        })

        // Create output directory
        const outputDir = path.resolve(options.output)
        if (!fs.existsSync(outputDir)) {
          fs.mkdirSync(outputDir, { recursive: true })
        }

        // Write output files
        const baseName = path.basename(input, path.extname(input))

        // Main code file
        const ext = options.format === 'typescript' ? 'ts' : options.format === 'json' ? 'json' : 'zig'
        const mainFile = path.join(outputDir, `${baseName}.${ext}`)
        fs.writeFileSync(mainFile, result.code)

        // Manifest
        const manifestFile = path.join(outputDir, `${baseName}.manifest.json`)
        fs.writeFileSync(manifestFile, JSON.stringify(result.manifest, null, 2))

        // Source maps
        if (options.sourcemaps && result.sourceMaps) {
          const mapFile = path.join(outputDir, `${baseName}.${ext}.map`)
          fs.writeFileSync(mapFile, result.sourceMaps)
        }

        // Platform-specific code
        if (options.target === 'universal' && result.platformCode.size > 0) {
          for (const [platform, code] of result.platformCode) {
            const platformFile = path.join(outputDir, `${baseName}.${platform}.${ext}`)
            fs.writeFileSync(platformFile, code)
          }
        }

        console.log(`✅ Compilation successful!`)
        console.log(`   Output: ${mainFile}`)
        console.log(`   Manifest: ${manifestFile}`)
        console.log(`\n📊 Statistics:`)
        console.log(`   Compilation time: ${result.stats.compilationTime.toFixed(2)}ms`)
        console.log(`   Total components: ${result.stats.totalComponents}`)
        console.log(`   Native components: ${result.stats.nativeComponents}`)
        console.log(`   Web fallback components: ${result.stats.webComponents}`)
        console.log(`   Bundle size: ${(result.stats.bundleSize / 1024).toFixed(2)}KB`)

        if (result.stats.warnings.length > 0) {
          console.log(`\n⚠️  Warnings:`)
          for (const warning of result.stats.warnings) {
            console.log(`   - ${warning.message}`)
          }
        }

        if (result.stats.errors.length > 0) {
          console.log(`\n❌ Errors:`)
          for (const error of result.stats.errors) {
            console.log(`   - ${error.message}`)
          }
        }
      }
catch (error) {
        console.error(`❌ Compilation error: ${(error as Error).message}`)
        process.exit(1)
      }
    })

  // Helper function to calculate Levenshtein distance for command suggestions
  function levenshteinDistance(a: string, b: string): number {
    const matrix: number[][] = []

    for (let i = 0; i <= b.length; i++) {
      matrix[i] = [i]
    }

    for (let j = 0; j <= a.length; j++) {
      matrix[0][j] = j
    }

    for (let i = 1; i <= b.length; i++) {
      for (let j = 1; j <= a.length; j++) {
        if (b.charAt(i - 1) === a.charAt(j - 1)) {
          matrix[i][j] = matrix[i - 1][j - 1]
        }
else {
          matrix[i][j] = Math.min(
            matrix[i - 1][j - 1] + 1,
            matrix[i][j - 1] + 1,
            matrix[i - 1][j] + 1
          )
        }
      }
    }

    return matrix[b.length][a.length]
  }

  // Derived from what is actually registered, not restated.
  //
  // This was a hand-maintained array, and it had drifted: `bundle`, `pwa` and
  // `images` are fully implemented, appear in `--help`, and were rejected here
  // before the parser ever saw argv — so three working commands were
  // unreachable and the error suggested a different one (#1881).
  //
  // aliasNames must be unioned in. `new` and `i` are not entries in their own
  // right, they are aliases of `init` and `interactive`; deriving from command
  // names alone would break both, which is the trap in the issue's own
  // suggested fix.
  //
  // The invoked name is the first word of rawName, not `name`. For a
  // namespaced command (`story:test`, `build:native`) the CLI library keeps
  // only the part after the colon in `name`, so a list built from `name`
  // alone knew `test` and `native` but refused the commands as they are
  // typed, and every namespaced command was unreachable.
  const knownCommands = cli.commands.flatMap((command) => {
    const invoked = String((command as { rawName?: string }).rawName ?? '').split(' ')[0]
    return [invoked, command.name, ...(command.aliasNames ?? [])]
  })
    .filter((name): name is string => Boolean(name))

  const args = process.argv.slice(2)
  if (args.length > 0 && !args[0].startsWith('-')) {
    const command = args[0]

    // Handle empty command
    if (command === '') {
      console.error('❌ No command provided')
      console.error('💡 Use --help to see available commands')
      process.exit(1)
    }

    if (!knownCommands.includes(command)) {
      // If the first arg is an existing file or directory, interpret `stx <path>`
      // as shorthand for `stx dev <path>`. Matches user intuition: running
      // `./stx examples/drivly` should just work.
      const fs = require('node:fs')
      const pathMod = require('node:path')
      let candidate = command
      if (!pathMod.isAbsolute(candidate)) candidate = pathMod.resolve(process.cwd(), candidate)
      if (fs.existsSync(candidate)) {
        const stat = fs.statSync(candidate)
        if (stat.isFile() || stat.isDirectory()) {
          // Rewrite argv so CAC parses this as `dev <path> ...rest`
          process.argv = [process.argv[0], process.argv[1], 'dev', ...args]
        }
      }
      else {
        // Find the closest matching command
        const distances = knownCommands.map(cmd => ({
          command: cmd,
          distance: levenshteinDistance(command, cmd)
        }))

        distances.sort((a, b) => a.distance - b.distance)

        const closest = distances[0]

        // Only suggest if the distance is reasonable (less than 4 edits)
        if (closest.distance <= 3) {
          console.error(`❌ Unknown command: ${command}`)
          console.error(`💡 Did you mean: ${closest.command}?`)
          console.error(`\nRun 'stx --help' to see available commands.`)
          process.exit(1)
        }

        // Unknown command that doesn't look like a path and isn't close to anything known
        console.error(`❌ Unknown command or path: ${command}`)
        console.error(`\nRun 'stx --help' to see available commands.`)
        process.exit(1)
      }
    }
  }

  cli.help()
  cli.version(version)
  cli.parse(process.argv)
}

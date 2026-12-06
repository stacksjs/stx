import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Glob } from 'bun'

interface PackageCheck {
  dir: string
  name: string
  samples: string[]
}

const root = process.cwd()

const packages: PackageCheck[] = [
  {
    dir: 'packages/stx',
    name: '@stacksjs/stx',
    samples: ['expressions', 'parser/tokenizer', 'safe-evaluator', 'types/index'],
  },
  {
    dir: 'packages/router',
    name: 'stx-router',
    samples: ['client', 'layout-metadata', 'matcher'],
  },
  {
    dir: 'packages/bun-plugin',
    name: 'bun-plugin-stx',
    samples: ['client', 'preload', 'serve'],
  },
]

function fail(message: string): never {
  console.error(`export validation failed: ${message}`)
  process.exit(1)
}

function checkFile(packageDir: string, exportKey: string, condition: string, target: string): void {
  if (target.includes('*'))
    return

  const filePath = join(packageDir, target)
  if (!existsSync(filePath))
    fail(`${exportKey}.${condition} points to missing file ${filePath}`)
}

for (const pkg of packages) {
  const packageDir = join(root, pkg.dir)
  const packageJsonPath = join(packageDir, 'package.json')
  const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'))
  const exportsMap = packageJson.exports as Record<string, string | Record<string, string>>

  if (!exportsMap)
    fail(`${pkg.name} has no exports map`)

  for (const [exportKey, value] of Object.entries(exportsMap)) {
    if (typeof value === 'string') {
      checkFile(packageDir, exportKey, 'default', value)
      continue
    }

    for (const [condition, target] of Object.entries(value)) {
      checkFile(packageDir, exportKey, condition, target)
    }
  }

  const wildcard = exportsMap['./*']
  if (!wildcard || typeof wildcard !== 'object')
    fail(`${pkg.name} is missing a wildcard export`)

  const importTarget = wildcard.import || wildcard.bun
  if (!importTarget?.endsWith('*.js'))
    fail(`${pkg.name} wildcard runtime export must resolve to .js files`)

  if (wildcard.types && !wildcard.types.endsWith('*.d.ts'))
    fail(`${pkg.name} wildcard type export must resolve to .d.ts files`)

  for (const sample of pkg.samples) {
    const jsPath = join(packageDir, 'dist', `${sample}.js`)
    if (!existsSync(jsPath))
      fail(`${pkg.name}/${sample} is missing runtime JS at ${jsPath}`)

    if (wildcard.types) {
      const dtsPath = join(packageDir, 'dist', `${sample}.d.ts`)
      if (!existsSync(dtsPath))
        fail(`${pkg.name}/${sample} is missing declarations at ${dtsPath}`)
    }
  }
}

// A declaration that does not parse fails every consumer's typecheck, and
// `skipLibCheck` does not hide a syntax error. @stacksjs/components@0.2.1017
// shipped `export declare const statusTag: === 'ol' ? 'li' : 'div';` this way.
const declarationPackages = [...packages.map(pkg => pkg.dir), 'packages/components', 'packages/sanitizer', 'packages/desktop']
const transpiler = new Bun.Transpiler({ loader: 'ts' })
let declarationCount = 0
const unparseable: string[] = []

for (const dir of declarationPackages) {
  const distDir = join(root, dir, 'dist')
  if (!existsSync(distDir))
    fail(`${dir} has no dist directory to validate`)

  for (const file of new Glob('**/*.d.ts').scanSync({ cwd: distDir })) {
    declarationCount++
    try {
      transpiler.transformSync(readFileSync(join(distDir, file), 'utf8'))
    }
    catch (error) {
      unparseable.push(`${join(dir, 'dist', file)}: ${String(error).split('\n')[0]}`)
    }
  }
}

if (unparseable.length > 0)
  fail(`${unparseable.length} declaration file(s) do not parse:\n  ${unparseable.join('\n  ')}`)

console.log(`parsed ${declarationCount} declaration files in ${declarationPackages.join(', ')}`)
console.log(`validated exports for ${packages.map(pkg => pkg.name).join(', ')}`)

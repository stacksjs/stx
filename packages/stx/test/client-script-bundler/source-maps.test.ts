import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { alignWords, bundleOriginFile, clientSourceMapsEnabled, mapServedBundle, readBundleOrigin, wordsOf } from '../../src/bundle-source-maps'
import { bundleClientScript } from '../../src/client-script-bundler'
import { SourceMapConsumer } from '../../src/source-maps'

/**
 * Source maps of served page scripts (stacksjs/stx#2361): a position in the
 * finished text leads back to the line the developer wrote, whatever the
 * passes after Bun's build did to it.
 */

const TMP = path.join(import.meta.dir, 'temp-source-maps')

const TEMPLATE = `<script server>
const title = 'Shop'
</script>

<template>
  <h1>{{ title }}</h1>
  <button @click="buy">Buy</button>
</template>

<script client>
import { formatPrice } from '@/functions/format'

// The basket's total.
const total: number = 3

function buy(): void {
  const label = formatPrice(total)
  console.log('bought for', label)
}
</script>
`

const HELPER = `/** A price as text. */
export function formatPrice(amount: number): string {
  if (amount > 2)
    throw new RangeError('too expensive')
  return String(amount)
}
`

describe('word alignment', () => {
  const pairs = (changed: string, original: string): (string | null)[] => {
    const dictionary = new Map<string, number>()
    return [...alignWords(wordsOf(changed, dictionary).id, wordsOf(original, dictionary).id)].map(j => j === -1 ? null : `${j}`)
  }

  it('follows a text through words added and dropped', () => {
    expect(pairs('a b c d e', 'a b c d e')).toEqual(['0', '1', '2', '3', '4'])
    expect(pairs('x y a b c d', 'a b c d')).toEqual([null, null, '0', '1', '2', '3'])
    expect(pairs('a b c g h i', 'a b c d e f g h i')).toEqual(['0', '1', '2', '6', '7', '8'])
  })

  it('takes the nearest place where both agree again, not the first run it knows', () => {
    // `r s t` occurs twice in the original; the text is at the first.
    expect(pairs('a q r s t z', 'a b r s t c d e r s t z')).toEqual(['0', null, '2', '3', '4', null])
  })

  it('leaves texts with nothing in common unmatched', () => {
    expect(pairs('a b c d', 'e f g h')).toEqual([null, null, null, null])
    expect(pairs('', 'a')).toEqual([])
    expect(pairs('a b', '')).toEqual([null, null])
  })
})

describe('source maps of page bundles', () => {
  let projectRoot: string
  let cacheDir: string
  let page: string
  const before = process.env.STX_SOURCE_MAPS

  beforeEach(async () => {
    projectRoot = path.join(TMP, `project-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
    cacheDir = path.join(projectRoot, '.stx', 'bundle-cache')
    page = path.join(projectRoot, 'pages', 'index.stx')
    await Bun.write(page, TEMPLATE)
    await Bun.write(path.join(projectRoot, 'functions', 'format.ts'), HELPER)
    process.env.STX_SOURCE_MAPS = '1'
  })
  afterEach(async () => {
    if (before === undefined) delete process.env.STX_SOURCE_MAPS
    else process.env.STX_SOURCE_MAPS = before
    await fs.promises.rm(TMP, { recursive: true, force: true })
  })

  const script = /<script client>\n([\s\S]*?)<\/script>/.exec(TEMPLATE)![1]
  const build = (options: { minify?: boolean } = {}): Promise<string> =>
    bundleClientScript(script, page, { projectRoot, cacheDir, externalizeUserModules: false, ...options })
  const hashIn = (code: string): string => /__stxBundle_([0-9a-f]{12})/.exec(code)![1]

  /** Where the first occurrence of `text` in the finished file was written. */
  async function writtenAt(code: string, text: string): Promise<{ file: string | null, line: string | undefined }> {
    const map = (await mapServedBundle(code, {
      origin: hash => readBundleOrigin(cacheDir, hash),
      read: file => fs.readFileSync(path.join(projectRoot, file), 'utf8'),
    }))!
    const offset = code.indexOf(text)
    expect(offset).toBeGreaterThan(-1)
    const lines = code.slice(0, offset).split('\n')
    const original = new SourceMapConsumer(map).originalPositionFor({ line: lines.length, column: lines.at(-1)!.length })
    const content = map.sourcesContent![map.sources.indexOf(original.source!)]!
    return { file: original.source, line: content.split('\n')[original.line! - 1]?.trim() }
  }

  for (const minify of [false, true]) {
    it(`leads from a ${minify ? 'minified' : 'readable'} bundle to the .stx line and the imported module's`, async () => {
      const code = await build({ minify })
      expect(await writtenAt(code, 'bought for')).toEqual({ file: 'pages/index.stx', line: 'console.log(\'bought for\', label)' })
      expect(await writtenAt(code, 'RangeError')).toEqual({ file: 'functions/format.ts', line: 'throw new RangeError(\'too expensive\')' })
    })
  }

  it('still does after the page adds its own text and drops the line breaks', async () => {
    const code = await build({ minify: true })
    const page = `window.__stx_page_factory_x=function(data){return function(){var stx=window.stx;var {state,derived}=stx;${code.replace(/\n/g, ' ')};return {buy,total};};};\n`
    expect(await writtenAt(page, 'bought for')).toEqual({ file: 'pages/index.stx', line: 'console.log(\'bought for\', label)' })
    expect((await writtenAt(page, 'RangeError')).file).toBe('functions/format.ts')
  })

  it('maps each build of a file that holds several, and only those that kept an origin', async () => {
    const first = await build({ minify: true })
    const second = await bundleClientScript(`import { formatPrice } from '@/functions/format'\nconst other = formatPrice(1)\nconsole.log('second script', other)`, path.join(projectRoot, 'pages', 'missing.stx'), { projectRoot, cacheDir, externalizeUserModules: false, minify: true })
    const both = `${first}\n${second}`
    const map = (await mapServedBundle(both, { origin: hash => readBundleOrigin(cacheDir, hash), read: file => file.endsWith('index.stx') ? TEMPLATE : undefined }))!
    // Its file is not there to read: the script itself stands in for it.
    expect(map.sources).toContain('pages/missing.stx')
    expect(map.sourcesContent![map.sources.indexOf('pages/missing.stx')]).toContain('second script')
    const onlySecond = (await mapServedBundle(both, { origin: hash => hash === hashIn(second) ? readBundleOrigin(cacheDir, hash) : undefined }))!
    expect(onlySecond.sources).not.toContain('pages/index.stx')
    expect(await mapServedBundle(both, { origin: () => undefined })).toBeNull()
    expect(await mapServedBundle('console.log(1)', { origin: () => undefined })).toBeNull()
  })

  it('names sources from the project, never by a path of the machine that built them', async () => {
    const origin = readBundleOrigin(cacheDir, hashIn(await build()))!
    expect(origin.file).toBe('pages/index.stx')
    expect(origin.map.sources).toContain('functions/format.ts')
    expect(origin.map.sources).toContain(origin.entry)
    for (const source of origin.map.sources) expect(source.startsWith('/') || source.startsWith('..')).toBe(false)
  })

  it('serves the same script with and without maps, and keeps nothing unless asked', async () => {
    const mapped = await build({ minify: true })
    expect(mapped).not.toMatch(/sourceMappingURL|debugId/)
    delete process.env.STX_SOURCE_MAPS
    expect(clientSourceMapsEnabled()).toBe(false)
    const plain = await build({ minify: true })
    expect(hashIn(plain)).not.toBe(hashIn(mapped))
    expect(plain.replaceAll(hashIn(plain), 'x')).toBe(mapped.replaceAll(hashIn(mapped), 'x'))
    expect(fs.existsSync(bundleOriginFile(cacheDir, hashIn(plain)))).toBe(false)
  })
})

describe('scripts no build accounts for', () => {
  const COMPONENT = `<script client>
const open = state(false)

function toggleMenu(event) {
  const wanted = !open()
  open.set(wanted)
  if (wanted)
    document.querySelector('#menu').focus()
}
</script>
<button @click="toggleMenu($event)">Menu</button>
`
  const SERVER_ONLY = `<script server>
const wanted = await loadMenu('#menu')
const rows = wanted.map(row => row.title)
</script>
`
  const templates = [{ file: 'components/Menu.stx', content: COMPONENT }, { file: 'components/Rows.stx', content: SERVER_ONLY }]
  const body = /<script client>\n([\s\S]*?)<\/script>/.exec(COMPONENT)![1]
  const source = `(function() { const factories = window.__stxComponentFactories; factories["1"] = function(scope) { const { state } = window.stx; ${body}; return { open, toggleMenu } }; })();`

  async function lineOf(code: string, text: string, options: Parameters<typeof mapServedBundle>[1]): Promise<string | undefined> {
    const map = (await mapServedBundle(code, options))!
    const original = new SourceMapConsumer(map).originalPositionFor({ line: 1, column: code.indexOf(text) })
    return `${original.source}:${map.sourcesContent![0]!.split('\n')[original.line! - 1]?.trim()}`
  }

  it('recognizes a template script by its words, and never offers a server script', async () => {
    const code = source.replace(/\n\s*/g, ' ')
    const map = (await mapServedBundle(code, { origin: () => undefined, templates }))!
    expect(map.sources).toEqual(['components/Menu.stx'])
    expect(await lineOf(code, 'focus', { origin: () => undefined, templates })).toBe('components/Menu.stx:document.querySelector(\'#menu\').focus()')
  })

  it('follows a script whose names were shortened back through the text it was made from', async () => {
    const minified = new Bun.Transpiler({ loader: 'js', minify: { whitespace: true, identifiers: true, syntax: true } } as ConstructorParameters<typeof Bun.Transpiler>[0]).transformSync(source).trim()
    expect(minified).not.toContain('wanted')
    const options = { origin: () => undefined, templates, minified: [{ source, minified }] }
    expect(await lineOf(`window.x=1;${minified}`, 'focus', options)).toBe('components/Menu.stx:document.querySelector(\'#menu\').focus()')
    expect(await lineOf(`window.x=1;${minified}`, '.set(', options)).toBe('components/Menu.stx:open.set(wanted)')
  })

  it('makes no map for a script the project did not write', async () => {
    expect(await mapServedBundle('(function(){var a=1;var b=2;var c=3;console.log(a,b,c,window.location.href)})()', { origin: () => undefined, templates })).toBeNull()
  })
})

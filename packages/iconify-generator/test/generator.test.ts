import type { IconData } from '@stacksjs/iconify-core'
import type { IconifyCollection, IconifyIconData } from '../src/index'
import { describe, expect, it } from 'bun:test'
import {
  convertIconData,
  fetchCollectionIcons,
  generateBuildFile,
  generateDocumentation,
  generateIconComponent,
  generateIconData,
  generateIndexFile,
  generatePackageJson,
  generateReadme,
  generateTypesFile,
  toCamelCase,
  toPascalCase,
} from '../src/index'

const ALL_RESERVED_WORDS = [
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'import',
  'in',
  'instanceof',
  'new',
  'null',
  'return',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'var',
  'void',
  'while',
  'with',
  'let',
  'static',
  'yield',
  'implements',
  'interface',
  'package',
  'private',
  'protected',
  'public',
  'await',
  'eval',
  'arguments',
]

function makeCollection(overrides: Partial<IconifyCollection> = {}): IconifyCollection {
  return {
    prefix: 'lucide',
    name: 'Lucide',
    total: 1500,
    author: { name: 'Lucide Contributors', url: 'https://lucide.dev' },
    license: { title: 'ISC', spdx: 'ISC', url: 'https://lucide.dev/license' },
    height: 24,
    category: 'General',
    palette: false,
    ...overrides,
  }
}

describe('toCamelCase', () => {
  it('converts standard kebab-case names to camelCase', () => {
    expect(toCamelCase('home')).toBe('home')
    expect(toCamelCase('arrow-left')).toBe('arrowLeft')
    expect(toCamelCase('account-box-outline')).toBe('accountBoxOutline')
    expect(toCamelCase('a-b-c-d')).toBe('aBCD')
  })

  it('appends trailing underscore to every JS, strict-mode, and restricted binding reserved word', () => {
    const transpiler = new Bun.Transpiler({ loader: 'ts' })
    for (const word of ALL_RESERVED_WORDS) {
      const result = toCamelCase(word)
      expect(result).toBe(`${word}_`)
      // Must parse as a strict-mode ESM binding without syntax errors
      expect(() => transpiler.transformSync(`export const ${result} = 1; export default ${result};`)).not.toThrow()
    }
  })

  it('does not append trailing underscore when a reserved word is part of a compound name', () => {
    expect(toCamelCase('switch-off')).toBe('switchOff')
    expect(toCamelCase('delete-forever')).toBe('deleteForever')
    expect(toCamelCase('export-variant')).toBe('exportVariant')
    expect(toCamelCase('class-list')).toBe('classList')
    expect(toCamelCase('default-user')).toBe('defaultUser')
    expect(toCamelCase('await-sync')).toBe('awaitSync')
  })

  it('prefixes digit-starting names with an underscore', () => {
    expect(toCamelCase('2')).toBe('_2')
    expect(toCamelCase('3d-move')).toBe('_3dMove')
    expect(toCamelCase('100-percent')).toBe('_100Percent')
    expect(toCamelCase('0-circle-fill')).toBe('_0CircleFill')
    expect(toCamelCase('24-hours-line')).toBe('_24HoursLine')
    expect(toCamelCase('4k')).toBe('_4k')
  })

  it('sanitizes illegal identifier characters (dots, slashes, colons, spaces, symbols)', () => {
    expect(toCamelCase('node.js')).toBe('node_js')
    expect(toCamelCase('v1.2.3')).toBe('v1_2_3')
    expect(toCamelCase('a/b/c')).toBe('a_b_c')
    expect(toCamelCase('mdi:home')).toBe('mdi_home')
    expect(toCamelCase('my icon name')).toBe('my_icon_name')
    expect(toCamelCase('c++')).toBe('c__')
    expect(toCamelCase('foo@bar#baz')).toBe('foo_bar_baz')
  })

  it('handles hyphens in edge positions and preserves valid _ and $ characters', () => {
    expect(toCamelCase('-leading')).toBe('Leading')
    expect(toCamelCase('trailing-')).toBe('trailing_')
    expect(toCamelCase('double--dash')).toBe('double_Dash')
    expect(toCamelCase('upper-Case')).toBe('upper_Case')
    expect(toCamelCase('under_score')).toBe('under_score')
    expect(toCamelCase('$dollar')).toBe('$dollar')
    expect(toCamelCase('')).toBe('')
  })

  it('handles hyphen followed by digit by collapsing the hyphen', () => {
    expect(toCamelCase('mp-401')).toBe('mp401')
    expect(toCamelCase('mp-4-01')).toBe('mp401')
    expect(toCamelCase('h-1')).toBe('h1')
  })
})

describe('toPascalCase', () => {
  it('capitalizes the first character of camelCased names', () => {
    expect(toPascalCase('mdi')).toBe('Mdi')
    expect(toPascalCase('heroicons-outline')).toBe('HeroiconsOutline')
    expect(toPascalCase('fa6-solid')).toBe('Fa6Solid')
    expect(toPascalCase('simple-icons')).toBe('SimpleIcons')
  })

  it('handles digit-prefixed, reserved, and empty inputs', () => {
    expect(toPascalCase('3d-move')).toBe('_3dMove')
    expect(toPascalCase('switch')).toBe('Switch_')
    expect(toPascalCase('')).toBe('')
  })
})

describe('convertIconData', () => {
  it('uses 24x24 default dimensions and derives viewBox when icon lacks dimensions', () => {
    const raw: IconifyIconData = { body: '<path d="M0 0"/>' }
    expect(convertIconData(raw)).toEqual({
      body: '<path d="M0 0"/>',
      width: 24,
      height: 24,
      viewBox: '0 0 24 24',
    })
  })

  it('applies custom defaultWidth and defaultHeight when icon dimensions are omitted', () => {
    const raw: IconifyIconData = { body: '<rect width="16" height="20"/>' }
    expect(convertIconData(raw, 16, 20)).toEqual({
      body: '<rect width="16" height="20"/>',
      width: 16,
      height: 20,
      viewBox: '0 0 16 20',
    })
  })

  it('prefers icon-specific width/height over defaults and handles partial overrides', () => {
    expect(convertIconData({ body: '<g/>', width: 32, height: 48 }, 16, 16)).toEqual({
      body: '<g/>',
      width: 32,
      height: 48,
      viewBox: '0 0 32 48',
    })

    expect(convertIconData({ body: '<g/>', width: 32 }, 16, 20)).toEqual({
      body: '<g/>',
      width: 32,
      height: 20,
      viewBox: '0 0 32 20',
    })

    expect(convertIconData({ body: '<g/>', height: 40 }, 16, 20)).toEqual({
      body: '<g/>',
      width: 16,
      height: 40,
      viewBox: '0 0 16 40',
    })
  })

  it('preserves explicit zero width/height and omits extra iconify metadata fields', () => {
    const raw: IconifyIconData = {
      body: '<path d="M1 1"/>',
      width: 0,
      height: 0,
      left: 2,
      top: 4,
      rotate: 1,
      hFlip: true,
      vFlip: false,
    }
    const converted = convertIconData(raw, 20, 20)
    expect(converted).toEqual({
      body: '<path d="M1 1"/>',
      width: 0,
      height: 0,
      viewBox: '0 0 0 0',
    })
    expect('left' in converted).toBe(false)
    expect('hFlip' in converted).toBe(false)
  })
})

describe('generateIconData', () => {
  it('emits valid TypeScript module with named and default exports', () => {
    const iconData: IconData = {
      body: '<path fill="currentColor" d="M0 0h24v24H0z"/>',
      width: 24,
      height: 24,
      viewBox: '0 0 24 24',
    }
    const output = generateIconData('arrow-left', iconData)

    expect(output).toContain("import type { IconData } from '@stacksjs/iconify-core'")
    expect(output).toContain('export const arrowLeft: IconData =')
    expect(output).toContain('export default arrowLeft')
    expect(output).toContain(JSON.stringify(iconData, null, 2))

    const transpiler = new Bun.Transpiler({ loader: 'ts' })
    expect(() => transpiler.transformSync(output)).not.toThrow()
  })

  it('produces syntactically valid TS for reserved words and digit-prefixed icon names', () => {
    const iconData: IconData = { body: '<path d="M0 0"/>', width: 24, height: 24, viewBox: '0 0 24 24' }
    const transpiler = new Bun.Transpiler({ loader: 'ts' })

    for (const name of ['switch', 'delete', 'class', 'export', 'eval', '3d-move', '2', 'node.js']) {
      const code = generateIconData(name, iconData)
      expect(() => transpiler.transformSync(code)).not.toThrow()
    }

    expect(generateIconData('switch', iconData)).toContain('export const switch_: IconData')
    expect(generateIconData('3d-move', iconData)).toContain('export const _3dMove: IconData')
  })
})

describe('generateIconComponent', () => {
  it('generates an stx component template with embedded SVG script and defaults', () => {
    const component = generateIconComponent('home', {
      body: '<path fill="currentColor" d="M1 1"/>',
      width: 32,
      height: 40,
      viewBox: '0 0 32 40',
    })

    expect(component).toContain('<script>')
    expect(component).toContain('</script>')
    expect(component).toContain('{!! svg !!}')
    expect(component).toContain('?? 32')
    expect(component).toContain('?? 40')
    expect(component).toContain('const viewBox = "0 0 32 40"')
    expect(component).toContain('let body = "<path fill=\\"currentColor\\" d=\\"M1 1\\"/>"')
  })

  it('falls back to 24x24 and derived viewBox when iconData omits them', () => {
    const component = generateIconComponent('bare', { body: '<circle r="5"/>' })

    expect(component).toContain('?? 24')
    expect(component).toContain('const viewBox = "0 0 24 24"')
  })

  it('emits an executable script block that renders SVG across prop combinations', () => {
    const component = generateIconComponent('star', {
      body: '<path fill="currentColor" d="M0 0"/><path stroke="currentColor" d="M1 1"/>',
      width: 24,
      height: 24,
    })

    const match = component.match(/<script>\n([\s\S]*?)\n<\/script>/)
    expect(match).not.toBeNull()
    const scriptBody = match![1]

    const evalComponent = (props: Record<string, unknown> = {}): string => {
      const keys = ['width', 'height', 'size', 'color', 'hFlip', 'vFlip', 'rotate', 'style', 'className']
      // eslint-disable-next-line no-new-func
      const fn = new Function(...keys, `${scriptBody}\nreturn svg;`)
      return fn(...keys.map(k => props[k]))
    }

    expect(evalComponent()).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M0 0"/><path stroke="currentColor" d="M1 1"/></svg>',
    )

    expect(evalComponent({
      size: 32,
      width: 48,
      color: '#ff0000',
      hFlip: true,
      vFlip: true,
      rotate: '2',
      className: 'star-icon',
      style: 'opacity: 0.5;',
    })).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="32" viewBox="0 0 24 24" class="star-icon" style="transform: scaleX(-1) scaleY(-1) rotate(180deg); opacity: 0.5;"><path fill="#ff0000" d="M0 0"/><path stroke="#ff0000" d="M1 1"/></svg>',
    )

    expect(evalComponent({ width: 0, size: 32 })).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="0" height="32" viewBox="0 0 24 24"><path fill="currentColor" d="M0 0"/><path stroke="currentColor" d="M1 1"/></svg>',
    )
  })
})

describe('generateIndexFile', () => {
  it('exports normal icon names and re-exports types', () => {
    const index = generateIndexFile(['home', 'arrow-left', 'switch'])

    expect(index).toContain("export { default as home } from './home.js'")
    expect(index).toContain("export { default as arrowLeft } from './arrow-left.js'")
    expect(index).toContain("export { default as switch_ } from './switch.js'")
    expect(index).toContain("export * from './types.js'")
  })

  it('disambiguates mp-401 vs mp-4-01 collisions', () => {
    const index = generateIndexFile(['mp-401', 'mp-4-01'])

    expect(index).toContain("export { default as mp401 } from './mp-401.js'")
    expect(index).toContain("export { default as mp_4_01 } from './mp-4-01.js'")

    const transpiler = new Bun.Transpiler({ loader: 'ts' })
    expect(() => transpiler.transformSync(index)).not.toThrow()
  })

  it('disambiguates triple and quadruple collisions with numeric suffixes', () => {
    const index = generateIndexFile(['foo-10', 'foo-1-0', 'foo_1_0', 'foo.1.0'])

    expect(index).toContain("export { default as foo10 } from './foo-10.js'")
    expect(index).toContain("export { default as foo_1_0 } from './foo-1-0.js'")
    expect(index).toContain("export { default as foo_1_0_2 } from './foo_1_0.js'")
    expect(index).toContain("export { default as foo_1_0_3 } from './foo.1.0.js'")

    const transpiler = new Bun.Transpiler({ loader: 'ts' })
    expect(() => transpiler.transformSync(index)).not.toThrow()
  })

  it('disambiguates digit-starting collisions with leading underscore and numeric fallback', () => {
    const index = generateIndexFile(['2-01', '20-1', '20.1', '20_1'])

    expect(index).toContain("export { default as _201 } from './2-01.js'")
    expect(index).toContain("export { default as _20_1 } from './20-1.js'")
    expect(index).toContain("export { default as _20_1_2 } from './20.1.js'")
    expect(index).toContain("export { default as _20_1_3 } from './20_1.js'")

    const transpiler = new Bun.Transpiler({ loader: 'ts' })
    expect(() => transpiler.transformSync(index)).not.toThrow()
  })

  it('handles empty icon list cleanly', () => {
    const index = generateIndexFile([])

    expect(index).toContain('// Icon data exports')
    expect(index).toContain("export * from './types.js'")
  })
})

describe('generateTypesFile', () => {
  it('generates PascalCase Icon alias and re-exports core types', () => {
    const content = generateTypesFile('heroicons-outline')

    expect(content).toContain("import type { IconData, IconProps } from '@stacksjs/iconify-core'")
    expect(content).toContain('export type { IconData, IconProps }')
    expect(content).toContain('export type HeroiconsOutlineIcon = IconData')
  })

  it('handles simple and digit-prefixed prefixes', () => {
    expect(generateTypesFile('mdi')).toContain('export type MdiIcon = IconData')
    expect(generateTypesFile('3d-set')).toContain('export type _3dSetIcon = IconData')
  })
})

describe('generatePackageJson', () => {
  it('generates valid JSON with author and license from collectionInfo', () => {
    const raw = generatePackageJson('lucide', makeCollection(), 1500)
    const pkg = JSON.parse(raw)

    expect(pkg.name).toBe('@stacksjs/iconify-lucide')
    expect(pkg.type).toBe('module')
    expect(pkg.description).toBe('Lucide icons for stx from Iconify')
    expect(pkg.author).toBe('Lucide Contributors')
    expect(pkg.license).toBe('ISC')
    expect(pkg.repository.directory).toBe('packages/iconify-lucide')
    expect(pkg.keywords).toContain('lucide')
    expect(pkg.keywords).toContain('Lucide')
    expect(pkg.sideEffects).toBe(false)
    expect(pkg.exports['.']).toEqual({ types: './dist/index.d.ts', import: './dist/index.js' })
    expect(pkg.dependencies['@stacksjs/iconify-core']).toBe('workspace:*')
  })

  it('defaults author to Iconify and license to MIT when missing', () => {
    const minimal: IconifyCollection = { prefix: 'custom', name: 'Custom Set', total: 5 }
    const pkg = JSON.parse(generatePackageJson('custom', minimal, 5))

    expect(pkg.author).toBe('Iconify')
    expect(pkg.license).toBe('MIT')
  })
})

describe('generateBuildFile', () => {
  it('generates syntactically valid build script referencing the collection prefix', () => {
    const buildTs = generateBuildFile('tabler')

    expect(buildTs).toContain('@stacksjs/iconify-tabler')
    expect(buildTs).toContain('function isDistFresh()')
    expect(buildTs).toContain('await Bun.build({')
    expect(buildTs).toContain('plugins: [dts()]')

    const transpiler = new Bun.Transpiler({ loader: 'ts' })
    expect(() => transpiler.transformSync(buildTs)).not.toThrow()
  })
})

describe('generateReadme', () => {
  it('includes icon count, author with url, and license with url', () => {
    const readme = generateReadme('lucide', makeCollection(), 1500)

    expect(readme).toContain('# @stacksjs/iconify-lucide')
    expect(readme).toContain('bun add @stacksjs/iconify-lucide')
    expect(readme).toContain('This package contains 1500 icons from Lucide.')
    expect(readme).toContain('ISC')
    expect(readme).toContain('License: https://lucide.dev/license')
    expect(readme).toContain('- Icons: Lucide Contributors (https://lucide.dev)')
  })

  it('handles missing author, license, and optional urls', () => {
    const minimal: IconifyCollection = { prefix: 'min', name: 'Minimal', total: 0 }
    const readme = generateReadme('min', minimal, 0)

    expect(readme).toContain('This package contains 0 icons from Minimal.')
    expect(readme).toContain('MIT')
    expect(readme).not.toContain('License: http')
    expect(readme).toContain('- Icons: Iconify\n')
  })

  it('omits url parentheses when author and license have no urls', () => {
    const noUrls: IconifyCollection = {
      prefix: 'plain',
      name: 'Plain',
      total: 10,
      author: { name: 'Jane' },
      license: { title: 'Apache 2.0', spdx: 'Apache-2.0' },
    }
    const readme = generateReadme('plain', noUrls, 10)

    expect(readme).toContain('Apache 2.0')
    expect(readme).not.toContain('License: ')
    expect(readme).toContain('- Icons: Jane\n')
  })
})

describe('generateDocumentation', () => {
  it('renders color icon guidance when palette is true', () => {
    const doc = generateDocumentation('noto', makeCollection({ prefix: 'noto', name: 'Noto Emoji', palette: true }), ['grinning-face', 'fire'])

    expect(doc).toContain('**Palette:** Yes (color icons)')
    expect(doc).toContain('### Color Icons')
    expect(doc).not.toContain('### Monotone Icons')
    expect(doc).not.toContain('.text-primary {')
  })

  it('renders monotone icon guidance and CSS block when palette is false', () => {
    const doc = generateDocumentation('lucide', makeCollection({ palette: false }), ['home', 'arrow-left'])

    expect(doc).toContain('**Palette:** No (monotone icons)')
    expect(doc).toContain('### Monotone Icons')
    expect(doc).toContain('.text-primary {')
    expect(doc).toContain('<HomeIcon size="24" />')
    expect(doc).toContain('- `home`')
    expect(doc).toContain('- `arrowLeft`')
  })

  it('omits Palette metadata line when palette is undefined and defaults to monotone section', () => {
    const doc = generateDocumentation('plain', makeCollection({ palette: undefined }), ['star'])

    expect(doc).not.toContain('**Palette:**')
    expect(doc).toContain('### Monotone Icons')
    expect(doc).toContain('.text-primary {')
  })

  it('handles empty iconNames array with fallback component and data names', () => {
    const doc = generateDocumentation('empty-set', makeCollection({ prefix: 'empty-set', name: 'Empty Set' }), [])

    expect(doc).toContain('**Total Icons:** 0')
    expect(doc).toContain('This package contains **0** icons:')
    expect(doc).toContain('<Icon height="1em" />')
    expect(doc).toContain('<DraftsIcon height="1em" />')
    expect(doc).toContain('const svg = renderIcon(icon, { size: 24 })')
    expect(doc).toContain('.emptySet-icon {')
  })

  it('handles missing author, license, and category gracefully', () => {
    const minimal: IconifyCollection = { prefix: 'bare', name: 'Bare Icons', total: 2 }
    const doc = generateDocumentation('bare', minimal, ['check', 'x-mark'])

    expect(doc).not.toContain('**Author:**')
    expect(doc).not.toContain('**License:**')
    expect(doc).not.toContain('**Category:**')
    expect(doc).not.toContain('**Palette:**')
    expect(doc).toContain('## License\n\nMIT')
    expect(doc).not.toContain('See [license details]')
    expect(doc).toContain('- **Icons**: Iconify\n')
  })

  it('includes author/license website links when present and lists all icons beyond 5 examples', () => {
    const icons = ['icon-1', 'icon-2', 'icon-3', 'icon-4', 'icon-5', 'icon-6', 'icon-7']
    const doc = generateDocumentation('lucide', makeCollection(), icons)

    expect(doc).toContain('**Author:** Lucide Contributors ([Website](https://lucide.dev))')
    expect(doc).toContain('**License:** ISC ([Details](https://lucide.dev/license))')
    expect(doc).toContain('**Category:** General')
    expect(doc).toContain('See [license details](https://lucide.dev/license)')
    expect(doc).toContain('- `icon1`')
    expect(doc).toContain('- `icon7`')
    expect(doc).toContain("import { icon1, icon2, icon3 } from '@stacksjs/iconify-lucide'")
  })
})

describe('fetchCollectionIcons (local @iconify/json)', () => {
  it('loads a full collection from local @iconify/json without network calls', async () => {
    const data = await fetchCollectionIcons('bytesize')

    expect(data.prefix).toBe('bytesize')
    expect(Object.keys(data.icons).length).toBeGreaterThan(50)
    expect(data.icons.activity).toBeDefined()
    expect(typeof data.icons.activity.body).toBe('string')
  })

  it('filters to only the requested icons when icons array is provided', async () => {
    const data = await fetchCollectionIcons('bytesize', ['activity', 'alert', 'arrow-left'])

    expect(data.prefix).toBe('bytesize')
    expect(Object.keys(data.icons).sort()).toEqual(['activity', 'alert', 'arrow-left'])
    expect(data.icons['arrow-left'].body).toContain('<')
  })

  it('silently skips missing icon names while returning valid ones', async () => {
    const data = await fetchCollectionIcons('bytesize', ['activity', 'definitely-does-not-exist', 'ban'])

    expect(Object.keys(data.icons).sort()).toEqual(['activity', 'ban'])
  })

  it('returns an empty icons map when none of the requested icons exist in the collection', async () => {
    const data = await fetchCollectionIcons('bytesize', ['nonexistent-a', 'nonexistent-b'])

    expect(data.prefix).toBe('bytesize')
    expect(data.icons).toEqual({})
  })

  it('returns the full collection when icons filter is an empty array', async () => {
    const data = await fetchCollectionIcons('bytesize', [])

    expect(data.prefix).toBe('bytesize')
    expect(Object.keys(data.icons).length).toBeGreaterThan(50)
  })
})

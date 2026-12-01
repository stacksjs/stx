import { afterEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { componentContractChecks } from '../../src/component-contract-checks'
import { usesSharedImageApi } from '../../src/component-image-usage'
import { htmlTags, rendersAsElement } from '../../src/component-tags'
import { parseEmitsDeclaration } from '../../src/emits-declaration'
import {
  inheritedContextBindings,
  inheritedContextChecks,
  inheritedContextContract,
} from '../../src/inherited-context'

function extractAllScriptBodies(source: string): string {
  const matches = [...source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
  return matches.map(m => m[1] || '').join('\n')
}

describe('component-tags edge cases', () => {
  it('contains core HTML, dynamic component, and SVG tag names in htmlTags', () => {
    expect(htmlTags.has('div')).toBe(true)
    expect(htmlTags.has('component')).toBe(true)
    expect(htmlTags.has('slot')).toBe(true)
    expect(htmlTags.has('clipPath')).toBe(true)
    expect(htmlTags.has('feGaussianBlur')).toBe(true)
    expect(htmlTags.has('foreignObject')).toBe(true)
    expect(htmlTags.has('my-card')).toBe(false)
    expect(htmlTags.has('Button')).toBe(false)
  })

  it('classifies standard HTML, uppercase HTML, SVG camelCase, kebab-case, PascalCase, and unknown lowercase tags', () => {
    // Standard HTML and SVG lowercase tags
    expect(rendersAsElement('div')).toBe(true)
    expect(rendersAsElement('span')).toBe(true)
    expect(rendersAsElement('svg')).toBe(true)
    expect(rendersAsElement('path')).toBe(true)
    expect(rendersAsElement('template')).toBe(true)

    // Dynamic <component> tag is never a plain element
    expect(rendersAsElement('component')).toBe(false)

    // Kebab-case tags could resolve to component files, never certain elements
    expect(rendersAsElement('my-card')).toBe(false)
    expect(rendersAsElement('x-button')).toBe(false)
    expect(rendersAsElement('A-B')).toBe(false)

    // All-uppercase HTML/SVG tags stay elements; all-uppercase unknown tags are components
    expect(rendersAsElement('DIV')).toBe(true)
    expect(rendersAsElement('BR')).toBe(true)
    expect(rendersAsElement('CLIPPATH')).toBe(true)
    expect(rendersAsElement('CARD')).toBe(false)
    expect(rendersAsElement('NAVBAR')).toBe(false)

    // PascalCase names are components even when matching an HTML tag case-insensitively
    expect(rendersAsElement('Div')).toBe(false)
    expect(rendersAsElement('Button')).toBe(false)
    expect(rendersAsElement('Svg')).toBe(false)
    expect(rendersAsElement('ClipPath')).toBe(false)

    // Unknown lowercase words are components, while camelCase stays an element
    expect(rendersAsElement('card')).toBe(false)
    expect(rendersAsElement('modal')).toBe(false)
    expect(rendersAsElement('clipPath')).toBe(true)
    expect(rendersAsElement('linearGradient')).toBe(true)
    expect(rendersAsElement('customThing')).toBe(true)

    // Empty string
    expect(rendersAsElement('')).toBe(false)
  })
})

describe('emits-declaration edge cases', () => {
  it('returns null when defineEmits is absent or only inside comments/strings', () => {
    expect(parseEmitsDeclaration('')).toBeNull()
    expect(parseEmitsDeclaration('const x = 1')).toBeNull()
    expect(parseEmitsDeclaration('// defineEmits<["a"]>()')).toBeNull()
    expect(parseEmitsDeclaration(`const s = "defineEmits(['a'])"`)).toBeNull()
  })

  it('parses type-based object syntax including single, empty, multi, optional, rest, quoted, and non-tuple payloads', () => {
    const code = `
      const emit = defineEmits<{
        change: [value: string]
        close: []
        pair: [a: number, b: string]
        optLabel: [item?: string]
        optAnon: [number?]
        restArgs: [...args: string[]]
        'update:modelValue': [value: Record<string, Array<{ id: number }>>]
        "item-click": [id: number]
        direct: boolean
      }>()
    `
    const parsed = parseEmitsDeclaration(code)
    expect(parsed).not.toBeNull()
    expect(parsed!.typeName).toBeUndefined()
    expect(parsed!.events).toEqual({
      change: { detailType: 'string' },
      close: { detailType: '[]' },
      pair: { detailType: '[a: number, b: string]' },
      optLabel: { detailType: '(string) | undefined | []' },
      optAnon: { detailType: '(number) | undefined | []' },
      restArgs: { detailType: '[...args: string[]]' },
      'update:modelValue': { detailType: 'Record<string, Array<{ id: number }>>' },
      'item-click': { detailType: 'number' },
      direct: { detailType: 'boolean' },
    })
  })

  it('parses call-signature overload syntax including union event names and multi-arg overloads', () => {
    const code = `
      const emit = defineEmits<{
        (e: 'open' | 'close', reason: string): void
        (e: 'move', x: number, y: number): void
        (e: 'ping'): void
      }>()
    `
    const parsed = parseEmitsDeclaration(code)
    expect(parsed).not.toBeNull()
    expect(parsed!.events).toEqual({
      open: { detailType: 'string' },
      close: { detailType: 'string' },
      move: { detailType: '[x: number, y: number]' },
      ping: { detailType: '[]' },
    })
  })

  it('resolves local named interface and type alias declarations', () => {
    const withInterface = `
      interface CardEmits {
        select: [id: number]
      }
      const emit = defineEmits<CardEmits>()
    `
    const res1 = parseEmitsDeclaration(withInterface)
    expect(res1!.typeName).toBe('CardEmits')
    expect(res1!.events).toEqual({ select: { detailType: 'number' } })

    const withTypeAlias = `
      type PanelEmits = {
        toggle: [open?: boolean]
      }
      defineEmits<PanelEmits>()
    `
    const res2 = parseEmitsDeclaration(withTypeAlias)
    expect(res2!.typeName).toBe('PanelEmits')
    expect(res2!.events).toEqual({ toggle: { detailType: '(boolean) | undefined | []' } })

    const missingType = `defineEmits<ExternalEmits>()`
    const res3 = parseEmitsDeclaration(missingType)
    expect(res3!.typeName).toBe('ExternalEmits')
    expect(res3!.events).toEqual({})
  })

  it('parses runtime array and runtime object validator forms and safely handles prototype keys', () => {
    const arrRes = parseEmitsDeclaration(`const emit = defineEmits(['change', "update:value", 'toString', 'constructor'])`)
    expect(arrRes!.events).toEqual({
      change: { detailType: 'unknown' },
      'update:value': { detailType: 'unknown' },
      toString: { detailType: 'unknown' },
      constructor: { detailType: 'unknown' },
    })
    expect(Object.getPrototypeOf(arrRes!.events)).toBeNull()

    const objRes = parseEmitsDeclaration(`
      defineEmits({
        submit: (v: string) => v.length > 0,
        'row-click': null,
      })
    `)
    expect(objRes!.events).toEqual({
      submit: { detailType: 'unknown' },
      'row-click': { detailType: 'unknown' },
    })
  })

  it('handles empty or malformed defineEmits declarations gracefully', () => {
    expect(parseEmitsDeclaration('defineEmits()')!.events).toEqual({})
    expect(parseEmitsDeclaration('defineEmits<{}>()')!.events).toEqual({})
    expect(parseEmitsDeclaration('defineEmits([])')!.events).toEqual({})
    expect(parseEmitsDeclaration('defineEmits({})')!.events).toEqual({})
    expect(parseEmitsDeclaration('defineEmits<{ (malformed): void }>()')!.events).toEqual({})
  })
})

describe('component-image-usage edge cases', () => {
  it('requires src or source (never both) and alt or decorative', () => {
    expect(usesSharedImageApi([], [], {})).toBe(false)
    expect(usesSharedImageApi(['src', 'fit'], [], {})).toBe(false)
    expect(usesSharedImageApi(['alt', 'fit'], [], { alt: 'Photo' })).toBe(false)
    expect(usesSharedImageApi(['src', 'source', 'alt', 'fit'], [], { alt: 'Photo' })).toBe(false)
    expect(usesSharedImageApi(['src', 'alt', 'fit'], [], { alt: 'Photo' })).toBe(true)
    expect(usesSharedImageApi(['source', 'alt', 'resizeMode'], [], { alt: 'Photo' })).toBe(true)
  })

  it('validates SSR accessibility requirements on alt and decorative initial values', () => {
    // Empty or whitespace alt without decorative is rejected
    expect(usesSharedImageApi(['src', 'alt', 'fit'], [], { alt: '' })).toBe(false)
    expect(usesSharedImageApi(['src', 'alt', 'fit'], [], { alt: '   ' })).toBe(false)
    expect(usesSharedImageApi(['src', 'alt', 'fit'], [], { alt: 123 })).toBe(false)

    // Decorative truthy values (including empty string boolean attribute) allow shared API
    expect(usesSharedImageApi(['src', 'decorative', 'fit'], [], { decorative: true })).toBe(true)
    expect(usesSharedImageApi(['src', 'decorative', 'fit'], [], { decorative: 'true' })).toBe(true)
    expect(usesSharedImageApi(['src', 'decorative', 'fit'], [], { decorative: '' })).toBe(true)
    expect(usesSharedImageApi(['src', 'decorative', 'fit'], [], { decorative: 'yes' })).toBe(true)

    // Falsy decorative strings and booleans are rejected without meaningful alt
    for (const falsy of ['false', 'FALSE', ' 0 ', 'off', 'no', false, 0, null, undefined]) {
      expect(usesSharedImageApi(['src', 'decorative', 'fit'], [], { decorative: falsy })).toBe(false)
    }
  })

  it('rejects excluded primitive/transformation props, conflicting fit pairs, and non-load/error events', () => {
    const excluded = [
      'defaultSource',
      'default-source',
      'default_source',
      'provider',
      'format',
      'densities',
      'quality',
      'preload',
      'modifiers',
      'preset',
    ]
    for (const prop of excluded) {
      expect(usesSharedImageApi(['src', 'alt', 'fit', prop], [], { alt: 'ok' })).toBe(false)
    }

    // Conflicting native vs web fit props
    expect(usesSharedImageApi(['src', 'alt', 'resizeMode', 'fit'], [], { alt: 'ok' })).toBe(false)
    expect(usesSharedImageApi(['src', 'alt', 'resize-mode', 'object-fit'], [], { alt: 'ok' })).toBe(false)

    // Events: only load and error (case-insensitive, stripping @ and modifiers) are allowed
    expect(usesSharedImageApi(['src', 'alt', 'fit'], ['@load', '@error.once', 'LOAD'], { alt: 'ok' })).toBe(true)
    expect(usesSharedImageApi(['src', 'alt', 'fit'], ['@click'], { alt: 'ok' })).toBe(false)
    expect(usesSharedImageApi(['src', 'alt', 'fit'], ['loadStart'], { alt: 'ok' })).toBe(false)
  })

  it('requires at least one opt-in presentation prop and normalizes kebab/snake/camel case', () => {
    // Plain src/source calls without presentation props stay on primitive
    expect(usesSharedImageApi(['src', 'alt'], [], { alt: 'Photo' })).toBe(false)
    expect(usesSharedImageApi(['source', 'alt'], [], { alt: 'Photo' })).toBe(false)

    const presentationProps = [
      'fit',
      'objectFit',
      'object-fit',
      'resizeMode',
      'resize_mode',
      'position',
      'object-position',
      'rounded',
      'aspect-ratio',
      'zoom_on_hover',
      'sources',
      'webp-src',
      'webpSrcset',
    ]
    for (const prop of presentationProps) {
      expect(usesSharedImageApi(['src', 'alt', prop], [], { alt: 'Photo' })).toBe(true)
    }
  })
})

describe('component-contract-checks edge cases', () => {
  const tempDirs: string[] = []

  function makeTempProject(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stx-contract-test-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('returns empty results when no components are resolved', () => {
    const dir = makeTempProject()
    const pagePath = path.join(dir, 'page.stx')
    const source = '<div class="wrap"><component :is="dyn" /><UnknownComp title="x" /></div>'
    const res = componentContractChecks(source, source, {
      filePath: pagePath,
      componentsDir: path.join(dir, 'components'),
      projectRoot: dir,
      scriptCode: extractAllScriptBodies,
    })
    expect(res.declarations).toBe('')
    expect(res.checks).toEqual([])
    expect(res.events.size).toBe(0)
    expect(res.dependencies.size).toBe(0)
  })

  it('checks static, boolean, dynamic, braced, kebab-case, v-model, and event bindings', () => {
    const dir = makeTempProject()
    const componentsDir = path.join(dir, 'components')
    fs.mkdirSync(componentsDir, { recursive: true })

    const buttonFile = path.join(componentsDir, 'ActionButton.stx')
    fs.writeFileSync(
      buttonFile,
      `<script server>
        const props = defineProps<{
          label: string
          myCount?: number
          active?: boolean
          modelValue?: string
          title?: string
          payload?: { a: string }
        }>()
        const emit = defineEmits<{ save: [id: number]; close: [] }>()
      </script>
      <button>{{ label }}</button>`,
    )

    const pagePath = path.join(dir, 'page.stx')
    const source = [
      `<ActionButton`,
      `  label="Go"`,
      `  active="true"`,
      `  :my-count="count"`,
      `  v-model="val"`,
      `  v-model:title.trim="t"`,
      `  payload={{ a: '}>' }}`,
      `  v-if="show"`,
      `  x-show="vis"`,
      `  :key="id"`,
      `  @save.prevent="onSave"`,
      `  v-on:close="onClose"`,
      `  @save`,
      `/>`,
    ].join('\n')

    const res = componentContractChecks(source, source, {
      filePath: pagePath,
      componentsDir,
      projectRoot: dir,
      scriptCode: extractAllScriptBodies,
    })

    expect(res.dependencies.has(buttonFile)).toBe(true)
    expect(res.declarations).toContain('__StxComponent0')
    expect(res.declarations).toContain('__StxStaticProp')

    // Prop checks: label, active (staticBoolean), myCount, modelValue, title, payload + 1 shape check = 7
    const propCheckTexts = res.checks.map(c => c.statement.text)
    expect(propCheckTexts.some(t => t.includes('"label"') && t.includes('__StxProp'))).toBe(true)
    expect(propCheckTexts.some(t => t.includes('"active"') && t.includes('__StxStaticProp'))).toBe(true)
    expect(propCheckTexts.some(t => t.includes('"myCount"') && t.includes('count'))).toBe(true)
    expect(propCheckTexts.some(t => t.includes('"modelValue"') && t.includes('val'))).toBe(true)
    expect(propCheckTexts.some(t => t.includes('"title"') && t.includes('t'))).toBe(true)
    expect(propCheckTexts.some(t => t.includes('"payload"') && t.includes(`{ a: '}>' }`))).toBe(true)
    // Ignored directives must not produce prop checks
    expect(propCheckTexts.some(t => t.includes('"vIf"') || t.includes('"xShow"') || t.includes('"key"'))).toBe(false)
    // Shape check includes present props
    const shapeCheck = propCheckTexts.at(-1)!
    expect(shapeCheck).toContain('"label": undefined as any')
    expect(shapeCheck).toContain('"myCount": undefined as any')

    // Events map has @save.prevent and v-on:close, but skips boolean @save with no value
    const eventValues = [...res.events.values()]
    expect(eventValues).toHaveLength(2)
    expect(eventValues[0]).toContain('"save"')
    expect(eventValues[1]).toContain('"close"')
  })

  it('resolves explicit ES imports (with aliases), @import directives, skips commented imports, and deduplicates contracts', () => {
    const dir = makeTempProject()
    const subDir = path.join(dir, 'widgets')
    fs.mkdirSync(subDir, { recursive: true })
    const badgeFile = path.join(subDir, 'Badge.stx')
    fs.writeFileSync(
      badgeFile,
      `<script server>defineProps<{ text: string }>()</script><span>{{ text }}</span>`,
    )

    const pagePath = path.join(dir, 'index.stx')
    const source = `
      <script server>
        // import Fake from './widgets/Badge.stx'
        import { Badge as Pill } from './widgets'
      </script>
      @import('./widgets/Badge.stx')
      <Pill text="One" />
      <Badge text="Two" />
      <Fake text="Ignored" />
    `
    const res = componentContractChecks(source, source, {
      filePath: pagePath,
      projectRoot: dir,
      scriptCode: extractAllScriptBodies,
    })

    // Both <Pill> and <Badge> resolve to the same file and share one contract declaration
    expect(res.dependencies.size).toBe(1)
    expect(res.dependencies.has(badgeFile)).toBe(true)
    expect(res.declarations.match(/namespace __StxComponent0/g)?.length ?? 0).toBe(1)
    // 2 usages * (1 prop check + 1 shape check) = 4 checks
    expect(res.checks).toHaveLength(4)
  })

  it('skips components cleanly when readComponent throws or returns undefined', () => {
    const dir = makeTempProject()
    const componentsDir = path.join(dir, 'components')
    fs.mkdirSync(componentsDir, { recursive: true })
    fs.writeFileSync(path.join(componentsDir, 'Card.stx'), '<div />')

    const source = '<Card title="hi" />'
    const resUndef = componentContractChecks(source, source, {
      filePath: path.join(dir, 'page.stx'),
      componentsDir,
      projectRoot: dir,
      readComponent: () => undefined,
      scriptCode: extractAllScriptBodies,
    })
    expect(resUndef.checks).toEqual([])

    const resThrow = componentContractChecks(source, source, {
      filePath: path.join(dir, 'page.stx'),
      componentsDir,
      projectRoot: dir,
      readComponent: () => {
        throw new Error('EACCES')
      },
      scriptCode: extractAllScriptBodies,
    })
    expect(resThrow.checks).toEqual([])
  })
})

describe('inherited-context edge cases', () => {
  describe('inheritedContextContract and inheritedContextBindings', () => {
    it('returns undefined / empty string when no InheritedContext exists', () => {
      expect(inheritedContextContract('const x = 1')).toBeUndefined()
      expect(inheritedContextBindings('const x = 1')).toBe('')
    })

    it('extracts top-level property keys from interface and object type alias while ignoring nested keys and comments', () => {
      const code = `
        interface InheritedContext {
          // comment: fakeKey: string
          readonly user: { innerProp: string }
          count?: number;
          theme: 'light' | 'dark'
        }
        const count = 0
      `
      const contract = inheritedContextContract(code)
      expect(contract).toBeDefined()
      expect(contract!.unsupported).toBeUndefined()
      expect(contract!.keys).toEqual(['user', 'count', 'theme'])

      // `count` is declared locally, so bindings only emit `user` and `theme`
      const bindings = inheritedContextBindings(code)
      expect(bindings).toContain('declare const user: InheritedContext["user"];')
      expect(bindings).toContain('declare const theme: InheritedContext["theme"];')
      expect(bindings).not.toContain('declare const count')
    })

    it('extracts keys from object type alias form', () => {
      const code = `type InheritedContext = { title: string, items: string[] }`
      const contract = inheritedContextContract(code)
      expect(contract!.unsupported).toBeUndefined()
      expect(contract!.keys).toEqual(['title', 'items'])
    })

    it('marks generic, intersection, and primitive InheritedContext forms as unsupported', () => {
      for (const bad of [
        'interface InheritedContext<T> { value: T }',
        'type InheritedContext = Base & { extra: number }',
        'type InheritedContext = string',
      ]) {
        const contract = inheritedContextContract(bad)
        expect(contract).toBeDefined()
        expect(contract!.keys).toEqual([])
        expect(contract!.unsupported).toContain('local non-generic object interface')
        expect(inheritedContextBindings(bad)).toBe('')
      }
    })
  })

  describe('inheritedContextChecks', () => {
    it('skips files located inside partialsDir or layoutsDir', () => {
      const resPartial = inheritedContextChecks('@include("other")', {
        filePath: '/proj/partials/header.stx',
        partialsDir: '/proj/partials',
        layoutsDir: '/proj/views/layouts',
        readTemplate: () => '<div />',
      })
      expect(resPartial.declarations).toBe('')
      expect(resPartial.checks).toEqual([])

      const resLayout = inheritedContextChecks('@include("header")', {
        filePath: '/proj/views/layouts/app.stx',
        partialsDir: '/proj/partials',
        layoutsDir: '/proj/views/layouts',
        readTemplate: () => '<div />',
      })
      expect(resLayout.declarations).toBe('')
      expect(resLayout.checks).toEqual([])
    })

    it('checks @include with data args, @extends/@layout, value imports, and __StxInherited collision avoidance', () => {
      const templates: Record<string, string> = {
        '/proj/partials/header.stx': `
          <script server>
            interface InheritedContext {
              title: string
              subtitle: string
            }
          </script>
          <h1>{{ title }}</h1>
        `,
        '/proj/views/layouts/main.stx': `
          <script server>
            interface InheritedContext {
              title: string
            }
          </script>
          <main><slot /></main>
        `,
      }

      const page = `
        <script server>
          import helper from './helper'
          import type { OnlyType } from './types'
          import { defineProps, foo as localFoo } from 'stx'
          const __StxInherited0 = 'collide'
          const title = 'Home'
        </script>
        @extends('main')
        @include('header', { subtitle: 'Welcome' })
      `

      const res = inheritedContextChecks(page, {
        filePath: '/proj/views/index.stx',
        partialsDir: '/proj/partials',
        layoutsDir: '/proj/views/layouts',
        readTemplate: target => templates[target],
      })

      expect(res.dependencies.has('/proj/partials/header.stx')).toBe(true)
      expect(res.dependencies.has('/proj/views/layouts/main.stx')).toBe(true)
      // Collision avoidance appends underscore to __StxInherited0
      expect(res.declarations).toContain('namespace __StxInherited0_')
      // Value imports republished, type imports and stx engine bindings excluded
      expect(res.declarations).toContain('helper')
      expect(res.declarations).toContain('localFoo')
      expect(res.declarations).not.toContain('defineProps,')
      expect(res.checks).toHaveLength(2)
      expect(res.checks[0]!.statement.text).toContain('satisfies')
      expect(res.checks[1]!.statement.text).toContain('satisfies')
    })

    it('reports unsupported contract, dynamic includes, layout data args, missing targets, and cycles', () => {
      const templates: Record<string, string> = {
        '/proj/partials/bad.stx': `<script server>type InheritedContext = string</script>`,
        '/proj/partials/a.stx': `@include('b')`,
        '/proj/partials/b.stx': `@include('a')`,
        '/proj/views/layouts/base.stx': `<div />`,
      }

      const page = [
        `@include('bad')`,
        `@include(dynamicName)`,
        `@extends('base', { extra: 1 })`,
        `@include('missing')`,
        `@include('a')`,
      ].join('\n')

      const res = inheritedContextChecks(page, {
        filePath: '/proj/views/page.stx',
        partialsDir: '/proj/partials',
        layoutsDir: '/proj/views/layouts',
        readTemplate: target => templates[target],
      })

      const messages = res.checks.map(c => c.statement.text).join('\n')
      expect(messages).toContain('local non-generic object interface')
      expect(messages).toContain('dynamic @include')
      expect(messages).toContain('unsupported @extends data arguments')
      expect(messages).toContain('target cannot be resolved: missing')
      expect(messages).toContain('cyclic or overly deep template graph')
    })

    it('reports overly deep template graphs (>= 32 levels) when contractsKnown is true', () => {
      const templates: Record<string, string> = {}
      for (let i = 0; i < 35; i++) {
        templates[`/proj/partials/p${i}.stx`] = `@include('p${i + 1}')`
      }
      templates['/proj/partials/p35.stx'] = '<p>leaf</p>'

      const res = inheritedContextChecks(`@include('p0')`, {
        filePath: '/proj/views/deep.stx',
        partialsDir: '/proj/partials',
        layoutsDir: '/proj/views/layouts',
        contractsKnown: true,
        readTemplate: target => templates[target],
      })

      expect(res.checks.some(c => c.statement.text.includes('cyclic or overly deep template graph'))).toBe(true)
    })
  })
})

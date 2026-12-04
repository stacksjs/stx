import { afterEach, describe, expect, it } from 'bun:test'
import { readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { buildComponentLibrary } from '../../src/component-library'
import { createTempDir } from '../../src/temp-dir'

const temporaryDirectories: string[] = []

async function workspace(): Promise<{ input: string, output: string }> {
  const root = createTempDir('stx-component-library-')
  temporaryDirectories.push(root)
  const input = path.join(root, 'components')
  const output = path.join(root, 'dist')
  await Bun.write(path.join(input, '.keep'), '')
  return { input, output }
}

async function fixture(input: string, name: string, source: string): Promise<string> {
  const target = path.join(input, name)
  await Bun.write(target, source)
  return target
}

const buttonSource = `
<script component type="application/json">
{
  "description": "An accessible action button.",
  "properties": {
    "label": { "type": "string", "default": "Save", "description": "Visible label." },
    "disabled": { "type": "boolean", "default": false },
    "options": { "type": "object", "attribute": "data-options" }
  },
  "events": {
    "activate": { "description": "Fires when activated.", "detailType": "{ label: string }" }
  }
}
</script>

<template>
  <button id="action" type="button" @click.prevent="activate" :disabled="disabled">{{ label }}</button>
  <slot name="icon"></slot>
</template>

<script client>
function activate($event) {
  this.emit('activate', { label: this.label, originalEvent: $event })
}
</script>

<style>
:host { --acme-button-color: royalblue; display: inline-block; }
button { color: var(--acme-button-color); }
</style>
`

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

describe('component library compiler', () => {
  it('auto-discovers STX components and emits a complete library surface', async () => {
    const { input, output } = await workspace()
    await fixture(input, 'Button.stx', buttonSource)
    await fixture(input, 'ignored.test.stx', '<p>not a component</p>')

    const result = await buildComponentLibrary({
      inputDir: input,
      outputDir: output,
      prefix: 'acme',
      minify: true,
    })

    expect(result.components).toHaveLength(1)
    expect(result.components[0].name).toBe('Button')
    expect(result.components[0].tag).toBe('acme-button')
    expect(result.totalBytes).toBeGreaterThan(0)

    const expectedFiles = [
      'runtime.js',
      'acme-button.js',
      'acme-button.d.ts',
      'acme-button.css',
      'index.js',
      'index.d.ts',
      'ssr.js',
      'ssr.d.ts',
      'custom-elements.d.ts',
      'custom-elements.json',
      'bundle.css',
      'bundle.js',
    ]
    for (const file of expectedFiles) expect(await Bun.file(path.join(output, file)).exists()).toBe(true)

    const moduleSource = await readFile(path.join(output, 'acme-button.js'), 'utf8')
    expect(moduleSource).toContain("from './runtime.js'")
    expect(moduleSource).toContain('class Button extends StxElement')
    expect(moduleSource).toContain('activate($event)')
    expect(moduleSource).not.toContain('<script')

    const css = await readFile(path.join(output, 'bundle.css'), 'utf8')
    expect(css).toContain('@scope (acme-button)')
    expect(css).toContain(':scope')
    expect(css).not.toContain(':host')
    expect(css).toContain('--acme-button-color')

    const declarations = await readFile(path.join(output, 'acme-button.d.ts'), 'utf8')
    expect(declarations).toContain('label?: string')
    expect(declarations).toContain('disabled?: boolean')
    expect(declarations).toContain('options?: Record<string, unknown>')
    expect(declarations).toContain('"activate": CustomEvent<{ label: string }>')

    const jsx = await readFile(path.join(output, 'custom-elements.d.ts'), 'utf8')
    expect(jsx).toContain('"acme-button"')
    expect(jsx).toContain('onActivate?:')
  })

  it('transpiles TypeScript client method signatures before emitting JavaScript', async () => {
    const { input, output } = await workspace()
    await fixture(input, 'TypedChart.stx', `
<template><button @click="chartData">Chart</button></template>
<script client>
interface Activity {
  total: number
}

function chartData(data: Activity): number {
  return data.total
}
</script>`)

    await buildComponentLibrary({ inputDir: input, outputDir: output, prefix: 'typed' })

    const moduleSource = await readFile(path.join(output, 'typed-typed-chart.js'), 'utf8')
    expect(moduleSource).toContain('chartData(data)')
    expect(moduleSource).not.toContain('data: Activity')
    expect(moduleSource).not.toContain(': number')
  })

  it('generates a standards-compliant custom elements manifest', async () => {
    const { input, output } = await workspace()
    await fixture(input, 'Button.stx', buttonSource)
    await buildComponentLibrary({ inputDir: input, outputDir: output, prefix: 'acme', bundle: false })

    const manifest = JSON.parse(await readFile(path.join(output, 'custom-elements.json'), 'utf8'))
    expect(manifest.schemaVersion).toBe('1.0.0')
    expect(manifest.modules).toHaveLength(1)
    const declaration = manifest.modules[0].declarations[0]
    expect(declaration.customElement).toBe(true)
    expect(declaration.tagName).toBe('acme-button')
    expect(declaration.description).toBe('An accessible action button.')
    expect(declaration.members).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'label', attribute: 'label', type: { text: 'string' } }),
      expect.objectContaining({ name: 'options', attribute: 'data-options' }),
    ]))
    expect(declaration.events[0]).toEqual(expect.objectContaining({ name: 'activate' }))
    expect(declaration.slots).toEqual([{ name: 'icon' }])
    expect(declaration.cssProperties).toEqual([{ name: '--acme-button-color' }])
  })

  it('hydrates SSR markup, synchronizes typed props, batches updates, and delegates events', async () => {
    const { input, output } = await workspace()
    await fixture(input, 'RuntimeButton.stx', buttonSource)
    await buildComponentLibrary({
      inputDir: input,
      outputDir: output,
      components: [{ file: 'RuntimeButton.stx', name: 'RuntimeButton', tag: 'runtime-button-a' }],
      bundle: false,
    })
    await import(`${path.join(output, 'runtime-button-a.js')}?test=${Date.now()}`)

    const element = document.createElement('runtime-button-a') as HTMLElement & {
      label: string
      disabled: boolean
      options: Record<string, unknown>
      updateComplete: Promise<void>
    }
    element.setAttribute('label', 'From attribute')
    element.setAttribute('disabled', '')
    element.setAttribute('data-options', '{"density":"compact"}')
    const serverButton = document.createElement('button')
    serverButton.setAttribute('type', 'button')
    serverButton.setAttribute('id', 'action')
    serverButton.setAttribute('@click.prevent', 'activate')
    serverButton.textContent = 'Server rendered'
    element.appendChild(serverButton)

    let updateCount = 0
    let activation: CustomEvent | undefined
    element.addEventListener('stx:updated', () => updateCount++)
    element.addEventListener('activate', event => activation = event as CustomEvent)
    document.body.appendChild(element)

    expect(element.textContent).toContain('Server rendered')
    expect(element.hasAttribute('hydrated')).toBe(true)
    expect(element.label).toBe('From attribute')
    expect(element.disabled).toBe(true)
    expect(element.options).toEqual({ density: 'compact' })

    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    element.querySelector('button')!.dispatchEvent(click)
    expect(click.defaultPrevented).toBe(true)
    expect(activation?.detail.label).toBe('From attribute')

    serverButton.focus()
    element.label = 'First'
    element.label = '<img src=x onerror=alert(1)>'
    await element.updateComplete
    expect(updateCount).toBe(1)
    expect(element.getAttribute('label')).toBe('<img src=x onerror=alert(1)>')
    expect(element.innerHTML).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(element.querySelector('img')).toBeNull()
    expect(element.querySelector('button')!.hasAttribute('disabled')).toBe(true)
    expect(document.activeElement).toBe(element.querySelector('button'))

    element.removeAttribute('disabled')
    await element.updateComplete
    expect(element.disabled).toBe(false)
    expect(element.querySelector('button')!.hasAttribute('disabled')).toBe(false)
    element.options = { density: 'comfortable' }
    expect(element.getAttribute('data-options')).toBe('{"density":"comfortable"}')
  })

  it('upgrades pre-defined instances, preserves imperative properties, and reconnects cleanly', async () => {
    const { input, output } = await workspace()
    await fixture(input, 'UpgradeButton.stx', buttonSource)
    await buildComponentLibrary({
      inputDir: input,
      outputDir: output,
      components: [{ file: 'UpgradeButton.stx', name: 'UpgradeButton', tag: 'upgrade-button-a' }],
      bundle: false,
    })

    const element = document.createElement('upgrade-button-a') as HTMLElement & {
      label: string
      disabled: boolean
      options: Record<string, unknown>
      updateComplete: Promise<void>
    }
    // These assignments happen before the definition exists and therefore
    // exercise the platform's custom-element property upgrade path.
    element.label = 'Imperative value'
    Object.defineProperty(element, 'options', {
      configurable: true,
      enumerable: true,
      writable: true,
      value: { density: 'spacious' },
    })
    element.setAttribute('label', 'Attribute value')
    element.setAttribute('disabled', '')
    const serverButton = document.createElement('button')
    serverButton.id = 'action'
    serverButton.setAttribute('@click.prevent', 'activate')
    serverButton.textContent = 'Server markup'
    element.appendChild(serverButton)

    let hydrationCount = 0
    let activationCount = 0
    element.addEventListener('stx:hydrated', () => hydrationCount++)
    element.addEventListener('activate', () => activationCount++)
    document.body.appendChild(element)

    await import(`${path.join(output, 'upgrade-button-a.js')}?test=${Date.now()}`)

    expect(document.querySelector('upgrade-button-a')).toBe(element)
    expect(element.textContent).toContain('Server markup')
    expect(element.label).toBe('Imperative value')
    expect(element.options).toEqual({ density: 'spacious' })
    expect(element.disabled).toBe(true)
    expect(hydrationCount).toBe(1)

    serverButton.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(activationCount).toBe(1)

    element.remove()
    element.label = 'Changed while disconnected'
    document.body.appendChild(element)
    expect(element.querySelector('button')!.textContent).toBe('Changed while disconnected')
    element.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(activationCount).toBe(2)
    expect(hydrationCount).toBe(1)

    element.remove()
    document.body.appendChild(element)
    element.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(activationCount).toBe(3)

    const another = document.createElement('upgrade-button-a') as typeof element
    document.body.appendChild(another)
    expect(another.options).toEqual({})
    expect(another.options).not.toBe(element.options)
  })

  it('produces SSR helpers including escaped props and declarative shadow DOM', async () => {
    const { input, output } = await workspace()
    await fixture(input, 'Greeting.stx', `
<script component>{"tag":"ssr-greeting-a","properties":{"name":{"type":"string","default":"World"}},"shadowDOM":"open"}</script>
<template><p>Hello, {{ name }}!</p><slot></slot></template>
<style>p { color: rebeccapurple; }</style>`)
    await buildComponentLibrary({ inputDir: input, outputDir: output, bundle: false })

    const { renderGreeting, renderComponent } = await import(`${path.join(output, 'ssr.js')}?test=${Date.now()}`)
    const html = renderGreeting({ name: '<Admin>' }, { default: '<strong>slot</strong>' })
    expect(html).toContain('<ssr-greeting-a name="&lt;Admin&gt;">')
    expect(html).toContain('<template shadowrootmode="open">')
    expect(html).toContain('<style>p { color: rebeccapurple; }</style>')
    expect(html).toContain('Hello, &lt;Admin&gt;!')
    expect(html).toContain('<strong>slot</strong>')
    expect(() => renderComponent('unknown-element')).toThrow('Unknown STX component')
  })

  it('runs Shadow DOM components and keeps generated modules safe to import during SSR', async () => {
    const { input, output } = await workspace()
    await fixture(input, 'ShadowCard.stx', `
<script component>{"tag":"shadow-card-a","properties":{"title":{"type":"string","default":"Initial"}},"shadowDOM":"open"}</script>
<template><article><h2>{{ title }}</h2><slot></slot></article></template>
<style>article { border: 1px solid; }</style>`)
    await buildComponentLibrary({ inputDir: input, outputDir: output, bundle: false })
    const modulePath = path.join(output, 'shadow-card-a.js')
    await import(`${modulePath}?test=${Date.now()}`)

    const card = document.createElement('shadow-card-a') as HTMLElement & { title: string, updateComplete: Promise<void> }
    document.body.appendChild(card)
    expect(card.shadowRoot).not.toBeNull()
    expect(card.shadowRoot!.textContent).toContain('Initial')
    expect(card.shadowRoot!.querySelector('style')!.textContent).toContain('border: 1px solid')
    card.title = 'Updated'
    await card.updateComplete
    expect(card.shadowRoot!.querySelector('h2')!.textContent).toBe('Updated')

    const child = Bun.spawn([process.execPath, '-e', `await import(${JSON.stringify(modulePath)}); console.log('ssr-import-ok')`], {
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    expect(stderr).toBe('')
    expect(exitCode).toBe(0)
    expect(stdout).toContain('ssr-import-ok')
  })

  it('renders and updates closed shadow roots through the public renderRoot', async () => {
    const { input, output } = await workspace()
    await fixture(input, 'ClosedCard.stx', `
<script component>{"tag":"closed-card-a","properties":{"title":{"type":"string","default":"Private"}},"shadowDOM":"closed"}</script>
<template><article><h2>{{ title }}</h2><slot></slot></article></template>
<style>article { contain: content; }</style>`)
    await buildComponentLibrary({ inputDir: input, outputDir: output, bundle: false })
    await import(`${path.join(output, 'closed-card-a.js')}?test=${Date.now()}`)

    const card = document.createElement('closed-card-a') as HTMLElement & {
      title: string
      updateComplete: Promise<void>
      renderRoot: ShadowRoot
    }
    const slotted = document.createElement('span')
    slotted.textContent = 'Light child'
    card.appendChild(slotted)
    document.body.appendChild(card)

    expect(card.shadowRoot).toBeNull()
    expect(card.renderRoot.querySelector('h2')!.textContent).toBe('Private')
    expect(card.renderRoot.querySelector('slot')!.assignedNodes()).toEqual([slotted])
    card.title = 'Updated privately'
    await card.updateComplete
    expect(card.renderRoot.querySelector('h2')!.textContent).toBe('Updated privately')
  })

  it('uses explicit entries and supports lean output switches', async () => {
    const { input, output } = await workspace()
    await fixture(input, 'InternalName.stx', '<template><p>{{ value }}</p></template>')
    const result = await buildComponentLibrary({
      inputDir: input,
      outputDir: output,
      components: [{
        file: 'InternalName.stx',
        name: 'PublicMeter',
        tag: 'public-meter-a',
        properties: { value: { type: 'number', required: true, attribute: false } },
      }],
      manifest: false,
      declarations: false,
      css: false,
      bundle: false,
    })

    expect(result.components[0]).toEqual(expect.objectContaining({ name: 'PublicMeter', tag: 'public-meter-a' }))
    expect(result.manifest).toBeUndefined()
    expect(result.bundle).toBeUndefined()
    expect(result.cssBundle).toBeUndefined()
    expect(await Bun.file(path.join(output, 'custom-elements.json')).exists()).toBe(false)
    expect(await Bun.file(path.join(output, 'index.d.ts')).exists()).toBe(false)
  })

  it('fails early for malformed metadata, invalid tags, duplicate tags, and empty inputs', async () => {
    const malformed = await workspace()
    await fixture(malformed.input, 'Broken.stx', '<script component>{ nope }</script><p>broken</p>')
    expect(buildComponentLibrary({ inputDir: malformed.input, outputDir: malformed.output })).rejects.toThrow('<script component> must contain JSON')

    const invalid = await workspace()
    await fixture(invalid.input, 'Invalid.stx', '<p>invalid</p>')
    expect(buildComponentLibrary({
      inputDir: invalid.input,
      outputDir: invalid.output,
      components: [{ file: 'Invalid.stx', tag: 'InvalidTag' }],
    })).rejects.toThrow('invalid custom-element tag')

    const duplicate = await workspace()
    await fixture(duplicate.input, 'One.stx', '<p>one</p>')
    await fixture(duplicate.input, 'Two.stx', '<p>two</p>')
    expect(buildComponentLibrary({
      inputDir: duplicate.input,
      outputDir: duplicate.output,
      components: [{ file: 'One.stx', tag: 'same-tag-a' }, { file: 'Two.stx', tag: 'same-tag-a' }],
    })).rejects.toThrow('Duplicate custom-element tag')

    const empty = await workspace()
    expect(buildComponentLibrary({ inputDir: empty.input, outputDir: empty.output })).rejects.toThrow('No .stx components found')

    const invalidBundle = await workspace()
    await fixture(invalidBundle.input, 'InvalidBundle.stx', `
<script component>{"methods":{"broken":"broken() { this is invalid }"}}</script>
<template><p>broken</p></template>`)
    expect(buildComponentLibrary({
      inputDir: invalidBundle.input,
      outputDir: invalidBundle.output,
    })).rejects.toThrow('Expected')
  })
})

describe('directive expressions that call something', () => {
  it('keeps the whole expression instead of stopping at the first bracket', async () => {
    const { input, output } = await workspace()

    /*
     * The expression a real component writes: a signal read, then a property
     * off it. Under the lazy match this parsed as `page(`, which is not a
     * loop header, so the `@foreach` was emitted as literal text and its
     * `@endforeach` closed a block nothing had opened - the component failed
     * to compile with "Unexpected }" and named the file and nothing else.
     */
    await fixture(input, 'panel.stx', `
<template>
  <ul>
    @foreach(page().metrics as metric)
      <li>{{ metric.label }}</li>
    @endforeach
  </ul>
  @if(ready())
    <p id="ready">Ready</p>
  @endif
</template>

<script client>
const page = () => ({ metrics: [{ label: 'Attributed revenue' }, { label: 'Recovered carts' }] })
const ready = () => true
</script>
`)

    await buildComponentLibrary({ inputDir: input, outputDir: output, prefix: 'dx' })

    const compiled = await readFile(path.join(output, 'dx-panel.js'), 'utf8')

    // The whole expression reached the generated loop header and condition.
    // Truncated at the first bracket, neither of these compiles.
    expect(compiled).toContain('__values(page().metrics)')
    expect(compiled).toContain('if (ready())')
  })

  it('does not count a bracket inside a string', async () => {
    const { input, output } = await workspace()

    await fixture(input, 'quoted.stx', `
<template>
  @if(suffix === ')')
    <p id="closer">closing</p>
  @endif
</template>

<script client>
const suffix = ')'
</script>
`)

    await buildComponentLibrary({ inputDir: input, outputDir: output, prefix: 'dx' })

    const compiled = await readFile(path.join(output, 'dx-quoted.js'), 'utf8')

    // The `)` inside the string is part of the value, not the end of the
    // directive, so the condition survives whole.
    expect(compiled).toContain('if (suffix === ")")')
  })

  it('leaves a bracket after a closing directive as markup', async () => {
    const { input, output } = await workspace()

    // `@endif` takes no expression, so the parenthesis that follows it is
    // prose and has to survive as prose.
    await fixture(input, 'prose.stx', `
<template>
  @if(true)
    <p id="note">yes</p>
  @endif
  <span id="aside">(and this stays)</span>
</template>
`)

    await buildComponentLibrary({ inputDir: input, outputDir: output, prefix: 'dx' })

    const compiled = await readFile(path.join(output, 'dx-prose.js'), 'utf8')

    expect(compiled).toContain('(and this stays)')
    expect(compiled).toContain('if (true)')
  })
})

/**
 * The component's own declaration is its public surface (stacksjs/stx#2009).
 *
 * `defineProps` used to be read by one regex that required both a
 * destructuring assignment and an explicit type argument, so four of the five
 * documented spellings produced no properties at all, and the one that matched
 * split names on `:` only - emitting a property literally called
 * `label = 'Hello'`, documented as the attribute `label-hello`, which no page
 * could ever address. Each form below is a spelling someone writes.
 */
describe('defineProps discovery', () => {
  async function fieldsOf(script: string): Promise<Record<string, { type?: string, default?: string }>> {
    const { input, output } = await workspace()
    await fixture(input, 'Widget.stx', `<script component>{"tag":"props-widget"}</script>
<script>
${script}
</script>
<template><div>{{ label }}</div></template>
`)
    await buildComponentLibrary({ inputDir: input, outputDir: output, bundle: false })
    const manifest = JSON.parse(await readFile(path.join(output, 'custom-elements.json'), 'utf8'))
    const members = (manifest.modules?.[0]?.declarations?.[0]?.members ?? []) as Array<Record<string, any>>
    return Object.fromEntries(
      members.filter(member => member.kind === 'field')
        .map(member => [member.name as string, { type: member.type?.text, default: member.default }]),
    )
  }

  it('reads a type-only call that is not destructured', async () => {
    expect(await fieldsOf(`const props = defineProps<{ label?: string, count?: number }>()`))
      .toEqual({ label: { type: 'string', default: undefined }, count: { type: 'number', default: undefined } })
  })

  it('reads withDefaults, taking the types from one side and the values from the other', async () => {
    expect(await fieldsOf(`const props = withDefaults(defineProps<{ label?: string, count?: number }>(), { label: 'Hello', count: 0 })`))
      .toEqual({ label: { type: 'string', default: '"Hello"' }, count: { type: 'number', default: '0' } })
  })

  it('reads the object form, including its type constructors', async () => {
    expect(await fieldsOf(`const props = defineProps({ label: { type: String, default: 'Hello' }, count: { type: Number, default: 0 } })`))
      .toEqual({ label: { type: 'string', default: '"Hello"' }, count: { type: 'number', default: '0' } })
  })

  it('reads the array form, which states names and no types', async () => {
    const fields = await fieldsOf(`const { label, count } = defineProps(['label', 'count'])`)
    expect(Object.keys(fields).sort()).toEqual(['count', 'label'])
  })

  it('reads a named interface, which is only in hand once the interfaces are scanned', async () => {
    expect(await fieldsOf(`interface Props {
  label?: string
  count?: number
}
const props = defineProps<Props>()`))
      .toEqual({ label: { type: 'string', default: undefined }, count: { type: 'number', default: undefined } })
  })

  it('takes the name from a destructuring default, not the whole initialiser', async () => {
    // The regression this issue was filed for: `label = 'Hello'` became the
    // property name, so the attribute was documented as `label-hello`.
    const fields = await fieldsOf(`const { label = 'Hello', count = 0 } = defineProps<{ label?: string, count?: number }>()`)
    expect(Object.keys(fields).sort()).toEqual(['count', 'label'])
    expect(fields.label).toEqual({ type: 'string', default: '"Hello"' })
    expect(fields.count).toEqual({ type: 'number', default: '0' })
  })

  it('types a destructured prop from its declaration rather than guessing', async () => {
    // With no default to infer from, every prop used to be typed `object`, and
    // an attribute of `"Revenue"` was then JSON-parsed and reached the page as
    // [object Object].
    expect(await fieldsOf(`const { label, count } = defineProps<{ label?: string, count?: number }>()`))
      .toEqual({ label: { type: 'string', default: undefined }, count: { type: 'number', default: undefined } })
  })

  it('takes the property name, not the local name, when the pattern renames', async () => {
    const fields = await fieldsOf(`const { label: shown = 'Hi' } = defineProps<{ label?: string }>()`)
    expect(Object.keys(fields)).toEqual(['label'])
  })

  it('survives a default containing a comma, a brace and an arrow', async () => {
    const commas = await fieldsOf(`const { label = 'To begin, click here' } = defineProps<{ label?: string }>()`)
    expect(commas.label?.default).toBe('"To begin, click here"')

    // A brace inside the pattern used to end it early, and the `>` of the
    // arrow inside the type argument used to close the type argument.
    const arrow = await fieldsOf(`const { make = () => ({ a: 1 }) } = defineProps<{ make?: () => object }>()`)
    expect(Object.keys(arrow)).toEqual(['make'])
  })

  it('allows a declared property and a defineProps destructure of the same name', async () => {
    // The sharp edge in #2009: declaring the surface in the config emits a
    // `const { activity } = this._props()` prologue, the component's own
    // destructure declared it a second time, and the build failed with
    // `failed to compile render ("activity" has already been declared)` on a
    // component that compiled fine with no properties declared. Removing the
    // declaration is the opposite of where anyone looks.
    //
    // Reading the declaration means removing it, so there is now one prologue
    // and nothing to collide with.
    const { input, output } = await workspace()
    await fixture(input, 'Collide.stx', `<script component>{"tag":"collide-widget","properties":{"activity":{"type":"string","default":"","reflect":true}}}</script>
<script>
const { activity = '' } = defineProps<{ activity?: string }>()
const shown = activity.toUpperCase()
</script>
<template><div>{{ shown }}</div></template>
`)
    await buildComponentLibrary({ inputDir: input, outputDir: output, bundle: false })
    const module = await readFile(path.join(output, 'collide-widget.js'), 'utf8')
    expect(module.match(/_props\(\)/g)).toHaveLength(1)
    expect(module).toContain('toUpperCase')
    expect(module).not.toContain('defineProps')
  })

  it('leaves the declarations the component derives alone', async () => {
    const { input, output } = await workspace()
    await fixture(input, 'Widget.stx', `<script component>{"tag":"derives-widget"}</script>
<script>
const { count = 21 } = defineProps<{ count?: number }>()
const doubled = count * 2
</script>
<template><div>{{ doubled }}</div></template>
`)
    await buildComponentLibrary({ inputDir: input, outputDir: output, bundle: false })
    const module = await readFile(path.join(output, 'derives-widget.js'), 'utf8')
    expect(module).toContain('count * 2')
    expect(module).not.toContain('defineProps')
  })
})

/**
 * A compiled element can release what it acquired (stacksjs/stx#2010).
 *
 * The two custom-element reactions stay reserved, because the generated element
 * defines them and a component that redefined one would silently take over the
 * framework's own initialization or its listener cleanup. What was missing was
 * anywhere else to put the work, so anything holding an observer or a document
 * listener could not be written at all.
 */
describe('component lifecycle hooks', () => {
  it('calls onConnect and onDisconnect, and keeps its own cleanup when a hook throws', async () => {
    const { input, output } = await workspace()
    await fixture(input, 'Lifecycle.stx', `<script component>{"tag":"lifecycle-widget-a"}</script>
<script client>
function onConnect() {
  this.setAttribute('connects', String(Number(this.getAttribute('connects') || 0) + 1))
}
function onDisconnect() {
  this.setAttribute('disconnects', String(Number(this.getAttribute('disconnects') || 0) + 1))
}
</script>
<template><div id="body">held</div></template>
`)
    await buildComponentLibrary({ inputDir: input, outputDir: output, bundle: false })
    await import(`${path.join(output, 'lifecycle-widget-a.js')}?test=${Date.now()}`)

    const element = document.createElement('lifecycle-widget-a')
    document.body.appendChild(element)
    expect(element.getAttribute('connects')).toBe('1')
    expect(element.getAttribute('disconnects')).toBeNull()

    element.remove()
    expect(element.getAttribute('disconnects')).toBe('1')

    // Reconnecting runs both again, which is what an observer re-established on
    // connect and torn down on disconnect depends on.
    document.body.appendChild(element)
    expect(element.getAttribute('connects')).toBe('2')
    element.remove()
    expect(element.getAttribute('disconnects')).toBe('2')
  })

  it('refuses a reserved reaction by naming the hook to use instead', async () => {
    const { input, output } = await workspace()
    await fixture(input, 'Reserved.stx', `<script component>{"tag":"reserved-widget-a"}</script>
<script client>
function disconnectedCallback() { this._observer?.disconnect() }
</script>
<template><div>held</div></template>
`)
    await expect(buildComponentLibrary({ inputDir: input, outputDir: output, bundle: false }))
      .rejects.toThrow(/"disconnectedCallback" is reserved; define "onDisconnect" instead/)
  })
})

describe('dynamic attribute expression bindings', () => {
  it('compiles complex boolean and loop expressions without emitting literal :attr attributes', async () => {
    const { input, output } = await workspace()
    await fixture(input, 'Filter.stx', `<script component>{"tag":"dynamic-filter-widget","properties":{"status":{"type":"string","default":""},"items":{"type":"array","default":[]}}}</script>
<template>
  <select name="status">
    <option value="" :selected="!this.status">All</option>
    <option value="open" :selected="this.status === 'open'">Open</option>
    <option value="resolved" :selected="this.status === 'resolved'">Resolved</option>
  </select>
  @foreach(this.items as item)
    <button type="button" :disabled="item.locked" :aria-pressed="item.active ? 'true' : 'false'">{{ item.name }}</button>
  @endforeach
</template>
`)
    await buildComponentLibrary({ inputDir: input, outputDir: output, bundle: false })
    const module = await readFile(path.join(output, 'dynamic-filter-widget.js'), 'utf8')
    expect(module).not.toContain(':selected')
    expect(module).not.toContain(':disabled')
    expect(module).not.toContain(':aria-pressed')
    expect(module).toContain('this._bindings.push')

    await import(`${path.join(output, 'dynamic-filter-widget.js')}?test=${Date.now()}`)
    const element = document.createElement('dynamic-filter-widget') as HTMLElement & { renderRoot: ParentNode, status: string, items: Array<{ name: string, locked: boolean, active: boolean }> }
    element.status = 'open'
    element.items = [
      { name: 'First', locked: true, active: false },
      { name: 'Second', locked: false, active: true },
    ]
    document.body.appendChild(element)
    await Promise.resolve()

    const options = [...element.renderRoot.querySelectorAll('option')]
    expect(options.map(option => option.hasAttribute('selected'))).toEqual([false, true, false])

    const buttons = [...element.renderRoot.querySelectorAll('button')]
    expect(buttons.map(button => button.hasAttribute('disabled'))).toEqual([true, false])
    expect(buttons.map(button => button.getAttribute('aria-pressed'))).toEqual(['false', 'true'])

    element.status = 'resolved'
    await Promise.resolve()
    const updatedOptions = [...element.renderRoot.querySelectorAll('option')]
    expect(updatedOptions.map(option => option.hasAttribute('selected'))).toEqual([false, false, true])

    element.remove()
  })
})

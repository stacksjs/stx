import { describe, expect, test } from 'bun:test'
import { processDirectives } from '../src/process'

/**
 * A template with client directives keeps an expression for the browser when
 * it reads a name the server does not have. The key of an object literal is
 * not a read: `{{ t('cart.add_named', { name: item.name }) }}` reads `t` and
 * `item`. Counting `name` as a variable left the mustache unrendered, so a
 * static `aria-label` shipped as the literal `{{ ... }}` text.
 */
const context = () => ({
  t: (key: string, values?: Record<string, string>) => `${key}:${values ? Object.entries(values).map(([k, v]) => `${k}=${v}`).join(',') : ''}`,
  vm: { story: { ownerName: 'Pia' }, items: [{ id: 1, name: 'Cacio e Pepe' }] },
})

async function render(template: string): Promise<string> {
  const html = await processDirectives(template, context(), '/tmp/object-literal-keys.stx', { cache: false, debug: false }, new Set())
  return html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').trim()
}

describe('object literal keys in a template with client directives', () => {
  test('a key is not a variable the server lacks', async () => {
    const html = await render(`<p :if="open()">{{ t('story.owner_by', { owner: vm.story.ownerName }) }}</p>`)
    expect(html).toContain('story.owner_by:owner=Pia')
    expect(html).not.toContain('{{')
  })

  test('a static attribute inside a server loop is rendered on the server', async () => {
    const html = await render(`<div :if="ready()">@foreach (vm.items as item)<button :if="qty({{ item.id }}) === 0" aria-label="{{ t('cart.add_named', { name: item.name, 'kind': 'dish' }) }}">+</button>@endforeach</div>`)
    expect(html).toContain('aria-label="cart.add_named:name=Cacio e Pepe,kind=dish"')
  })

  test('a value that reads a client name is still kept for the browser', async () => {
    const html = await render(`<p :if="open()">{{ t('cart.add_named', { name: dishName() }) }}</p>`)
    expect(html).toContain(`{{ t('cart.add_named', { name: dishName() }) }}`)
  })

  test('a ternary branch is a read, not a key', async () => {
    const html = await render(`<p :if="open()">{{ vm.items.length ? count : 'none' }}</p>`)
    expect(html).toContain(`{{ vm.items.length ? count : 'none' }}`)
  })
})

/**
 * An @include's script names the root it binds (stacksjs/stx#1958).
 *
 * The router skips a script stamped data-stx-owner whose root stayed on the
 * page, which is how a component the layout renders avoids being set up again
 * on every navigation. Component tags carried the stamp; a partial's script
 * did not, so a partial the layout @includes was still re-run, and a re-run
 * whose hooks landed on the global queues left the component frozen.
 *
 * All client scripts in a partial share the single scope id stamped on the
 * partial's root element (#2390), so every script in that partial carries
 * data-stx-owner naming that root when the root renders as an element.
 *
 * The router reads a missing root as one that stayed, so an owner no element
 * carries is skipped on every navigation. A partial whose root is a component
 * tag is that case: the component renders in the tag's place without the id.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { processDirectives } from '../../src/process'
import { createTempDir } from '../../src/temp-dir'

let dir = ''

beforeAll(async () => {
  dir = createTempDir('stx-include-owner-')
  const partials: Record<string, string> = {
    'signal.stx': `<script client>\n  const open = state(false)\n</script>\n<div class="signal">{{ open() }}</div>\n`,
    'plain.stx': `<script client>\n  function ping() { return 'pong' }\n</script>\n<div class="plain" :text="ping()"></div>\n`,
    'merged.stx': `<script client>\n  const hits = state(0)\n</script>\n<div data-stx-scope="shared_root">{{ hits() }}</div>\n`,
    'two.stx': `<script client>\n  const first = state(1)\n</script>\n<script client>\n  const second = state(2)\n</script>\n<div class="two">{{ second() }}</div>\n`,
    'comments.stx': `<script client>\n  const hits = state(0)\n</script>\n<!-- first -->\n<!-- second -->\n<div class="comments">{{ hits() }}</div>\n`,
    'rootless.stx': `<script client>\n  const hits = state(0)\n</script>\njust text\n`,
    'pascal-root.stx': `<script client>\n  const hits = state(0)\n</script>\n<Card><span>{{ hits() }}</span></Card>\n`,
    'kebab-root.stx': `<script client>\n  const hits = state(0)\n</script>\n<info-card><span>{{ hits() }}</span></info-card>\n`,
    'word-root.stx': `<script client>\n  const hits = state(0)\n</script>\n<widget><span>{{ hits() }}</span></widget>\n`,
  }
  for (const [file, source] of Object.entries(partials))
    await Bun.write(path.join(dir, 'partials', file), source)
  const components: Record<string, string> = {
    'Card.stx': `<article class="card"><slot /></article>\n`,
    'info-card.stx': `<article class="info-card"><slot /></article>\n`,
    'widget.stx': `<article class="widget"><slot /></article>\n`,
  }
  for (const [file, source] of Object.entries(components))
    await Bun.write(path.join(dir, 'components', file), source)
})

afterAll(async () => {
  if (dir)
    await rm(dir, { recursive: true, force: true })
})

async function render(name: string): Promise<string> {
  const file = path.join(dir, 'page.stx')
  return processDirectives(`<section>@include('${name}')</section>`, {}, file, {
    partialsDir: path.join(dir, 'partials'),
    componentsDir: path.join(dir, 'components'),
  } as any, new Set<string>())
}

function owners(html: string): string[] {
  return [...html.matchAll(/<script\b[^>]*\bdata-stx-owner="([^"]*)"/g)].map(m => m[1])
}

function roots(html: string): string[] {
  return [...html.matchAll(/<(?!script)[a-z]+\b[^>]*\bdata-stx-scope="([^"]*)"/g)].map(m => m[1])
}

describe('an @include\'s script names the root it binds (#1958)', () => {
  for (const [shape, name] of [['with signals', 'signal'], ['without signals', 'plain']] as const) {
    it(`stamps the root's id, ${shape}`, async () => {
      const html = await render(name)
      expect(roots(html)).toHaveLength(1)
      expect(owners(html)).toEqual(roots(html))
    })
  }

  it('stamps the id it merged into', async () => {
    const html = await render('merged')
    expect(owners(html)).toEqual(['shared_root'])
    expect(html).not.toMatch(/stx_scope_merged_\d+/)
  })

  it('shares one scope id and owner stamp across all client scripts in a partial (#2390)', async () => {
    const html = await render('two')
    // The partial's two scripts, not the runtime the page also gets.
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
      .filter(m => /\bdata-stx-run="always"/.test(m[1]))
    expect(scripts).toHaveLength(2)
    const rootIds = roots(html)
    expect(rootIds).toHaveLength(1)
    const stamped = scripts.filter(m => /\bdata-stx-owner=/.test(m[1]))
    expect(stamped).toHaveLength(2)
    expect(stamped[0][2]).toContain('const first = state(1)')
    expect(stamped[1][2]).toContain('const second = state(2)')
    expect(owners(html)).toEqual([rootIds[0], rootIds[0]])
  })

  it('stamps the actual root after several leading comments', async () => {
    const html = await render('comments')
    expect(roots(html)).toHaveLength(1)
    expect(owners(html)).toEqual(roots(html))
    expect(html).toMatch(/<div\b[^>]*\bclass="comments"/)
  })

  it('stamps nothing when there is no root', async () => {
    const html = await render('rootless')
    expect(roots(html)).toEqual([])
    expect(owners(html)).toEqual([])
  })

  for (const [shape, name, rendered] of [
    ['PascalCase', 'pascal-root', 'card'],
    ['kebab-case', 'kebab-root', 'info-card'],
    ['single-word', 'word-root', 'widget'],
  ] as const) {
    it(`stamps nothing when the root is a ${shape} component`, async () => {
      const html = await render(name)
      // The component rendered, and the script still ships.
      expect(html).toMatch(new RegExp(`<article\\b[^>]*\\bclass="${rendered}"`))
      expect(html).toMatch(/<script\b[^>]*\bdata-stx-run="always"[^>]*>[\s\S]*?const hits = state\(0\)/)
      expect(owners(html)).toEqual([])
    })
  }
})

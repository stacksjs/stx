/**
 * `:show` on a component tag (stacksjs/stx#2327): the root's visibility, unless
 * the component reads `show` as its own prop, in which case it is that prop.
 */
import { describe, expect, it } from 'bun:test'
import { layout, page, renderApp } from './router/spa-harness'

async function render(component: string): Promise<string> {
  const app = await renderApp({
    'layouts/app.stx': layout(''),
    'components/Thing.stx': component,
    'pages/index.stx': page('app', `<script client>
const on = state(false)
</script>
<Thing :show="on()" />`),
  }, { '/': 'pages/index.stx' })
  try {
    return app.documents.get('/')!
  }
  finally {
    await app.dispose()
  }
}

describe(':show on a component', () => {
  it('is the prop of a component that reads show with useReactiveProp', async () => {
    const html = await render(`<script client>
const visible = useReactiveProp('show', false)
</script>
<div :if="visible()">shown</div>`)
    expect(html).toMatch(/data-stx-parent-bindings="show"/)
  }, 20_000)

  it('is the root visibility otherwise', async () => {
    const html = await render(`<script client>
const n = state(1)
</script>
<div class="thing">{{ n() }}</div>`)
    expect(html).not.toMatch(/data-stx-parent-bindings="[^"]*show/)
    expect(html).toMatch(/:show="on\(\)"/)
  }, 20_000)
})

/**
 * `serverOnlyProps` keeps a prop out of the page (stacksjs/stx#2320).
 *
 * A component with a client script has its props serialized into
 * `data-stx-props` so the client can read them. A prop a component lists in
 * `serverOnlyProps` is read on the server and left out, so a secret it masks
 * is not shipped in full beside the mask.
 */
import { describe, expect, it } from 'bun:test'
import { layout, page, renderApp } from './router/spa-harness'

const COMPONENT = `<script server>
export const serverOnlyProps = ['token']
export const hint = String($props.token || '').slice(0, 3)
</script>
<script client>
const open = state(false)
</script>
<p data-hint>{{ hint }}</p>`

describe('serverOnlyProps', () => {
  it('reads the prop on the server and leaves it out of data-stx-props', async () => {
    const app = await renderApp({
      'layouts/app.stx': layout(''),
      'components/Masked.stx': COMPONENT,
      'pages/index.stx': page('app', '<Masked token="abcSECRETxyz" label="Key" />'),
    }, { '/': 'pages/index.stx' })
    try {
      const html = app.documents.get('/')!
      expect(html).toMatch(/<p[^>]*data-hint>abc<\/p>/)
      expect(html).not.toContain('SECRET')
      // Other props still reach the client.
      expect(html).toContain('&quot;label&quot;:&quot;Key&quot;')
    }
    finally {
      await app.dispose()
    }
  }, 20_000)

  it('serializes every prop when nothing is listed', async () => {
    const app = await renderApp({
      'layouts/app.stx': layout(''),
      'components/Plain.stx': COMPONENT.replace("export const serverOnlyProps = ['token']\n", ''),
      'pages/index.stx': page('app', '<Plain token="abcSECRETxyz" />'),
    }, { '/': 'pages/index.stx' })
    try {
      expect(app.documents.get('/')!).toContain('abcSECRETxyz')
    }
    finally {
      await app.dispose()
    }
  }, 20_000)
})

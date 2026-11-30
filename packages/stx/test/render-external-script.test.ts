import { describe, expect, it } from 'bun:test'
import { renderTemplateString } from '../src/render'

describe('renderTemplateString external scripts', () => {
  it('preserves external module script tags verbatim', async () => {
    const template = `<!DOCTYPE html>
<html>
<body>
  <div :text="label()"></div>
  <script client>
    const label = state('ready')
  </script>
  <script type="module" src="/tray.js"></script>
</body>
</html>`

    const html = await renderTemplateString(template, '/tmp/external-script-test.stx', {
      injectCSS: false,
      processClientScripts: true,
    })

    expect(html).toContain('<script type="module" src="/tray.js"></script>')
  })
})

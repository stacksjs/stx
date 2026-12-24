import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { renderString, renderTemplate } from '../src/render'

describe('data-block scripts (<script type="application/ld+json"> etc.) in renderTemplate', () => {
  let dir = ''

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'stx-data-block-scripts-'))
    writeFileSync(
      join(dir, 'layout.stx'),
      `<!DOCTYPE html>
<html>
<head>
  <title>Test</title>
  @stack('head')
</head>
<body>
  <main>@yield('content')</main>
</body>
</html>`,
    )
    writeFileSync(
      join(dir, 'product.stx'),
      `<script server>
const schemaJson = JSON.stringify({ '@context': 'https://schema.org', '@type': 'Product', 'name': 'Valencia Orange Tree' })
const showHidden = false
</script>

@layout('layout')

@push('head')
  <script type="application/ld+json">{!! schemaJson !!}</script>
  @if (showHidden)
    <script type="application/ld+json">{"@type":"Hidden"}</script>
  @endif
@endpush

@section('content')
  <h1>Valencia Orange Tree</h1>
@endsection`,
    )
  })

  afterAll(() => {
    if (dir)
      rmSync(dir, { recursive: true, force: true })
  })

  it('keeps JSON-LD inside @push(head), interpolates {!! !!}, and respects @if guards', async () => {
    for (const templateOnly of [false, true]) {
      const html = await renderTemplate(join(dir, 'product.stx'), {
        options: { layoutsDir: dir },
        processClientScripts: false,
        templateOnly,
      })

      const headEnd = html.indexOf('</head>')
      const head = headEnd === -1 ? '' : html.slice(0, headEnd)
      const body = headEnd === -1 ? html : html.slice(headEnd)

      expect(head).toContain('<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Valencia Orange Tree"}</script>')
      expect(html).not.toContain('{!! schemaJson !!}')
      expect(html).not.toContain('"@type":"Hidden"')
      expect(body).not.toContain('application/ld+json')
    }
  })

  it('keeps application/json data blocks untouched inside renderString', async () => {
    const html = await renderString('<div id="app"></div><script type="application/json" id="seed">{"ok":true}</script>')
    expect(html).toContain('<script type="application/json" id="seed">{"ok":true}</script>')
  })
})

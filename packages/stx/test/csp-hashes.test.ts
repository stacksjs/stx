import { describe, expect, it } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { collectCspHashes, documentCspNonce, finalizeCspDocument, finalizeCspHashes, hashedCspHeader, unifyDocumentNonces } from '../src/csp-hashes'
import { finalizeStaticCsp } from '../src/csp-build'
import { addNonceToInlineContent } from '../src/csp'
import { deferScripts } from '../src/build-defer-scripts'
import { extractIslandChunks } from '../src/island-chunking'

const config = { enabled: true, precompile: true, useHashes: true, addMetaTag: true, directives: { 'default-src': ["'self'"], 'script-src': ["'self'"] } }
const sha = (text: string) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`

describe('CSP hashes and static artifacts', () => {
  it('adds nonces only to real elements, without rewriting script bodies, comments or attributes', () => {
    const body = `const markup = '<script title="x">text<\\/script>'; const css = '<style>text</style>'`
    const html = `<!--<script>comment</script>--><p title='<script>attribute</script>'>text</p><script>${body}</script><style>b{color:red}</style><script src="/external.js"></script>`
    const output = addNonceToInlineContent(html, 'safe')
    expect(output).toContain(`<script nonce="safe">${body}</script>`)
    expect(output).toContain('<style nonce="safe">b{color:red}</style>')
    expect(output).toContain(`title='<script>attribute</script>'`)
    expect(output).toContain('<!--<script>comment</script>-->')
    expect(output).toContain('<script src="/external.js"></script>')
    expect(addNonceToInlineContent(output, 'other')).toBe(output)
  })
  it('uses SHA-256 over parser-normalized exact bytes, deduplicating executable scripts and styles', () => {
    const html = `<!--<script>fake</script>--><p title="<script>fake</script>">safe</p><script>one\r\ntwo\rthree</script><script>one\ntwo\nthree</script><script src="/external.js"></script><script type="application/json">{"x":1}</script><script type="stx/island">inert</script><script type="module">export {}</script><style>p{color:red}</style>`
    expect(collectCspHashes(html)).toEqual({ scripts: [sha('one\ntwo\nthree'), sha('export {}')], styles: [sha('p{color:red}')] })
  })
  it('collects the generated external script hash alongside pre-paint inline hashes', () => {
    const body = 'window.ready = true\r\n'
    const html = `<script data-stx-color-mode-boot>theme()</script><script data-stx-csp-script>${body}</script>`
    const result = deferScripts(html)
    expect(collectCspHashes(result.html).scripts).toEqual([sha('theme()'), sha(body)])
    const authorScript = '<script src="/authored.js" integrity="' + sha(body).slice(1, -1) + '"></script>'
    expect(collectCspHashes(authorScript).scripts).toEqual([])
  })
  it('authorizes a deferred island by the integrity of its generated chunk', () => {
    const body = 'window.ready = true'
    const html = `<script type="stx/island" data-stx-island="probe">${body}</script>`
    const result = extractIslandChunks(html, { integrity: true })
    const digest = createHash('sha384').update(body).digest('base64')
    expect(collectCspHashes(result.html).scripts).toEqual([`'sha384-${digest}'`])
    expect(collectCspHashes(extractIslandChunks(html).html).scripts).toEqual([])
  })
  it('does not authorize eval or alter an authored policy, and keeps its own meta before scripts', () => {
    const source = `<html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="object-src 'none'"><script>window.test=1</script></head></html>`
    const html = finalizeCspHashes(source, config)
    expect(html).toContain(`content="object-src 'none'"`)
    expect(html.indexOf('data-stx-csp-policy')).toBeLessThan(html.indexOf('<script>'))
    expect(finalizeCspHashes(html, config)).toBe(html)
    expect(hashedCspHeader(html, config)).not.toContain('unsafe-eval')
    expect(() => finalizeCspHashes(html, { ...config, useNonce: true })).toThrow('mutually exclusive')
  })
  it('emits one site-wide policy and a manifest using final artifacts, so navigation cannot outgrow the initial policy', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stx-csp-build-'))
    try {
      writeFileSync(join(dir, 'index.html'), '<html><head></head><body><script>one()</script></body></html>')
      writeFileSync(join(dir, 'next.html'), '<html><head></head><body><script>two()</script><style>b{color:red}</style></body></html>')
      finalizeStaticCsp(dir, config)
      const manifest = JSON.parse(readFileSync(join(dir, '_stx/csp-manifest.json'), 'utf8'))
      expect(manifest.header).toContain(sha('one()'))
      expect(manifest.header).toContain(sha('two()'))
      expect(manifest.header).not.toMatch(/unsafe-eval|nonce-/)
      for (const page of ['index.html', 'next.html']) {
        const html = readFileSync(join(dir, page), 'utf8')
        expect(html).toContain(sha('one()'))
        expect(html).toContain(sha('two()'))
        expect(manifest.pages['/' + page]).toEqual(collectCspHashes(html))
      }
      const first = readFileSync(join(dir, '_stx/csp-manifest.json'), 'utf8')
      finalizeStaticCsp(dir, config)
      expect(readFileSync(join(dir, '_stx/csp-manifest.json'), 'utf8')).toBe(first)
    }
    finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('one nonce per served page', () => {
  const page = (stale: string) => `<html><head><script data-stx-csp nonce="page">registry()</script><script data-stx-runtime nonce="page" src="/_stx/runtime.js"></script></head><body><script nonce="${stale}" data-stx-owner="form">factory("form")</script><style nonce="${stale}">p{}</style><script>late()</script></body></html>`

  it('reads the nonce from the page\'s CSP registry, else its runtime', () => {
    expect(documentCspNonce(page('page'))).toBe('page')
    expect(documentCspNonce('<script data-stx-runtime nonce="rt" src="/r.js"></script>')).toBe('rt')
    expect(documentCspNonce('<script>plain()</script>')).toBeUndefined()
    expect(documentCspNonce('<script data-stx-csp nonce="">x()</script>')).toBeUndefined()
  })

  it('rewrites a stale nonce left by an earlier render to the page\'s', () => {
    const html = unifyDocumentNonces(page('earlier'), 'page')
    expect(html).not.toContain('earlier')
    expect(html).toContain('<script nonce="page" data-stx-owner="form">')
    expect(html).toContain('<style nonce="page">')
    expect(html).toContain('<script>late()</script>')
  })

  it('leaves a page whose nonces already agree as it was', () => {
    const html = page('page')
    expect(unifyDocumentNonces(html, 'page')).toBe(html)
  })

  it('finalizes a nonce page with every inline script on its nonce', () => {
    const html = finalizeCspDocument(page('earlier'), { enabled: true, useNonce: true })
    const nonces = [...html.matchAll(/<(?:script|style)\b[^>]*\bnonce="([^"]*)"/g)].map(match => match[1])
    expect(new Set(nonces)).toEqual(new Set(['page']))
    expect(html).toContain('<script nonce="page">late()</script>')
  })
})

import { afterAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compactCss, compactedPublicCss } from '../src/public-css'

describe('compactCss', () => {
  it('drops comments and the whitespace CSS never reads', () => {
    expect(compactCss(`/* header */
.hero {
  color: #ffffff; /* brand */
  margin: 0 auto;
}

a, b {
  padding: 0;
}`)).toBe('.hero{color: #ffffff;margin: 0 auto}a,b{padding: 0}')
  })

  it('keeps every space a selector, media query or calc() depends on', () => {
    expect(compactCss(':is(.a) .b { x: 1 }')).toBe(':is(.a) .b{x: 1}')
    expect(compactCss('.a > .b ~ .c + .d {}')).toBe('.a > .b ~ .c + .d{}')
    expect(compactCss('@media screen and (min-width: 640px) { .c { width: calc(100% - 2rem) } }'))
      .toBe('@media screen and (min-width: 640px){.c{width: calc(100% - 2rem)}}')
    // A comment is not whitespace: this is the compound selector `.a.b`.
    expect(compactCss('.a/* joined */.b{}')).toBe('.a.b{}')
  })

  it('copies strings and unquoted url() contents as they are', () => {
    expect(compactCss(`.q::before { content: "a  /* kept */  b"; }`)).toBe(`.q::before{content: "a  /* kept */  b"}`)
    expect(compactCss(`@font-face { src: url('/f.woff2') format('woff2'); }`)).toBe(`@font-face{src: url('/f.woff2') format('woff2')}`)
    expect(compactCss('.i { background: url(data:image/svg+xml;utf8,<svg/*x*/>) }')).toBe('.i{background: url(data:image/svg+xml;utf8,<svg/*x*/>)}')
    expect(compactCss('.e { content: "a\\"/*b*/" }')).toBe('.e{content: "a\\"/*b*/"}')
  })
})

describe('compactedPublicCss', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stx-public-css-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('serves a replaced file from its new contents', async () => {
    const file = join(dir, 'site.css')
    writeFileSync(file, '.a { color: red; }')
    const first = Bun.file(file)
    expect(await compactedPublicCss(file, { size: first.size, mtimeMs: first.lastModified })).toBe('.a{color: red}')
    writeFileSync(file, '.b  {  color: blue; }')
    utimesSync(file, new Date(), new Date(Date.now() + 5_000))
    const second = Bun.file(file)
    expect(await compactedPublicCss(file, { size: second.size, mtimeMs: second.lastModified })).toBe('.b{color: blue}')
  })
})

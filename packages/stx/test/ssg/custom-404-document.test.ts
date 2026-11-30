/**
 * A custom 404.stx is built as a whole document (#2277): it went through a bare
 * processDirectives call, so a fallback that extends a layout and sets its
 * title, robots metadata and html[lang] was written as its body alone.
 */
import { afterEach, beforeEach, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { createTempDir } from '../../src/temp-dir'

let dir = ''
const originalCwd = process.cwd()

beforeEach(async () => {
  dir = createTempDir('stx-custom-404-')
  await Bun.write(path.join(dir, 'stx.config.ts'), 'export default {}\n')
  await Bun.write(path.join(dir, 'layouts', 'default.stx'), `<!doctype html>\n<html lang="es"><head><title>Postline - @yield('title')</title></head><body><main>@yield('content')</main></body></html>\n`)
  await Bun.write(path.join(dir, 'views', 'index.stx'), `@extends('default')\n@section('title')Inicio@endsection\n@section('content')<h1>Inicio</h1>@endsection\n`)
  await Bun.write(path.join(dir, 'views', '404.stx'), `@extends('default')\n@section('title')Página no encontrada@endsection\n@section('content')\n@meta('robots', 'noindex')\n<h1>No encontramos esa página</h1>\n@endsection\n`)
})

afterEach(async () => {
  process.chdir(originalCwd)
  if (dir) await rm(dir, { recursive: true, force: true })
})

it('writes 404.html with its document, title, language and robots metadata', async () => {
  process.chdir(dir)
  const { generateStaticSite } = await import('../../src/ssg')
  await generateStaticSite({ pagesDir: 'views', outputDir: 'dist', layoutsDir: 'layouts', generate404: true } as any)
  process.chdir(originalCwd)
  const html = readFileSync(path.join(dir, 'dist', '404.html'), 'utf8')
  expect(html).toMatch(/^<!doctype html>/i)
  expect(html).toMatch(/<html[^>]*\blang="es"/)
  expect(html).toContain('<title>Postline - Página no encontrada</title>')
  expect(html).toMatch(/<meta name="robots" content="noindex"/)
  expect(html).toContain('<h1>No encontramos esa página</h1>')
  // Built like the other pages: the same shell, so the same <head> shape.
  const index = readFileSync(path.join(dir, 'dist', 'index.html'), 'utf8')
  expect(html.includes('</head>')).toBe(index.includes('</head>'))
}, 60_000)

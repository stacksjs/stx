import type { StxOptions } from '../../src/types'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { processDirectives } from '../../src/process'
import { createTempDir } from '../../src/temp-dir'

const tmp = createTempDir('nested-layout-inheritance')
const opts: StxOptions = { debug: false, componentsDir: 'components', layoutsDir: tmp }

const layouts: Record<string, string> = {
  'base.stx': `<nav>@section('nav')BASE@show</nav><aside>@stack('styles')</aside><main>@yield('content')</main><footer>@stack('scripts')</footer>@push('scripts')<u>base</u>@endpush`,
  'mid.stx': `@extends('base')@section('nav')MID @parent@endsection`,
  'top.stx': `@extends('mid')@section('nav')TOP @parent@endsection@push('scripts')<i>top</i>@endpush`,
  'mid-push.stx': `@extends('base')@push('scripts')<i>mid</i>@endpush`,
  'mid-prepend.stx': `@extends('base')@prepend('scripts')<i>mid</i>@endprepend`,
  'mid-comment.stx': `<!-- mid-comment -->@extends('base')`,
  'bare.stx': `<nav>@yield('nav')</nav><main>@yield('content')</main>`,
  'mid-bare.stx': `@extends('bare')@section('nav')MID @parent@endsection`,
  'mid-text.stx': `@extends('base')@section('nav')MID @@parent a@parents.com <!-- @parent -->@endsection`,
  'mid-commented.stx': `@extends('base')@section('nav')<!-- @parent -->{{-- @parent --}}MID @parent@endsection`,
}

beforeAll(async () => {
  await fs.promises.mkdir(tmp, { recursive: true })
  for (const [name, content] of Object.entries(layouts)) {
    await fs.promises.writeFile(path.join(tmp, name), content)
  }
})

afterAll(async () => {
  await fs.promises.rm(tmp, { recursive: true, force: true })
})

async function renderPage(view: string): Promise<string> {
  return await processDirectives(
    `${view}@section('content')C@endsection`,
    {},
    path.join(tmp, 'page.stx'),
    opts,
    new Set(),
  )
}

describe('nested layout @push/@stack inheritance (#2105)', () => {
  it('keeps page pushes when a layout extends another layout', async () => {
    const out = await renderPage(`@extends('mid')@push('scripts')<b>page</b>@endpush`)
    const footer = out.match(/<footer>([\s\S]*?)<\/footer>/)?.[1]
    expect(footer).toContain('<b>page</b>')
    expect(footer).toContain('<u>base</u>')
  })

  it('preserves pushes across three levels and respects @prepend order', async () => {
    const threeLevel = await renderPage(`@extends('top')@push('scripts')<b>page</b>@endpush`)
    const footer = threeLevel.match(/<footer>([\s\S]*?)<\/footer>/)?.[1] ?? ''
    expect(footer).toContain('<b>page</b>')
    expect(footer).toContain('<i>top</i>')
    expect(footer).toContain('<u>base</u>')

    const prepended = await renderPage(`@extends('mid-prepend')@push('scripts')<b>page</b>@endpush`)
    const prependedFooter = prepended.match(/<footer>([\s\S]*?)<\/footer>/)?.[1] ?? ''
    expect(prependedFooter.indexOf('<i>mid</i>')).toBeLessThan(prependedFooter.indexOf('<b>page</b>'))
  })

  it('preserves HTML comments inside pushed blocks without colliding with layout comments', async () => {
    const out = await renderPage(`@extends('mid-comment')@push('scripts')<!-- page-comment --><b>page</b>@endpush`)
    // Both templates have a comment at index 0; re-indexing keeps page-comment intact instead of substituting mid-comment
    expect(out).toContain('<!-- page-comment --><b>page</b>')
    expect(out).not.toContain('<!-- mid-comment -->')
  })
})

describe('@parent in intermediate layouts (#2103)', () => {
  it('splices outer layout section content through two and three layout levels', async () => {
    const pageMid = await renderPage(`@extends('mid')@section('nav')PAGE @parent@endsection`)
    expect(pageMid.match(/<nav>([\s\S]*?)<\/nav>/)?.[1]).toBe('PAGE MID BASE')

    const onlyMid = await renderPage(`@extends('mid')`)
    expect(onlyMid.match(/<nav>([\s\S]*?)<\/nav>/)?.[1]).toBe('MID BASE')

    const threeLevel = await renderPage(`@extends('top')@section('nav')PAGE @parent@endsection`)
    expect(threeLevel.match(/<nav>([\s\S]*?)<\/nav>/)?.[1]).toBe('PAGE TOP MID BASE')
  })

  it('handles bare parent @yield and ignores escaped, word-embedded, and commented @parent', async () => {
    const bare = await renderPage(`@extends('mid-bare')`)
    expect(bare.match(/<nav>([\s\S]*?)<\/nav>/)?.[1]).toBe('MID ')

    const text = await renderPage(`@extends('mid-text')`)
    const textNav = text.match(/<nav>([\s\S]*?)<\/nav>/)?.[1] ?? ''
    expect(textNav).not.toContain('BASE')
    expect(textNav).toContain('a@parents.com <!-- @parent -->')

    const commented = await renderPage(`@extends('mid-commented')`)
    expect(commented.match(/<nav>([\s\S]*?)<\/nav>/)?.[1]).toBe('<!-- @parent -->MID BASE')
  })
})

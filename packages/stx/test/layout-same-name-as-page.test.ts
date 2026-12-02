// A page named like its layout extends the layout, not itself (stacksjs/stx#2329).
//
// `views/styleguide/dashboard.stx` containing `@extends('dashboard')`, with
// `views/layouts/dashboard.stx` as the configured layout: the name was tried
// beside the page first, found the page, and the render failed with
// "Circular layout: .../dashboard.stx extends itself" instead of moving on to
// `layoutsDir`.

import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { processDirectives } from '../src/process'
import { resolveTemplatePath } from '../src/utils'

let dir = ''

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stx-layout-same-name-')))
  fs.mkdirSync(path.join(dir, 'views', 'layouts'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'views', 'styleguide'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'views', 'layouts', 'dashboard.stx'), `<div class="dashboard-shell">@yield('content')</div>`)
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

const options = () => ({ root: dir, layoutsDir: path.join(dir, 'views', 'layouts') })

describe('a page that shares its layout\'s name', () => {
  it('extends the layout in layoutsDir', async () => {
    const page = path.join(dir, 'views', 'styleguide', 'dashboard.stx')
    const source = `@extends('dashboard')\n@section('content')<p>PREVIEW</p>@endsection`
    fs.writeFileSync(page, source)

    const html = await processDirectives(source, {}, page, options(), new Set<string>())

    expect(html).toContain('<div class="dashboard-shell"><p>PREVIEW</p></div>')
    expect(html).not.toContain('Circular layout')
  })

  it('never resolves a reference to the file that makes it', async () => {
    const page = path.join(dir, 'views', 'styleguide', 'dashboard.stx')
    fs.writeFileSync(page, '')
    expect(await resolveTemplatePath('dashboard', page, options())).toBe(path.join(dir, 'views', 'layouts', 'dashboard.stx'))
    expect(await resolveTemplatePath('dashboard.stx', page, options())).toBe(path.join(dir, 'views', 'layouts', 'dashboard.stx'))
  })

  it('still finds a different file beside the page first', async () => {
    const page = path.join(dir, 'views', 'styleguide', 'index.stx')
    fs.writeFileSync(page, '')
    fs.writeFileSync(path.join(dir, 'views', 'styleguide', 'dashboard.stx'), '<p>sibling</p>')
    expect(await resolveTemplatePath('dashboard', page, options())).toBe(path.join(dir, 'views', 'styleguide', 'dashboard.stx'))
  })
})

/**
 * A combobox has to have an accessible name (ARIA 1.2), and a placeholder is
 * not one: it is not announced reliably and it goes once there is text.
 * `ComboboxInput` takes `label` for a name of its own and `aria-labelledby`
 * for visible text that already says what the field is.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'bun:test'
import { processDirectives } from '../../stx/src/process'
import { cleanupTestDirs, createPartialFile, PARTIALS_DIR, setupTestDirs } from '../../stx/test/utils'

const UI = path.join(import.meta.dir, '..', 'src', 'ui', 'combobox')
const opts = { debug: false, partialsDir: PARTIALS_DIR, componentsDir: PARTIALS_DIR } as never

async function input(tag: string): Promise<string> {
  await setupTestDirs()
  await createPartialFile('ComboboxInput.stx', readFileSync(path.join(UI, 'ComboboxInput.stx'), 'utf-8'))
  try {
    const html = await processDirectives(`<div>${tag}</div>`, {}, 'page.stx', opts, new Set())
    return html.match(/<input[^>]*role="combobox"[^>]*>/)?.[0] ?? ''
  }
  finally {
    await cleanupTestDirs()
  }
}

describe('ComboboxInput accessible name', () => {
  it('takes a label', async () => {
    expect(await input('<ComboboxInput label="Address" placeholder="Start typing" />')).toMatch(/\saria-label="Address"/)
  })

  it('accepts the aria-label attribute as written', async () => {
    expect(await input('<ComboboxInput aria-label="Address" />')).toMatch(/\saria-label="Address"/)
  })

  it('points at visible text with aria-labelledby', async () => {
    const html = await input('<ComboboxInput aria-labelledby="query-label" />')
    expect(html).toMatch(/\saria-labelledby="query-label"/)
    expect(html).not.toMatch(/\saria-label=/)
  })

  it('adds neither when given neither', async () => {
    const html = await input('<ComboboxInput placeholder="Start typing" />')
    expect(html).not.toMatch(/\saria-label(?:ledby)?=/)
  })
})

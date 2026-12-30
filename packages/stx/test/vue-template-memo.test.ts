import { describe, expect, test } from 'bun:test'
import { clearRenderMemos } from '../src/render-memo'
import { lineStarts } from '../src/stx-virtual-ts'
import { processVueTemplate } from '../src/vue-template'

const filler = '<p class="text-sm">…</p>\n'.repeat(1200)

describe('a large template is transformed once', () => {
  test('gives the same text again, and for a template that needs nothing', () => {
    const template = `${filler}<input v-model="name"><a v-bind:href="url" v-show="on">x</a>`
    clearRenderMemos()
    const first = processVueTemplate(template)
    expect(first).not.toBe(template)
    expect(first).not.toContain('v-model')
    expect(processVueTemplate(template)).toBe(first)
    expect(processVueTemplate(filler)).toBe(filler)
    expect(processVueTemplate(filler)).toBe(filler)
  })

  test('tells templates of one length apart', () => {
    const one = processVueTemplate(`${filler}<input v-model="one">`)
    const two = processVueTemplate(`${filler}<input v-model="two">`)
    expect(one).toContain('one')
    expect(two).toContain('two')
    expect(two).not.toContain('one')
  })
})

test('line starts follow every newline', () => {
  expect(lineStarts('')).toEqual([0])
  expect(lineStarts('a')).toEqual([0])
  expect(lineStarts('\n')).toEqual([0, 1])
  expect(lineStarts('a\n\nb…\r\nc')).toEqual([0, 2, 3, 7])
})

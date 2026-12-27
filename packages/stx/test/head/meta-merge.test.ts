import { afterEach, describe, expect, test } from 'bun:test'
import { mergeHeadConfigs, renderHead, resetHead, seoMetaToHeadConfig, useHead, useSeoMeta } from '../../src/head'

const light = { name: 'theme-color', content: '#fff', media: '(prefers-color-scheme: light)' }
const dark = { name: 'theme-color', content: '#000', media: '(prefers-color-scheme: dark)' }
const robots = { name: 'robots', content: 'noindex' }

afterEach(resetHead)

describe('merging meta tags', () => {
  test('keeps one theme-color per media query, whichever call comes first (#2364)', () => {
    expect(mergeHeadConfigs({ meta: [robots] }, { meta: [light, dark] }).meta).toEqual([robots, light, dark])
    expect(mergeHeadConfigs({ meta: [light, dark] }, { meta: [robots] }).meta).toEqual([light, dark, robots])
    expect(mergeHeadConfigs({ meta: [light] }, { meta: [dark] }).meta).toEqual([light, dark])

    useSeoMeta({ title: 'Account', robots: 'noindex' })
    useHead({ meta: [light, dark] })
    expect(renderHead().match(/theme-color/g)).toHaveLength(2)
  })

  test('replaces the tag of the same media query in place', () => {
    const paper = { ...light, content: '#f7f9fa' }
    expect(mergeHeadConfigs({ meta: [light, dark, robots] }, { meta: [paper] }).meta).toEqual([paper, dark, robots])
  })

  test('lets one color for every scheme replace the pair, and the pair replace it', () => {
    const plain = { name: 'theme-color', content: '#123456' }
    expect(mergeHeadConfigs({ meta: [light, dark, robots] }, { meta: [plain] }).meta).toEqual([plain, robots])
    expect(mergeHeadConfigs({ meta: [plain, robots] }, { meta: [light, dark] }).meta).toEqual([light, dark, robots])
  })

  test('keeps every article tag and image a page lists, instead of the last', () => {
    const page = seoMetaToHeadConfig({ articleTags: ['a', 'b', 'c'] })
    const merged = mergeHeadConfigs({ meta: [robots, { property: 'article:tag', content: 'site' }] }, page)
    expect(merged.meta?.filter(tag => tag.property === 'article:tag').map(tag => tag.content)).toEqual(['a', 'b', 'c'])
  })
})

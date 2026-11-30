/**
 * The release family's npm `latest` follows the newest stable version even
 * when release runs finish out of order (#2295).
 */
import { describe, expect, it } from 'bun:test'
import { join } from 'node:path'
import { latestTarget, newestStable, releaseFamily, releaseLine } from '../../../scripts/npm-latest'

const versions = (...list: string[]) => Object.fromEntries(list.map(version => [version, {}]))

describe('latestTarget', () => {
  it('moves latest back up after an older run finished last and pulled it down', () => {
    // 0.2.972 published first, then 0.2.971's run moved latest back to itself.
    expect(latestTarget({ 'dist-tags': { latest: '0.2.971' }, 'versions': versions('0.2.970', '0.2.971', '0.2.972') }, '0.2.')).toBe('0.2.972')
  })

  it('never moves latest backwards, whichever run reads the registry first', () => {
    // An older run whose read predates the newer upload: the tag already says
    // 0.2.972 although the document it read does not list it yet.
    expect(latestTarget({ 'dist-tags': { latest: '0.2.972' }, 'versions': versions('0.2.970', '0.2.971') }, '0.2.')).toBeNull()
  })

  it('leaves a latest that is already the newest, and ignores prereleases', () => {
    expect(latestTarget({ 'dist-tags': { latest: '0.2.972' }, 'versions': versions('0.2.971', '0.2.972', '0.2.973-beta.1') }, '0.2.')).toBeNull()
    expect(newestStable(['0.2.9', '0.2.10', '0.2.11-rc.1'])).toBe('0.2.10')
  })

  it('stays in the release line: a stray 0.70.x from long ago is not newer', () => {
    expect(latestTarget({ 'dist-tags': { latest: '0.2.974' }, 'versions': versions('0.70.23', '0.2.973', '0.2.974') }, '0.2.')).toBeNull()
    expect(latestTarget({ 'dist-tags': { latest: '0.2.973' }, 'versions': versions('0.70.23', '0.2.973', '0.2.974') }, '0.2.')).toBe('0.2.974')
    expect(releaseLine('0.2.975')).toBe('0.2.')
  })

  it('orders by semver, not by text', () => {
    expect(latestTarget({ 'dist-tags': { latest: '0.2.99' }, 'versions': versions('0.2.99', '0.2.100') }, '0.2.')).toBe('0.2.100')
  })
})

it('covers the packages a release publishes from packages/, not the icon collections', () => {
  const family = releaseFamily(join(import.meta.dir, '../../..'))
  expect(family).toEqual(expect.arrayContaining(['@stacksjs/stx', '@stacksjs/components', 'bun-plugin-stx']))
  expect(family.some(name => name.includes('iconify-academicons'))).toBe(false)
})

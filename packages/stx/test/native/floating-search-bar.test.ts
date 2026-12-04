import { join } from 'node:path'
import { describe, expect, it } from 'bun:test'
import { Window } from 'very-happy-dom'
import { compileSharedScreenBundle } from '../../src/native/compiler/bundle'
import { floatingSearchBar } from '../../src/native/floating-actions'
import { mountFloatingSearchBarWeb } from '../../src/native/floating-search-bar-web'
import { mountNativeScreen } from '../../src/native/testing'
import { createTempDir } from '../../src/temp-dir'

const leading = {
  path: '/filter',
  label: 'Filter',
  symbol: 'line.3.horizontal.decrease',
  icon: 'i-hugeicons-filter-horizontal',
  menu: [
    { path: '/discover?rescue=1', title: 'Rescue Bags', symbol: 'bag.badge.plus', icon: 'i-hugeicons-shopping-bag-02' },
    { path: '/community', title: 'Group order', symbol: 'person.2', icon: 'i-hugeicons-user-add-01', badge: 2 },
  ],
}

const trailing = {
  path: '/carts',
  label: 'Cart',
  symbol: 'bag',
  icon: 'i-hugeicons-shopping-bag-02',
  badge: 17,
}

const search = {
  path: '/search',
  placeholder: 'Search',
  symbol: 'magnifyingglass',
  icon: 'i-hugeicons-search-01',
}

describe('floatingSearchBar()', () => {
  it('builds the Mail-style Liquid Glass tabAccessory payload cleanly', () => {
    expect(floatingSearchBar({ leading, search, trailing })).toEqual({
      layout: 'searchBar',
      path: '/carts',
      title: 'Cart',
      symbol: 'bag',
      badge: '17',
      leading: {
        path: '/filter',
        title: 'Filter',
        symbol: 'line.3.horizontal.decrease',
        menu: [
          { path: '/discover?rescue=1', title: 'Rescue Bags', symbol: 'bag.badge.plus' },
          { path: '/community', title: 'Group order', symbol: 'person.2', badge: '2' },
        ],
      },
      search: {
        placeholder: 'Search',
        path: '/search',
        symbol: 'magnifyingglass',
      },
      replacesTabBar: true,
    })
  })

  it('supports replacesTabBar: false and optional leading orb', () => {
    const payload = floatingSearchBar({ search: { path: '/discover', placeholder: 'Find food' }, trailing, replacesTabBar: false })!
    expect(payload.replacesTabBar).toBe(false)
    expect(payload.leading).toBeUndefined()
    expect(payload.search.placeholder).toBe('Find food')
  })

  it('validates paths and returns null when empty', () => {
    expect(floatingSearchBar(null)).toBeNull()
    expect(() => floatingSearchBar({ trailing: { ...trailing, path: 'https://evil.test' }, search })).toThrow('not a path of the app')
  })
})

describe.each([false, true])('<FloatingSearchBar> on a native Craft screen (minify=%s)', (minify) => {
  async function mount(markup: string) {
    const root = createTempDir('stx-native-search-bar-')
    await Bun.write(join(root, 'stx.config.ts'), 'export default {}')
    const file = join(root, 'Screen.stx')
    await Bun.write(file, markup)
    const { code } = await compileSharedScreenBundle(file, { root, minify })
    const phone = mountNativeScreen(code, 'Screen')
    await phone.settle()
    return phone
  }

  it('publishes searchBar tabAccessory and opens leading menu, search, and trailing actions', async () => {
    const phone = await mount(`<script client>
const filterMenu = [
  { path: '/discover?rescue=1', title: 'Rescue Bags', symbol: 'bag.badge.plus' },
  { path: '/community', title: 'Group order', symbol: 'person.2', badge: 2 },
]
</script>
<div>
  <FloatingSearchBar
    :leading="{ path: '/filter', label: 'Filter', symbol: 'line.3.horizontal.decrease', menu: filterMenu }"
    :search="{ path: '/search', placeholder: 'Search Tipami', symbol: 'magnifyingglass' }"
    :trailing="{ path: '/carts', label: 'Cart', symbol: 'bag', badge: 17 }"
  />
  <span>Home</span>
</div>`)
    expect(phone.floatingAction()).toMatchObject({
      layout: 'searchBar',
      path: '/carts',
      badge: '17',
      replacesTabBar: true,
      search: { path: '/search', placeholder: 'Search Tipami', symbol: 'magnifyingglass' },
    })
    phone.chooseFloating('/search')
    phone.chooseFloating('/carts')
    phone.chooseFloating('/community')
    expect(phone.opened).toEqual(['/search', '/carts', '/community'])
    phone.unmount()
    expect(phone.floatingAction()).toBeNull()
  }, 30_000)
})

describe('<FloatingSearchBar> on a web page', () => {
  it('renders leading orb, center glass search capsule, trailing orb with badge, and interactive menu', () => {
    const browser = new Window({ url: 'https://tipami.test/' })
    const doc = browser.document as unknown as Document
    try {
      const web = mountFloatingSearchBarWeb(doc)
      web.update({ leading, search, trailing }, { group: 'md:hidden' })
      const nav = doc.querySelector<HTMLElement>('[data-floating-search-bar]')!
      expect(nav).not.toBeNull()
      expect(nav.className).toBe('md:hidden')

      const leadingBtn = nav.querySelector<HTMLButtonElement>('[data-search-bar-orb="leading"]')!
      const pill = nav.querySelector<HTMLAnchorElement>('[data-search-bar-pill]')!
      const trailingLink = nav.querySelector<HTMLAnchorElement>('[data-search-bar-orb="trailing"]')!
      expect(pill.getAttribute('href')).toBe('/search')
      expect(pill.textContent).toBe('Search')
      expect(trailingLink.getAttribute('href')).toBe('/carts')
      expect(trailingLink.querySelector('[data-search-bar-badge]')?.textContent).toBe('17')

      leadingBtn.click()
      const choices = nav.querySelectorAll<HTMLAnchorElement>('[data-search-bar-choice]')
      expect(choices.length).toBe(2)
      expect(choices[1]?.querySelector('[data-search-bar-choice-badge]')?.textContent).toBe('2')

      web.dispose()
      expect(doc.querySelector('[data-floating-search-bar]')).toBeNull()
    }
    finally {
      browser.close()
    }
  })
})

/**
 * The models behind the workspace components: how wide a sidebar may be, what
 * a tree shows, where a tab lands, which results count and how names are
 * ranked. No DOM.
 */
import type { DocumentTab, QuickPaletteGroup, SidebarTreeGroup, SidebarTreeRow } from '../../src/ui/workspace/workspace'
import { describe, expect, it } from 'bun:test'
import { cleanRanges, cutText, findRanges, foldCase } from '../../src/ui/workspace/text'
import {
  clampSidebarWidth,
  cleanTabs,
  dropIndex,
  hiddenTabs,
  moveTab,
  QuickPaletteModel,
  rankItems,
  rankText,
  sidebarLimits,
  sidebarTreeKey,
  SidebarTreeModel,
  sidebarTreeTypeAhead,
  sidebarWidthForKey,
  tabDropRange,
  tabForKey,
} from '../../src/ui/workspace/workspace'

describe('text', () => {
  it('finds every place a needle is, whatever its case', () => {
    expect(findRanges('Order_ORDER', 'order')).toEqual([[0, 5], [6, 11]])
    expect(findRanges('aaa', 'aa')).toEqual([[0, 2]])
    expect(findRanges('orders', '')).toEqual([])
  })

  it('keeps every character where it was when folding case', () => {
    expect(foldCase('İstanbul')).toHaveLength('İstanbul'.length)
    expect(findRanges('İstanbul', 'stan')).toEqual([[1, 5]])
  })

  it('puts ranges in order, inside the text and joined where they touch', () => {
    expect(cleanRanges([[4, 6], [0, 2], [2, 3], [8, 99]], 10)).toEqual([[0, 3], [4, 6], [8, 10]])
    expect(cleanRanges([[3, 3], [5, 2], [Number.NaN, 4]], 10)).toEqual([])
    expect(cleanRanges('nonsense' as never, 10)).toEqual([])
  })

  it('cuts a text into pieces that make the same text', () => {
    const pieces = cutText('order_items', [[0, 3], [6, 8]])
    expect(pieces.filter(piece => piece.match).map(piece => piece.text)).toEqual(['ord', 'it'])
    expect(pieces.map(piece => piece.text).join('')).toBe('order_items')
  })
})

describe('sidebar width', () => {
  it('stays between the limits', () => {
    expect(clampSidebarWidth(120)).toBe(200)
    expect(clampSidebarWidth(900)).toBe(400)
    expect(clampSidebarWidth(301.6)).toBe(302)
    expect(clampSidebarWidth('260px')).toBe(260)
  })

  it('goes back to the default for what is not a width', () => {
    expect(clampSidebarWidth(undefined)).toBe(240)
    expect(clampSidebarWidth('wide')).toBe(240)
    expect(clampSidebarWidth(Number.NaN)).toBe(240)
  })

  it('makes sense of limits that do not', () => {
    expect(sidebarLimits({ min: 300, max: 100, initial: 50 })).toEqual({ min: 300, max: 300, initial: 300 })
    expect(sidebarLimits({ min: -1, max: Number.NaN })).toEqual({ min: 200, max: 400, initial: 240 })
  })

  it('moves with the keys of a separator', () => {
    expect(sidebarWidthForKey('ArrowRight', 240)).toBe(256)
    expect(sidebarWidthForKey('ArrowLeft', 240)).toBe(224)
    expect(sidebarWidthForKey('ArrowLeft', 240, undefined, 16, true)).toBe(200)
    expect(sidebarWidthForKey('Home', 240)).toBe(200)
    expect(sidebarWidthForKey('End', 240)).toBe(400)
    expect(sidebarWidthForKey('Enter', 333)).toBe(240)
    expect(sidebarWidthForKey('a', 240)).toBeNull()
  })
})

const tables = (): SidebarTreeGroup[] => [
  { id: 'tables', label: 'Tables', items: [
    { id: 'customers', label: 'customers', count: 18204 },
    { id: 'orders', label: 'orders', children: [{ id: 'orders.id', label: 'id' }, { id: 'orders.total', label: 'order_total' }] },
    { id: 'products', label: 'products' },
  ] },
  { id: 'views', label: 'Views', items: [{ id: 'open_orders', label: 'open_orders' }] },
  { id: 'framework', label: 'Framework', expanded: false, items: [{ id: 'jobs', label: 'jobs' }] },
]
const labels = (rows: SidebarTreeRow[]): string[] => rows.map(row => `${'  '.repeat(row.level - 1)}${row.label}`)

describe('SidebarTreeModel', () => {
  it('lists what is open, with its place in pixels', () => {
    const model = new SidebarTreeModel(tables())
    expect(labels(model.rows)).toEqual(['Tables', '  customers', '  orders', '  products', 'Views', '  open_orders', 'Framework'])
    expect(model.rows.map(row => row.top)).toEqual([0, 28, 59, 90, 121, 149, 180])
    expect(model.height).toBe(208)
  })

  it('gives each row its place among the rows beside it', () => {
    const model = new SidebarTreeModel(tables())
    model.setExpanded(model.indexOfItem('orders'), true)
    const total = model.rows[model.indexOfItem('orders.total')]
    expect({ level: total.level, position: total.position, siblings: total.siblings, parent: total.parent?.id }).toEqual({ level: 3, position: 2, siblings: 2, parent: 'orders' })
    expect(model.rows[total.parentIndex].item?.id).toBe('orders')
    const views = model.rows[model.indexOfGroup('views')]
    expect([views.level, views.position, views.siblings]).toEqual([1, 2, 3])
  })

  it('keeps what a person opened or closed when new data comes', () => {
    const model = new SidebarTreeModel(tables())
    model.setExpanded(model.indexOfGroup('views'), false)
    model.setExpanded(model.indexOfItem('orders'), true)
    model.setGroups(tables())
    expect(model.rows[model.indexOfGroup('views')].expanded).toBe(false)
    expect(model.indexOfItem('orders.id')).toBeGreaterThan(0)
  })

  it('does as the host says when the host changes its mind', () => {
    const model = new SidebarTreeModel(tables())
    const next = tables()
    next[0].expanded = false
    model.setGroups(next)
    expect(model.rows[0].expanded).toBe(false)
  })

  it('offers to open an item whose children are still to be loaded', () => {
    const model = new SidebarTreeModel([{ id: 'g', label: 'G', items: [{ id: 'a', label: 'a', children: [] }, { id: 'b', label: 'b' }] }])
    expect(model.rows.map(row => row.expandable)).toEqual([true, true, false])
  })

  it('filters by substring and opens what has a match', () => {
    const model = new SidebarTreeModel(tables())
    model.setFilter('ORDER')
    expect(labels(model.rows)).toEqual(['Tables', '  orders', '    order_total', 'Views', '  open_orders'])
    expect(model.matchCount).toBe(3)
    expect(model.rows[4].matches).toEqual([[5, 10]])
    // The group that was closed is opened by a match, and closed again after.
    model.setFilter('job')
    expect(labels(model.rows)).toEqual(['Framework', '  jobs'])
    model.setFilter('')
    expect(model.rows[model.indexOfGroup('framework')].expanded).toBe(false)
  })

  it('finds nothing without falling over', () => {
    const model = new SidebarTreeModel(tables())
    model.setFilter('zzz')
    expect(model.rows).toEqual([])
    expect(model.matchCount).toBe(0)
    expect(model.range(0, 500, 8)).toEqual({ start: 0, end: 0 })
    expect(sidebarTreeKey(model.rows, 0, 'ArrowDown')).toBeNull()
  })

  it('opens the way to an item', () => {
    const model = new SidebarTreeModel(tables())
    expect(model.revealItem('orders.total')).toBe(true)
    expect(model.revealItem('jobs')).toBe(true)
    expect(model.revealItem('nowhere')).toBe(false)
  })

  it('draws only what is in view of a very long list', () => {
    const items = Array.from({ length: 5000 }, (_, index) => ({ id: `t${index}`, label: `table_${index}` }))
    const model = new SidebarTreeModel([{ id: 'g', label: 'Tables', items }])
    const range = model.range(77_500, 78_100, 8)
    expect(range.end - range.start).toBeLessThan(40)
    const inView = model.rows.findIndex(row => row.top + 31 > 77_500)
    expect(inView).toBeGreaterThanOrEqual(range.start)
    expect(inView).toBeLessThan(range.end)
  })

  it('takes what is not a list for an empty one', () => {
    expect(new SidebarTreeModel(null).rows).toEqual([])
    expect(new SidebarTreeModel([null, { id: 'g', label: 'G' }] as never).rows).toHaveLength(1)
  })
})

describe('moving through a tree', () => {
  const model = new SidebarTreeModel(tables())
  const at = (id: string): number => model.indexOfItem(id)

  it('goes up, down and to the ends', () => {
    expect(sidebarTreeKey(model.rows, 0, 'ArrowDown')).toEqual({ type: 'move', index: 1 })
    expect(sidebarTreeKey(model.rows, 0, 'ArrowUp')).toEqual({ type: 'move', index: 0 })
    expect(sidebarTreeKey(model.rows, 3, 'Home')).toEqual({ type: 'move', index: 0 })
    expect(sidebarTreeKey(model.rows, 3, 'End')).toEqual({ type: 'move', index: model.rows.length - 1 })
    expect(sidebarTreeKey(model.rows, 1, 'PageDown', 3)).toEqual({ type: 'move', index: 4 })
  })

  it('opens, enters, leaves and closes with left and right', () => {
    expect(sidebarTreeKey(model.rows, at('orders'), 'ArrowRight')).toEqual({ type: 'expand' })
    expect(sidebarTreeKey(model.rows, 0, 'ArrowRight')).toEqual({ type: 'move', index: 1 })
    expect(sidebarTreeKey(model.rows, at('orders'), 'ArrowLeft')).toEqual({ type: 'move', index: 0 })
    expect(sidebarTreeKey(model.rows, 0, 'ArrowLeft')).toEqual({ type: 'collapse' })
    expect(sidebarTreeKey(model.rows, at('products'), 'ArrowRight')).toBeNull()
  })

  it('jumps to a row by its first letters', () => {
    expect(sidebarTreeTypeAhead(model.rows, 0, 'pro')).toBe(at('products'))
    // One letter over and over goes round.
    expect(sidebarTreeTypeAhead(model.rows, at('orders'), 'o')).toBe(at('open_orders'))
    expect(sidebarTreeTypeAhead(model.rows, at('open_orders'), 'oo')).toBe(at('orders'))
    expect(sidebarTreeTypeAhead(model.rows, 0, 'x')).toBe(-1)
  })
})

describe('document tabs', () => {
  const tabs: DocumentTab[] = [
    { id: 'p1', title: 'one', pinned: true },
    { id: 'p2', title: 'two', pinned: true },
    { id: 'a', title: 'a' },
    { id: 'b', title: 'b' },
    { id: 'c', title: 'c' },
  ]

  it('takes each id once', () => {
    expect(cleanTabs([{ id: 'a', title: 'a' }, { id: 'a', title: 'again' }, null, { title: 'none' }] as never).map(tab => tab.title)).toEqual(['a'])
    expect(cleanTabs(undefined)).toEqual([])
  })

  it('keeps pinned tabs among themselves', () => {
    expect(tabDropRange(tabs, 0)).toEqual({ first: 0, last: 1 })
    expect(tabDropRange(tabs, 3)).toEqual({ first: 2, last: 4 })
    expect(moveTab(tabs, 4, 0)).toEqual({ ids: ['p1', 'p2', 'c', 'a', 'b'], to: 2 })
    expect(moveTab(tabs, 0, 9)).toEqual({ ids: ['p2', 'p1', 'a', 'b', 'c'], to: 1 })
    expect(moveTab(tabs, 9, 0).ids).toEqual(['p1', 'p2', 'a', 'b', 'c'])
  })

  it('goes around with the arrow keys', () => {
    expect(tabForKey('ArrowLeft', 0, 5)).toBe(4)
    expect(tabForKey('ArrowRight', 4, 5)).toBe(0)
    expect(tabForKey('End', 1, 5)).toBe(4)
    expect(tabForKey('Tab', 1, 5)).toBe(-1)
    expect(tabForKey('Home', 0, 0)).toBe(-1)
  })

  it('knows which tabs are out of view and where a dragged one lands', () => {
    const boxes = [0, 100, 200, 300, 400].map(left => ({ left, width: 98 }))
    expect(hiddenTabs(boxes, 100, 300)).toEqual([0, 4])
    expect(hiddenTabs(boxes, 0, 500)).toEqual([])
    const range = { first: 0, last: 4 }
    expect(dropIndex(boxes, 1, 40, range)).toBe(1)
    expect(dropIndex(boxes, 1, 60, range)).toBe(2)
    expect(dropIndex(boxes, 1, -60, range)).toBe(0)
    expect(dropIndex(boxes, 1, 900, { first: 0, last: 3 })).toBe(3)
  })
})

describe('ranking', () => {
  const best = (query: string, names: string[]): string[] => rankItems(query, names).map(found => found.item)

  it('needs every letter, in order', () => {
    expect(rankText('ordit', 'order_items')).not.toBeNull()
    expect(rankText('tidro', 'order_items')).toBeNull()
    expect(rankText('orders2', 'orders')).toBeNull()
  })

  it('says where the letters are', () => {
    expect(rankText('ordit', 'order_items')?.matches).toEqual([[0, 3], [6, 8]])
    expect(rankText('order items', 'order_items')?.matches).toEqual([[0, 5], [6, 11]])
    // Not the first `i` it comes to: the one that starts a word.
    expect(rankText('ci', 'club_id_index_item')?.matches[0]).toEqual([0, 1])
  })

  it('prefers the start of a word, after a separator or at a capital', () => {
    expect(rankText('oi', 'orderItems')?.matches).toEqual([[0, 1], [5, 6]])
    expect(rankText('hs', 'HTTPServer')?.matches).toEqual([[0, 1], [4, 5]])
    expect(best('oi', ['going', 'order_items'])).toEqual(['order_items', 'going'])
    expect(best('uid', ['fluid', 'user_id'])[0]).toBe('user_id')
  })

  it('puts the whole name first, and then the shorter one', () => {
    expect(best('orders', ['open_orders', 'orders_archive', 'orders'])).toEqual(['orders', 'orders_archive', 'open_orders'])
    expect(best('prod', ['production_line', 'products'])).toEqual(['products', 'production_line'])
  })

  it('returns everything as it came for an empty query, up to the limit', () => {
    expect(best('  ', ['b', 'a'])).toEqual(['b', 'a'])
    expect(rankItems('', ['a', 'b', 'c'], { limit: 2 })).toHaveLength(2)
    expect(rankItems('a', ['a1', 'a2', 'a3'], { limit: 2 })).toHaveLength(2)
  })

  it('ranks anything there is a text for', () => {
    expect(rankItems('ord', [{ name: 'users' }, { name: 'orders' }], { text: item => item.name })[0].item.name).toBe('orders')
  })

  it('gets through 20,000 names while a key is still down', () => {
    const names = Array.from({ length: 20_000 }, (_, index) => `schema_${index % 97}_customer_order_item_${index}`)
    const start = performance.now()
    expect(rankItems('custordit', names, { limit: 50 })).toHaveLength(50)
    expect(performance.now() - start).toBeLessThan(2000)
  })
})

describe('QuickPaletteModel', () => {
  const group = (id: string, names: string[]): QuickPaletteGroup => ({ id, label: id, items: names.map(name => ({ id: name, label: name })) })

  it('drops results for a query that is gone', () => {
    const model = new QuickPaletteModel()
    model.reset('or')
    model.setQuery('ord')
    expect(model.setResults([group('t', ['oracle'])], { query: 'or' })).toBe(false)
    expect(model.rows).toEqual([])
    expect(model.setResults([group('t', ['orders'])], { query: 'ord' })).toBe(true)
    expect(model.rows.map(row => row.item.id)).toEqual(['orders'])
  })

  it('keeps the last results up while the next are on their way', () => {
    const model = new QuickPaletteModel()
    model.reset('or')
    model.setResults([group('t', ['orders', 'oracle'])], { query: 'or' })
    expect(model.activeIsCurrent).toBe(true)
    model.setQuery('ora')
    expect(model.rows).toHaveLength(2)
    // Enter now would pick a row the new letters were meant to change.
    expect(model.activeIsCurrent).toBe(false)
    model.move('ArrowDown')
    expect(model.activeIsCurrent).toBe(true)
  })

  it('keeps the row that was chosen when results are replaced', () => {
    const model = new QuickPaletteModel()
    model.reset('o')
    model.setResults([group('t', ['a', 'b', 'c'])])
    model.move('ArrowDown')
    model.setResults([group('new', ['z']), group('t', ['x', 'a', 'b'])])
    expect(model.activeRow?.item.id).toBe('b')
    model.setResults([group('t', ['x'])])
    expect(model.active).toBe(0)
  })

  it('goes to the best row when none was chosen', () => {
    const model = new QuickPaletteModel()
    model.reset('o')
    model.setResults([group('t', ['a'])])
    model.setResults([group('first', ['z']), group('t', ['a'])])
    expect(model.activeRow?.item.id).toBe('z')
  })

  it('ranks its own list and puts it before the host\'s results', () => {
    const model = new QuickPaletteModel(2)
    model.setItems([group('commands', ['Refresh', 'New query', 'New window', 'New tab'])])
    model.reset('new')
    model.setResults([group('t', ['news'])], { query: 'new' })
    expect(model.rows.map(row => row.item.id)).toEqual(['New tab', 'New query', 'news'])
    expect(model.rows[0].item.matches).toEqual([[0, 3]])
  })

  it('moves around the ends', () => {
    const model = new QuickPaletteModel()
    model.reset()
    model.setResults([group('t', ['a', 'b', 'c'])])
    model.move('ArrowUp')
    expect(model.active).toBe(2)
    model.move('ArrowDown')
    expect(model.active).toBe(0)
    model.move('End')
    expect(model.active).toBe(2)
    model.move('Home')
    expect(model.active).toBe(0)
    expect(model.move('x')).toBe(false)
  })
})

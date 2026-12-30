/**
 * The parts of the grid model a host leans on when it holds only some of the
 * rows: a sort and a filter done elsewhere, rows that arrive in pages, columns
 * a user arranges, rectangles of cells, and cells that are more than a value.
 */
import { describe, expect, it } from 'bun:test'
import { GridModel, MASK_TEXT, plainText } from '../../src/ui/data-grid/core'

interface Row { id: number, name: string, city: string | null }

const people = (): Row[] => [
  { id: 1, name: 'Cy', city: 'Oslo' },
  { id: 2, name: 'Ada', city: null },
  { id: 3, name: 'Bob', city: 'Lima' },
]
const more: Row[] = [{ id: 4, name: 'Abe', city: 'Oslo' }, { id: 5, name: 'Zed', city: 'Rome' }]
const ids = (model: GridModel<Row>): number[] => model.viewRows().map(row => row.id)
const keys = (model: GridModel<any>): string[] => model.columns.map(column => column.key)

describe('a sort and a filter done by the host', () => {
  it('keeps the marks and leaves the rows as given', () => {
    const model = new GridModel(people(), null, { manual: true })

    expect(model.toggleSort('name')).toEqual([{ key: 'name', direction: 'asc' }])
    expect(model.sortOf('name')).toEqual({ direction: 'asc', priority: 1 })
    expect(ids(model)).toEqual([1, 2, 3])
    model.setSort([{ key: 'id', direction: 'desc' }])
    expect(ids(model)).toEqual([1, 2, 3])
    expect(model.setFilter('oslo')).toBe(3)
    expect(model.filter).toBe('oslo')
    expect(ids(model)).toEqual([1, 2, 3])
    model.setRows(more)
    expect(ids(model)).toEqual([4, 5])
    expect(model.sortOf('id')!.direction).toBe('desc')
  })

  it('takes a sort before there are rows to sort', () => {
    const model = new GridModel<Row>([], null, { manual: true })
    model.setSort([{ key: 'name', direction: 'desc' }])
    model.setRows(people())
    expect(model.sortOf('name')!.direction).toBe('desc')
  })

  it('keeps the widths and the order while the columns stay the same, and not for another table', () => {
    const model = new GridModel<any>(people(), null, { manual: true })
    const fitted = model.columns[2].width
    model.resizeColumn(1, 300)
    model.setRows([{ id: 9, name: 'A much longer name than any before it, by far', city: 'A city with a very long name' }])
    expect(model.columns.map(column => column.width).slice(1)).toEqual([300, fitted])

    model.setRows([{ total: 1, id: 2 }])
    expect(keys(model)).toEqual(['total', 'id'])
  })

  it('fits a described column to the first rows, though it was sized before there were any', () => {
    const model = new GridModel<any>([], [{ key: 'name' }], { manual: true })
    const empty = model.columns[0].width
    model.setRows([{ name: 'Something rather wide' }])
    expect(model.columns[0].width).toBeGreaterThan(empty)
  })
})

describe('adding rows', () => {
  it('adds them at the end, and leaves the given list alone', () => {
    const given = people()
    const model = new GridModel(given)
    model.select(1)
    const columns = model.columns

    expect(model.appendRows(more)).toBe(false)
    expect(ids(model)).toEqual([1, 2, 3, 4, 5])
    expect(given).toHaveLength(3)
    expect(model.columns).toBe(columns)
    expect(model.selectedIndices()).toEqual([1])
    model.select(3, 'range')
    expect(model.selectedIndices()).toEqual([1, 2, 3])
  })

  it('does not look for new columns', () => {
    const model = new GridModel<any>([{ a: 1 }])
    model.appendRows([{ a: 'x', b: 2 }])
    expect(model.columns.map(column => [column.key, column.type])).toEqual([['a', 'number']])
  })

  it('works the columns out when there was nothing before', () => {
    const model = new GridModel<any>([])
    model.appendRows([{ a: 1 }])
    expect(keys(model)).toEqual(['a'])
    expect(model.count).toBe(1)
  })

  it('puts them through the filter, before and after the text is searched', () => {
    const model = new GridModel(people())
    model.setFilter('oslo')
    model.appendRows(more)
    expect(ids(model)).toEqual([1, 4])
    model.setFilter('')
    expect(ids(model)).toEqual([1, 2, 3, 4, 5])
    model.setFilter('rome')
    expect(ids(model)).toEqual([5])
  })

  it('sorts them in among the others when the grid does the sorting', () => {
    const model = new GridModel(people())
    model.setSort([{ key: 'name', direction: 'asc' }])
    model.select(1)

    expect(model.appendRows(more)).toBe(true)
    expect(model.viewRows().map(row => row.name)).toEqual(['Abe', 'Ada', 'Bob', 'Cy', 'Zed'])
    expect(model.selectedRows().map(row => row.name)).toEqual(['Bob'])
    model.setSort([])
    expect(ids(model)).toEqual([1, 2, 3, 4, 5])
  })

  it('costs what is added, not what is there', () => {
    const page = Array.from({ length: 500 }, (_, index) => ({ id: index }))
    const model = new GridModel(Array.from({ length: 1_000_000 }, (_, index) => ({ id: index })))
    model.appendRows(page)
    const start = performance.now()
    for (let index = 0; index < 400; index++)
      model.appendRows(page)
    const elapsed = performance.now() - start

    expect(model.count).toBe(1_200_500)
    expect(model.view[model.count - 1]).toBe(1_200_499)
    // 400 pages after a million rows. Copying the list each time would take seconds.
    expect(elapsed).toBeLessThan(500)
  })
})

describe('arranging the columns', () => {
  const wide = (): GridModel<any> => new GridModel<any>([{ a: 1, b: 2, c: 3, d: 4 }], ['a', 'b', 'c', 'd'].map(key => ({ key, width: 100 })))

  it('moves a column and stops at the ends', () => {
    const model = wide()
    expect(model.moveColumn(0, 2)).toBe(2)
    expect(keys(model)).toEqual(['b', 'c', 'a', 'd'])
    expect(model.moveColumn(3, 0)).toBe(0)
    expect(keys(model)).toEqual(['d', 'b', 'c', 'a'])
    expect(model.moveColumn(0, -5)).toBe(0)
    expect(model.moveColumn(9, 0)).toBe(-1)
    expect(model.offsetOf(2)).toBe(200)
  })

  it('draws the pinned columns first, and lets one go back to its place', () => {
    const model = wide()
    expect(model.pinColumn('c')).toBe(true)
    expect(model.pinColumn('c')).toBe(false)
    expect(keys(model)).toEqual(['c', 'a', 'b', 'd'])
    expect([model.pinnedCount, model.pinnedWidth]).toEqual([1, 100])
    expect(model.columnState().map(column => column.key)).toEqual(['a', 'b', 'c', 'd'])
    model.pinColumn('c', false)
    expect(keys(model)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('moves a pinned column among the pinned, and the others among the others', () => {
    const model = wide()
    model.pinColumn('a')
    model.pinColumn('b')
    expect(model.moveColumn(0, 3)).toBe(1)
    expect(keys(model)).toEqual(['b', 'a', 'c', 'd'])
    expect(model.moveColumn(3, 0)).toBe(2)
    expect(keys(model)).toEqual(['b', 'a', 'd', 'c'])
  })

  it('looks for the columns on screen beside the pinned ones', () => {
    const model = wide()
    model.pinColumn('a')
    expect(model.columnRange(0, 200)).toEqual({ start: 1, end: 3 })
    expect(model.columnRange(100, 200)).toEqual({ start: 2, end: 4 })
    expect(model.columnRange(0, 50)).toEqual({ start: 1, end: 2 })
    for (const key of ['b', 'c', 'd']) model.pinColumn(key)
    expect(model.columnRange(0, 200)).toEqual({ start: 4, end: 4 })
  })

  it('leaves a hidden column out of what is shown, searched and exported', () => {
    const model = new GridModel(people(), [{ key: 'id' }, { key: 'name', hidden: true }, { key: 'city' }])
    expect(keys(model)).toEqual(['id', 'city'])
    expect(model.toCsv().split('\r\n')[0]).toBe('id,city')
    model.setFilter('bob')
    expect(model.count).toBe(0)
    model.hideColumn('name', false)
    expect(ids(model)).toEqual([3])
    expect(keys(model)).toEqual(['id', 'name', 'city'])
  })

  it('restores a state, with the columns it does not name after the ones it does', () => {
    const model = wide()
    model.setColumnState([{ key: 'd', width: 150, pinned: true }, { key: 'gone' }, { key: 'b', hidden: true }])
    expect(model.columnState()).toEqual([
      { key: 'd', width: 150, pinned: true, hidden: false },
      { key: 'b', width: 100, pinned: false, hidden: true },
      { key: 'a', width: 100, pinned: false, hidden: false },
      { key: 'c', width: 100, pinned: false, hidden: false },
    ])
    expect(keys(model)).toEqual(['d', 'a', 'c'])
    const saved = model.columnState()
    model.setColumnState(null)
    expect(keys(model)).toEqual(['a', 'b', 'c', 'd'])
    expect(model.columns[3].width).toBe(100)
    model.setColumnState(saved)
    expect(model.columnState()).toEqual(saved)
  })

  it('keeps an arrangement through new rows, waits for columns that are not there yet, and drops it with new columns', () => {
    const model = new GridModel<any>([])
    model.setColumnState([{ key: 'b', width: 222 }, { key: 'a' }])
    model.setRows([{ a: 1, b: 2 }])
    expect(keys(model)).toEqual(['b', 'a'])
    expect(model.columns[0].width).toBe(222)
    model.setRows([{ a: 3, b: 4, c: 5 }])
    expect(keys(model)).toEqual(['b', 'a', 'c'])
    expect(model.columns[0].width).toBe(222)
    model.setColumns([{ key: 'a' }, { key: 'b' }])
    expect(keys(model)).toEqual(['a', 'b'])
  })

  it('does not take a plain resize for an arrangement', () => {
    const model = new GridModel(people())
    const before = model.columns[1].width
    model.resizeColumn(1, 400)
    model.setRows(people())
    expect(model.columns[1].width).toBe(before)
  })
})

describe('rectangles of cells', () => {
  it('gives the corners, the size and the columns, whichever way it was drawn', () => {
    const model = new GridModel(people())
    expect(model.rangeBetween({ row: 2, column: 1 }, { row: 1, column: 0 })).toEqual({ from: { row: 1, column: 0 }, to: { row: 2, column: 1 }, rows: 2, columns: 2, keys: ['id', 'name'] })
    expect(model.rangeBetween({ row: 0, column: 0 }, { row: 99, column: 99 })!.rows).toBe(3)
    expect(new GridModel([]).rangeBetween({ row: 0, column: 0 }, { row: 0, column: 0 })).toBeNull()
  })

  it('writes tabs between columns and one cell bare', () => {
    const at = new Date(Date.UTC(2024, 0, 2))
    const model = new GridModel<any>([
      { a: 'say "hi"', b: 'two\nlines', c: null },
      { a: '"quoted"', b: 1.5, c: at },
    ], [{ key: 'a', label: 'First' }, { key: 'b' }, { key: 'c' }])
    const all = model.rangeBetween({ row: 0, column: 0 }, { row: 1, column: 2 })!
    const one = model.rangeBetween({ row: 0, column: 1 }, { row: 0, column: 1 })!

    expect(model.rangeText(all)).toBe('say "hi"\t"two\nlines"\t\n"""quoted"""\t1.5\t2024-01-02T00:00:00.000Z')
    expect(model.rangeText(all, true).split('\n')[0]).toBe('First\tb\tc')
    expect(model.rangeText(one)).toBe('two\nlines')
    expect(model.rangeText(one, true)).toBe('b\n"two\nlines"')
    expect(plainText({ k: 1 })).toBe('{"k":1}')
  })
})

describe('cells that are more than a value', () => {
  const secret = 'hunter2'
  const make = (): GridModel<any> => new GridModel<any>(
    [{ id: 1, password: secret, blob: new Uint8Array([1, 2]), note: '' }],
    null,
    {
      nullLabel: 'NULL',
      cellMeta: (_row, column) => column.key === 'password'
        ? { kind: 'masked' }
        : column.key === 'blob' ? { kind: 'binary', title: '2 bytes' } : column.key === 'note' ? { kind: 'empty' } : undefined,
    },
  )

  it('never lets a masked value out', () => {
    const model = make()
    const all = model.rangeBetween({ row: 0, column: 0 }, { row: 0, column: 3 })!
    for (const text of [model.toCsv(), model.toJson(), model.rangeText(all), model.rangeText({ ...all, from: { row: 0, column: 1 }, columns: 1, to: { row: 0, column: 1 } })])
      expect(text).not.toContain(secret)
    expect(model.rangeText(all)).toBe(`1\t${MASK_TEXT}\t2 bytes\t`)
    // A filter that finds it would tell what it is, one letter at a time.
    expect(model.setFilter('hunter')).toBe(0)
    model.setCellMeta(null)
    expect(model.count).toBe(1)
  })

  it('shows the label for null, the title for binary data and a word for an empty text', () => {
    const model = make()
    const column = model.columns[0]
    expect(model.cellText(null, column)).toBe('NULL')
    expect(model.cellText(undefined, column)).toBe('undefined')
    expect(model.cellText('x', column, { kind: 'binary', title: '9 bytes' })).toBe('9 bytes')
    expect(model.cellText('', column, { kind: 'empty' })).toBe('empty')
    expect(model.cellText('x', column, { kind: 'link', title: 'tip' })).toBe('x')
    expect(new GridModel([]).cellText(null, column)).toBe('null')
  })

  it('gives a masked column the same width whatever it holds', () => {
    const width = (password: string): number => new GridModel<any>([{ password }], [{ key: 'password', minWidth: 1 }], { cellMeta: () => ({ kind: 'masked' }) }).columns[0].width
    expect(width('x'.repeat(40))).toBe(width('x'))
  })
})

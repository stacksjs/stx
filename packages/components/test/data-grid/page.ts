/** What the browser tests of the data grid share. */
import { EVENTS } from '../support/browser-page'

/** What a script in the page needs to look at a grid and to work it. */
const HELPERS = `
  ${EVENTS}
  const grid = id => document.getElementById(id)
  const root = id => grid(id).closest('[data-stx-data-grid]')
  const api = id => grid(id).closest('[data-stx-scope]').__stx_exposed
  const view = id => api(id).grid()
  const body = id => root(id).querySelector('[data-dg="body"]')
  const shown = id => Array.from(body(id).children).filter(r => r.style.display !== 'none').sort((a, b) => a.__dgRow - b.__dgRow)
  const texts = (id, column) => shown(id).map(r => { const c = Array.from(r.children).find(c => c.__dgColumn === column); return c ? c.textContent : null })
  const cell = (id, row, column) => document.getElementById(id + '-r' + row + '-c' + column)
  const head = (id, column) => document.getElementById(id + '-h-c' + column)
  const heads = id => Array.from(root(id).querySelectorAll('.stx-dg-head'))
  const status = id => root(id).querySelector('[data-dg="status"]').textContent
  const active = id => grid(id).getAttribute('aria-activedescendant')
  const layout = id => body(id).lastElementChild && body(id).lastElementChild.getBoundingClientRect().top
  const timed = work => { const t = performance.now(); work(); return performance.now() - t }
  const stats = list => { const s = list.slice().sort((a, b) => a - b); const at = q => s[Math.min(s.length - 1, Math.floor(s.length * q))]; return { median: +at(0.5).toFixed(2), p95: +at(0.95).toFixed(2), max: +s[s.length - 1].toFixed(2) } }
  const wait = ms => new Promise(done => setTimeout(done, ms))
`

/** A function body with those helpers in reach. */
export const on = (body: string): string => `${HELPERS}\n${body}`

/** A hundred thousand rows of twelve columns, the same ones every run. */
export const MAKE_ROWS = `
  const makeRows = (count) => {
    let seed = 42
    const next = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296
    const first = ['Ada', 'Grace', 'Linus', 'Margaret', 'Dennis', 'Barbara', 'Ken', 'Radia', 'Alan', 'Edsger', 'Hedy', 'Tim']
    const last = ['Lovelace', 'Hopper', 'Torvalds', 'Hamilton', 'Ritchie', 'Liskov', 'Thompson', 'Perlman', 'Turing', 'Dijkstra', 'Lamarr', 'Berners-Lee']
    const cities = ['Berlin', 'Lisbon', 'Osaka', 'Lagos', 'Lima', 'Oslo', 'Perth', 'Quito', 'Hanoi', 'Turin']
    const rows = new Array(count)
    for (let i = 0; i < count; i++) {
      const f = first[Math.floor(next() * first.length)], l = last[Math.floor(next() * last.length)]
      rows[i] = {
        id: i + 1,
        name: f + ' ' + l,
        email: (f + '.' + l + i + '@example.com').toLowerCase(),
        age: 18 + Math.floor(next() * 60),
        score: Math.round(next() * 1e6) / 100,
        active: next() > 0.5,
        created: new Date(1600000000000 + Math.floor(next() * 1e11)).toISOString(),
        city: cities[Math.floor(next() * cities.length)],
        balance: Math.round((next() - 0.3) * 1e7) / 100,
        visits: next() > 0.1 ? Math.floor(next() * 5000) : null,
        tags: i % 7 === 0 ? ['vip', 'beta'] : ['user'],
        note: 'note ' + (i % 1000) + ' ' + l,
      }
    }
    return rows
  }
`

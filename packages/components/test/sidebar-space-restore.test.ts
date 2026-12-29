import { expect, test } from 'bun:test'
import { openBrowserPage } from './support/browser-page'

async function afterReload(restore: string) {
  const page = await openBrowserPage({
    name: `space-restore-${restore}`,
    body: `<Sidebar placement="static" spacePersistKey="restore-${restore}" :spaceRestore="${restore}" space="work"
      :spaces="[{ id: 'home', label: 'Home', sections: [] }, { id: 'work', label: 'Work', sections: [] }]" />`,
    ready: `document.querySelector('[data-space-target="work"]')?.dataset.spaceCurrent === 'true'`,
  })
  const open = (id: string) => `document.querySelector('[data-space-target="${id}"]')?.dataset.spaceCurrent === 'true'`
  try {
    await page.run(`document.querySelector('[data-space-target="home"]').click()`)
    expect(await page.until(open('home'))).toBe(true)
    expect(await page.run(`return localStorage.getItem('restore-${restore}')`)).toBe('home')
    // The page asks for "work" again.
    await page.run('window.beforeReload = true')
    await page.reload()
    expect(await page.until(`window.beforeReload === undefined && document.documentElement?.dataset.stxReady !== 'false' && localStorage.getItem('restore-${restore}') === '${restore === 'true' ? 'home' : 'work'}' && ${open(restore === 'true' ? 'home' : 'work')}`)).toBe(true)
    expect(await page.errors()).toEqual([])
  }
  finally { page.close() }
}

test('a sidebar resumes the space it was left on', () => afterReload('true'), 30_000)
test('a page that names its space opens that one', () => afterReload('false'), 30_000)

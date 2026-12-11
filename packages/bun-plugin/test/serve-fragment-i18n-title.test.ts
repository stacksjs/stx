import { afterAll, beforeAll, expect, test } from 'bun:test'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { createTempDir } from '../../stx/src/temp-dir'
import { freePort } from '../../stx/test-utils/test-port'

const port = freePort()
const base = `http://127.0.0.1:${port}`
const serveSource = path.join(import.meta.dir, '../src/serve.ts')
const standaloneHtml = '<!doctype html>\n<html lang="en"><head><title>Offline</title></head><body><main>Retry</main></body></html>\n'
let directory: string
let child: ReturnType<typeof Bun.spawn> | undefined
let output: Promise<string> | undefined
let errors: Promise<string> | undefined

beforeAll(async () => {
  directory = createTempDir('stx-fragment-title-i18n-')
  await Bun.write(path.join(directory, 'public/offline/browser.html'), standaloneHtml)
  await Bun.write(path.join(directory, 'views/page.stx'), `<!DOCTYPE html>
<html><head><title>{t:page.title} | 100% &amp; &amp;lt;</title></head>
<body><main><h1>{t:page.title}</h1></main></body></html>`)
  await Bun.write(path.join(directory, 'views/literal.stx'), `<!DOCTYPE html>
<html><head><title>Literal &amp;lt; 100%</title></head><body><main>Literal</main></body></html>`)
  await Bun.write(path.join(directory, 'views/request-locale.stx'), `<script server>
const chosen = locale
const scope = __stxServeContext.locale
const translation = t('probe.title')
const region = useRoute().query.region
</script>
<main data-locale="{{ chosen }}" data-scope="{{ scope }}" data-region="{{ region }}">{{ translation }}</main>`)
  await Bun.write(path.join(directory, 'driver.ts'), `import { serve } from ${JSON.stringify(serveSource)}
const started = Promise.withResolvers()
const released = Promise.withResolvers()
globalThis.t = (_key, _values, locale) => ({ en: 'English', de: 'Deutsch', nl: 'Nederlands' })[locale]
await serve({ patterns: ['views'], port: ${port}, imageWarmup: false,
  onRequest: async (request) => {
    const url = new URL(request.url)
    if (url.pathname === '/fixture-started') {
      await started.promise
      return new Response('ready')
    }
    if (url.pathname === '/fixture-release') {
      released.resolve()
      return new Response('released')
    }
    if (url.searchParams.get('region') === 'wuppertal') {
      started.resolve()
      await released.promise
    }
  },
  i18n: { locales: ['en', 'de', 'nl'], defaultLocale: 'en', labels: {}, pickerSelector: '#lang-picker',
    translations: { en: { 'page.title': 'English & "quoted" <literal> 你好' }, de: { 'page.title': 'Deutsch & "zitiert" <literal> Grüß' } } }
})`)
  child = Bun.spawn([process.execPath, 'driver.ts'], { cwd: directory, stdout: 'pipe', stderr: 'pipe' })
  output = new Response(child.stdout).text()
  errors = new Response(child.stderr).text()
  const deadline = Date.now() + 30_000
  while (true) {
    try { await fetch(`${base}/not-a-page`); break }
    catch {
      if (Date.now() > deadline) throw new Error('Title regression server did not start')
      await Bun.sleep(50)
    }
  }
}, 35_000)

afterAll(async () => {
  child?.kill()
  if (child) await child.exited
  await output
  await errors
  if (directory) await rm(directory, { recursive: true, force: true })
})

test('serves a public HTML file without applying page localization', async () => {
  const response = await fetch(`${base}/offline/browser.html`)
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toStartWith('text/html')
  expect(await response.text()).toBe(standaloneHtml)
})

for (const [route, expected] of [
  ['/page', 'English & "quoted" <literal> 你好 | 100% & &lt;'],
  ['/de/page', 'Deutsch & "zitiert" <literal> Grüß | 100% & &lt;'],
  ['/nl/page', 'English & "quoted" <literal> 你好 | 100% & &lt;'],
  ['/literal', 'Literal &lt; 100%'],
]) {
  test(`fragment title uses the destination locale and preserves text: ${route}`, async () => {
    const full = await fetch(`${base}${route}`)
    expect(full.status).toBe(200)
    const html = await full.text()
    expect(html).not.toContain('{t:page.title}')
    const fragment = await fetch(`${base}${route}`, { headers: { 'X-STX-Router': 'true' } })
    expect(fragment.status).toBe(200)
    expect(fragment.headers.get('X-STX-Fragment')).toBe('true')
    const title = fragment.headers.get('X-STX-Title')
    expect(title).not.toBeNull()
    expect(decodeURIComponent(title!)).toBe(expected)
    expect(await fragment.text()).not.toContain('{t:page.title}')
  })
}

test('overlapping locale renders keep their script translation and route query', async () => {
  const german = fetch(`${base}/de/request-locale?region=wuppertal`)
  await fetch(`${base}/fixture-started`)
  try {
    const dutch = await fetch(`${base}/nl/request-locale?region=gescher`)
    expect((await dutch.text()).match(/<main[^>]*>[^<]*/)?.[0]).toContain('data-locale="nl" data-scope="nl" data-region="gescher">Nederlands')
  }
  finally {
    await fetch(`${base}/fixture-release`)
  }
  expect((await (await german).text()).match(/<main[^>]*>[^<]*/)?.[0]).toContain('data-locale="de" data-scope="de" data-region="wuppertal">Deutsch')
})

// A /de/ page has to say it is German before any script runs: screen readers
// pick their voice from <html lang> (WCAG 3.1.1) and crawlers index by it.
for (const [route, lang] of [['/page', 'en'], ['/de/page', 'de'], ['/nl/page', 'nl']]) {
  test(`full page is served with <html lang="${lang}">: ${route}`, async () => {
    const html = await (await fetch(`${base}${route}`)).text()
    expect(html.match(/<html\b[^>]*>/)?.[0]).toContain(`lang="${lang}"`)
  })
}

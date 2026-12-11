import { expect, test } from 'bun:test'
import { Window } from 'very-happy-dom'
import { buildLangPickerScript } from '../src/site-builder/i18n'

const i18n = {
  locales: ['en', 'de', 'nl'],
  defaultLocale: 'en',
  labels: { en: 'English', de: 'Deutsch', nl: 'Nederlands' },
  translations: {},
  pickerSelector: '#lang-picker',
}

function pickLocale(href: string, locale: string, spa: boolean) {
  const browser = new Window()
  browser.document.body.innerHTML = `<nav id="lang-picker"><button data-lang="${locale}"><span>Choose language</span></button></nav>`
  const location = new URL(href, 'https://example.test')
  const destinations: string[] = []
  const navigate = (destination: string) => { destinations.push(destination) }
  const window = Object.assign(new EventTarget(), { __stxRouter: spa ? { navigate } : undefined })
  const html = buildLangPickerScript(i18n, 'de')
  const script = html.slice(html.indexOf('>') + 1, html.lastIndexOf('</script>'))

  // eslint-disable-next-line no-new-func
  new Function('window', 'document', 'location', script)(
    window,
    browser.document,
    { pathname: location.pathname, search: location.search, hash: location.hash, assign: navigate },
  )
  browser.document.querySelector('button span')!.dispatchEvent(new browser.MouseEvent('click', { bubbles: true, cancelable: true }))
  return destinations
}

test('the SPA locale switch preserves filters, repeated parameters, and the fragment', () => {
  expect(pickLocale('/de/discover?region=wuppertal&q=Kartoffel%20Suppe&tag=one&tag=two#menu', 'nl', true))
    .toEqual(['/nl/discover?region=wuppertal&q=Kartoffel%20Suppe&tag=one&tag=two#menu'])
})

test('the document locale switch keeps the tracking code when returning to the default locale', () => {
  expect(pickLocale('/de/track?code=receipt-fixture#status', 'en', false))
    .toEqual(['/track?code=receipt-fixture#status'])
})

test('the picker still switches a plain path and leaves the selected locale alone', () => {
  expect(pickLocale('/de/kitchen', 'nl', true)).toEqual(['/nl/kitchen'])
  expect(pickLocale('/de/kitchen?business=restaurant#ready', 'de', true)).toEqual([])
})

import { deferredDocumentHeader, deferredFragmentHeader, deferredFragmentKey } from './fragment-protocol'

const fragmentPath = /^\/_stx-fragments\/[a-f0-9]{64}\.json$/
const pending = new WeakMap<HTMLElement, Promise<void>>()

/** Load and hydrate the compiled contents of a static fragment host once. */
export function loadStaticFragment(host: HTMLElement, signal?: AbortSignal): Promise<void> {
  const path = host.getAttribute('data-stx-fragment')
  if (!path)
    return Promise.resolve()

  const existing = pending.get(host)
  if (existing)
    return existing

  const load = mountStaticFragment(host, path, signal).finally(() => pending.delete(host))
  pending.set(host, load)
  return load
}

async function mountStaticFragment(host: HTMLElement, path: string, signal?: AbortSignal): Promise<void> {
  let url: string | URL = path
  const request: RequestInit = { signal, redirect: 'error', mode: 'same-origin' }
  if (path.startsWith('request:')) {
    const key = path.slice('request:'.length)
    const source = host.getAttribute('data-stx-fragment-source')
    if (!deferredFragmentKey.test(key) || !source)
      throw new Error('Invalid STX deferred fragment source')
    const page = host.ownerDocument.location
    url = new URL(source, page.href)
    if (url.origin !== page.origin)
      throw new Error('Invalid STX deferred fragment origin')
    request.headers = { [deferredFragmentHeader]: key }
    const owner = host.getAttribute('data-stx-fragment-document')
    if (owner) request.headers[deferredDocumentHeader] = owner
    request.cache = 'no-store'
  }
  else if (!fragmentPath.test(path)) {
    throw new Error('Invalid STX static fragment path')
  }

  const response = await fetch(url, request)
  if (!response.ok)
    throw new Error(`Could not load STX static fragment (HTTP ${response.status})`)
  const content: unknown = await response.json()
  if (!content || typeof content !== 'object' || !('html' in content) || typeof content.html !== 'string')
    throw new Error('Invalid STX static fragment response')

  signal?.throwIfAborted()
  if (!host.isConnected)
    throw new DOMException('The STX static fragment host was removed', 'AbortError')

  const runtime = (window as Window & { stx?: { hydrate?: (host: HTMLElement) => void | Promise<void> } }).stx
  if (!runtime?.hydrate)
    throw new Error('The STX runtime is unavailable')

  const template = host.ownerDocument.createElement('template')
  template.innerHTML = content.html
  const nonce = host.ownerDocument.querySelector<HTMLScriptElement>('script[nonce]')?.nonce
  if (nonce) {
    for (const style of template.content.querySelectorAll('style'))
      style.nonce = nonce
  }
  host.replaceChildren(template.content)
  await runtime.hydrate(host)
  signal?.throwIfAborted()
  host.removeAttribute('data-stx-fragment')
  host.removeAttribute('data-stx-fragment-source')
  host.removeAttribute('data-stx-fragment-document')
}

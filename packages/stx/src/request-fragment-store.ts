import { createHash, randomUUID } from 'node:crypto'
import { deferredDocumentHeader, deferredFragmentHeader } from './fragment-protocol'

const lifetime = 5 * 60_000
const capacity = 16 * 1024 * 1024
const maxDocuments = 128

interface DocumentFragments {
  scope: string
  fragments: ReadonlyMap<string, string>
  bytes: number
  expiresAt: number
}

export interface RequestFragmentStore {
  /** Keep a document's regions, under `id` when given. */
  remember(request: Request, url: URL, fragments: ReadonlyMap<string, string>, id?: string): string | undefined
  respond(request: Request, url: URL): Response | undefined
  clear(): void
}

/** Keep deferred content from a rendered document close to its original scope. */
export function createRequestFragmentStore(csrfCookie: string): RequestFragmentStore {
  const documents = new Map<string, DocumentFragments>()
  let bytes = 0

  function scopeFor(request: Request, url: URL): string {
    const cookies = request.headers.get('cookie')?.split(';').map(cookie => cookie.trim())
      .filter(cookie => !cookie.startsWith(`${csrfCookie}=`)) ?? []
    // The owning document may mint its first CSRF cookie. Session cookies and
    // authorization still bind the document to the browser that rendered it.
    return createHash('sha256').update(JSON.stringify([url.href, cookies, request.headers.get('authorization')])).digest('hex')
  }

  function remove(id: string, entry: DocumentFragments): void {
    documents.delete(id)
    bytes -= entry.bytes
  }

  return {
    remember(request: Request, url: URL, fragments: ReadonlyMap<string, string>, id: string = randomUUID()): string | undefined {
      const size = Array.from(fragments.values()).reduce((total, html) => total + html.length * 2, 0)
      if (!size || size > capacity) return undefined
      for (const [id, entry] of documents) {
        if (bytes + size <= capacity && documents.size < maxDocuments && entry.expiresAt > Date.now()) break
        remove(id, entry)
      }
      documents.set(id, { scope: scopeFor(request, url), fragments, bytes: size, expiresAt: Date.now() + lifetime })
      bytes += size
      return id
    },
    /** Call only after the owning route's policies have allowed the request. */
    respond(request: Request, url: URL): Response | undefined {
      if (request.method !== 'GET') return undefined
      const id = request.headers.get(deferredDocumentHeader)
      const key = request.headers.get(deferredFragmentHeader)
      if (!id || !key) return undefined
      const entry = documents.get(id)
      if (!entry) return undefined
      if (entry.expiresAt <= Date.now()) {
        remove(id, entry)
        return undefined
      }
      if (entry.scope !== scopeFor(request, url)) return undefined
      const html = entry.fragments.get(key)
      if (html === undefined) return undefined
      return Response.json({ html }, { headers: { 'Cache-Control': 'private, no-store' } })
    },
    clear(): void {
      documents.clear()
      bytes = 0
    },
  }
}

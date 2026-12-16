const NO_CACHE_DIRECTIVE_RE = /(?:^|,)\s*(?:no-store|no-cache)(?:\s*(?:=|,|$))/i

/** Application data caches can reuse only responses that need no HTTP validation. */
export function canReuseDataResponse(response: Response, request?: RequestInit): boolean {
  if (request?.cache === 'no-store') return false
  const responseCC = response.headers.get('Cache-Control')
  if (responseCC && NO_CACHE_DIRECTIVE_RE.test(responseCC)) return false
  const reqHeaders = request?.headers ? new Headers(request.headers) : null
  const reqCC = reqHeaders?.get('Cache-Control')
  if (reqCC && NO_CACHE_DIRECTIVE_RE.test(reqCC)) return false
  const vary = response.headers.get('Vary')
  if (!vary) return true
  // Some Vary fields are added by the browser and are invisible to a key
  // built from RequestInit. Reuse only when we control all the listed fields.
  for (const field of vary.split(',')) {
    const name = field.trim()
    if (name === '*' || (name && (!reqHeaders || !reqHeaders.has(name))))
      return false
  }
  return true
}

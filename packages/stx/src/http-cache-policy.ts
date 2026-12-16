/**
 * Application data caches can reuse only responses that need no HTTP validation.
 *
 * Keep this function self-contained with no module-scope references: the client
 * runtime embeds it via `canReuseDataResponse.toString()` in signals-kept-runtime.ts.
 */
export function canReuseDataResponse(response: Response, request?: RequestInit): boolean {
  if (request?.cache === 'no-store') return false
  const directive = /(?:^|,)\s*(?:no-store|no-cache)(?:\s*(?:=|,|$))/i
  const responseCC = response.headers.get('Cache-Control')
  if (responseCC && directive.test(responseCC)) return false
  const reqHeaders = request?.headers ? new Headers(request.headers) : null
  const reqCC = reqHeaders?.get('Cache-Control')
  if (reqCC && directive.test(reqCC)) return false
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

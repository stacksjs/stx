interface RouteDefinition {
  path: string
  name?: string
  params?: Record<string, unknown>
}

const routes = new Map<string, RouteDefinition>()
const ROUTE_PARAM_RE = /(\/?):(\w+)([?*])?/g
let appUrl: string = ''

export function setAppUrl(url: string): void {
  appUrl = url.endsWith('/') ? url.slice(0, -1) : url
}

export function defineRoute(name: string, routePath: string, params: Record<string, unknown> = {}): void {
  routes.set(name, { path: routePath, name, params })
}

export function defineRoutes(routeDefinitions: Record<string, string | RouteDefinition>): void {
  for (const name of Object.keys(routeDefinitions)) {
    const definition = routeDefinitions[name]!
    if (typeof definition === 'string') {
      routes.set(name, { path: definition, name })
    }
    else {
      routes.set(name, { ...definition, name })
    }
  }
}

export function route(
  name: string,
  params: Record<string, unknown> = {},
  absolute = false,
): string {
  const r = routes.get(name)

  if (!r) {
    console.warn(`Route [${name}] not defined.`)
    return '#undefined-route'
  }

  let routePath = r.path
  const hasDefaults = r.params !== undefined && Object.keys(r.params).length > 0
  const hasParams = Object.keys(params).length > 0

  if (!hasDefaults && !hasParams && !routePath.includes(':')) {
    const resolved = routePath || '/'
    return absolute && appUrl ? `${appUrl}${resolved}` : resolved
  }

  const mergedParams: Record<string, unknown> = hasDefaults
    ? { ...r.params, ...params }
    : { ...params }

  if (routePath.includes(':')) {
    ROUTE_PARAM_RE.lastIndex = 0
    routePath = routePath.replace(ROUTE_PARAM_RE, (_, leadingSlash: string, paramName: string, modifier?: string) => {
      const value = mergedParams[paramName]

      if (value === undefined) {
        if (modifier === '?') {
          return ''
        }
        console.warn(`Missing parameter [${paramName}] for route [${name}].`)
        return `${leadingSlash}:${paramName}${modifier || ''}`
      }

      delete mergedParams[paramName]

      if (modifier === '*') {
        const segments = Array.isArray(value)
          ? value.map(v => encodeURIComponent(String(v)))
          : String(value).split('/').map(s => encodeURIComponent(s))
        return `${leadingSlash}${segments.join('/')}`
      }

      return `${leadingSlash}${encodeURIComponent(String(value))}`
    })
  }

  if (!routePath) {
    routePath = '/'
  }

  let queryString = ''
  for (const key in mergedParams) {
    if (!Object.prototype.hasOwnProperty.call(mergedParams, key))
      continue
    const part = `${encodeURIComponent(key)}=${encodeURIComponent(String(mergedParams[key]))}`
    queryString = queryString ? `${queryString}&${part}` : part
  }
  if (queryString) {
    routePath += (routePath.includes('?') ? '&' : '?') + queryString
  }

  return absolute && appUrl ? `${appUrl}${routePath}` : routePath
}

export function resetRoutes(): void {
  routes.clear()
  appUrl = ''
}

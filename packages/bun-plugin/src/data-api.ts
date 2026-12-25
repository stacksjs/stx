import type { SQLQueryBindings } from 'bun:sqlite'
import nodePath from 'node:path'
import process from 'node:process'

/**
 * `POST /api/data/{table}`: insert one row into `database/stacks.sqlite`.
 *
 * The endpoint does not exist until an app passes this. It used to answer
 * everyone, for every table and column, so a stranger could add a `users` row
 * with a role of their choosing (GHSA-fjgc-6vc8-m269).
 */
export interface DataApiOptions {
  /**
   * The tables that accept rows, each with the columns a request may fill.
   * A table that is not listed is not served, and a column that is not listed
   * is ignored. Leave out whatever the request must not decide, such as a role,
   * a password or an owner.
   *
   * @example { posts: ['title', 'body'] }
   */
  tables: Record<string, string[]>
  /**
   * Whether this request may add a row to this table. Only `true` lets it
   * through. Runs before the body is read.
   */
  authorize: (req: Request, table: string) => boolean | Promise<boolean>
}

const PREFIX = '/api/data/'

function json(status: number, body: Record<string, unknown>): Response {
  // No CORS headers: a page on another origin has no business reading these.
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

/**
 * Answer a data API request, or return `null` when it is not one the app
 * opted in to, so that it reaches the routes and pages like any other path.
 */
export async function handleDataApiRequest(req: Request, path: string, options: DataApiOptions | undefined): Promise<Response | null> {
  if (!options || req.method !== 'POST' || !path.startsWith(PREFIX))
    return null

  const table = path.slice(PREFIX.length)
  if (!options.tables || !Object.hasOwn(options.tables, table))
    return null
  const allowedColumns = options.tables[table]

  // Browsers state where a request came from and a page cannot change it.
  // Other clients send nothing, and `authorize` decides about them.
  const site = req.headers.get('sec-fetch-site')
  if (site && site !== 'same-origin' && site !== 'none')
    return json(403, { error: 'Forbidden' })

  // A form or a text/plain fetch reaches another site without a preflight.
  const contentType = req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (contentType !== 'application/json')
    return json(415, { error: 'Content-Type must be application/json' })

  // `authorize` may read the body itself, for a token in it.
  const bodySource = req.clone()
  try {
    if (typeof options.authorize !== 'function' || await options.authorize(req, table) !== true)
      return json(403, { error: 'Forbidden' })
  }
  catch (error) {
    console.error('[stx] dataApi.authorize failed:', error)
    return json(403, { error: 'Forbidden' })
  }

  let body: Record<string, unknown>
  try {
    body = await bodySource.json()
  }
  catch {
    return json(400, { error: 'Invalid JSON' })
  }
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return json(400, { error: 'Expected a JSON object' })

  try {
    const { Database } = await import('bun:sqlite')
    // Without `create`, a missing database is an error and not an empty file.
    const db = new Database(nodePath.resolve(process.cwd(), 'database/stacks.sqlite'), { readwrite: true, create: false })
    try {
      const existing = new Set((db.query(`PRAGMA table_info(${quoteIdentifier(table)})`).all() as Array<{ name: string }>).map(column => column.name))
      const columns: string[] = []
      const values: SQLQueryBindings[] = []

      for (const column of allowedColumns) {
        if (!existing.has(column) || !Object.hasOwn(body, column) || body[column] === '')
          continue
        const value = body[column]
        if (value !== null && !['string', 'number', 'boolean'].includes(typeof value))
          return json(400, { error: `Invalid value for ${column}` })
        columns.push(column)
        values.push(value as SQLQueryBindings)
      }

      if (columns.length === 0)
        return json(400, { error: 'No valid fields provided' })

      const now = new Date().toISOString()
      for (const column of ['created_at', 'updated_at']) {
        if (existing.has(column) && !columns.includes(column)) {
          columns.push(column)
          values.push(now)
        }
      }

      const result = db
        .prepare(`INSERT INTO ${quoteIdentifier(table)} (${columns.map(quoteIdentifier).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
        .run(...values)
      return json(201, { success: true, id: Number(result.lastInsertRowid), message: 'Record created successfully' })
    }
    finally {
      db.close()
    }
  }
  catch (error) {
    // The message names tables, columns and constraints, so it stays here.
    console.error('[stx] data API insert failed:', error)
    return json(500, { error: 'Failed to create record' })
  }
}

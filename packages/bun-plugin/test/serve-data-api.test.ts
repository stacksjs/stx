import { Database } from 'bun:sqlite'
import { afterAll, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout } from 'bun:test'
import { mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { createTempDir } from '../../stx/src/temp-dir'
import { freePort } from '../../stx/test-utils/test-port'

// `POST /api/data/{table}` inserted a row into any table for anyone who could
// reach the server, in production too (GHSA-fjgc-6vc8-m269). It is now off
// until an app lists its tables and says who may write them.

setDefaultTimeout(60_000)

interface TestServer { base: string, directory: string, process: ReturnType<typeof Bun.spawn> }
const servers: TestServer[] = []

async function start(options: string, production = true): Promise<TestServer> {
  const port = freePort()
  const base = `http://127.0.0.1:${port}`
  const directory = createTempDir('stx-data-api-')
  await Bun.write(path.join(directory, 'views/index.stx'), '<h1>Ready</h1>')
  await mkdir(path.join(directory, 'database'), { recursive: true })
  const db = new Database(path.join(directory, 'database/stacks.sqlite'), { create: true })
  db.run(`CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT, role TEXT DEFAULT 'user', created_at TEXT, updated_at TEXT)`)
  db.run(`CREATE TABLE posts (id INTEGER PRIMARY KEY, title TEXT NOT NULL, views INTEGER, author_id INTEGER, created_at TEXT, updated_at TEXT)`)
  db.close()
  await Bun.write(path.join(directory, 'server.ts'), `
import { serve } from ${JSON.stringify(path.join(import.meta.dir, '../src/serve.ts'))}
await serve({ patterns: ['views'], port: ${port}, hostname: '127.0.0.1', quiet: true, production: ${production}, imageWarmup: false, ${options} })
`)
  const child = Bun.spawn(['bun', 'server.ts'], {
    cwd: directory,
    env: { ...process.env, NODE_ENV: production ? 'production' : 'development' },
    stdout: 'ignore',
    stderr: 'ignore',
  })
  const server = { base, directory, process: child }
  servers.push(server)
  const deadline = Date.now() + 30_000
  while (true) {
    try {
      const response = await fetch(base)
      await response.body?.cancel()
      return server
    }
    catch {
      if (Date.now() > deadline)
        throw new Error('The data API test server did not start')
      await Bun.sleep(100)
    }
  }
}

function rows(server: TestServer, table: string): Array<Record<string, unknown>> {
  const db = new Database(path.join(server.directory, 'database/stacks.sqlite'), { readonly: true })
  try {
    return db.query(`SELECT * FROM ${table} ORDER BY id`).all() as Array<Record<string, unknown>>
  }
  finally {
    db.close()
  }
}

function insert(server: TestServer, target: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${server.base}/api/data/${target}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

let closed: TestServer
let closedDev: TestServer
let open: TestServer

beforeAll(async () => {
  [closed, closedDev, open] = await Promise.all([
    start(''),
    start('', false),
    start(`dataApi: {
      tables: { posts: ['title', 'views', 'missing_column'], ghosts: ['name'] },
      async authorize(req, table) {
        const token = req.headers.get('authorization')
        if (token === 'throw') throw new Error('session store is down')
        if (token === 'truthy') return 'yes'
        if (token === 'body') return (await req.json()).token === 'secret'
        return token === 'admin'
      },
    }`),
  ])
})

afterAll(async () => {
  for (const server of servers) {
    server.process.kill()
    await server.process.exited
    await rm(server.directory, { recursive: true, force: true })
  }
})

describe('the data API of an app that did not ask for it', () => {
  it.each(['production', 'development'])('does not exist in %s', async (mode) => {
    const server = mode === 'production' ? closed : closedDev
    for (const contentType of ['application/json', 'text/plain']) {
      const response = await insert(server, 'users', { email: 'a@b.test', role: 'admin' }, { 'Content-Type': contentType })
      await response.body?.cancel()
      expect(response.status).toBe(404)
    }
    expect(rows(server, 'users')).toEqual([])
  })
})

describe('the data API of an app that opted in', () => {
  const admin = { Authorization: 'admin' }

  beforeEach(() => {
    const db = new Database(path.join(open.directory, 'database/stacks.sqlite'))
    db.run('DELETE FROM posts')
    db.close()
  })

  it('inserts a row an authorized request sends', async () => {
    const response = await insert(open, 'posts', { title: 'Hello', views: 3 }, admin)
    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ success: true, id: 1, message: 'Record created successfully' })
    expect(rows(open, 'posts')).toEqual([{ id: 1, title: 'Hello', views: 3, author_id: null, created_at: expect.any(String), updated_at: expect.any(String) }])
  })

  it('ignores columns that are not listed', async () => {
    const response = await insert(open, 'posts', { title: 'Hello', author_id: 1, id: 99, created_at: 'then' }, admin)
    expect(response.status).toBe(201)
    const [row] = rows(open, 'posts')
    expect(row.author_id).toBeNull()
    expect(row.id).not.toBe(99)
    expect(row.created_at).not.toBe('then')
  })

  it.each(['', 'someone', 'truthy', 'throw'])('refuses a request authorize does not approve (%p)', async (token) => {
    const response = await insert(open, 'posts', { title: 'No' }, token ? { Authorization: token } : {})
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'Forbidden' })
    expect(rows(open, 'posts')).toEqual([])
  })

  it('lets authorize read the body', async () => {
    expect((await insert(open, 'posts', { title: 'Yes', token: 'secret' }, { Authorization: 'body' })).status).toBe(201)
    expect((await insert(open, 'posts', { title: 'No', token: 'wrong' }, { Authorization: 'body' })).status).toBe(403)
    expect(rows(open, 'posts')).toHaveLength(1)
  })

  it.each(['users', 'sqlite_master', 'constructor', '__proto__', 'POSTS', 'posts/1', ''])('does not serve a table that is not listed (%p)', async (table) => {
    const response = await insert(open, table, { email: 'a@b.test', role: 'admin', title: 'No' }, admin)
    await response.body?.cancel()
    expect(response.status).toBe(404)
    expect(rows(open, 'users')).toEqual([])
    expect(rows(open, 'posts')).toEqual([])
  })

  it('refuses what another site can send, and lets no other origin read it', async () => {
    const plain = await insert(open, 'posts', { title: 'No' }, { ...admin, 'Content-Type': 'text/plain' })
    expect(plain.status).toBe(415)
    for (const site of ['cross-site', 'same-site'])
      expect((await insert(open, 'posts', { title: 'No' }, { ...admin, 'Sec-Fetch-Site': site })).status).toBe(403)
    expect(rows(open, 'posts')).toEqual([])

    const allowed = await insert(open, 'posts', { title: 'Yes' }, { ...admin, 'Content-Type': 'application/json; charset=utf-8', 'Sec-Fetch-Site': 'same-origin' })
    expect(allowed.status).toBe(201)
    expect(allowed.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('answers bad input with a 400', async () => {
    for (const body of ['{', '[]', 'null', '{}', { title: { a: 1 } }, { author_id: 1 }])
      expect((await insert(open, 'posts', body, admin)).status).toBe(400)
    expect(rows(open, 'posts')).toEqual([])
  })

  it('does not tell the client what the database said', async () => {
    const response = await insert(open, 'posts', { views: 1 }, admin)
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'Failed to create record' })
  })
})

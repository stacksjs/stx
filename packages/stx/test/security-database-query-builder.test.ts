import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  clearQueryCache,
  configureDatabase,
  defineModel,
  query,
  resetDatabaseConfig,
  schema,
} from '../src/database'

describe('database query builder SQL injection hardening', () => {
  let dbPath: string

  beforeEach(async () => {
    dbPath = path.join(os.tmpdir(), `stx-db-sec-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`)
    clearQueryCache()
    configureDatabase({
      default: 'sqlite',
      connections: {
        sqlite: { driver: 'sqlite', database: dbPath },
      },
    })
    await schema().create('sec_users', (t) => {
      t.id()
      t.string('email')
      t.string('role')
      t.timestamps()
    })
    await query('sec_users').insert({ email: 'seed@example.com', role: 'admin' })
  })

  afterEach(() => {
    resetDatabaseConfig()
    if (fs.existsSync(dbPath)) {
      try { fs.unlinkSync(dbPath) }
      catch {}
    }
  })

  it('rejects crafted column names in insert, insertAll, update, and Model.create', async () => {
    const injectedKey = 'email) SELECT ? || sqlite_version() --'

    await expect(query('sec_users').insert({ [injectedKey]: 'x' })).rejects.toThrow(/Invalid column name/)
    await expect(query('sec_users').insertAll([{ [injectedKey]: 'x' }])).rejects.toThrow(/Invalid column name/)
    await expect(query('sec_users').where('id', 1).update({ [injectedKey]: 'x' })).rejects.toThrow(/Invalid column name/)

    const OpenUser = defineModel('SecOpenUser', { table: 'sec_users' })
    await expect(OpenUser.create({ [injectedKey]: 'x' })).rejects.toThrow(/Invalid column name/)
  })

  it('enforces fillable on Model.update and instance.save', async () => {
    const User = defineModel('SecFillableUser', {
      table: 'sec_users',
      fillable: ['email'],
    })
    const created = await User.create({ email: 'a@example.com', role: 'superadmin' })
    expect(created.get('role')).toBeNull()

    await User.update({ email: 'b@example.com', role: 'superadmin' })
    const rows = await query('sec_users').where('id', created.get('id')).first()
    expect(rows?.email).toBe('b@example.com')
    expect(rows?.role).toBeNull()

    created.set('email', 'c@example.com')
    created.set('role', 'superadmin')
    await created.save()
    const afterSave = await query('sec_users').where('id', created.get('id')).first()
    expect(afterSave?.email).toBe('c@example.com')
    expect(afterSave?.role).toBeNull()
  })

  it('rejects SQL expressions in limit, offset, and orderBy direction', async () => {
    const oracle = "(SELECT CASE WHEN substr(sqlite_version(),1,1)='3' THEN 10 ELSE 0 END)"
    expect(() => query('sec_users').limit(oracle as unknown as number)).toThrow(/non-negative integer/)
    expect(() => query('sec_users').offset(oracle as unknown as number)).toThrow(/non-negative integer/)
    expect(() => query('sec_users').limit(-1)).toThrow(/non-negative integer/)
    expect(() => query('sec_users').limit(1.5)).toThrow(/non-negative integer/)
    expect(() => query('sec_users').orderBy('id', 'asc; DROP TABLE sec_users --' as any)).toThrow(/Invalid ORDER BY direction/)
    expect(() => query('sec_users').where('id = 1 OR 1=1 --', 1)).toThrow(/Invalid column name/)
    expect(() => query('sec_users').where('id', '= 1 OR 1=1 --' as any, 1)).toThrow(/Invalid SQL operator/)

    // Valid numeric strings from URLSearchParams still work safely
    const rows = await query('sec_users').select('id', 'email').limit('5' as unknown as number).offset('0' as unknown as number).get()
    expect(rows.length).toBe(1)
    expect(rows[0]?.email).toBe('seed@example.com')
  })
})

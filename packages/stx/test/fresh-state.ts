import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { dropPersistedMemos } from '../src/persisted-memo'
import { clearRenderMemos } from '../src/render-memo'
import { setStateDir } from '../src/state-dir'

/**
 * Start with nothing remembered, on disk or in memory, for a test that counts
 * how often something is worked out. Returns what puts the usual state back.
 */
export function freshState(): () => void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stx-state-'))
  dropPersistedMemos()
  clearRenderMemos()
  setStateDir(dir)
  return () => {
    dropPersistedMemos()
    setStateDir(null)
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

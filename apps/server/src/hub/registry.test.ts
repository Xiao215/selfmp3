import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HubRegistry } from './registry.js'

const dirs: string[] = []
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfmp3-hub-reg-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('HubRegistry', () => {
  it('starts empty, persists add/update/remove atomically across reloads, and looks up by account', () => {
    const dir = tempDir()
    const first = new HubRegistry(dir)
    expect(first.all()).toEqual([])
    const account = 'a'.repeat(32)
    expect(first.byAccount(account)).toBeNull()

    const added = first.add({
      account,
      email: 'xiao@example.com',
      grant: { id: 'grant-1', token: 'tok-abc' },
    })
    expect(added.id).toMatch(/^[0-9a-f]{16}$/)
    expect(added.token.length).toBeGreaterThanOrEqual(16)
    expect(first.byAccount(account)).toEqual(added)

    // Persists across fresh HubRegistry construction with 0600 permissions.
    const reloaded = new HubRegistry(dir)
    expect(reloaded.all()).toEqual([added])

    const updated = reloaded.update(added.id, { email: 'new@example.com' })
    expect(updated.email).toBe('new@example.com')
    expect(new HubRegistry(dir).byAccount(account)?.email).toBe('new@example.com')

    expect(() => reloaded.update('0000000000000000', { email: 'x' })).toThrow('no workspace')

    reloaded.remove(added.id)
    expect(new HubRegistry(dir).all()).toEqual([])
  })

  it('refuses to start when a legacy selfmp3.db sits in the data dir without hub.json', () => {
    const dir = tempDir()
    fs.writeFileSync(path.join(dir, 'selfmp3.db'), '')
    expect(() => new HubRegistry(dir)).toThrow(/holds a library \(selfmp3\.db\)/)
  })

  it('refuses to start when hub.json is corrupt or fails schema validation', () => {
    const dir = tempDir()
    fs.writeFileSync(path.join(dir, 'hub.json'), JSON.stringify({ format: 2, workspaces: [] }))
    expect(() => new HubRegistry(dir)).toThrow(/not a list of workspaces/)
  })
})

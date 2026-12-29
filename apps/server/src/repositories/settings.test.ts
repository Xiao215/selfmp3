import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@selfmp3/shared'
import { migrate } from '../db/migrate.js'
import { createLogger } from '../logger.js'
import { SettingsRepository } from './settings.js'

function makeSettings() {
  const db = new Database(':memory:')
  migrate(db, createLogger('silent'))
  return { db, settings: new SettingsRepository(db) }
}

describe('SettingsRepository', () => {
  it('returns DEFAULT_SETTINGS on a fresh database and merges partial updates without clobbering other keys', () => {
    const { db, settings } = makeSettings()
    try {
      expect(settings.get()).toEqual(DEFAULT_SETTINGS)

      settings.update({ smartFeatures: false })
      settings.update({ importConcurrency: 2, smartFeatures: undefined })

      const read = settings.get()
      expect(read.smartFeatures).toBe(false)
      expect(read.importConcurrency).toBe(2)
      expect(read.watchLibrary).toBe(DEFAULT_SETTINGS.watchLibrary)
    } finally {
      db.close()
    }
  })

  it('lets one stored value that no longer fits fall back alone, keeping the rest', () => {
    const { db, settings } = makeSettings()
    try {
      settings.update({ smartFeatures: false, importConcurrency: 3 })

      const write = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
      write.run('ytCookieSource', JSON.stringify('netscape'))
      write.run('watchLibrary', '{not json')
      // Crossfade was a setting here once; it is each device's own now.
      write.run('crossfadeSeconds', JSON.stringify(4))

      const read = settings.get()
      expect(read.smartFeatures).toBe(false)
      expect(read.importConcurrency).toBe(3)
      expect(read.ytCookieSource).toBe(DEFAULT_SETTINGS.ytCookieSource)
      expect(read.watchLibrary).toBe(DEFAULT_SETTINGS.watchLibrary)
      expect(read).not.toHaveProperty('crossfadeSeconds')
    } finally {
      db.close()
    }
  })
})

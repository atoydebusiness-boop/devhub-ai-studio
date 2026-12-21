import Database from 'better-sqlite3'
import { describe, expect, it, vi } from 'vitest'

import { decodePreferenceValueFromStorage, encodePreferenceValueForStorage } from '@data/secretPreferences'

import {
  decodeSecretJson,
  decryptSecretString,
  encodeSecretJson,
  encryptSecretString,
  isEncryptedSecret,
  SECRET_PREFIX
} from '../secretCodec'
import { sealLegacyPlaintextSecrets } from '../secretMigration'

describe('secretCodec', () => {
  it('seals and unseals a string round-trip', () => {
    const sealed = encryptSecretString('dh_test_secret')
    expect(sealed.startsWith(SECRET_PREFIX)).toBe(true)
    expect(sealed).not.toContain('dh_test_secret')
    expect(decryptSecretString(sealed)).toBe('dh_test_secret')
  })

  it('passes legacy plaintext through unchanged', () => {
    expect(decryptSecretString('plain-key')).toBe('plain-key')
    expect(decodeSecretJson('[{"id":"1","key":"sk-a"}]', [])).toEqual([{ id: '1', key: 'sk-a' }])
  })

  it('encodes JSON secrets and decodes them back', () => {
    const value = [{ id: '1', key: 'dh_secret', label: '', isEnabled: true }]
    const stored = encodeSecretJson(value)
    expect(stored).not.toBeNull()
    expect(isEncryptedSecret(stored)).toBe(true)
    expect(stored).not.toContain('dh_secret')
    expect(decodeSecretJson(stored, [])).toEqual(value)
  })

  it('decodes undecryptable ciphertext to the fallback instead of throwing', () => {
    const foreign = SECRET_PREFIX + Buffer.from('from-another-machine').toString('base64')
    expect(decryptSecretString(foreign)).toBeNull()
    expect(decodeSecretJson(foreign, [])).toEqual([])
    expect(decodeSecretJson(null, null)).toBeNull()
  })
})

describe('preference secret encoding', () => {
  it('seals only allowlisted secret keys', () => {
    const sealed = encodePreferenceValueForStorage('data.backup.webdav.pass', 'hunter2')
    expect(isEncryptedSecret(sealed)).toBe(true)
    expect(String(sealed)).not.toContain('hunter2')
    expect(decodePreferenceValueFromStorage('data.backup.webdav.pass', sealed, '')).toBe('hunter2')

    expect(encodePreferenceValueForStorage('ui.theme_mode', 'dark')).toBe('dark')
    expect(decodePreferenceValueFromStorage('data.backup.webdav.pass', 'legacy-plain', '')).toBe('legacy-plain')
    expect(encodePreferenceValueForStorage('data.backup.webdav.pass', '')).toBe('')
  })
})

describe('sealLegacyPlaintextSecrets', () => {
  it('seals legacy rows once, keeps values readable and snapshots first', () => {
    const sqlite = new Database(':memory:')
    sqlite.exec(`
      CREATE TABLE user_provider (provider_id TEXT PRIMARY KEY, api_keys TEXT, auth_config TEXT, provider_settings TEXT);
      CREATE TABLE plugin_secret (plugin_id TEXT, key TEXT, secret_value TEXT, PRIMARY KEY (plugin_id, key));
    `)
    sqlite
      .prepare('INSERT INTO user_provider VALUES (?, ?, ?, ?)')
      .run('devhub', JSON.stringify([{ id: '1', key: 'dh_secret' }]), null, JSON.stringify({ extraHeaders: {} }))
    sqlite.prepare('INSERT INTO plugin_secret VALUES (?, ?, ?)').run('p1', 'token', 'plain-token')

    const snapshot = vi.fn()
    const result = sealLegacyPlaintextSecrets(sqlite, '/tmp/fake.sqlite', snapshot)

    expect(result.sealed).toBe(3)
    expect(snapshot).toHaveBeenCalledTimes(1)

    const row = sqlite.prepare('SELECT api_keys FROM user_provider').get() as { api_keys: string }
    expect(row.api_keys.startsWith(SECRET_PREFIX)).toBe(true)
    expect(row.api_keys).not.toContain('dh_secret')
    expect(decodeSecretJson(row.api_keys, [])).toEqual([{ id: '1', key: 'dh_secret' }])

    const secret = sqlite.prepare('SELECT secret_value FROM plugin_secret').get() as { secret_value: string }
    expect(decryptSecretString(secret.secret_value)).toBe('plain-token')

    // Idempotent: a second sweep seals nothing and takes no new snapshot.
    const again = sealLegacyPlaintextSecrets(sqlite, '/tmp/fake.sqlite', snapshot)
    expect(again.sealed).toBe(0)
    expect(snapshot).toHaveBeenCalledTimes(1)
    sqlite.close()
  })
})

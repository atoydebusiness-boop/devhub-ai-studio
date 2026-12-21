/**
 * Preference keys whose values are secrets (DevHub hardening). Only these are
 * sealed at rest with safeStorage; the rest of the preference table stays
 * plain JSON so seeders/upgrades that read raw values keep working. Cache,
 * IPC and notifications always carry the decoded value.
 */
import {
  decryptSecretString,
  encryptSecretString,
  isEncryptedSecret,
  isSecretEncryptionAvailable
} from './db/secretCodec'

export const SECRET_PREFERENCE_KEYS = new Set([
  'app.proxy.url',
  'chat.web_search.provider_overrides',
  'data.backup.nutstore.token',
  'data.backup.s3.access_key_id',
  'data.backup.s3.secret_access_key',
  'data.backup.webdav.pass',
  'data.integration.joplin.token',
  'data.integration.notion.api_key',
  'data.integration.siyuan.token',
  'data.integration.yuque.token',
  'feature.api_gateway.api_key',
  'feature.binary.install_settings',
  'feature.code_cli.configs',
  'feature.file_processing.overrides'
])

/** Value as written to the preference table (sealed string for secret keys). */
export function encodePreferenceValueForStorage(key: string, value: unknown): unknown {
  if (!SECRET_PREFERENCE_KEYS.has(key) || value === null || value === undefined || value === '') return value
  if (!isSecretEncryptionAvailable()) return value
  return encryptSecretString(JSON.stringify(value))
}

/** Value as read from the preference table (legacy plaintext passes through). */
export function decodePreferenceValueFromStorage(key: string, stored: unknown, fallback: unknown): unknown {
  if (!SECRET_PREFERENCE_KEYS.has(key) || !isEncryptedSecret(stored)) return stored
  const plain = decryptSecretString(stored as string)
  if (plain === null) return fallback
  try {
    return JSON.parse(plain)
  } catch {
    return fallback
  }
}

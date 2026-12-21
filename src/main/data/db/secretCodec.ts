import { customType } from 'drizzle-orm/sqlite-core'
import { safeStorage } from 'electron'

/**
 * Encryption at rest for secret columns (DevHub AI Studio hardening).
 *
 * Values are sealed with Electron `safeStorage` (DPAPI on Windows, Keychain on
 * macOS, libsecret/kwallet on Linux) and stored as `enc:v1:<base64>`. Legacy
 * plaintext JSON written before this layer existed stays readable and is
 * rewritten encrypted by the startup sweep in DbService.
 *
 * Honest fallback: when no OS key store is available (including Linux
 * `basic_text`, which is only obfuscation), values are stored as plaintext
 * JSON exactly as before and a warning is logged once — we never pretend a
 * value is encrypted when it is not. Ciphertext that cannot be decrypted on
 * this machine (e.g. a backup restored elsewhere) decodes to the column
 * fallback instead of crashing reads; the secret must be re-entered.
 *
 * This module is imported by Drizzle schemas, which drizzle-kit also loads in
 * plain Node: `safeStorage` is therefore only touched inside functions and
 * guarded, never at import time. It also avoids the app logger for the same
 * reason.
 */
export const SECRET_PREFIX = 'enc:v1:'
export type SecretEncryptionStatus = 'available' | 'unavailable' | 'basic_text'
let warnedUnavailable = false
let warnedDecryptFailure = false
export function getSecretEncryptionStatus(): SecretEncryptionStatus {
  try {
    if (!safeStorage?.isEncryptionAvailable?.()) return 'unavailable'
    if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend?.() === 'basic_text') {
      return 'basic_text'
    }
    return 'available'
  } catch {
    return 'unavailable'
  }
}
export function isSecretEncryptionAvailable(): boolean {
  return getSecretEncryptionStatus() === 'available'
}
function warnUnavailableOnce(): void {
  if (warnedUnavailable) return
  warnedUnavailable = true
  process.stderr.write(
    '[secretCodec] OS key store unavailable (safeStorage); secrets are stored UNENCRYPTED on this machine. ' +
      'Install/enable a keyring (libsecret/kwallet) on Linux to enable encryption at rest.\n'
  )
}
function warnDecryptFailureOnce(): void {
  if (warnedDecryptFailure) return
  warnedDecryptFailure = true
  process.stderr.write(
    '[secretCodec] A stored secret could not be decrypted on this machine (different OS account/machine?); ' +
      'treating it as empty. The affected key/token must be re-entered.\n'
  )
}
/** Seal a string. Returns plaintext unchanged when no key store is available. */
export function encryptSecretString(plain: string): string {
  if (!isSecretEncryptionAvailable()) {
    warnUnavailableOnce()
    return plain
  }
  return SECRET_PREFIX + safeStorage.encryptString(plain).toString('base64')
}
/** Unseal a string. Plaintext passes through; undecryptable ciphertext -> null. */
export function decryptSecretString(stored: string): string | null {
  if (!stored.startsWith(SECRET_PREFIX)) return stored
  if (!isSecretEncryptionAvailable()) {
    warnDecryptFailureOnce()
    return null
  }
  try {
    return safeStorage.decryptString(Buffer.from(stored.slice(SECRET_PREFIX.length), 'base64'))
  } catch {
    warnDecryptFailureOnce()
    return null
  }
}
export function isEncryptedSecret(stored: unknown): boolean {
  return typeof stored === 'string' && stored.startsWith(SECRET_PREFIX)
}
/** Encode a JSON-serializable secret value for storage. */
export function encodeSecretJson(value: unknown): string | null {
  if (value === null || value === undefined) return null
  return encryptSecretString(JSON.stringify(value))
}
/** Decode a stored secret JSON value; legacy plaintext JSON stays readable. */
export function decodeSecretJson<T>(stored: string | null | undefined, fallback: T): T {
  if (stored === null || stored === undefined) return fallback
  const plain = decryptSecretString(stored)
  if (plain === null) return fallback
  try {
    return JSON.parse(plain) as T
  } catch {
    // A bare (non-JSON) legacy value: only valid for string fallbacks.
    return typeof fallback === 'string' ? (plain as T) : fallback
  }
}
/**
 * Drizzle column for a secret JSON value. Physical type stays `text`, so no
 * migration is needed; existing plaintext rows decode transparently.
 */
export const encryptedJson = <T>(name: string | undefined, fallback: T) =>
  customType<{ data: T; driverData: string | null }>({
    dataType: () => 'text',
    toDriver: (value) => encodeSecretJson(value),
    fromDriver: (value) => decodeSecretJson(value, fallback)
  })(name as string)
/** Drizzle column for a secret plain string (e.g. plugin secrets). */
export const encryptedText = (name?: string) =>
  customType<{ data: string; driverData: string }>({
    dataType: () => 'text',
    toDriver: (value) => encryptSecretString(value ?? ''),
    fromDriver: (value) => decryptSecretString(value ?? '') ?? ''
  })(name as string)

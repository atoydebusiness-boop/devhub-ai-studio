/**
 * One-time, idempotent sweep that seals legacy plaintext secret columns
 * (DevHub hardening). Rows written before secretCodec existed hold plain
 * JSON; this rewrites them encrypted in a single transaction. A snapshot of
 * the database is taken first (once) so the change can be rolled back by
 * restoring that file. When no OS key store is available nothing is touched.
 */
import fs from 'fs'

import type Database from 'better-sqlite3'

import { encodeSecretJson, encryptSecretString, isEncryptedSecret, isSecretEncryptionAvailable } from './secretCodec'

interface SecretColumn {
  table: string
  column: string
  pk: string[]
  kind: 'json' | 'text'
}

export const SECRET_COLUMNS: SecretColumn[] = [
  { table: 'user_provider', column: 'api_keys', pk: ['provider_id'], kind: 'json' },
  { table: 'user_provider', column: 'auth_config', pk: ['provider_id'], kind: 'json' },
  { table: 'user_provider', column: 'provider_settings', pk: ['provider_id'], kind: 'json' },
  { table: 'mcp_server', column: 'args', pk: ['id'], kind: 'json' },
  { table: 'mcp_server', column: 'env', pk: ['id'], kind: 'json' },
  { table: 'mcp_server', column: 'headers', pk: ['id'], kind: 'json' },
  { table: 'mcp_server', column: 'config_sample', pk: ['id'], kind: 'json' },
  { table: 'agent_channel', column: 'config', pk: ['id'], kind: 'json' },
  { table: 'agent_provider', column: 'env', pk: ['id'], kind: 'json' },
  { table: 'plugin_secret', column: 'secret_value', pk: ['plugin_id', 'key'], kind: 'text' }
]

const EMPTY_VALUES = new Set(['', '[]', '{}', 'null', '""'])

export interface SecretMigrationResult {
  sealed: number
  skippedNoKeyStore: boolean
  backupPath: string | null
}

export function sealLegacyPlaintextSecrets(
  sqlite: Database.Database,
  databasePath: string,
  snapshot: (targetPath: string) => void
): SecretMigrationResult {
  if (!isSecretEncryptionAvailable()) {
    return { sealed: 0, skippedNoKeyStore: true, backupPath: null }
  }

  const existingTables = new Set(
    (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map(
      (row) => row.name
    )
  )

  type Pending = { spec: SecretColumn; pkValues: unknown[]; sealedValue: string }
  const pending: Pending[] = []

  for (const spec of SECRET_COLUMNS) {
    if (!existingTables.has(spec.table)) continue
    const columns = [...spec.pk, spec.column].join(', ')
    const rows = sqlite
      .prepare(`SELECT ${columns} FROM ${spec.table} WHERE ${spec.column} IS NOT NULL`)
      .all() as Record<string, unknown>[]
    for (const row of rows) {
      const raw = row[spec.column]
      if (typeof raw !== 'string' || isEncryptedSecret(raw) || EMPTY_VALUES.has(raw.trim())) continue
      let sealedValue: string | null
      if (spec.kind === 'text') {
        sealedValue = encryptSecretString(raw)
      } else {
        try {
          sealedValue = encodeSecretJson(JSON.parse(raw))
        } catch {
          continue // not JSON we recognize; leave untouched rather than lose it
        }
      }
      if (!sealedValue || !isEncryptedSecret(sealedValue)) continue
      pending.push({ spec, pkValues: spec.pk.map((col) => row[col]), sealedValue })
    }
  }

  if (pending.length === 0) return { sealed: 0, skippedNoKeyStore: false, backupPath: null }

  // Rollback point: snapshot once before the first sealing write. If the
  // snapshot cannot be taken, abort and keep plaintext (still readable).
  const backupPath = `${databasePath}.pre-secret-encryption.bak`
  if (!fs.existsSync(backupPath)) {
    snapshot(backupPath)
  }

  const sealAll = sqlite.transaction((items: Pending[]) => {
    for (const item of items) {
      const where = item.spec.pk.map((col) => `${col} = ?`).join(' AND ')
      sqlite
        .prepare(`UPDATE ${item.spec.table} SET ${item.spec.column} = ? WHERE ${where}`)
        .run(item.sealedValue, ...(item.pkValues as never[]))
    }
  })
  sealAll(pending)

  return { sealed: pending.length, skippedNoKeyStore: false, backupPath }
}

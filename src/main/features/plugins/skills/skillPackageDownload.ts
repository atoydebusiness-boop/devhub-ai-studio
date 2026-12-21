import * as fs from 'node:fs/promises'
import * as path from 'node:path'

import StreamZip from 'node-stream-zip'

import { findAllSkillDirectories, parseSkillMetadata } from '@main/utils/markdownParser'
import { fetchRemoteFile } from '@main/utils/remoteFetch'
import { normalizeFolderKey, sanitizeFolderName } from '@main/utils/skillNaming'
import type { MarketplaceSkillDetail } from '@shared/types/skillMarketplace'

import {
  assertSkillDirectoryWithinLimits,
  createTempDir,
  extractZip,
  MAX_ARCHIVE_SIZE,
  safeRemoveDirectory,
  validateRepositorySkillDirectory
} from './skillInstallArchive'

// Check the archive before extraction: Windows may otherwise overwrite case-colliding entries.
async function validatePortableArchive(file: string): Promise<void> {
  const zip = new StreamZip.async({ file })
  try {
    const paths = new Map<string, string>()
    for (const entry of Object.values(await zip.entries())) {
      if (((entry.attr >>> 16) & 0o170000) === 0o120000) throw new Error('Skill packages cannot contain symlinks')
      const parts = entry.name.replace(/\/$/, '').split('/')
      for (let length = 1; length <= parts.length; length++) {
        const part = parts[length - 1]
        if (
          !part ||
          part === '.' ||
          part === '..' ||
          /[\p{Cc}\\:<>"|?*]/u.test(part) ||
          /[. ]$/.test(part) ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
        )
          throw new Error(`Unsupported skill package path: ${entry.name}`)
        const prefix = parts.slice(0, length).join('/')
        const key = prefix.normalize('NFC').toLowerCase()
        if (paths.has(key) && paths.get(key) !== prefix) throw new Error(`Conflicting skill package path: ${prefix}`)
        paths.set(key, prefix)
      }
    }
  } finally {
    await zip.close()
  }
}

export async function downloadSkillPackage(url: string, collection = false) {
  const tempDir = await createTempDir('skill-package')
  try {
    const zipPath = path.join(tempDir, 'package.zip')
    await fetchRemoteFile(url, zipPath, { timeoutMs: 60_000, maxBytes: MAX_ARCHIVE_SIZE, maxRedirects: 5 })
    await validatePortableArchive(zipPath)
    const contentDir = path.join(tempDir, 'content')
    await fs.mkdir(contentDir)
    await extractZip(zipPath, contentDir)
    const candidates = await findAllSkillDirectories(contentDir, contentDir)
    if (!candidates.length) throw new Error('Skill package contains no skills')
    const isCollection = candidates.length > 1 || (collection && candidates[0].sourcePath !== '')
    const directories: Array<MarketplaceSkillDetail['members'][number] & { skillDir: string }> = []
    const folderNames = new Set<string>()
    for (const candidate of candidates) {
      const memberPath = isCollection ? candidate.sourcePath.split(path.sep).join('/') : ''
      let skillDir = await validateRepositorySkillDirectory(contentDir, candidate.folderPath)
      await assertSkillDirectoryWithinLimits(skillDir)
      const metadata = await parseSkillMetadata(skillDir, memberPath, 'skills', { calculateSize: false })
      const folderName = sanitizeFolderName(isCollection ? metadata.filename : metadata.name)
      const folderKey = normalizeFolderKey(folderName)
      if (!folderName || folderNames.has(folderKey)) throw new Error(`Conflicting skill folder: ${folderName}`)
      folderNames.add(folderKey)
      if (!isCollection) {
        const stagedDir = path.join(tempDir, 'staged', folderName)
        await fs.mkdir(path.dirname(stagedDir))
        await fs.rename(skillDir, stagedDir)
        skillDir = stagedDir
      }
      directories.push({
        path: memberPath,
        name: metadata.name,
        ...(isCollection && metadata.description ? { description: metadata.description } : {}),
        skillDir
      })
    }
    return { tempDir, directories }
  } catch (error) {
    await safeRemoveDirectory(tempDir)
    throw error
  }
}


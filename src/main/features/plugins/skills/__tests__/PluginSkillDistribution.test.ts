import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'

import { McpServer } from '@modelcontextprotocol/server'
import { setupTestDatabase } from '@test-helpers/db'
import { connectMcpTestClient } from '@test-helpers/mcp/client'
import { MockMainPreferenceServiceUtils } from '@test-mocks/main/PreferenceService'
import { net } from 'electron'
import JSZip from 'jszip'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { application } from '@application'
import { agentTable } from '@data/db/schemas/agent'
import { agentGlobalSkillTable } from '@data/db/schemas/agentGlobalSkill'
import { agentSkillTable } from '@data/db/schemas/agentSkill'
import { agentGlobalSkillService } from '@data/services/AgentGlobalSkillService'
import { pluginComponentService } from '@data/services/PluginComponentService'
import { pluginInstallationService } from '@data/services/PluginInstallationService'
import { registerSkillMarketplace } from '@main/ai/mcp/servers/skills'
import { SkillInstaller } from '@main/ai/skills/SkillInstaller'
import { skillService } from '@main/ai/skills/SkillService'
import { BaseService } from '@main/core/lifecycle'
import { withComponentPreferences } from '@main/services/plugins/builtin/mcpPreferences'
import { PluginRegistryService } from '@main/services/plugins/PluginRegistryService'
import { PluginError } from '@main/utils/markdownParser'
import * as remoteFetch from '@main/utils/remoteFetch'
import type * as ShellEnvModule from '@main/utils/shellEnv'
import { SkillImportError } from '@main/utils/skillErrors'
import { CHERRY_MCP_SERVER } from '@shared/ai/tools/cherryToolIdentity'
import type { MarketplaceSkillDetail } from '@shared/types/skillMarketplace'

import type * as SkillRemoteSourceModule from '../skillRemoteSource'

vi.mock('@main/utils/shellEnv', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellEnvModule>()),
  getShellEnv: vi.fn().mockResolvedValue({})
}))

vi.mock('../skillInstallArchive', async (importOriginal) => {
  const actual = await importOriginal<typeof skillInstallArchive>()
  return {
    ...actual,
    createTempDir: vi.fn(actual.createTempDir),
    extractZip: vi.fn(actual.extractZip)
  }
})

import * as skillInstallArchive from '../skillInstallArchive'

vi.mock('../skillRemoteSource', async (importOriginal) => {
  const actual = await importOriginal<typeof SkillRemoteSourceModule>()
  return {
    ...actual,
    fetchRemoteSkill: vi.fn(actual.fetchRemoteSkill)
  }
})

import { PluginManagerService } from '../../PluginManagerService'
import {
  importSystemSkill,
  installRemoteSkill,
  installSkillFromDirectory,
  installSkillFromZip,
  installSubscriptionSkill
} from '../PluginSkillDistribution'
import * as skillRemoteSource from '../skillRemoteSource'

const AGENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

describe('PluginSkillDistribution (SQLite + PluginManagerService integration)', () => {
  const dbh = setupTestDatabase()
  let tempRoot: string
  let manager: PluginManagerService
  let registry: PluginRegistryService
  let persistStore: Record<string, unknown>

  async function createTempDir(prefix: string): Promise<string> {
    return fs.promises.mkdtemp(path.join(tempRoot, prefix))
  }

  async function seedAgent(): Promise<void> {
    await dbh.db.insert(agentTable).values({
      id: AGENT_ID,
      type: 'claude-code',
      name: 'Test Agent',
      instructions: 'You are helpful.',
      model: null,
      orderKey: 'a0'
    })
  }

  beforeEach(async () => {
    BaseService.resetInstances()
    MockMainPreferenceServiceUtils.resetMocks()
    tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'plugin-skill-dist-'))
    persistStore = {}

    registry = new PluginRegistryService()
    manager = new PluginManagerService()

    const actualSkillInstallArchive = await vi.importActual<typeof skillInstallArchive>('../skillInstallArchive')
    vi.mocked(skillInstallArchive.extractZip).mockImplementation(actualSkillInstallArchive.extractZip)
    vi.mocked(skillInstallArchive.createTempDir).mockImplementation(actualSkillInstallArchive.createTempDir)

    const container = application.getContainer()
    const resolveService = (name: string) => {
      if (name === 'PluginRegistryService') return registry
      if (name === 'PluginManagerService') return manager
      if (name === 'McpRuntimeService') {
        return {
          reconcilePluginServers: vi.fn().mockResolvedValue(undefined),
          removePluginServers: (_id: string, commit: () => Promise<unknown>) => commit()
        }
      }
      if (name === 'IpcApiService') return { broadcast: vi.fn() }
      if (name === 'CacheService') {
        return {
          getPersist: (key: string) => persistStore[key],
          setPersist: (key: string, val: unknown) => {
            persistStore[key] = val
          }
        }
      }
      if (name === 'PreferenceService') {
        return {
          get: (key: string) => {
            if (key === 'agent.skills.external_export.enabled') return false

            return undefined
          },
          set: vi.fn()
        }
      }
      return container.get(name)
    }

    vi.spyOn(application, 'get').mockImplementation((name: string) => resolveService(name) as never)
    vi.spyOn(application, 'getOptional').mockImplementation((name: string) => {
      throw new Error(`[ServiceContainer] Unexpected getOptional(${name})`)
    })
    vi.spyOn(application, 'getPath').mockImplementation((key: string, filename?: string) => {
      const roots: Record<string, string> = {
        'sys.home': path.join(tempRoot, 'home'),
        'feature.plugins.packages': path.join(tempRoot, 'plugins', 'packages'),
        'feature.plugins.staging': path.join(tempRoot, 'plugins', 'staging'),
        'feature.plugins.data': path.join(tempRoot, 'plugins', 'data'),
        'feature.plugins.cache': path.join(tempRoot, 'plugins', 'cache'),
        'feature.plugins.user_assets': path.join(tempRoot, 'plugins', 'user-assets'),
        'feature.agents.skills': path.join(tempRoot, 'skills'),
        'feature.agents.claude.skills': path.join(tempRoot, 'claude-skills'),
        'external.agents.skills': path.join(tempRoot, 'external-skills'),
        'feature.agents.skills.install.temp': path.join(tempRoot, 'skill-temp')
      }
      const base = roots[key] ?? path.join(tempRoot, key)
      return filename ? path.join(base, filename) : base
    })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    vi.mocked(net.fetch).mockReset()
    await fs.promises.rm(tempRoot, { recursive: true, force: true })
  })

  describe('installRemoteSkill', () => {
    it('routes remote install through PluginManagerService, enforces plugin ownership, and cleans up on uninstall', async () => {
      const fetchedRoot = await createTempDir('remote-fetch-')
      const skillDir = path.join(fetchedRoot, 'writer')
      await fs.promises.mkdir(path.join(skillDir, 'scripts'), { recursive: true })
      await fs.promises.writeFile(
        path.join(skillDir, 'SKILL.md'),
        '---\nname: writer\ndescription: Remote writer skill\nversion: 1.0.0\n---\n# Writer\n'
      )
      await fs.promises.writeFile(path.join(skillDir, 'scripts', 'run.sh'), 'echo v1\n')
      const expectedHash = await new SkillInstaller().computeContentHash(skillDir)
      const onInstalled = vi.fn()
      const sourceUrl = 'https://skills.sh/owner/repo/writer'
      vi.mocked(skillRemoteSource.fetchRemoteSkill).mockResolvedValueOnce({
        tempDir: fetchedRoot,
        skillDir,
        sourceUrl,
        onInstalled
      })

      const installed = await installRemoteSkill(manager, { installSource: 'skills.sh:owner/repo/writer' })

      expect(onInstalled).toHaveBeenCalledOnce()
      await expect(fs.promises.access(fetchedRoot)).rejects.toThrow()
      expect(installed).toMatchObject({
        name: 'writer',
        source: 'plugin',
        sourcePluginSkillPath: '.',
        sourceUrl,
        contentHash: expectedHash,
        version: '1.0.0'
      })
      expect(installed.sourcePluginId).toBeTruthy()
      const pluginId = installed.sourcePluginId!
      expect(fs.existsSync(path.join(tempRoot, 'skills')) ? fs.readdirSync(path.join(tempRoot, 'skills')) : []).toEqual(
        []
      )
      expect(fs.realpathSync(skillService.getInstalledSkillDirectory(installed))).toBe(
        fs.realpathSync(application.getPath('feature.plugins.packages', pluginId))
      )
      expect(pluginInstallationService.getById(pluginId)).toMatchObject({
        id: pluginId,
        source: 'remote',
        sourceUrl
      })

      await expect(skillService.uninstall(installed.id)).rejects.toThrow(new RegExp(`managed by plugin "${pluginId}"`))
      await manager.uninstall(pluginId)
      expect(pluginInstallationService.getById(pluginId)).toBeNull()
      expect(agentGlobalSkillService.getById(installed.id)).toBeNull()
    })

    it.each(['fresh', 'skill disabled', 'plugin disabled'])(
      'reports effective availability through install_skill (%s)',
      async (scenario) => {
        await seedAgent()
        const rawUrl = 'https://raw.githubusercontent.com/owner/repo/refs/heads/main/skills/demo/SKILL.md'
        vi.mocked(skillRemoteSource.fetchRemoteSkill).mockImplementation(async () => {
          const fetchedRoot = await createTempDir('remote-gh-')
          const skillDir = path.join(fetchedRoot, 'demo')
          await fs.promises.mkdir(skillDir, { recursive: true })
          await fs.promises.writeFile(
            path.join(skillDir, 'SKILL.md'),
            '---\nname: Demo\ndescription: GitHub skill\nversion: 1.0.0\n---\n# Demo\n'
          )
          return { tempDir: fetchedRoot, skillDir, sourceUrl: rawUrl }
        })

        const client = await connectMcpTestClient(() => {
          const server = new McpServer({ name: CHERRY_MCP_SERVER.EXTENSIONS, version: '1.0.0' })
          registerSkillMarketplace(server, AGENT_ID)
          return withComponentPreferences(server, CHERRY_MCP_SERVER.EXTENSIONS)
        })
        const install = () =>
          client.callTool({ name: 'install_skill', arguments: { install_source: `github:${rawUrl}` } })
        try {
          await client.callTool({ name: 'search_skills', arguments: { query: rawUrl } })
          const first = await install()
          expect(first.isError).toBeFalsy()
          const [skill] = await skillService.list()
          const pluginId = skill.sourcePluginId!
          if (scenario === 'skill disabled') agentGlobalSkillService.updateGlobalEnabled(skill.id, false)
          if (scenario === 'plugin disabled') await manager.setEnabled(pluginId, false)

          const result = scenario === 'fresh' ? first : await install()
          expect(result.isError).toBeFalsy()
          expect(pluginComponentService.getByTarget('skill', skill.id)?.enabled).toBe(scenario !== 'skill disabled')
          expect(pluginInstallationService.getById(pluginId)?.installState).toBe(
            scenario === 'plugin disabled' ? 'installed-disabled' : 'installed-enabled'
          )
          expect(agentGlobalSkillService.getById(skill.id)?.isGlobalEnabled).toBe(scenario === 'fresh')
          const catalog = await skillService.list({ agentId: AGENT_ID })
          const [{ text }] = result.content as Array<{ text: string }>
          if (scenario === 'fresh') {
            expect(catalog).toMatchObject([{ id: skill.id, isEnabled: true }])
            expect(text).toContain('and enabled for this agent')
          } else {
            expect(catalog).toEqual([])
            expect(text).not.toContain('enabled for this agent')
            expect(text).toContain('not active for this agent: currently disabled in Settings')
          }
        } finally {
          await client.close()
        }
      }
    )

    it('updates the same plugin and skill row when switching between blob and canonical raw GitHub URLs', async () => {
      const rawUrl = 'https://raw.githubusercontent.com/owner/repo/refs/heads/main/skills/demo/SKILL.md'
      vi.mocked(skillRemoteSource.fetchRemoteSkill).mockImplementation(async () => {
        const fetchedRoot = await createTempDir('remote-gh-')
        const skillDir = path.join(fetchedRoot, 'demo')
        await fs.promises.mkdir(skillDir, { recursive: true })
        await fs.promises.writeFile(
          path.join(skillDir, 'SKILL.md'),
          '---\nname: Demo\ndescription: GitHub skill\nversion: 1.0.0\n---\n# Demo\n'
        )
        return { tempDir: fetchedRoot, skillDir, sourceUrl: rawUrl }
      })

      const first = await installRemoteSkill(manager, {
        installSource: 'github:https://github.com/owner/repo/blob/main/skills/demo/SKILL.md'
      })
      const second = await installRemoteSkill(manager, {
        installSource: `github:${rawUrl}`
      })

      expect(second.id).toBe(first.id)
      expect(second.sourcePluginId).toBe(first.sourcePluginId)
      expect(second.sourceUrl).toBe(rawUrl)
    })
  })

  describe('installSkillFromZip and installSkillFromDirectory', () => {
    it('classifies a real ZIP without SKILL.md and preserves the extraction path without DB writes', async () => {
      const zipPath = path.join(tempRoot, 'no-skill.zip')
      const zip = new JSZip()
      zip.file('paper-pilot-main/README.md', Buffer.from('# Readme'))
      await fs.promises.writeFile(zipPath, await zip.generateAsync({ type: 'nodebuffer' }))

      const zipTempDir = path.join(tempRoot, 'zip-install-custom')
      await fs.promises.mkdir(zipTempDir, { recursive: true })
      vi.mocked(skillInstallArchive.createTempDir).mockResolvedValueOnce(zipTempDir)

      const error = await installSkillFromZip(manager, { zipFilePath: zipPath }).catch((err: unknown) => err)
      expect(error).toBeInstanceOf(SkillImportError)
      expect(error).toMatchObject({
        code: 'SKILL_DIRECTORY_NOT_FOUND',
        message: `No skill directory found in ${zipTempDir}`
      })
      expect(dbh.db.select().from(agentGlobalSkillTable).all()).toEqual([])
      expect(pluginInstallationService.listAll()).toEqual([])
    })

    it.each(['root', 'nested'] as const)(
      'installs a real %s ZIP into plugin_installation and projected agent_global_skill',
      async (layout) => {
        const name = `import-${layout}`
        const zipPath = path.join(tempRoot, `${layout}.zip`)
        const zip = new JSZip()
        zip.file(
          layout === 'root' ? 'SKILL.md' : `${name}/SKILL.md`,
          Buffer.from(`---\nname: ${name}\ndescription: Import fixture\n---\n# Skill`)
        )
        await fs.promises.writeFile(zipPath, await zip.generateAsync({ type: 'nodebuffer' }))

        const installed = await installSkillFromZip(manager, { zipFilePath: zipPath })

        expect(installed.name).toBe(name)
        expect(installed.source).toBe('plugin')
        expect(installed.sourcePluginId).toBeTruthy()
        expect(installed.sourcePluginSkillPath).toBeTruthy()
        expect(
          fs.existsSync(path.join(tempRoot, 'skills')) ? fs.readdirSync(path.join(tempRoot, 'skills')) : []
        ).toEqual([])
        expect(installed.sourceUrl).toBe(pathToFileURL(await fs.promises.realpath(zipPath)).href)
        expect(pluginInstallationService.getById(installed.sourcePluginId!)).toMatchObject({
          source: 'archive'
        })
        expect(
          fs
            .realpathSync(skillService.getInstalledSkillDirectory(installed))
            .startsWith(fs.realpathSync(application.getPath('feature.plugins.packages', installed.sourcePluginId!)))
        ).toBe(true)
        expect(fs.existsSync(path.join(skillService.getInstalledSkillDirectory(installed), 'SKILL.md'))).toBe(true)

        await manager.uninstall(installed.sourcePluginId!)
        expect(agentGlobalSkillService.getById(installed.id)).toBeNull()
      }
    )

    it('uses canonical ZIP path provenance for symlinks and installs repo zipballs within per-skill limits', async () => {
      const realZipPath = path.join(tempRoot, 'source.zip')
      const linkedZipPath = path.join(tempRoot, 'linked.zip')
      const zip = new JSZip()
      zip.file('repo-main/skills/demo/SKILL.md', Buffer.from('---\nname: repo-demo\ndescription: Repo zipball\n---\n'))
      await fs.promises.writeFile(realZipPath, await zip.generateAsync({ type: 'nodebuffer' }))
      await fs.promises.symlink(realZipPath, linkedZipPath)

      const installed = await installSkillFromZip(manager, { zipFilePath: linkedZipPath })
      const canonicalZipPath = await fs.promises.realpath(realZipPath)
      expect(installed.sourceUrl).toBe(pathToFileURL(canonicalZipPath).href)
      expect(pluginInstallationService.getById(installed.sourcePluginId!)).toMatchObject({
        source: 'archive',
        sourceUrl: pathToFileURL(canonicalZipPath).href
      })
    })

    it.each(['file.txt', 'directory.zip'])('classifies %s as an invalid ZIP input', async (name) => {
      const zipFilePath = path.join(tempRoot, name)
      if (name === 'file.txt') await fs.promises.writeFile(zipFilePath, 'file')
      else await fs.promises.mkdir(zipFilePath)

      const error = await installSkillFromZip(manager, { zipFilePath }).catch((err: unknown) => err)
      expect(error).toBeInstanceOf(SkillImportError)
      expect(error).toMatchObject({ code: 'INVALID_ZIP_FILE' })
    })

    it.each(['empty', 'parent-only'])(
      'rejects a %s directory without recursively discovering a descriptor',
      async (layout) => {
        const directoryPath = path.join(tempRoot, layout)
        await fs.promises.mkdir(directoryPath, { recursive: true })
        if (layout === 'parent-only') {
          await fs.promises.mkdir(path.join(directoryPath, 'child'), { recursive: true })
          await fs.promises.writeFile(path.join(directoryPath, 'child', 'SKILL.md'), '---\nname: child\n---')
        }

        const error = await installSkillFromDirectory(manager, { directoryPath }).catch((err: unknown) => err)
        expect(error).toBeInstanceOf(PluginError)
        expect(error).toMatchObject({ type: 'FILE_NOT_FOUND' })
        expect(dbh.db.select().from(agentGlobalSkillTable).all()).toEqual([])
      }
    )

    it.each(['missing', 'file'])('classifies an unavailable %s directory', async (layout) => {
      const directoryPath = path.join(tempRoot, layout)
      if (layout === 'file') await fs.promises.writeFile(directoryPath, 'file')

      const error = await installSkillFromDirectory(manager, { directoryPath }).catch((err: unknown) => err)
      expect(error).toBeInstanceOf(SkillImportError)
      expect(error).toMatchObject({ code: 'DIRECTORY_NOT_FOUND', message: `Directory not found: ${directoryPath}` })
    })

    it('rejects installing from inside managed skill or plugin package directories', async () => {
      const managedSkillDir = application.getPath('feature.agents.skills', 'inside-skill')
      await fs.promises.mkdir(managedSkillDir, { recursive: true })
      await fs.promises.writeFile(path.join(managedSkillDir, 'SKILL.md'), '---\nname: inside\n---')

      await expect(installSkillFromDirectory(manager, { directoryPath: managedSkillDir })).rejects.toThrow(
        /managed storage directory/
      )
    })

    it('installs a valid local directory via PluginManagerService and cleans up on uninstall', async () => {
      const first = path.join(tempRoot, 'local-a')
      const second = path.join(tempRoot, 'local-b')
      await Promise.all([fs.promises.mkdir(first, { recursive: true }), fs.promises.mkdir(second, { recursive: true })])
      await fs.promises.writeFile(path.join(first, 'SKILL.md'), '---\nname: same-name\ndescription: First\n---')
      await fs.promises.writeFile(path.join(second, 'SKILL.md'), '---\nname: same-name\ndescription: Second\n---')

      const firstInstalled = await installSkillFromDirectory(manager, { directoryPath: first })
      const secondInstalled = await installSkillFromDirectory(manager, { directoryPath: second })

      expect(firstInstalled.source).toBe('plugin')
      expect(firstInstalled.sourcePluginId).not.toBe(secondInstalled.sourcePluginId)
      expect(firstInstalled.folderName).not.toBe(secondInstalled.folderName)
      expect(pluginInstallationService.getById(firstInstalled.sourcePluginId!)).toMatchObject({ source: 'local' })

      await manager.uninstall(firstInstalled.sourcePluginId!)
      expect(agentGlobalSkillService.getById(firstInstalled.id)).toBeNull()
      expect(agentGlobalSkillService.getById(secondInstalled.id)).not.toBeNull()
    })

    it('imports a directory with root SKILL.md and metadata-only plugin.json without leaking an orphan plugin row', async () => {
      const dir = path.join(tempRoot, 'skill-with-stray-manifest')
      await fs.promises.mkdir(dir, { recursive: true })
      await fs.promises.writeFile(
        path.join(dir, 'plugin.json'),
        JSON.stringify({ name: 'stray-plugin', version: '1.0.0' })
      )
      await fs.promises.writeFile(
        path.join(dir, 'SKILL.md'),
        '---\nname: stray-tolerant\ndescription: Works despite stray plugin.json\n---\n# Skill\n'
      )

      const installed = await installSkillFromDirectory(manager, { directoryPath: dir })

      expect(pluginInstallationService.getById('stray-plugin')).toBeNull()
      expect(installed.sourcePluginId).toBeTruthy()
      expect(installed.sourcePluginId).not.toBe('stray-plugin')
      expect(installed.name).toBe('stray-tolerant')
      expect(installed.sourcePluginSkillPath).toBe('.')

      // Cold restart catalog reconstruction preserves skills-only view and hydrated ID
      BaseService.resetInstances()
      const coldManager = new PluginManagerService()
      const catalog = await coldManager.listCatalog()
      const entry = catalog.find((item) => item.id === installed.sourcePluginId)
      expect(entry?.manifestSource).toBe('SKILL.md')
      expect(entry?.skills).toHaveLength(1)
      expect(entry?.skills[0]?.installedSkillId).toBe(installed.id)
    })

    it('rolls back without committing plugin_installation if fewer than minProjectedSkills are projected', async () => {
      const dir = path.join(tempRoot, 'skill-min-projected-guard')
      await fs.promises.mkdir(dir, { recursive: true })
      await fs.promises.writeFile(
        path.join(dir, 'SKILL.md'),
        '---\nname: guard-skill\ndescription: Guarded\n---\n# Guard\n'
      )

      const rollbackSpy = vi.fn().mockResolvedValue(undefined)
      const commitSpy = vi.fn().mockResolvedValue(undefined)
      const prepareSpy = vi.spyOn(skillService, 'preparePluginSkillsSync').mockResolvedValueOnce({
        skills: [],
        componentEntries: [],
        commit: commitSpy,
        rollback: rollbackSpy
      })

      try {
        await expect(installSkillFromDirectory(manager, { directoryPath: dir })).rejects.toThrow(
          /expected at least 1 projected skill/i
        )
        expect(rollbackSpy).toHaveBeenCalledTimes(1)
        expect(commitSpy).not.toHaveBeenCalled()
        expect(pluginInstallationService.listAll()).toEqual([])
        const pkgDir = application.getPath('feature.plugins.packages')
        expect(fs.existsSync(pkgDir) ? fs.readdirSync(pkgDir) : []).toEqual([])
      } finally {
        prepareSpy.mockRestore()
      }
    })
  })

  describe('importSystemSkill', () => {
    it('imports a discovered system skill via PluginManagerService without enabling agents, blocks duplicates, and uninstalls cleanly', async () => {
      const codexSkill = path.join(tempRoot, 'home', '.codex', 'skills', 'large-skill')
      await fs.promises.mkdir(codexSkill, { recursive: true })
      await fs.promises.writeFile(
        path.join(codexSkill, 'SKILL.md'),
        '---\nname: Large Skill\ndescription: CLI skill\nversion: 1.0.0\n---\n# Large skill\n'
      )

      const installed = await importSystemSkill(manager, { directoryPath: codexSkill })

      expect(installed).toMatchObject({
        name: 'Large Skill',
        source: 'plugin',
        sourcePluginSkillPath: '.',
        sourceUrl: pathToFileURL(await fs.promises.realpath(codexSkill)).href,
        namespace: 'codex',
        version: '1.0.0',
        isEnabled: false
      })
      expect(installed.sourcePluginId).toBeTruthy()
      expect(fs.existsSync(path.join(tempRoot, 'skills')) ? fs.readdirSync(path.join(tempRoot, 'skills')) : []).toEqual(
        []
      )
      expect(fs.realpathSync(skillService.getInstalledSkillDirectory(installed))).toBe(
        fs.realpathSync(application.getPath('feature.plugins.packages', installed.sourcePluginId!))
      )
      expect(pluginInstallationService.getById(installed.sourcePluginId!)).toMatchObject({ source: 'local' })
      expect(await dbh.db.select().from(agentSkillTable)).toEqual([])
      const mirrorPath = application.getPath('feature.agents.claude.skills', installed.folderName)
      await expect(fs.promises.access(mirrorPath)).resolves.toBeUndefined()

      // discoverSystem recognizes plugin-owned imported system skill as registered
      const discovered = await skillService.discoverSystem()
      expect(discovered).toEqual([expect.objectContaining({ status: 'registered', registeredSkillId: installed.id })])

      await expect(importSystemSkill(manager, { directoryPath: codexSkill })).rejects.toThrow(
        /System skill is already imported/
      )

      await manager.uninstall(installed.sourcePluginId!)
      await expect(fs.promises.access(path.join(codexSkill, 'SKILL.md'))).resolves.toBeUndefined()
      await expect(fs.promises.access(skillService.getInstalledSkillDirectory(installed))).rejects.toThrow()
      await expect(fs.promises.access(mirrorPath)).rejects.toThrow()
    })
  })

  describe('subscription distribution', () => {
    it('installs GitHub and ZIP subscription skills through PluginManagerService idempotently', async () => {
      const githubSkillDir = await createTempDir('sub-gh-')
      await fs.promises.writeFile(
        path.join(githubSkillDir, 'SKILL.md'),
        '---\nname: sub-gh\ndescription: GitHub subscription\n---\n# Sub GH\n'
      )
      vi.mocked(skillRemoteSource.fetchRemoteSkill).mockResolvedValueOnce({
        tempDir: githubSkillDir,
        skillDir: githubSkillDir,
        sourceUrl: 'https://raw.githubusercontent.com/owner/repo/refs/heads/main/SKILL.md'
      })

      const ghDetail: MarketplaceSkillDetail = {
        id: 'gh-sub',
        name: { en: 'Sub GH', zh: null },
        description: { en: '', zh: null },
        longDescription: { en: '', zh: null },
        domain: 'Other',
        author: '',
        version: '',
        tags: [],
        githubRepoUrl: null,
        sourceUrl: null,
        icon: null,
        packageSize: null,
        packageName: null,
        downloadUrl: null,
        hasPackage: false,
        downloads: 0,
        releaseDate: '',
        members: [],
        membersKnown: false,
        isCollection: false,
        subscription: {
          sourceId: 'feed-1',
          kind: 'github',
          url: 'https://github.com/owner/repo/blob/main/SKILL.md'
        }
      }

      const ghResult = await installSubscriptionSkill(manager, ghDetail)
      expect(ghResult.failed).toEqual([])
      expect(ghResult.installed).toHaveLength(1)
      expect(ghResult.installed[0]).toMatchObject({ source: 'plugin', name: 'sub-gh' })
      expect(pluginInstallationService.getById(ghResult.installed[0].sourcePluginId!)).not.toBeNull()

      const zip = new JSZip()
      zip.file('a/SKILL.md', '---\nname: zip-sub-a\n---\n# A')
      zip.file('b/SKILL.md', '---\nname: zip-sub-b\n---\n# B')
      const zipUrl = 'https://example.com/feed/bundle.zip'
      vi.spyOn(remoteFetch, 'fetchRemoteFile').mockImplementation(async (url, destination) => {
        expect(url).toBe(zipUrl)
        await fs.promises.writeFile(destination, await zip.generateAsync({ type: 'nodebuffer' }), { flag: 'wx' })
      })

      const zipDetail: MarketplaceSkillDetail = {
        ...ghDetail,
        id: 'zip-sub',
        name: { en: 'Zip Bundle', zh: null },
        subscription: {
          sourceId: 'feed-1',
          kind: 'zip',
          url: zipUrl
        }
      }

      const firstZip = await installSubscriptionSkill(manager, zipDetail)
      expect(firstZip.failed).toEqual([])
      expect(firstZip.installed).toHaveLength(2)
      const pluginId = firstZip.installed[0].sourcePluginId!
      expect(agentGlobalSkillService.listBySourcePluginId(pluginId)).toHaveLength(2)
      expect(fs.existsSync(path.join(tempRoot, 'skills')) ? fs.readdirSync(path.join(tempRoot, 'skills')) : []).toEqual(
        []
      )
      for (const skill of firstZip.installed) {
        expect(skill.sourcePluginSkillPath).toBeTruthy()
        expect(
          fs
            .realpathSync(skillService.getInstalledSkillDirectory(skill))
            .startsWith(fs.realpathSync(application.getPath('feature.plugins.packages', pluginId)))
        ).toBe(true)
      }

      const secondZip = await installSubscriptionSkill(manager, zipDetail)
      expect(secondZip.installed).toEqual([])
      expect(secondZip.alreadyInstalled).toHaveLength(2)

      const claudePluginDetail: MarketplaceSkillDetail = {
        ...ghDetail,
        id: 'claude-plugin-entry',
        name: { en: 'code-review', zh: null },
        isCollection: true,
        membersKnown: true,
        members: [{ path: '', name: 'code-review' }],
        subscription: {
          sourceId: 'claude-mkt',
          kind: 'github',
          url: 'https://github.com/anthropics/claude-plugins-official/tree/main/plugins/code-review'
        }
      }
      const installDirectSpy = vi.spyOn(manager, 'installPackageDirect').mockResolvedValueOnce({
        id: 'code-review-plugin',
        version: '1.0.0',
        builtin: false,
        installState: 'installed-enabled',
        runtimeState: 'active',
        generation: 1,
        source: 'remote',
        display: { displayName: 'code-review' },
        skills: [{ id: 'review', name: 'review', relativeDir: 'skills/review' }],
        mcpServers: [],
        diagnostics: []
      })
      const projectedSkill = {
        id: 'projected-review-1',
        name: 'review',
        source: 'plugin' as const,
        sourcePluginId: 'code-review-plugin',
        sourcePluginSkillPath: 'skills/review',
        sourceUrl: claudePluginDetail.subscription!.url
      } as Awaited<ReturnType<typeof skillService.list>>[number]
      vi.spyOn(skillService, 'list').mockResolvedValueOnce([projectedSkill])

      const claudeResult = await installSubscriptionSkill(manager, claudePluginDetail)
      expect(installDirectSpy).toHaveBeenCalledWith(
        {
          kind: 'url',
          target: 'https://github.com/anthropics/claude-plugins-official/tree/main/plugins/code-review'
        },
        { allowUpgrade: false, initialMcpEnabled: false }
      )
      expect(claudeResult.failed).toEqual([])
      expect(claudeResult.installed).toEqual([projectedSkill])
      expect(claudeResult.members).toEqual([{ path: 'skills/review', name: 'review' }])
    })
  })
})

import { useCallback, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import useSWR, { useSWRConfig } from 'swr'

import { useInvalidateCache } from '@data/hooks/useDataApi'
import { loggerService } from '@logger'
import { useOptionalExtensionsContext } from '@renderer/components/extensions/ExtensionsContext'
import { useInstalledSkills, useInvalidateSkills, useReconcileSkillsOnOpen } from '@renderer/hooks/useSkills'
import { ipcApi } from '@renderer/ipc'
import { toast } from '@renderer/services/toast'
import type { InstalledSkill } from '@shared/data/api/schemas/skills'
import { pluginErrorCodes } from '@shared/ipc/errors/plugin'
import type { PluginCatalogItem } from '@shared/ipc/schemas/plugin'
import type { MarketplaceInstallResult, MarketplaceSkill, MarketplaceSkillDetail } from '@shared/types/skillMarketplace'
import { isTruePlugin } from '@shared/utils/pluginClassification'
import { localizeMarketplaceText } from '@shared/utils/skillMarketplace'
import { parseGithubSkillUrl } from '@shared/utils/skillMarketplace'
import {
  normalizeSubscriptionUrl,
  skillInstallIdentity,
  subscriptionMemberSource
} from '@shared/utils/skillSubscription'

const logger = loggerService.withContext('Marketplace')
const EMPTY_PLUGINS: readonly PluginCatalogItem[] = []

function githubPackageIdentity(url: string): string {
  const normalized = normalizeSubscriptionUrl(url) ?? url
  try {
    const parsed = new URL(normalized)
    if (parsed.hostname === 'github.com') {
      const parts = parsed.pathname.split('/').filter(Boolean)
      if (parts.length >= 2) {
        parts[0] = parts[0].toLowerCase()
        parts[1] = parts[1].toLowerCase()
        parsed.pathname = '/' + parts.join('/')
      }
      return parsed.href
    }
  } catch {
    // Fall back to default subscription identity below
  }
  return skillInstallIdentity(normalized)
}

export interface MarketplaceUninstallPlan {
  readonly cleanupOnly?: true
  readonly fingerprint: string
  readonly pluginIds: readonly string[]
  readonly resolvedPlugins: readonly PluginCatalogItem[]
  readonly truePlugins: readonly PluginCatalogItem[]
  readonly standaloneSkills: readonly { readonly skillId: string; readonly path: string; readonly name: string }[]
  readonly unresolvedPluginIds: readonly string[]
  readonly ownershipUnresolved: boolean
}

export function useMarketplace(sourceId: string | null, active = true) {
  const { t, i18n } = useTranslation()
  const { mutate } = useSWRConfig()
  const [sourceSummary, setSourceSummary] = useState<{ sourceId: string; skipped: number } | null>(null)
  const cached = useSWR(
    sourceId ? ['skill.subscription.cache', sourceId] : null,
    ([, id]) => ipcApi.request('skill.subscription.list', { sourceId: id }),
    { revalidateOnFocus: false, shouldRetryOnError: false }
  )
  const catalogKey = sourceId ? ['skill.subscription.catalog', sourceId] : null
  const catalog = useSWR<MarketplaceSkill[]>(
    active ? catalogKey : null,
    async () => {
      const snapshot = await ipcApi.request('skill.subscription.refresh', { sourceId: sourceId! })
      setSourceSummary({ sourceId: sourceId!, skipped: snapshot.skipped })
      return snapshot.items
    },
    {
      revalidateOnFocus: false,
      shouldRetryOnError: false,
      fallbackData: cached.data?.items
    }
  )
  const installed = useInstalledSkills()
  const extensionsCtx = useOptionalExtensionsContext()
  const invalidateCache = useInvalidateCache()
  const refreshPluginsCatalog = extensionsCtx?.refreshPluginsCatalog
  const pluginsCatalog = extensionsCtx?.pluginsCatalog ?? EMPTY_PLUGINS
  const pluginsCatalogStatus = extensionsCtx?.pluginsCatalogStatus ?? null
  const pluginsCatalogError = extensionsCtx?.pluginsCatalogError ?? null
  const pluginsCatalogReady = pluginsCatalogStatus === 'ready'
  const mutateCatalog = catalog.mutate
  useReconcileSkillsOnOpen(active)
  const invalidate = useInvalidateSkills()
  const pending = useRef(new Set<string>())
  const [mutating, setMutating] = useState<ReadonlySet<string>>(() => new Set())
  const [failures, setFailures] = useState<Record<string, MarketplaceInstallResult['failed']>>({})
  const installedPluginsByIdentity = useMemo(() => {
    const map = new Map<string, PluginCatalogItem[]>()
    for (const plugin of pluginsCatalog) {
      if (plugin.builtin || !plugin.sourceUrl) continue
      const key = githubPackageIdentity(plugin.sourceUrl)
      const list = map.get(key)
      if (list) list.push(plugin)
      else map.set(key, [plugin])
    }
    return map
  }, [pluginsCatalog])
  const installedPluginsById = useMemo(
    () => new Map(pluginsCatalog.filter((plugin) => !plugin.builtin).map((plugin) => [plugin.id, plugin])),
    [pluginsCatalog]
  )
  const isGithubPluginPackage = useCallback(
    (skill: MarketplaceSkill) => skill.subscription?.kind === 'github' && !parseGithubSkillUrl(skill.subscription.url),
    []
  )
  const installedPlugins = useCallback(
    (skill: MarketplaceSkill): readonly PluginCatalogItem[] =>
      isGithubPluginPackage(skill)
        ? (installedPluginsByIdentity.get(githubPackageIdentity(skill.subscription!.url)) ?? EMPTY_PLUGINS)
        : EMPTY_PLUGINS,
    [installedPluginsByIdentity, isGithubPluginPackage]
  )
  const installedIndex = useMemo(() => {
    const sources = new Map<string, InstalledSkill>()
    for (const skill of installed.skills) {
      if ((skill.source === 'marketplace' || Boolean(skill.sourcePluginId)) && skill.sourceUrl) {
        sources.set(skillInstallIdentity(skill.sourceUrl), skill)
      }
    }

    const byNamespace = new Map<string, Array<{ path: string; name: string }>>()
    const bySubscriptionUrl = new Map<string, Array<{ path: string; name: string }>>()

    for (const local of sources.values()) {
      const sourceUrl = local.sourceUrl
      if (!sourceUrl) continue
      const hashIndex = sourceUrl.indexOf('#')
      let memberPath: string | undefined
      const resolveHashPath = (): string | undefined => {
        if (memberPath !== undefined) return memberPath
        try {
          memberPath = decodeURIComponent(new URL(sourceUrl).hash.slice(1))
          return memberPath
        } catch {
          return undefined
        }
      }

      if (local.namespace) {
        const path = resolveHashPath()
        if (path !== undefined) {
          const list = byNamespace.get(local.namespace)
          const entry = { path, name: local.name }
          if (list) list.push(entry)
          else byNamespace.set(local.namespace, [entry])
        }
      }

      if (hashIndex >= 0) {
        const path = resolveHashPath()
        if (path !== undefined) {
          const baseUrl = sourceUrl.slice(0, hashIndex)
          const list = bySubscriptionUrl.get(baseUrl)
          const entry = { path, name: local.name }
          if (list) list.push(entry)
          else bySubscriptionUrl.set(baseUrl, [entry])
        }
      }
    }

    return { sources, byNamespace, bySubscriptionUrl }
  }, [installed.skills])
  const installedSources = installedIndex.sources
  const installedMembers = useCallback(
    (skill: MarketplaceSkill) => {
      if (skill.subscription) {
        const members = skill.membersKnown
          ? skill.members
          : (installedIndex.bySubscriptionUrl.get(skill.subscription.url) ?? [])
        return members.flatMap((member) => {
          const local = installedSources.get(skillInstallIdentity(subscriptionMemberSource(skill, member.path)))
          return local ? [{ ...member, skillId: local.id, sourcePluginId: local.sourcePluginId ?? null }] : []
        })
      }
      return []
    },
    [installedIndex, installedSources]
  )
  const installedCount = useCallback((skill: MarketplaceSkill) => installedMembers(skill).length, [installedMembers])
  const isInstalled = useCallback(
    (skill: MarketplaceSkill) =>
      installedPlugins(skill).length > 0 ||
      (skill.members.length > 0 && installedCount(skill) === skill.members.length),
    [installedCount, installedPlugins]
  )
  const getUninstallPlan = useCallback(
    (skill: MarketplaceSkill): MarketplaceUninstallPlan => {
      const pluginIdSet = new Set<string>()
      const standaloneSkills: { readonly skillId: string; readonly path: string; readonly name: string }[] = []
      for (const member of installedMembers(skill)) {
        if (member.sourcePluginId) {
          pluginIdSet.add(member.sourcePluginId)
        } else {
          standaloneSkills.push({ skillId: member.skillId, path: member.path, name: member.name })
        }
      }
      for (const plugin of installedPlugins(skill)) {
        pluginIdSet.add(plugin.id)
      }

      const pluginIds = [...pluginIdSet]
      const resolvedPlugins: PluginCatalogItem[] = []
      const truePlugins: PluginCatalogItem[] = []
      const unresolvedPluginIds: string[] = []
      for (const pluginId of pluginIds) {
        const plugin = installedPluginsById.get(pluginId)
        if (!plugin) {
          unresolvedPluginIds.push(pluginId)
          continue
        }
        resolvedPlugins.push(plugin)
        if (isTruePlugin(plugin)) {
          truePlugins.push(plugin)
        }
      }

      const ownershipUnresolved =
        unresolvedPluginIds.length > 0 ||
        (!pluginsCatalogReady && (pluginIds.length > 0 || isGithubPluginPackage(skill)))
      const fingerprint = JSON.stringify({
        pluginIds,
        standaloneSkillIds: standaloneSkills.map((member) => member.skillId),
        unresolvedPluginIds,
        ownershipUnresolved
      })

      return {
        fingerprint,
        pluginIds,
        resolvedPlugins,
        truePlugins,
        standaloneSkills,
        unresolvedPluginIds,
        ownershipUnresolved
      }
    },
    [installedMembers, installedPlugins, installedPluginsById, isGithubPluginPackage, pluginsCatalogReady]
  )
  const items = catalog.data

  const completePluginInstall = useCallback(
    async (skill: MarketplaceSkill, installedPluginItem: PluginCatalogItem) => {
      const name = localizeMarketplaceText(skill.name, i18n.language)
      const contents = {
        members:
          installedPluginItem.skills.length > 0
            ? installedPluginItem.skills.map((member) => ({ path: member.relativeDir, name: member.name }))
            : skill.members,
        membersKnown: true,
        isCollection:
          installedPluginItem.skills.length > 1 ||
          installedPluginItem.skills.some((member) => member.relativeDir !== '')
      }
      await Promise.all([
        mutateCatalog((items) => items?.map((item) => (item.id === skill.id ? { ...item, ...contents } : item)), {
          revalidate: false
        }),
        mutate<MarketplaceSkillDetail>(
          skill.subscription ? ['skill.subscription.detail', skill.subscription.sourceId, skill.id] : null,
          (item) => (item ? { ...item, ...contents } : item),
          { revalidate: false }
        )
      ])
      await Promise.allSettled([
        invalidate(),
        invalidateCache('/mcp-servers'),
        refreshPluginsCatalog?.() ?? Promise.resolve()
      ])
      setFailures((current) => ({ ...current, [skill.id]: [] }))
      toast.success(t('settings.skills.installSuccess', { name }))
    },
    [i18n.language, invalidate, invalidateCache, mutate, mutateCatalog, refreshPluginsCatalog, t]
  )

  const mutateSkill = useCallback(
    async (skill: MarketplaceSkill, action: 'install' | 'uninstall', confirmedPlan?: MarketplaceUninstallPlan) => {
      if (pending.current.has(skill.id)) return false
      pending.current.add(skill.id)
      setMutating(new Set(pending.current))
      setFailures((current) => ({ ...current, [skill.id]: [] }))
      const name = localizeMarketplaceText(skill.name, i18n.language)
      try {
        if (action === 'install') {
          if (!skill.subscription) throw new Error('Skill source is unavailable')
          const result = await ipcApi.request('skill.subscription.install', {
            sourceId: skill.subscription.sourceId,
            itemId: skill.id
          })
          const contents = {
            members: result.members,
            membersKnown: true,
            isCollection: result.members.some((m) => m.path !== '')
          }
          await Promise.all([
            mutateCatalog((items) => items?.map((item) => (item.id === skill.id ? { ...item, ...contents } : item)), {
              revalidate: false
            }),
            mutate<MarketplaceSkillDetail>(
              ['skill.subscription.detail', skill.subscription.sourceId, skill.id],
              (item) => (item ? { ...item, ...contents } : item),
              { revalidate: false }
            )
          ])
          setFailures((current) => ({ ...current, [skill.id]: result.failed }))
          if (result.failed.length) {
            toast.error(
              t('marketplace.partial_install', {
                installed: result.installed.length + result.alreadyInstalled.length,
                total: result.members.length
              })
            )
          } else {
            toast.success(t('settings.skills.installSuccess', { name }))
          }
          return result.failed.length === 0
        }

        const plan = confirmedPlan ?? getUninstallPlan(skill)
        if (plan.ownershipUnresolved) {
          logger.warn('Blocked marketplace uninstall with unresolved plugin ownership', {
            id: skill.id,
            unresolvedPluginIds: plan.unresolvedPluginIds
          })
          toast.error(t('common.delete_failed'))
          return false
        }
        const failed: MarketplaceInstallResult['failed'] = []
        const pendingCleanup: string[] = []
        const pluginById = new Map(plan.resolvedPlugins.map((plugin) => [plugin.id, plugin]))
        for (const pluginId of plan.pluginIds) {
          const pluginName = pluginById.get(pluginId)?.display?.displayName || pluginId
          try {
            await ipcApi.request('plugin.uninstall', plan.cleanupOnly ? { pluginId, cleanupOnly: true } : { pluginId })
          } catch (error) {
            if (error instanceof Error && 'code' in error && error.code === pluginErrorCodes.CLEANUP_PENDING) {
              pendingCleanup.push(pluginId)
            }
            failed.push({
              path: pluginId,
              name: pluginName,
              error: error instanceof Error ? error.message : String(error)
            })
          }
        }
        for (const member of plan.standaloneSkills) {
          try {
            const result = await ipcApi.request('skill.uninstall', { skillId: member.skillId })
            if (!result.success) throw result.error
          } catch (error) {
            failed.push({
              path: member.path,
              name: member.name,
              error: error instanceof Error ? error.message : String(error)
            })
          }
        }
        if (plan.pluginIds.length > 0) {
          await Promise.allSettled([invalidateCache('/mcp-servers'), refreshPluginsCatalog?.() ?? Promise.resolve()])
        }
        setFailures((current) => ({ ...current, [skill.id]: failed }))
        if (failed.length) {
          logger.warn('Marketplace uninstall failed', { id: skill.id, failed })
          toast.error(t('common.delete_failed'))
        } else {
          toast.success(t('common.success'))
        }
        if (pendingCleanup.length) {
          const remaining = (plugin: PluginCatalogItem) => pendingCleanup.includes(plugin.id)
          return {
            ...plan,
            cleanupOnly: true,
            pluginIds: pendingCleanup,
            standaloneSkills: [],
            resolvedPlugins: plan.resolvedPlugins.filter(remaining),
            truePlugins: plan.truePlugins.filter(remaining)
          } satisfies MarketplaceUninstallPlan
        }
        return failed.length === 0
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        setFailures((current) => ({ ...current, [skill.id]: [{ path: '', name, error: message }] }))
        logger.warn('Marketplace mutation failed', { id: skill.id, action, error: message })
        toast.error(
          `${t(action === 'install' ? 'settings.skills.installFailed' : 'common.delete_failed', { name })}: ${message}`
        )
        return false
      } finally {
        try {
          await invalidate()
        } catch (error) {
          logger.warn('Failed to refresh installed skills', { error })
        }
        pending.current.delete(skill.id)
        setMutating(new Set(pending.current))
      }
    },
    [getUninstallPlan, i18n.language, invalidate, invalidateCache, mutate, mutateCatalog, refreshPluginsCatalog, t]
  )

  return {
    catalog: {
      ...catalog,
      data: items,
      isLoading: !items && (catalog.isLoading || cached.isLoading),
      error: catalog.error ?? cached.error
    },
    skipped: sourceSummary?.sourceId === sourceId ? sourceSummary.skipped : (cached.data?.skipped ?? 0),
    installed,
    installedCount,
    installedMembers,
    isGithubPluginPackage,
    isInstalled,
    getUninstallPlan,
    pluginsCatalogStatus,
    pluginsCatalogError,
    refreshPluginsCatalog,
    mutating,
    failures,
    mutateSkill,
    completePluginInstall
  }
}

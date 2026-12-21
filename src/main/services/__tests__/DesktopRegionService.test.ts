import { setupTestDatabase } from '@test-helpers/db'
import { inArray } from 'drizzle-orm'
import { app, net } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { appStateTable } from '@data/db/schemas/appState'

import { DesktopRegionService, inferDesktopEdition } from '../DesktopRegionService'

const oldRegionKeys = ['app:region', 'desktop:region', 'desktop.region']

describe('DesktopRegionService', () => {
  const db = setupTestDatabase()

  beforeEach(() => {
    const localeOptions = new Intl.DateTimeFormat().resolvedOptions()
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      ...localeOptions,
      timeZone: 'Etc/UTC'
    })
    vi.spyOn(app, 'getLocaleCountryCode').mockReturnValue('US')
    db.db.delete(appStateTable).where(inArray(appStateTable.key, oldRegionKeys)).run()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  it.each([
    ['Asia/Shanghai', 'US', 'en-US', 'cn'],
    ['Etc/UTC', 'CN', 'en-US', 'cn'],
    ['Etc/UTC', '', 'zh-Hans-CN', 'cn'],
    ['Etc/UTC', '', 'zh-Hans', 'global']
  ])('infers region from %s, %s and %s', (zone, country, language, expected) => {
    expect(inferDesktopEdition(zone, country, language)).toBe(expected)
  })

  it.each(oldRegionKeys)('starts signed out from system settings and leaves the old %s row untouched', async (key) => {
    const value = { region: 'cn', source: 'server' }
    const oldRow = db.db.insert(appStateTable).values({ key, value }).returning().get()
    const fetch = vi.spyOn(net, 'fetch')
    const service = new DesktopRegionService()

    expect(service.getEdition()).toBe('global')
    expect(fetch).not.toHaveBeenCalled()
    expect(db.db.select().from(appStateTable).where(inArray(appStateTable.key, oldRegionKeys)).all()).toEqual([oldRow])
  })
})

import { app } from 'electron'

import { application } from '@application'
import type { AppEdition } from '@shared/types/appEdition'

const MAINLAND_TIME_ZONES = new Set([
  'Asia/Shanghai',
  'Asia/Chongqing',
  'Asia/Chungking',
  'Asia/Harbin',
  'Asia/Kashgar',
  'Asia/Urumqi',
  'PRC'
])

export function inferDesktopEdition(timeZone: string, country: string, locale?: string): AppEdition {
  if (MAINLAND_TIME_ZONES.has(timeZone)) return 'cn'
  if (country) return country.toUpperCase() === 'CN' ? 'cn' : 'global'
  try {
    return locale && new Intl.Locale(locale).region === 'CN' ? 'cn' : 'global'
  } catch {
    return 'global'
  }
}

function getSystemEdition(): AppEdition {
  return inferDesktopEdition(
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    app.getLocaleCountryCode(),
    app.getPreferredSystemLanguages()[0]
  )
}

export class DesktopRegionService {
  private initialized = false
  private edition: AppEdition = 'global'

  private ensureInitialized(): void {
    if (this.initialized) return
    this.initialized = true
    this.edition = getSystemEdition()
  }

  getEdition(): AppEdition {
    this.ensureInitialized()
    return this.edition
  }

  setEdition(edition: AppEdition): void {
    this.ensureInitialized()
    if (this.edition === edition) return
    this.edition = edition
    application.get('IpcApiService').broadcast('app.edition_changed', edition)
  }

  resetToSystemEdition(): void {
    this.setEdition(getSystemEdition())
  }
}

export const desktopRegionService = new DesktopRegionService()

import { app } from 'electron'
import semver from 'semver'

import { application } from '@application'
import { loggerService } from '@logger'
import { BaseService, DependsOn, Injectable, Phase, ServicePhase } from '@main/core/lifecycle'
import { WindowType } from '@main/core/window/types'
import { IpcError, IpcErrorCode } from '@shared/ipc/errors/IpcError'
import type { OutputFor } from '@shared/ipc/types'
import { isStableReleaseVersion, type ReleaseNotesEntry } from '@shared/utils/releaseNotes'

const logger = loggerService.withContext('AppUpdaterService')

/**
 * DevHub AI Studio has no update feed yet (the fork's GitHub repository is
 * still to be defined). This service keeps the IPC surface honest: checks
 * report "unsupported / current" locally and never contact the upstream
 * Cherry Studio feed, so an upstream release can never replace this build.
 * When the DevHub feed exists, implement it here behind the same API.
 */
@Injectable('AppUpdaterService')
@ServicePhase(Phase.WhenReady)
@DependsOn(['WindowManager'])
export class AppUpdaterService extends BaseService {
  public async queryUpdateAvailability(): Promise<
    | { status: 'unsupported' }
    | { status: 'current'; currentVersion: string }
    | { status: 'available'; currentVersion: string; version: string }
  > {
    return { status: 'unsupported' }
  }

  public async getLatestReleaseNotes(): Promise<ReleaseNotesEntry | null> {
    return null
  }

  public async getReleaseHistory(): Promise<ReleaseNotesEntry[] | null> {
    return null
  }

  public async getUpgradeReleaseNotes(targetVersion: string): Promise<OutputFor<'app.updater.upgrade_notes.get'>> {
    const fromVersion = app.getVersion()
    if (
      !isStableReleaseVersion(fromVersion) ||
      !isStableReleaseVersion(targetVersion) ||
      !semver.gt(targetVersion, fromVersion)
    ) {
      throw new IpcError(IpcErrorCode.VALIDATION_FAILED, 'Expected a stable upgrade range')
    }
    return { fromVersion, toVersion: targetVersion, historyStatus: 'unavailable', releases: [] }
  }

  public cancelDownload(): void {
    // No download can be in flight without a feed.
  }

  public async checkForUpdates(): Promise<{ currentVersion: string; updateInfo: null }> {
    logger.info('Update check requested; no DevHub update feed configured yet')
    application.get('IpcApiService').broadcastToType(WindowType.Main, 'app.updater.not_available', {
      isCurrent: true
    })
    return { currentVersion: app.getVersion(), updateInfo: null }
  }

  public quitAndInstall(): void {
    logger.warn('quitAndInstall requested without an update feed; ignoring')
  }
}

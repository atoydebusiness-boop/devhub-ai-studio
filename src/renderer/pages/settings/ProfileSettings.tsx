import { useTranslation } from 'react-i18next'

import { SettingsContentColumn } from '@renderer/components/SettingsPrimitives'
import { UserProfileEditor } from '@renderer/components/UserProfileEditor'

export function ProfileSettings() {
  const { t } = useTranslation()

  return (
    <SettingsContentColumn>
      <h1 className="sr-only">{t('settings.profile.title')}</h1>
      <div className="space-y-6">
        <div id="setting-profile-profile">
          <UserProfileEditor />
        </div>
      </div>
    </SettingsContentColumn>
  )
}

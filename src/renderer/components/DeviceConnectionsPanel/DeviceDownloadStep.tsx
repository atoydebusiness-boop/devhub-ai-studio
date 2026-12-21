import { ArrowRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { Button } from '@cherrystudio/ui'

interface DeviceDownloadStepProps {
  onContinue: () => void
}

/**
 * DevHub AI Studio has no companion mobile app download: pairing uses a
 * device the user already controls, so this step only explains and continues.
 */
export function DeviceDownloadStep({ onContinue }: DeviceDownloadStepProps) {
  const { t } = useTranslation()

  return (
    <div className="min-w-0 px-4">
      <h2 className="m-0 max-w-full wrap-break-word text-[28px] leading-[1.25] font-bold tracking-tight text-foreground">
        {t('deviceConnections.download.heading')}
      </h2>
      <p className="mt-3 w-full max-w-[304px] wrap-break-word text-[13.5px] leading-[1.65] text-muted-foreground">
        {t('deviceConnections.download.onboardingDescription')}
      </p>
      <div className="mt-9 flex min-w-0 justify-end-safe">
        <Button
          type="button"
          size="lg"
          className="h-auto max-w-full shrink py-1.5 text-center whitespace-normal"
          onClick={onContinue}>
          <span className="min-w-0 wrap-break-word">{t('deviceConnections.guide.continue')}</span>
          <ArrowRight className="size-4 shrink-0 rtl:rotate-180" />
        </Button>
      </div>
    </div>
  )
}

import type { AppEdition } from '@shared/types/appEdition'

declare global {
  const __APP_EDITION__: AppEdition

  interface ImportMetaEnv {
    /** Cloud API origins per region, `cn=<origin>,global=<origin>`; the official ones when unset. */
  }
}

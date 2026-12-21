import type { NetworkEndpoint } from './types'

/** DevHub's own services are the only built-in endpoints the doctor probes. */
export async function builtinEndpoints(): Promise<readonly NetworkEndpoint[]> {
  return [
    { id: 'devhub-api', url: 'https://api.devhubbrasil.com/v1/models' },
    { id: 'devhub-site', url: 'https://devhubbrasil.com' }
  ]
}

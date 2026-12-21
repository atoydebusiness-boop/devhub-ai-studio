/**
 * DevHub AI Studio has no legacy Cherry profile upgrade path: it never
 * downloads upstream installers or migrates an upstream profile.
 */
export async function runLegacyUpgradeGate(): Promise<'handled' | 'skipped'> {
  return 'skipped'
}

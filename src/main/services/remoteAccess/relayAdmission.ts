export type RelayAdmissionFailure = 'sign_in_required' | 'entitlement_required' | 'unavailable'

export class RelayAdmissionError extends Error {
  constructor(
    readonly status: RelayAdmissionFailure,
    readonly reason: 'grant_unavailable' | 'grant_refused' | 'protocol_mismatch' = 'grant_unavailable'
  ) {
    super(status)
  }
}

import * as z from 'zod'

import type { FailureFacts } from '../types/errorReporting'

const failureFactsSchema = z.object({
  source: z.enum(['application', 'sdk', 'provider', 'tool', 'environment']),
  kind: z.enum(['defect', 'reliability', 'expected', 'unknown']),
  reason: z.string().regex(/^[a-z][a-z0-9_.-]{0,79}$/i),
  outcome: z.enum(['retrying', 'recovered', 'failed', 'cancelled']),
  runtime: z.enum(['claude-code', 'pi', 'ai-sdk']).optional()
})

export function parseFailureFacts(value: unknown): FailureFacts | undefined {
  const parsed = failureFactsSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

export function isCancellation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const value = error as Record<string, unknown>
  return (
    value.name === 'AbortError' ||
    value.name === 'CanceledError' ||
    value.code === 'ABORT_ERR' ||
    value.code === 'ERR_CANCELED'
  )
}

export function shouldReportFailure(facts: FailureFacts): boolean {
  if (facts.kind === 'expected' || facts.outcome === 'cancelled') return false
  return facts.outcome !== 'retrying' || facts.kind === 'defect'
}

export function hasReportingOwner(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'reportingHandled' in error && error.reportingHandled === true
}

export function markReportingHandled(error: unknown): void {
  if (error && typeof error === 'object' && Object.isExtensible(error) && !hasReportingOwner(error)) {
    Object.defineProperty(error, 'reportingHandled', { value: true, configurable: true, writable: true })
  }
}

/** Classify a log entry for local error reporting (no telemetry leaves the app). */
export function getErrorLogContext(info: Record<string, unknown>) {
  const data = Array.isArray(info.data) ? info.data : []
  const failure = parseFailureFacts(info.failure ?? data.find((item) => item?.failure)?.failure)
  if (!failure) return
  if (isCancellation(info) || hasReportingOwner(info) || !shouldReportFailure(failure)) return

  const tags: Record<string, string> = {}
  for (const [key, value] of Object.entries(failure)) tags[`failure.${key}`] = value
  for (const key of ['module', 'window', 'code'] as const) {
    if (typeof info[key] === 'string') tags[key] = info[key]
  }
  if (info.process === 'main' || info.process === 'renderer') tags['event.process'] = info.process
  const operation =
    info.operation ??
    (Array.isArray(info.data)
      ? info.data.find((item) => item && typeof item.operation === 'string')?.operation
      : undefined)
  if (typeof operation === 'string' && /^[a-z][a-z0-9_.-]{0,79}$/i.test(operation)) tags.operation = operation
  const componentStack = Array.isArray(info.data)
    ? info.data.find((item) => item && typeof item.componentStack === 'string')?.componentStack
    : undefined

  return { tags, extra: componentStack ? { componentStack } : undefined }
}

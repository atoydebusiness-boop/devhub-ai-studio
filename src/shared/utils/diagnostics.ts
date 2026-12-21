export const DIAGNOSTIC_FEEDBACK_FORM_URL = 'https://devhubbrasil.com'

export const DIAGNOSTIC_DESCRIPTION_MAX_BYTES = 4096
// DevHub AI Studio: sem endpoint próprio de diagnóstico — envio desligado (nunca p/ o upstream).
export const DIAGNOSTIC_REPORT_BASE_URL = ''

export function diagnosticReportUrl(reportId: string): string {
  return `${DIAGNOSTIC_REPORT_BASE_URL}/${encodeURIComponent(reportId)}`
}

export function normalizeDiagnosticDescription(value: string): string {
  return value.replace(/\r\n|\r|\n/g, '\r\n')
}

export function diagnosticDescriptionByteLength(value: string): number {
  return new TextEncoder().encode(normalizeDiagnosticDescription(value)).byteLength
}

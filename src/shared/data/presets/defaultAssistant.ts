import { DEFAULT_ASSISTANT_SETTINGS } from '@shared/data/types/assistant'

export const DEFAULT_ASSISTANT_NAME = 'DevHub' as const
export const DEFAULT_ASSISTANT_EMOJI = '🧡' as const
export const DEFAULT_ASSISTANT_PROMPT = '' as const

export function getDefaultAssistantNameForLocale(locale?: string | null): string {
  void locale // nome único DevHub em qualquer idioma
  return DEFAULT_ASSISTANT_NAME
}

export const DEFAULT_ASSISTANT_SEED = {
  name: DEFAULT_ASSISTANT_NAME,
  emoji: DEFAULT_ASSISTANT_EMOJI,
  prompt: DEFAULT_ASSISTANT_PROMPT,
  description: '',
  // Sem modelo forçado: o onboarding escolhe após o cliente colar a chave DevHub
  // (ou a própria chave) e sincronizar os modelos do provedor.
  modelId: null,
  settings: DEFAULT_ASSISTANT_SETTINGS
} as const

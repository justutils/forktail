import { settings, type AiProviderId } from './settings';

/** How much model to spend on an action: quick summaries vs. careful code changes. */
export type Level = 'fast' | 'balanced';
export type Profile = { model?: string; effort?: string; label: string };

/** Model and effort used for each assistant at each level. Shown next to the AI buttons. */
export function aiProfile(provider: AiProviderId, level: Level): Profile {
  const effort = level === 'fast' ? 'low' : 'medium';
  switch (provider) {
    case 'claude':
      return level === 'fast'
        ? { model: 'haiku', effort, label: 'Haiku · effort low' }
        : { model: 'sonnet', effort, label: 'Sonnet · effort medium' };
    case 'codex':
      return { effort, label: `modello predefinito · effort ${effort}` };
    case 'cursor':
      return { model: 'auto', label: 'Auto (scelto da Cursor)' };
    case 'ollama': {
      const model = settings().ai.ollamaModel;
      return { model, label: model };
    }
  }
}

export const levelNames: Record<Level, string> = { fast: 'Rapido', balanced: 'Bilanciato' };

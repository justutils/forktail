import type { shell as it } from '../it/shell.ts';

export const shell: Record<keyof typeof it, string> = {
  'settings.language.label': 'Language',
  'settings.language.hint': "Interface language. “System” follows the computer's; changing it reloads the window.",
  'settings.language.system': 'System',
};

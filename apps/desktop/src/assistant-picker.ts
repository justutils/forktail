import { invoke } from '@tauri-apps/api/core';
import { icon, type Icon } from './icons';
import { showContextMenu, type MenuItem } from './context-menu';
import { onSettingsChange, settings, type AiProviderId } from './settings';
import { aiProfile, type Level } from './ai-profiles';
import { t } from './i18n';

export type Assistant = { id: AiProviderId; name: string; path: string | null; cloud: boolean };
let detected: Promise<Assistant[]> | undefined;

export function assistantIcon(id: AiProviderId): Icon {
  return id === 'ollama' ? 'cpu' : id;
}
const refreshers = new Set<() => void>();

// Enabling or disabling an assistant updates every AI button at once.
onSettingsChange(() => { for (const refresh of refreshers) refresh(); });

/** Installed assistants that are enabled in the settings. */
export async function availableAssistants() {
  detected ??= invoke<Assistant[]>('detect_ai_providers').catch(error => { detected = undefined; throw error; });
  const enabled = settings().ai.enabled;
  return (await detected).filter(assistant => assistant.path && enabled[assistant.id]);
}

/** Asks before code leaves the computer, when the setting requires it. `what` is a translated noun phrase naming what is sent. */
export function confirmCloud(assistant: Assistant, what: string) {
  return !assistant.cloud || !settings().ai.confirmCloud
    || window.confirm(t('assistant.cloud.confirm', { what, assistant: assistant.name }));
}

type Options = {
  /** Remembers the chosen assistant separately for each action. */
  action: string;
  /** Text of the main button; omit for an icon-only button. The assistant is shown by its icon. */
  label?: (assistant: Assistant) => string;
  /** Only assistants able to edit files (agent CLIs). */
  agentsOnly?: boolean;
  /** Model and effort level used by this action. */
  level: Level;
  className?: string;
  run: (assistant: Assistant, button: HTMLButtonElement) => void | Promise<void>;
};

/**
 * Split button: the main part runs the action with the chosen assistant,
 * the arrow opens a menu to pick another one for this action.
 */
export function assistantButton(options: Options) {
  const key = 'assistant:' + options.action;
  const group = document.createElement('div');
  group.className = 'assistant-button ' + (options.className ?? '');
  const main = document.createElement('button');
  main.type = 'button';
  main.className = 'assistant-main';
  const pick = document.createElement('button');
  pick.type = 'button';
  pick.className = 'assistant-pick';
  pick.append(icon('caret'));
  pick.setAttribute('aria-label', t('assistant.pick.label'));
  group.append(main, pick);
  let assistants: Assistant[] = [];
  let chosen: Assistant | undefined;
  let busy = false;

  function render() {
    chosen = assistants.find(assistant => assistant.id === localStorage.getItem(key)) ?? assistants[0];
    // The chosen assistant's own mark, with a small sparkle telling it is an AI action.
    const mark = document.createElement('span');
    mark.className = 'assistant-mark';
    mark.append(icon(chosen ? assistantIcon(chosen.id) : 'sparkles'));
    if (chosen) {
      const spark = document.createElement('span');
      spark.className = 'assistant-spark';
      spark.append(icon('sparkles'));
      mark.append(spark);
    }
    main.replaceChildren(mark);
    if (options.label) main.append(chosen ? options.label(chosen) : options.label({ id: 'claude', name: t('assistant.fallbackName'), path: null, cloud: true }));
    // Model and effort are listed only in the menu, to keep the button short.
    const profile = chosen ? aiProfile(chosen.id, options.level) : undefined;
    main.title = chosen
      ? (options.label
        ? t('assistant.button.withLabel', { label: options.label(chosen), name: chosen.name, profile: profile!.label })
        : t('assistant.button.use', { name: chosen.name, profile: profile!.label }))
      : t('assistant.none.hint');
    main.setAttribute('aria-label', main.title);
    pick.title = chosen ? t('assistant.pick.title', { name: chosen.name }) : t('assistant.pick.none');
    group.dataset.empty = String(!chosen);
    update();
  }

  function update() {
    main.disabled = busy || !chosen || group.dataset.blocked === 'true';
    pick.disabled = busy;
    group.classList.toggle('working', busy);
  }

  main.onclick = async () => {
    if (!chosen || main.disabled) return;
    busy = true;
    update();
    try { await options.run(chosen, main); }
    finally { busy = false; update(); }
  };
  pick.onclick = () => {
    const box = group.getBoundingClientRect();
    const items: MenuItem[] = assistants.map(assistant => ({
      label: assistant.name,
      icon: assistantIcon(assistant.id),
      hint: (assistant.id === chosen?.id ? '✓ ' : '') + aiProfile(assistant.id, options.level).label,
      action: () => { localStorage.setItem(key, assistant.id); render(); },
    }));
    if (!items.length) items.push({ label: t('assistant.menu.none'), action: () => {}, disabled: true });
    items.push({ separator: true }, { label: t('assistant.menu.settings'), icon: 'settings', action: () => document.dispatchEvent(new CustomEvent('open-settings', { detail: 'ai' })) });
    showContextMenu(box.left, box.bottom + 4, items);
  };

  const load = () => {
    if (!group.isConnected && assistants.length) { refreshers.delete(load); return; }
    void availableAssistants().then(found => {
      assistants = options.agentsOnly ? found.filter(assistant => assistant.id !== 'ollama') : found;
      render();
    }).catch(() => render());
  };
  refreshers.add(load);
  load();
  render();

  return {
    element: group,
    /** Model and effort for the chosen assistant. */
    profile: () => (chosen ? aiProfile(chosen.id, options.level) : undefined),
    /** Disables the main action, e.g. when there is nothing to send. */
    setBlocked(blocked: boolean, reason = '') {
      group.dataset.blocked = String(blocked);
      if (blocked && reason) main.title = reason;
      else if (!blocked) render();
      update();
    },
  };
}

import { invoke } from '@tauri-apps/api/core';
import { icon, type Icon } from './icons';
import { showContextMenu, type MenuItem } from './context-menu';
import { onSettingsChange, settings, type AiProviderId } from './settings';
import { aiProfile, levelNames, type Level } from './ai-profiles';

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

/** Asks before code leaves the computer, when the setting requires it. */
export function confirmCloud(assistant: Assistant, what: string) {
  return !assistant.cloud || !settings().ai.confirmCloud
    || window.confirm(`${what} verrà inviato a ${assistant.name}: il codice esce dal computer. Procedere?\n\nPuoi disattivare questa domanda nelle Impostazioni.`);
}

type Options = {
  /** Remembers the chosen assistant separately for each action. */
  action: string;
  /** Text of the main button for the chosen assistant; omit for an icon-only button. */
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
  pick.setAttribute('aria-label', 'Scegli l’assistente');
  group.append(main, pick);
  /** Model and effort in use, for the caller to show near the button. */
  const caption = document.createElement('span');
  caption.className = 'assistant-caption';
  const captionText = document.createElement('span');
  caption.append(captionText);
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
    if (options.label) main.append(chosen ? options.label(chosen) : options.label({ id: 'claude', name: 'un agente', path: null, cloud: true }));
    const profile = chosen ? aiProfile(chosen.id, options.level) : undefined;
    if (options.label && chosen) {
      const detail = document.createElement('small');
      detail.className = 'assistant-detail';
      detail.textContent = profile!.label;
      main.append(detail);
    }
    captionText.textContent = chosen ? `${chosen.name} · ${profile!.label}` : '';
    caption.hidden = !chosen;
    caption.title = chosen ? `Livello ${levelNames[options.level].toLowerCase()}: ${profile!.label}` : '';
    main.title = chosen
      ? (options.label ? options.label(chosen) : 'Usa ' + chosen.name) + ' · ' + profile!.label
      : 'Nessun assistente disponibile: installalo o attivalo nelle Impostazioni';
    main.setAttribute('aria-label', main.title);
    pick.title = chosen ? 'Assistente: ' + chosen.name + ' · cambia' : 'Nessun assistente';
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
    if (!items.length) items.push({ label: 'Nessun assistente disponibile', action: () => {}, disabled: true });
    items.push({ separator: true }, { label: 'Impostazioni degli assistenti…', icon: 'settings', action: () => document.dispatchEvent(new CustomEvent('open-settings', { detail: 'ai' })) });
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
    caption,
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

import { Channel, invoke } from '@tauri-apps/api/core';
import { icon } from './icons';
import { closePanel, onPanelChange, panelOpen, panelView, showPanel } from './bottom-panel';
import { terminalFontFamily, onSettingsChange, settings } from './settings';
import { availableAssistants } from './assistant-picker';
import { errorText, t } from './i18n';
import type { Terminal } from '@xterm/xterm';

let terminalLibrary: Promise<typeof import('@xterm/xterm')> | undefined;

function loadTerminal() {
  terminalLibrary ??= Promise.all([
    import('@xterm/xterm'),
    import('@xterm/xterm/css/xterm.css'),
  ]).then(([library]) => library).catch(error => {
    terminalLibrary = undefined;
    throw error;
  });
  return terminalLibrary;
}

const labels = { shell: t('terminal.shell'), codex: 'Codex', claude: 'Claude Code', cursor: 'Cursor' };
type Program = keyof typeof labels;
export type Agent = Exclude<Program, 'shell'>;
export type AgentStatus = 'ready' | 'working' | 'waiting';
export type AgentSession = { worktree: string; agent: Agent; status?: AgentStatus };
const statusLabels: Record<AgentStatus, string> = {
  ready: t('agent.state.ready'),
  working: t('agent.state.working'),
  waiting: t('agent.state.waiting'),
};
type Session = {
  id: string;
  worktree: string;
  program: Program;
  element: HTMLDivElement;
  terminal: Terminal;
  opening: Promise<void>;
  observer: ResizeObserver;
  ended: boolean;
  status?: AgentStatus;
};

const sessions = new Map<string, Session>();
const shown = new Map<string, Program>();
let counter = 0;
let refresh = () => {};
let currentPath: string | undefined;
let viewRevision = 0;

export function agentSessions(): AgentSession[] {
  return [...sessions.values()].flatMap(session => session.program !== 'shell' && !session.ended
    ? [{ worktree: session.worktree, agent: session.program, status: session.status }]
    : []);
}

export function selectAgent(session: AgentSession) {
  shown.set(session.worktree, session.agent);
}

function announceAgents() {
  document.dispatchEvent(new Event('agent-sessions-change'));
}

onPanelChange(() => refresh());

const pendingPrompts = new Map<string, string>();
const pendingProfiles = new Map<string, { model?: string; effort?: string }>();
let openProgram: ((program: Program) => void) | undefined;
const pendingLaunches = new Map<string, Set<Program>>();

function queueLaunch(worktree: string, program: Program) {
  const programs = pendingLaunches.get(worktree) ?? new Set<Program>();
  programs.add(program);
  pendingLaunches.set(worktree, programs);
}

function clearLaunch(worktree: string, program: Program) {
  const programs = pendingLaunches.get(worktree);
  programs?.delete(program);
  if (!programs?.size) pendingLaunches.delete(worktree);
}

/** Opens a shell or an agent session in `worktree` without sending any instruction. */
export function openSession(worktree: string, program: Program) {
  shown.set(worktree, program);
  if (!sessions.has(JSON.stringify([worktree, program]))) queueLaunch(worktree, program);
  showPanel('terminal');
  if (currentPath === worktree) openProgram?.(program);
}

/**
 * Gives `prompt` to an agent working in `worktree`: a running session receives it
 * as typed input, otherwise a new session starts with it as first instruction.
 */
export function runAgentTask(worktree: string, agent: Agent, prompt: string, profile?: { model?: string; effort?: string }): 'new' | 'existing' {
  const identity = JSON.stringify([worktree, agent]);
  const session = sessions.get(identity);
  shown.set(worktree, agent);
  showPanel('terminal');
  if (session && !session.ended) {
    const text = prompt.replace(/\s*\n\s*/g, ' ');
    void session.opening
      .then(() => invoke('write_terminal', { id: session.id, data: text }))
      .then(() => new Promise(resolve => window.setTimeout(resolve, 120)))
      .then(() => invoke('write_terminal', { id: session.id, data: '\r' }))
      .catch(() => {});
    session.terminal.focus();
    refresh();
    return 'existing';
  }
  if (session) destroy(identity);
  pendingPrompts.set(identity, prompt);
  if (profile) pendingProfiles.set(identity, profile);
  queueLaunch(worktree, agent);
  if (currentPath === worktree) openProgram?.(agent);
  return 'new';
}

function terminalOptions() {
  const light = document.documentElement.dataset.theme === 'light';
  return {
    fontSize: settings().codeSize + 1,
    fontFamily: terminalFontFamily(),
    theme: light
      ? { background: '#fbfbfc', foreground: '#1c1c1f', cursor: '#1c1c1f', selectionBackground: '#c9dcf5' }
      : { background: '#0b0b0c', foreground: '#e6e6e6', cursor: '#e6e6e6', selectionBackground: '#3a3f4b' },
  };
}

/** Agents installed and enabled in the settings; the others get no tab unless a session is open. */
let allowedAgents = new Set<Agent>();
function loadAllowedAgents() {
  void availableAssistants().then(found => {
    allowedAgents = new Set(found.map(assistant => assistant.id).filter((id): id is Agent => id !== 'ollama'));
    refresh();
  }).catch(() => {});
}
loadAllowedAgents();
onSettingsChange(loadAllowedAgents);

// Font, size and theme changes apply to the open sessions too.
onSettingsChange(() => {
  const options = terminalOptions();
  for (const session of sessions.values()) {
    session.terminal.options.fontSize = options.fontSize;
    session.terminal.options.fontFamily = options.fontFamily;
    session.terminal.options.theme = options.theme;
  }
});

export function showTerminal(host: HTMLElement, path?: string) {
  const revision = ++viewRevision;
  currentPath = path;
  openProgram = undefined;
  for (const session of sessions.values()) session.element.hidden = true;
  const controls = document.getElementById('terminal-tabs')!;
  const extra = document.getElementById('terminal-actions')!;
  controls.replaceChildren();
  extra.replaceChildren();
  refresh = () => {};
  if (!path) return;
  const worktree = path;
  const key = (program: Program) => JSON.stringify([worktree, program]);
  const tabs = (Object.keys(labels) as Program[]).map(program => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'panel-tab';
    button.setAttribute('role', 'tab');
    button.onclick = () => select(program);
    return { program, button };
  });
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'icon-button';
  close.append(icon('remove'));
  close.title = t('terminal.close');
  close.setAttribute('aria-label', t('terminal.close'));
  const error = document.createElement('span');
  error.className = 'panel-error';
  error.setAttribute('role', 'alert');
  controls.append(...tabs.map(tab => tab.button));
  extra.append(error, close);
  const warn = (reason: unknown) => { error.textContent = errorText(reason); };

  function update() {
    const program = shown.get(worktree);
    const visible = panelOpen() && panelView() === 'terminal';
    for (const tab of tabs) {
      const session = sessions.get(key(tab.program));
      const label = labels[tab.program];
      const selected = program === tab.program && !!session;
      const status = session?.status;
      const state = session?.ended ? t('terminal.ended') : status ? statusLabels[status] : null;
      const live = !!session && !session.ended;
      tab.button.replaceChildren(icon(tab.program === 'shell' ? 'terminal' : tab.program), label);
      // Visible state next to the name: a dot, plus words when the agent waits for you.
      if (live && tab.program !== 'shell') {
        const badge = document.createElement('span');
        badge.className = 'panel-tab-status';
        if (status === 'waiting') badge.textContent = t('terminal.waitingBadge');
        tab.button.append(badge);
      }
      tab.button.title = !session ? t('terminal.tab.open', { label })
        : t(live ? (state ? 'terminal.tab.titleLiveState' : 'terminal.tab.titleLive') : (state ? 'terminal.tab.titleState' : 'terminal.tab.title'), { label, state: state ?? '' });
      tab.button.classList.toggle('idle', !session);
      tab.button.dataset.session = !session ? 'none' : live ? 'live' : 'ended';
      if (tab.program !== 'shell' && live) {
        tab.button.dataset.agentStatus = status ?? 'open';
      } else {
        delete tab.button.dataset.agentStatus;
      }
      tab.button.hidden = tab.program !== 'shell' && !session && !allowedAgents.has(tab.program);
      tab.button.setAttribute('aria-selected', String(selected && visible));
      if (session) session.element.hidden = !selected;
    }
    close.hidden = !visible || !program || !sessions.has(key(program));
    if (!visible) error.textContent = '';
  }

  function select(program: Program) {
    error.textContent = '';
    const identity = key(program);
    const session = sessions.get(identity);
    if (session) {
      if (shown.get(worktree) === program && panelOpen() && panelView() === 'terminal') {
        closePanel();
        return;
      }
      shown.set(worktree, program);
      showPanel('terminal');
      if (!session.ended) session.terminal.focus();
      update();
      return;
    }
    queueLaunch(worktree, program);
    shown.set(worktree, program);
    showPanel('terminal');
    void start(program);
  }

  async function start(program: Program) {
    const identity = key(program);
    let TerminalClass: typeof Terminal;
    try {
      TerminalClass = (await loadTerminal()).Terminal;
    } catch (reason) {
      if (revision !== viewRevision || !pendingLaunches.get(worktree)?.has(program)) return;
      clearLaunch(worktree, program);
      warn(reason);
      return;
    }
    if (revision !== viewRevision || !pendingLaunches.get(worktree)?.has(program)) return;
    clearLaunch(worktree, program);
    if (sessions.has(identity)) { update(); return; }
    const id = String(++counter);
    const element = document.createElement('div');
    element.className = 'terminal-panel';
    host.append(element);
    const terminal = new TerminalClass({ ...terminalOptions(), convertEol: false });
    terminal.open(element);
    const channel = new Channel<number[] | null>();
    channel.onmessage = bytes => {
      const live = sessions.get(identity);
      if (live?.id !== id) return;
      if (bytes === null) {
        live.ended = true;
        if (program !== 'shell') announceAgents();
        terminal.options.disableStdin = true;
        terminal.writeln('\r\n' + t('terminal.sessionEnded'));
        if (currentPath === worktree) refresh();
        void live.opening.then(() => invoke('close_terminal', { id })).catch(() => {});
      } else {
        terminal.write(Uint8Array.from(bytes));
      }
    };
    const status = new Channel<AgentStatus>();
    status.onmessage = value => {
      const live = sessions.get(identity);
      if (live?.id !== id || live.ended) return;
      live.status = value;
      announceAgents();
      if (currentPath === worktree) refresh();
    };
    const prompt = pendingPrompts.get(identity);
    const profile = pendingProfiles.get(identity);
    pendingPrompts.delete(identity);
    pendingProfiles.delete(identity);
    const opening = invoke<void>('open_terminal', { path: worktree, id, program, prompt, model: profile?.model, effort: profile?.effort, output: channel, status });
    terminal.onData(data => void opening.then(() => invoke('write_terminal', { id, data })).catch(warn));
    const measure = document.createElement('canvas').getContext('2d')!;
    const cellWidth = () => {
      measure.font = `${terminal.options.fontSize}px ${terminal.options.fontFamily}`;
      return measure.measureText('M').width;
    };
    const observer = new ResizeObserver(([entry]) => {
      const live = sessions.get(identity);
      if (!live || live.ended || element.hidden || !entry.contentRect.width) return;
      const cols = Math.max(2, Math.floor((entry.contentRect.width - 12) / cellWidth()));
      const cell = (terminal as unknown as { _core?: { _renderService?: { dimensions?: { css?: { cell?: { height?: number } } } } } })
        ._core?._renderService?.dimensions?.css?.cell?.height || 17;
      const rows = Math.max(4, Math.floor((entry.contentRect.height - 4) / cell));
      if (terminal.cols === cols && terminal.rows === rows) return;
      terminal.resize(cols, rows);
      void opening.then(() => invoke('resize_terminal', { id, cols, rows })).catch(warn);
    });
    observer.observe(element);
    sessions.set(identity, { id, worktree, program, element, terminal, opening, observer, ended: false });
    void opening.then(() => {
      if (program !== 'shell') announceAgents();
      if (currentPath === worktree && sessions.get(identity)?.id === id && !element.hidden) terminal.focus();
    }).catch(reason => {
      if (sessions.get(identity)?.id !== id) return;
      destroy(identity);
      if (currentPath === worktree) {
        refresh();
        warn(reason);
      }
    });
    update();
  }

  close.onclick = () => {
    const program = shown.get(worktree);
    if (!program) return;
    const identity = key(program);
    const session = sessions.get(identity);
    if (!session) return;
    destroy(identity);
    const next = (Object.keys(labels) as Program[]).find(other => sessions.has(key(other)));
    if (next) shown.set(worktree, next);
    // Last session of this repository closed: nothing left to show, so the panel collapses.
    else { shown.delete(worktree); closePanel(); }
    update();
    void session.opening.then(() => invoke('close_terminal', { id: session.id })).catch(warn);
  };
  refresh = update;
  openProgram = program => { if (!sessions.has(key(program))) void start(program); else update(); };
  const pending = pendingLaunches.get(worktree);
  if (pending?.size) {
    showPanel('terminal');
    for (const program of pending) openProgram(program);
  }
  // Switching to a repository with nothing open in the terminal: collapse the panel instead of showing a black area.
  const hasSession = !!pending?.size || tabs.some(tab => sessions.has(key(tab.program)) || pendingPrompts.has(key(tab.program)));
  if (panelOpen() && panelView() === 'terminal' && !hasSession) closePanel();
  update();
}

function destroy(key: string) {
  const session = sessions.get(key);
  if (!session) return;
  session.observer.disconnect();
  session.terminal.dispose();
  session.element.remove();
  sessions.delete(key);
  if (session.program !== 'shell') announceAgents();
}

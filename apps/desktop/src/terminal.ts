import { Channel, invoke } from '@tauri-apps/api/core';
import { icon } from './icons';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';

const labels = { shell: 'Terminale', codex: 'Codex', claude: 'Claude Code' };
type Program = keyof typeof labels;
export type Agent = Exclude<Program, 'shell'>;
export type AgentStatus = 'ready' | 'working' | 'waiting';
export type AgentSession = { worktree: string; agent: Agent; status?: AgentStatus };
const statusLabels: Record<AgentStatus, string> = {
  ready: 'Pronto',
  working: 'Sta lavorando',
  waiting: 'In attesa di te',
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

export function showTerminal(host: HTMLElement, path?: string) {
  currentPath = path;
  for (const session of sessions.values()) session.element.hidden = true;
  const controls = host.querySelector('div')!;
  controls.replaceChildren();
  refresh = () => {};
  if (!path) return;
  const worktree = path;
  const key = (program: Program) => JSON.stringify([worktree, program]);
  const tabs = (Object.keys(labels) as Program[]).map(program => {
    const button = document.createElement('button');
    button.onclick = () => select(program);
    return { program, button };
  });
  const close = document.createElement('button');
  close.textContent = 'Chiudi sessione';
  const error = document.createElement('span');
  error.setAttribute('role', 'alert');
  controls.append(...tabs.map(tab => tab.button), close, error);
  const warn = (reason: unknown) => { error.textContent = String(reason); };

  function update() {
    const program = shown.get(worktree);
    for (const tab of tabs) {
      const session = sessions.get(key(tab.program));
      const label = labels[tab.program];
      const selected = program === tab.program && !!session;
      const status = session?.status;
      const state = session?.ended ? 'Terminata' : status ? statusLabels[status] : null;
      tab.button.replaceChildren(icon(tab.program === 'shell' ? 'terminal' : tab.program),
        !session ? 'Apri ' + label : state ? label + ' · ' + state : label);
      tab.button.dataset.agentStatus = session?.ended ? '' : status ?? '';
      tab.button.setAttribute('aria-pressed', String(selected));
      if (session) session.element.hidden = !selected;
    }
    close.hidden = !program || !sessions.has(key(program));
  }

  function select(program: Program) {
    error.textContent = '';
    const identity = key(program);
    const session = sessions.get(identity);
    if (session) {
      if (shown.get(worktree) === program) shown.delete(worktree);
      else {
        shown.set(worktree, program);
        if (!session.ended) session.terminal.focus();
      }
      update();
      return;
    }
    shown.set(worktree, program);
    const id = String(++counter);
    const element = document.createElement('div');
    element.className = 'terminal-panel';
    host.append(element);
    const terminal = new Terminal({ fontSize: 13, fontFamily: 'monospace', convertEol: false });
    terminal.open(element);
    const channel = new Channel<number[] | null>();
    channel.onmessage = bytes => {
      const live = sessions.get(identity);
      if (live?.id !== id) return;
      if (bytes === null) {
        live.ended = true;
        if (program !== 'shell') announceAgents();
        terminal.options.disableStdin = true;
        terminal.writeln('\r\nSessione terminata.');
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
    const opening = invoke<void>('open_terminal', { path: worktree, id, program, output: channel, status });
    terminal.onData(data => void opening.then(() => invoke('write_terminal', { id, data })).catch(warn));
    const measure = document.createElement('canvas').getContext('2d')!;
    measure.font = '13px monospace';
    const width = measure.measureText('M').width;
    const observer = new ResizeObserver(([entry]) => {
      const live = sessions.get(identity);
      if (!live || live.ended || element.hidden || !entry.contentRect.width) return;
      const cols = Math.max(2, Math.floor((entry.contentRect.width - 12) / width));
      if (terminal.cols === cols) return;
      terminal.resize(cols, 24);
      void opening.then(() => invoke('resize_terminal', { id, cols, rows: 24 })).catch(warn);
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
    shown.delete(worktree);
    update();
    void session.opening.then(() => invoke('close_terminal', { id: session.id })).catch(warn);
  };
  refresh = update;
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

import { icon } from './icons';
import type { Agent, AgentSession } from './terminal';

const agents: Record<Agent, { name: string; shortName: string }> = {
  codex: { name: 'Codex', shortName: 'Codex' },
  claude: { name: 'Claude Code', shortName: 'Claude' },
};
const description = {
  waiting: 'In attesa di te',
  working: 'Sta lavorando',
  ready: 'Pronto',
  open: 'Sessione aperta',
};

function sessionButton(session: AgentSession, label: string, open: (session: AgentSession) => void) {
  const button = document.createElement('button');
  button.type = 'button';
  button.append(icon(session.agent), label);
  button.onclick = () => open(session);
  return button;
}

export function renderAgentBadges(
  container: HTMLElement,
  sessions: AgentSession[],
  worktreeName: (path: string) => string,
  open: (session: AgentSession) => void,
) {
  container.replaceChildren();
  for (const agent of Object.keys(agents) as Agent[]) {
    const matches = sessions.filter(session => session.agent === agent);
    if (!matches.length) continue;
    const { name, shortName } = agents[agent];
    const state = matches.some(session => session.status === 'waiting') ? 'waiting'
      : matches.some(session => session.status === 'working') ? 'working'
      : matches.every(session => session.status === 'ready') ? 'ready' : 'open';
    const label = name + ' · ' + description[state] + (matches.length > 1 ? ' · ' + matches.length + ' sessioni' : '');
    const indicator = matches.length === 1
      ? sessionButton(matches[0], shortName, open)
      : document.createElement('summary');
    indicator.replaceChildren(icon(agent), shortName);
    indicator.className = 'agent-indicator';
    indicator.dataset.agent = agent;
    indicator.dataset.status = state;
    indicator.title = label;
    indicator.setAttribute('aria-label', label);
    if (matches.length === 1) {
      container.append(indicator);
      continue;
    }
    const details = document.createElement('details');
    details.className = 'agent-session-menu';
    const list = document.createElement('div');
    for (const session of matches) {
      list.append(sessionButton(session, worktreeName(session.worktree) + ' · ' + description[session.status ?? 'open'], open));
    }
    details.append(indicator, list);
    container.append(details);
  }
}

export function renderAgentAttention(
  container: HTMLElement,
  sessions: AgentSession[],
  worktreeName: (path: string) => string,
  open: (session: AgentSession) => void,
) {
  const waiting = sessions.filter(session => session.status === 'waiting');
  const expanded = container.querySelector('details')?.open ?? false;
  container.replaceChildren();
  if (!waiting.length) return;
  const details = document.createElement('details');
  details.open = expanded;
  const summary = document.createElement('summary');
  summary.textContent = waiting.length === 1 ? '1 sessione agente in attesa' : waiting.length + ' sessioni agente in attesa';
  details.append(summary);
  for (const session of waiting) {
    details.append(sessionButton(session, agents[session.agent].name + ' · ' + worktreeName(session.worktree), open));
  }
  container.append(details);
}

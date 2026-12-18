import { icon } from './icons';
import { t } from './i18n';
import type { Agent, AgentSession } from './terminal';

const agents: Record<Agent, string> = { codex: 'Codex', claude: 'Claude Code', cursor: 'Cursor' };
const description = {
  waiting: t('agent.state.waiting'),
  working: t('agent.state.working'),
  ready: t('agent.state.ready'),
  open: t('agent.state.open'),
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
    const name = agents[agent];
    const state = matches.some(session => session.status === 'waiting') ? 'waiting'
      : matches.some(session => session.status === 'working') ? 'working'
      : matches.every(session => session.status === 'ready') ? 'ready' : 'open';
    const label = matches.length > 1
      ? t('agent.badge.many', { name, state: description[state], count: matches.length })
      : t('agent.badge.title', { name, state: description[state] });
    const indicator = matches.length === 1
      ? sessionButton(matches[0], name, open)
      : document.createElement('summary');
    indicator.replaceChildren(icon(agent));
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
      list.append(sessionButton(session, t('agent.session.item', { worktree: worktreeName(session.worktree), state: description[session.status ?? 'open'] }), open));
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
  details.className = 'dropdown';
  details.open = expanded;
  const summary = document.createElement('summary');
  summary.textContent = t('agent.attention', { count: waiting.length });
  details.append(summary);
  for (const session of waiting) {
    details.append(sessionButton(session, agents[session.agent] + ' · ' + worktreeName(session.worktree), open));
  }
  container.append(details);
}

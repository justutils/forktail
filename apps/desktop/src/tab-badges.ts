import { icon } from './icons';

export type TabView = 'history' | 'work' | 'submodules' | 'pulls' | 'delivery' | 'worktrees';
export type TabBadge = {
  /** count: number of items · warning: needs attention · danger: failed · success: all good · running: in progress · info: neutral dot */
  kind: 'count' | 'warning' | 'danger' | 'success' | 'running' | 'info';
  /** Shown inside the badge; omit for a dot or an icon. */
  text?: string;
  title: string;
};

/** Small status mark at the end of a workspace tab; `null` removes it, so no news shows nothing. */
export function setTabBadge(view: TabView, badge: TabBadge | null) {
  const tab = document.querySelector<HTMLElement>(`#workspace-views [data-view="${view}"]`);
  if (!tab) return;
  tab.querySelector('.tab-badge')?.remove();
  tab.removeAttribute('data-badge');
  tab.removeAttribute('aria-label');
  if (!badge) return;
  const name = tab.textContent;
  const mark = document.createElement('span');
  mark.className = 'tab-badge';
  mark.dataset.kind = badge.kind;
  mark.title = badge.title;
  if (badge.text) mark.textContent = badge.text;
  else if (badge.kind === 'danger') mark.append(icon('close'));
  else if (badge.kind === 'success') mark.append(icon('check'));
  tab.append(mark);
  tab.dataset.badge = badge.kind;
  tab.setAttribute('aria-label', name + ' · ' + badge.title);
}

import { invoke } from '@tauri-apps/api/core';
import { selectAll, selectedPaths } from './import-selection';
import { showHistory } from './graph';
import { agentSessions, selectAgent, showTerminal, type AgentSession } from './terminal';
import { renderAgentAttention, renderAgentBadges } from './agent-badges';
import { showMerge } from './merge';
import { showChanges } from './changes';
import { showOutput } from './output';
import { showRecovery } from './commit-tools';
import { listWorktrees, showWorktrees } from './linked-worktrees';
import { showMinimal } from './minimal';
import { showCollaboration } from './collaboration';
import { showRollout } from './rollout';
import { decorateIcons, icon, providerLogo } from './icons';
import './style.css';

decorateIcons();

type Project = { path: string; name: string; group: string; provider: string };
type Candidate = Project & { imported: boolean; relative_path: string };
type Mode = 'scan' | 'clone' | 'move' | 'init';

function byId<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const dialog = byId<HTMLDialogElement>('import-dialog');
const pathInput = byId<HTMLInputElement>('folder');
const remote = byId<HTMLInputElement>('remote');
const group = byId<HTMLInputElement>('group');
const confirm = byId<HTMLButtonElement>('confirm');
const choose = byId<HTMLButtonElement>('choose');
let projects: Project[] = [];
let candidates: Candidate[] = [];
let checked = new Set<string>();
let mode: Mode = 'scan';
let scanned = false;
let busy = false;
let active = localStorage.getItem('active-project');
const pendingWorktrees = new Set<string>();
let activeWorktree: string | undefined;
const worktreeProjects = new Map<string, string>();
const worktreeNames = new Map<string, string>();

const workspacePanes = { history: 'history', work: 'working-copy', terminal: 'terminal', delivery: 'delivery' } as const;
type WorkspaceView = keyof typeof workspacePanes;
let workspaceView: WorkspaceView = 'history';
const workspaceButtons = byId('workspace-views').querySelectorAll<HTMLButtonElement>('button');

function showWorkspaceView(view: WorkspaceView) {
  workspaceView = view;
  for (const button of workspaceButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.view === view));
  }
  for (const [key, pane] of Object.entries(workspacePanes)) {
    byId(pane).hidden = key !== view;
  }
}

for (const button of workspaceButtons) {
  button.onclick = () => showWorkspaceView(button.dataset.view as WorkspaceView);
}
document.addEventListener('show-commit-pipelines', () => showWorkspaceView('delivery'));

function openAgent(project: string, session: AgentSession) {
  selectAgent(session);
  showWorkspaceView('terminal');
  active = project;
  localStorage.setItem('active-project', project);
  localStorage.setItem('active-worktree:' + project, session.worktree);
  renderProjects();
}

function updateAgents() {
  const sessions = agentSessions();
  const forProject = (project: string) => sessions.filter(session =>
    session.worktree === project || worktreeProjects.get(session.worktree) === project);
  const name = (path: string) => worktreeNames.get(path) ?? path;
  for (const container of byId('projects').querySelectorAll<HTMLElement>('[data-agents-for]')) {
    const project = container.dataset.agentsFor!;
    renderAgentBadges(container, forProject(project), name, session => openAgent(project, session));
  }
  const project = active;
  renderAgentAttention(byId('agent-attention'), project ? forProject(project) : [], name,
    session => { if (project) openAgent(project, session); });
}
document.addEventListener('agent-sessions-change', updateAgents);

function pendingFor(project: string) {
  return [...pendingWorktrees].filter(path => (worktreeProjects.get(path) ?? path) === project);
}

function updateBadge(badge: HTMLButtonElement, project: string) {
  const count = pendingFor(project).length;
  badge.hidden = count === 0;
  badge.textContent = count > 1 ? '● ' + count : '●';
}
const sidebar = byId('sidebar');
const sidebarToggle = byId('sidebar-toggle');
sidebar.hidden = localStorage.getItem('projects-sidebar') === 'closed';
sidebarToggle.setAttribute('aria-expanded', String(!sidebar.hidden));

function reflectPending(path: string, pending: boolean) {
  if (pending) pendingWorktrees.add(path);
  else pendingWorktrees.delete(path);
  const project = worktreeProjects.get(path) ?? path;
  for (const badge of byId('projects').querySelectorAll<HTMLButtonElement>('[data-pending-for]')) {
    if (badge.dataset.pendingFor === project) updateBadge(badge, project);
  }
}
document.addEventListener('merge-status', event => {
  const result = (event as CustomEvent<{ path: string; pending: boolean }>).detail;
  reflectPending(result.path, result.pending);
});
const collapsed = new Set<string>(JSON.parse(localStorage.getItem('collapsed-project-groups') ?? '[]'));

function providerIcon(provider: string, showName = false): HTMLElement {
  const badge = document.createElement('span');
  badge.className = 'provider';
  badge.dataset.provider = provider;
  badge.append(providerLogo(provider));
  if (showName) {
    const name = document.createElement('span');
    name.className = 'provider-name';
    name.textContent = provider;
    badge.append(name);
  } else {
    badge.setAttribute('role', 'img');
    badge.setAttribute('aria-label', provider);
    badge.title = provider;
  }
  return badge;
}

let projectRevision = 0;

let minimal = localStorage.getItem('client-view') === 'minimal';

function setView(value: boolean) {
  minimal = value;
  localStorage.setItem('client-view', minimal ? 'minimal' : 'full');
  renderProjects();
}

byId('minimal-toggle').onclick = () => setView(true);

async function removeProject(path: string) {
  projects = await invoke<Project[]>('remove_project', { path });
  if (active === path) {
    active = null;
    localStorage.removeItem('active-project');
  }
  renderProjects();
}

function renderProjects() {
  for (const id of ['full-header', 'full-workspace', 'full-footer']) byId(id).hidden = minimal;
  const minimalHost = byId('minimal-view');
  minimalHost.hidden = !minimal;
  if (minimal) {
    projectRevision++;
    activeWorktree = undefined;
    showMerge(byId('merge'), undefined, () => {});
    showTerminal(byId('terminal'));
    showMinimal(minimalHost, projects, {
      clone: () => showDialog('clone'),
      import: () => showDialog('scan'),
      full: () => setView(false),
      remove: removeProject,
    });
    return;
  }
  minimalHost.replaceChildren();

  const nav = byId('projects');
  nav.replaceChildren();
  const grouped = new Map<string, Project[]>();
  for (const project of projects) {
    const entries = grouped.get(project.group) ?? [];
    entries.push(project);
    grouped.set(project.group, entries);
  }
  for (const [name, entries] of grouped) {
    const details = document.createElement('details');
    details.open = !collapsed.has(name);
    details.addEventListener('toggle', () => {
      if (details.open) collapsed.delete(name);
      else collapsed.add(name);
      localStorage.setItem('collapsed-project-groups', JSON.stringify([...collapsed]));
    });
    const summary = document.createElement('summary');
    summary.textContent = name || 'Senza gruppo';
    details.append(summary);
    for (const project of entries) {
      const row = document.createElement('div');
      row.className = 'project-row';
      const button = document.createElement('button');
      button.className = 'project';
      button.setAttribute('aria-pressed', String(active === project.path));
      button.append(providerIcon(project.provider), project.name);
      button.title = project.path;
      button.onclick = () => {
        if (active !== project.path) showWorkspaceView('history');
        active = project.path;
        localStorage.setItem('active-project', project.path);
        renderProjects();
      };
      const menu = document.createElement('details');
      menu.className = 'project-menu';
      const trigger = document.createElement('summary');
      trigger.append(icon('more'));
      trigger.setAttribute('aria-label', 'Azioni per ' + project.name);
      const options = document.createElement('div');
      const move = document.createElement('button');
      move.textContent = 'Sposta in un gruppo…';
      move.onclick = () => {
        menu.open = false;
        showDialog('move', project);
      };
      const remove = document.createElement('button');
      remove.textContent = 'Rimuovi dall’elenco…';
      remove.onclick = async () => {
        if (!window.confirm('Rimuovere «' + project.name + '» dall’elenco? I file resteranno nella cartella.')) return;
        menu.open = false;
        remove.disabled = true;
        try {
          await removeProject(project.path);
        } catch (error) {
          byId('app-error').textContent = String(error);
        } finally {
          remove.disabled = false;
        }
      };
      options.append(move, remove);
      menu.append(trigger, options);
      const badge = document.createElement('button');
      badge.className = 'pending-badge';
      badge.dataset.pendingFor = project.path;
      updateBadge(badge, project.path);
      badge.title = 'Operazione Git in sospeso';
      badge.setAttribute('aria-label', 'Attività da gestire per ' + project.name);
      badge.onclick = () => {
        showWorkspaceView('work');
        active = project.path;
        localStorage.setItem('active-project', project.path);
        const pending = pendingFor(project.path)[0] ?? project.path;
        localStorage.setItem('active-worktree:' + project.path, pending);
        localStorage.setItem('merge-view:' + pending, 'attention');
        renderProjects();
      };
      const agentBadges = document.createElement('div');
      agentBadges.className = 'agent-badges';
      agentBadges.dataset.agentsFor = project.path;
      row.append(button, agentBadges, badge, menu);
      details.append(row);
    }
    nav.append(details);
  }
  updateAgents();
  const project = projects.find(item => item.path === active);
  const revision = ++projectRevision;
  byId('title').textContent = project?.name ?? 'Seleziona un progetto';
  const provider = byId('repository-provider');
  provider.replaceChildren(...(project ? [providerIcon(project.provider, true)] : []));
  const host = byId('worktrees');
  host.replaceChildren();
  renderWorkspace();
  if (!project) return;
  const root = project.path;
  const key = 'active-worktree:' + root;

  async function loadWorktrees(createdBranch?: string) {
    const trees = await listWorktrees(root);
    if (revision !== projectRevision) return;
    for (const tree of trees) {
      worktreeProjects.set(tree.path, root);
      worktreeNames.set(tree.path, tree.branch ?? tree.path);
    }
    updateAgents();
    const preferred = createdBranch ? trees.find(tree => tree.branch === createdBranch)?.path : localStorage.getItem(key);
    const selected = trees.find(tree => tree.path === preferred && tree.available)?.path
      ?? trees.find(tree => tree.path === root && tree.available)?.path
      ?? trees.find(tree => tree.available)?.path;
    if (!selected) { renderWorkspace(root); return; }
    const select = (path: string) => {
      localStorage.setItem(key, path);
      renderWorkspace(path);
      showWorktrees(host, trees, path, select, loadWorktrees);
    };
    select(selected);
  }

  void loadWorktrees().catch(error => {
    if (revision === projectRevision) {
      renderWorkspace(root);
      host.textContent = String(error);
    }
  });
}

function renderWorkspace(path?: string) {
  activeWorktree = path;
  showOutput(path);
  showRecovery(byId('recovery'), path, renderProjects);
  showCollaboration(byId('collaboration'), path);
  showRollout(byId('rollout'), path ? worktreeProjects.get(path) ?? path : undefined);
  byId('path').textContent = path ?? '';
  byId('branch-bar').hidden = !path;
  byId('workspace-views').hidden = !path;
  showWorkspaceView(workspaceView);
  byId('current-branch').textContent = '';
  const setBranch = (branch: string) => { byId('current-branch').textContent = 'Branch corrente: ' + branch; };
  const onCommitOperation = (conflict: boolean) => {
    if (path && conflict) {
      localStorage.setItem('merge-view:' + path, 'conflicts');
      showWorkspaceView('work');
    }
    renderWorkspace(path);
  };
  showHistory(byId('history'), path, setBranch, onCommitOperation);
  showChanges(byId('changes'), byId('branches'), path, renderProjects);
  showTerminal(byId('terminal'), path);
  showMerge(byId('merge'), path, () => {
    showHistory(byId('history'), path, setBranch, onCommitOperation);
    showChanges(byId('changes'), byId('branches'), path, renderProjects);
  });
}

function renderDialog() {
  const results = byId('results');
  results.hidden = !scanned;
  byId('remote-label').hidden = mode !== 'clone';
  remote.required = mode === 'clone';
  pathInput.parentElement!.parentElement!.hidden = mode === 'move';
  pathInput.required = mode !== 'move';
  byId('group-label').hidden = mode === 'scan' && !scanned;
  choose.hidden = mode === 'clone';
  const list = byId('candidates');
  list.replaceChildren();
  if (scanned && candidates.length === 0) list.textContent = 'Nessun repository trovato.';
  for (const candidate of candidates) {
    const label = document.createElement('label');
    label.className = 'candidate';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.disabled = busy || candidate.imported;
    checkbox.checked = candidate.imported || checked.has(candidate.path);
    checkbox.onchange = () => {
      if (checkbox.checked) checked.add(candidate.path);
      else checked.delete(candidate.path);
      updateConfirm();
    };
    const name = document.createElement('span');
    name.textContent = candidate.name;
    name.title = candidate.path;
    name.className = 'candidate-name';
    if (candidate.relative_path !== candidate.name) {
      const location = document.createElement('span');
      location.className = 'candidate-path';
      location.textContent = candidate.relative_path;
      name.append(location);
    }
    label.append(checkbox, providerIcon(candidate.provider, candidate.provider !== 'Git'), name);
    if (candidate.imported) {
      const badge = document.createElement('small');
      badge.textContent = 'Già importato';
      label.append(badge);
    }
    list.append(label);
  }
  for (const id of ['select-all', 'clear-all']) {
    byId<HTMLButtonElement>(id).disabled = busy || !candidates.some(candidate => !candidate.imported);
  }
  for (const control of [pathInput, remote, group, choose, byId<HTMLButtonElement>('cancel'), byId<HTMLButtonElement>('dismiss')]) control.disabled = busy;
  updateConfirm();
}

function updateConfirm() {
  const total = selectedPaths(candidates, checked).length;
  confirm.disabled = busy || (scanned && total === 0);
  confirm.textContent = mode === 'scan'
    ? scanned ? `Importa ${total} repository` : 'Cerca repository'
    : ({ clone: 'Clona', init: 'Crea repository', move: 'Salva gruppo' })[mode];
}

function showDialog(next: Mode, project?: Project) {
  mode = next;
  scanned = false;
  candidates = [];
  checked.clear();
  pathInput.value = project?.path ?? '';
  group.value = project?.group ?? '';
  remote.value = '';
  byId('error').textContent = '';
  byId('dialog-title').textContent = ({ scan: 'Importa repository', clone: 'Clona repository', init: 'Nuovo repository', move: 'Sposta in un gruppo' })[mode];
  byId('folder-label').textContent = mode === 'clone' ? 'Percorso della nuova cartella' : 'Cartella';
  byId('groups').replaceChildren(...[...new Set(projects.map(project => project.group).filter(Boolean))].map(name => {
    const option = document.createElement('option');
    option.value = name;
    return option;
  }));
  renderDialog();
  dialog.showModal();
}

async function scan(folder: string) {
  candidates = await invoke<Candidate[]>('scan_repositories', { folder });
  const direct = candidates.find(candidate => candidate.relative_path === '');
  if (direct) {
    projects = await invoke('import_repositories', { paths: [direct.path], group: '' });
    active = direct.path;
    localStorage.setItem('active-project', direct.path);
    renderProjects();
    dialog.close();
    return;
  }
  checked = selectAll(candidates, false);
  scanned = true;
}

async function run(action: () => Promise<void>) {
  if (busy) return;
  busy = true;
  byId('error').textContent = '';
  renderDialog();
  try {
    await action();
  } catch (error) {
    byId('error').textContent = String(error);
  } finally {
    busy = false;
    renderDialog();
  }
}

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-mode]')) {
  button.onclick = () => {
    const menu = button.closest('details');
    if (menu) menu.open = false;
    showDialog(button.dataset.mode as Mode);
  };
}
for (const id of ['cancel', 'dismiss']) byId(id).onclick = () => dialog.close();
dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
byId('select-all').onclick = () => { checked = selectAll(candidates, true); renderDialog(); };
byId('clear-all').onclick = () => { checked = selectAll(candidates, false); renderDialog(); };
pathInput.oninput = () => { scanned = false; candidates = []; renderDialog(); };
choose.onclick = () => void run(async () => {
  const folder = await invoke<string | null>('choose_folder');
  if (!folder) return;
  pathInput.value = folder;
  if (mode === 'scan') await scan(folder);
});
byId('import-form').onsubmit = event => {
  event.preventDefault();
  void run(async () => {
    const folder = pathInput.value.trim();
    if (mode === 'scan' && !scanned) return scan(folder);
    const args = { group: group.value };
    if (mode === 'init') {
      const [entries, created] = await invoke<[Project[], string]>('initialize_repository', { ...args, destination: folder });
      projects = entries;
      active = created;
      localStorage.setItem('active-project', created);
      renderProjects();
      dialog.close();
      return;
    }
    projects = mode === 'clone'
      ? await invoke('clone_repository', { ...args, url: remote.value.trim(), destination: folder })
      : mode === 'move'
        ? await invoke('move_project', { ...args, path: pathInput.value })
        : await invoke('import_repositories', { ...args, paths: selectedPaths(candidates, checked) });
    if (!active && projects.length) {
      active = projects[0].path;
      localStorage.setItem('active-project', active);
    }
    renderProjects();
    dialog.close();
  });
};
sidebarToggle.onclick = event => {
  sidebar.hidden = !sidebar.hidden;
  localStorage.setItem('projects-sidebar', sidebar.hidden ? 'closed' : 'open');
  (event.currentTarget as HTMLElement).setAttribute('aria-expanded', String(!sidebar.hidden));
};
let checkingPending = false;
async function refreshPendingWorktrees() {
  if (checkingPending || document.hidden) return;
  checkingPending = true;
  try {
    await Promise.all([...pendingWorktrees].filter(path => path !== activeWorktree).map(async path => {
      try {
        const state = await invoke<{ status: string }>('read_merge_state', { path });
        if (path !== activeWorktree) reflectPending(path, state.status !== 'idle');
      } catch {
        // Retry on the next check.
      }
    }));
  } finally {
    checkingPending = false;
  }
}
const refreshPending = () => void refreshPendingWorktrees();
window.addEventListener('focus', refreshPending);
document.addEventListener('visibilitychange', refreshPending);
window.setInterval(refreshPending, 2500);

void invoke<Project[]>('list_projects').then(result => {
  projects = result;
  renderProjects();
  for (const project of projects) {
    if (project.path === active) continue;
    void invoke<{ status: string }>('read_merge_state', { path: project.path })
      .then(state => reflectPending(project.path, state.status !== 'idle'))
      .catch(() => {});
  }
}).catch(error => { byId('app-error').textContent = String(error); });

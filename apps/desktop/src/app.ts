import { invoke } from '@tauri-apps/api/core';
import { mascotPose } from './mascot';
import { selectAll, selectedPaths } from './import-selection';
import { planDrop, type Scan } from './drop-model';
import { showProviderImport } from './provider-import';
import { isRemotePath, providerKey, remoteUrl } from './remote-project';
import { isInside, withoutVerbatimPrefix } from './paths';
import { isFolderName, joinPath, repositoryName } from './clone-target';
import { acceptDroppedFolders } from './drop-folder';
import { showHistory } from './graph';
import { agentSessions, selectAgent, showTerminal, type AgentSession } from './terminal';
import { renderAgentAttention, renderAgentBadges } from './agent-badges';
import { refreshMerge, showMerge } from './merge';
import { showChanges } from './changes';
import { showSyncBar } from './sync-bar';
import { showOutput } from './output';
import { showRecovery } from './commit-tools';
import { listWorktrees, showWorktrees } from './linked-worktrees';
import { folderActions, openFolder } from './folder-actions';
import { fetchOnOpen } from './fetch-on-open';
import { moveNear, moveToGroup, sortedByName, withGroupOrder, withGroupsOrder } from './project-order';
import { showMinimal } from './minimal';
import { showCollaboration, selectCollaborationView } from './collaboration';
import { showRollout } from './rollout';
import { showSubmodules, type Submodule } from './submodules';
import { decorateIcons, icon, providerLogo } from './icons';
import { makeResizable } from './resize';
import { setupPanel, showPanel } from './bottom-panel';
import { setupDropdowns } from './dropdowns';
import { applyDocument, errorText, t } from './i18n';
import { applySettings, onSettingsChange, rowHeight, settings } from './settings';
import { openSettings } from './settings-view';
import { setRowHeight } from './graph-lanes';
import './style.css';

applySettings();
applyDocument();
setupDropdowns();
setRowHeight(rowHeight());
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
const folderName = byId<HTMLInputElement>('name');
const group = byId<HTMLInputElement>('group');
const confirm = byId<HTMLButtonElement>('confirm');
const choose = byId<HTMLButtonElement>('choose');
let projects: Project[] = [];
let candidates: Candidate[] = [];
let checked = new Set<string>();
let mode: Mode = 'scan';
let scanned = false;
let nameEdited = false;
let busy = false;
let active = withoutVerbatimPrefix(localStorage.getItem('active-project'));
const pendingWorktrees = new Set<string>();
let activeWorktree: string | undefined;
const worktreeProjects = new Map<string, string>();
const worktreeNames = new Map<string, string>();

const submoduleParents = new Map<string, { root: string; parent: string; entry: Submodule }>();
const submoduleLists = new Map<string, Submodule[]>();
const expandedSubmodules = new Set<string>(JSON.parse(localStorage.getItem('expanded-repositories') ?? '[]'));
let submodulePath: string | undefined;
const workspacePanes = { history: 'history', work: 'working-copy', delivery: 'delivery', pulls: 'pull-requests', submodules: 'submodules', worktrees: 'worktrees' } as const;
type WorkspaceView = keyof typeof workspacePanes;
let workspaceView: WorkspaceView = 'history';
setupPanel();
const workspaceButtons = byId('workspace-views').querySelectorAll<HTMLButtonElement>('button');

function showWorkspaceView(view: WorkspaceView) {
  workspaceView = view;
  for (const button of workspaceButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.view === view));
  }
  for (const [key, pane] of Object.entries(workspacePanes)) {
    byId(pane).hidden = key !== view;
  }
  if (view === 'pulls' || view === 'delivery') selectCollaborationView(view === 'pulls' ? 'pulls' : 'runs');
}

for (const button of workspaceButtons) {
  button.onclick = () => showWorkspaceView(button.dataset.view as WorkspaceView);
}
document.addEventListener('show-commit-pipelines', () => showWorkspaceView('delivery'));
document.addEventListener('app-error', event => { byId('app-error').textContent = (event as CustomEvent<string>).detail; });
document.addEventListener('open-comparison', event => {
  const source = (event as CustomEvent<string>).detail;
  if (!activeWorktree) return;
  localStorage.setItem('merge-source:' + activeWorktree, source);
  localStorage.setItem('merge-view:' + activeWorktree, 'comparison');
  workspaceView = 'work';
  renderWorkspace(activeWorktree);
});
document.addEventListener('show-merge', () => showWorkspaceView('work'));
document.addEventListener('show-working-copy', () => {
  showWorkspaceView('work');
  const panel = document.querySelector<HTMLDetailsElement>('.changes-panel');
  if (panel) panel.open = true;
});

function openSubmodule(entry: Submodule, parent: string) {
  if (!active || !entry.initialized) return;
  submoduleParents.set(entry.directory, { root: active, parent, entry });
  worktreeProjects.set(entry.directory, active);
  worktreeNames.set(entry.directory, entry.path);
  submodulePath = entry.directory;
  // Keep the branch leading to the open submodule expanded in the sidebar.
  for (let context = submoduleParents.get(entry.directory); context; context = submoduleParents.get(context.parent)) {
    if (submoduleParents.has(context.parent)) expandedNodes.add(context.parent);
  }
  saveExpandedNodes();
  showWorkspaceView('history');
  renderWorkspace(submodulePath);
  updateAgents();
  refreshSubmoduleTree();
}

function showSubmoduleContext(path?: string) {
  const host = byId('submodule-context');
  host.replaceChildren();
  const context = path && path === submodulePath ? submoduleParents.get(path) : undefined;
  host.hidden = !context;
  byId('worktrees-tab').hidden = !!context;
  if (context && workspaceView === 'worktrees') showWorkspaceView('history');
  const project = projects.find(project => project.path === active);
  byId('title').textContent = context?.entry.path ?? project?.name ?? t('app.title.empty');
  const provider = context?.entry.provider ?? project?.provider;
  byId('repository-provider').replaceChildren(...(provider ? [providerIcon(provider, true)] : []));
  if (!context || !path) return;
  const back = document.createElement('button');
  back.textContent = t('app.submodule.back');
  back.onclick = () => {
    submodulePath = submoduleParents.has(context.parent) ? context.parent : undefined;
    showWorkspaceView('submodules');
    renderWorkspace(context.parent);
    refreshSubmoduleTree();
  };
  host.append(back);
  void invoke<SyncCounts>('read_sync_status', { path }).then(status => {
    if (!back.isConnected || activeWorktree !== path || status.branch) return;
    const detached = document.createElement('span');
    detached.className = 'submodule-detached';
    detached.textContent = t('app.head.detached');
    const branch = document.createElement('button');
    branch.textContent = t('app.submodule.createBranch');
    branch.onclick = () => {
      const menu = byId('sync-bar').querySelector<HTMLDetailsElement>('.branch-menu');
      if (menu) menu.open = true;
    };
    host.append(detached, branch);
  }).catch(() => {});
}

const expandedNodes = new Set<string>(JSON.parse(localStorage.getItem('expanded-submodules') ?? '[]'));
const loadingSubmodules = new Set<string>();

function saveExpandedNodes() {
  localStorage.setItem('expanded-submodules', JSON.stringify([...expandedNodes]));
}

/** Loads the submodules of `directory` once, then redraws the sidebar tree. */
function loadNestedSubmodules(directory: string) {
  if (submoduleLists.has(directory) || loadingSubmodules.has(directory)) return;
  loadingSubmodules.add(directory);
  void invoke<Submodule[]>('list_submodules', { path: directory })
    .then(entries => { submoduleLists.set(directory, entries); refreshSubmoduleTree(); })
    .catch(() => { submoduleLists.set(directory, []); })
    .finally(() => loadingSubmodules.delete(directory));
}

/** Redraws every repository's submodule tree, e.g. after opening a submodule or loading a list. */
function refreshSubmoduleTree() {
  for (const tree of byId('projects').querySelectorAll<HTMLDetailsElement>('[data-submodules-for]')) {
    const parent = tree.dataset.parent;
    if (parent) renderSubmoduleTree(tree, parent, submoduleLists.get(parent) ?? []);
  }
}

function submoduleNode(entry: Submodule, parent: string, root: string): HTMLElement {
  const node = document.createElement('div');
  node.className = 'submodule-node';
  const line = document.createElement('div');
  line.className = 'submodule-line';
  const nested = entry.initialized ? submoduleLists.get(entry.directory) : [];
  if (nested === undefined) loadNestedSubmodules(entry.directory);
  const children = nested ?? [];
  const expanded = children.length > 0 && expandedNodes.has(entry.directory);
  node.dataset.expanded = String(expanded);
  if (children.length) {
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'submodule-toggle';
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.setAttribute('aria-label', t(expanded ? 'app.submodule.hide' : 'app.submodule.show', { name: entry.path }));
    toggle.onclick = () => {
      if (expandedNodes.has(entry.directory)) expandedNodes.delete(entry.directory);
      else expandedNodes.add(entry.directory);
      saveExpandedNodes();
      node.replaceWith(submoduleNode(entry, parent, root));
    };
    line.append(toggle);
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'submodule-entry';
  button.title = entry.initialized ? entry.path : t('app.submodule.uninitialized', { path: entry.path });
  button.disabled = !entry.initialized;
  button.setAttribute('aria-current', String(entry.directory === submodulePath));
  button.append(providerLogo(entry.provider), entry.path.slice(entry.path.lastIndexOf('/') + 1));
  const own = changedFiles.get(entry.directory) ?? 0;
  let below = 0;
  for (const [directory, count] of changedFiles) if (isInside(directory, entry.directory)) below += count;
  const shown = expanded ? own : own + below;
  const changes = shown ? changeBadge(shown) : undefined;
  if (changes) changes.title = below ? t('app.changes.withSubmodules', { own: fileCount(own), below: fileCount(below) }) : fileCount(own);
  button.onclick = () => {
    if (active === root) { openSubmodule(entry, parent); return; }
    // Submodule of another repository: select that repository, then open the submodule.
    active = root;
    localStorage.setItem('active-project', root);
    submoduleParents.set(entry.directory, { root, parent, entry });
    worktreeProjects.set(entry.directory, root);
    worktreeNames.set(entry.directory, entry.path);
    submodulePath = entry.directory;
    showWorkspaceView('history');
    renderProjects();
  };
  line.append(button);
  if (changes) line.append(changes);
  node.append(line);
  if (expanded) {
    const box = document.createElement('div');
    box.className = 'submodule-children';
    box.append(...children.map(child => submoduleNode(child, entry.directory, root)));
    node.append(box);
  }
  return node;
}

function renderSubmoduleTree(host: HTMLDetailsElement, parent: string, entries: Submodule[]) {
  host.hidden = entries.length === 0;
  host.dataset.parent = parent;
  const toggle = host.previousElementSibling?.querySelector<HTMLButtonElement>('.repo-toggle');
  if (toggle) {
    toggle.hidden = !entries.length;
    toggle.setAttribute('aria-expanded', String(host.open));
    toggle.title = t('app.submodules.count', { count: entries.length });
  }
  if (!entries.length) return;
  // The summary stays (a <details> needs one) but is hidden: the row's caret toggles the tree.
  const summary = document.createElement('summary');
  summary.textContent = t('app.submodules.summary', { count: entries.length });
  const root = host.dataset.submodulesFor!;
  host.replaceChildren(summary, ...entries.map(entry => submoduleNode(entry, parent, root)));
}

function openAgent(project: string, session: AgentSession) {
  selectAgent(session);
  showPanel('terminal');
  active = project;
  localStorage.setItem('active-project', project);
  const context = submoduleParents.get(session.worktree);
  submodulePath = context?.root === project ? session.worktree : undefined;
  if (!submodulePath) localStorage.setItem('active-worktree:' + project, session.worktree);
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
  badge.textContent = count > 1 ? String(count) : '';
  badge.dataset.count = String(count);
}
const sidebar = byId('sidebar');
const sidebarToggle = byId('sidebar-toggle');
sidebar.hidden = localStorage.getItem('projects-sidebar') === 'closed';
sidebarToggle.setAttribute('aria-expanded', String(!sidebar.hidden));
makeResizable(sidebar, { edge: 'right', key: 'sidebar', min: 180, max: () => Math.min(520, window.innerWidth * .45) });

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

/** Provider mark with a cloud in the top right corner: the repository is registered without a clone. */
function remoteIcon(provider: string): HTMLElement {
  const badge = providerIcon(provider);
  badge.classList.add('remote');
  const cloud = document.createElement('span');
  cloud.className = 'cloud-badge';
  cloud.append(icon('cloud'));
  badge.append(cloud);
  badge.setAttribute('aria-label', t('app.remote.badgeLabel', { provider }));
  badge.title = t('app.remote.badgeTitle', { provider });
  return badge;
}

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

const narrowWindow = () => settings().minimalBelow > 0 && window.innerWidth < settings().minimalBelow;
let narrow = narrowWindow();
// The saved choice is only the user's preference: a narrow window shows the minimal view without overwriting it.
let minimal = narrow || localStorage.getItem('client-view') === 'minimal';

function setView(value: boolean) {
  minimal = value;
  // Choosing the full view in a narrow window lasts until the window crosses the threshold again.
  if (!narrow) localStorage.setItem('client-view', minimal ? 'minimal' : 'full');
  renderProjects();
}

/** Switches view when the window width crosses the automatic minimal threshold. */
function followWindowWidth() {
  const now = narrowWindow();
  if (now === narrow) return;
  narrow = now;
  minimal = narrow || localStorage.getItem('client-view') === 'minimal';
  renderProjects();
}
let resizing = 0;
window.addEventListener('resize', () => {
  window.clearTimeout(resizing);
  resizing = window.setTimeout(followWindowWidth, 150);
});

byId('minimal-toggle').onclick = () => setView(true);
byId('settings-toggle').onclick = () => openSettings();
document.addEventListener('open-settings', event => openSettings((event as CustomEvent).detail));
document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key === ',') { event.preventDefault(); openSettings(); }
});
let lastLayout = '';
let relayout = 0;
let lastFetch = settings().autoFetch;
onSettingsChange(current => {
  followWindowWidth();
  setRowHeight(rowHeight());
  if (current.autoFetch !== lastFetch) {
    lastFetch = current.autoFetch;
    if (!minimal) showSyncBar(byId('sync-bar'), activeWorktree, refreshWorkspace);
  }
  // Row height and fonts change the graph geometry: redraw it once the user stops dragging.
  const layout = [current.density, current.uiSize, current.uiFont].join('|');
  if (layout === lastLayout) return;
  lastLayout = layout;
  window.clearTimeout(relayout);
  relayout = window.setTimeout(() => { if (!minimal) renderWorkspace(activeWorktree); }, 250);
});

/** Registered folders that are currently gone: marked in the list and never opened. */
let missing = new Set<string>();

async function findMissing() {
  return new Set(await invoke<string[]>('missing_folders', { paths: projects.map(project => project.path) }));
}

/** Redraws when a folder disappears or comes back, e.g. deleted from the terminal or a disk plugged in. */
async function checkFolders() {
  const found = await findMissing().catch(() => missing);
  if (found.size === missing.size && [...found].every(path => missing.has(path))) return;
  missing = found;
  renderProjects();
}
window.addEventListener('focus', () => void checkFolders());
window.setInterval(() => { if (!document.hidden) void checkFolders(); }, 5000);

function missingMark() {
  const mark = document.createElement('span');
  mark.className = 'missing-mark';
  mark.setAttribute('role', 'img');
  mark.setAttribute('aria-label', t('app.folder.missing'));
  mark.title = t('app.folder.missing');
  mark.append(icon('alert'));
  return mark;
}

/** Takes the place of the repository views, or gives it back when `project` is undefined. */
/**
 * A repository registered without a clone: only pull requests, pipelines and releases, through the provider's API.
 * The banner offers the clone, which turns the entry into a local repository in the same group and place.
 */
function showRemote(project: Project | undefined) {
  const host = byId('remote-project');
  host.hidden = !project;
  host.replaceChildren();
  const views = byId('workspace-views');
  views.classList.toggle('remote', !!project);
  if (!project) return;
  const url = remoteUrl(project.path) ?? '';
  const key = providerKey(project.provider);
  byId('path').textContent = url;
  views.hidden = false;
  showCollaboration(byId('collaboration'), byId('pull-requests'), project.path, view => showWorkspaceView(view));
  showWorkspaceView(workspaceView === 'delivery' ? 'delivery' : 'pulls');

  const text = document.createElement('p');
  text.append(remoteIcon(project.provider), ' ', t('app.remote.banner', { provider: project.provider }));
  const account = document.createElement('p');
  account.className = 'remote-account';
  account.hidden = true;
  const folder = document.createElement('input');
  folder.placeholder = t('app.remote.destination');
  folder.spellcheck = false;
  folder.setAttribute('aria-label', t('app.remote.cloneFolder'));
  folder.value = (key && localStorage.getItem('provider-import:folder:' + key)) ?? '';
  const protocol = document.createElement('select');
  protocol.setAttribute('aria-label', t('app.remote.cloneWith'));
  protocol.append(new Option('SSH', 'ssh'), new Option('HTTPS', 'https'));
  protocol.value = localStorage.getItem('provider-import:protocol') === 'https' ? 'https' : 'ssh';
  const message = document.createElement('p');
  message.className = 'remote-error';
  message.setAttribute('role', 'alert');
  const browse = document.createElement('button');
  browse.type = 'button';
  browse.textContent = t('common.browse');
  browse.onclick = () => void invoke<string | null>('choose_folder', { title: t('common.chooseFolder') }).then(chosen => {
    if (chosen) { folder.value = chosen; update(); }
  }).catch(error => { message.textContent = errorText(error); });
  const clone = document.createElement('button');
  clone.type = 'button';
  clone.className = 'primary';
  clone.textContent = t('app.remote.clone');
  const update = () => { clone.disabled = !folder.value.trim(); };
  folder.oninput = update;
  update();
  clone.onclick = async () => {
    const target = folder.value.trim();
    message.textContent = '';
    for (const control of [clone, browse, folder, protocol]) control.disabled = true;
    clone.textContent = t('app.remote.cloning');
    try {
      const [entries, found] = await invoke<[Project[], string]>('clone_remote_project', { path: project.path, folder: target, ssh: protocol.value === 'ssh' });
      if (key) localStorage.setItem('provider-import:folder:' + key, target);
      localStorage.setItem('provider-import:protocol', protocol.value);
      projects = entries;
      if (active === project.path) {
        active = found;
        localStorage.setItem('active-project', found);
      }
      showWorkspaceView(settings().openView);
      renderProjects();
    } catch (error) {
      message.textContent = errorText(error);
      for (const control of [browse, folder, protocol]) control.disabled = false;
      clone.textContent = t('app.remote.clone');
      update();
    }
  };
  const actions = document.createElement('div');
  actions.className = 'remote-actions';
  actions.append(folder, browse, protocol, clone);
  host.append(text, account, actions, message);

  void invoke<{ accounts: { provider: string; source: string | null }[] }>('read_accounts').then(({ accounts }) => {
    if (!host.isConnected || active !== project.path) return;
    if (accounts.some(entry => entry.provider === key && entry.source)) return;
    const open = document.createElement('button');
    open.type = 'button';
    open.textContent = t('settings.open');
    open.onclick = () => document.dispatchEvent(new CustomEvent('open-settings', { detail: 'account' }));
    account.replaceChildren(t('app.remote.noAccount', { provider: project.provider }), ' ', open);
    account.hidden = false;
    host.classList.add('offline');
  }).catch(() => {});
}

function showMissing(project: Project | undefined) {
  const host = byId('missing-folder');
  host.hidden = !project;
  host.parentElement!.classList.toggle('missing', !!project);
  host.replaceChildren();
  if (!project) return;
  const title = document.createElement('h2');
  title.textContent = t('app.missing.title');
  const path = document.createElement('code');
  path.textContent = project.path;
  const text = document.createElement('p');
  text.textContent = t('app.missing.text');
  const message = document.createElement('p');
  message.className = 'missing-error';
  message.setAttribute('role', 'alert');
  const locate = document.createElement('button');
  locate.type = 'button';
  locate.className = 'primary';
  locate.textContent = t('app.missing.locate');
  locate.onclick = async () => {
    message.textContent = '';
    try {
      const folder = await invoke<string | null>('choose_folder', { title: t('common.chooseFolder') });
      if (!folder) return;
      const [entries, found] = await invoke<[Project[], string]>('relocate_project', { path: project.path, folder });
      projects = entries;
      if (active === project.path) {
        active = found;
        localStorage.setItem('active-project', found);
      }
      missing = await findMissing();
      renderProjects();
    } catch (error) {
      message.textContent = errorText(error);
    }
  };
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.textContent = t('app.missing.retry');
  retry.onclick = () => void checkFolders();
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.textContent = t('app.project.remove');
  remove.onclick = () => {
    if (!window.confirm(t('app.project.removeConfirm', { name: project.name }))) return;
    void removeProject(project.path).catch(error => { window.alert(errorText(error)); });
  };
  const actions = document.createElement('div');
  actions.className = 'actions';
  actions.append(locate, retry, remove);
  host.append(missingMark(), title, path, text, actions, message);
}

async function removeProject(path: string) {
  projects = await invoke<Project[]>('remove_project', { path });
  if (active === path) {
    active = null;
    localStorage.removeItem('active-project');
  }
  renderProjects();
}

/** Saves a new order for the repositories of one group; the other groups keep their places. */
async function saveGroupOrder(group: string, order: string[]) {
  await saveOrder(withGroupOrder(projects, group, order));
}

async function saveOrder(next: Project[]) {
  try {
    projects = await invoke<Project[]>('reorder_projects', { order: next.map(project => project.path) });
  } catch (error) {
    byId('app-error').textContent = errorText(error);
    return;
  }
  // Only the list changed: the repository views stay as they are.
  renderSidebar();
}

/** A repository dropped next to another one, or on a group name (then it goes at the end of that group). */
async function saveMove(path: string, group: string, target: string | undefined, after: boolean) {
  const next = moveToGroup(projects, path, group, target, after);
  const same = next.every((project, index) => project.path === projects[index].path && project.group === projects[index].group);
  if (same) return;
  if (projects.find(project => project.path === path)?.group !== group) {
    try {
      projects = await invoke<Project[]>('move_project', { path, group });
    } catch (error) {
      byId('app-error').textContent = errorText(error);
      return;
    }
  }
  await saveOrder(next);
}

/**
 * Drag `item` by its `handle` onto one of the `targets`: before or after them, or into a group name
 * (a `summary`). Pointer based, so it also works where the webview captures drag and drop for files.
 * A click that ends a drag is swallowed.
 */
function dragToReorder(item: HTMLElement, handle: HTMLElement, targets: () => HTMLElement[], onDrop: (target: HTMLElement, after: boolean) => void) {
  handle.addEventListener('pointerdown', down => {
    const control = (down.target as Element).closest('button');
    // Buttons inside the handle (the A→Z one on a group) keep their own click.
    if (down.button !== 0 || (control && control !== handle && handle.contains(control))) return;
    if (!targets().some(each => each !== item)) return;
    const startY = down.clientY;
    let dragging = false;
    let target: HTMLElement | null = null;
    let after = false;
    const clear = () => { for (const each of targets()) each.classList.remove('drop-before', 'drop-after', 'drop-into'); };
    const move = (event: PointerEvent) => {
      if (!dragging && Math.abs(event.clientY - startY) < 6) return;
      if (!dragging) { dragging = true; item.classList.add('dragging'); document.body.classList.add('reordering'); }
      // Nothing outside the sidebar gets selected while the pointer travels over it.
      window.getSelection()?.removeAllRanges();
      clear();
      target = null;
      for (const other of targets()) {
        if (other === item) continue;
        const box = other.getBoundingClientRect();
        if (event.clientY >= box.top && event.clientY <= box.bottom) {
          target = other;
          after = event.clientY > box.top + box.height / 2;
          other.classList.add(other.tagName === 'SUMMARY' ? 'drop-into' : after ? 'drop-after' : 'drop-before');
          break;
        }
      }
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      item.classList.remove('dragging');
      document.body.classList.remove('reordering');
      clear();
      if (!dragging) return;
      // The click that follows the drag must not select the repository or fold the group.
      const swallow = (event: Event) => { event.stopPropagation(); event.preventDefault(); };
      window.addEventListener('click', swallow, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener('click', swallow, { capture: true }));
      if (target) onDrop(target, after);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  });
}

/** Where a repository can be dropped: next to any other one, or on a group name. */
function repositoryTargets() {
  return [...byId('projects').querySelectorAll<HTMLElement>('.project-row, details[data-group] > summary')];
}

function renderProjects() {
  for (const id of ['full-header', 'full-workspace', 'full-footer']) byId(id).hidden = minimal;
  const minimalHost = byId('minimal-view');
  minimalHost.hidden = !minimal;
  if (minimal) {
    projectRevision++;
    activeWorktree = undefined;
    showChanges(byId('changes'), undefined, () => {});
    showMerge(byId('merge'), undefined, () => {});
    showTerminal(byId('terminal'));
    showCollaboration(byId('collaboration'), byId('pull-requests'));
    showMinimal(minimalHost, projects.filter(project => !isRemotePath(project.path)), {
      missing,
      clone: () => showDialog('clone'),
      import: () => showDialog('scan'),
      full: () => setView(false),
      remove: removeProject,
    });
    return;
  }
  minimalHost.replaceChildren();
  renderSidebar();
  showRepository();
}

/** The repository list, redrawn on its own when only the order or the groups change. */
function renderSidebar() {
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
    const groupName = name;
    const label = document.createElement('span');
    label.textContent = name || t('app.group.none');
    summary.append(label);
    // Sort the repositories of this group alphabetically.
    if (entries.length > 1) {
      const sort = document.createElement('button');
      sort.type = 'button';
      sort.className = 'group-sort';
      sort.append(icon('sortAz'));
      sort.title = t('app.group.sortTitle');
      sort.setAttribute('aria-label', name ? t('app.group.sortNamed', { name }) : t('app.group.sortUngrouped'));
      sort.onclick = event => {
        event.preventDefault();
        event.stopPropagation();
        void saveGroupOrder(groupName, sortedByName(entries, project => project.name).map(project => project.path));
      };
      summary.append(sort);
    }
    details.append(summary);
    details.dataset.group = name;
    dragToReorder(details, summary, () => [...nav.querySelectorAll<HTMLElement>(':scope > details')], (target, after) =>
      void saveOrder(withGroupsOrder(projects, moveNear([...grouped.keys()], groupName, target.dataset.group!, after))));
    for (const project of entries) {
      const row = document.createElement('div');
      row.className = 'project-row';
      const button = document.createElement('button');
      button.className = 'project';
      button.setAttribute('aria-pressed', String(active === project.path));
      const name = document.createElement('span');
      name.className = 'project-name';
      name.textContent = project.name;
      const gone = missing.has(project.path);
      const cloud = isRemotePath(project.path);
      row.classList.toggle('missing', gone);
      row.classList.toggle('remote', cloud);
      if (cloud) row.dataset.provider = providerKey(project.provider) ?? '';
      const sync = document.createElement('span');
      sync.className = 'sync-badge';
      if (!gone && !cloud) sync.dataset.syncFor = project.path;
      sync.hidden = true;
      button.append(gone ? missingMark() : cloud ? remoteIcon(project.provider) : providerIcon(project.provider), name);
      button.title = cloud ? [project.name, remoteUrl(project.path), t('app.remote.notCloned')].join('\n')
        : [project.name, project.path, ...(gone ? [t('app.folder.missing')] : [])].join('\n');
      button.onclick = () => {
        if (active !== project.path || submodulePath) showWorkspaceView(settings().openView);
        submodulePath = undefined;
        active = project.path;
        localStorage.setItem('active-project', project.path);
        renderProjects();
      };
      const menu = document.createElement('details');
      menu.className = 'project-menu';
      const trigger = document.createElement('summary');
      trigger.append(icon('more'));
      trigger.setAttribute('aria-label', t('app.project.actions', { name: project.name }));
      const options = document.createElement('div');
      const reveal = document.createElement('button');
      reveal.textContent = t('app.project.open');
      reveal.onclick = () => {
        menu.open = false;
        void openFolder(project.path);
      };
      const move = document.createElement('button');
      move.textContent = t('app.project.move');
      move.onclick = () => {
        menu.open = false;
        showDialog('move', project);
      };
      const remove = document.createElement('button');
      remove.textContent = t('app.project.remove');
      remove.onclick = async () => {
        const question = cloud ? 'app.project.removeConfirmCloud' : gone ? 'app.project.removeConfirm' : 'app.project.removeConfirmFiles';
        if (!window.confirm(t(question, { name: project.name }))) return;
        menu.open = false;
        remove.disabled = true;
        try {
          await removeProject(project.path);
        } catch (error) {
          byId('app-error').textContent = errorText(error);
        } finally {
          remove.disabled = false;
        }
      };
      reveal.disabled = gone;
      reveal.hidden = cloud;
      options.append(reveal, move, remove);
      menu.append(trigger, options);
      const badge = document.createElement('button');
      badge.className = 'pending-badge';
      badge.dataset.pendingFor = project.path;
      updateBadge(badge, project.path);
      badge.title = t('app.pending.title');
      badge.setAttribute('aria-label', t('app.pending.label', { name: project.name }));
      badge.onclick = () => {
        showWorkspaceView('work');
        active = project.path;
        localStorage.setItem('active-project', project.path);
        const pending = pendingFor(project.path)[0] ?? project.path;
        submodulePath = submoduleParents.get(pending)?.root === project.path ? pending : undefined;
        if (!submodulePath) localStorage.setItem('active-worktree:' + project.path, pending);
        localStorage.setItem('merge-view:' + pending, 'attention');
        renderProjects();
      };
      const agentBadges = document.createElement('div');
      agentBadges.className = 'agent-badges';
      agentBadges.dataset.agentsFor = project.path;
      sync.onclick = () => button.click();
      row.append(button, ...(gone || cloud ? [] : [agentBadges, sync, badge]), menu);
      const children = document.createElement('details');
      children.className = 'submodule-tree';
      children.dataset.submodulesFor = project.path;
      const savedTree = localStorage.getItem('active-worktree:' + project.path) ?? project.path;
      children.hidden = true;
      children.open = expandedSubmodules.has(project.path);
      // A caret on the repository row opens its submodule tree, like the carets inside the tree.
      const repoToggle = document.createElement('button');
      repoToggle.type = 'button';
      repoToggle.className = 'repo-toggle';
      repoToggle.hidden = true;
      repoToggle.onclick = () => { children.open = !children.open; };
      row.prepend(repoToggle);
      children.ontoggle = () => {
        if (children.open) expandedSubmodules.add(project.path);
        else expandedSubmodules.delete(project.path);
        localStorage.setItem('expanded-repositories', JSON.stringify([...expandedSubmodules]));
        void refreshSyncBadges();
        repoToggle.setAttribute('aria-expanded', String(children.open));
        repoToggle.setAttribute('aria-label', t(children.open ? 'app.submodule.hide' : 'app.submodule.show', { name: project.name }));
      };
      const rootList = submoduleLists.get(savedTree);
      if (rootList === undefined && !gone && !cloud) loadNestedSubmodules(savedTree);
      details.append(row, children);
      row.dataset.path = project.path;
      dragToReorder(row, button, repositoryTargets, (target, after) =>
        void saveMove(project.path, target.closest<HTMLElement>('details[data-group]')!.dataset.group!, target.dataset.path, after));
      if (!gone && !cloud) renderSubmoduleTree(children, savedTree, rootList ?? []);
    }
    nav.append(details);
  }
  updateAgents();
  void refreshSyncBadges();
  void markOfflineRemotes();
}

/** Dims the remote repositories whose provider account is not connected: without a token nothing can be read. */
async function markOfflineRemotes() {
  const rows = byId('projects').querySelectorAll<HTMLElement>('.project-row.remote');
  if (!rows.length) return;
  try {
    const { accounts } = await invoke<{ accounts: { provider: string; source: string | null }[] }>('read_accounts');
    const connected = new Set(accounts.filter(entry => entry.source).map(entry => entry.provider));
    for (const row of rows) {
      const offline = !connected.has(row.dataset.provider ?? '');
      row.classList.toggle('offline', offline);
      const button = row.querySelector<HTMLElement>('.project');
      if (button && offline && !button.title.endsWith(t('app.remote.offline'))) button.title += '\n' + t('app.remote.offline');
    }
  } catch {
    // The banner of the repository explains the problem when it is opened.
  }
}

/** Opens the active project: worktrees and views, or the explanation if its folder is gone. */
function showRepository() {
  const project = projects.find(item => item.path === active);
  const revision = ++projectRevision;
  const host = byId('worktrees');
  host.replaceChildren();
  renderWorkspace();
  const gone = !!project && missing.has(project.path);
  showMissing(gone ? project : undefined);
  const cloud = !!project && isRemotePath(project.path);
  showRemote(cloud ? project : undefined);
  if (!project || gone || cloud) return;
  const root = project.path;
  if (submodulePath && submoduleParents.get(submodulePath)?.root !== root) submodulePath = undefined;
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
      const context = submodulePath ? submoduleParents.get(submodulePath) : undefined;
      renderWorkspace(context?.root === root ? submodulePath : path);
      showWorktrees(host, trees, path, next => {
        submodulePath = undefined;
        select(next);
        showWorkspaceView('history');
      }, loadWorktrees);
    };
    select(selected);
  }

  refreshTrees = () => void listWorktrees(root).then(trees => {
    if (revision !== projectRevision || !activeWorktree) return;
    for (const tree of trees) worktreeNames.set(tree.path, tree.branch ?? tree.path);
    updateAgents();
    // Inside a submodule the tab keeps the project's selected worktree.
    const shown = trees.some(tree => tree.path === activeWorktree) ? activeWorktree : localStorage.getItem(key) ?? root;
    showWorktrees(host, trees, shown, next => {
      submodulePath = undefined;
      localStorage.setItem(key, next);
      renderProjects();
      showWorkspaceView('history');
    }, loadWorktrees);
  }).catch(() => {});

  void loadWorktrees().catch(error => {
    if (revision === projectRevision) {
      renderWorkspace(root);
      host.textContent = errorText(error);
    }
  });
}

type ChangeCounts = { changed: number; submodules: { directory: string; changed: number }[] };
/** Changed files per repository or submodule directory, from the last refresh. */
const changedFiles = new Map<string, number>();

function fileCount(count: number) {
  return t('app.files.changed', { count });
}

/** VS Code style count of changed files. */
function changeBadge(count: number) {
  const badge = document.createElement('span');
  badge.className = 'change-count';
  badge.textContent = count > 999 ? '999+' : String(count);
  return badge;
}

type SyncCounts = { ahead: number; behind: number; dirty: boolean; upstream: string | null; branch: string | null };
let syncing = false;
let syncRefreshQueued = false;

/** Refreshes working tree and synchronization indicators in the repository list. */
async function refreshSyncBadges() {
  if (minimal) return;
  if (syncing) {
    syncRefreshQueued = true;
    return;
  }
  syncing = true;
  try {
    for (const badge of byId('projects').querySelectorAll<HTMLElement>('[data-sync-for]')) {
      const project = badge.dataset.syncFor!;
      // The active repository may be on a linked worktree: count that one.
      const path = project === active && activeWorktree ? activeWorktree : project;
      try {
        const [counts, changes] = await Promise.all([
          invoke<SyncCounts>('read_sync_status', { path }),
          invoke<ChangeCounts>('read_change_counts', { path }).catch(() => ({ changed: 0, submodules: [] })),
        ]);
        if (!badge.isConnected || path !== (project === active && activeWorktree ? activeWorktree : project)) continue;
        changedFiles.set(path, changes.changed);
        for (const entry of changes.submodules) changedFiles.set(entry.directory, entry.changed);
        // Closed tree: the repository shows its own files plus every submodule's, so nothing is hidden.
        const nested = changes.submodules.reduce((total, entry) => total + entry.changed, 0);
        const shown = expandedSubmodules.has(project) ? changes.changed : changes.changed + nested;
        badge.replaceChildren();
        if (shown) badge.append(changeBadge(shown));
        if (counts.ahead) badge.append(Object.assign(document.createElement('span'), { className: 'sync-ahead', textContent: '↑' + counts.ahead }));
        if (counts.behind) badge.append(Object.assign(document.createElement('span'), { className: 'sync-behind', textContent: '↓' + counts.behind }));
        badge.hidden = !shown && !counts.ahead && !counts.behind;
        const inSubmodules = changes.submodules.filter(entry => entry.changed)
          .map(entry => `${entry.directory.slice(path.length + 1)} ${entry.changed}`).join(', ');
        const parts = [
          changes.changed ? t('app.sync.inRepository', { files: fileCount(changes.changed) }) : '',
          nested ? t('app.sync.inSubmodules', { files: fileCount(nested), list: inSubmodules }) : '',
          counts.ahead ? t('app.sync.toPush', { count: counts.ahead }) : '',
          counts.behind ? t('app.sync.toPull', { count: counts.behind }) : '',
        ].filter(Boolean);
        badge.title = parts.join(' · ') + (counts.upstream ? ` · ${counts.branch} → ${counts.upstream}` : '');
      } catch {
        badge.hidden = true;
      }
    }
    refreshSubmoduleTree();
  } finally {
    syncing = false;
    if (syncRefreshQueued) {
      syncRefreshQueued = false;
      void refreshSyncBadges();
    }
  }
}
document.addEventListener('git-operation', () => void refreshSyncBadges());
window.addEventListener('focus', () => void refreshSyncBadges());
// A changed remote or account changes what providers can show: icons, pull requests and pipelines.
for (const change of ['remotes-changed', 'accounts-changed']) {
  document.addEventListener(change, () => void invoke<Project[]>('list_projects').then(result => {
    if (JSON.stringify(result) !== JSON.stringify(projects)) {
      projects = result;
      renderProjects();
    } else if (!minimal && isRemotePath(active)) {
      showRepository();
    } else if (!minimal && activeWorktree) {
      showCollaboration(byId('collaboration'), byId('pull-requests'), activeWorktree, view => showWorkspaceView(view));
    }
  }).catch(() => {}));
}

/** Reads the worktrees tab again for the project shown. */
let refreshTrees = () => {};

/**
 * After an operation on the repository shown: history, changes, title bar, badges and lists follow the
 * `git-operation` event, so the views are updated where they changed instead of being rebuilt.
 */
function refreshWorkspace() {
  if (!activeWorktree) return;
  document.dispatchEvent(new CustomEvent('git-operation', { detail: activeWorktree }));
  refreshMerge();
  refreshTrees();
  // Inside a submodule the header says whether HEAD is detached.
  if (activeWorktree === submodulePath) showSubmoduleContext(activeWorktree);
}
window.setInterval(() => { if (!document.hidden) void refreshSyncBadges(); }, 30000);

function renderWorkspace(path?: string) {
  activeWorktree = path;
  byId('workspace-views').classList.remove('remote');
  if (path) void refreshSyncBadges();
  showOutput(path);
  showRecovery(byId('recovery'), path, refreshWorkspace);
  showCollaboration(byId('collaboration'), byId('pull-requests'), path, view => showWorkspaceView(view));
  showRollout(byId('rollout'), path ? worktreeProjects.get(path) ?? path : undefined);
  byId('path').textContent = path ?? '';
  byId('path-actions').replaceChildren(...(path ? folderActions(path) : []));
  byId('workspace-views').hidden = !path;
  showWorkspaceView(workspaceView);
  showSyncBar(byId('sync-bar'), path, refreshWorkspace);
  showSubmoduleContext(path);
  fetchOnOpen(path);
  const tab = byId('submodules-tab');
  tab.hidden = true;
  showSubmodules(byId('submodules'), path, entry => { if (path) openSubmodule(entry, path); }, entries => {
    tab.hidden = !entries.length;
    if (!entries.length && workspaceView === 'submodules') showWorkspaceView('history');
    if (path && active && submodulePath) {
      // Inside a submodule: keep its nested list current in the sidebar tree.
      submoduleLists.set(path, entries);
      refreshSubmoduleTree();
      return;
    }
    if (!path || !active) return;
    submoduleLists.set(path, entries);
    const tree = byId('projects').querySelector<HTMLDetailsElement>('[data-submodules-for="' + CSS.escape(active) + '"]');
    if (tree) renderSubmoduleTree(tree, path, entries);
  }, () => { if (activeWorktree === path) refreshWorkspace(); });
  const setBranch = (branch: string) => {
    const current = document.getElementById('current-branch');
    if (current) current.textContent = branch;
  };
  const onCommitOperation = (conflict: boolean) => {
    if (path && conflict) {
      localStorage.setItem('merge-view:' + path, 'conflicts');
      showWorkspaceView('work');
    }
    refreshWorkspace();
  };
  showHistory(byId('history'), path, setBranch, onCommitOperation);
  showChanges(byId('changes'), path, refreshWorkspace);
  showTerminal(byId('terminal'), path);
  showMerge(byId('merge'), path, refreshWorkspace);
}

function renderDialog() {
  const results = byId('results');
  results.hidden = !scanned;
  byId('remote-label').hidden = mode !== 'clone';
  remote.required = mode === 'clone';
  folderName.parentElement!.hidden = mode !== 'clone';
  folderName.required = mode === 'clone';
  pathInput.parentElement!.parentElement!.hidden = mode === 'move';
  pathInput.required = mode !== 'move';
  byId('group-label').hidden = mode === 'scan' && !scanned;
  const list = byId('candidates');
  list.replaceChildren();
  if (scanned && candidates.length === 0) list.textContent = t('app.dialog.noRepositories');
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
      badge.textContent = t('app.dialog.imported');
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
    ? scanned ? t('app.dialog.import', { count: total }) : t('app.dialog.search')
    : ({ clone: t('app.dialog.confirm.clone'), init: t('app.dialog.confirm.init'), move: t('app.dialog.confirm.move') })[mode];
}

function showDialog(next: Mode, project?: Project) {
  mode = next;
  scanned = false;
  candidates = [];
  checked.clear();
  pathInput.value = project?.path ?? '';
  group.value = project?.group ?? '';
  remote.value = '';
  folderName.value = '';
  nameEdited = false;
  byId('error').textContent = '';
  byId('dialog-title').textContent = ({ scan: t('app.dialog.title.scan'), clone: t('app.dialog.title.clone'), init: t('app.dialog.title.init'), move: t('app.dialog.title.move') })[mode];
  byId('folder-label').textContent = mode === 'clone' ? t('app.dialog.cloneFolder') : t('app.dialog.folder');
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
    byId('error').textContent = errorText(error);
  } finally {
    busy = false;
    renderDialog();
  }
}

/** Folders dragged into the window: same import as the dialog, without the steps when there is nothing to choose. */
async function addDropped(folders: string[]) {
  if (busy || dialog.open) return;
  busy = true;
  byId('app-error').textContent = '';
  try {
    const scans: Scan<Candidate>[] = await Promise.all(folders.map(async folder => ({
      folder,
      found: await invoke<Candidate[]>('scan_repositories', { folder }).catch(() => null),
    })));
    const { direct, nested, empty } = planDrop(scans);
    if (direct.length) {
      projects = await invoke('import_repositories', { paths: direct, group: '' });
      active = direct[0];
      localStorage.setItem('active-project', active);
      renderProjects();
    }
    if (nested.length) {
      showDialog('scan');
      pathInput.value = folders[0];
      candidates = nested;
      checked = selectAll(candidates, false);
      scanned = true;
    } else if (empty.length) {
      document.dispatchEvent(new CustomEvent('app-error', { detail: t('app.drop.noRepository', { names: empty.join(', ') }) }));
    }
  } catch (error) {
    document.dispatchEvent(new CustomEvent('app-error', { detail: errorText(error) }));
  } finally {
    busy = false;
    if (dialog.open) renderDialog();
  }
}
acceptDroppedFolders(folders => void addDropped(folders));

byId('import-provider').onclick = () => {
  byId('import-provider').closest('details')!.open = false;
  showProviderImport<Project>([...new Set(projects.map(project => project.group).filter(Boolean))],
    () => document.dispatchEvent(new CustomEvent('open-settings', { detail: 'account' })), (entries, first) => {
      projects = entries;
      active = first;
      localStorage.setItem('active-project', first);
      renderProjects();
    });
};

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
remote.oninput = () => { if (!nameEdited) folderName.value = repositoryName(remote.value); };
folderName.oninput = () => { nameEdited = folderName.value !== ''; if (!nameEdited) folderName.value = repositoryName(remote.value); };
pathInput.oninput = () => { scanned = false; candidates = []; renderDialog(); };
choose.onclick = () => void run(async () => {
  const folder = await invoke<string | null>('choose_folder', { title: t('common.chooseFolder') });
  if (!folder) return;
  pathInput.value = folder;
  if (mode === 'scan') await scan(folder);
});
byId('import-form').onsubmit = event => {
  event.preventDefault();
  void run(async () => {
    const folder = pathInput.value.trim();
    if (mode === 'scan' && !scanned) return scan(folder);
    const name = folderName.value.trim();
    if (mode === 'clone' && !isFolderName(name)) {
      byId('error').textContent = t('app.dialog.folderNameError');
      return;
    }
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
      ? await invoke('clone_repository', { ...args, url: remote.value.trim(), destination: joinPath(folder, name) })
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

const appMascot = document.querySelector<HTMLImageElement>('#app-mascot');
if (appMascot) appMascot.src = `/forktail/${mascotPose()}.png`;

void invoke<Project[]>('list_projects').then(async result => {
  projects = result;
  // Known before the first draw, so Git is never run in a folder that is gone.
  missing = await findMissing().catch(() => new Set<string>());
  renderProjects();
  for (const project of projects) {
    if (project.path === active || missing.has(project.path) || isRemotePath(project.path)) continue;
    void invoke<{ status: string }>('read_merge_state', { path: project.path })
      .then(state => reflectPending(project.path, state.status !== 'idle'))
      .catch(() => {});
  }
}).catch(error => { byId('app-error').textContent = errorText(error); });

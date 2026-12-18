import { invoke } from '@tauri-apps/api/core';
import { backendText, errorText, locale, t } from './i18n';
import { selectRolloutArtifact } from './rollout';
import { icon } from './icons';
import { refreshButton } from './refresh-button';
import { makeResizable } from './resize';
import { pullDetail } from './pull-detail';
import { showCreatePull } from './create-pull';
import { setTabBadge } from './tab-badges';
import { askForm } from './context-menu';
import { showStartPipeline } from './start-pipeline';
import { showReleases } from './releases';
import { providerRead } from './provider-read';
import { isRemotePath } from './remote-project';
import { pullTerms, type PullProvider } from './pull-model';
import { duration, formatDuration, isActive, parseLog, stages, statusKind, statusLabels, type CiItem, type StatusKind, providerStateLabel } from './ci-model';

type Remote = { remote: string; provider: PullProvider; owner: string; name: string };
type Item = CiItem;

const providerNames = { git_hub: 'GitHub', bitbucket: 'Bitbucket Cloud', git_lab: 'GitLab.com' } as const;
const eventNames: Record<string, string> = {
  push: 'push', pull_request: 'pull request', merge_request_event: 'merge request', schedule: t('ci.event.scheduled'),
  workflow_dispatch: t('ci.event.manual'), web: t('ci.event.manual'), api: 'API', trigger: 'trigger', manual: t('ci.event.manual'),
};
const dateFormat = new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const pollEvery = 8000;

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') {
  const result = document.createElement(tag);
  if (text) result.textContent = text;
  if (className) result.className = className;
  return result;
}
function button(text: string, action: () => void, className = '') {
  const result = node('button', text, className);
  result.type = 'button';
  result.onclick = action;
  return result;
}
function statusBadge(kind: StatusKind, label = statusLabels[kind]) {
  const badge = node('span', '', 'ci-status');
  badge.dataset.kind = kind;
  badge.title = label;
  badge.setAttribute('role', 'img');
  badge.setAttribute('aria-label', label);
  return badge;
}
function statusPill(kind: StatusKind) {
  const pill = node('span', statusLabels[kind], 'ci-pill');
  pill.dataset.kind = kind;
  return pill;
}
function when(value?: string) {
  const parsed = value ? Date.parse(value) : NaN;
  return Number.isNaN(parsed) ? '' : dateFormat.format(new Date(parsed));
}

const demoRemote = ':demo';
function demoItem(id: string, name: string, status: string, commit: string, extra: Partial<Item> = {}): Item {
  return { id, name, status, commit, branch: 'main', web_url: null, ...extra };
}
function demoJobs(commit: string) {
  const at = (minutes: number) => new Date(Date.parse('2026-01-19T09:00:00Z') + minutes * 60000).toISOString();
  return [
    demoItem('11', 'compile', 'success · demo', commit, { stage: 'build', started_at: at(0), finished_at: at(2) }),
    demoItem('12', 'unit-tests', 'success · demo', commit, { stage: 'build', started_at: at(0), finished_at: at(2.5) }),
    demoItem('13', 'package', 'success · demo', commit, { stage: 'post-build', started_at: at(3), finished_at: at(4) }),
  ];
}
const demoLog = (commit: string) => [
  '2026-01-19T09:00:01.000Z \x1b[32;1mRunning with demo-runner 1.0\x1b[0m',
  '2026-01-19T09:00:03.000Z \x1b[32;1mGetting source from Git repository\x1b[0m',
  `2026-01-19T09:00:04.000Z Checking out ${commit.slice(0, 8)} as detached HEAD (ref is main)...`,
  '2026-01-19T09:00:06.000Z \x1b[32;1m$ make build\x1b[0m',
  '2026-01-19T09:01:58.000Z ' + t('ci.demo.log.build'),
  '2026-01-19T09:02:00.000Z \x1b[32;1m$ make test\x1b[0m',
  '2026-01-19T09:02:29.000Z ' + t('ci.demo.log.test'),
].join('\n');

type CollaborationMode = 'runs' | 'pulls';
let selectMode: ((mode: CollaborationMode) => void) | undefined;
let filterCommit: ((sha: string) => void) | undefined;
let stopPolling = () => {};
const pullRefreshMs = 60_000;
const pullCache = new Map<string, { expires: number; pending: boolean; rows: Promise<Item[]> }>();

function pullCacheKey(path: string, remote: string) {
  return JSON.stringify([path, remote]);
}

function openPullRows(path: string, remote: string, force: boolean) {
  const key = pullCacheKey(path, remote);
  const cached = pullCache.get(key);
  if (cached && (cached.pending || (!force && cached.expires > Date.now()))) return cached.rows;
  const entry = { expires: 0, pending: true, rows: invoke<Item[]>('collaboration_pulls', { path, remote }) };
  pullCache.set(key, entry);
  void entry.rows.then(() => {
    entry.expires = Date.now() + pullRefreshMs;
    entry.pending = false;
    if (pullCache.size > 64) {
      const old = [...pullCache].find(([name, value]) => name !== key && !value.pending);
      if (old) pullCache.delete(old[0]);
    }
  }, () => { if (pullCache.get(key) === entry) pullCache.delete(key); });
  return entry.rows;
}

export function showCommitRuns(sha: string) {
  filterCommit?.(sha);
}

export function selectCollaborationView(mode: CollaborationMode) {
  selectMode?.(mode);
}

export function showCollaboration(
  host: HTMLElement, pullHost: HTMLElement, path?: string,
  openView?: (view: 'delivery' | 'pulls') => void,
) {
  selectMode = undefined;
  filterCommit = undefined;
  stopPolling();
  host.replaceChildren();
  pullHost.replaceChildren();
  const tabLabel = document.querySelector<HTMLElement>('#workspace-views [data-view="pulls"] .tab-label');
  const setPullLabel = (label: string) => {
    if (tabLabel) tabLabel.textContent = label;
    pullHost.setAttribute('aria-label', label);
  };
  setPullLabel(pullTerms().label);
  setTabBadge('pulls', null);
  setTabBadge('delivery', null);
  if (!path) return;
  const repo = path;
  const key = 'collaboration-remote:' + repo;

  const section = node('section', '', 'ci');
  const sidebar = node('aside', '', 'ci-runs');
  const header = node('div', '', 'ci-runs-header');
  const heading = node('strong', t('ci.heading.pipelines'));
  const refresh = refreshButton(t('ci.refresh'), () => void refreshView());
  header.append(heading, refresh);
  const remote = node('select');
  remote.setAttribute('aria-label', t('ci.remote.label', { name: 'pull request' }));
  const filter = node('div', '', 'ci-filter');
  const message = node('p', '', 'ci-message');
  message.setAttribute('role', 'status');
  const list = node('div', '', 'ci-list');
  const create = button(t('ci.create', { name: 'pull request' }), () => {
    const remoteName = remote.value;
    const provider = selectedProvider();
    if (!provider) return;
    showCreatePull(repo, remoteName, provider, id => {
      pullCache.delete(pullCacheKey(repo, remoteName));
      if (disposed || remoteName !== remote.value || mode !== 'pulls') return;
      void load(false, true, id);
    });
  });
  create.hidden = true;
  const start = button(t('ci.start'), () => {
    const remoteName = remote.value;
    const provider = remotes.find(entry => entry.remote === remoteName)?.provider;
    if (!provider) return;
    const startedIn = revision;
    const known = new Set(rows.map(row => row.id));
    showStartPipeline(repo, remoteName, provider, (branch, sentAt) => {
      if (disposed) return;
      pipelineStarts.set(remoteName, { branch, sentAt, until: Date.now() + 60_000, known });
      if (remoteName !== remote.value || mode !== 'runs') return;
      if (startedIn === revision) setCommit(undefined);
      showStartStatus();
      void refreshView(true);
    });
  });
  start.hidden = true;
  const releases = button(t('ci.releases'), () => {
    const provider = remotes.find(entry => entry.remote === remote.value)?.provider;
    if (provider) showReleases(repo, remote.value, provider === 'bitbucket');
  });
  releases.hidden = true;
  const startStatus = node('p', '', 'ci-message');
  startStatus.setAttribute('role', 'status');
  sidebar.append(header, remote, create, start, releases, filter, startStatus, message, list);
  const detail = node('section', '', 'ci-detail');
  const placeholder = node('p', t('ci.placeholder.detail'), 'empty-state');
  detail.append(placeholder);
  section.append(sidebar, detail);
  host.append(section);
  makeResizable(sidebar, { edge: 'right', key: 'ci-runs', min: 240, max: () => section.clientWidth - 360 });

  let loaded = false;
  let disposed = false;
  let remoteLoad: Promise<void> | undefined;
  let remotes: Remote[] = [];
  let demoCommit: string | null = null;
  let mode: CollaborationMode = 'runs';
  let rememberedPull: string | undefined;
  let commit: string | undefined;
  let revision = 0;
  let remoteRevision = 0;
  let detailRevision = 0;
  let selected: string | undefined;
  let rows: Item[] = [];
  let listSignature: string | undefined;
  let refreshDetail: ((force?: boolean) => Promise<void>) | undefined;
  let refreshSelectedPull: ((pull: Item, force: boolean) => void) | undefined;
  let pollDetail = false;
  let listLoad: Promise<void> | undefined;
  let visitedRevision = -1;
  let pullBadgeLoad: Promise<void> | undefined;
  let pipelineBadgeLoad: Promise<void> | undefined;
  let createdPull: string | undefined;
  let createdUntil = 0;
  let polling: number | undefined;
  const pipelineStarts = new Map<string, { branch: string; sentAt: number; until: number; known: Set<string>; visible?: true }>();
  let lastPipeline: StatusKind | 'running' | undefined;
  let pipelineChecked = 0;

  remote.onchange = () => changeRemote();

  function selectedProvider() {
    return remotes.find(entry => entry.remote === remote.value)?.provider;
  }

  function updatePullLabels() {
    const terms = pullTerms(selectedProvider());
    setPullLabel(terms.label);
    heading.textContent = mode === 'pulls' ? terms.label : t('ci.heading.pipelines');
    if (mode === 'pulls') placeholder.textContent = t('ci.placeholder.pull', { name: terms.name });
    remote.setAttribute('aria-label', t('ci.remote.label', { name: terms.name }));
    create.textContent = t('ci.create', { name: terms.name });
  }

  function changeRemote(loadList = true) {
    localStorage.setItem(key, remote.value);
    remoteRevision++;
    rememberedPull = undefined;
    resetView();
    setTabBadge('pulls', null);
    setTabBadge('delivery', null);
    pullBadgeLoad = pipelineBadgeLoad = undefined;
    lastPipeline = undefined;
    pipelineChecked = 0;
    void refreshPullBadge();
    void refreshPipelineBadge();
    if (loadList) void load();
  }

  function resetView() {
    revision++;
    detailRevision++;
    refreshDetail = undefined;
    refreshSelectedPull = undefined;
    pollDetail = false;
    listLoad = undefined;
    createdPull = undefined;
    selected = undefined;
    rows = [];
    listSignature = undefined;
    create.hidden = true;
    start.hidden = releases.hidden = true;
    message.textContent = '';
    list.replaceChildren();
    updatePullLabels();
    if (mode === 'runs') placeholder.textContent = t('ci.placeholder.run');
    detail.replaceChildren(placeholder);
    renderFilter();
    showStartStatus();
  }

  function setCommit(next: string | undefined) {
    if (commit === next) return;
    commit = next;
    resetView();
  }

  function moveView(next: CollaborationMode) {
    if (mode === next) return;
    mode = next;
    commit = undefined;
    resetView();
    (mode === 'pulls' ? pullHost : host).append(section);
  }

  selectMode = next => {
    if (next === mode) return;
    moveView(next);
    void load();
  };
  filterCommit = sha => {
    moveView('runs');
    setCommit(sha);
    void load();
    section.scrollIntoView({ block: 'nearest' });
  };

  // Pipelines load only when their view becomes visible.
  const observer = new IntersectionObserver(entries => {
    if (!disposed && entries.some(entry => entry.isIntersecting) && visitedRevision !== revision) void load();
  });
  observer.observe(section);

  const timer = window.setInterval(async () => {
    if (!section.isConnected) { dispose(); return; }
    if (document.hidden) return;
    void refreshPullBadge();
    void refreshPipelineBadge();
    if (!section.offsetParent || !loaded || polling === revision) return;
    if (mode === 'pulls') {
      if (createdPull && Date.now() < createdUntil) void load(true, true);
      return;
    }
    const currentRevision = revision;
    const started = pipelineStarts.get(remote.value);
    const waitingForStart = started && !started.visible && Date.now() < started.until;
    polling = currentRevision;
    try {
      if (waitingForStart && commit) await checkStartedRun();
      if (currentRevision !== revision || disposed) return;
      if (pollDetail || rows.some(row => isActive(statusKind(row.status))) || (waitingForStart && !commit)) {
        await load(true);
      }
      if (currentRevision === revision && !disposed) {
        if (pollDetail) await refreshDetail?.();
        showStartStatus();
      }
    } finally { if (polling === currentRevision) polling = undefined; }
  }, pollEvery);
  // Pull requests created or changed elsewhere in the app (e.g. from the history menu): refresh the badge
  // and the list right away, and go to the new pull request.
  const onPullsChanged = (event: Event) => {
    const change = (event as CustomEvent<{ path: string; remote?: string; created?: string }>).detail;
    if (disposed || change?.path !== repo) return;
    if (change.created) {
      if (change.remote) pullCache.delete(pullCacheKey(repo, change.remote));
      void loadRemotes().then(() => {
        if (disposed || (change.remote && !remotes.some(entry => entry.remote === change.remote))) return;
        moveView('pulls');
        if (change.remote && change.remote !== remote.value) {
          remote.value = change.remote;
          changeRemote(false);
        }
        openView?.('pulls');
        void load(false, true, change.created);
      }).catch(() => {});
    } else if (mode === 'pulls') void load(true, true);
    else void refreshPullBadge(true);
  };
  document.addEventListener('pull-requests-changed', onPullsChanged);
  // A push or commit can start a new pipeline: look again soon after any Git operation on this repository.
  let afterOperation = 0;
  const onOperation = (event: Event) => {
    if (disposed || (event as CustomEvent<string>).detail !== repo) return;
    pipelineChecked = 0;
    window.clearTimeout(afterOperation);
    afterOperation = window.setTimeout(() => {
      if (section.offsetParent && loaded && mode === 'runs') void refreshView(true);
      else void refreshPipelineBadge(true);
    }, 4000);
  };
  document.addEventListener('git-operation', onOperation);
  // Back on the window after a while away: pull requests and pipelines may have changed meanwhile.
  const onFocus = () => {
    if (disposed) return;
    if (section.offsetParent && loaded) void refreshView(true);
    else {
      void refreshPullBadge();
      void refreshPipelineBadge();
    }
  };
  window.addEventListener('focus', onFocus);
  function dispose() {
    window.removeEventListener('focus', onFocus);
    window.clearTimeout(afterOperation);
    document.removeEventListener('git-operation', onOperation);
    disposed = true;
    window.clearInterval(timer);
    observer.disconnect();
    document.removeEventListener('pull-requests-changed', onPullsChanged);
  }
  stopPolling = dispose;
  void refreshPullBadge();
  void refreshPipelineBadge(true);

  function loadRemotes() {
    return remoteLoad ??= Promise.all([
      providerRead<Remote[]>('collaboration_remotes', { path: repo }),
      invoke<string | null>('demo_ci_commit', { path: repo }),
    ]).then(([foundRemotes, fixture]) => {
      if (disposed) return;
      remotes = foundRemotes;
      demoCommit = fixture;
      remote.replaceChildren(...remotes.map(entry => new Option(entry.remote + ' · ' + providerNames[entry.provider], entry.remote)));
      if (demoCommit) remote.add(new Option(t('ci.remote.demo'), demoRemote));
      const saved = localStorage.getItem(key);
      if (saved && Array.from(remote.options).some(option => option.value === saved)) remote.value = saved;
      updatePullLabels();
      loaded = true;
    }).catch(error => {
      remoteLoad = undefined;
      throw error;
    });
  }

  function pullRows(remoteName: string, force = false) {
    if (remoteName === demoRemote && demoCommit) {
      return Promise.resolve([demoItem('1', t('ci.demo.pull'), t('ci.demo.pull.status'), demoCommit)]);
    }
    return openPullRows(repo, remoteName, force);
  }

  function runRows(remoteName: string, sha?: string): Promise<Item[]> {
    if (remoteName === demoRemote && demoCommit) return Promise.resolve(demoRows(demoCommit));
    return providerRead<Item[]>('collaboration_runs', { path: repo, remote: remoteName, commit: sha });
  }

  function refreshPullBadge(force = false) {
    if (pullBadgeLoad) return pullBadgeLoad;
    const request = readPullBadge(force);
    pullBadgeLoad = request;
    void request.then(() => { if (pullBadgeLoad === request) pullBadgeLoad = undefined; });
    return request;
  }

  async function readPullBadge(force: boolean) {
    const generation = remoteRevision;
    try {
      await loadRemotes();
      const remoteName = remote.value;
      if (disposed || generation !== remoteRevision || !remoteName) return;
      const pulls = await pullRows(remoteName, force);
      if (!disposed && generation === remoteRevision) showPullBadge(pulls);
    } catch {
      // Authentication and provider errors remain available in the pull request view.
    }
  }

  function showPullBadge(pulls: Item[]) {
    const label = pulls.length >= 30 ? '30+' : String(pulls.length);
    const request = pullTerms(selectedProvider()).name;
    setTabBadge('pulls', pulls.length ? { kind: 'count', text: label, title: t('ci.pull.badge', { count: pulls.length, label, name: request }) } : null);
  }

  /** Outcome of the latest pipeline on the current branch, shown on the Pipeline tab. */
  function refreshPipelineBadge(force = false) {
    if (pipelineBadgeLoad) return pipelineBadgeLoad;
    const wait = lastPipeline === 'running' ? 20_000 : 60_000;
    if (!force && Date.now() - pipelineChecked < wait) return;
    const request = readPipelineBadge();
    pipelineBadgeLoad = request;
    void request.then(() => {
      if (pipelineBadgeLoad !== request) return;
      pipelineBadgeLoad = undefined;
      pipelineChecked = Date.now();
    });
    return request;
  }

  async function readPipelineBadge() {
    const generation = remoteRevision;
    try {
      await loadRemotes();
      const remoteName = remote.value;
      if (disposed || generation !== remoteRevision || !remoteName || remoteName === demoRemote) return;
      const [runs, pulls] = await Promise.all([
        runRows(remoteName),
        pullRows(remoteName).catch(() => [] as Item[]),
      ]);
      if (disposed || generation !== remoteRevision) return;
      const status = isRemotePath(repo) ? { branch: null } : await providerRead<{ branch: string | null }>('read_sync_status', { path: repo });
      if (disposed || generation !== remoteRevision) return;
      // Branches that matter: the current one and the open pull requests aimed at it.
      const branches = new Set<string>();
      if (status.branch) branches.add(status.branch);
      for (const pull of pulls) if (pull.branch && (!status.branch || pull.target_branch === status.branch)) branches.add(pull.branch);
      // Latest run of each branch (runs come newest first), then the most urgent outcome.
      const latest = [...branches].flatMap(branch => runs.find(run => run.branch === branch) ?? []);
      const outcome = (run: Item) => { const kind = statusKind(run.status); return kind === 'pending' ? 'running' : kind; };
      const pick = (kind: string) => latest.find(run => outcome(run) === kind);
      const failed = pick('failed');
      const running = pick('running');
      const success = pick('success');
      const describe = (run: Item) => `${run.name} · ${run.branch} · ${statusLabels[statusKind(run.status)].toLocaleLowerCase(locale())}`;
      lastPipeline = failed ? 'failed' : running ? 'running' : success ? 'success' : undefined;
      setTabBadge('delivery',
        failed ? { kind: 'danger', title: t('ci.badge.failed', { run: describe(failed) }) }
        : running ? { kind: 'running', title: t('ci.badge.running', { run: describe(running) }) }
        : success ? { kind: 'success', title: t('ci.badge.success', { run: describe(success) }) }
        : null);
    } catch {
      // Errors stay visible in the pipeline view.
    }
  }

  function showStartStatus() {
    const started = mode === 'runs' ? pipelineStarts.get(remote.value) : undefined;
    const text = !started ? ''
      : started.visible ? t('ci.start.visible', { branch: started.branch })
      : Date.now() < started.until ? t('ci.start.waiting')
      : t('ci.start.notVisible');
    if (startStatus.textContent !== text) startStatus.textContent = text;
    startStatus.hidden = !started;
  }

  function observeStartedRun(remoteName: string, runs: Item[]) {
    const started = pipelineStarts.get(remoteName);
    if (!started || started.visible) return;
    const run = runs.find(row => row.branch === started.branch && !started.known.has(row.id)
      && Date.parse(row.created_at ?? '') >= started.sentAt);
    if (run) started.visible = true;
    return run;
  }

  async function checkStartedRun() {
    const request = revision;
    const remoteName = remote.value;
    try {
      const runs = await runRows(remoteName);
      if (!disposed && request === revision) {
        observeStartedRun(remoteName, runs);
        showStartStatus();
      }
    } catch {
      // The next poll can retry. Continue showing the provider acknowledgement.
    }
  }

  function load(quiet = false, force = false, created?: string): Promise<void> {
    if (created) {
      createdPull = created;
      createdUntil = Date.now() + 30_000;
    }
    if (listLoad) {
      if (created) {
        const request = revision;
        return listLoad.then(() => {
          if (!disposed && request === revision && createdPull === created) return load(quiet, true);
        });
      }
      return listLoad;
    }
    visitedRevision = revision;
    const task = readList(quiet, force);
    listLoad = task;
    void task.then(() => { if (listLoad === task) listLoad = undefined; });
    return task;
  }

  async function refreshView(quiet = false) {
    const request = revision;
    if (mode === 'runs') {
      void refreshPullBadge();
      void refreshPipelineBadge(true);
      if (commit && pipelineStarts.has(remote.value)) void checkStartedRun();
    }
    await load(quiet, true);
    if (disposed || request !== revision) return;
    if (mode === 'runs' && (!quiet || pollDetail)) await refreshDetail?.(!quiet);
    if (mode === 'pulls' && !quiet) {
      const pull = rows.find(row => row.id === selected);
      if (pull) refreshSelectedPull?.(pull, true);
    }
  }

  function renderFilter() {
    filter.replaceChildren();
    if (commit) {
      const chip = node('span', t('ci.filter.commit', { sha: commit.slice(0, 8) }), 'filter-chip');
      const clear = button('', () => { setCommit(undefined); void load(); });
      clear.append(icon('close'));
      clear.setAttribute('aria-label', t('ci.filter.clear'));
      chip.prepend(icon('commit'));
      chip.append(clear);
      filter.append(chip);
    }
  }

  async function readList(quiet: boolean, force: boolean) {
    const request = revision;
    if (!quiet) message.textContent = t('ci.loading');
    try {
      await loadRemotes();
      if (disposed || request !== revision) return;
      remote.hidden = remote.options.length < 2;
      const provider = selectedProvider();
      const terms = pullTerms(provider);
      // Without a clone the form has no local branches to start from.
      create.hidden = mode !== 'pulls' || !provider || isRemotePath(repo);
      start.hidden = releases.hidden = mode !== 'runs' || !provider;
      releases.textContent = provider === 'bitbucket' ? t('ci.downloads') : t('ci.releases');
      if (!remote.value) {
        message.textContent = t('ci.noRemote');
        list.replaceChildren();
        return;
      }
      const next = await (mode === 'pulls' ? pullRows(remote.value, force) : runRows(remote.value, commit));
      if (disposed || request !== revision) return;
      if (mode === 'pulls') showPullBadge(next);
      const newRun = mode === 'runs' && !commit ? observeStartedRun(remote.value, next) : undefined;
      showStartStatus();
      rows = next;
      message.textContent = rows.length ? '' : mode === 'runs' ? t('ci.empty.runs') : t('ci.empty.pulls', { name: terms.name });
      renderList();
      if (mode === 'runs' && rows.length && !rows.some(row => row.id === selected) && (!quiet || newRun)) void showRun(newRun ?? rows[0]);
      if (createdPull) {
        const created = t('ci.pull.created', { label: terms.label, marker: terms.marker, id: createdPull });
        const pull = rows.find(row => row.id === createdPull);
        if (pull) {
          showPull(pull);
          message.textContent = created;
          createdPull = undefined;
        } else message.textContent = t('ci.pull.created.waiting', { label: terms.label, marker: terms.marker, id: createdPull });
      } else if (mode === 'pulls' && !selected && rememberedPull) {
        const pull = rows.find(row => row.id === rememberedPull);
        if (pull) showPull(pull);
      } else if (mode === 'pulls' && selected) {
        const pull = rows.find(row => row.id === selected);
        if (pull) refreshSelectedPull?.(pull, false);
        else {
          selected = undefined;
          detailRevision++;
          refreshSelectedPull = undefined;
          detail.replaceChildren(node('p', t('ci.pull.gone', { name: terms.name, short: terms.short }), 'empty-state'));
        }
      }
    } catch (reason) {
      const terms = pullTerms(selectedProvider());
      if (!disposed && request === revision) message.textContent = createdPull
        ? t('ci.pull.created.refreshFailed', { label: terms.label, marker: terms.marker, id: createdPull, error: errorText(reason) })
        : errorText(reason);
    }
  }

  function renderList() {
    const signature = JSON.stringify(rows);
    if (signature === listSignature) return;
    listSignature = signature;
    const marker = mode === 'pulls' ? pullTerms(selectedProvider()).marker : '#';
    list.replaceChildren(...rows.map(row => {
      const kind = statusKind(row.status);
      const card = node('button', '', 'ci-run');
      card.type = 'button';
      card.setAttribute('aria-pressed', String(row.id === selected));
      const number = mode === 'pulls' ? row.id : row.number;
      const title = node('span', '', 'ci-run-title');
      if (number) title.append(node('span', marker + number, 'ci-run-number'));
      title.append(row.name);
      title.title = row.name;
      // Fixed columns, so branch, hash, author and date line up from one row to the next.
      const meta = node('span', '', 'ci-run-meta');
      const ref = node('span', '', 'ci-col-ref');
      if (row.branch) { ref.append(icon('branch'), node('span', row.branch)); ref.title = row.branch; }
      const author = node('span', row.author ?? '', 'ci-col-author');
      author.title = row.author ?? '';
      meta.append(ref, node('code', row.commit ? row.commit.slice(0, 8) : '', 'ci-col-hash'), author, node('span', when(row.created_at), 'ci-col-date'));
      card.append(title, mode === 'runs' ? statusBadge(kind) : node('span', providerStateLabel(row.status), 'ci-run-state'), meta);
      card.onclick = () => mode === 'runs' ? void showRun(row) : showPull(row);
      return card;
    }));
  }

  function demoRows(sha: string) {
    if (commit && commit !== sha) return [];
    return [demoItem('1', t('ci.demo.run'), 'success · demo', sha, { number: '1', event: 'push', author: 'demo', created_at: '2026-01-19T09:00:00Z' })];
  }

  function openLink(url: string | null, label = t('ci.link.open')) {
    if (!url) return undefined;
    const link = button(label, () => void invoke('open_collaboration_link', { link: url }).catch(error => { message.textContent = errorText(error); }));
    link.prepend(icon('delivery'));
    return link;
  }

  function select(id: string) {
    selected = id;
    for (const card of list.querySelectorAll<HTMLElement>('.ci-run')) card.setAttribute('aria-pressed', 'false');
    const index = rows.findIndex(row => row.id === id);
    list.querySelectorAll<HTMLElement>('.ci-run')[index]?.setAttribute('aria-pressed', 'true');
  }

  function showPull(pull: Item) {
    if (selected === pull.id && refreshSelectedPull) return;
    select(pull.id);
    rememberedPull = pull.id;
    refreshDetail = undefined;
    const request = ++detailRevision;
    const remoteName = remote.value;
    const provider = remoteName === demoRemote ? 'demo' : selectedProvider();
    const terms = pullTerms(provider);
    const renderHeader = (pull: Item) => {
      const head = node('div', '', 'ci-detail-header');
      const title = node('div');
      title.append(node('h2', pull.name));
      const meta = node('div', '', 'ci-detail-meta');
      meta.append(node('span', terms.marker + pull.id), node('span', providerStateLabel(pull.status)));
      if (pull.branch) {
        const ref = node('span');
        ref.append(icon('branch'), pull.branch + (pull.target_branch ? ' → ' + pull.target_branch : ''));
        meta.append(ref);
      }
      if (pull.author) meta.append(node('span', pull.author));
      title.append(meta);
      head.append(title);
      const actions = node('div', '', 'ci-detail-actions');
      const link = openLink(pull.web_url, t('ci.link.provider'));
      if (pull.commit?.length >= 12) {
        actions.append(button(t('ci.pull.commitPipelines'), () => {
          openView?.('delivery');
          filterCommit?.(pull.commit);
        }));
      }
      if (link) actions.append(link);
      if (actions.childElementCount) head.append(actions);
      return head;
    };
    let head = renderHeader(pull);
    detail.replaceChildren(head);
    let panel: ReturnType<typeof pullDetail> | undefined;
    if (provider) {
      panel = pullDetail({
        path: repo, remote: remoteName, pull: pull.id, sha: pull.commit, provider, target: pull.target_branch,
      }, message => {
        pullCache.delete(pullCacheKey(repo, remoteName));
        if (disposed || request !== detailRevision) return;
        selected = undefined;
        rememberedPull = undefined;
        refreshSelectedPull = undefined;
        detailRevision++;
        detail.replaceChildren(node('p', message, 'empty-state'));
        const view = revision;
        void Promise.resolve(listLoad).then(() => {
          if (!disposed && revision === view) void load(false, true);
        });
      });
      detail.append(panel.host);
    }
    let displayed = pull;
    refreshSelectedPull = (next, force) => {
      if (next.name !== displayed.name || next.status !== displayed.status || next.author !== displayed.author
        || next.branch !== displayed.branch || next.target_branch !== displayed.target_branch
        || next.web_url !== displayed.web_url || next.commit !== displayed.commit) {
        const replacement = renderHeader(next);
        head.replaceWith(replacement);
        head = replacement;
      }
      displayed = next;
      panel?.refresh(next.commit, next.target_branch, force);
    };
  }

  async function showRun(run: Item) {
    if (selected === run.id && refreshDetail) return;
    select(run.id);
    const request = ++detailRevision;
    const currentDetail = () => !disposed && request === detailRevision;
    const args = { path: repo, remote: remote.value, run: run.id };
    const demo = args.remote === demoRemote;
    const provider = remotes.find(entry => entry.remote === args.remote)?.provider;
    const expanded = new Set<string>();
    type Log = { target: HTMLElement; active?: boolean; task?: Promise<void>; text?: string };
    const logs = new Map<string, Log>();

    const head = node('div', '', 'ci-detail-header');
    const title = node('div');
    const meta = node('div', '', 'ci-detail-meta');
    title.append(node('h2', run.name), meta);
    const actions = node('div', '', 'ci-detail-actions');
    head.append(title, actions);
    const facts = node('div', '', 'ci-facts');
    const stageRow = node('div', '', 'ci-stages');
    const stageTitle = node('h3', t('ci.section.stages'), 'ci-section-title');
    const jobsBox = node('div', '', 'ci-jobs');
    const artifacts = node('div', '', 'ci-artifacts');
    const status = node('p', t('ci.loading'), 'ci-message');
    status.setAttribute('role', 'status');
    const actionStatus = node('p', '', 'ci-message');
    actionStatus.setAttribute('role', 'status');
    let controlling = false;
    let pending: { status: string; until: number } | undefined;
    let detailLoad: Promise<void> | undefined;
    let knownJobs: Item[] = [];
    let wasActive = isActive(statusKind(run.status));
    let artifactsRequested = false;
    refreshDetail = refresh;
    pollDetail = wasActive;
    detail.replaceChildren(head, actionStatus, facts, stageTitle, stageRow, node('h3', t('ci.section.jobs'), 'ci-section-title'), status, jobsBox, artifacts);

    function control(label: string, action: string, description: string, blocked?: string) {
      const danger = action === 'cancel';
      const control = button(label, () => void (async () => {
        if (controlling || pending || blocked) return;
        const confirmation = await askForm({
          title: label.replace(/…$/, ''),
          text: (provider ? providerNames[provider] + ' · ' : '') + run.name,
          warning: description,
          confirm: danger ? t('ci.action.stop.confirm') : t('ci.action.rerun.confirm'),
          danger,
        });
        if (!confirmation || controlling || pending || !currentDetail()) return;
        const previous = rows.find(row => row.id === run.id)?.status ?? run.status;
        controlling = true;
        for (const action of actions.querySelectorAll('button')) action.disabled = true;
        actionStatus.textContent = t('ci.action.pending');
        try {
          await invoke('collaboration_control', { ...args, action });
          pending = { status: previous, until: Date.now() + 30_000 };
        } catch (reason) {
          actionStatus.textContent = errorText(reason);
          return;
        } finally {
          controlling = false;
          for (const action of actions.querySelectorAll('button')) action.disabled = !!pending || action.dataset.blocked === 'true';
        }
        if (!currentDetail()) return;
        pollDetail = true;
        actionStatus.textContent = t('ci.action.sent');
        await listLoad;
        if (!currentDetail()) return;
        await load(true, true);
        if (currentDetail()) await refresh();
      })(), danger ? 'danger' : '');
      control.dataset.blocked = String(!!blocked);
      control.disabled = controlling || !!pending || !!blocked;
      if (blocked) control.title = blocked;
      actions.append(control);
      if (blocked) actionReasons.push(blocked);
    }

    const actionReasons: string[] = [];
    const availability = node('p', '', 'ci-message');
    actionStatus.before(availability);

    function renderHeader(current: Item, jobs: Item[]) {
      const kind = statusKind(current.status);
      const active = isActive(kind);
      const retryable = ['success', 'failed', 'canceled', 'skipped'].includes(kind);
      meta.replaceChildren();
      if (current.number) meta.append(node('span', '#' + current.number));
      meta.append(node('span', demo ? t('ci.demo.label') : provider ? providerNames[provider] : ''), statusPill(kind));
      actions.replaceChildren();
      actionReasons.length = 0;
      if (!demo && provider) {
        if (active || kind === 'manual') {
          control(t('ci.action.stop'), 'cancel', t('ci.action.stop.warning'));
        } else if (provider === 'git_hub' && retryable) {
          if (kind === 'failed') {
            control(t('ci.action.retryFailed'), 'retry_failed', t('ci.action.retryFailed.warning'));
          }
          control(t('ci.action.rerunWorkflow'), 'retry', t('ci.action.rerunWorkflow.warning'));
        } else if (provider === 'git_lab' && retryable) {
          const canRetry = kind === 'failed' || kind === 'canceled';
          control(t('ci.action.retryJobs'), 'retry', t('ci.action.retryJobs.warning'),
            canRetry ? undefined : t('ci.action.retryJobs.blocked'));
        }
      }
      availability.textContent = actionReasons.join(' ');
      const link = openLink(current.web_url);
      if (link) actions.append(link);
      const fact = (glyph: Parameters<typeof icon>[0] | null, label: string, value: string, mono = false) => {
        if (!value) return;
        const cell = node('div', '', 'ci-fact');
        if (glyph) cell.append(icon(glyph));
        const text = node('div');
        text.append(node('small', label), node(mono ? 'code' : 'span', value));
        cell.append(text);
        facts.append(cell);
      };
      facts.replaceChildren();
      fact('branch', t('ci.fact.ref'), current.branch);
      fact('user', t('ci.fact.author'), current.author ?? '');
      fact('fetch', t('ci.fact.trigger'), eventNames[current.event ?? ''] ?? current.event ?? '');
      fact('commit', t('ci.fact.commit'), current.commit.slice(0, 8), true);
      fact('calendar', t('ci.fact.duration'), formatDuration(duration(jobs)));
    }

    function renderStages(jobs: Item[]) {
      const groups = stages(jobs);
      stageTitle.replaceChildren(t('ci.section.stages'));
      stageTitle.append(node('span', t('ci.stage.count', { count: groups.length }) + ' · ' + t('ci.job.count', { count: jobs.length })));
      stageRow.replaceChildren(...groups.map((stage, index) => {
        const card = node('div', '', 'ci-stage');
        card.dataset.kind = stage.kind;
        if (index) card.dataset.after = groups[index - 1].kind;
        const top = node('div', '', 'ci-stage-head');
        top.append(node('strong', stage.name), statusBadge(stage.kind));
        const state = node('span', statusLabels[stage.kind], 'ci-stage-state');
        const foot = node('div', '', 'ci-stage-foot');
        if (isActive(stage.kind)) {
          const bar = node('div', '', 'ci-progress');
          const fill = node('span');
          fill.style.width = Math.round(stage.done / stage.jobs.length * 100) + '%';
          bar.append(fill, node('em', t('ci.stage.progress', { count: stage.jobs.length, done: stage.done, total: stage.jobs.length })));
          foot.append(bar);
        } else {
          foot.append(node('span', t('ci.job.count', { count: stage.jobs.length })), node('span', formatDuration(duration(stage.jobs))));
        }
        card.append(top, state, foot);
        card.onclick = () => jobsBox.querySelector<HTMLElement>(`[data-stage="${CSS.escape(stage.name)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        return card;
      }));
    }

    function renderJobs(jobs: Item[]) {
      const ordered = stages(jobs).flatMap(stage => stage.jobs);
      jobsBox.replaceChildren(...ordered.map(job => {
        const kind = statusKind(job.status);
        const row = node('div', '', 'ci-job');
        row.dataset.stage = job.stage || 'Job';
        const toggle = node('button', '', 'ci-job-head');
        toggle.type = 'button';
        toggle.setAttribute('aria-expanded', String(expanded.has(job.id)));
        toggle.append(statusBadge(kind), node('strong', job.name));
        if (job.stage && job.stage !== job.name) toggle.append(node('small', job.stage));
        toggle.append(node('span', formatDuration(duration([job])), 'ci-job-time'), statusPill(kind));
        row.append(toggle);
        const link = openLink(job.web_url, '');
        if (link) {
          link.className = 'icon-button';
          link.title = t('ci.link.provider');
          link.setAttribute('aria-label', t('ci.job.openLabel', { name: job.name }));
          toggle.after(link);
        }
        if (expanded.has(job.id)) {
          let log = logs.get(job.id);
          if (!log) { log = { target: node('div', '', 'ci-terminal') }; logs.set(job.id, log); }
          row.append(log.target);
        }
        toggle.onclick = () => {
          if (expanded.has(job.id)) expanded.delete(job.id); else expanded.add(job.id);
          renderJobs(jobs);
          if (expanded.has(job.id)) updateLog(job, false);
        };
        return row;
      }));
      if (!ordered.length) jobsBox.append(node('p', t('ci.job.none'), 'ci-message'));
    }

    function updateLog(job: Item, poll: boolean) {
      const log = logs.get(job.id);
      if (!log || !expanded.has(job.id)) return;
      const active = isActive(statusKind(job.status));
      const final = log.active === true && !active;
      if (log.task) {
        if (final) void log.task.then(() => { if (currentDetail()) updateLog(job, false); });
        return;
      }
      if (log.active !== undefined && !final && !(poll && active)) return;
      const quiet = log.active !== undefined;
      log.active = active;
      log.task = loadLog(job, log, quiet).finally(() => { log.task = undefined; });
    }

    async function loadLog(job: Item, log: Log, quiet: boolean) {
      const target = log.target;
      if (!quiet) target.replaceChildren(node('span', t('ci.log.loading'), 'ci-log-note'));
      try {
        const text = demo ? demoLog(run.commit) : await providerRead<string>('collaboration_logs', { ...args, job: job.id });
        if (!currentDetail() || log.text === text) return;
        log.text = text;
        const stick = target.scrollTop + target.clientHeight >= target.scrollHeight - 8;
        target.replaceChildren(...parseLog(text || t('ci.log.empty')).map(line => {
          const row = node('div', '', 'ci-log-line');
          row.append(node('span', line.time ?? '', 'ci-log-time'));
          const content = node('span', '', 'ci-log-text');
          for (const span of line.spans) {
            const part = node('span', span.text);
            if (span.color) part.dataset.color = span.color;
            if (span.bold) part.classList.add('bold');
            content.append(part);
          }
          row.append(content);
          return row;
        }));
        if (stick || !quiet) target.scrollTop = target.scrollHeight;
      } catch (reason) {
        if (currentDetail() && log.text === undefined) target.replaceChildren(node('span', errorText(reason), 'ci-log-note'));
      }
    }

    function refresh(force = false) {
      if (!currentDetail()) return Promise.resolve();
      if (detailLoad) return detailLoad;
      const task = readDetail(force);
      detailLoad = task;
      void task.then(() => { if (detailLoad === task) detailLoad = undefined; });
      return task;
    }

    async function readDetail(force: boolean) {
      const [jobResult] = await Promise.allSettled([demo ? demoJobs(run.commit) : providerRead<Item[]>('collaboration_jobs', args)]);
      if (!currentDetail()) return;
      const current = rows.find(row => row.id === run.id) ?? run;
      status.textContent = '';
      if (jobResult.status === 'fulfilled') knownJobs = jobResult.value;
      const jobs = knownJobs;
      if (pending && current.status !== pending.status) {
        pending = undefined;
        actionStatus.textContent = t('ci.action.updated');
      } else if (pending && Date.now() >= pending.until) {
        pending = undefined;
        actionStatus.textContent = t('ci.action.unchanged');
      }
      if (jobResult.status === 'rejected') status.textContent = t('ci.error.jobs', { error: errorText(jobResult.reason) });
      renderHeader(current, jobs);
      renderStages(jobs);
      renderJobs(jobs);
      for (const job of jobs) updateLog(job, true);
      const active = isActive(statusKind(current.status)) || jobs.some(job => isActive(statusKind(job.status)));
      pollDetail = active || !!pending || controlling;
      const fetchArtifacts = force || !artifactsRequested || (wasActive && !active);
      wasActive = active;
      if (!fetchArtifacts) return;
      artifactsRequested = true;
      try {
        const items = demo ? [demoItem('1', 'demo-build.zip', t('ci.demo.artifact.status'), run.commit)] : await providerRead<Item[]>('collaboration_artifacts', args);
        if (currentDetail()) renderArtifacts(items);
      } catch (reason) {
        if (currentDetail()) artifacts.replaceChildren(node('p', t('ci.error.artifacts', { error: errorText(reason) }), 'ci-message'));
      }
    }

    function renderArtifacts(items: Item[]) {
      artifacts.replaceChildren();
      if (!items.length) return;
      artifacts.append(node('h3', t('ci.section.artifacts'), 'ci-section-title'));
      for (const artifact of items) {
        const row = node('div', '', 'ci-artifact');
        row.append(node('strong', artifact.name), node('span', backendText(artifact.status)));
        row.append(button(t('ci.artifact.simulate'), () => selectRolloutArtifact(artifact.name + ' · ' + run.commit.slice(0, 12))));
        const link = openLink(artifact.web_url);
        if (link) row.append(link);
        artifacts.append(row);
      }
    }

    await refresh();
  }
}

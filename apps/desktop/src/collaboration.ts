import { invoke } from '@tauri-apps/api/core';
import { selectRolloutArtifact } from './rollout';

type Remote = { remote: string; provider: 'git_hub' | 'bitbucket' | 'git_lab'; owner: string; name: string };
type Item = { id: string; name: string; status: string; commit: string; branch: string; web_url: string | null };

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
  const result = document.createElement(tag);
  result.textContent = text;
  return result;
}
function button(text: string, action: () => void) {
  const result = node('button', text);
  result.type = 'button';
  result.onclick = action;
  return result;
}

const demoRemote = ':demo';
function demoItem(id: string, name: string, status: string, commit: string): Item {
  return { id, name, status, commit, branch: 'main', web_url: null };
}

let filterCommit: ((sha: string) => void) | undefined;

export function showCommitRuns(sha: string) {
  filterCommit?.(sha);
}

export function showCollaboration(host: HTMLElement, path?: string) {
  filterCommit = undefined;
  host.replaceChildren();
  if (!path) return;
  const repo = path;
  const section = node('details');
  section.className = 'collaboration';
  const controls = node('div');
  controls.className = 'actions branch-controls';
  const remote = node('select');
  remote.setAttribute('aria-label', 'Remoto per CI e pull request');
  const message = node('p');
  message.setAttribute('role', 'status');
  const list = node('div');
  const detail = node('section');
  detail.className = 'ci-detail';
  const key = 'collaboration-remote:' + repo;
  let loaded = false;
  let remotes: Remote[] = [];
  let demoCommit: string | null = null;
  let mode: 'runs' | 'pulls' = 'runs';
  let commit: string | undefined;
  let revision = 0;
  let detailRevision = 0;
  let logRevision = 0;
  const filter = node('span');
  const pipelines = button('Pipeline', () => { mode = 'runs'; commit = undefined; void load(); });
  const pulls = button('Pull request', () => { mode = 'pulls'; commit = undefined; void load(); });
  const refresh = button('Aggiorna', () => void load());
  controls.append(remote, pipelines, pulls, refresh, filter);
  section.append(node('summary', 'CI e collaborazione'), controls, message, list, detail);
  host.append(section);
  remote.onchange = () => {
    localStorage.setItem(key, remote.value);
    void load();
  };
  section.ontoggle = () => {
    if (section.open && !loaded) void load();
  };
  filterCommit = sha => {
    section.open = true;
    mode = 'runs';
    commit = sha;
    void load();
    section.scrollIntoView({ block: 'nearest' });
  };

  async function load() {
    const request = ++revision;
    detailRevision++;
    logRevision++;
    list.replaceChildren();
    detail.replaceChildren();
    pipelines.setAttribute('aria-pressed', String(mode === 'runs'));
    pulls.setAttribute('aria-pressed', String(mode === 'pulls'));
    filter.textContent = commit ? 'Commit ' + commit.slice(0, 12) : '';
    message.textContent = 'Caricamento…';
    try {
      if (!loaded) {
        const [foundRemotes, fixture] = await Promise.all([
          invoke<Remote[]>('collaboration_remotes', { path: repo }),
          invoke<string | null>('demo_ci_commit', { path: repo }),
        ]);
        remotes = foundRemotes;
        demoCommit = fixture;
        if (request !== revision) return;
        remote.replaceChildren(...remotes.map(entry => new Option(
          entry.remote + ' · ' + ({ git_hub: 'GitHub', bitbucket: 'Bitbucket Cloud', git_lab: 'GitLab.com' })[entry.provider], entry.remote)));
        if (demoCommit) remote.add(new Option('Pipeline dimostrativa locale', demoRemote));
        const saved = localStorage.getItem(key);
        if (saved && Array.from(remote.options).some(option => option.value === saved)) remote.value = saved;
        loaded = true;
      }
      if (!remote.value) {
        message.textContent = 'Aggiungi un remoto GitHub, Bitbucket Cloud o GitLab.com per vedere pipeline e pull request.';
        return;
      }
      const rows = remote.value === demoRemote && demoCommit
        ? demoRows(demoCommit)
        : await invoke<Item[]>(mode === 'runs' ? 'collaboration_runs' : 'collaboration_pulls',
          { path: repo, remote: remote.value, commit });
      if (request !== revision) return;
      message.textContent = rows.length ? '' : mode === 'runs' ? 'Nessuna esecuzione trovata.' : 'Nessuna pull request aperta.';
      for (const row of rows) {
        const item = node('div');
        item.className = 'actions ci-row';
        const title = (mode === 'pulls' ? '#' + row.id + ' · ' : '') + row.name;
        const subtitle = [row.status, row.branch, row.commit.slice(0, 12)].filter(Boolean).join(' · ');
        item.append(mode === 'runs' ? button(title, () => void showRun(row)) : node('strong', title), node('span', subtitle));
        const link = openLink(row);
        if (link) item.append(link);
        list.append(item);
      }
    } catch (reason) {
      if (request === revision) message.textContent = String(reason);
    }
  }

  function demoRows(sha: string) {
    if (mode === 'pulls') return [demoItem('1', 'Aggiorna la configurazione', 'aperta · demo', sha)];
    if (commit && commit !== sha) return [];
    return [demoItem('1', 'Build dimostrativa', 'riuscita · demo', sha)];
  }

  function openLink(row: Item) {
    const url = row.web_url;
    if (!url) return undefined;
    return button('Apri sul provider', () => void invoke('open_collaboration_link', { link: url })
      .catch(error => { message.textContent = String(error); }));
  }

  async function showRun(run: Item) {
    const request = ++detailRevision;
    logRevision++;
    const args = { path: repo, remote: remote.value, run: run.id };
    const jobs = node('div');
    const artifacts = node('div');
    const log = node('pre');
    log.className = 'ci-log';
    log.hidden = true;
    const runtimeStatus = node('p', 'Caricamento…');
    runtimeStatus.setAttribute('role', 'status');
    const actions = node('div');
    actions.className = 'actions';
    const provider = remotes.find(entry => entry.remote === args.remote)?.provider;
    const runStatus = run.status.toLowerCase();
    const active = ['queued', 'in_progress', 'pending', 'running', 'created', 'preparing'].includes(runStatus);
    const retry = provider === 'git_hub' || provider === 'git_lab';
    if (active) actions.append(control('Ferma pipeline…', 'cancel'));
    else if (retry && runStatus) actions.append(control('Riprova pipeline…', 'retry'));
    detail.replaceChildren(node('h3', run.name), actions, runtimeStatus, jobs, artifacts, log);

    function control(label: string, action: string) {
      const actionButton = button(label, () => void (async () => {
        if (actionButton.disabled || !window.confirm(label + ' · ' + run.name + '?')) return;
        actionButton.disabled = true;
        try {
          await invoke('collaboration_control', { ...args, action });
          if (request === detailRevision) await load();
        } catch (reason) {
          if (request === detailRevision) runtimeStatus.textContent = String(reason);
        } finally {
          actionButton.disabled = false;
        }
      })());
      return actionButton;
    }
    const demo = args.remote === demoRemote;
    const [jobResult, artifactResult] = await Promise.allSettled([
      demo ? [demoItem('1', 'Build e test', 'riuscito · demo', run.commit)] : invoke<Item[]>('collaboration_jobs', args),
      demo ? [demoItem('1', 'demo-build.zip', 'disponibile · demo', run.commit)] : invoke<Item[]>('collaboration_artifacts', args),
    ]);
    if (request !== detailRevision) return;
    runtimeStatus.textContent = '';
    if (jobResult.status === 'fulfilled') {
      jobs.append(node('h4', 'Job'), ...jobResult.value.map(job => {
        const row = node('div');
        row.className = 'actions ci-row';
        row.append(node('strong', job.name), node('span', job.status), button('Apri log', () => void showLog(job.id)));
        return row;
      }));
      if (!jobResult.value.length) jobs.append(node('p', 'Nessun job disponibile.'));
    } else {
      jobs.append(node('p', 'Job: ' + String(jobResult.reason)));
    }
    if (artifactResult.status === 'fulfilled' && artifactResult.value.length) {
      artifacts.append(node('h4', 'Artefatti'));
      for (const artifact of artifactResult.value) {
        const row = node('div');
        row.className = 'actions ci-row';
        row.append(node('strong', artifact.name), node('span', artifact.status));
        row.append(button("Simula rollout", () => selectRolloutArtifact(artifact.name + " · " + run.commit.slice(0, 12))));
        const link = openLink(artifact);
        if (link) row.append(link);
        artifacts.append(row);
      }
    } else if (artifactResult.status === 'rejected') {
      artifacts.append(node('p', 'Artefatti: ' + String(artifactResult.reason)));
    }

    async function showLog(job: string) {
      const ticket = ++logRevision;
      log.hidden = false;
      log.textContent = 'Caricamento del log…';
      try {
        const text = demo
          ? 'Checkout ' + run.commit + '\nBuild dimostrativa completata\nTest superati\nArtefatto: demo-build.zip'
          : await invoke<string>('collaboration_logs', { ...args, job });
        if (ticket === logRevision) log.textContent = text || 'Log vuoto.';
      } catch (reason) {
        if (ticket === logRevision) log.textContent = String(reason);
      }
    }
  }
}

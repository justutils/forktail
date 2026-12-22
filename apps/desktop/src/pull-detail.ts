import { invoke } from '@tauri-apps/api/core';
import { backendText, errorText, t } from './i18n';
import { statusKind, providerStateLabel } from './ci-model';
import { renderPatch } from './diff';
import { pullReview } from './pull-review';
import { pullOverview } from './pull-overview';
import { providerRead } from './provider-read';
import { pullTerms, type PullContext } from './pull-model';

type Section = 'commits' | 'files' | 'checks';
type Entry = {
  id: string;
  name: string;
  status: string;
  author: string;
  previous_path: string;
  additions: number | null;
  deletions: number | null;
  patch: string | null;
  web_url?: string | null;
};
type Page = { rows: Entry[]; more: boolean; next: string | null; warning?: string | null };
const tabs: Record<Section, string> = { commits: t('pull.tab.commits'), files: t('pull.tab.files'), checks: t('pull.tab.checks') };

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

function control(label: string, handler: () => void) {
  const button = node('button', label);
  button.type = 'button';
  button.onclick = handler;
  return button;
}

function demo(section: Section, sha: string): Page {
  const entry: Entry = { id: '', name: '', status: '', author: '', previous_path: '', additions: null, deletions: null, patch: null };
  const rows = {
    commits: [{ ...entry, id: sha, name: t('pull.demo.commit'), author: 'Demo' }],
    files: [{ ...entry, name: 'settings.conf', status: 'modified', additions: 1, deletions: 1,
      patch: '@@ -1 +1 @@\n-timeout=30\n+timeout=60' }],
    checks: [{ ...entry, id: '1', name: t('pull.demo.check'), status: 'success', author: 'Demo runner' }],
  };
  return { rows: rows[section], more: false, next: null };
}

export function pullDetail(context: PullContext, onMerged: (message: string) => void) {
  const terms = pullTerms(context.provider);
  const host = node('section', '', 'pull-detail');
  const nav = node('div', '', 'ci-modes pull-tabs');
  const list = node('div', '', 'pull-entries');
  const scope = node('div', '', 'actions pull-scope');
  scope.hidden = true;
  const status = node('p', '', 'ci-message');
  status.setAttribute('role', 'status');
  const patch = node('pre', '', 'pull-patch');
  patch.hidden = true;
  const more = control(t('pull.more'), () => void load());
  more.hidden = true;
  const buttons = new Map<Section, HTMLButtonElement>();
  let section: Section = 'commits';
  let page = 1;
  let commit: string | null = null;
  let continuation: string | null = null;
  let revision = 0;
  let patchRevision = 0;
  let loading = false;
  let pageWarning: string | null = null;
  let rawDiff: Promise<string> | undefined;
  const args = { path: context.path, remote: context.remote, pull: context.pull };

  for (const [key, label] of Object.entries(tabs) as [Section, string][]) {
    const button = control(key === 'checks' && context.provider === 'git_lab' ? t('pull.tab.pipeline') : label, () => select(key));
    buttons.set(key, button);
    nav.append(button);
  }
  const review = pullReview(context, onMerged, () => overview.refresh());
  review.host.hidden = true;
  const overview = pullOverview(context, review);
  host.append(overview.host, nav, scope, status, list, more, patch, review.host);
  const discussion = control(t('pull.tab.discussion'), () => {
    revision++;
    patchRevision++;
    loading = false;
    for (const button of buttons.values()) button.setAttribute('aria-pressed', 'false');
    discussion.setAttribute('aria-pressed', 'true');
    for (const panel of [scope, status, list, more, patch]) panel.hidden = true;
    review.host.hidden = false;
    review.activate();
  });
  discussion.setAttribute('aria-pressed', 'false');
  nav.append(discussion);
  select('commits');
  return {
    host,
    refresh(sha: string, target: string | undefined, force: boolean) {
      const newHead = context.sha !== sha;
      const changed = newHead || context.target !== target;
      context.sha = sha;
      context.target = target;
      if (changed || force) overview.refresh(changed);
      if (review.host.hidden) {
        if (newHead || (force && section === 'checks' && !loading)) select(section, commit);
      } else if (force) review.refresh();
    },
  };

  function select(key: Section, sha: string | null = null) {
    section = key;
    discussion.setAttribute('aria-pressed', 'false');
    review.host.hidden = true;
    status.hidden = list.hidden = false;
    commit = sha;
    rawDiff = undefined;
    scope.hidden = !sha;
    if (sha) scope.replaceChildren(node('code', sha.slice(0, 12)), control(t('pull.scope.all', { short: terms.short }), () => select('files')));
    page = 1;
    continuation = null;
    pageWarning = null;
    revision++;
    patchRevision++;
    loading = false;
    for (const [name, button] of buttons) button.setAttribute('aria-pressed', String(name === key));
    list.replaceChildren();
    patch.hidden = true;
    patch.replaceChildren();
    more.hidden = true;
    void load();
  }

  async function load() {
    if (loading) return;
    loading = true;
    const request = ++revision;
    const selected = section;
    more.disabled = true;
    status.textContent = t('pull.loading.list');
    try {
      const result = await (context.provider === 'demo'
        ? Promise.resolve(demo(selected, context.sha))
        : providerRead<Page>('collaboration_pull_details', { ...args, sha: context.sha, section: selected, page, continuation, commit }));
      if (request !== revision || !host.isConnected) return;
      list.append(...result.rows.map(row => render(row, selected)));
      if (context.provider === 'git_lab' && result.warning) pageWarning = backendText(result.warning);
      status.textContent = (result.warning ? backendText(result.warning) : pageWarning) ?? (list.childElementCount ? '' : t('pull.empty'));
      more.hidden = !result.more || page >= 100;
      if (page >= 100 && result.more) status.textContent = [status.textContent, t('pull.moreOnProvider')].filter(Boolean).join(' ');
      page++;
      continuation = result.next;
    } catch (error) {
      if (request !== revision || !host.isConnected) return;
      status.textContent = errorText(error);
      more.textContent = t('pull.retry');
      more.hidden = false;
      return;
    } finally {
      if (request === revision) loading = more.disabled = false;
    }
    more.textContent = t('pull.more');
  }

  function render(row: Entry, kind: Section) {
    const label = kind === 'files' && row.previous_path && row.previous_path !== row.name
      ? row.previous_path + ' → ' + row.name : row.name;
    const element = kind === 'files' ? control(label, () => void showPatch(row))
      : kind === 'commits' ? control(label, () => select('files', row.id))
      : row.web_url && context.provider === 'git_lab' ? control(label, () => {
        void invoke('open_collaboration_link', { link: row.web_url }).catch(error => { status.textContent = errorText(error); });
      }) : node('div', label);
    element.className = 'pull-entry';
    if (kind === 'files') {
      element.append(node('span', providerStateLabel(row.status), 'pull-meta'));
      if (row.additions !== null) element.append(node('span', '+' + row.additions, 'added'));
      if (row.deletions !== null) element.append(node('span', '−' + row.deletions, 'removed'));
    } else {
      if (kind === 'commits') element.append(node('code', row.id.slice(0, 8), 'pull-meta'));
      if (row.author) element.append(node('span', row.author, 'pull-meta'));
      if (kind === 'checks') {
        const state = statusKind(row.status);
        const pill = node('span', providerStateLabel(row.status), 'ci-pill');
        pill.dataset.kind = state;
        element.append(pill);
      }
    }
    return element;
  }

  async function showPatch(row: Entry) {
    const request = ++patchRevision;
    patch.hidden = false;
    patch.textContent = t('pull.diff.loading');
    try {
      let content = row.patch;
      if (!content && context.provider === 'bitbucket') {
        const diff = rawDiff ??= providerRead<string>('collaboration_pull_diff', { ...args, commit });
        try {
          content = findPatch(await diff, row.name, row.previous_path);
        } catch (error) {
          if (rawDiff === diff) rawDiff = undefined;
          throw error;
        }
      }
      if (request !== patchRevision || !host.isConnected) return;
      if (!content) {
        patch.textContent = t('pull.diff.unavailable');
        return;
      }
      const lines = content.split('\n');
      renderPatch(patch, lines.slice(0, 8000).join('\n'), row.name);
      if (lines.length > 8000) patch.append(node('span', '\n' + t('pull.diff.partial', { short: terms.short })));
      patch.scrollIntoView({ block: 'nearest' });
    } catch (error) {
      if (request === patchRevision && host.isConnected) patch.textContent = errorText(error);
    }
  }
}

function findPatch(diff: string, path: string, previous: string) {
  const old = previous || path;
  return diff.split(/(?=^diff --git )/m).filter(part => {
    const first = part.indexOf('\n');
    if (part.slice(0, first).trimEnd() === 'diff --git a/' + old + ' b/' + path) return true;
    const header = part.split(/^@@/m, 1)[0].split('\n').map(line => line.replace(/\r$/, ''));
    return header.includes('+++ b/' + path) || header.includes('rename to ' + path)
      || (old === path && header.includes('+++ /dev/null') && header.includes('--- a/' + old));
  }).join('\n') || null;
}

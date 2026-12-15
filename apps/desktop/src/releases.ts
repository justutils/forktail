import { invoke } from '@tauri-apps/api/core';

type Asset = { name: string; size: number | null; key: string | null; link: string | null };
type Release = { title: string; tag: string; date: string; notes: string; prerelease: boolean; assets: Asset[] };
type Page = { releases: Release[]; more: boolean; next: string | null };

export function showReleases(path: string, remote: string, bitbucket: boolean) {
  const dialog = node('dialog');
  dialog.className = 'prompt-dialog form-dialog remotes-dialog';
  const heading = node('h2', bitbucket ? 'Download del repository' : 'Release del repository');
  const list = node('div');
  list.className = 'remote-list';
  const status = node('p');
  status.setAttribute('role', 'status');
  const footer = node('div');
  footer.className = 'dialog-footer';
  const more = button('Carica altre', () => void load());
  more.hidden = true;
  footer.append(more, button('Chiudi', () => dialog.close()));
  dialog.append(heading, list, status, footer);
  document.body.append(dialog);

  let page = 1;
  let continuation: string | null = null;
  let loading = false;
  let count = 0;
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.showModal();
  void load();

  async function load() {
    if (loading) return;
    loading = more.disabled = true;
    status.textContent = 'Caricamento…';
    try {
      const result = await invoke<Page>('collaboration_releases', { path, remote, page, continuation });
      if (!dialog.open) return;
      for (const release of result.releases) {
        if (bitbucket) {
          list.append(...release.assets.map(assetRow));
          count += release.assets.length;
        } else {
          list.append(renderRelease(release));
          count++;
        }
      }
      more.hidden = !result.more || page >= 100;
      more.textContent = 'Carica altre';
      status.textContent = count ? '' : bitbucket ? 'Nessun file pubblicato.' : 'Nessuna release pubblicata.';
      continuation = result.next;
      page++;
    } catch (error) {
      status.textContent = String(error);
      more.hidden = false;
      more.textContent = 'Riprova';
    } finally {
      loading = more.disabled = false;
    }
  }

  function renderRelease(release: Release) {
    const group = node('details');
    group.className = 'release-group';
    const date = release.date ? new Date(release.date) : undefined;
    const metadata = [
      release.tag === release.title ? '' : release.tag,
      release.prerelease ? 'Pre-release' : '',
      date && !Number.isNaN(date.valueOf()) ? date.toLocaleDateString('it-IT') : '',
    ].filter(Boolean);
    const summary = node('summary', [release.title, ...metadata].join(' · '));
    group.append(summary);
    if (release.notes) {
      const notes = node('p', release.notes);
      notes.className = 'release-notes';
      group.append(notes);
    }
    if (release.assets.length) group.append(...release.assets.map(assetRow));
    else group.append(node('p', 'Nessun file allegato.'));
    return group;
  }

  function assetRow(asset: Asset) {
    const row = node('div');
    row.className = 'remote-row';
    const text = node('div', asset.name);
    text.className = 'remote-text';
    if (asset.size !== null) {
      const size = asset.size < 1024 ? asset.size + ' B'
        : asset.size < 1024 * 1024 ? (asset.size / 1024).toFixed(1) + ' KiB'
        : (asset.size / (1024 * 1024)).toFixed(1) + ' MiB';
      text.append(node('small', ' · ' + size));
    }
    const progress = node('small');
    progress.setAttribute('role', 'status');
    text.append(progress);
    const action = button(asset.key ? 'Scarica' : 'Apri nel browser', () => void (async () => {
      action.disabled = true;
      progress.textContent = '';
      try {
        if (asset.key) {
          progress.textContent = ' · Download in corso…';
          const location = await invoke<string>('collaboration_download_release', { path, remote, key: asset.key, name: asset.name });
          progress.textContent = ' · Salvato in ' + location;
        } else if (asset.link) {
          await invoke('open_release_asset', { link: asset.link });
        }
      } catch (error) {
        progress.textContent = ' · ' + String(error);
      } finally {
        action.disabled = false;
      }
    })());
    row.append(text, action);
    return row;
  }
}

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

function button(label: string, click: () => void) {
  const control = node('button', label);
  control.type = 'button';
  control.onclick = click;
  return control;
}

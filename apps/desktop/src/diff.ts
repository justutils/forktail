import { t } from './i18n';

export function renderPatch(target: HTMLElement, patch: string) {
  target.classList.add('diff');
  target.replaceChildren(...patch.split('\n').map(line => {
    const row = document.createElement('span');
    row.textContent = line + '\n';
    if (/^(diff --git|index |--- |\+\+\+ )/.test(line)) row.className = 'diff-meta';
    else if (line.startsWith('@@')) row.className = 'diff-hunk';
    else if (line.startsWith('+')) row.className = 'added';
    else if (line.startsWith('-')) row.className = 'removed';
    return row;
  }));
}

/**
 * Chips for the refs of a commit. A remote branch with the same name as a local
 * one on the same commit is folded into the local chip (`dev │ origin`), as in
 * Git Graph; `<remote>/HEAD` is only an alias and is hidden.
 */
export function refChips(refs: string) {
  const list = refs.split(', ').filter(Boolean).filter(ref => !/^[^/\s]+\/HEAD$/.test(ref));
  const kindOf = (ref: string) => ref.startsWith('HEAD -> ') ? 'head'
    : ref.startsWith('tag: ') ? 'tag'
    : ref === 'HEAD' ? 'head'
    : /^(origin|upstream)\//.test(ref) ? 'remote' : 'local';
  const nameOf = (ref: string) => ref.replace(/^HEAD -> /, '').replace(/^tag: /, '');
  const locals = new Set(list.filter(ref => ['head', 'local'].includes(kindOf(ref)) && ref !== 'HEAD').map(nameOf));
  const folded = (ref: string) => kindOf(ref) === 'remote' && locals.has(ref.slice(ref.indexOf('/') + 1));
  return list.filter(ref => !folded(ref)).map(ref => {
    const chip = document.createElement('span');
    chip.className = 'ref';
    chip.dataset.kind = kindOf(ref);
    chip.dataset.name = nameOf(ref);
    chip.textContent = nameOf(ref);
    chip.title = ref;
    for (const remote of list.filter(other => folded(other) && other.slice(other.indexOf('/') + 1) === nameOf(ref))) {
      const part = document.createElement('span');
      part.className = 'ref-remote';
      part.dataset.kind = 'remote';
      part.dataset.name = remote;
      part.textContent = remote.slice(0, remote.indexOf('/'));
      part.title = t('diff.alignedWithLocal', { remote });
      chip.append(part);
      chip.title += ' · ' + remote;
    }
    return chip;
  });
}

import { t } from './i18n';
import { appendTokens, loadSyntax } from './syntax';
import { colorHunk, isPlain, parsePatch, type PatchLine } from './syntax-model';

const rowClass: Record<PatchLine['kind'], string> = {
  meta: 'diff-meta', hunk: 'diff-hunk', added: 'added', removed: 'removed', context: '', note: '',
};

/** Shows a patch at once and colours its code right after. `file` names the code when the patch does not. */
export function renderPatch(target: HTMLElement, patch: string, file: string) {
  target.classList.add('diff');
  const lines = parsePatch(patch, file);
  const rows = lines.map(line => {
    const row = document.createElement('span');
    row.textContent = line.text + '\n';
    row.className = rowClass[line.kind];
    return row;
  });
  target.replaceChildren(...rows);
  if (!isPlain(patch)) void colorPatch(target, lines, rows);
}

/** Works hunk by hunk and lets the window breathe in between; stops when the panel shows something else. */
async function colorPatch(target: HTMLElement, lines: PatchLine[], rows: HTMLElement[]) {
  const hunks = new Map<number, number[]>();
  lines.forEach((line, index) => {
    if (line.hunk === undefined) return;
    const hunk = hunks.get(line.hunk);
    if (hunk) hunk.push(index); else hunks.set(line.hunk, [index]);
  });
  let started = performance.now();
  const breathe = async () => {
    if (performance.now() - started <= 12) return;
    await new Promise(resolve => window.setTimeout(resolve));
    started = performance.now();
  };
  for (const indexes of hunks.values()) {
    const color = await loadSyntax(lines[indexes[0]].file!);
    await breathe();
    if (rows[indexes[0]].parentNode !== target) return;
    const colored = color && colorHunk(indexes.map(index => lines[index]), color);
    if (!colored) continue;
    for (const [position, index] of indexes.entries()) {
      // A new file is one hunk of any length, so its rows take turns too.
      if (position % 200 === 0) await breathe();
      const row = rows[index];
      if (row.parentNode !== target) return;
      row.replaceChildren(lines[index].text.slice(0, 1));
      appendTokens(row, colored[position]);
      row.append('\n');
      row.classList.add('syntax');
    }
  }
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

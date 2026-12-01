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

export function refChips(refs: string) {
  return refs.split(', ').filter(Boolean).map(ref => {
    const chip = document.createElement('span');
    chip.className = 'ref';
    let label = ref;
    if (ref.startsWith('HEAD -> ')) { label = ref.slice(8); chip.dataset.kind = 'head'; }
    else if (ref.startsWith('tag: ')) { label = ref.slice(5); chip.dataset.kind = 'tag'; }
    else if (ref === 'HEAD') chip.dataset.kind = 'head';
    else if (/^(origin|upstream)\//.test(ref)) chip.dataset.kind = 'remote';
    else chip.dataset.kind = 'local';
    chip.textContent = label;
    chip.title = ref;
    return chip;
  });
}

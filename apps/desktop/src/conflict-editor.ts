import { icon } from './icons';
import { t } from './i18n';
import { buildText, chosenLines, hasConflictMarkers, parseConflicts, restoreEditorText, type Choice, type Conflict } from './conflict-model';
import { appendTokens, loadSyntax } from './syntax';
import { colorSides, mergePieces, type Colorer, type Token } from './syntax-model';
import { sideBySide, type Piece, type Row } from './text-diff';

export type Versions = { current: string | null; incoming: string | null; result: string | null; marker_size: number };
type Options = {
  file: string;
  versions: Versions;
  /** Names of the two sides, e.g. ['Current version', 'Incoming']. */
  labels: [string, string];
  /** Saves the result; `null` deletes the file. */
  resolve: (result: string | null) => Promise<void>;
};

const choiceNames = (labels: [string, string]): Record<string, string> => ({
  current: t('resolver.choice.current', { side: labels[0].toLowerCase() }),
  incoming: t('resolver.choice.incoming', { side: labels[1].toLowerCase() }),
  'current-incoming': t('resolver.choice.currentFirst', { side: labels[0].toLowerCase() }),
  'incoming-current': t('resolver.choice.incomingFirst', { side: labels[1].toLowerCase() }),
  custom: t('resolver.choice.custom'),
});

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function button(text: string, action: () => void, className = '') {
  const node = element('button', className, text);
  node.type = 'button';
  node.onclick = action;
  return node;
}

function codeLine(number: number | null, text: string | null, kind: string, tokens?: Token[], pieces?: Piece[]) {
  const row = element('div', 'code-line ' + kind);
  row.append(element('span', 'code-number', number === null ? '' : String(number)));
  const content = element('span', 'code-text');
  if (text === null) content.classList.add('code-empty');
  else if (pieces) {
    for (const piece of mergePieces(tokens ?? [{ text, kind: '' }], pieces)) {
      const part = piece.changed ? element('mark') : content;
      appendTokens(part, piece.tokens);
      if (part !== content) content.append(part);
    }
  } else if (text && tokens) appendTokens(content, tokens);
  else content.textContent = text || ' ';
  row.append(content);
  return row;
}

/** One side of an aligned row; `tokens` are those of the lines from `start` on. */
function sideLine(side: Row['left'], tokens: Token[][] | null | undefined, start: number) {
  if (!side) return codeLine(null, null, 'filler');
  return codeLine(side.line, side.text, side.changed ? 'changed' : 'same', tokens?.[side.line - start], side.pieces);
}

/**
 * Guided conflict resolution for one file: shared code is shown compactly,
 * each conflict is a card with both versions side by side and one button per choice.
 */
export function renderConflictFile(host: HTMLElement, options: Options) {
  const { versions, labels } = options;
  const names = choiceNames(labels);
  const view = element('div', 'resolver');
  host.replaceChildren(view);

  if (versions.current === null || versions.incoming === null) {
    renderDeleted();
    return { hasChanges: () => false };
  }

  const initial = versions.result ?? '';
  const markerSize = versions.marker_size;
  let segments = parseConflicts(initial, markerSize);
  let choices: (Choice | null)[] = segments.filter(segment => segment.kind === 'conflict').map(() => null);
  let editing = -1;
  let raw = false;
  let rawSource = initial;
  let rawInitial = '';
  let saving = false;
  const expanded = new Set<number>();
  /** Syntax colours, once loaded, and both sides of the current `segments` painted with them. */
  let color: Colorer | null = null;
  let painted: ReturnType<typeof colorSides> = null;

  const bar = element('div', 'resolver-bar');
  const title = element('div', 'resolver-file');
  title.append(icon('file'), element('strong', '', options.file));
  const progress = element('span', 'resolver-progress');
  const previous = button('', () => jump(-1), 'icon-button');
  previous.append(icon('up'));
  previous.title = t('resolver.previous');
  const next = button('', () => jump(1), 'icon-button');
  next.append(icon('down'));
  next.title = t('resolver.next');
  const mode = element('div', 'segmented resolver-mode');
  const guided = button(t('resolver.mode.guided'), () => setRaw(false));
  const whole = button(t('resolver.mode.whole'), () => setRaw(true));
  mode.append(guided, whole);
  bar.append(title, progress, previous, next, mode);
  const list = element('div', 'resolver-list');
  const editor = element('textarea', 'resolver-raw');
  editor.spellcheck = false;
  editor.setAttribute('aria-label', t('resolver.rawLabel'));
  const footer = element('div', 'resolver-footer');
  const status = element('span', 'resolver-status');
  const save = button(t('resolver.save'), () => void finish(), 'primary');
  footer.append(status, save);
  view.append(bar, list, editor, footer);

  const guidedText = () => buildText(segments, choices, versions);
  const resultText = () => raw ? restoreEditorText(rawSource, editor.value) : guidedText();

  function setRaw(value: boolean) {
    if (value === raw) return;
    if (value) {
      rawSource = guidedText();
      editor.value = rawSource;
      rawInitial = editor.value;
    } else {
      // Back to guided mode: what still has markers becomes a conflict again.
      segments = parseConflicts(resultText(), markerSize);
      choices = segments.filter(segment => segment.kind === 'conflict').map(() => null);
      editing = -1;
      expanded.clear();
      paint();
    }
    raw = value;
    render();
  }

  function paint() {
    painted = color && colorSides(segments, color);
  }

  function jump(direction: 1 | -1) {
    const cards = [...list.querySelectorAll<HTMLElement>('.conflict-card[data-open=true]')];
    if (!cards.length) return;
    const top = list.getBoundingClientRect().top;
    const index = cards.findIndex(card => card.getBoundingClientRect().top > top + 8);
    const target = direction === 1 ? cards[index < 0 ? 0 : index] : cards[(index < 0 ? cards.length : index) - 1] ?? cards[cards.length - 1];
    target.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  function updateStatus() {
    const total = choices.length;
    const left = raw ? 0 : choices.filter(choice => !choice).length;
    const markers = raw ? hasConflictMarkers(editor.value, markerSize) : !left && hasConflictMarkers(guidedText(), markerSize);
    const done = !left && !markers;
    progress.textContent = raw || markers
      ? (markers ? t('resolver.progress.markers') : t('resolver.progress.noMarkers'))
      : t('resolver.progress.count', { resolved: total - left, count: total });
    progress.dataset.done = String(done);
    status.textContent = left
      ? t('resolver.status.left', { count: left })
      : markers ? t('resolver.status.markers')
      : t('resolver.status.ready');
    status.dataset.done = String(done);
    save.disabled = saving || !done;
    previous.disabled = next.disabled = raw || !left;
    guided.setAttribute('aria-checked', String(!raw));
    whole.setAttribute('aria-checked', String(raw));
  }

  function sharedBlock(lines: string[], start: number, index: number, first: boolean, last: boolean) {
    const block = element('div', 'shared-code');
    const context = 3;
    let shown: [number, number][] = [[0, lines.length]];
    if (!expanded.has(index) && lines.length > context * 2 + 2) {
      shown = first ? [[lines.length - context, lines.length]]
        : last ? [[0, context]]
        : [[0, context], [lines.length - context, lines.length]];
    }
    let cursor = 0;
    for (const [from, to] of shown) {
      if (from > cursor) block.append(button(t('resolver.showUnchanged', { count: from - cursor }), () => { expanded.add(index); render(); }, 'shared-more'));
      for (let line = from; line < to; line++) block.append(codeLine(start + line, lines[line], 'same', painted?.current[index][line]));
      cursor = to;
    }
    if (cursor < lines.length) block.append(button(t('resolver.showUnchanged', { count: lines.length - cursor }), () => { expanded.add(index); render(); }, 'shared-more'));
    return block;
  }

  function conflictCard(conflict: Conflict, index: number, segment: number) {
    const choice = choices[index];
    const card = element('section', 'conflict-card');
    card.dataset.open = String(!choice);
    const head = element('div', 'conflict-card-head');
    head.append(element('strong', '', t('resolver.conflict', { number: index + 1 })));
    const state = element('span', 'conflict-state', choice ? t('resolver.resolvedWith', { choice: names[typeof choice === 'object' ? 'custom' : choice] }) : t('resolver.unresolved'));
    state.dataset.done = String(!!choice);
    head.append(state);
    if (choice) head.append(button(t('resolver.change'), () => { choices[index] = null; render(); }));
    card.append(head);

    if (editing === index) {
      const area = element('textarea', 'conflict-custom');
      area.spellcheck = false;
      area.value = (choice ? chosenLines(conflict, choice) : [...conflict.current, ...conflict.incoming]).join('\n');
      area.rows = Math.min(16, Math.max(4, area.value.split('\n').length + 1));
      const actions = element('div', 'conflict-actions');
      actions.append(button(t('resolver.cancel'), () => { editing = -1; render(); }),
        button(t('resolver.apply'), () => { choices[index] = { custom: area.value }; editing = -1; render(); revealNext(index); }, 'primary'));
      card.append(area, actions);
      queueMicrotask(() => area.focus());
      return card;
    }

    if (choice) {
      const result = element('div', 'conflict-result-code');
      const lines = chosenLines(conflict, choice);
      if (!lines.length) result.append(element('p', 'conflict-empty', t('resolver.emptyResult')));
      const ours = painted?.current[segment] ?? [];
      const theirs = painted?.incoming[segment] ?? [];
      const tokens = typeof choice === 'object' ? color?.(lines.join('\n'))
        : choice === 'current' ? ours : choice === 'incoming' ? theirs
        : choice === 'current-incoming' ? [...ours, ...theirs] : [...theirs, ...ours];
      lines.forEach((line, offset) => result.append(codeLine(conflict.currentStart + offset, line, 'chosen', tokens?.[offset])));
      card.append(result);
      return card;
    }

    const sides = element('div', 'conflict-sides');
    const columns = [element('div', 'conflict-side ours'), element('div', 'conflict-side theirs')];
    const pick = (value: Choice) => { choices[index] = value; render(); revealNext(index); };
    [['current', labels[0], conflict.currentLabel], ['incoming', labels[1], conflict.incomingLabel]].forEach(([value, label, ref], side) => {
      const header = element('div', 'conflict-side-head');
      const name = element('div');
      name.append(element('strong', '', label));
      if (ref) name.append(element('small', '', ref));
      header.append(name, button(t('resolver.useThis'), () => pick(value as Choice), 'primary'));
      columns[side].append(header);
    });
    const left = element('div', 'conflict-code');
    const right = element('div', 'conflict-code');
    const rows = sideBySide(conflict.current, conflict.incoming, conflict.currentStart, conflict.incomingStart);
    if (rows.some(row => row.uncompared)) {
      card.append(element('p', 'conflict-empty', t('resolver.tooLarge')));
    }
    for (const row of rows) {
      left.append(sideLine(row.left, painted?.current[segment], conflict.currentStart));
      right.append(sideLine(row.right, painted?.incoming[segment], conflict.incomingStart));
    }
    if (!conflict.current.length) left.append(element('p', 'conflict-empty', t('resolver.emptySide')));
    if (!conflict.incoming.length) right.append(element('p', 'conflict-empty', t('resolver.emptySide')));
    columns[0].append(left);
    columns[1].append(right);
    sides.append(...columns);
    card.append(sides);
    if (conflict.base) {
      const base = element('details', 'conflict-base');
      const baseTokens = color?.(conflict.base.join('\n'));
      base.append(element('summary', '', t('resolver.base')), ...conflict.base.map((line, offset) => codeLine(offset + 1, line, 'same', baseTokens?.[offset])));
      card.append(base);
    }
    const actions = element('div', 'conflict-actions');
    actions.append(
      button(t('resolver.both', { first: labels[0].toLowerCase(), second: labels[1].toLowerCase() }), () => pick('current-incoming')),
      button(t('resolver.both', { first: labels[1].toLowerCase(), second: labels[0].toLowerCase() }), () => pick('incoming-current')),
      button(t('resolver.edit'), () => { editing = index; render(); }),
    );
    card.append(actions);
    return card;
  }

  /** After a choice, bring the next unresolved conflict into view. */
  function revealNext(after: number) {
    const cards = [...list.querySelectorAll<HTMLElement>('.conflict-card')];
    const target = cards.slice(after + 1).find(card => card.dataset.open === 'true') ?? cards.find(card => card.dataset.open === 'true');
    target?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  /** No markers left (e.g. an agent resolved the file): compare the result with the current version. */
  function reviewBlock() {
    const card = element('section', 'conflict-card review-card');
    card.dataset.open = 'false';
    const text = guidedText();
    if (hasConflictMarkers(text, markerSize)) {
      card.append(element('div', 'conflict-card-head', t('resolver.review.incomplete')),
        element('p', 'conflict-empty', t('resolver.review.incompleteHint')));
      return card;
    }
    const result = text.split('\n');
    const current = (versions.current ?? '').split('\n');
    const rows = sideBySide(current, result);
    const currentTokens = color?.(current.join('\n'));
    const resultTokens = color?.(result.join('\n'));
    const changed = rows.filter(row => row.left?.changed || row.right?.changed).length;
    const incomplete = rows.some(row => row.uncompared);
    const summary = incomplete ? t('resolver.review.partial')
      : changed ? t('resolver.review.different', { count: changed, side: labels[0].toLowerCase() }) : t('resolver.review.identical', { side: labels[0].toLowerCase() });
    const head = element('div', 'conflict-card-head');
    head.append(element('strong', '', t('resolver.review.none')),
      element('span', 'conflict-state', summary));
    head.lastElementChild!.setAttribute('data-done', 'true');
    card.append(head, element('p', 'conflict-empty', t('resolver.review.hint')));
    const sides = element('div', 'conflict-sides');
    const left = element('div', 'conflict-side ours');
    const right = element('div', 'conflict-side theirs');
    const headLeft = element('div', 'conflict-side-head');
    headLeft.append(element('strong', '', labels[0]));
    const headRight = element('div', 'conflict-side-head');
    headRight.append(element('strong', '', t('resolver.review.result')));
    const codeLeft = element('div', 'conflict-code');
    const codeRight = element('div', 'conflict-code');
    // Show changed rows with three lines of context; fold the rest.
    const keep = rows.map((_, index) => rows.slice(Math.max(0, index - 3), index + 4)
      .some(near => near.uncompared || near.left?.changed || near.right?.changed));
    let folded = 0;
    const flushFold = () => {
      if (!folded) return;
      codeLeft.append(element('div', 'review-fold', t('resolver.review.fold', { count: folded })));
      codeRight.append(element('div', 'review-fold', t('resolver.review.fold', { count: folded })));
      folded = 0;
    };
    rows.forEach((row, index) => {
      if (!keep[index]) { folded++; return; }
      flushFold();
      codeLeft.append(sideLine(row.left, currentTokens, 1));
      codeRight.append(sideLine(row.right, resultTokens, 1));
    });
    flushFold();
    left.append(headLeft, codeLeft);
    right.append(headRight, codeRight);
    sides.append(left, right);
    if (changed || incomplete) card.append(sides);
    return card;
  }

  function render() {
    list.hidden = raw;
    editor.hidden = !raw;
    if (!raw) {
      const nodes: Node[] = [];
      let conflictIndex = 0;
      let line = 1;
      segments.forEach((segment, index) => {
        if (segment.kind === 'text') {
          nodes.push(sharedBlock(segment.lines, line, index, index === 0, index === segments.length - 1));
          line += segment.lines.length;
        } else {
          const choice = choices[conflictIndex];
          nodes.push(conflictCard(segment, conflictIndex, index));
          line += choice ? chosenLines(segment, choice).length : segment.current.length;
          conflictIndex++;
        }
      });
      if (!choices.length) nodes.splice(0, nodes.length, reviewBlock());
      const scroll = list.scrollTop;
      list.replaceChildren(...nodes);
      list.scrollTop = scroll;
    }
    updateStatus();
  }
  editor.oninput = updateStatus;

  async function finish() {
    if (save.disabled) return;
    const result = resultText();
    if (hasConflictMarkers(result, markerSize)) return;
    saving = true;
    save.disabled = true;
    try { await options.resolve(result); }
    finally { saving = false; updateStatus(); }
  }

  function renderDeleted() {
    const deletedSide = versions.current === null ? labels[0] : labels[1];
    const keptSide = versions.current === null ? labels[1] : labels[0];
    const kept = versions.current ?? versions.incoming ?? '';
    const card = element('section', 'conflict-card');
    card.append(element('div', 'conflict-card-head', t('resolver.deleted', { deleted: deletedSide, kept: keptSide })));
    const code = element('div', 'conflict-result-code');
    const show = (tokens?: Token[][] | null) => code.replaceChildren(...kept.split('\n').slice(0, 200)
      .map((line, offset) => codeLine(offset + 1, line, 'same', tokens?.[offset])));
    show();
    void loadSyntax(options.file).then(loaded => { if (loaded) show(loaded(kept)); });
    const actions = element('div', 'conflict-actions');
    actions.append(button(t('resolver.keepFile', { side: keptSide.toLowerCase() }), () => void options.resolve(kept), 'primary'),
      button(t('resolver.deleteFile'), () => void options.resolve(null)));
    card.append(code, actions);
    view.append(card);
  }

  render();
  void loadSyntax(options.file).then(loaded => {
    if (!loaded || !view.isConnected) return;
    color = loaded;
    paint();
    // Redrawing would lose what is being typed: the colours then show with the next change.
    if (editing < 0 && !raw) render();
  });
  queueMicrotask(() => list.querySelector<HTMLElement>('.conflict-card[data-open=true]')?.scrollIntoView({ block: 'start' }));
  return {
    /** The user made choices or edits that a reload would discard. */
    hasChanges: () => choices.some(Boolean) || editing >= 0 || (raw ? rawSource !== initial || editor.value !== rawInitial : guidedText() !== initial),
  };
}

import { icon } from './icons';
import { buildText, chosenLines, hasConflictMarkers, parseConflicts, restoreEditorText, type Choice, type Conflict } from './conflict-model';
import { sideBySide, type Piece } from './text-diff';

export type Versions = { current: string | null; incoming: string | null; result: string | null; marker_size: number };
type Options = {
  file: string;
  versions: Versions;
  /** Names of the two sides, e.g. ['Versione attuale', 'In arrivo']. */
  labels: [string, string];
  /** Saves the result; `null` deletes the file. */
  resolve: (result: string | null) => Promise<void>;
};

const choiceNames = (labels: [string, string]): Record<string, string> => ({
  current: 'usa ' + labels[0].toLowerCase(),
  incoming: 'usa ' + labels[1].toLowerCase(),
  'current-incoming': 'entrambe, ' + labels[0].toLowerCase() + ' prima',
  'incoming-current': 'entrambe, ' + labels[1].toLowerCase() + ' prima',
  custom: 'modificato a mano',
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

function codeLine(number: number | null, text: string | null, kind: string, pieces?: Piece[]) {
  const row = element('div', 'code-line ' + kind);
  row.append(element('span', 'code-number', number === null ? '' : String(number)));
  const content = element('span', 'code-text');
  if (text === null) content.classList.add('code-empty');
  else if (pieces) for (const piece of pieces) content.append(piece.changed ? element('mark', '', piece.text) : document.createTextNode(piece.text));
  else content.textContent = text || ' ';
  row.append(content);
  return row;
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

  const bar = element('div', 'resolver-bar');
  const title = element('div', 'resolver-file');
  title.append(icon('file'), element('strong', '', options.file));
  const progress = element('span', 'resolver-progress');
  const previous = button('', () => jump(-1), 'icon-button');
  previous.append(icon('up'));
  previous.title = 'Conflitto precedente da risolvere';
  const next = button('', () => jump(1), 'icon-button');
  next.append(icon('down'));
  next.title = 'Prossimo conflitto da risolvere';
  const mode = element('div', 'segmented resolver-mode');
  const guided = button('Guidata', () => setRaw(false));
  const whole = button('File intero', () => setRaw(true));
  mode.append(guided, whole);
  bar.append(title, progress, previous, next, mode);
  const list = element('div', 'resolver-list');
  const editor = element('textarea', 'resolver-raw');
  editor.spellcheck = false;
  editor.setAttribute('aria-label', 'Contenuto del file risolto');
  const footer = element('div', 'resolver-footer');
  const status = element('span', 'resolver-status');
  const save = button('Segna come risolto', () => void finish(), 'primary');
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
    }
    raw = value;
    render();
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
      ? (markers ? 'Marcatori presenti' : 'Nessun marcatore')
      : `${total - left} di ${total} risolti`;
    progress.dataset.done = String(done);
    status.textContent = left
      ? (left === 1 ? 'Resta 1 conflitto da risolvere.' : `Restano ${left} conflitti da risolvere.`)
      : markers ? 'Rimuovi i marcatori di conflitto rimasti in «File intero».'
      : 'Segna il file come risolto per continuare.';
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
      if (from > cursor) block.append(button(`Mostra ${from - cursor} righe invariate`, () => { expanded.add(index); render(); }, 'shared-more'));
      for (let line = from; line < to; line++) block.append(codeLine(start + line, lines[line], 'same'));
      cursor = to;
    }
    if (cursor < lines.length) block.append(button(`Mostra ${lines.length - cursor} righe invariate`, () => { expanded.add(index); render(); }, 'shared-more'));
    return block;
  }

  function conflictCard(conflict: Conflict, index: number) {
    const choice = choices[index];
    const card = element('section', 'conflict-card');
    card.dataset.open = String(!choice);
    const head = element('div', 'conflict-card-head');
    head.append(element('strong', '', 'Conflitto ' + (index + 1)));
    const state = element('span', 'conflict-state', choice ? 'Risolto · ' + names[typeof choice === 'object' ? 'custom' : choice] : 'Da risolvere');
    state.dataset.done = String(!!choice);
    head.append(state);
    if (choice) head.append(button('Cambia scelta', () => { choices[index] = null; render(); }));
    card.append(head);

    if (editing === index) {
      const area = element('textarea', 'conflict-custom');
      area.spellcheck = false;
      area.value = (choice ? chosenLines(conflict, choice) : [...conflict.current, ...conflict.incoming]).join('\n');
      area.rows = Math.min(16, Math.max(4, area.value.split('\n').length + 1));
      const actions = element('div', 'conflict-actions');
      actions.append(button('Annulla', () => { editing = -1; render(); }),
        button('Applica', () => { choices[index] = { custom: area.value }; editing = -1; render(); revealNext(index); }, 'primary'));
      card.append(area, actions);
      queueMicrotask(() => area.focus());
      return card;
    }

    if (choice) {
      const result = element('div', 'conflict-result-code');
      const lines = chosenLines(conflict, choice);
      if (!lines.length) result.append(element('p', 'conflict-empty', 'Nessuna riga: il blocco viene rimosso.'));
      lines.forEach((line, offset) => result.append(codeLine(conflict.currentStart + offset, line, 'chosen')));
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
      header.append(name, button('Usa questa', () => pick(value as Choice), 'primary'));
      columns[side].append(header);
    });
    const left = element('div', 'conflict-code');
    const right = element('div', 'conflict-code');
    const rows = sideBySide(conflict.current, conflict.incoming, conflict.currentStart, conflict.incomingStart);
    if (rows.some(row => row.uncompared)) {
      card.append(element('p', 'conflict-empty', 'Blocco troppo grande per evidenziare tutte le differenze.'));
    }
    for (const row of rows) {
      left.append(row.left ? codeLine(row.left.line, row.left.text, row.left.changed ? 'changed' : 'same', row.left.pieces) : codeLine(null, null, 'filler'));
      right.append(row.right ? codeLine(row.right.line, row.right.text, row.right.changed ? 'changed' : 'same', row.right.pieces) : codeLine(null, null, 'filler'));
    }
    if (!conflict.current.length) left.append(element('p', 'conflict-empty', 'Nessuna riga in questa versione.'));
    if (!conflict.incoming.length) right.append(element('p', 'conflict-empty', 'Nessuna riga in questa versione.'));
    columns[0].append(left);
    columns[1].append(right);
    sides.append(...columns);
    card.append(sides);
    if (conflict.base) {
      const base = element('details', 'conflict-base');
      base.append(element('summary', '', 'Versione comune di partenza'), ...conflict.base.map((line, offset) => codeLine(offset + 1, line, 'same')));
      card.append(base);
    }
    const actions = element('div', 'conflict-actions');
    actions.append(
      button(`Entrambe: ${labels[0].toLowerCase()} poi ${labels[1].toLowerCase()}`, () => pick('current-incoming')),
      button(`Entrambe: ${labels[1].toLowerCase()} poi ${labels[0].toLowerCase()}`, () => pick('incoming-current')),
      button('Modifica a mano…', () => { editing = index; render(); }),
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
      card.append(element('div', 'conflict-card-head', 'Marcatori di conflitto incompleti'),
        element('p', 'conflict-empty', 'Apri «File intero» per controllare e rimuovere i marcatori rimasti.'));
      return card;
    }
    const result = text.split('\n');
    const current = (versions.current ?? '').split('\n');
    const rows = sideBySide(current, result);
    const changed = rows.filter(row => row.left?.changed || row.right?.changed).length;
    const incomplete = rows.some(row => row.uncompared);
    const summary = incomplete ? 'Confronto parziale per le dimensioni del file'
      : changed ? `${changed} righe diverse da ${labels[0].toLowerCase()}` : 'Identico a ' + labels[0].toLowerCase();
    const head = element('div', 'conflict-card-head');
    head.append(element('strong', '', 'Nessun marcatore di conflitto'),
      element('span', 'conflict-state', summary));
    head.lastElementChild!.setAttribute('data-done', 'true');
    card.append(head, element('p', 'conflict-empty', 'Rivedi il risultato rispetto alla versione attuale, poi segna il file come risolto. Per modificarlo usa «File intero».'));
    const sides = element('div', 'conflict-sides');
    const left = element('div', 'conflict-side ours');
    const right = element('div', 'conflict-side theirs');
    const headLeft = element('div', 'conflict-side-head');
    headLeft.append(element('strong', '', labels[0]));
    const headRight = element('div', 'conflict-side-head');
    headRight.append(element('strong', '', 'Risultato'));
    const codeLeft = element('div', 'conflict-code');
    const codeRight = element('div', 'conflict-code');
    // Show changed rows with three lines of context; fold the rest.
    const keep = rows.map((_, index) => rows.slice(Math.max(0, index - 3), index + 4)
      .some(near => near.uncompared || near.left?.changed || near.right?.changed));
    let folded = 0;
    const flushFold = () => {
      if (!folded) return;
      codeLeft.append(element('div', 'review-fold', `… ${folded} righe uguali …`));
      codeRight.append(element('div', 'review-fold', `… ${folded} righe uguali …`));
      folded = 0;
    };
    rows.forEach((row, index) => {
      if (!keep[index]) { folded++; return; }
      flushFold();
      codeLeft.append(row.left ? codeLine(row.left.line, row.left.text, row.left.changed ? 'changed' : 'same', row.left.pieces) : codeLine(null, null, 'filler'));
      codeRight.append(row.right ? codeLine(row.right.line, row.right.text, row.right.changed ? 'changed' : 'same', row.right.pieces) : codeLine(null, null, 'filler'));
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
          nodes.push(conflictCard(segment, conflictIndex));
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
    card.append(element('div', 'conflict-card-head', `Il file è stato eliminato in «${deletedSide}» e modificato in «${keptSide}».`));
    const code = element('div', 'conflict-result-code');
    kept.split('\n').slice(0, 200).forEach((line, offset) => code.append(codeLine(offset + 1, line, 'same')));
    const actions = element('div', 'conflict-actions');
    actions.append(button('Mantieni il file (' + keptSide.toLowerCase() + ')', () => void options.resolve(kept), 'primary'),
      button('Elimina il file', () => void options.resolve(null)));
    card.append(code, actions);
    view.append(card);
  }

  render();
  queueMicrotask(() => list.querySelector<HTMLElement>('.conflict-card[data-open=true]')?.scrollIntoView({ block: 'start' }));
  return {
    /** The user made choices or edits that a reload would discard. */
    hasChanges: () => choices.some(Boolean) || editing >= 0 || (raw ? rawSource !== initial || editor.value !== rawInitial : guidedText() !== initial),
  };
}

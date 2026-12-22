# Colorazione della sintassi: piano

**Goal:** colorare diff e conflitti, leggere un file intero, aprirlo nell'editor esterno.

**Architecture:** la logica pura (linguaggio, limiti, token, lettura della patch) sta in `syntax-model.ts`; `syntax.ts` carica highlight.js in un chunk separato e crea i nodi DOM. Il backend legge i file in `files.rs` e avvia l'editor in `editor.rs`.

**Tech Stack:** TypeScript, highlight.js 11, Rust, Tauri 2.

**Spec:** `docs/superpowers/specs/2026-12-22-syntax-highlighting-design.md`

**Esecuzione:** nella sessione corrente, un commit per task.

## Global Constraints

- Testi in italiano e inglese in `src/i18n`; il backend emette solo codici.
- Limiti: 512 KB, 8.000 righe, 2.000 caratteri per riga; visualizzatore 5 MB.
- Nessun trailer `Co-Authored-By`.

## Review Focus

- Riga rimossa che inizia con `-- `: nella patch è `--- …` e non è un'intestazione (task 1).
- File CRLF, vuoto o senza a capo finale: il testo mostrato resta identico (task 1).
- Conflitto in corso di modifica quando arrivano i colori: il testo digitato non si perde (task 1).
- Percorso con `..` o collegamento simbolico che esce dal repository: rifiutato (task 2 e 3).
- Editor configurato inesistente o con spazi nel percorso: messaggio chiaro, argomenti corretti (task 3).

### Task 1: colori nei diff e nei conflitti

**Files:** creare `src/syntax-model.ts`, `src/syntax.ts`, `src/syntax-languages.ts`, `tests/syntax-model.test.mjs`; modificare `src/diff.ts`, `src/conflict-editor.ts`, `src/changes.ts`, `src/graph.ts`, `src/pull-detail.ts`, `src/merge.ts`, `src/stash.ts`, `src/style.css`.

**Produces:** `languageOf(file)`, `isPlain(text)`, `highlightLines(run, text, language): Token[][] | null`, `mergePieces(tokens, pieces)`, `parsePatch(patch, file)`, `colorHunk(lines, color)`, `loadSyntax(file): Promise<Colorer | null>`, `appendTokens(host, tokens)`.

- [ ] Test, implementazione, `npm test`, commit.

### Task 2: visualizzatore

**Files:** creare `src/file-viewer.ts`, `src-tauri/src/files.rs`, `src-tauri/tests/files.rs`; modificare `lib.rs`, `changes.ts`, `graph.ts`, i18n.

**Produces:** `openFileViewer({ repo, file, sha? })`; comando `read_file(path, file, sha?) -> { kind: 'text' | 'binary' | 'too_large', text, size }`.

- [ ] Test Rust, implementazione, commit.

### Task 3: editor esterno

**Files:** creare `src-tauri/src/editor.rs`; modificare `lib.rs`, `settings.ts`, `settings-view.ts`, `file-viewer.ts`, i18n, `tauri.conf.json`.

**Produces:** comando `open_in_editor(path, file, command)`; impostazione `editor: string`.

- [ ] Test Rust, implementazione, commit.

### Task 4: chiusura

- [ ] Note di terze parti, README, build, test, prova nell'app.

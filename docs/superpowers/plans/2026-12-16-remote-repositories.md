# Repository remoti Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Registrare repository di un provider senza clonarli e gestirne PR, pipeline e release via API.

**Architecture:** Un progetto remoto ha `path = "remote:" + URL https del repo`. `collaboration::repository` e `collaboration::remotes` riconoscono il prefisso e restituiscono il repo senza Git, così tutti i comandi API esistenti funzionano. Il frontend riconosce il prefisso, mostra il badge nuvola e limita la vista a Pull request e Pipeline.

**Tech Stack:** Tauri 2, Rust, TypeScript senza framework, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-16-remote-repositories-design.md`

## Global Constraints

- Prefisso del percorso virtuale: `remote:` seguito dall'URL https restituito dal provider, senza credenziali.
- Testi UI in italiano: "Aggiungi come remoti", "Remoto, non clonato", "Clona per lavorarci in locale".
- Nessun comando Git può girare con cwd su un percorso `remote:`.
- Il file progetti mantiene lo stesso schema JSON.

## Review Focus

- Avvio con un progetto remoto attivo salvato in `active-project`: deve aprire la vista remota senza errori Git.
- Token rimosso dopo l'aggiunta: la riga resta, il banner rimanda alle Impostazioni.
- Stesso repo aggiunto due volte, o già clonato: non si duplica e l'import lo segna come importato.
- Vista minimal: i remoti non devono comparire né rompere Pull e Push.
- Merge di una PR da remoto: nessun tentativo di cancellare il branch via `git push`.

---

### Task 1: Riconoscimento del percorso virtuale in Rust

**Files:**
- Modify: `apps/desktop/src-tauri/src/collaboration.rs`
- Modify: `apps/desktop/src-tauri/src/projects.rs`
- Modify: `apps/desktop/src-tauri/src/lib.rs`
- Test: `apps/desktop/src-tauri/tests/remote_projects.rs`

**Interfaces:**
- Produces: `pub const REMOTE_PREFIX: &str = "remote:"` e `pub fn remote_project(path: &Path) -> Option<Repository>` in `collaboration.rs`.
- Produces: `projects::add_remote_projects(store: &Path, urls: Vec<String>, group: &str) -> Result<Vec<Project>, String>` e comando Tauri `add_remote_repositories(urls: Vec<String>, group: String) -> Vec<Project>`.

- [ ] Test: `remote_project(Path::new("remote:https://github.com/me/app"))` dà provider GitHub, owner `me`, name `app`, remote `origin`. Un percorso assoluto dà `None`. `remotes()` e `repository(_, "qualsiasi")` sul percorso virtuale restituiscono lo stesso repo.
- [ ] Test: `add_remote_projects` salva `path` `remote:https://github.com/me/app`, nome `app`, provider `GitHub`, gruppo dato. Una seconda chiamata non duplica. Un URL non provider è rifiutato. `missing` non include il percorso virtuale. `relocate_project` dal virtuale a una cartella clonata mantiene gruppo e posizione.
- [ ] Implementa. In `remotes`/`repository` controlla prima `remote_project`. `missing` esclude i percorsi con prefisso. `deletable_source` restituisce `None` per un remoto. `start_pipeline` e `pull_draft` validano il nome branch con `git check-ref-format` senza cwd. `demo_ci_commit` restituisce `Ok(None)` per il prefisso.
- [ ] `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` verde.
- [ ] Commit.

### Task 2: Import come remoti

**Files:**
- Modify: `apps/desktop/src/provider-import.ts`

**Interfaces:**
- Consumes: comando `add_remote_repositories`.

- [ ] Pulsante secondario "Aggiungi come remoti" nel footer, abilitato con almeno una selezione anche senza cartella di destinazione. Invoca con `https_url` ripulito, segna le righe "☁ Aggiunto", chiama `onImported`.
- [ ] `npm run build` senza errori. Commit.

### Task 3: Lista e vista del repo remoto

**Files:**
- Create: `apps/desktop/src/remote-project.ts`
- Modify: `apps/desktop/src/app.ts`, `apps/desktop/src/collaboration.ts`, `apps/desktop/src/minimal.ts`, `apps/desktop/src/style.css`
- Test: `apps/desktop/tests/remote-project.test.mjs`

**Interfaces:**
- Produces: `isRemotePath(path: string): boolean`, `remoteUrl(path: string): string`.

- [ ] Test: `isRemotePath('remote:https://github.com/a/b')` vero, `'/home/a'` falso, `remoteUrl` restituisce l'URL.
- [ ] Badge nuvola sovrapposto in alto a destra del logo, tooltip "Remoto, non clonato". Nessun badge sync, agent o pending. Menu senza "Apri la cartella".
- [ ] `showRepository` per un remoto: niente worktree; mostra collaborazione sul percorso virtuale, nasconde schede Cronologia, Modifiche, Submodule, Worktree, terminale e sync bar. Banner con "Clona per lavorarci in locale" che apre il dialog di clone e poi chiama `relocate_project`. Se l'account del provider non è collegato, il banner lo dice con "Apri Impostazioni".
- [ ] `collaboration.ts`: nasconde "Crea pull request" e salta `read_sync_status` per i remoti. `minimal.ts` filtra i remoti.
- [ ] `npm test` e `npm run build` verdi. Prova in Playwright sul build Vite con `invoke` simulato. Commit.

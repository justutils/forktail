# Piano di implementazione del client Git Linux

> Per l'esecuzione, usare `superpowers:executing-plans` oppure `superpowers:subagent-driven-development`. Le caselle indicano i passaggi da verificare.

**Obiettivo** — Rilasciare un primo client Linux utilizzabile su repository reali, dall'importazione alla risoluzione di un merge, con terminale integrato.

**Architettura** — Interfaccia desktop TypeScript e backend locale Rust tramite Tauri, dopo la prova tecnica. La UI invoca operazioni tipizzate sul Git installato e il terminale usa uno pseudoterminale. Git e stato del progetto restano indipendenti dal runtime desktop per rendere praticabile il passaggio a Electron se la prova lo richiede.

**Stack proposto** — Tauri, Rust, TypeScript, Vite, xterm.js, Git di sistema.

**Specifica** — [Client Git desktop e Progressive Delivery](../specs/2026-11-27-client-git-linux-design.md).

## Perimetro e condizioni

- Linux è la prima piattaforma. macOS e Windows sono obiettivi del prodotto.
- Il primo client copre apertura, clone, importazione, grafo, diff, staging, commit, sync, branch, merge, risoluzione dei conflitti e terminale.
- La modalità minimal, pensata per chi non usa Git, è descritta nella [specifica](../specs/2026-11-27-client-git-linux-design.md#modalità-minimal). Non ha task in questo piano finché non viene confermata.
- Git avanzato, integrazioni specifiche per Codex e Claude Code, CI e progressive delivery hanno piani successivi. La prova tecnica include comunque l'avvio manuale di un agente nel terminale.
- Le prove che scrivono sul filesystem o fanno push usano repository temporanei e un remote locale.

## Struttura prevista

| Percorso | Responsabilità |
|---|---|
| `apps/desktop/src-tauri/src/main.rs` | Avvio desktop e registrazione dei comandi |
| `apps/desktop/src-tauri/src/projects.rs` | Scansione, identità del repository e persistenza |
| `apps/desktop/src-tauri/src/git.rs` | Esecuzione Git e lettura di stato, log e diff |
| `apps/desktop/src-tauri/src/merge.rs` | Confronto, stato del merge e risoluzione |
| `apps/desktop/src-tauri/src/terminal.rs` | Sessioni PTY, dimensioni e ciclo di vita |
| `apps/desktop/src/{app,projects,graph,changes,merge,terminal}.ts` | Navigazione e viste desktop |
| `apps/desktop/src-tauri/tests/` e `apps/desktop/tests/` | Fixture Git e verifiche delle viste |

## Verifiche da tenere in evidenza

- Una cartella raggiunta anche tramite link simbolico non crea un doppione. Le righe già importate restano spuntate durante la selezione in blocco. Task 2.
- Un commit o un worktree scomparso non impedisce di riaprire il progetto. Task 3.
- I nomi con spazi e caratteri speciali arrivano a Git come argomenti singoli. Task 4.
- Un cambio di HEAD o dello stato di lavoro dopo l'anteprima invalida il piano di merge e richiede un riepilogo aggiornato. Task 5.
- Un merge aperto da terminale viene riconosciuto dopo il riavvio e può essere ripreso dall'app. Task 5.

### Task 1 · Validare Tauri su Linux

**File** — `apps/desktop/package.json`, `apps/desktop/src/app.ts`, `apps/desktop/src-tauri/src/{main,terminal}.rs`.

- [ ] Preparare una fixture fuori dal repo con cronologia ampia e un diff corposo, registrando numero di commit, righe e distro usata.
- [ ] Collegare una vista di diff a una build locale Tauri e aprire una shell interattiva nello stesso workspace. Verificare input, resize, Ctrl+C e uscita. Avviare manualmente una CLI agente disponibile nel terminale.
- [ ] Registrare tempo di avvio, RAM a riposo e sotto carico includendo i processi WebView, consumo dell'agente a parte, fluidità del diff e latenza d'input. Ripetere avvii freddi e caldi con la stessa fixture.
- [ ] Confermare Tauri dopo la prova su Linux. Se diff o PTY risultano incompatibili o poco usabili, ripetere la prova in Electron prima di proseguire con i task applicativi. Se manca una CLI agente configurata, registrare quella verifica come pendente.

**Risultato della prova su EndeavourOS.** La build di debug di Tauri 2.12.7 con WebKitGTK 2.54.3 è stata eseguita tre volte su Xvfb. Il repository di prova contiene 15.001 commit. L'interfaccia carica i primi 100 e mostra un diff testuale di 16.005 righe. Il primo avvio ha richiesto 855 ms, i due successivi 317 e 327 ms. Il diff è arrivato al secondo frame in 42–46 ms e il 95º percentile degli intervalli di frame durante lo scroll programmato è stato di 17 ms. La memoria proporzionale dell'app e dei processi figli è stata di 215–240 MiB dopo il caricamento iniziale e 231–256 MiB con diff e terminale attivi. Il ciclo input-output dopo Ctrl+C ha richiesto 2–7 ms. Directory di lavoro, resize, Ctrl+C e uscita dalla shell sono riusciti in tutti e tre gli avvii.

Queste misure supportano l'uso di Tauri per il primo client. La prova usa un diff in testo semplice e una build di debug su display virtuale, quindi i numeri non rappresentano il client finale. Il PTY esegue `codex --version`. L'avvio manuale della sessione interattiva con agente e le relative misure restano da verificare.

### Task 2 · Importazione e gruppi

**File** — `apps/desktop/src-tauri/src/projects.rs`, `apps/desktop/src/projects.ts`, `apps/desktop/src-tauri/tests/projects.rs`, `apps/desktop/tests/projects.test.ts`.

**Contratto** — `scan_repositories(folder) → RepoCandidate[]` e `import_repositories(paths, group_id) → Project[]`. Ogni candidato contiene percorso canonico, nome, provider e indicazione di presenza. L'importazione riconvalida i percorsi, salta quelli già registrati e conserva i relativi gruppi.

- [ ] Scrivere e far fallire le verifiche per alias dello stesso percorso, voci già importate spuntate e disabilitate, selezione in blocco limitata ai candidati nuovi e conteggio a zero con conferma disabilitata.
- [ ] Implementare scansione, registro locale e importazione con scrittura atomica. Saltare metadati Git e directory non leggibili durante la scansione. Evitare cicli causati da link simbolici.
- [ ] Aggiungere apertura singola, clone da URL con destinazione esplicita e popup **Importa repository…** con checkbox, gruppi e azioni di selezione.
- [ ] Eseguire `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --test projects` e, da `apps/desktop`, `npm test -- projects`. Verificare anche due importazioni successive della stessa cartella.

### Task 3 · Grafo e ripristino della vista

**File** — `apps/desktop/src-tauri/src/git.rs`, `apps/desktop/src/{app,graph}.ts`, `apps/desktop/tests/navigation.test.ts`.

**Contratto** — `read_graph(repo, cursor) → GraphPage`. Ogni commit porta SHA, genitori, oggetto e riferimenti. `ViewState` conserva identificatori stabili di worktree, vista e selezione.

- [ ] Scrivere e far fallire le verifiche per grafo senza dettaglio alla prima apertura, ripristino per repo e ripiego al grafo quando l'oggetto salvato scompare.
- [ ] Implementare navigazione tra progetti nella stessa finestra, sidebar comprimibile, icone provider e caricamento progressivo del grafo. Aprire il dettaglio solo alla selezione e conservare grafo e selezione quando si passa al diff.
- [ ] Eseguire `npm test -- navigation` da `apps/desktop`. Scambiare due repo e riaprire l'app verificando gruppo, worktree e vista.

### Task 4 · Working copy e comandi quotidiani

**File** — `apps/desktop/src-tauri/src/git.rs`, `apps/desktop/src/changes.ts`, `apps/desktop/src-tauri/tests/worktree.rs`.

**Contratto** — `read_status(repo) → WorktreeStatus`, `read_diff(repo, selection) → Diff`, `stage(repo, selection) → WorktreeStatus`. Le scritture aggiornano la vista sul risultato effettivo di Git e sono serializzate per repository.

- [ ] Scrivere e far fallire le verifiche per percorsi con spazi, staging di un solo hunk lasciando il resto unstaged, branch con modifiche locali e push rifiutato da un remote di prova.
- [ ] Implementare staging e unstage, commit, branch e fetch/pull/push. Eseguire Git con argomenti separati. Prima di confermare azioni di sync mostrare remote, branch e commit coinvolti.
- [ ] Eseguire `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --test worktree` e provare commit e push verso un remote locale dall'app.

### Task 5 · Confronto, merge e conflitti

**File** — `apps/desktop/src-tauri/src/merge.rs`, `apps/desktop/src/merge.ts`, `apps/desktop/src-tauri/tests/merge.rs`, `apps/desktop/tests/merge.test.ts`.

**Contratto** — `preview_merge(repo, source, target) → MergePreview`; `start_merge(repo, preview) → MergeState`; `read_merge_state(repo) → MergeState`. Lo stato distingue merge assente, file in conflitto, tutti risolti e merge completato. Risoluzione, prosecuzione e annullamento operano sul worktree interessato.

- [ ] Scrivere e far fallire le verifiche per confronto per commit e aggregato, anteprima obsoleta dopo uno spostamento di HEAD, conflitto sorgente/destinazione e recupero di un merge avviato dal terminale.
- [ ] Implementare il confronto con **Tutte le modifiche**, il toggle ricordato e il riepilogo che identifica chiaramente il branch destinatario. Riconvalidare ref e stato del worktree alla conferma.
- [ ] Implementare editor del risultato e azioni per segnare risolto, continuare e annullare. Il riepilogo persistente ricava il conflitto dallo stato Git e lo rende raggiungibile da grafo e lista progetti.
- [ ] Eseguire `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --test merge` e `npm test -- merge` da `apps/desktop`. Ripetere il percorso del mockup con una vera fixture Git.

### Task 6 · Terminale e prima build di prova

**File** — `apps/desktop/src-tauri/src/terminal.rs`, `apps/desktop/src/terminal.ts`, `apps/desktop/src-tauri/tests/terminal.rs`, `apps/desktop/README.md`.

**Contratto** — `open_terminal(repo, worktree) → TerminalId`, `write_terminal(id, bytes)`, `resize_terminal(id, cols, rows)`, `close_terminal(id)`. Le sessioni appartengono al worktree che le ha aperte.

- [ ] Verificare shell nella directory corretta, resize e ritorno alla sessione giusta dopo il cambio di progetto. Verificare la chiusura del processo alla chiusura della scheda.
- [ ] Integrare il PTY validato nel task 1 nella navigazione e aggiornare lo stato Git quando la shell modifica il repository.
- [ ] Eseguire l'intera suite Rust e TypeScript, costruire il bundle Linux con `npm run tauri build` da `apps/desktop` e provare apertura, importazione, grafo, merge e terminale dal bundle.
- [ ] Documentare avvio e prova con repo locali. Registrare distro e architettura verificate e i risultati della prova Tauri.

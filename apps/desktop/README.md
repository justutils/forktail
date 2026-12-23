# Forktail desktop

Prima versione Linux del client Git. Per lo sviluppo servono Git, curl, Node.js, Rust e le dipendenze Linux di Tauri, fra cui WebKitGTK 4.1. Il pacchetto .deb dichiara Git 2.31+, curl 7.76+ e xdg-utils come dipendenze. Il pacchetto .rpm dichiara gli stessi programmi senza versione minima. Il selettore grafico usa Zenity quando disponibile. Puoi anche inserire direttamente il percorso.

Da `apps/desktop`:

```sh
npm ci
npm run tauri dev
```

Per verificare e costruire l'eseguibile di prova:

```sh
npm test
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
npm run tauri build -- --debug --no-bundle
mkdir -p src-tauri/target/standalone
cp src-tauri/target/debug/forktail src-tauri/target/standalone/
```

Cargo non elimina mai le vecchie versioni compilate da `src-tauri/target`. Su Linux, ogni `npm run tauri` cancella prima
quelle che la build dello stesso profilo non usa più da almeno 3 giorni. Per vedere cosa verrebbe eliminato:

```sh
npm run prune-target -- --dry-run
```

Usa **Apri repository…** per aprire direttamente un repository locale oppure cercare i progetti dentro una cartella di lavoro. Nella lista, i repository già registrati rimangono spuntati. La scansione si ferma alla radice di ogni repository trovato. Il menu su ogni riga permette di spostare il progetto in un gruppo.

Da **Importa da un provider…**, **Aggiungi come remoti** registra i repository selezionati senza clonarli. Nella lista hanno una piccola nuvola sul logo del provider. Aprendoli vedi solo pull request, pipeline e release, letti tramite le API del provider. Dopo il merge puoi eliminare il branch sorgente anche senza clone. La creazione di pull request, la cronologia e le modifiche locali richiedono un clone. **Clona per lavorarci in locale** lo crea e mantiene gruppo e posizione nella lista. Senza account collegato la riga appare attenuata. I repository remoti non compaiono nella vista minimal.

Seleziona un progetto per aprire il grafo, il terminale o confrontare un branch con quello corrente. Il client ricorda il commit e il file selezionati per progetto. Un merge in sospeso è indicato nella lista progetti e nella vista del repository. L'editor risolve i conflitti nei file di testo. Per binari e collegamenti simbolici, usa il terminale.

Accanto al diff di un file, **Vedi file** lo mostra intero in sola lettura, com’era nel commit o com’è nel worktree. **Apri nell’editor** apre il file del worktree con il comando scelto in **Impostazioni → Comportamento → Editor esterno**, per esempio `code`. Se il campo è vuoto, usa l’editor di testo del sistema.

Il pannello **Output** nella barra in fondo alla finestra mostra le operazioni Git recenti per il repository attivo, con esito e messaggi del comando. Il riepilogo dell’ultima operazione resta visibile anche a pannello chiuso. Il log è disponibile per la durata della sessione dell’app.

Il selettore **Worktree** apre il worktree principale o uno collegato. **Nuovo worktree…** crea un branch dal commit corrente in una nuova cartella. Il progetto ricorda l’ultimo worktree selezionato e ciascun worktree ha il proprio terminale.

**Apri Codex** e **Apri Claude Code** avviano le CLI installate nel PATH in schede dedicate del worktree attivo. La shell rimane disponibile nella propria scheda. Il pallino indica una sessione aperta. Quando la CLI invia eventi tramite gli hook locali, la scheda mostra **Pronto**, **Sta lavorando** o **In attesa di te**. Se Codex chiede di rivedere gli hook, usa il suo comando `/hooks` per esaminare quelli di stato. Gli eventi di stato viaggiano in un file temporaneo locale senza contenuto della conversazione.

In **Modifiche locali e sincronizzazione → Stash** puoi salvare le modifiche con un messaggio facoltativo, includere i file non tracciati, consultare il diff e applicare uno stash al worktree attivo. Lo stash resta disponibile nell’elenco dopo l’applicazione.

Dal dettaglio di un commit, **Cherry-pick…** lo applica al branch attivo e **Revert…** crea un commit che ne annulla le modifiche. L’editor dei conflitti permette di continuare o annullare entrambe le operazioni. Per i commit di merge, scegli il genitore di riferimento per aggiornare il diff e abilitare l’azione.

## Git avanzato e vista minimal

Dal confronto tra branch, **Ribasa** riposiziona i commit del branch attivo sul branch scelto. Dal dettaglio del commit puoi creare un tag locale o accorpare una sequenza lineare di commit fino a HEAD. **Recupero della cronologia** crea un branch da un punto salvato prima di rebase o squash.

**Vista minimal** presenta i repository con Pull e Push. Il popup di Push permette di scegliere i file e il messaggio. Se manca un remoto, il commit resta locale. Pull si ferma se ci sono modifiche o commit locali da inviare. Se i branch divergono, usa la vista completa per integrarli. La voce **Opzioni** gestisce l’identità per repository, il modello del messaggio e la rimozione dall’elenco.

## Repository di prova

Da questa directory, esegui `bash create-demo-repo.sh` per generare una copia separata su cui provare il client. Apri il percorso indicato come **Repository**. Il remote `origin` punta a un repository bare locale.

- Seleziona il worktree **prova** per applicare il commit di `feature/docs` con **Cherry-pick…** nel dettaglio del commit.
- Il commit di `feature/timeout` entra in conflitto con `main` e con il branch `prova` finché il loro timeout resta a 60 secondi. Usalo per provare l’editor dei conflitti con un merge o un cherry-pick.
- Il branch locale `feature/squash` contiene due commit consecutivi da accorpare.
- Lo stash **Appunti della demo** contiene una modifica tracciata e un file non tracciato. Puoi visualizzarlo e applicarlo al worktree selezionato.
- In **CI e collaborazione**, apri **Build dimostrativa** per consultare il job, il log e l’artefatto `demo-build.zip`. Puoi aprire la stessa pipeline dal commit «Imposta il timeout a 60 secondi». I dati CI della demo sono locali e predefiniti.
- Per ripartire dallo scenario iniziale, genera un’altra copia.

## Licenze di terzi

Dopo aver cambiato le dipendenze, rigenera le note incluse nei pacchetti:

```sh
node scripts/third-party-notices.mjs
```

## Build multipiattaforma

Il workflow **Desktop builds** esegue i test del client e produce pacchetti di
prova per Linux (.deb, .rpm e AppImage), macOS (.app in ZIP) e Windows (installer NSIS).
I pacchetti sono artefatti del workflow. Gli agenti richiedono le rispettive
CLI nel PATH. Su macOS conviene avviare il client da terminale se il PATH
della sessione grafica non include la directory di installazione delle CLI.

## Pubblicare una versione

1. Aggiorna la versione in `package.json`, `package-lock.json`, `src-tauri/tauri.conf.json`,
   `src-tauri/Cargo.toml` e `src-tauri/Cargo.lock`, poi unisci la modifica in `master`.
2. Crea su `master` un tag con la stessa versione, per esempio `v1.2.3`, e pubblicalo.
   Il workflow si ferma se il tag e la versione dell'app non coincidono.
3. Se build e test passano su tutte le piattaforme, il workflow crea una release in bozza
   con i pacchetti e il file `SHA256SUMS`.
4. Prova i pacchetti, rivedi le note e pubblica la bozza da GitHub.

## Giro unico di prova su Linux

Genera il repository di prova con `bash create-demo-repo.sh` e aprilo con **Apri repository…**. Le
operazioni modificano solo quella copia.

1. Apri il grafo, seleziona un commit e controlla file e diff. Cambia branch e
   worktree. Apri **Output** per vedere esito e dettagli delle operazioni Git.
2. Dal worktree **prova**, prova cherry-pick di `feature/docs` e poi revert.
   Avvia un merge di `feature/timeout` su **prova**, risolvi il conflitto
   su `settings.conf` e termina il merge dall'app.
3. Passa a `feature/squash`, accorpa i due commit locali e verifica che
   **Recupero della cronologia** permetta di ricreare il branch originale.
4. In **Vista minimal**, prova Pull su **main**, poi modifica due file dalla
   shell e selezionane uno solo nel popup Push. Verifica che l'altro rimanga
   tra le modifiche locali. Quando riapri il client, controlla che ricordi la vista.
5. Apri una sessione Codex o Claude Code con la relativa CLI installata.
   Controlla lo stato sulla scheda, sul repository e nel riepilogo attività.
6. Torna alla vista completa e apri **CI e collaborazione**. Dalla build
   dimostrativa, consulta il job, il log e l'artefatto.

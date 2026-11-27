# Progressive Delivery desktop

Prima versione Linux del client Git. Richiede Git, Node.js, Rust e le dipendenze Linux di Tauri, fra cui WebKitGTK 4.1. Il selettore grafico usa Zenity quando disponibile. Puoi anche inserire direttamente il percorso.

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
```

Usa **Importa repository…** per aprire direttamente un repository oppure cercare i progetti dentro una cartella di lavoro. Nella lista, i repository già registrati rimangono spuntati. La scansione si ferma alla radice di ogni repository trovato. Il menu su ogni riga permette di spostare il progetto in un gruppo.

Seleziona un progetto per aprire il grafo, il terminale o confrontare un branch con quello corrente. Il client ricorda il commit e il file selezionati per progetto. Un merge in sospeso è indicato nella lista progetti e nella vista del repository. L'editor risolve i conflitti nei file di testo. Per binari e collegamenti simbolici, usa il terminale.

Il pannello **Output** nella barra in fondo alla finestra mostra le operazioni Git recenti per il repository attivo, con esito e messaggi del comando. Il riepilogo dell’ultima operazione resta visibile anche a pannello chiuso. Il log è disponibile per la durata della sessione dell’app.

Il selettore **Worktree** apre il worktree principale o uno collegato. **Nuovo worktree…** crea un branch dal commit corrente in una nuova cartella. Il progetto ricorda l’ultimo worktree selezionato e ciascun worktree ha il proprio terminale.

**Apri Codex** e **Apri Claude Code** avviano le CLI installate nel PATH in schede dedicate del worktree attivo. La shell rimane disponibile nella propria scheda. Il pallino indica una sessione aperta. Quando la CLI invia eventi tramite gli hook locali, la scheda mostra **Pronto**, **Sta lavorando** o **In attesa di te**. Se Codex chiede di rivedere gli hook, usa il suo comando `/hooks` per esaminare quelli di stato. Gli eventi di stato viaggiano in un file temporaneo locale senza contenuto della conversazione.

In **Modifiche locali e sincronizzazione → Stash** puoi salvare le modifiche con un messaggio facoltativo, includere i file non tracciati, consultare il diff e applicare uno stash al worktree attivo. Lo stash resta disponibile nell’elenco dopo l’applicazione.

Dal dettaglio di un commit, **Cherry-pick…** lo applica al branch attivo e **Revert…** crea un commit che ne annulla le modifiche. L’editor dei conflitti permette di continuare o annullare entrambe le operazioni. La scelta del genitore per i commit di merge resta da implementare.

## Repository di prova

Da questa directory, esegui `bash create-demo-repo.sh` per generare una copia separata su cui provare il client. Importa il percorso indicato come **Repository**. Il remote `origin` punta a un repository bare locale.

- Seleziona il worktree **prova** per applicare il commit di `feature/docs` con **Cherry-pick…** nel dettaglio del commit.
- Il commit di `feature/timeout` entra in conflitto con `main` e con il branch `prova` finché il loro timeout resta a 60 secondi. Usalo per provare l’editor dei conflitti con un merge o un cherry-pick.
- Lo stash **Appunti della demo** contiene una modifica tracciata e un file non tracciato. Puoi visualizzarlo e applicarlo al worktree selezionato.
- Per ripartire dallo scenario iniziale, genera un’altra copia.

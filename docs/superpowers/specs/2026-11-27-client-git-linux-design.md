# Client Git desktop e Progressive Delivery

## Obiettivo

Aprire un repository per leggere il grafo, confrontare branch o completare un merge senza avviare un IDE. Il prodotto coprirà anche le operazioni Git avanzate, il terminale e gli agenti CLI, la collaborazione, la CI e il progressive delivery. Innesta è il riferimento per i flussi di lavoro. Il client avrà un'interfaccia propria. [Manuale di Innesta](https://innesta.app/help/)

Linux è la prima piattaforma. macOS e Windows sono obiettivi del prodotto. La gratuità del client Git è il punto di partenza discusso. Licenza e modello economico dei servizi restano da decidere.

## Approccio desktop

Tauri è il candidato per Linux. Prima di confermarlo, il prototipo tecnico deve aprire un repo grande, visualizzare un diff corposo e mantenere attivi un terminale interattivo e una sessione agente. Si misurano avvio, RAM dell'app e della WebView, fluidità del diff e latenza del terminale. Il consumo dell'agente si misura a parte.

Electron è l'alternativa se la prova evidenzia limiti concreti del rendering o del terminale. Offre un motore di rendering comune e distribuisce Chromium e Node.js con l'app. La scelta si può verificare facendo la stessa prova con entrambi. Git, CI e rollout devono restare indipendenti dal sistema operativo. Shell, terminale, credenziali e avvio degli agenti hanno integrazioni specifiche per piattaforma.

## Progetti e importazione

La barra laterale mostra i repository importati in gruppi personalizzati e comprimibili. Ogni riga ha l'icona del provider a sinistra, il nome al centro e gli indicatori a destra. Cliccare il nome cambia repository nella stessa finestra e ripristina vista e worktree. La barra si può comprimere e il nome del repository attivo resta visibile in alto.

L'elenco offre **Clona da URL…** e **Importa repository…**. L'importazione apre un popup per selezionare la cartella. Se è la radice di un repository, il client lo apre direttamente e lo aggiunge all'elenco se necessario.

1. Se la cartella selezionata contiene progetti, l'app cerca le radici Git al suo interno e interrompe la discesa a ogni repository trovato.
2. L'anteprima mostra una checkbox per ogni repository, con il percorso relativo quando distinto dal nome. Le voci già presenti sono forzatamente spuntate e disabilitate, con la dicitura **Già importato**.
3. **Seleziona tutti** e **Deseleziona tutti** agiscono sulle sole checkbox modificabili. Le voci già importate mantengono il segno di spunta e il gruppo.
4. Il pulsante di conferma conta solo i nuovi repository selezionati e si disabilita a zero. L'utente può aggiungerli a un gruppo esistente, crearne uno o lasciarli in **Senza gruppo**. I repository vengono registrati nei percorsi originali.

Per l'icona, la proposta è usare il provider del remote selezionato per PR e pipeline e un'icona Git generica quando il provider non è riconosciuto. La descrizione dell'icona può indicare anche il nome del remote.

## Grafo, confronto e merge

- Il grafo è la vista iniziale al primo accesso. Mostra branch corrente, corsie dei commit, riferimenti locali e remoti e modifiche in sospeso. Il dettaglio occupa spazio quando si seleziona un commit. Se l'utente riapre un repo lasciato su un diff, ritrova quel dettaglio. Il grafo è il ripiego se la vista salvata punta a un oggetto scomparso.
- Il confronto parte dai commit in ingresso. Selezionare un commit mostra i suoi file e selezionare un file apre il diff. **Tutte le modifiche** mostra l'effetto complessivo. Sorgente, destinazione, strategia attiva, esito previsto quando disponibile e blocchi rimangono visibili. L’azione indica quale branch riceve le modifiche. La previsione di un conflitto avverte l’utente e consente di procedere. Prima di eseguire il merge, l’app verifica lo stato corrente del repository e segnala eventuali blocchi. **Mostra dettagli** aggiunge informazioni come divergenza e base comune. La vista compatta è il default e l'ultima scelta viene ricordata per i confronti successivi.
- I conflitti si risolvono nell'app. Per ogni file, si vedono le due versioni e il risultato modificabile. L'utente sceglie una versione per blocco o corregge a mano, rivede il risultato e marca il file come risolto. Può proseguire quando tutti i file sono risolti, annullare o tornare al conflitto dal riepilogo delle attività.

## Terminale, agenti e attività

Il terminale si apre nel repository o worktree attivo. Le azioni per Codex e Claude Code avviano le CLI in schede integrate con la loro interfaccia. L'icona identifica l'agente, l'indicatore mostra lo stato e il clic apre la sessione. Gli stati come **In attesa di te** si mostrano quando la CLI fornisce un segnale affidabile. L'invio di un diff o log alla sessione è un flusso da progettare sulle capacità di ciascuna CLI.

Ogni repo ha un riepilogo persistente per le attività che richiedono intervento. Nell'elenco dei progetti si vede un pallino per un avviso e pallino con numero da due in su. Il colore indica lo stato più urgente e l'etichetta ne spiega il significato. Il clic apre il riepilogo, da cui si raggiungono il conflitto, il job fallito, la sessione in attesa o il rollout. La copertura degli aggiornamenti per i repository chiusi resta da decidere.

## Modalità minimal

Una vista alternativa per chi non sa usare Git. Serve a tenere allineati i repository tra più computer. Usa lo stesso core Git della vista completa e gli stessi comandi tipizzati. Passare da una vista all'altra non cambia i dati registrati.

### Finestra

- Mostra solo l'elenco dei repository importati.
- Ogni riga ha il nome del repository, il pulsante **Pull** e il pulsante **Push**.
- Non ci sono altri pannelli. Niente grafo, terminale, stash, branch o log.
- Il risultato di ogni azione compare in una riga di messaggio in fondo alla finestra.
- Un errore apre una finestra con una frase in linguaggio semplice e il pulsante **Chiudi**. Il dettaglio tecnico sta in una sezione chiusa per default.
- Se l'elenco è vuoto, la finestra mostra una frase che rimanda al menu.

### Pull

- Scarica le modifiche dal remoto e le applica al branch corrente.
- Se ci sono modifiche locali non inviate, il pull non parte. Il messaggio chiede di fare prima **Push**.
- Se il pull genera un conflitto, si ferma. Il messaggio rimanda alla vista completa per risolverlo.
- Senza remoto collegato, **Pull** è disattivato.

### Push

**Push** apre un popup di commit. Il popup contiene, in quest'ordine:

- **Elenco dei file.** È nascosto per default. Il pulsante **Mostra file** lo apre e indica quanti file sono cambiati. Ogni file mostra il nome e lo stato in parole semplici: modificato, nuovo, eliminato. Con l'elenco aperto, ogni file ha una casella per includerlo.
- **Includi tutti.** Seleziona tutti i file cambiati. Nel codice l'azione corrisponde allo stage di tutti i file.
- **Messaggio.** Campo di testo precompilato con data e ora locali, nel formato `Sync 2026-11-28 14:05`. L'utente lo modifica a piacere.
- **Annulla** e **Conferma**.

Regole del popup:

- **Conferma** include i file selezionati, crea il commit e lo invia al remoto.
- **Conferma** si attiva solo con almeno un file incluso e un messaggio non vuoto.
- Se non ci sono modifiche né commit da inviare, il popup mostra **Nessuna modifica da inviare** e **Conferma** resta disattivato.
- Se ci sono solo commit non ancora inviati, **Conferma** li invia senza creare un nuovo commit.
- Senza remoto collegato, **Conferma** crea solo il commit locale.
- Il push non forza mai il remoto. Se il remoto ha modifiche più recenti, l'app prova a integrarle prima di inviare. Se non ci riesce, mostra un messaggio e non cambia nulla.

### Menu

Il menu a tre linee contiene solo queste voci:

- **Clona da URL…**
- **Importa repository…**, con lo stesso popup della vista completa. Se la cartella è già un repository, lo apre direttamente.
- **Opzioni.** Contiene nome ed email usati nei commit, il testo predefinito del messaggio e la rimozione di un repository dall'elenco. Rimuovere un repository dall'elenco non cancella i file.
- **Passa alla vista completa.**

Al primo commit, se mancano nome ed email, l'app li chiede prima di procedere.

### Regole

- Nessuna azione cancella file. Il pull non sovrascrive modifiche locali. Il push non forza il remoto.
- Pull e push lavorano sul branch corrente. La vista minimal non cambia branch.
- La vista minimal usa i contratti già previsti per importazione, stato, stage, commit, pull e push. Non introduce comandi nuovi.

### Da decidere

1. Pull con modifiche locali: bloccarlo come descritto, oppure salvare in automatico prima.
2. Conflitti: fermarsi e rimandare alla vista completa, oppure conservare entrambe le versioni.
3. Credenziali: usare quelle già configurate nel sistema, oppure chiederle dentro l'app.
4. Rilascio: proposta di includere la modalità minimal nel macro step 2, insieme a importazione, pull e push.

## Macro step

1. **Progettazione e UX.** Verificare il percorso da importazione e cambio progetto a confronto, merge e ripresa del conflitto. Il mockup ha già coperto il percorso dal grafo al merge con conflitto simulato.
2. **Client Git Linux.** Validare Tauri e rendere utilizzabili apertura, clone, importazione, grafo, diff, staging, commit, sync, branch, merge, risoluzione dei conflitti e terminale. Prima prova su repository reali.
3. **Git avanzato e agenti.** Inizializzazione di repository, rebase, cherry-pick, revert, squash, stash, tag, worktree e recovery. Aggiungere CLI degli agenti, stati e accesso alla sessione dal worktree e dal riepilogo.
4. **Collaborazione e CI.** GitHub Actions e Bitbucket Cloud con PR, run, job e log, poi GitLab. Collegare commit, run e artefatto. Le azioni dipendono dalle capacità del provider e dai permessi.
5. **Progressive delivery.** Progettare la vista artefatto, ambiente e rollout con health gate, pausa, ripresa e rollback. Partire da uno scenario dimostrativo, perché al momento manca un caso reale. Il control plane esegue e monitora i rollout anche a client chiuso. I driver e le policy di produzione si scelgono con il primo caso concreto.
6. **Distribuzione multipiattaforma.** Verificare e pacchettizzare per macOS e Windows.

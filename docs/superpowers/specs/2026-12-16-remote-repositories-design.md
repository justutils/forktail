# Repository remoti senza clone

## Intento
Aggiungere alla lista progetti i repository di un account collegato senza clonarli.
Si gestiscono solo tramite le API del provider: PR, pipeline, release.
Serve per seguire repo che non si sviluppano in locale.

## Obiettivi
- Nel dialog "Importa da un provider", pulsante "Aggiungi come remoti" accanto a "Clona e importa".
- Nella lista, logo del provider con una piccola nuvola in alto a destra. Tooltip "Remoto, non clonato".
- Aprendo un repo remoto si vedono solo le schede Pull request e Pipeline. Release e Avvia pipeline restano.
- Un banner offre "Clona per lavorarci in locale". Dopo il clone il progetto diventa locale e mantiene gruppo e posizione.
- Senza token per quel provider, la riga è attenuata e il banner rimanda alle Impostazioni.

## Non obiettivi
- Sfogliare file e cronologia via API.
- Commit via API.
- Creare PR da un repo remoto: il modulo attuale legge branch e commit locali.
- Vista minimal: i repo remoti non compaiono.

## Approcci considerati
1. **Percorso virtuale, scelto.** Il progetto remoto è salvato con `path` = `remote:<url https>`.
   `collaboration::repository` e `collaboration::remotes` riconoscono il prefisso e restituiscono il repo senza Git.
   Tutti i comandi API esistenti funzionano senza cambiare firma. Il formato del file progetti resta lo stesso.
2. Nuovo campo `remote` nel progetto e nuovi comandi con chiave provider più nome. Più pulito sul tipo,
   ma duplica una ventina di comandi Tauri e le chiamate nel frontend.
3. Clone parziale `--filter=blob:none --no-checkout`. Contraddice "senza clonare" e lascia file su disco.

## Dettagli
- Il prefisso `remote:` non è un percorso assoluto, quindi non collide con cartelle reali.
- Le funzioni che usano Git locale su un repo remoto: la cancellazione del branch dopo il merge passa dalle API
  (GitHub: lettura del commit in cima e DELETE del ref; Bitbucket e GitLab: opzione del merge),
  il controllo del nome branch in Avvia pipeline usa `git check-ref-format` fuori da un repository,
  `demo_ci_commit` restituisce nessun commit.
- `missing_folders` esclude i remoti. `refresh_providers` li lascia invariati.
- "Clona per lavorarci in locale" usa il dialog di clone esistente e poi `relocate_project` dal percorso virtuale alla cartella.
- L'elenco del dialog di import segna come importati anche i remoti, tramite `remotes()`.

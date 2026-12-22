<p align="center">
  <img src="docs/images/logo.png" alt="Forktail" width="128" height="128">
</p>

<h1 align="center">Forktail</h1>

<p align="center">
  Un client Git desktop per Linux, macOS e Windows.<br>
  Grafo, diff, staging e merge guidati, con pull request e pipeline accanto al codice.
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="apps/desktop/README.md">Guida allo sviluppo</a> · <a href="LICENSE">AGPL-3.0-or-later</a>
</p>

## Cosa fa

- **Grafo e cronologia.** Sfoglia commit, file e diff. Confronta qualsiasi branch con quello corrente.
- **Codice leggibile.** Sintassi colorata nei diff e nei conflitti, file interi in sola lettura e il tuo editor a un clic.
- **Merge guidati.** Un editor dei conflitti per i file di testo. Continua o annulla merge, cherry-pick e revert dall'app.
- **Riscrivere la storia senza paura.** Rebase, squash e tag dal dettaglio del commit. Il recupero della cronologia ricrea il branch com'era prima.
- **Worktree e stash.** Crea worktree collegati, ognuno con il proprio terminale. Metti da parte file tracciati e non tracciati.
- **GitHub, GitLab e Bitbucket Cloud.** Pull request, merge request, pipeline, job, log, artefatti e release.
- **Progetti solo remoti.** Aggiungi un repository del provider senza clonarlo. Lo cloni dopo, se devi lavorarci.
- **Terminale integrato.** Apri Codex o Claude Code in una scheda dedicata del worktree attivo e vedi quando lavora o aspetta te.
- **Vista minimal.** Un elenco essenziale dei repository con Pull e Push, per quando devi solo sincronizzare.
- **Due lingue.** L'interfaccia è disponibile in italiano e in inglese.

## Provalo

Servono Git, curl, Node.js, Rust e le [dipendenze Linux di Tauri](https://tauri.app/start/prerequisites/), fra cui WebKitGTK 4.1.

```sh
cd apps/desktop
npm ci
npm run tauri dev
```

Per esplorare l'app senza rischi, genera un repository di prova con branch, un conflitto, uno stash e dati CI di esempio:

```sh
bash create-demo-repo.sh
```

I pacchetti per Linux (`.deb`, `.rpm` e AppImage), macOS e Windows vengono costruiti dal workflow **Desktop builds** e allegati a una release in bozza quando si pubblica il tag di una versione. La [guida allo sviluppo](apps/desktop/README.md) spiega il resto, compreso un giro guidato del repository di prova.

## Struttura del repository

| Percorso | Contenuto |
| --- | --- |
| `apps/desktop/` | Il client, costruito con Tauri. |
| `docs/superpowers/` | Specifiche e piani di sviluppo. |

## Contribuire

Leggi [CONTRIBUTING.md](CONTRIBUTING.md) e il [Codice di condotta](CODE_OF_CONDUCT.md). Per le vulnerabilità segui [SECURITY.md](SECURITY.md).

## Licenza

Il codice è distribuito con licenza [AGPL-3.0-or-later](LICENSE). Copyright (c) 2026 swolley. Le licenze delle dipendenze sono in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

Logo e mascotte stanno in [justutils/brand](https://github.com/justutils/brand), con licenza CC BY-ND 4.0. Questa licenza, e non quella del codice, copre anche `docs/images/logo.png` e le icone in `apps/desktop/src-tauri/icons/`.

# Colorazione della sintassi e lettura dei file

Approvato il 22 dicembre 2026.

## Perché

Forktail serve a lavorare sul repository senza avviare un IDE. Per rivedere una modifica o un conflitto serve codice leggibile; per scriverlo c'è l'editor dell'utente.

## Cosa fa

1. **Colori.** I diff e l'editor dei conflitti colorano la sintassi. Le righe aggiunte e rimosse si riconoscono da sfondo e bordo. Nei conflitti resta l'evidenziazione delle parole cambiate.
2. **Vedi file.** Accanto al diff, apre il file intero in sola lettura con i numeri di riga: la versione del commit selezionato oppure quella nel worktree.
3. **Apri nell'editor.** Apre il file del worktree nell'editor esterno.

Fuori ambito: modifica libera dei file, LSP, autocompletamento, debug, ricerca e sostituzione nel progetto. Le caselle per correggere un conflitto a mano restano senza colori.

## Approcci

- **highlight.js (scelto).** 169 KB, 50 compressi. Da 9 a 30 ms per file di 1.300–2.300 righe in Node. BSD-3.
- **Prism.** Più leggero, ma dipende da uno stato globale e dall'ordine di caricamento dei linguaggi.
- **Lezer e Shiki.** Più precisi, ma da 4 a 6 volte più pesanti da compressi e più lenti.

## Regole

- La libreria si carica al primo uso. Il testo appare subito, i colori dopo.
- Testo semplice per linguaggi sconosciuti, testi oltre 512 KB o 8.000 righe, righe oltre 2.000 caratteri. Se i colori alterassero il testo, si mostra il testo originale.
- Il visualizzatore non mostra file binari né file oltre 5 MB: spiega perché.
- Un file si legge solo dentro il repository. Un collegamento simbolico mostra la sua destinazione, come fa Git.
- L'editor è il comando scelto nelle impostazioni, avviato senza shell. Se manca, si usa l'editor di testo predefinito del sistema. L'app non apre mai un file con il programma associato al suo tipo, perché potrebbe eseguirlo.

## Limite noto

Un diff contiene solo frammenti: un commento o una stringa iniziati prima del frammento possono avere colori sbagliati. Nel visualizzatore non succede.

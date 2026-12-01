#!/usr/bin/env bash
set -euo pipefail

fixture=$(mktemp -d "${TMPDIR:-/tmp}/progressive-delivery-demo.XXXXXX")
repo="$fixture/demo"
linked="$fixture/worktree-demo"
origin="$fixture/origin.git"

git init -q -b main "$repo"
git -C "$repo" config user.name 'Demo'
git -C "$repo" config user.email 'demo@example.invalid'
git -C "$repo" config commit.gpgsign false

library="$fixture/library"
library_remote="$fixture/library.git"
git init -q --bare -b main "$library_remote"
git init -q -b main "$library"
git -C "$library" config user.name 'Demo'
git -C "$library" config user.email 'demo@example.invalid'
git -C "$library" config commit.gpgsign false
printf '# Libreria dimostrativa\n' > "$library/README.md"
git -C "$library" add README.md
git -C "$library" commit -qm 'Crea la libreria'
git -C "$library" remote add origin "$library_remote"
git -C "$library" push -qu origin main
git -C "$repo" -c protocol.file.allow=always submodule add --quiet "$library_remote" deps/library
git -C "$repo/deps/library" config user.name 'Demo'
git -C "$repo/deps/library" config user.email 'demo@example.invalid'
git -C "$repo/deps/library" config commit.gpgsign false
git -C "$repo/deps/library" switch -q --detach

printf 'timeout=30\n' > "$repo/settings.conf"
printf '# Repository di prova\n' > "$repo/README.md"
git -C "$repo" add README.md settings.conf
git -C "$repo" commit -qm 'Aggiunge la configurazione iniziale'

git -C "$repo" switch -qc feature/docs
printf '\nNote operative per la demo.\n' >> "$repo/README.md"
git -C "$repo" commit -qam 'Documenta le impostazioni'
git -C "$repo" switch -q main

git -C "$repo" switch -qc feature/timeout
printf 'timeout=45\n' > "$repo/settings.conf"
git -C "$repo" commit -qam 'Imposta il timeout a 45 secondi'
git -C "$repo" switch -q main
printf 'timeout=60\n' > "$repo/settings.conf"
git -C "$repo" commit -qam 'Imposta il timeout a 60 secondi'

git -C "$repo" switch -qc feature/squash
printf 'Prima modifica locale\n' > "$repo/squash.txt"
git -C "$repo" add squash.txt
git -C "$repo" commit -qm 'Aggiunge un appunto'
printf 'Seconda modifica locale\n' >> "$repo/squash.txt"
git -C "$repo" commit -qam 'Completa l’appunto'
git -C "$repo" switch -q main

git -C "$repo" worktree add -qb prova "$linked"
printf '\nAppunti di lavoro salvati nello stash.\n' >> "$repo/README.md"
printf 'Promemoria locale\n' > "$repo/notes.txt"
git -C "$repo" stash push -q --include-untracked --message 'Appunti della demo'

git init -q --bare -b main "$origin"
git -C "$repo" remote add origin "$origin"
git -C "$repo" push -qu origin main
git -C "$repo" push -q origin feature/docs feature/timeout
git -C "$repo" config --local progressive-delivery.demo-ci-commit "$(git -C "$repo" rev-parse HEAD)"

printf 'Repository: %s\nWorktree di prova: %s\nRemote locale: %s\n' "$repo" "$linked" "$origin"

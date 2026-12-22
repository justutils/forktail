<p align="center">
  <img src="docs/images/logo.png" alt="Forktail" width="128" height="128">
</p>

<h1 align="center">Forktail</h1>

<p align="center">
  A desktop Git client for Linux, macOS and Windows.<br>
  Graph, diff, staging and guided merges, with pull requests and pipelines next to your code.
</p>

<p align="center">
  <a href="README.it.md">Italiano</a> · <a href="apps/desktop/README.md">Development guide</a> · <a href="LICENSE">AGPL-3.0-or-later</a>
</p>

## What it does

- **Graph and history.** Browse commits, files and diffs. Compare any branch with the current one.
- **Readable code.** Syntax colours in diffs and conflicts, whole files in read-only view, and your own editor one click away.
- **Guided merges.** A conflict editor for text files. Continue or abort merge, cherry-pick and revert from the app.
- **Rewrite with a safety net.** Rebase, squash and tag from the commit view. History recovery brings back the branch as it was before.
- **Worktrees and stash.** Create linked worktrees, each with its own terminal. Stash tracked and untracked files.
- **GitHub, GitLab and Bitbucket Cloud.** Pull requests, merge requests, pipelines, jobs, logs, artifacts and releases.
- **Remote-only projects.** Add a provider repository without cloning it. Clone later if you want to work on it.
- **Built-in terminal.** Open Codex or Claude Code in a dedicated tab of the active worktree and see when it is working or waiting for you.
- **Minimal view.** A short list of repositories with Pull and Push, for when you just want to sync.
- **Two languages.** The interface is available in English and Italian.

## Try it

You need Git, curl, Node.js, Rust and the [Tauri Linux dependencies](https://tauri.app/start/prerequisites/), including WebKitGTK 4.1.

```sh
cd apps/desktop
npm ci
npm run tauri dev
```

To explore the app safely, generate a demo repository with branches, a conflict, a stash and sample CI data:

```sh
bash create-demo-repo.sh
```

Packages for Linux (`.deb`, `.rpm` and AppImage), macOS and Windows are built by the **Desktop builds** workflow and attached to a draft release when a version tag is pushed. The [development guide](apps/desktop/README.md) covers the rest, including a step by step tour of the demo repository.

## Repository layout

| Path | Content |
| --- | --- |
| `apps/desktop/` | The client, built with Tauri. |
| `docs/superpowers/` | Specifications and development plans. |

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## License

The code is licensed under [AGPL-3.0-or-later](LICENSE). Copyright (c) 2026 swolley. Dependency licenses are listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

The logo and the mascot live in [justutils/brand](https://github.com/justutils/brand) under CC BY-ND 4.0. That license, not the code license, also covers `docs/images/logo.png` and the icons in `apps/desktop/src-tauri/icons/`.

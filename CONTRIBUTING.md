# Contributing to Forktail

Thank you for your interest. Please read the [Code of Conduct](CODE_OF_CONDUCT.md). To report a security issue, follow
the [security policy](SECURITY.md) instead of opening a public issue.

## Before you start

- **Bugs:** search the existing issues first. Include the Forktail version, the operating system, the Git version, the
  steps to reproduce and what you expected. Never paste access tokens.
- **Features and larger changes:** open an issue to discuss the idea before writing code.
- **Small fixes** can go straight to a pull request.
- **Logo and mascot** live in [justutils/brand](https://github.com/justutils/brand) and are not open to derivative works.

## Licenses of contributions

You contribute under the license of this repository, AGPL-3.0-or-later. Code copied from other projects must have a
compatible license, and the pull request must state its origin and license.

## AI-assisted contributions

You may use AI tools, and you stay responsible for what you submit: review, test and understand every change, and make
sure you are allowed to license it. Large changes generated without careful human review will not be accepted.

## Development

Setup is described in the [client README](apps/desktop/README.md). From `apps/desktop`, run:

```sh
npm test
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
```

- One topic per pull request, with tests for every behaviour change.
- User-facing strings go in both catalogs under `apps/desktop/src/i18n/`.
- Code, comments and commit messages are in English, with an imperative commit subject.

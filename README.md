# Progressive delivery

Monorepo for **Forktail**, a desktop Git client, release workflow alignment, and operational knowledge for progressive deployments. The first client targets Linux. See the [desktop README](apps/desktop/README.md) for local setup.

## Product positioning

- **Not a CI replacement** (not a mini-Jenkins): build, test, and artifact creation stay in GitHub Actions, GitLab CI, Bitbucket Pipelines, or your existing runner.
- **Release control plane**: orchestrates **how and when** immutable outputs move through staging and production—progressive rollout, gates, pause/resume/rollback, audit, and ties to observability and ticketing.
- Canonical wording and boundaries: `core-knowledge/architecture/product-positioning.md`.

## Repository layout

| Path | Purpose |
|------|---------|
| `docs/release-workflow-alignment/` | Step-by-step guides to align an existing app repo with the new workflow (GitHub, Bitbucket, GitLab). |
| `templates/` | Copy-paste CI templates, shared scripts, policy vendor notes for app repos. |
| `core-knowledge/` | Canonical policies, runbooks, MVP specs, and weekly backlogs (Kipi-maintained). |
| `apps/` | Desktop Git client and planned release control-plane application. |
| `scripts/` | Deploy / traffic / rollout helper scripts (see `scripts/README.md`; scaffold pending). |
| `.github/workflows/` | CI used **when this repository is hosted on GitHub**. Consumer projects should copy from `templates/github/workflows/` instead. |

## Quick start for another project

1. Read `docs/release-workflow-alignment/README.md`.
2. Follow the guide for your host: **GitHub**, **Bitbucket**, or **GitLab**.
3. Copy the relevant files from `templates/` into the **application** repository and adjust `POLICY_PATH` / policy file location.
4. Mirror branch protection / merge checks as described in the guide (host UI or IaC outside this repo).

## Policy source of truth

Migration and release policies live under `core-knowledge/` (for example `core-knowledge/operations/migration-safety-policy.md`). CI templates reference a path you configure in each consumer repo.

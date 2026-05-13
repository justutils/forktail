# Progressive delivery

Monorepo for **release workflow alignment**, **operational knowledge**, and (planned) **dashboard / automation code** used to roll out safe progressive deployments across PHP/Laravel stacks.

## Repository layout

| Path | Purpose |
|------|---------|
| `docs/release-workflow-alignment/` | Step-by-step guides to align an existing app repo with the new workflow (GitHub, Bitbucket, GitLab). |
| `templates/` | Copy-paste CI templates and shared scripts; adapt paths and images per project. |
| `core-knowledge/` | Canonical policies, runbooks, MVP specs, and weekly backlogs (Kipi-maintained). |
| `apps/` | Reserved for the dashboard and control-plane application (to be added). |
| `scripts/` | Reserved for deploy / traffic / rollout helper scripts (to be added). |
| `.github/workflows/` | CI used **when this repository is hosted on GitHub**. Consumer projects should copy from `templates/github/workflows/` instead. |

## Quick start for another project

1. Read `docs/release-workflow-alignment/README.md`.
2. Follow the guide for your host: **GitHub**, **Bitbucket**, or **GitLab**.
3. Copy the relevant files from `templates/` into the **application** repository and adjust `POLICY_PATH` / policy file location.
4. Mirror branch protection / merge checks as described in the guide (host UI or IaC outside this repo).

## Policy source of truth

Migration and release policies live under `core-knowledge/` (for example `core-knowledge/operations/migration-safety-policy.md`). CI templates reference a path you configure in each consumer repo.

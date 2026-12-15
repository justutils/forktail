use super::{CreatePull, PullDraft, Repository, assemble_pull_draft, local_pull_tip, string};
use crate::history::{check_sha, run_git};
use serde_json::{Value, json};
use std::path::Path;

const BRANCHES: &[&str] = &["repository", "branches"];

pub(super) struct Branch {
    pub name: String,
    sha: String,
    default: bool,
}

impl Branch {
    fn from_json(row: &Value) -> Result<Self, String> {
        let name = string(row, "/name");
        let sha = string(row, "/commit/id");
        if name.is_empty() || check_sha(&sha).is_err() {
            return Err("Il provider ha restituito un branch senza nome o commit valido.".into());
        }
        Ok(Self {
            name,
            sha,
            default: row["default"] == true,
        })
    }
}

pub(super) fn branches(repo: &Repository) -> Result<Vec<Branch>, String> {
    let mut branches = Vec::new();
    for page in 1..=100 {
        let url = repo.api(
            BRANCHES,
            &[("per_page", "100"), ("page", &page.to_string())],
        );
        let (rows, more) = super::gitlab_read::collection(repo, &url, page, 100)?;
        for row in &rows {
            branches.push(Branch::from_json(row)?);
        }
        if !more {
            break;
        }
    }
    Ok(branches)
}

pub(super) fn draft(path: &Path, repo: &Repository, source: String) -> Result<PullDraft, String> {
    let branches = branches(repo)?;
    let remote_sha = branches
        .iter()
        .find(|branch| branch.name == source)
        .map(|branch| branch.sha.clone());
    let default = branches
        .iter()
        .find(|branch| branch.default)
        .map(|branch| branch.name.clone())
        .unwrap_or_default();
    let local = local_pull_tip(path, &source);
    let destinations = branches
        .into_iter()
        .filter(|branch| branch.name != source)
        .map(|branch| branch.name)
        .collect();
    let mut result = assemble_pull_draft(
        path,
        repo,
        source,
        local,
        remote_sha,
        destinations,
        &default,
    )?;
    result.blocked = blocked_reason(repo);
    Ok(result)
}

fn blocked_reason(repo: &Repository) -> Option<String> {
    if crate::accounts::resolve(repo.provider).is_none() {
        return Some(
            "Collega un account GitLab in Impostazioni → Account per creare la merge request."
                .into(),
        );
    }
    let variables = json!({ "path": format!("{}/{}", repo.owner, repo.name) });
    let result = super::gitlab_actions::graphql_query(
        repo,
        "query($path: ID!) { project(fullPath: $path) { userPermissions { createMergeRequestIn } } }",
        &variables,
    ).ok()?;
    (result
        .pointer("/project/userPermissions/createMergeRequestIn")
        .and_then(Value::as_bool)
        == Some(false))
    .then(|| "L’account GitLab non può creare merge request in questo progetto.".into())
}

pub(super) fn payload(draft: &CreatePull, title: &str) -> Value {
    json!({
        "title": title,
        "description": super::gitlab_actions::plain_markdown(&draft.description),
        "source_branch": draft.source,
        "target_branch": draft.destination,
    })
}

pub(super) fn verify(path: &Path, repo: &Repository, draft: &CreatePull) -> Result<(), String> {
    for branch in [&draft.source, &draft.destination] {
        run_git(path, &["check-ref-format", &format!("refs/heads/{branch}")])
            .map_err(|_| "Nome del branch non valido.")?;
    }
    if draft.source == draft.destination {
        return Err("Scegli un branch di destinazione diverso dal sorgente.".into());
    }
    let destination = repo.json(&["repository", "branches", &draft.destination], &[])?;
    if string(&destination, "/name") != draft.destination {
        return Err("Il branch di destinazione non è più disponibile.".into());
    }
    let source = Branch::from_json(&repo.json(&["repository", "branches", &draft.source], &[])?)?;
    let local = local_pull_tip(path, &draft.source);
    verify_source(&source, &draft.source, &draft.sha, local.as_deref())
}

fn verify_source(
    remote: &Branch,
    source: &str,
    expected: &str,
    local: Option<&str>,
) -> Result<(), String> {
    if remote.name != source || remote.sha != expected || local.is_some_and(|sha| sha != expected) {
        return Err("Il branch sorgente è cambiato. Pubblica i commit e riapri il modulo.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gitlab_creation_preserves_the_branch_names_in_the_selected_project() {
        let request = CreatePull {
            provider: super::super::Provider::GitLab,
            source: "feature/ui".into(),
            sha: "a".repeat(40),
            repository: "team/platform/client".into(),
            destination: "release/1.0".into(),
            title: "Work in progress".into(),
            description: "See the fix".into(),
        };
        let repo = Repository::parse("origin", "git@gitlab.com:team/platform/client.git").unwrap();
        assert_eq!(
            repo.api(&["merge_requests"], &[]).as_str(),
            "https://gitlab.com/api/v4/projects/team%2Fplatform%2Fclient/merge_requests"
        );
        assert_eq!(
            payload(&request, &request.title),
            json!({"title": "Work in progress", "description": "See the fix",
                "source_branch": "feature/ui", "target_branch": "release/1.0"})
        );
    }

    #[test]
    fn gitlab_branch_confirmation_rejects_a_moved_server_or_local_tip() {
        let old = "a".repeat(40);
        let new = "b".repeat(40);
        let remote = Branch::from_json(&json!({
            "name": "feature/ui", "default": false, "commit": { "id": old },
        }))
        .unwrap();
        assert!(verify_source(&remote, "feature/ui", &old, None).is_ok());
        assert!(verify_source(&remote, "feature/ui", &old, Some(&old)).is_ok());
        assert!(verify_source(&remote, "feature/ui", &new, Some(&new)).is_err());
        assert!(verify_source(&remote, "feature/ui", &old, Some(&new)).is_err());
    }
}

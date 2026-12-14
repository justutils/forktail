use super::{
    MAX_PAGES, bitbucket_entry, github_entry, gitlab_entry, paged, text, valid_slug, workspace_slug,
};
use crate::{
    accounts,
    collaboration::Provider,
    history::{run_git, run_git_write},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;

#[derive(Serialize)]
pub struct Destination {
    key: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    namespace_id: Option<u64>,
}

#[derive(Serialize)]
pub struct Destinations {
    account: String,
    identity: String,
    destinations: Vec<Destination>,
    branch: String,
    sha: String,
}

#[derive(Deserialize)]
pub struct Publication {
    provider: String,
    identity: String,
    owner: String,
    namespace_id: Option<u64>,
    project: String,
    name: String,
    description: String,
    private: bool,
    ssh: bool,
    branch: String,
    sha: String,
}

#[derive(Serialize)]
pub struct PublicationResult {
    url: String,
    linked: bool,
    pushed: bool,
    message: String,
}

fn credential(provider: &str) -> Result<(Provider, accounts::Credential), String> {
    let provider = match provider {
        "github" => Provider::GitHub,
        "bitbucket" => Provider::Bitbucket,
        "gitlab" => Provider::GitLab,
        _ => return Err("Provider di pubblicazione non supportato.".into()),
    };
    let credential = accounts::publication_credential(provider)
        .ok_or("Collega il provider in Impostazioni → Account.")?;
    Ok((provider, credential))
}

fn api(
    url: &str,
    credential: &accounts::Credential,
    payload: Option<&Value>,
) -> Result<Value, String> {
    api_method(
        if payload.is_some() { "POST" } else { "GET" },
        url,
        credential,
        payload,
    )
}

pub(super) fn api_method(
    method: &str,
    url: &str,
    credential: &accounts::Credential,
    payload: Option<&Value>,
) -> Result<Value, String> {
    let (status, body) = accounts::request_method(method, url, credential, payload)?;
    if status == 204 || (method == "DELETE" && status == 202) {
        return Ok(Value::Null);
    }
    let data: Value = serde_json::from_str(&body).unwrap_or_default();
    if (200..300).contains(&status) && !data.is_null() {
        return Ok(data);
    }
    let reason = data
        .pointer("/error/message")
        .or_else(|| data.get("message"))
        .and_then(Value::as_str)
        .unwrap_or_default();
    Err(format!(
        "Risposta del provider ({status}). {}",
        reason.chars().take(400).collect::<String>()
    ))
}

pub(super) fn viewer(
    provider: Provider,
    credential: &accounts::Credential,
) -> Result<(String, String), String> {
    let url = match provider {
        Provider::GitHub => "https://api.github.com/user",
        Provider::Bitbucket => "https://api.bitbucket.org/2.0/user",
        Provider::GitLab => "https://gitlab.com/api/v4/user",
    };
    let user = api(url, credential, None)?;
    let (name, identity) = if provider != Provider::Bitbucket {
        (
            text(
                &user,
                if provider == Provider::GitHub {
                    "/login"
                } else {
                    "/username"
                },
            ),
            user["id"]
                .as_u64()
                .map(|id| id.to_string())
                .unwrap_or_default(),
        )
    } else {
        (text(&user, "/display_name"), text(&user, "/uuid"))
    };
    if name.is_empty() || identity.is_empty() {
        return Err("Il provider non ha restituito l’identità dell’account.".into());
    }
    Ok((name, identity))
}

fn local_state(path: &Path) -> Result<(String, String), String> {
    if !run_git(path, &["remote"])?.trim().is_empty() {
        return Err("Il repository ha già un remoto configurato.".into());
    }
    let branch = run_git(path, &["symbolic-ref", "--short", "HEAD"])
        .map_err(|_| "Passa a un branch locale prima di pubblicare.")?;
    let sha = run_git(path, &["rev-parse", "--verify", "HEAD"])
        .map_err(|_| "Crea il primo commit prima di pubblicare il repository.")?;
    Ok((branch.trim().to_owned(), sha.trim().to_owned()))
}

pub fn destinations(path: &Path, provider: &str) -> Result<Destinations, String> {
    let (branch, sha) = local_state(path)?;
    let (provider, credential) = credential(provider)?;
    let (account, identity) = viewer(provider, &credential)?;
    let mut destinations = Vec::new();
    if provider == Provider::GitHub {
        destinations.push(Destination {
            key: account.clone(),
            name: account.clone(),
            namespace_id: None,
        });
        for page in 1..=MAX_PAGES {
            let url = format!("https://api.github.com/user/orgs?per_page=100&page={page}");
            let Ok(data) = api(&url, &credential, None) else {
                break;
            };
            let Some(rows) = data.as_array() else { break };
            destinations.extend(
                rows.iter()
                    .map(|row| text(row, "/login"))
                    .filter(|key| valid_slug(key))
                    .map(|key| Destination {
                        name: key.clone(),
                        key,
                        namespace_id: None,
                    }),
            );
            if rows.len() < 100 {
                break;
            }
        }
    } else if provider == Provider::GitLab {
        for page in 1..=MAX_PAGES {
            let url = format!("https://gitlab.com/api/v4/namespaces?per_page=100&page={page}");
            let data = api(&url, &credential, None)?;
            let rows = data.as_array().ok_or("Elenco dei namespace non valido.")?;
            destinations.extend(rows.iter().filter_map(gitlab_namespace));
            if rows.len() < 100 {
                break;
            }
        }
    } else {
        let rows = paged(
            "https://api.bitbucket.org/2.0/user/workspaces?pagelen=100".into(),
            &credential,
        )?;
        destinations.extend(rows.iter().filter_map(|row| {
            let key = workspace_slug(row);
            valid_slug(&key).then(|| Destination {
                name: key.clone(),
                key,
                namespace_id: None,
            })
        }));
    }
    Ok(Destinations {
        account,
        identity,
        destinations,
        branch,
        sha,
    })
}

pub fn projects(owner: &str) -> Result<Vec<Destination>, String> {
    if !valid_slug(owner) {
        return Err("Workspace non valido.".into());
    }
    let (_, credential) = credential("bitbucket")?;
    let rows = paged(
        format!("https://api.bitbucket.org/2.0/workspaces/{owner}/projects?pagelen=100"),
        &credential,
    )?;
    Ok(rows
        .iter()
        .filter_map(|row| {
            let key = text(row, "/key");
            valid_slug(&key).then(|| Destination {
                key,
                name: text(row, "/name"),
                namespace_id: None,
            })
        })
        .collect())
}

fn gitlab_namespace(row: &Value) -> Option<Destination> {
    let key = text(row, "/full_path");
    let id = row["id"].as_u64().filter(|id| *id != 0)?;
    let valid_path = key.split('/').all(|segment| {
        !matches!(segment, "" | "." | "..")
            && segment
                .bytes()
                .all(|ch| ch.is_ascii_alphanumeric() || b"._-".contains(&ch))
    });
    valid_path.then(|| Destination {
        name: key.clone(),
        key,
        namespace_id: Some(id),
    })
}

pub fn publish(path: &Path, draft: Publication) -> Result<PublicationResult, String> {
    let (branch, sha) = local_state(path)?;
    if branch != draft.branch || sha != draft.sha {
        return Err(
            "Il branch o il commit è cambiato. Riapri la pubblicazione e controlla i dati.".into(),
        );
    }
    let (provider, credential) = credential(&draft.provider)?;
    if (provider != Provider::GitLab && !valid_slug(&draft.owner))
        || !valid_slug(&draft.name)
        || draft.description.len() > 350
        || (provider == Provider::Bitbucket
            && (!valid_slug(&draft.project) || draft.name != draft.name.to_ascii_lowercase()))
    {
        return Err("Nome, destinazione o descrizione non validi.".into());
    }
    let (account, identity) = viewer(provider, &credential)?;
    if identity != draft.identity {
        return Err("L’account attivo è cambiato. Controlla di nuovo la destinazione.".into());
    }
    let (api_url, payload) = if provider == Provider::GitHub {
        let url = if account.eq_ignore_ascii_case(&draft.owner) {
            "https://api.github.com/user/repos".into()
        } else {
            format!("https://api.github.com/orgs/{}/repos", draft.owner)
        };
        (
            url,
            json!({"name": draft.name, "description": draft.description, "private": draft.private, "auto_init": false}),
        )
    } else if provider == Provider::GitLab {
        let id = draft.namespace_id.ok_or("Scegli un namespace GitLab.")?;
        let url = format!("https://gitlab.com/api/v4/namespaces/{id}");
        let namespace = gitlab_namespace(&api(&url, &credential, None)?)
            .filter(|namespace| namespace.key == draft.owner && namespace.namespace_id == Some(id))
            .ok_or("Il namespace GitLab è cambiato. Controlla di nuovo la destinazione.")?;
        (
            "https://gitlab.com/api/v4/projects".into(),
            json!({"namespace_id": namespace.namespace_id, "name": draft.name, "path": draft.name,
                "description": draft.description, "visibility": if draft.private { "private" } else { "public" },
                "initialize_with_readme": false}),
        )
    } else {
        (
            format!(
                "https://api.bitbucket.org/2.0/repositories/{}/{}",
                draft.owner, draft.name
            ),
            json!({"scm": "git", "is_private": draft.private, "description": draft.description, "project": {"key": draft.project}}),
        )
    };
    let data = api(&api_url, &credential, Some(&payload))?;
    let entry = match provider {
        Provider::GitHub => github_entry(&data),
        Provider::Bitbucket => bitbucket_entry(&data),
        Provider::GitLab => gitlab_entry(&data),
    };
    let url = if draft.ssh {
        entry.ssh_url
    } else {
        entry.https_url
    };
    let mut result = PublicationResult {
        url,
        linked: false,
        pushed: false,
        message: String::new(),
    };
    let expected = format!("{}/{}", draft.owner, draft.name);
    let valid_url =
        crate::collaboration::Repository::parse("origin", &result.url).is_some_and(|repo| {
            repo.provider == provider
                && format!("{}/{}", repo.owner, repo.name).eq_ignore_ascii_case(&expected)
        });
    let outcome = (|| {
        if !valid_url {
            return Err("Il provider ha restituito un URL di clone inatteso.".into());
        }
        let current = local_state(path)?;
        if current != (branch.clone(), sha.clone()) {
            return Err("Il branch o il commit locale è cambiato.".into());
        }
        run_git_write(path, &["remote", "add", "origin", &result.url])?;
        result.linked = true;
        retry_push(path, &result.url, &branch, &sha)?;
        Ok::<(), String>(())
    })();
    match outcome {
        Ok(()) => {
            result.pushed = true;
            result.message = format!("Repository creato e branch {branch} pubblicato.");
        }
        Err(error) => {
            result.message = format!(
                "Repository remoto creato. {}\n{error}",
                if result.linked {
                    "Il primo push è fallito. Puoi riprovare da qui."
                } else {
                    "Il collegamento locale è fallito. Puoi aggiungere il remoto manualmente."
                }
            );
        }
    }
    Ok(result)
}

pub fn retry_push(path: &Path, url: &str, branch: &str, sha: &str) -> Result<(), String> {
    let push_url = run_git(path, &["remote", "get-url", "--push", "origin"])?;
    if push_url.trim() != url {
        return Err(
            "Il remoto origin è cambiato. Controlla la destinazione prima di inviare.".into(),
        );
    }
    let reference = format!("refs/heads/{branch}");
    let head = run_git(path, &["symbolic-ref", "HEAD"])?;
    let tip = run_git(path, &["rev-parse", "--verify", "HEAD"])?;
    if head.trim() != reference || tip.trim() != sha {
        return Err(
            "Il branch o il commit è cambiato. Controlla il contenuto prima di inviare.".into(),
        );
    }
    run_git_write(
        path,
        &[
            "push",
            "--set-upstream",
            "--",
            "origin",
            &format!("{reference}:{reference}"),
        ],
    )
    .map_err(|error| crate::worktree::explain_push_error(error, Some(&format!("origin/{branch}"))))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_push_sets_upstream_and_rejects_a_changed_commit() {
        let fixture = tempfile::tempdir().unwrap();
        let path = fixture.path();
        run_git_write(path, &["init", "--initial-branch=main"]).unwrap();
        let commit = |message| {
            run_git_write(
                path,
                &[
                    "-c",
                    "user.name=Test",
                    "-c",
                    "user.email=test@example.invalid",
                    "-c",
                    "commit.gpgsign=false",
                    "commit",
                    "--allow-empty",
                    "-m",
                    message,
                ],
            )
            .unwrap()
        };
        assert!(local_state(path).is_err());
        commit("Initial");
        let (branch, sha) = local_state(path).unwrap();
        let remote = path.join("server.git");
        let url = remote.to_str().unwrap();
        run_git_write(path, &["init", "--bare", url]).unwrap();
        run_git_write(path, &["remote", "add", "origin", url]).unwrap();
        assert!(local_state(path).is_err());
        assert!(retry_push(path, "a different remote", &branch, &sha).is_err());
        retry_push(path, url, &branch, &sha).unwrap();
        assert_eq!(
            run_git(path, &["rev-parse", "@{upstream}"]).unwrap().trim(),
            sha
        );
        commit("New work");
        assert!(retry_push(path, url, &branch, &sha).is_err());
        assert_eq!(
            run_git(&remote, &["rev-parse", "refs/heads/main"])
                .unwrap()
                .trim(),
            sha
        );
    }
}

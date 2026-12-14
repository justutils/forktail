use super::{
    paged,
    publication::{api_method, viewer},
    text,
};
use crate::{
    accounts,
    collaboration::{Provider, Repository},
    history::run_git_write,
    remotes,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;
use url::Url;

#[derive(Debug, Deserialize, Serialize, PartialEq)]
pub struct RemoteSettings {
    provider: String,
    account: String,
    identity: String,
    id: String,
    full_name: String,
    name: String,
    description: String,
    visibility: String,
    update_blocked: Option<String>,
    delete_blocked: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum RemoteChange {
    Update {
        name: String,
        description: String,
        visibility: String,
    },
    Delete {
        confirmation: String,
    },
}

fn configured(path: &Path, remote: &str) -> Result<(remotes::Remote, Repository), String> {
    let fields = remotes::list(path)?
        .remotes
        .into_iter()
        .find(|item| item.name == remote)
        .ok_or("Il remote locale non esiste più.")?;
    let repo = Repository::parse(remote, &fields.url)
        .ok_or("La gestione è disponibile per GitHub, Bitbucket Cloud e GitLab.com.")?;
    Ok((fields, repo))
}

fn github(repo: &Repository) -> bool {
    repo.provider == Provider::GitHub
}

fn endpoint(repo: &Repository, slug: &str) -> String {
    let base = match repo.provider {
        Provider::GitHub => "https://api.github.com/repos",
        Provider::Bitbucket => "https://api.bitbucket.org/2.0/repositories",
        Provider::GitLab => "https://gitlab.com/api/v4/projects",
    };
    let mut url = Url::parse(base).expect("valid provider API URL");
    let mut segments = url.path_segments_mut().expect("hierarchical URL");
    if repo.provider == Provider::GitLab {
        segments.push(slug);
    } else {
        segments.extend([repo.owner.as_str(), slug]);
    }
    drop(segments);
    url.into()
}

fn full_name(repo: &Repository, data: &Value) -> String {
    text(
        data,
        if repo.provider == Provider::GitLab {
            "/path_with_namespace"
        } else {
            "/full_name"
        },
    )
}

fn admin_blockers(
    repo: &Repository,
    credential: &accounts::Credential,
    data: &Value,
    id: &str,
) -> (Option<String>, Option<String>) {
    const ADMIN: &str = "Serve l’accesso amministrativo al repository.";
    match repo.provider {
        Provider::GitHub => {
            let denied = data.pointer("/permissions/admin").and_then(Value::as_bool) == Some(false);
            // Organizations can grant some settings permissions through custom roles.
            let personal = data.pointer("/owner/type").and_then(Value::as_str) == Some("User");
            (
                (denied && personal).then(|| ADMIN.into()),
                denied.then(|| ADMIN.into()),
            )
        }
        Provider::Bitbucket => {
            let mut url = Url::parse("https://api.bitbucket.org/2.0/user/workspaces/")
                .expect("valid Bitbucket API URL");
            url.path_segments_mut()
                .expect("hierarchical URL")
                .pop_if_empty()
                .extend([repo.owner.as_str(), "permissions", "repositories"]);
            url.query_pairs_mut()
                .append_pair("q", &format!(r#"repository.uuid="{id}""#));
            let level = paged(url.into(), credential).ok().and_then(|rows| {
                rows.iter()
                    .find(|row| row.pointer("/repository/uuid").and_then(Value::as_str) == Some(id))
                    .map(|row| text(row, "/permission"))
            });
            let blocker =
                matches!(level.as_deref(), Some("read" | "write")).then(|| ADMIN.to_owned());
            (blocker.clone(), blocker)
        }
        Provider::GitLab => {
            let payload = json!({
                "query": "query($path: ID!) { project(fullPath: $path) { userPermissions { adminProject removeProject } } }",
                "variables": { "path": format!("{}/{}", repo.owner, repo.name) },
            });
            let result = api_method(
                "POST",
                "https://gitlab.com/api/graphql",
                credential,
                Some(&payload),
            );
            let Ok(result) = result else {
                return (None, None);
            };
            (
                (result
                    .pointer("/data/project/userPermissions/adminProject")
                    .and_then(Value::as_bool)
                    == Some(false))
                .then(|| {
                    "L’account GitLab non può modificare le impostazioni del progetto.".into()
                }),
                (result
                    .pointer("/data/project/userPermissions/removeProject")
                    .and_then(Value::as_bool)
                    == Some(false))
                .then(|| "L’account GitLab non può eliminare il progetto.".into()),
            )
        }
    }
}

fn read(repo: &Repository, credential: &accounts::Credential) -> Result<RemoteSettings, String> {
    let (account, identity) = viewer(repo.provider, credential)?;
    let configured_path = format!("{}/{}", repo.owner, repo.name);
    let lookup = if repo.provider == Provider::GitLab {
        &configured_path
    } else {
        &repo.name
    };
    let data = api_method("GET", &endpoint(repo, lookup), credential, None)?;
    let full_name = full_name(repo, &data);
    let id = if repo.provider != Provider::Bitbucket {
        data["id"]
            .as_u64()
            .map(|id| id.to_string())
            .unwrap_or_default()
    } else {
        text(&data, "/uuid")
    };
    let visibility = if repo.provider != Provider::Bitbucket {
        text(&data, "/visibility")
    } else if data["is_private"] == true {
        "private".into()
    } else {
        "public".into()
    };
    let name = text(&data, "/name");
    if id.is_empty()
        || name.is_empty()
        || !matches!(visibility.as_str(), "public" | "private" | "internal")
        || !full_name.eq_ignore_ascii_case(&format!("{}/{}", repo.owner, repo.name))
    {
        return Err(
            "Il provider ha restituito un repository diverso dal remoto configurato.".into(),
        );
    }
    let (update_blocked, delete_blocked) = admin_blockers(repo, credential, &data, &id);
    Ok(RemoteSettings {
        provider: match repo.provider {
            Provider::GitHub => "GitHub",
            Provider::Bitbucket => "Bitbucket Cloud",
            Provider::GitLab => "GitLab.com",
        }
        .into(),
        account,
        identity,
        id,
        full_name,
        name,
        description: text(&data, "/description"),
        visibility,
        update_blocked,
        delete_blocked,
    })
}

pub fn settings(path: &Path, remote: &str) -> Result<RemoteSettings, String> {
    let (_, repo) = configured(path, remote)?;
    let credential = accounts::publication_credential(repo.provider)
        .ok_or("Collega il provider in Impostazioni → Account.")?;
    read(&repo, &credential)
}

pub fn manage(
    path: &Path,
    remote: &str,
    expected: RemoteSettings,
    change: RemoteChange,
) -> Result<String, String> {
    let (fields, repo) = configured(path, remote)?;
    let credential = accounts::publication_credential(repo.provider)
        .ok_or("Collega il provider in Impostazioni → Account.")?;
    let current = read(&repo, &credential)?;
    let blocker = match &change {
        RemoteChange::Update { .. } => &current.update_blocked,
        RemoteChange::Delete { .. } => &current.delete_blocked,
    };
    if let Some(reason) = blocker {
        return Err(reason.clone());
    }
    let expected = RemoteSettings {
        update_blocked: current.update_blocked.clone(),
        delete_blocked: current.delete_blocked.clone(),
        ..expected
    };
    if current != expected {
        return Err(
            "Il repository o l’account è cambiato. Riapri le impostazioni del remoto.".into(),
        );
    }
    // Bitbucket's PUT can create a repository by slug. Target the existing UUID.
    let url = endpoint(
        &repo,
        if github(&repo) {
            &repo.name
        } else {
            &current.id
        },
    );
    match change {
        RemoteChange::Delete { confirmation } => {
            if confirmation != current.full_name {
                return Err("Digita il nome completo del repository per confermare.".into());
            }
            api_method("DELETE", &url, &credential, None)?;
            if repo.provider == Provider::GitLab {
                return Ok("Eliminazione programmata su GitLab.com. Puoi scollegare il remote dal menu Gestisci remote.".into());
            }
            Ok("Repository eliminato dal provider. Puoi scollegare il remote dal menu Gestisci remote.".into())
        }
        RemoteChange::Update {
            name,
            description,
            visibility,
        } => {
            let payload = update_payload(&repo, &current, &name, &description, &visibility)?;
            if payload.as_object().is_some_and(|fields| fields.is_empty()) {
                return Ok("Nessuna modifica da salvare.".into());
            }
            let method = if github(&repo) { "PATCH" } else { "PUT" };
            let updated = api_method(method, &url, &credential, Some(&payload))?;
            if name == current.name {
                return Ok("Impostazioni del repository salvate.".into());
            }
            let slug = text(
                &updated,
                match repo.provider {
                    Provider::GitHub => "/name",
                    Provider::Bitbucket => "/slug",
                    Provider::GitLab => "/path",
                },
            );
            if slug == repo.name {
                return Ok("Impostazioni del repository salvate.".into());
            }
            let actual = full_name(&repo, &updated);
            let renamed = !slug.is_empty()
                && actual.eq_ignore_ascii_case(&format!("{}/{}", repo.owner, slug));
            if !renamed {
                return Ok(
                    "Impostazioni salvate sul provider. Controlla l’URL del remote locale.".into(),
                );
            }
            match update_local_urls(path, &fields, &repo, &slug) {
                Ok(()) => Ok(format!(
                    "Repository rinominato in {actual}. URL del remote aggiornato."
                )),
                Err(error) => Ok(format!(
                    "Repository rinominato in {actual}. Aggiorna l’URL del remote locale. {error}"
                )),
            }
        }
    }
}

fn update_payload(
    repo: &Repository,
    current: &RemoteSettings,
    name: &str,
    description: &str,
    visibility: &str,
) -> Result<Value, String> {
    let mut payload = json!({});
    if name != current.name {
        if name.is_empty()
            || name.len() > 100
            || matches!(name, "." | "..")
            || !name
                .bytes()
                .all(|ch| ch.is_ascii_alphanumeric() || b"._-".contains(&ch))
        {
            return Err("Usa lettere, numeri, punti, trattini o underscore nel nome.".into());
        }
        payload["name"] = json!(name);
        if repo.provider == Provider::GitLab {
            payload["path"] = json!(name);
        }
    }
    if description != current.description {
        if description.chars().count() > 350 {
            return Err("La descrizione è troppo lunga.".into());
        }
        payload["description"] = json!(description);
    }
    if visibility != current.visibility {
        if !matches!(visibility, "public" | "private") {
            return Err("Visibilità non valida.".into());
        }
        if repo.provider != Provider::Bitbucket {
            payload["visibility"] = json!(visibility);
        } else {
            payload["is_private"] = json!(visibility == "private");
        }
    }
    Ok(payload)
}

fn renamed_url(old: &str, repo: &Repository, slug: &str) -> Option<String> {
    let target = Repository::parse(&repo.remote, old)?;
    if target.provider != repo.provider
        || !target.owner.eq_ignore_ascii_case(&repo.owner)
        || !target.name.eq_ignore_ascii_case(&repo.name)
    {
        return None;
    }
    let raw = old.trim_end_matches('/');
    let (prefix, leaf) = raw.rsplit_once('/')?;
    let suffix = if leaf.ends_with(".git") { ".git" } else { "" };
    let new = format!("{prefix}/{slug}{suffix}");
    let parsed = Repository::parse(&repo.remote, &new)?;
    (parsed.name == slug).then_some(new)
}

fn update_local_urls(
    path: &Path,
    remote: &remotes::Remote,
    repo: &Repository,
    slug: &str,
) -> Result<(), String> {
    let renamed = renamed_url(&remote.url, repo, slug).ok_or("URL locale inatteso.")?;
    let changes = [
        ("url", remote.url.as_str(), renamed),
        (
            "pushurl",
            remote.push_url.as_deref().unwrap_or_default(),
            remote
                .push_url
                .as_deref()
                .and_then(|url| renamed_url(url, repo, slug))
                .unwrap_or_default(),
        ),
    ];
    for (field, old, new) in changes {
        if !new.is_empty() && new != old {
            let key = format!("remote.{}.{field}", remote.name);
            run_git_write(
                path,
                &[
                    "config",
                    "--local",
                    "--fixed-value",
                    "--replace-all",
                    &key,
                    &new,
                    old,
                ],
            )
            .map_err(|_| "Impossibile aggiornare la configurazione Git locale.")?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gitlab_uses_encoded_namespace_for_lookup_and_numeric_id_for_mutations() {
        let repo = Repository::parse("origin", "git@gitlab.com:team/platform/old.git").unwrap();
        assert_eq!(
            endpoint(&repo, "team/platform/old"),
            "https://gitlab.com/api/v4/projects/team%2Fplatform%2Fold"
        );
        assert_eq!(
            endpoint(&repo, "42"),
            "https://gitlab.com/api/v4/projects/42"
        );
        assert_eq!(
            renamed_url("git@gitlab.com:team/platform/old.git", &repo, "new").as_deref(),
            Some("git@gitlab.com:team/platform/new.git")
        );
    }

    #[test]
    fn rename_preserves_transport_and_does_not_redirect_a_different_push_target() {
        let repo = Repository::parse("origin", "git@github.com:team/old.git").unwrap();
        assert_eq!(
            renamed_url("git@github.com:team/old.git", &repo, "new").as_deref(),
            Some("git@github.com:team/new.git"),
        );
        assert_eq!(
            renamed_url("https://github.com/team/old", &repo, "new").as_deref(),
            Some("https://github.com/team/new"),
        );
        assert!(renamed_url("https://github.com/other/old.git", &repo, "new").is_none());
        assert!(renamed_url("https://github.com/team/old.git", &repo, "../other").is_none());
    }

    #[test]
    fn update_preserves_visibility_when_only_description_changes() {
        let repo = Repository::parse("origin", "git@github.com:team/old.git").unwrap();
        let current = RemoteSettings {
            provider: "GitHub".into(),
            account: "user".into(),
            identity: "42".into(),
            id: "5".into(),
            full_name: "team/old".into(),
            name: "old".into(),
            description: String::new(),
            visibility: "internal".into(),
            update_blocked: None,
            delete_blocked: None,
        };
        let payload =
            update_payload(&repo, &current, "old", "new description", "internal").unwrap();
        assert_eq!(payload, json!({"description": "new description"}));
    }
}

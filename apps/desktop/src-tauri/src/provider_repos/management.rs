use super::{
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
        .filter(|repo| repo.provider != Provider::GitLab)
        .ok_or("La gestione è disponibile per GitHub e Bitbucket Cloud.")?;
    Ok((fields, repo))
}

fn github(repo: &Repository) -> bool {
    repo.provider == Provider::GitHub
}

fn endpoint(repo: &Repository, slug: &str) -> String {
    let base = if github(repo) {
        "https://api.github.com/repos"
    } else {
        "https://api.bitbucket.org/2.0/repositories"
    };
    let mut url = Url::parse(base).expect("valid provider API URL");
    url.path_segments_mut()
        .expect("hierarchical URL")
        .extend([repo.owner.as_str(), slug]);
    url.into()
}

fn read(repo: &Repository, credential: &accounts::Credential) -> Result<RemoteSettings, String> {
    let (account, identity) = viewer(repo.provider, credential)?;
    let data = api_method("GET", &endpoint(repo, &repo.name), credential, None)?;
    let full_name = text(&data, "/full_name");
    let id = if github(repo) {
        data["id"]
            .as_u64()
            .map(|id| id.to_string())
            .unwrap_or_default()
    } else {
        text(&data, "/uuid")
    };
    let visibility = if github(repo) {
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
    Ok(RemoteSettings {
        provider: if github(repo) {
            "GitHub"
        } else {
            "Bitbucket Cloud"
        }
        .into(),
        account,
        identity,
        id,
        full_name,
        name,
        description: text(&data, "/description"),
        visibility,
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
            let slug = text(&updated, if github(&repo) { "/name" } else { "/slug" });
            if slug == repo.name {
                return Ok("Impostazioni del repository salvate.".into());
            }
            let actual = text(&updated, "/full_name");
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
        if github(repo) {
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
        };
        let payload =
            update_payload(&repo, &current, "old", "new description", "internal").unwrap();
        assert_eq!(payload, json!({"description": "new description"}));
    }
}

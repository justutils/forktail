//! Repositories of a connected provider account: list them, then clone the chosen ones.
use crate::{
    accounts,
    collaboration::{Provider, Repository, remotes},
};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::{BTreeSet, HashSet},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
use url::Url;

/// Enough for 3000 repositories per list.
const MAX_PAGES: usize = 30;

#[derive(Serialize, Debug, PartialEq, Default)]
pub struct Entry {
    pub full_name: String,
    pub ssh_url: String,
    pub https_url: String,
    pub private: bool,
    /// ISO date of the last activity.
    pub updated: String,
    pub imported: bool,
}

#[derive(Serialize)]
pub struct Listing {
    pub repositories: Vec<Entry>,
    pub warning: Option<String>,
}

/// Same repository whatever the URL form (SSH or HTTPS) and letter case.
fn identity(repository: &Repository) -> (&'static str, String) {
    let provider = match repository.provider {
        Provider::GitHub => "github",
        Provider::Bitbucket => "bitbucket",
        Provider::GitLab => "gitlab",
    };
    (provider, format!("{}/{}", repository.owner, repository.name).to_lowercase())
}

fn text(row: &Value, pointer: &str) -> String {
    row.pointer(pointer).and_then(Value::as_str).unwrap_or_default().to_owned()
}

fn github_entry(row: &Value) -> Entry {
    Entry {
        full_name: text(row, "/full_name"),
        ssh_url: text(row, "/ssh_url"),
        https_url: text(row, "/clone_url"),
        private: row["private"].as_bool().unwrap_or(false),
        updated: text(row, "/pushed_at"),
        imported: false,
    }
}

fn gitlab_entry(row: &Value) -> Entry {
    Entry {
        full_name: text(row, "/path_with_namespace"),
        ssh_url: text(row, "/ssh_url_to_repo"),
        https_url: text(row, "/http_url_to_repo"),
        private: text(row, "/visibility") != "public",
        updated: text(row, "/last_activity_at"),
        imported: false,
    }
}

fn bitbucket_entry(row: &Value) -> Entry {
    let link = |name: &str| {
        row.pointer("/links/clone")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .find(|link| link["name"] == name)
            .map(|link| text(link, "/href"))
            .unwrap_or_default()
    };
    // The HTTPS link carries the account name, which would pin the clone to it.
    let https = Url::parse(&link("https")).ok().map(|mut url| {
        let _ = url.set_username("");
        url.to_string()
    });
    Entry {
        full_name: text(row, "/full_name"),
        ssh_url: link("ssh"),
        https_url: https.unwrap_or_default(),
        private: row["is_private"].as_bool().unwrap_or(true),
        updated: text(row, "/updated_on"),
        imported: false,
    }
}

fn get(url: &str, credential: &accounts::Credential) -> Result<Value, String> {
    let (status, body) = accounts::get(url, credential)?;
    match status {
        200 => serde_json::from_str(&body).map_err(|_| "Risposta del provider non valida.".into()),
        401 | 403 if url.starts_with("https://gitlab.com/") => Err(gitlab_denied(status, &body)),
        401 => Err("Il provider rifiuta il token: controllalo in Impostazioni → Account.".into()),
        403 => Err("Il token non ha i permessi per leggere questo elenco.".into()),
        _ => Err(format!("Il provider ha risposto con l’errore {status}.")),
    }
}

/// What a refused GitLab request means for the token, with GitLab's own explanation when it gives one.
fn gitlab_denied(status: u16, body: &str) -> String {
    let data: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let kind = data["error"].as_str().unwrap_or_default();
    let detail = data["error_description"].as_str().or_else(|| data["message"].as_str()).map(str::trim).filter(|text| !text.is_empty());
    let message = if status == 401 {
        "GitLab rifiuta il token: potrebbe essere scaduto, revocato o copiato in modo incompleto. Creane uno in GitLab → Preferences → Access tokens e salvalo in Impostazioni → Account."
    } else if kind == "insufficient_granular_scope" {
        "Al token GitLab manca un permesso. Aggiungilo in GitLab → Preferences → Access tokens: l'elenco dei progetti è un'operazione dell'utente, quindi Projects → Project → Read va spuntato nella sezione «User», non solo in quelle di gruppo o progetto."
    } else if kind.contains("insufficient_scope") {
        "Il token GitLab non ha lo scope necessario: crea un token con lo scope api (read_api basta per la sola lettura)."
    } else {
        "GitLab non permette al token di leggere i tuoi progetti. Serve lo scope api o read_api su un token personale: i token di progetto o di gruppo non elencano i progetti. Con un token granulare serve Projects → Project → Read nella sezione «User»."
    };
    match detail {
        Some(detail) if status == 403 => format!("{message}\n\n{detail}"),
        _ => message.to_owned(),
    }
}

/// GitHub and GitLab: numbered pages of 100, until a shorter one.
fn numbered(base: &str, credential: &accounts::Credential, entry: fn(&Value) -> Entry) -> Result<Vec<Entry>, String> {
    let mut all = Vec::new();
    for page in 1..=MAX_PAGES {
        let data = get(&format!("{base}&per_page=100&page={page}"), credential)?;
        let rows = data.as_array().ok_or("Risposta del provider non valida.")?;
        all.extend(rows.iter().map(entry));
        if rows.len() < 100 {
            break;
        }
    }
    Ok(all)
}

/// Bitbucket: `values` plus the URL of the next page.
fn paged(first: String, credential: &accounts::Credential) -> Result<Vec<Value>, String> {
    let mut next = Some(first);
    let mut all = Vec::new();
    for _ in 0..MAX_PAGES {
        // The token is only ever sent to the API host.
        let Some(url) = next.filter(|url| url.starts_with("https://api.bitbucket.org/")) else { break };
        let data = get(&url, credential)?;
        all.extend(data["values"].as_array().ok_or("Risposta del provider non valida.")?.iter().cloned());
        next = data["next"].as_str().map(str::to_owned);
    }
    Ok(all)
}

fn workspace_slug(row: &Value) -> String {
    let nested = text(row, "/workspace/slug");
    if nested.is_empty() { text(row, "/slug") } else { nested }
}

fn valid_slug(slug: &str) -> bool {
    !slug.is_empty() && slug.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
}

/// Bitbucket has no single list: read the workspaces, then the repositories of each one.
/// `known` are the workspaces of the repositories already imported, used if the token cannot list them.
fn bitbucket(credential: &accounts::Credential, known: BTreeSet<String>) -> Result<(Vec<Entry>, Option<String>), String> {
    let listed = paged("https://api.bitbucket.org/2.0/user/workspaces?pagelen=100".into(), credential);
    let mut warning = None;
    let slugs: BTreeSet<String> = match listed {
        Ok(rows) => rows.iter().map(workspace_slug).collect(),
        Err(error) if known.is_empty() => {
            return Err(format!("{error} Per l’elenco dei repository il token deve poter leggere workspace e repository."));
        }
        Err(_) => {
            warning = Some("Il token non può elencare i workspace: mostro solo quelli dei repository già importati.".into());
            known
        }
    };
    let mut all = Vec::new();
    for slug in slugs.iter().filter(|slug| valid_slug(slug)) {
        let url = format!("https://api.bitbucket.org/2.0/repositories/{slug}?role=member&pagelen=100");
        match paged(url, credential) {
            Ok(rows) => all.extend(rows.iter().map(bitbucket_entry)),
            Err(error) => warning = Some(format!("Workspace {slug}: {error}")),
        }
    }
    if all.is_empty() && let Some(problem) = warning {
        return Err(problem);
    }
    Ok((all, warning))
}

/// `imported_paths` are the registered repositories, to mark those already there.
pub fn list(provider: &str, imported_paths: &[PathBuf]) -> Result<Listing, String> {
    let provider = match provider {
        "github" => Provider::GitHub,
        "bitbucket" => Provider::Bitbucket,
        "gitlab" => Provider::GitLab,
        _ => return Err("Provider non valido.".into()),
    };
    let credential = accounts::resolve(provider).ok_or("Collega l’account in Impostazioni → Account.")?;
    let local: Vec<Repository> = imported_paths
        .iter()
        .flat_map(|path| remotes(path).unwrap_or_default())
        .collect();
    let (mut repositories, warning) = match provider {
        Provider::GitHub => (
            numbered("https://api.github.com/user/repos?affiliation=owner,collaborator,organization_member", &credential, github_entry)?,
            None,
        ),
        Provider::GitLab => (
            numbered("https://gitlab.com/api/v4/projects?membership=true&simple=true", &credential, gitlab_entry)?,
            None,
        ),
        Provider::Bitbucket => {
            let known = local
                .iter()
                .filter(|repository| repository.provider == Provider::Bitbucket)
                .map(|repository| repository.owner.clone())
                .collect();
            bitbucket(&credential, known)?
        }
    };
    mark_imported(&mut repositories, &local);
    repositories.sort_by_key(|entry| entry.full_name.to_lowercase());
    Ok(Listing { repositories, warning })
}

fn mark_imported(entries: &mut [Entry], local: &[Repository]) {
    let known: HashSet<_> = local.iter().map(identity).collect();
    for entry in entries {
        entry.imported = Repository::parse("origin", &entry.ssh_url)
            .or_else(|| Repository::parse("origin", &entry.https_url))
            .is_some_and(|repository| known.contains(&identity(&repository)));
    }
}

/// Where `url` goes inside `parent`, and whether it has to be cloned there.
/// A folder that already holds that same repository is used as it is; anything else is left alone.
pub fn prepare(url: &str, parent: &Path) -> Result<(PathBuf, bool), String> {
    // Only provider URLs are accepted, so no local paths or Git transport helpers.
    let wanted = Repository::parse("origin", url).ok_or("Indirizzo del repository non valido.")?;
    if !parent.is_absolute() {
        return Err("Indica un percorso assoluto per la cartella di destinazione.".into());
    }
    let target = parent.join(&wanted.name);
    let empty = std::fs::read_dir(&target).map(|mut entries| entries.next().is_none()).unwrap_or(false);
    if !target.exists() || empty {
        return Ok((target, true));
    }
    let same = target.join(".git").exists()
        && remotes(&target)?.iter().any(|found| identity(found) == identity(&wanted));
    if same {
        Ok((target, false))
    } else {
        Err(format!("La cartella {} esiste già e contiene altro: non è stata toccata.", target.display()))
    }
}

/// Returns the folder of the repository, ready to be registered.
pub fn clone(url: &str, parent: &Path) -> Result<PathBuf, String> {
    let (target, needed) = prepare(url, parent)?;
    if needed {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        let result = Command::new("git")
            .args(["clone", "--", url])
            .arg(&target)
            .env("GIT_TERMINAL_PROMPT", "0")
            .stdin(Stdio::null())
            .output()
            .map_err(|error| error.to_string())?;
        if !result.status.success() {
            return Err(String::from_utf8_lossy(&result.stderr).trim().to_owned());
        }
    }
    Ok(target)
}

// No network: provider answers are samples with the documented fields.
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn gitlab_refusals_say_which_token_to_create() {
        let granular = gitlab_denied(403, r#"{"error":"insufficient_granular_scope","error_description":"Missing permission: Project Read"}"#);
        assert!(granular.contains("sezione «User»") && granular.ends_with("Missing permission: Project Read"));
        let classic = gitlab_denied(403, r#"{"error":"insufficient_scope","error_description":"requires api or read_api"}"#);
        assert!(classic.contains("scope api") && classic.ends_with("requires api or read_api"));
        let other = gitlab_denied(403, "{}");
        assert!(other.contains("token di progetto o di gruppo") && !other.contains('\n'));
        assert!(gitlab_denied(401, r#"{"message":"401 Unauthorized"}"#).contains("scaduto"));
        assert!(gitlab_denied(403, "not json").contains("api o read_api"));
    }

    #[test]
    fn provider_answers_become_entries_and_imported_ones_are_marked() {
        let mut entries = vec![
            github_entry(&json!({"full_name": "Me/App", "ssh_url": "git@github.com:Me/App.git", "clone_url": "https://github.com/Me/App.git", "private": true, "pushed_at": "2026-01-02T00:00:00Z"})),
            bitbucket_entry(&json!({"full_name": "team/lib", "is_private": false, "updated_on": "2026-01-03T00:00:00+00:00", "links": {"clone": [
                {"name": "https", "href": "https://me@bitbucket.org/team/lib.git"}, {"name": "ssh", "href": "git@bitbucket.org:team/lib.git"}]}})),
            gitlab_entry(&json!({"path_with_namespace": "group/sub/tool", "ssh_url_to_repo": "git@gitlab.com:group/sub/tool.git", "http_url_to_repo": "https://gitlab.com/group/sub/tool.git", "visibility": "public"})),
        ];
        assert_eq!(entries[1].https_url, "https://bitbucket.org/team/lib.git");
        assert!(entries[0].private && !entries[1].private && !entries[2].private);
        // Imported with another URL form and letter case.
        let local = [Repository::parse("origin", "https://github.com/me/app").unwrap()];
        mark_imported(&mut entries, &local);
        assert_eq!(entries.iter().map(|entry| entry.imported).collect::<Vec<_>>(), [true, false, false]);
        assert_eq!(workspace_slug(&json!({"workspace": {"slug": "team"}})), "team");
        assert_eq!(workspace_slug(&json!({"slug": "other"})), "other");
    }
}

mod publication;
pub use publication::{destinations, projects, publish, retry_push, Destination, Destinations, Publication, PublicationResult};

mod management;
pub use management::{manage, settings, RemoteChange, RemoteSettings};

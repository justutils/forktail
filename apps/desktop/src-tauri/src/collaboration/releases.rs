use super::{Provider, Repository, string};
use crate::accounts;
use serde::Serialize;
use serde_json::Value;
use std::{
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
use url::Url;

#[derive(Serialize)]
pub struct Release {
    title: String,
    tag: String,
    date: String,
    notes: String,
    prerelease: bool,
    assets: Vec<Asset>,
}

#[derive(Serialize)]
struct Asset {
    name: String,
    size: Option<u64>,
    key: Option<String>,
    link: Option<String>,
}

#[derive(Serialize)]
pub struct ReleasePage {
    releases: Vec<Release>,
    more: bool,
    next: Option<String>,
}

const PAGE_SIZE: usize = 20;

fn https_link(value: &str) -> Option<String> {
    let url = Url::parse(value).ok()?;
    (url.scheme() == "https"
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none())
    .then(|| url.into())
}

fn gitlab_direct(repo: &Repository, value: &str) -> Option<Url> {
    let source = Url::parse(&https_link(value)?).ok()?;
    if source.host_str() != Some("gitlab.com") {
        return None;
    }
    let prefix = format!("/{}/{}/-/releases/", repo.owner, repo.name);
    let suffix = source.path().strip_prefix(&prefix)?;
    let (tag, file) = suffix.split_once("/downloads/")?;
    if tag.is_empty() || file.is_empty() {
        return None;
    }
    let mut api = repo.api(&["releases"], &[]);
    // Keep percent-encoded tags and file names intact when translating the web URL.
    api.set_path(&format!("{}/{suffix}", api.path()));
    Some(api)
}

pub fn releases(
    repo: &Repository,
    page: u32,
    continuation: Option<&str>,
) -> Result<ReleasePage, String> {
    if page == 0 || page > 100 {
        return Err("Pagina delle release non valida.".into());
    }
    let limit = PAGE_SIZE.to_string();
    if repo.provider == Provider::Bitbucket {
        let endpoint = ["downloads"];
        let url = match continuation {
            Some(cursor) => repo.collection_cursor(&endpoint, cursor)?,
            None if page == 1 => repo.api(&endpoint, &[("pagelen", &limit)]),
            None => return Err("Pagina successiva dei download non disponibile.".into()),
        };
        let data = repo.json_url(&url)?;
        let next = data["next"]
            .as_str()
            .map(|cursor| repo.collection_cursor(&endpoint, cursor).map(|url| url.into()))
            .transpose()?;
        let rows = data["values"]
            .as_array()
            .ok_or("Elenco dei download non valido.")?;
        let assets = rows
            .iter()
            .filter_map(|row| {
                let name = string(row, "/name");
                safe_filename(&name).then(|| Asset {
                    key: Some(name.clone()),
                    name,
                    size: row["size"].as_u64(),
                    link: None,
                })
            })
            .collect();
        return Ok(ReleasePage {
            releases: vec![Release {
                title: "Download del repository".into(),
                tag: String::new(),
                date: String::new(),
                notes: String::new(),
                prerelease: false,
                assets,
            }],
            more: next.is_some(),
            next,
        });
    }
    let page = page.to_string();
    let data = repo.json(&["releases"], &[("page", &page), ("per_page", &limit)])?;
    let rows = data.as_array().ok_or("Elenco delle release non valido.")?;
    let releases = rows
        .iter()
        .filter(|row| row["draft"] != true)
        .map(|row| {
            let github = repo.provider == Provider::GitHub;
            let entries = row.pointer(if github { "/assets" } else { "/assets/links" });
            let mut assets: Vec<_> = entries
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|asset| {
                    let name = string(asset, "/name");
                    if name.is_empty() {
                        return None;
                    }
                    let key = if github {
                        asset["id"].as_u64().map(|id| id.to_string())
                    } else {
                        let direct = string(asset, "/direct_asset_url");
                        gitlab_direct(repo, &direct).map(|_| direct)
                    };
                    let link = if github {
                        None
                    } else {
                        https_link(&string(asset, "/url"))
                    };
                    (key.is_some() || link.is_some()).then_some(Asset {
                        name,
                        key,
                        link,
                        size: asset["size"].as_u64(),
                    })
                })
                .collect();
            if !github {
                assets.extend(gitlab_sources(repo, row));
            }
            let tag = string(row, "/tag_name");
            let name = string(row, "/name");
            Release {
                title: if name.is_empty() { tag.clone() } else { name },
                tag,
                date: string(
                    row,
                    if github {
                        "/published_at"
                    } else {
                        "/released_at"
                    },
                ),
                notes: string(row, if github { "/body" } else { "/description" }),
                prerelease: github && row["prerelease"] == true,
                assets,
            }
        })
        .collect();
    Ok(ReleasePage {
        releases,
        more: rows.len() == PAGE_SIZE,
        next: None,
    })
}

fn gitlab_sources(repo: &Repository, release: &Value) -> Vec<Asset> {
    let commit = string(release, "/commit/id");
    release
        .pointer("/assets/sources")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|source| {
            let format = string(source, "/format");
            let key = format!("source:{format}:{commit}");
            gitlab_archive(repo, &key)?;
            let name = format!("{}-source-{}.{}", repo.name, &commit[..12], format);
            safe_filename(&name).then_some(Asset {
                name,
                key: Some(key),
                size: None,
                link: None,
            })
        })
        .collect()
}

fn gitlab_archive(repo: &Repository, key: &str) -> Option<Url> {
    let (format, commit) = key.strip_prefix("source:")?.split_once(':')?;
    if !matches!(format, "zip" | "tar" | "tar.gz" | "tar.bz2")
        || !matches!(commit.len(), 40 | 64)
        || !commit.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return None;
    }
    let filename = format!("archive.{format}");
    Some(repo.api(&["repository", &filename], &[("sha", commit)]))
}

fn safe_filename(name: &str) -> bool {
    !matches!(name, "" | "." | "..")
        && name.len() <= 240
        && !name.ends_with(['.', ' '])
        && !name
            .chars()
            .any(|ch| ch.is_control() || r#"/\:*?"<>|"#.contains(ch))
}

pub fn download(
    repo: &Repository,
    directory: &Path,
    key: &str,
    name: &str,
) -> Result<PathBuf, String> {
    if !safe_filename(name) {
        return Err("Nome del file non valido per il download.".into());
    }
    let url = match repo.provider {
        Provider::GitHub if key.parse::<u64>().is_ok() => {
            repo.api(&["releases", "assets", key], &[])
        }
        Provider::Bitbucket if key == name => repo.api(&["downloads", key], &[]),
        Provider::GitLab => gitlab_archive(repo, key)
            .or_else(|| gitlab_direct(repo, key))
            .ok_or("URL del file GitLab non valido.")?,
        _ => return Err("File non valido per questo provider.".into()),
    };
    let destination = directory.join(name);
    if destination.exists() {
        return Err("Esiste già un file con questo nome nella cartella Download.".into());
    }
    let file = tempfile::NamedTempFile::new_in(directory).map_err(|error| error.to_string())?;
    let mut command = Command::new("curl");
    command
        .args([
            "--disable",
            "--silent",
            "--show-error",
            "--fail",
            "--location",
            "--max-redirs",
            "5",
            "--connect-timeout",
            "15",
            "--max-time",
            "1800",
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "--header",
            "Accept: application/octet-stream",
            "--user-agent",
            "Forktail",
            "--output",
        ])
        .arg(file.path());
    let credential = accounts::resolve(repo.provider);
    if credential.is_some() {
        command.args(["--config", "-"]);
    }
    // curl keeps authentication on the original HTTPS origin when following redirects.
    let mut child = command
        .arg(url.as_str())
        .stdin(if credential.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| error.to_string())?;
    if let Some(credential) = credential {
        let result = child
            .stdin
            .take()
            .ok_or("Autenticazione non disponibile.")
            .and_then(|mut input| {
                writeln!(input, "{}", credential.curl_config())
                    .map_err(|_| "Autenticazione non disponibile.")
            });
        if let Err(error) = result {
            let _ = child.wait();
            return Err(error.into());
        }
    }
    let output = child
        .wait_with_output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(format!(
            "Download non riuscito. {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    file.persist_noclobber(&destination)
        .map_err(|error| error.error.to_string())?;
    Ok(destination)
}

pub fn open_asset_link(link: &str) -> Result<(), String> {
    let link = https_link(link).ok_or("Collegamento al file non valido.")?;
    crate::platform::open_url(&link)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gitlab_downloads_are_scoped_to_the_project_and_keep_encoded_paths() {
        let repo = Repository::parse("origin", "git@gitlab.com:group/sub/project.git").unwrap();
        let direct =
            "https://gitlab.com/group/sub/project/-/releases/v1%2Fbeta/downloads/bin/build%20x.zip";
        assert_eq!(
            gitlab_direct(&repo, direct).unwrap().as_str(),
            "https://gitlab.com/api/v4/projects/group%2Fsub%2Fproject/releases/v1%2Fbeta/downloads/bin/build%20x.zip"
        );
        assert!(gitlab_direct(&repo, &direct.replace("/sub/", "/other/")).is_none());
        assert!(gitlab_direct(&repo, &direct.replace("gitlab.com", "example.org")).is_none());
    }

    #[test]
    fn bitbucket_downloads_keep_an_opaque_cursor_on_the_downloads_endpoint() {
        let repo = Repository::parse("origin", "git@bitbucket.org:team/project.git").unwrap();
        let next = "https://api.bitbucket.org/2.0/repositories/team/project/downloads?ctx=a%2Fb%3D&pagelen=20";
        assert_eq!(repo.collection_cursor(&["downloads"], next).unwrap().as_str(), next);
        assert!(repo.collection_cursor(&["refs", "branches"], next).is_err());
    }

    #[test]
    fn gitlab_sources_use_the_release_commit_and_repository_api() {
        let repo = Repository::parse("origin", "git@gitlab.com:group/sub/project.git").unwrap();
        let commit = "0123456789abcdef0123456789abcdef01234567";
        let row = serde_json::json!({
            "commit": { "id": commit },
            "assets": { "sources": [{ "format": "tar.gz" }, { "format": "unknown" }] },
        });
        let sources = gitlab_sources(&repo, &row);
        assert_eq!(sources.len(), 1);
        assert_eq!(sources[0].name, "project-source-0123456789ab.tar.gz");
        let url = gitlab_archive(&repo, sources[0].key.as_deref().unwrap()).unwrap();
        assert_eq!(url.as_str(), format!("https://gitlab.com/api/v4/projects/group%2Fsub%2Fproject/repository/archive.tar.gz?sha={commit}"));
    }
}

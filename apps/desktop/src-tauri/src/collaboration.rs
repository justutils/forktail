use crate::history::{run_git, run_git_write};
use serde::Serialize;
use serde_json::Value;
use std::{
    io::Write,
    path::Path,
    process::{Command, Stdio},
};
use url::Url;

mod gitlab_read;
mod gitlab_actions;
mod pull_overview;
pub mod releases;
pub use pull_overview::{pull_overview, PullOverview};
mod gitlab_create;

#[derive(Debug, PartialEq, Eq, Clone, Copy, Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Provider {
    GitHub,
    Bitbucket,
    GitLab,
}

#[derive(Serialize)]
pub struct Repository {
    pub remote: String,
    pub provider: Provider,
    pub owner: String,
    pub name: String,
}

impl Repository {
    pub fn parse(remote: &str, raw: &str) -> Option<Self> {
        let value = raw.trim();
        let parsed = if value.contains("://") {
            Url::parse(value).ok()?
        } else {
            let (host, path) = value.split_once(':')?;
            Url::parse(&format!("ssh://{host}/{path}")).ok()?
        };
        if !matches!(parsed.scheme(), "https" | "http" | "ssh" | "git") {
            return None;
        }
        let provider = match parsed.host_str()? {
            "github.com" | "ssh.github.com" => Provider::GitHub,
            "bitbucket.org" | "ssh.bitbucket.org" | "altssh.bitbucket.org" => Provider::Bitbucket,
            "gitlab.com" => Provider::GitLab,
            _ => return None,
        };
        let (owner, name) = parsed.path().trim_matches('/').rsplit_once('/')?;
        let name = name.strip_suffix(".git").unwrap_or(name);
        let valid = |part: &str| {
            !part.is_empty()
                && part != "."
                && part != ".."
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
        };
        if (provider != Provider::GitLab && owner.contains('/'))
            || !owner.split('/').all(valid)
            || !valid(name)
        {
            return None;
        }
        Some(Self {
            remote: remote.into(),
            provider,
            owner: owner.into(),
            name: name.into(),
        })
    }

    fn api(&self, suffix: &[&str], query: &[(&str, &str)]) -> Url {
        let prefix = match self.provider {
            Provider::GitHub => "https://api.github.com/repos",
            Provider::Bitbucket => "https://api.bitbucket.org/2.0/repositories",
            Provider::GitLab => "https://gitlab.com/api/v4/projects",
        };
        let mut url = Url::parse(prefix).expect("valid API base");
        let mut segments = url.path_segments_mut().expect("hierarchical URL");
        if self.provider == Provider::GitLab {
            segments.push(&format!("{}/{}", self.owner, self.name));
        } else {
            segments.extend([self.owner.as_str(), self.name.as_str()]);
        }
        segments.extend(suffix.iter().copied());
        drop(segments);
        if !query.is_empty() {
            url.query_pairs_mut().extend_pairs(query.iter().copied());
        }
        url
    }

    fn request(
        &self,
        method: &str,
        suffix: &[&str],
        query: &[(&str, &str)],
        logs: bool,
    ) -> Result<String, String> {
        self.request_with_accept(method, suffix, query, logs, "application/json")
    }

    fn request_with_accept(
        &self,
        method: &str,
        suffix: &[&str],
        query: &[(&str, &str)],
        redirects: bool,
        accept: &str,
    ) -> Result<String, String> {
        let url = self.api(suffix, query);
        self.request_url(method, &url, redirects, accept, None)
    }

    fn request_url(
        &self,
        method: &str,
        url: &Url,
        redirects: bool,
        accept: &str,
        payload: Option<&Value>,
    ) -> Result<String, String> {
        self.request_url_with_headers(method, url, redirects, accept, payload, None)
    }

    fn request_url_with_headers(
        &self,
        method: &str,
        url: &Url,
        redirects: bool,
        accept: &str,
        payload: Option<&Value>,
        headers: Option<&Path>,
    ) -> Result<String, String> {
        let mut command = Command::new("curl");
        let error_body = method != "GET" || payload.is_some() || self.provider == Provider::GitLab;
        command.args([
            "--disable",
            "--silent",
            "--show-error",
            if error_body {
                "--fail-with-body"
            } else {
                "--fail"
            },
            "--max-time",
            "20",
            "--max-filesize",
            "4194304",
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "--header",
            &format!("Accept: {accept}"),
        ]);
        if let Some(headers) = headers {
            command.arg("--dump-header").arg(headers);
        }
        let body = if let Some(payload) = payload {
            let mut file = tempfile::NamedTempFile::new().map_err(|error| error.to_string())?;
            serde_json::to_writer(&mut file, payload).map_err(|error| error.to_string())?;
            command.args([
                "--request",
                method,
                "--header",
                "Content-Type: application/json",
                "--data-binary",
            ]);
            let mut argument = std::ffi::OsString::from("@");
            argument.push(file.path());
            command.arg(argument);
            Some(file)
        } else {
            if method == "POST" {
                command.args(["--request", "POST", "--data", ""]);
            } else if method != "GET" {
                command.args(["--request", method]);
            }
            None
        };
        if redirects {
            command.args(["--location", "--max-redirs", "3"]);
        }
        if self.provider == Provider::GitHub {
            command.args(["--header", "X-GitHub-Api-Version: 2022-11-28"]);
        }
        let auth = crate::accounts::resolve(self.provider);
        if (method != "GET" || payload.is_some()) && auth.is_none() {
            return Err("Serve un account con permessi di scrittura: collegalo in Impostazioni → Account.".into());
        }
        if self.provider == Provider::Bitbucket && auth.is_none() {
            return Err("Collega l’account Bitbucket in Impostazioni → Account.".into());
        }
        if auth.is_some() {
            command.args(["--config", "-"]);
        }
        let mut child = command
            .arg(url.as_str())
            .stdin(if auth.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| format!("Impossibile avviare curl: {error}"))?;
        if let Some(credential) = auth {
            let mut stdin = child
                .stdin
                .take()
                .ok_or("Configurazione HTTP non disponibile.")?;
            if let Err(error) = writeln!(stdin, "{}", credential.curl_config()) {
                drop(stdin);
                let _ = child.wait();
                return Err(error.to_string());
            }
        }
        let output = child.wait_with_output().map_err(|e| e.to_string())?;
        drop(body);
        if !output.status.success() {
            if error_body
                && let Ok(data) = serde_json::from_slice::<Value>(&output.stdout)
            {
                let message = provider_error_message(&data);
                if !message.is_empty() {
                    return Err(message.chars().take(500).collect());
                }
            }
            let reason = String::from_utf8_lossy(&output.stderr);
            return Err(format!(
                "Risposta del provider non disponibile. {}",
                reason.trim()
            ));
        }
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }

    fn json(&self, suffix: &[&str], query: &[(&str, &str)]) -> Result<Value, String> {
        self.json_url(&self.api(suffix, query))
    }

    fn json_url(&self, url: &Url) -> Result<Value, String> {
        serde_json::from_str(&self.request_url("GET", url, false, "application/json", None)?)
            .map_err(|_| "Risposta del provider non valida.".into())
    }

    fn collection_cursor(&self, endpoint: &[&str], value: &str) -> Result<Url, String> {
        let invalid = "Pagina successiva del provider non valida.";
        let next = Url::parse(value).map_err(|_| invalid)?;
        let expected = self.api(endpoint, &[]);
        if next.origin() != expected.origin()
            || next.path() != expected.path()
            || !next.username().is_empty()
            || next.password().is_some()
            || next.fragment().is_some()
        {
            return Err(invalid.into());
        }
        Ok(next)
    }
}

fn provider_error_message(data: &Value) -> String {
    let detail = data["errors"].as_array().and_then(|errors| {
        errors.iter().find_map(|error| {
            error
                .as_str()
                .or_else(|| error["message"].as_str())
                .filter(|message| !message.trim().is_empty())
        })
    });
    if let Some(detail) = detail {
        return detail.to_owned();
    }
    let message = status(data, &["/error/message", "/message"]);
    if !message.is_empty() {
        return message;
    }
    data["message"].as_object().and_then(|fields| {
        fields.iter().find_map(|(name, reasons)| {
            let reason = reasons.as_str().or_else(|| {
                reasons.as_array()?.iter().find_map(Value::as_str)
            })?;
            Some(format!("{name}: {reason}"))
        })
    }).unwrap_or_default()
}

/// Registered projects that were never cloned have this prefix followed by the repository's https URL.
pub const REMOTE_PREFIX: &str = "remote:";

/// The repository of a project registered without a clone; `None` for a folder.
pub fn remote_project(path: &Path) -> Option<Repository> {
    let url = path.to_str()?.strip_prefix(REMOTE_PREFIX)?;
    if !url.starts_with("https://") {
        return None;
    }
    Repository::parse("origin", url)
}

/// The path that registers `url` without cloning it, in one canonical form, and its repository.
pub fn remote_path(url: &str) -> Option<(std::path::PathBuf, Repository)> {
    if !url.trim().starts_with("https://") {
        return None;
    }
    let repo = Repository::parse("origin", url)?;
    let path = format!("{REMOTE_PREFIX}https://{}", pipeline_target(&repo));
    Some((path.into(), repo))
}

/// The address to clone `repo` with, over SSH or HTTPS.
pub fn clone_url(repo: &Repository, ssh: bool) -> String {
    let target = pipeline_target(repo);
    let (host, path) = target.split_once('/').expect("host and path");
    if ssh { format!("git@{host}:{path}.git") } else { format!("https://{target}.git") }
}

/// Whether `name` is a valid branch name. Runs outside any repository, so it also serves remote projects.
fn valid_branch(name: &str) -> bool {
    !name.starts_with('-')
        && Command::new("git")
            .args(["check-ref-format", &format!("refs/heads/{name}")])
            .stdin(Stdio::null())
            .output()
            .is_ok_and(|output| output.status.success())
}

pub fn remotes(path: &Path) -> Result<Vec<Repository>, String> {
    if let Some(repo) = remote_project(path) {
        return Ok(vec![repo]);
    }
    let names = run_git(path, &["remote"])?;
    Ok(names
        .lines()
        .filter_map(|name| {
            let url = run_git(path, &["remote", "get-url", "--", name]).ok()?;
            Repository::parse(name, &url)
        })
        .collect())
}

pub fn repository(path: &Path, name: &str) -> Result<Repository, String> {
    if let Some(repo) = remote_project(path) {
        return Ok(repo);
    }
    run_git(path, &["remote", "get-url", "--", name])
        .ok()
        .and_then(|url| Repository::parse(name, &url))
        .ok_or("Remoto GitHub, Bitbucket Cloud o GitLab.com non disponibile.".into())
}

#[derive(Serialize, Default)]
pub struct Item {
    pub id: String,
    pub name: String,
    pub status: String,
    pub commit: String,
    pub branch: String,
    pub target_branch: String,
    pub web_url: Option<String>,
    /// Number shown to people (run number, pipeline id, build number).
    pub number: String,
    pub author: String,
    /// What started the run: push, schedule, merge request…
    pub event: String,
    /// Stage of a job, when the provider groups jobs in stages.
    pub stage: String,
    pub created_at: String,
    pub started_at: String,
    pub finished_at: String,
}

fn string(row: &Value, key: &str) -> String {
    row.pointer(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}
fn number(row: &Value, key: &str) -> String {
    row.pointer(key)
        .and_then(Value::as_u64)
        .map(|number| number.to_string())
        .unwrap_or_default()
}
fn status(row: &Value, values: &[&str]) -> String {
    values
        .iter()
        .map(|key| string(row, key))
        .find(|value| !value.is_empty())
        .unwrap_or_default()
}
fn items(value: &Value, key: &str, map: impl Fn(&Value) -> Item) -> Result<Vec<Item>, String> {
    let rows = if key.is_empty() {
        value.as_array()
    } else {
        value.get(key).and_then(Value::as_array)
    }
    .ok_or("Elenco del provider non disponibile.")?;
    Ok(rows
        .iter()
        .map(map)
        .filter(|row| !row.id.is_empty())
        .collect())
}
fn web(row: &Value, key: &str) -> Option<String> {
    let value = string(row, key);
    let parsed = Url::parse(&value).ok()?;
    (parsed.scheme() == "https"
        && matches!(
            parsed.host_str(),
            Some("github.com" | "bitbucket.org" | "gitlab.com")
        ))
    .then_some(value)
}

pub fn runs(repo: &Repository, commit: Option<&str>) -> Result<Vec<Item>, String> {
    if let Some(sha) = commit {
        crate::history::check_sha(sha)?;
    }
    match repo.provider {
        Provider::GitHub => {
            let mut query = vec![("per_page", "30")];
            if let Some(sha) = commit {
                query.push(("head_sha", sha));
            }
            items(
                &repo.json(&["actions", "runs"], &query)?,
                "workflow_runs",
                |row| Item {
                    id: number(row, "/id"),
                    name: string(row, "/name"),
                    status: status(row, &["/conclusion", "/status"]),
                    commit: string(row, "/head_sha"),
                    branch: string(row, "/head_branch"),
                    web_url: web(row, "/html_url"),
                    number: number(row, "/run_number"),
                    author: string(row, "/actor/login"),
                    event: string(row, "/event"),
                    created_at: string(row, "/created_at"),
                    started_at: string(row, "/run_started_at"),
                    finished_at: string(row, "/updated_at"),
                    ..Default::default()
                },
            )
        }
        Provider::GitLab => {
            let mut query = vec![("per_page", "30")];
            if let Some(sha) = commit {
                query.push(("sha", sha));
            }
            items(&repo.json(&["pipelines"], &query)?, "", |row| {
                let id = number(row, "/id");
                Item {
                    name: format!("Pipeline #{id}"),
                    number: id.clone(),
                    id,
                    status: string(row, "/status"),
                    commit: string(row, "/sha"),
                    branch: string(row, "/ref"),
                    web_url: web(row, "/web_url"),
                    event: string(row, "/source"),
                    created_at: string(row, "/created_at"),
                    finished_at: string(row, "/updated_at"),
                    ..Default::default()
                }
            })
        }
        Provider::Bitbucket => {
            let mut query = vec![("pagelen", "30"), ("sort", "-created_on")];
            if let Some(sha) = commit {
                query.push(("target.commit.hash", sha));
            }
            let rows = items(&repo.json(&["pipelines"], &query)?, "values", |row| {
                let build = number(row, "/build_number");
                Item {
                    id: string(row, "/uuid"),
                    name: format!("Pipeline #{build}"),
                    status: status(row, &["/state/result/name", "/state/name"]),
                    commit: string(row, "/target/commit/hash"),
                    branch: string(row, "/target/ref_name"),
                    web_url: (!build.is_empty()).then(|| {
                        format!(
                            "https://bitbucket.org/{}/{}/pipelines/results/{build}",
                            repo.owner, repo.name
                        )
                    }),
                    number: build.clone(),
                    author: string(row, "/creator/display_name"),
                    event: string(row, "/trigger/name"),
                    created_at: string(row, "/created_on"),
                    finished_at: string(row, "/completed_on"),
                    ..Default::default()
                }
            })?;
            Ok(rows
                .into_iter()
                .filter(|item| commit.is_none_or(|sha| item.commit == sha))
                .collect())
        }
    }
}

pub fn pull_requests(repo: &Repository) -> Result<Vec<Item>, String> {
    if repo.provider == Provider::GitLab {
        return items(
            &repo.json(
                &["merge_requests"],
                &[("state", "opened"), ("per_page", "30")],
            )?,
            "",
            |row| Item {
                id: number(row, "/iid"),
                name: string(row, "/title"),
                status: if row["draft"] == true { "draft".into() } else { string(row, "/state") },
                commit: string(row, "/sha"),
                branch: string(row, "/source_branch"),
                target_branch: string(row, "/target_branch"),
                author: status(row, &["/author/name", "/author/username"]),
                created_at: string(row, "/created_at"),
                web_url: web(row, "/web_url"),
                ..Default::default()
            },
        );
    }
    let (endpoint, values, query) = match repo.provider {
        Provider::GitHub => ("pulls", "", vec![("state", "open"), ("per_page", "30")]),
        Provider::GitLab => unreachable!(),
        Provider::Bitbucket => (
            "pullrequests",
            "values",
            vec![("state", "OPEN"), ("pagelen", "30")],
        ),
    };
    let data = repo.json(&[endpoint], &query)?;
    let map = |row: &Value| {
        let github = repo.provider == Provider::GitHub;
        Item {
            id: number(row, if github { "/number" } else { "/id" }),
            name: string(row, "/title"),
            status: string(row, "/state"),
            commit: string(
                row,
                if github {
                    "/head/sha"
                } else {
                    "/source/commit/hash"
                },
            ),
            branch: string(
                row,
                if github {
                    "/head/ref"
                } else {
                    "/source/branch/name"
                },
            ),
            target_branch: string(
                row,
                if github {
                    "/base/ref"
                } else {
                    "/destination/branch/name"
                },
            ),
            author: string(
                row,
                if github {
                    "/user/login"
                } else {
                    "/author/display_name"
                },
            ),
            web_url: web(
                row,
                if github {
                    "/html_url"
                } else {
                    "/links/html/href"
                },
            ),
            ..Default::default()
        }
    };
    if values.is_empty() {
        Ok(data
            .as_array()
            .ok_or("Elenco delle PR non disponibile.")?
            .iter()
            .map(map)
            .collect())
    } else {
        items(&data, values, map)
    }
}

#[derive(Serialize, Default)]
pub struct PullEntry {
    id: String,
    name: String,
    status: String,
    author: String,
    previous_path: String,
    additions: Option<u64>,
    deletions: Option<u64>,
    patch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    web_url: Option<String>,
}

#[derive(Serialize)]
pub struct PullPage {
    rows: Vec<PullEntry>,
    more: bool,
    next: Option<String>,
    warning: Option<String>,
}

fn pull_id(id: &str) -> Result<(), String> {
    (id.bytes().all(|byte| byte.is_ascii_digit()) && id.parse::<u64>().is_ok_and(|id| id > 0))
        .then_some(())
        .ok_or("Numero di pull request non valido.".into())
}

pub fn pull_details(
    repo: &Repository,
    id: &str,
    sha: &str,
    section: &str,
    page: u32,
    continuation: Option<&str>,
    commit: Option<&str>,
) -> Result<PullPage, String> {
    pull_id(id)?;
    if !(1..=100).contains(&page) {
        return Err("Pagina non valida.".into());
    }
    if let Some(sha) = commit {
        crate::history::check_sha(sha)?;
        if section != "files" {
            return Err("Il filtro commit è disponibile per i file.".into());
        }
    }
    let page_number = page.to_string();
    match repo.provider {
        Provider::GitHub => {
            let query = [("per_page", "30"), ("page", page_number.as_str())];
            if section == "checks" {
                crate::history::check_sha(sha)?;
                return github_pull_checks(repo, sha, &query, page);
            }
            if !matches!(section, "commits" | "files") {
                return Err("Sezione della pull request non valida.".into());
            }
            let data = if let Some(sha) = commit {
                repo.json(&["commits", sha], &query)
                    .or_else(|_| pull_source(repo, id)?.json(&["commits", sha], &query))?
            } else {
                repo.json(&["pulls", id, section], &query)?
            };
            let rows = if commit.is_some() {
                data.get("files").and_then(Value::as_array)
            } else {
                data.as_array()
            }
            .ok_or("Risposta della pull request non valida.")?;
            Ok(PullPage {
                rows: rows
                    .iter()
                    .map(|row| github_pull_entry(section, row))
                    .collect(),
                more: rows.len() == 30,
                next: None,
                warning: None,
            })
        }
        Provider::Bitbucket => {
            let endpoint = match section {
                "commits" => "commits",
                "files" => "diffstat",
                "checks" => "statuses",
                _ => return Err("Sezione della pull request non valida.".into()),
            };
            let source = commit.map(|_| pull_source(repo, id)).transpose()?;
            let repo = source.as_ref().unwrap_or(repo);
            let route = match commit {
                Some(sha) => vec!["diffstat", sha],
                None => vec!["pullrequests", id, endpoint],
            };
            let body = if let Some(continuation) = continuation {
                let url = bitbucket_pull_next(repo, id, endpoint, continuation)?;
                repo.request_url("GET", &url, section == "files", "application/json", None)?
            } else {
                repo.request_with_accept(
                    "GET",
                    &route,
                    &[("pagelen", "30")],
                    section == "files",
                    "application/json",
                )?
            };
            let data: Value = serde_json::from_str(&body)
                .map_err(|_| "Risposta della pull request non valida.")?;
            let rows = data
                .get("values")
                .and_then(Value::as_array)
                .ok_or("Elenco della pull request non disponibile.")?;
            let next = data
                .get("next")
                .and_then(Value::as_str)
                .filter(|value| bitbucket_pull_next(repo, id, endpoint, value).is_ok())
                .map(str::to_owned);
            Ok(PullPage {
                rows: rows
                    .iter()
                    .map(|row| bitbucket_pull_entry(section, row))
                    .collect(),
                more: next.is_some(),
                next,
                warning: None,
            })
        }
        Provider::GitLab => gitlab_read::pull_details(repo, id, section, page, commit),
    }
}

fn github_pull_checks(
    repo: &Repository,
    sha: &str,
    query: &[(&str, &str)],
    page: u32,
) -> Result<PullPage, String> {
    let checks = repo.json(&["commits", sha, "check-runs"], query);
    let statuses = repo.json(&["commits", sha, "status"], query);
    if checks.is_err() && statuses.is_err() {
        return Err(checks.unwrap_err());
    }
    let warning = (checks.is_err() || statuses.is_err())
        .then(|| "Alcuni check non sono accessibili con le credenziali correnti.".to_owned());
    let mut rows = Vec::new();
    let mut more = false;
    for (result, key) in [(checks, "check_runs"), (statuses, "statuses")] {
        let Ok(data) = result else { continue };
        let entries = data
            .get(key)
            .and_then(Value::as_array)
            .ok_or("Elenco dei check non disponibile.")?;
        more |= data
            .pointer("/total_count")
            .and_then(Value::as_u64)
            .map_or(entries.len() == 30, |total| total > u64::from(page) * 30);
        rows.extend(entries.iter().map(|row| {
            if key == "check_runs" {
                github_pull_entry("checks", row)
            } else {
                PullEntry {
                    id: number(row, "/id"),
                    name: string(row, "/context"),
                    status: string(row, "/state"),
                    ..Default::default()
                }
            }
        }));
    }
    Ok(PullPage {
        rows,
        more,
        next: None,
        warning,
    })
}

fn bitbucket_pull_next(
    repo: &Repository,
    id: &str,
    endpoint: &str,
    value: &str,
) -> Result<Url, String> {
    let invalid = "Pagina successiva della pull request non valida.";
    let candidate = Url::parse(value).map_err(|_| invalid)?;
    let base = repo.api(&[], &[]);
    let prefix = format!("{}/", base.path());
    let suffix = candidate.path().strip_prefix(&prefix).ok_or(invalid)?;
    let original = format!("pullrequests/{id}/{endpoint}");
    let diffstat = suffix
        .strip_prefix("diffstat/")
        .is_some_and(|spec| !spec.is_empty() && !spec.contains('/'));
    if candidate.origin() != base.origin()
        || !candidate.username().is_empty()
        || candidate.password().is_some()
        || candidate.fragment().is_some()
        || (suffix != original && !(endpoint == "diffstat" && diffstat))
    {
        return Err(invalid.into());
    }
    Ok(candidate)
}

fn first_line(value: String) -> String {
    value.lines().next().unwrap_or("").to_owned()
}

fn github_pull_entry(section: &str, row: &Value) -> PullEntry {
    match section {
        "commits" => PullEntry {
            id: string(row, "/sha"),
            name: first_line(string(row, "/commit/message")),
            author: string(row, "/commit/author/name"),
            ..Default::default()
        },
        "files" => PullEntry {
            name: string(row, "/filename"),
            previous_path: string(row, "/previous_filename"),
            status: string(row, "/status"),
            additions: row.pointer("/additions").and_then(Value::as_u64),
            deletions: row.pointer("/deletions").and_then(Value::as_u64),
            patch: row
                .pointer("/patch")
                .and_then(Value::as_str)
                .map(str::to_owned),
            ..Default::default()
        },
        _ => PullEntry {
            id: number(row, "/id"),
            name: string(row, "/name"),
            status: status(row, &["/conclusion", "/status"]),
            author: string(row, "/app/name"),
            ..Default::default()
        },
    }
}

fn bitbucket_pull_entry(section: &str, row: &Value) -> PullEntry {
    match section {
        "commits" => PullEntry {
            id: string(row, "/hash"),
            name: first_line(string(row, "/message")),
            author: status(row, &["/author/user/display_name", "/author/raw"]),
            ..Default::default()
        },
        "files" => PullEntry {
            name: status(row, &["/new/path", "/old/path"]),
            previous_path: string(row, "/old/path"),
            status: string(row, "/status"),
            additions: row.pointer("/lines_added").and_then(Value::as_u64),
            deletions: row.pointer("/lines_removed").and_then(Value::as_u64),
            ..Default::default()
        },
        _ => PullEntry {
            id: string(row, "/key"),
            name: status(row, &["/name", "/key"]),
            status: string(row, "/state"),
            ..Default::default()
        },
    }
}

fn pull_source(repo: &Repository, id: &str) -> Result<Repository, String> {
    let (host, endpoint, key) = match repo.provider {
        Provider::GitHub => ("github.com", "pulls", "/head/repo/full_name"),
        Provider::Bitbucket => (
            "bitbucket.org",
            "pullrequests",
            "/source/repository/full_name",
        ),
        Provider::GitLab => return Err("Provider della pull request non disponibile.".into()),
    };
    let data = repo.json(&[endpoint, id], &[])?;
    let source = string(&data, key);
    Repository::parse(&repo.remote, &format!("https://{host}/{source}"))
        .ok_or("Repository sorgente della pull request non disponibile.".into())
}

pub fn pull_diff(repo: &Repository, id: &str, commit: Option<&str>) -> Result<String, String> {
    pull_id(id)?;
    if repo.provider == Provider::GitLab && commit.is_none() {
        return repo.request_with_accept(
            "GET",
            &["merge_requests", id, "raw_diffs"],
            &[],
            false,
            "text/plain",
        );
    }
    if repo.provider != Provider::Bitbucket {
        return Err("Il provider restituisce il diff insieme all’elenco dei file.".into());
    }
    if let Some(sha) = commit {
        crate::history::check_sha(sha)?;
        return pull_source(repo, id)?.request_with_accept(
            "GET",
            &["diff", sha],
            &[],
            false,
            "text/plain",
        );
    }
    repo.request_with_accept(
        "GET",
        &["pullrequests", id, "diff"],
        &[],
        true,
        "text/plain",
    )
}

#[derive(Serialize)]
pub struct PullDraft {
    provider: Provider,
    blocked: Option<String>,
    source: String,
    sha: String,
    published: bool,
    destination: String,
    branches: Vec<String>,
    title: String,
    repository: String,
}

/// `source` is the branch to open the pull request from (a remote-only branch works too);
/// without it the current branch is used.
pub fn prepare_pull(path: &Path, remote: &str, source: Option<&str>) -> Result<PullDraft, String> {
    let repo = repository(path, remote)?;
    pull_draft(path, remote, &repo, source)
}

fn pull_draft(
    path: &Path,
    remote: &str,
    repo: &Repository,
    source: Option<&str>,
) -> Result<PullDraft, String> {
    let source = match source {
        Some(name) => {
            if !valid_branch(name) {
                return Err("Nome del branch sorgente non valido.".into());
            }
            name.to_owned()
        }
        None => run_git(path, &["symbolic-ref", "--quiet", "--short", "HEAD"])
            .map_err(|_| "Apri un branch locale prima di creare una pull request.")?
            .trim()
            .to_owned(),
    };
    if repo.provider == Provider::GitLab {
        return gitlab_create::draft(path, repo, source);
    }
    let local = local_pull_tip(path, &source);
    let refs = run_git(
        path,
        &[
            "ls-remote",
            "--symref",
            "--",
            remote,
            "HEAD",
            "refs/heads/*",
        ],
    )?;
    let mut default = "";
    let mut branches = Vec::new();
    let mut remote_sha: Option<String> = None;
    for line in refs.lines() {
        let Some((value, reference)) = line.split_once('\t') else {
            continue;
        };
        if reference == "HEAD" {
            default = value.strip_prefix("ref: refs/heads/").unwrap_or(default);
        } else if let Some(branch) = reference.strip_prefix("refs/heads/") {
            if branch == source {
                remote_sha = Some(value.to_owned());
            } else {
                branches.push(branch.to_owned());
            }
        }
    }
    assemble_pull_draft(path, repo, source, local, remote_sha, branches, default)
}

fn local_pull_tip(path: &Path, branch: &str) -> Option<String> {
    run_git(path, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")])
        .ok()
        .map(|sha| sha.trim().to_owned())
}

fn assemble_pull_draft(
    path: &Path, repo: &Repository, source: String, local: Option<String>,
    remote_sha: Option<String>, branches: Vec<String>, default: &str,
) -> Result<PullDraft, String> {
    let destination = if branches.iter().any(|branch| branch == default) {
        default.to_owned()
    } else {
        branches.first().cloned().unwrap_or_default()
    };
    // The local branch wins when it exists (an unpushed commit asks for a push first);
    // a branch that only exists on the remote is used as it is on the server.
    let sha = local
        .or_else(|| remote_sha.clone())
        .ok_or("Il branch sorgente non esiste: crea almeno un commit sul branch.")?;
    let published = remote_sha.as_deref() == Some(sha.as_str());
    // The commit may not be downloaded yet for a branch seen only on the remote.
    let title = run_git(path, &["log", "-1", "--format=%s", &sha])
        .map(|title| title.trim().to_owned())
        .unwrap_or_else(|_| source.clone());
    Ok(PullDraft {
        provider: repo.provider,
        blocked: None,
        source,
        sha,
        published,
        destination,
        branches,
        title,
        repository: format!("{}/{}", repo.owner, repo.name),
    })
}

#[derive(serde::Deserialize)]
pub struct CreatePull {
    provider: Provider,
    source: String,
    sha: String,
    repository: String,
    destination: String,
    title: String,
    description: String,
}

pub fn create_pull(path: &Path, remote: &str, draft: CreatePull) -> Result<String, String> {
    let title = draft.title.trim();
    if title.is_empty() || title.chars().count() > 250 || draft.description.len() > 65_536 {
        return Err("Controlla titolo e descrizione della pull request.".into());
    }
    let repo = repository(path, remote)?;
    if repo.provider != draft.provider || draft.repository != format!("{}/{}", repo.owner, repo.name) {
        return Err("Il repository remoto è cambiato. Riapri il modulo.".into());
    }
    if repo.provider == Provider::GitLab {
        gitlab_create::verify(path, &repo, &draft)?;
    } else {
        let current = pull_draft(path, remote, &repo, Some(&draft.source))?;
        if current.source != draft.source || current.sha != draft.sha {
            return Err("Il branch sorgente è cambiato. Riapri il modulo per aggiornarlo.".into());
        }
        if !current.published {
            return Err("Invia il branch corrente al remoto selezionato prima di creare la pull request.".into());
        }
        if !current.branches.contains(&draft.destination) {
            return Err("Scegli un branch di destinazione presente sul remoto.".into());
        }
    }

    let observed = repository(path, remote)?;
    if observed.provider != repo.provider || observed.owner != repo.owner || observed.name != repo.name {
        return Err("Il repository remoto è cambiato. Riapri il modulo.".into());
    }
    let (endpoint, payload, id_key) = match repo.provider {
        Provider::GitHub => (
            "pulls",
            serde_json::json!({
                "title": title, "head": draft.source, "base": draft.destination, "body": draft.description,
            }),
            "/number",
        ),
        Provider::Bitbucket => (
            "pullrequests",
            serde_json::json!({
                "title": title, "description": draft.description,
                "source": { "branch": { "name": draft.source } },
                "destination": { "branch": { "name": draft.destination } },
            }),
            "/id",
        ),
        Provider::GitLab => (
            "merge_requests",
            gitlab_create::payload(&draft, title),
            "/iid",
        ),
    };
    let url = repo.api(&[endpoint], &[]);
    let response = repo.request_url("POST", &url, false, "application/json", Some(&payload))?;
    let result: Value = serde_json::from_str(&response)
        .map_err(|_| "Risposta di creazione non leggibile. Aggiorna l’elenco delle PR.")?;
    let id = number(&result, id_key);
    pull_id(&id)
        .map_err(|_| "Numero della PR assente nella risposta. Aggiorna l’elenco delle PR.")?;
    Ok(id)
}

#[derive(Serialize)]
pub struct PullComment {
    author: String,
    body: String,
    date: String,
    state: String,
}

#[derive(Serialize)]
pub struct PullDiscussion {
    comments: Vec<PullComment>,
    more: bool,
    next: Option<String>,
}

pub fn pull_discussion(
    repo: &Repository,
    id: &str,
    page: u32,
    continuation: Option<&str>,
) -> Result<PullDiscussion, String> {
    pull_id(id)?;
    if !(1..=100).contains(&page) {
        return Err("Pagina non valida.".into());
    }
    let page_text = page.to_string();
    let (data, github) = match repo.provider {
        Provider::GitHub => (
            repo.json(
                &["issues", id, "comments"],
                &[("per_page", "30"), ("page", &page_text)],
            )?,
            true,
        ),
        Provider::Bitbucket => {
            let data = if let Some(next) = continuation {
                let url = bitbucket_pull_next(repo, id, "comments", next)?;
                serde_json::from_str(&repo.request_url(
                    "GET",
                    &url,
                    false,
                    "application/json",
                    None,
                )?)
                .map_err(|_| "Risposta dei commenti non valida.")?
            } else {
                repo.json(&["pullrequests", id, "comments"], &[("pagelen", "30")])?
            };
            (data, false)
        }
        Provider::GitLab => return gitlab_actions::discussion(repo, id, page),
    };
    let entries = if github {
        data.as_array()
    } else {
        data.get("values").and_then(Value::as_array)
    }
    .ok_or("Elenco dei commenti non disponibile.")?;
    let next = (!github)
        .then(|| string(&data, "/next"))
        .filter(|value| bitbucket_pull_next(repo, id, "comments", value).is_ok());
    let mut comments: Vec<PullComment> = entries
        .iter()
        .filter(|row| row.get("deleted").and_then(Value::as_bool) != Some(true))
        .map(|row| PullComment {
            author: string(
                row,
                if github {
                    "/user/login"
                } else {
                    "/user/display_name"
                },
            ),
            body: string(row, if github { "/body" } else { "/content/raw" }),
            date: string(row, if github { "/created_at" } else { "/created_on" }),
            state: String::new(),
        })
        .collect();

    if github
        && page == 1
        && let Ok(reviews) = repo.json(&["pulls", id, "reviews"], &[("per_page", "30")])
        && let Some(reviews) = reviews.as_array()
    {
        comments.extend(
            reviews
                .iter()
                .filter(|row| string(row, "/state") != "PENDING")
                .map(|row| PullComment {
                    author: string(row, "/user/login"),
                    body: string(row, "/body"),
                    date: string(row, "/submitted_at"),
                    state: string(row, "/state"),
                }),
        );
        comments.sort_by(|first, second| first.date.cmp(&second.date));
    }
    Ok(PullDiscussion {
        comments,
        more: if github {
            entries.len() == 30
        } else {
            next.is_some()
        },
        next,
    })
}

#[derive(Serialize)]
pub struct MergeCheck {
    name: String,
    state: String,
    required: bool,
    blocking: bool,
}

#[derive(Serialize, Default)]
pub struct MergePreview {
    source: String,
    target: String,
    can_delete: bool,
    blockers: Vec<String>,
    warning: Option<String>,
    checks: Vec<MergeCheck>,
}

pub fn pull_merge_preview(
    path: &Path,
    remote: &str,
    id: &str,
    sha: &str,
    target: Option<&str>,
) -> Result<MergePreview, String> {
    pull_id(id)?;
    let repo = repository(path, remote)?;
    let endpoint = match repo.provider {
        Provider::GitHub => "pulls",
        Provider::Bitbucket => "pullrequests",
        Provider::GitLab => return gitlab_actions::merge_preview(&repo, id, sha, target),
    };
    let current = repo.json(&[endpoint, id], &[])?;
    if !review_head_matches(repo.provider, &current, sha, target) {
        return Err("La PR è cambiata. Aggiorna l’elenco e ricontrolla le modifiche.".into());
    }
    Ok(merge_preview(path, &repo, id, sha, &current))
}

fn deletable_source(path: &Path, repo: &Repository, current: &Value) -> Option<String> {
    let (source_ref, source_repo, target_ref, default) = match repo.provider {
        Provider::GitHub => (
            "/head/ref",
            "/head/repo/full_name",
            "/base/ref",
            "/base/repo/default_branch",
        ),
        Provider::Bitbucket => (
            "/source/branch/name",
            "/source/repository/full_name",
            "/destination/branch/name",
            "/destination/repository/mainbranch/name",
        ),
        Provider::GitLab => return None,
    };
    let source = string(current, source_ref);
    let same_repo =
        string(current, source_repo).eq_ignore_ascii_case(&format!("{}/{}", repo.owner, repo.name));
    if source.is_empty() || !same_repo || source == string(current, target_ref) {
        return None;
    }
    let mut default_branch = string(current, default);
    if default_branch.is_empty() {
        let metadata = repo.json(&[], &[]).ok()?;
        default_branch = status(&metadata, &["/default_branch", "/mainbranch/name"]);
    }
    if default_branch.is_empty() || source == default_branch {
        return None;
    }
    if !valid_branch(&source) {
        return None;
    }
    // Without a clone the branch is deleted through the API, so there is no push URL to check.
    if repo.provider == Provider::GitHub && remote_project(path).is_none() {
        let urls = run_git(
            path,
            &["remote", "get-url", "--push", "--all", "--", &repo.remote],
        )
        .ok()?;
        let mut lines = urls.lines();
        let push = Repository::parse(&repo.remote, lines.next()?)?;
        if lines.next().is_some()
            || push.provider != repo.provider
            || !push.owner.eq_ignore_ascii_case(&repo.owner)
            || !push.name.eq_ignore_ascii_case(&repo.name)
        {
            return None;
        }
    }
    Some(source)
}

fn merge_preview(
    path: &Path,
    repo: &Repository,
    id: &str,
    sha: &str,
    current: &Value,
) -> MergePreview {
    let github = repo.provider == Provider::GitHub;
    let mut result = MergePreview {
        source: string(
            current,
            if github {
                "/head/ref"
            } else {
                "/source/branch/name"
            },
        ),
        target: string(
            current,
            if github {
                "/base/ref"
            } else {
                "/destination/branch/name"
            },
        ),
        can_delete: deletable_source(path, repo, current).is_some(),
        ..Default::default()
    };
    if current["draft"] == true {
        result
            .blockers
            .push("La pull request è ancora in bozza.".into());
    }

    let checks = if github {
        github_merge_checks(repo, id, sha, &mut result)
    } else {
        bitbucket_merge_checks(repo, id, &mut result)
    };
    if checks.is_err() {
        result.warning = Some(
            "Verifica dei check incompleta. Il provider applicherà le regole del branch al merge."
                .into(),
        );
        if github && current["mergeable"] == false {
            result
                .blockers
                .push("GitHub segnala che la PR non è unibile.".into());
        } else if github
            && matches!(
                string(current, "/mergeable_state").as_str(),
                "blocked" | "behind" | "dirty"
            )
        {
            result
                .blockers
                .push("GitHub segnala un blocco sul branch di destinazione.".into());
        }
    }
    result
}

fn github_merge_checks(
    repo: &Repository,
    id: &str,
    sha: &str,
    result: &mut MergePreview,
) -> Result<(), String> {
    let number = id.parse::<i32>().map_err(|error| error.to_string())?;
    let payload = serde_json::json!({
        "query": "query($owner: String!, $repo: String!, $number: Int!) { repository(owner: $owner, name: $repo) { pullRequest(number: $number) { mergeStateStatus commits(last: 1) { nodes { commit { oid statusCheckRollup { contexts(first: 100) { pageInfo { hasNextPage } nodes { ... on CheckRun { name status conclusion isRequired(pullRequestNumber: $number) } ... on StatusContext { context state isRequired(pullRequestNumber: $number) } } } } } } } } } }",
        "variables": { "owner": repo.owner, "repo": repo.name, "number": number },
    });
    let url = Url::parse("https://api.github.com/graphql").expect("valid GraphQL URL");
    let body = repo.request_url("POST", &url, false, "application/json", Some(&payload))?;
    let data: Value = serde_json::from_str(&body).map_err(|error| error.to_string())?;
    let pr = data
        .pointer("/data/repository/pullRequest")
        .filter(|pr| pr.is_object())
        .ok_or("Check GitHub non disponibili.")?;
    let commit = pr
        .pointer("/commits/nodes/0/commit")
        .ok_or("Commit GitHub non disponibile.")?;
    if string(commit, "/oid") != sha {
        result
            .blockers
            .push("Il commit sorgente è cambiato. Aggiorna la PR prima del merge.".into());
        return Ok(());
    }
    if data["errors"].is_array()
        || commit.pointer("/statusCheckRollup/contexts/pageInfo/hasNextPage")
            == Some(&Value::Bool(true))
    {
        result.warning = Some("GitHub ha restituito un elenco parziale dei check.".into());
    }
    if let Some(nodes) = commit
        .pointer("/statusCheckRollup/contexts/nodes")
        .and_then(Value::as_array)
    {
        result.checks = nodes
            .iter()
            .filter_map(|row| {
                let name = status(row, &["/name", "/context"]);
                let state = status(row, &["/conclusion", "/state", "/status"]);
                let required = row.get("isRequired").and_then(Value::as_bool)?;
                let blocking =
                    required && !matches!(state.as_str(), "SUCCESS" | "NEUTRAL" | "SKIPPED");
                (!name.is_empty()).then_some(MergeCheck {
                    name,
                    state,
                    required,
                    blocking,
                })
            })
            .collect();
    }
    let merge_state = string(pr, "/mergeStateStatus");
    if !result.checks.iter().any(|check| check.blocking) {
        let reason = match merge_state.as_str() {
            "BLOCKED" => Some(
                "Le regole del branch bloccano il merge. Potrebbero mancare check o approvazioni.",
            ),
            "BEHIND" => Some("Aggiorna il branch sorgente rispetto alla destinazione."),
            "DIRTY" => Some("La pull request contiene conflitti di merge."),
            "DRAFT" if result.blockers.is_empty() => Some("La pull request è ancora in bozza."),
            _ => None,
        };
        if let Some(reason) = reason {
            result.blockers.push(reason.into());
        }
    }
    if merge_state == "UNKNOWN" {
        result.warning = Some("GitHub sta ancora calcolando l’idoneità al merge.".into());
    }
    Ok(())
}

fn bitbucket_merge_checks(
    repo: &Repository,
    id: &str,
    result: &mut MergePreview,
) -> Result<(), String> {
    let data = repo.json(&["pullrequests", id, "mergeability", "checks"], &[])?;
    let rows = data
        .get("values")
        .and_then(Value::as_array)
        .ok_or("Check Bitbucket non disponibili.")?;
    result.checks = rows
        .iter()
        .map(|row| {
            let name = status(row, &["/name", "/key", "/type"]).replace('_', " ");
            let state = string(row, "/status");
            let required = row["required"] == true;
            let blocking = row["blocking"] == true && state != "PASSED";
            MergeCheck {
                name,
                state,
                required,
                blocking,
            }
        })
        .collect();
    if data.get("next").and_then(Value::as_str).is_some() {
        result.warning = Some("Bitbucket ha restituito un elenco parziale dei check.".into());
    }
    Ok(())
}

#[derive(Serialize)]
pub struct ReviewOutcome {
    message: String,
    merged: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    comment_pending: Option<bool>,
}

#[derive(serde::Deserialize)]
pub struct PullReview {
    sha: String,
    action: String,
    body: String,
    strategy: String,
    target: Option<String>,
    #[serde(default)]
    delete_source: bool,
}

pub fn review_pull(
    path: &Path,
    repo: &Repository,
    id: &str,
    review: PullReview,
) -> Result<ReviewOutcome, String> {
    let action = review.action.as_str();
    let sha = review.sha.as_str();
    let body = review.body.as_str();
    let strategy = review.strategy.as_str();
    pull_id(id)?;
    let body = body.trim();
    if body.len() > 65_536 {
        return Err("Il commento è troppo lungo.".into());
    }
    let endpoint = match repo.provider {
        Provider::GitHub => "pulls",
        Provider::Bitbucket => "pullrequests",
        Provider::GitLab => return gitlab_actions::review(repo, id, &review, body),
    };
    let mut delete_branch = None;
    if action != "comment" {
        if !matches!(action, "approve" | "request_changes" | "merge") {
            return Err("Azione di review non valida.".into());
        }
        let current = repo.json(&[endpoint, id], &[])?;
        if !review_head_matches(repo.provider, &current, sha, review.target.as_deref()) {
            return Err("La PR è cambiata. Aggiorna l’elenco e ricontrolla le modifiche.".into());
        }
        if repo.provider == Provider::GitHub && action == "approve" {
            let url = Url::parse("https://api.github.com/user").expect("valid GitHub user URL");
            let viewer = repo
                .request_url("GET", &url, false, "application/json", None)
                .ok()
                .and_then(|response| serde_json::from_str::<Value>(&response).ok());
            if viewer.as_ref().is_some_and(|viewer| github_viewer_is_author(viewer, &current)) {
                return Err("GitHub richiede un altro account per approvare una pull request che hai aperto tu.".into());
            }
        }
        if action == "merge" {
            let preview = merge_preview(path, repo, id, sha, &current);
            if let Some(reason) = preview.blockers.first() {
                return Err(reason.clone());
            }
            if let Some(check) = preview.checks.iter().find(|check| check.blocking) {
                return Err(format!(
                    "Merge bloccato dal check «{}» ({})",
                    check.name, check.state
                ));
            }
            if review.delete_source {
                if !preview.can_delete {
                    return Err("Il branch sorgente non può essere eliminato da questa PR.".into());
                }
                delete_branch = Some(preview.source);
            }
        }
    }
    let (method, route, payload) = match (repo.provider, action) {
        (Provider::GitHub, "comment") if !body.is_empty() => (
            "POST",
            vec!["issues", id, "comments"],
            serde_json::json!({ "body": body }),
        ),
        (Provider::Bitbucket, "comment") if !body.is_empty() => (
            "POST",
            vec![endpoint, id, "comments"],
            serde_json::json!({ "content": { "raw": body } }),
        ),
        (Provider::GitHub, "approve" | "request_changes")
            if action == "approve" || !body.is_empty() =>
        {
            (
                "POST",
                vec![endpoint, id, "reviews"],
                serde_json::json!({
                    "commit_id": sha, "event": if action == "approve" { "APPROVE" } else { "REQUEST_CHANGES" }, "body": body,
                }),
            )
        }
        (Provider::Bitbucket, "approve" | "request_changes") => (
            "POST",
            vec![
                endpoint,
                id,
                if action == "approve" {
                    "approve"
                } else {
                    "request-changes"
                },
            ],
            serde_json::json!({}),
        ),
        (Provider::GitHub, "merge") if matches!(strategy, "merge" | "squash" | "rebase") => (
            "PUT",
            vec![endpoint, id, "merge"],
            serde_json::json!({ "sha": sha, "merge_method": strategy }),
        ),
        (Provider::Bitbucket, "merge")
            if matches!(strategy, "" | "merge_commit" | "squash" | "fast_forward") =>
        {
            let mut payload = serde_json::json!({ "close_source_branch": delete_branch.is_some() });
            if !strategy.is_empty() {
                payload["merge_strategy"] = serde_json::json!(strategy);
            }
            ("POST", vec![endpoint, id, "merge"], payload)
        }
        _ => return Err("Controlla il testo o il metodo di merge selezionato.".into()),
    };
    let body = repo.request_url(
        method,
        &repo.api(&route, &[]),
        false,
        "application/json",
        Some(&payload),
    )?;
    let (message, merged) = if action == "merge" {
        let response: Value = serde_json::from_str(&body)
            .map_err(|_| "Risposta del merge non leggibile. Aggiorna la PR prima di riprovare.")?;
        if repo.provider == Provider::GitHub && response["merged"] != true {
            let message = status(&response, &["/message"]);
            return Err(if message.is_empty() {
                "Merge non confermato da GitHub.".into()
            } else {
                message
            });
        }
        let merged = response["merged"] == true || string(&response, "/state") == "MERGED";
        (
            if merged {
                "Merge completato."
            } else {
                "Merge richiesto. Controlla l’esito sul provider."
            },
            merged,
        )
    } else {
        (
            match action {
                "approve" => "Approvazione inviata.",
                "request_changes" => "Richiesta di modifiche inviata.",
                _ => "Commento pubblicato.",
            },
            false,
        )
    };
    let mut message = message.to_owned();
    if let Some(branch) = delete_branch {
        if repo.provider == Provider::GitHub && merged {
            let deleted = if remote_project(path).is_some() {
                delete_merged_branch_api(repo, &branch, sha)
            } else {
                delete_merged_branch(path, &repo.remote, &branch, sha)
            };
            if deleted {
                message.push_str(" Branch remoto eliminato.");
            } else if remote_project(path).is_some() {
                message.push_str(" GitHub non ha eliminato il branch: forse ha ricevuto nuovi commit. Verifica sul provider.");
            } else {
                message.push_str(" Git non ha confermato l’eliminazione del branch remoto. Verifica sul provider.");
            }
        } else if repo.provider == Provider::Bitbucket {
            message.push_str(" Eliminazione del branch richiesta a Bitbucket.");
        }
    }
    Ok(ReviewOutcome {
        message,
        merged,
        comment_pending: None,
    })
}

/// API route of a branch reference: `ref` reads it, `refs` deletes it. Slashes in the name stay path separators.
fn branch_route<'a>(kind: &'a str, branch: &'a str) -> Vec<&'a str> {
    let mut route = vec!["git", kind, "heads"];
    route.extend(branch.split('/'));
    route
}

fn github_tip_matches(reference: &Value, expected: &str) -> bool {
    reference.is_object() && reference["object"]["sha"].as_str() == Some(expected)
}

/// Deletes a merged GitHub branch without a clone, only while its tip is still the merged commit.
/// Unlike a push with lease, a commit pushed between the check and the deletion is not detected.
fn delete_merged_branch_api(repo: &Repository, branch: &str, expected: &str) -> bool {
    if crate::history::check_sha(expected).is_err() {
        return false;
    }
    match repo.json(&branch_route("ref", branch), &[]) {
        Ok(reference) if github_tip_matches(&reference, expected) => {
            repo.request("DELETE", &branch_route("refs", branch), &[], false).is_ok()
        }
        _ => false,
    }
}

fn delete_merged_branch(path: &Path, remote: &str, branch: &str, expected: &str) -> bool {
    if crate::history::check_sha(expected).is_err() {
        return false;
    }
    let reference = format!("refs/heads/{branch}");
    let lease = format!("--force-with-lease={reference}:{expected}");
    let deletion = format!(":{reference}");
    run_git_write(
        path,
        &[
            "push",
            "--no-follow-tags",
            "--recurse-submodules=no",
            &lease,
            "--",
            remote,
            &deletion,
        ],
    )
    .is_ok()
        || run_git(path, &["ls-remote", "--refs", "--", remote, &reference])
            .is_ok_and(|output| output.trim().is_empty())
}

fn github_viewer_is_author(viewer: &Value, pull: &Value) -> bool {
    viewer["id"].as_u64().is_some_and(|id| pull["user"]["id"].as_u64() == Some(id))
}

fn review_head_matches(
    provider: Provider,
    current: &Value,
    sha: &str,
    target: Option<&str>,
) -> bool {
    let (head_field, target_field, open_state) = match provider {
        Provider::GitHub => ("/head/sha", "/base/ref", "open"),
        Provider::Bitbucket => ("/source/commit/hash", "/destination/branch/name", "open"),
        Provider::GitLab => ("/sha", "/target_branch", "opened"),
    };
    !sha.is_empty()
        && string(current, head_field) == sha
        && target.is_none_or(|target| string(current, target_field) == target)
        && string(current, "/state").eq_ignore_ascii_case(open_state)
}

fn validate_id(provider: Provider, id: &str) -> Result<(), String> {
    let valid = match provider {
        Provider::GitHub | Provider::GitLab => id.parse::<u64>().is_ok(),
        Provider::Bitbucket => id
            .strip_prefix('{')
            .and_then(|id| id.strip_suffix('}'))
            .is_some_and(|id| {
                id.len() == 36
                    && id
                        .bytes()
                        .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
            }),
    };
    if valid {
        Ok(())
    } else {
        Err("Identificatore della pipeline non valido.".into())
    }
}

pub fn jobs(repo: &Repository, run: &str) -> Result<Vec<Item>, String> {
    validate_id(repo.provider, run)?;
    match repo.provider {
        Provider::GitHub => items(
            &repo.json(&["actions", "runs", run, "jobs"], &[("per_page", "50")])?,
            "jobs",
            |row| Item {
                id: number(row, "/id"),
                name: string(row, "/name"),
                status: status(row, &["/conclusion", "/status"]),
                commit: string(row, "/head_sha"),
                branch: String::new(),
                web_url: web(row, "/html_url"),
                started_at: string(row, "/started_at"),
                finished_at: string(row, "/completed_at"),
                ..Default::default()
            },
        ),
        Provider::GitLab => items(&gitlab_jobs(repo, run)?, "", |row| Item {
            id: number(row, "/id"),
            name: string(row, "/name"),
            status: string(row, "/status"),
            commit: string(row, "/commit/id"),
            branch: string(row, "/ref"),
            web_url: web(row, "/web_url"),
            stage: string(row, "/stage"),
            started_at: string(row, "/started_at"),
            finished_at: string(row, "/finished_at"),
            ..Default::default()
        }),
        Provider::Bitbucket => items(
            &repo.json(&["pipelines", run, "steps"], &[("pagelen", "50")])?,
            "values",
            |row| Item {
                id: string(row, "/uuid"),
                name: string(row, "/name"),
                status: status(row, &["/state/result/name", "/state/name"]),
                commit: String::new(),
                branch: String::new(),
                web_url: None,
                stage: string(row, "/name"),
                started_at: string(row, "/started_on"),
                finished_at: string(row, "/completed_on"),
                ..Default::default()
            },
        ),
    }
}

fn gitlab_jobs(repo: &Repository, run: &str) -> Result<Value, String> {
    repo.json(&["pipelines", run, "jobs"], &[("per_page", "50")])
}

pub fn logs(repo: &Repository, run: &str, job: &str) -> Result<String, String> {
    validate_id(repo.provider, run)?;
    validate_id(repo.provider, job)?;
    let suffix = match repo.provider {
        Provider::GitHub => vec!["actions", "jobs", job, "logs"],
        Provider::GitLab => vec!["jobs", job, "trace"],
        Provider::Bitbucket => vec!["pipelines", run, "steps", job, "log"],
    };
    repo.request("GET", &suffix, &[], true)
}

pub fn artifacts(repo: &Repository, run: &str) -> Result<Vec<Item>, String> {
    validate_id(repo.provider, run)?;
    if repo.provider == Provider::GitLab {
        let data = gitlab_jobs(repo, run)?;
        return Ok(items(&data, "", |row| {
            let id = number(row, "/id");
            let name = string(row, "/artifacts_file/filename");
            let link = (!name.is_empty()).then(|| {
                format!(
                    "https://gitlab.com/{}/{}/-/jobs/{id}/artifacts/download",
                    repo.owner, repo.name
                )
            });
            Item {
                id,
                name,
                status: String::new(),
                commit: string(row, "/commit/id"),
                branch: String::new(),
                web_url: link,
                ..Default::default()
            }
        })?
        .into_iter()
        .filter(|row| !row.name.is_empty())
        .collect());
    }
    if repo.provider != Provider::GitHub {
        return Ok(Vec::new());
    }
    items(
        &repo.json(
            &["actions", "runs", run, "artifacts"],
            &[("per_page", "50")],
        )?,
        "artifacts",
        |row| {
            let id = number(row, "/id");
            let web_url = Some(format!(
                "https://github.com/{}/{}/actions/runs/{run}/artifacts/{id}",
                repo.owner, repo.name
            ));
            Item {
                id,
                name: string(row, "/name"),
                status: if row["expired"].as_bool() == Some(true) {
                    "Scaduto".into()
                } else {
                    "Disponibile".into()
                },
                commit: string(row, "/workflow_run/head_sha"),
                branch: String::new(),
                web_url,
                ..Default::default()
            }
        },
    )
}

#[derive(serde::Deserialize)]
pub struct PipelineStart {
    target: String,
    branch: String,
    workflow: String,
    parameters: serde_json::Map<String, Value>,
}

#[derive(Serialize)]
pub struct PipelineBranches {
    target: String,
    branches: Vec<String>,
}

fn pipeline_target(repo: &Repository) -> String {
    let host = match repo.provider {
        Provider::GitHub => "github.com",
        Provider::Bitbucket => "bitbucket.org",
        Provider::GitLab => "gitlab.com",
    };
    format!("{host}/{}/{}", repo.owner, repo.name)
}

pub fn pipeline_branches(path: &Path, remote: &str) -> Result<PipelineBranches, String> {
    let repo = repository(path, remote)?;
    let mut branches = Vec::new();
    if repo.provider == Provider::Bitbucket {
        let endpoint = ["refs", "branches"];
        let mut url = repo.api(&endpoint, &[("pagelen", "100")]);
        for _ in 0..100 {
            let data = repo.json_url(&url)?;
            let rows = data["values"].as_array().ok_or("Elenco dei branch non valido.")?;
            branches.extend(rows.iter().filter_map(|row| row["name"].as_str().map(str::to_owned)));
            let Some(next) = data["next"].as_str() else { break };
            url = repo.collection_cursor(&endpoint, next)?;
        }
    } else if repo.provider == Provider::GitLab {
        branches.extend(gitlab_create::branches(&repo)?.into_iter().map(|branch| branch.name));
    } else {
        let endpoint = &["branches"];
        for page in 1..=100 {
            let data = repo.json(endpoint, &[("per_page", "100"), ("page", &page.to_string())])?;
            let rows = data.as_array().ok_or("Elenco dei branch non valido.")?;
            branches.extend(rows.iter().filter_map(|row| row["name"].as_str().map(str::to_owned)));
            if rows.len() < 100 { break }
        }
    }
    branches.sort();
    branches.dedup();
    Ok(PipelineBranches { target: pipeline_target(&repo), branches })
}

pub fn start_pipeline(path: &Path, remote: &str, request: PipelineStart) -> Result<(), String> {
    let repo = repository(path, remote)?;
    if pipeline_target(&repo) != request.target {
        return Err("Il remoto è cambiato. Controlla la destinazione prima di avviare.".into());
    }
    if !valid_branch(&request.branch) {
        return Err("Branch non valido.".into());
    }
    if request.parameters.len() > 25
        || request.parameters.iter().any(|(key, value)| {
            key.is_empty() || key.len() > 100 || value.to_string().len() > 8192
                || !(value.is_string() || value.is_boolean() || value.is_number())
        })
    {
        return Err("I parametri devono avere un nome e un valore di testo, numerico o booleano.".into());
    }
    let workflow = request.workflow.trim();
    let (route, payload) = match repo.provider {
        Provider::GitHub => {
            if workflow.is_empty() || workflow.len() > 200 || matches!(workflow, "." | "..")
                || !workflow.bytes().all(|ch| ch.is_ascii_alphanumeric() || b"._-".contains(&ch))
            {
                return Err("Indica il nome del file YAML o l’ID del workflow GitHub.".into());
            }
            (
                vec!["actions", "workflows", workflow, "dispatches"],
                serde_json::json!({"ref": request.branch, "inputs": request.parameters}),
            )
        }
        Provider::Bitbucket => {
            let mut target = serde_json::json!({
                "type": "pipeline_ref_target", "ref_type": "branch", "ref_name": request.branch,
            });
            if !workflow.is_empty() {
                target["selector"] = serde_json::json!({"type": "custom", "pattern": workflow});
            }
            let variables: Vec<_> = request.parameters.iter().map(|(key, value)| {
                let value = value.as_str().map_or_else(|| value.to_string(), str::to_owned);
                serde_json::json!({"key": key, "value": value})
            }).collect();
            (vec!["pipelines", ""], serde_json::json!({"target": target, "variables": variables}))
        }
        Provider::GitLab => (
            vec!["pipeline"],
            serde_json::json!({"ref": request.branch, "inputs": request.parameters}),
        ),
    };
    let url = repo.api(&route, &[]);
    repo.request_url("POST", &url, false, "application/json", Some(&payload)).map(|_| ())
}

pub fn control_run(repo: &Repository, run: &str, action: &str) -> Result<(), String> {
    validate_id(repo.provider, run)?;
    let suffix = match (repo.provider, action) {
        (Provider::GitHub, "cancel") => vec!["actions", "runs", run, "cancel"],
        (Provider::GitHub, "retry") => vec!["actions", "runs", run, "rerun"],
        (Provider::GitHub, "retry_failed") => vec!["actions", "runs", run, "rerun-failed-jobs"],
        (Provider::Bitbucket, "cancel") => vec!["pipelines", run, "stopPipeline"],
        (Provider::GitLab, "cancel") => vec!["pipelines", run, "cancel"],
        (Provider::GitLab, "retry") => vec!["pipelines", run, "retry"],
        _ => return Err("Operazione non disponibile per questo provider.".into()),
    };
    repo.request("POST", &suffix, &[], false).map(|_| ()).map_err(|error| {
        if error.contains("403") || error.eq_ignore_ascii_case("forbidden")
            || error.eq_ignore_ascii_case("resource not accessible by integration")
        {
            format!("Il provider ha rifiutato l’azione. Controlla che l’account e il token possano gestire le pipeline. {error}")
        } else {
            error
        }
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn remote_projects_resolve_without_git() {
        let path = Path::new("remote:https://github.com/me/app.git");
        let repo = remote_project(path).unwrap();
        assert_eq!((repo.provider, repo.owner.as_str(), repo.name.as_str(), repo.remote.as_str()), (Provider::GitHub, "me", "app", "origin"));
        assert!(remote_project(Path::new("/home/me/app")).is_none());
        assert!(remote_project(Path::new("remote:https://example.com/me/app")).is_none());
        let listed = remotes(path).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].name, "app");
        assert_eq!(repository(path, "upstream").unwrap().remote, "origin");
        let nested = remote_project(Path::new("remote:https://gitlab.com/group/sub/tool")).unwrap();
        assert_eq!(nested.owner, "group/sub");
        assert!(valid_branch("feature/x"));
        assert!(!valid_branch("bad..name"));
        assert!(!valid_branch("-x"));
        assert!(deletable_source(path, &repo, &serde_json::json!({})).is_none());
        assert_eq!(clone_url(&repo, true), "git@github.com:me/app.git");
        assert_eq!(clone_url(&nested, false), "https://gitlab.com/group/sub/tool.git");
    }

    #[test]
    fn remote_projects_can_delete_a_merged_source_branch() {
        let path = Path::new("remote:https://github.com/me/app");
        let github = remote_project(path).unwrap();
        let pull = serde_json::json!({ "head": { "ref": "feature/x", "repo": { "full_name": "me/app" } },
            "base": { "ref": "main", "repo": { "default_branch": "main" } } });
        assert_eq!(deletable_source(path, &github, &pull).as_deref(), Some("feature/x"));
        let fork = serde_json::json!({ "head": { "ref": "feature/x", "repo": { "full_name": "other/app" } },
            "base": { "ref": "main", "repo": { "default_branch": "main" } } });
        assert!(deletable_source(path, &github, &fork).is_none());
        let bad = serde_json::json!({ "head": { "ref": "bad..name", "repo": { "full_name": "me/app" } },
            "base": { "ref": "main", "repo": { "default_branch": "main" } } });
        assert!(deletable_source(path, &github, &bad).is_none());
        let path = Path::new("remote:https://bitbucket.org/team/lib");
        let bitbucket = remote_project(path).unwrap();
        let pull = serde_json::json!({ "source": { "branch": { "name": "fix" }, "repository": { "full_name": "team/lib" } },
            "destination": { "branch": { "name": "main" }, "repository": { "mainbranch": { "name": "main" } } } });
        assert_eq!(deletable_source(path, &bitbucket, &pull).as_deref(), Some("fix"));
    }

    #[test]
    fn github_branch_deletion_checks_the_tip_through_the_api() {
        let repo = remote_project(Path::new("remote:https://github.com/me/app")).unwrap();
        assert_eq!(
            repo.api(&branch_route("refs", "feature/x"), &[]).as_str(),
            "https://api.github.com/repos/me/app/git/refs/heads/feature/x"
        );
        assert_eq!(
            repo.api(&branch_route("ref", "fix"), &[]).as_str(),
            "https://api.github.com/repos/me/app/git/ref/heads/fix"
        );
        let tip = serde_json::json!({ "ref": "refs/heads/fix", "object": { "sha": "abc" } });
        assert!(github_tip_matches(&tip, "abc"));
        assert!(!github_tip_matches(&tip, "def"));
        assert!(!github_tip_matches(&serde_json::json!([{ "object": { "sha": "abc" } }]), "abc"));
    }

    #[test]
    fn github_self_approval_requires_matching_account_ids() {
        let pull = serde_json::json!({ "user": { "id": 42 } });
        assert!(github_viewer_is_author(&serde_json::json!({ "id": 42 }), &pull));
        assert!(!github_viewer_is_author(&serde_json::json!({ "id": 12 }), &pull));
        assert!(!github_viewer_is_author(&Value::Null, &Value::Null));
    }

    #[test]
    fn provider_errors_prefer_actionable_details() {
        for detail in [
            serde_json::json!({"message": "Review rejected"}),
            serde_json::json!("Review rejected"),
        ] {
            let body = serde_json::json!({
                "message": "Unprocessable Entity",
                "errors": [{"code": "invalid"}, detail],
            });
            assert_eq!(provider_error_message(&body), "Review rejected");
        }
        let body = serde_json::json!({"error": {"message": "Permission denied"}});
        assert_eq!(provider_error_message(&body), "Permission denied");
        let body = serde_json::json!({"message": {"source_branch": ["does not exist"]}});
        assert_eq!(provider_error_message(&body), "source_branch: does not exist");
    }

    use super::*;

    #[test]
    fn remotes_are_routed_only_to_supported_hosts_and_ids_are_encoded() {
        let gh = Repository::parse("origin", "git@github.com:example/hello.git").unwrap();
        assert_eq!(gh.provider, Provider::GitHub);
        assert_eq!(
            gh.api(&["actions", "runs"], &[("head_sha", "abcd")])
                .as_str(),
            "https://api.github.com/repos/example/hello/actions/runs?head_sha=abcd"
        );
        let bb = Repository::parse("team", "https://me@bitbucket.org/team/project.git").unwrap();
        assert_eq!(bb.provider, Provider::Bitbucket);
        assert!(
            bb.api(
                &["pipelines", "{12345678-1234-1234-1234-123456789abc}"],
                &[]
            )
            .as_str()
            .contains("%7B")
        );
        assert!(Repository::parse("origin", "https://github.com.evil.example/team/repo").is_none());
        assert!(Repository::parse("origin", "https://github.com/team/repo/extra").is_none());
        assert!(validate_id(Provider::GitHub, "1/../logs").is_err());
        let gl = Repository::parse("origin", "git@gitlab.com:group/team/repo.git").unwrap();
        assert_eq!(
            gl.api(&["pipelines"], &[]).path(),
            "/api/v4/projects/group%2Fteam%2Frepo/pipelines"
        );
    }
    #[test]
    fn bitbucket_pull_pagination_preserves_the_provider_cursor() {
        let repo = Repository::parse("origin", "git@bitbucket.org:team/project.git").unwrap();
        let base = "https://api.bitbucket.org/2.0/repositories/team/project";
        let next = format!("{base}/pullrequests/42/commits?pagelen=30&ctx=abc%2Fdef");
        assert_eq!(
            bitbucket_pull_next(&repo, "42", "commits", &next)
                .unwrap()
                .as_str(),
            next
        );
        let diffstat = format!("{base}/diffstat/abc..def?topic=true&page=2");
        assert!(bitbucket_pull_next(&repo, "42", "diffstat", &diffstat).is_ok());
        assert!(bitbucket_pull_next(&repo, "42", "statuses", &diffstat).is_err());
    }
    #[test]
    fn pull_draft_checks_the_published_source_and_selects_the_remote_default() {
        let fixture = tempfile::tempdir().unwrap();
        let working = fixture.path();
        let remote = working.join("remote.git");
        let remote = remote.to_str().unwrap();
        run_git(
            working,
            &["init", "--bare", "--initial-branch=main", remote],
        )
        .unwrap();
        run_git(working, &["init", "--initial-branch=main", "."]).unwrap();
        let commit = |message| {
            run_git(
                working,
                &[
                    "-c",
                    "user.name=Test",
                    "-c",
                    "user.email=test@example.invalid",
                    "commit",
                    "--allow-empty",
                    "-m",
                    message,
                ],
            )
            .unwrap()
        };
        commit("Initial");
        run_git(working, &["push", remote, "main"]).unwrap();
        run_git(working, &["switch", "-c", "feature"]).unwrap();
        commit("Add feature");
        let repo = Repository::parse("origin", "git@github.com:team/project.git").unwrap();
        assert!(!pull_draft(working, remote, &repo, None).unwrap().published);

        run_git(working, &["push", remote, "feature"]).unwrap();
        let draft = pull_draft(working, remote, &repo, None).unwrap();
        assert!(draft.published);
        assert_eq!(draft.source, "feature");
        assert_eq!(draft.destination, "main");
        assert_eq!(draft.title, "Add feature");

        commit("Extra local work");
        assert!(!pull_draft(working, remote, &repo, None).unwrap().published);

        // A branch that only exists on the remote can be the source too.
        run_git(working, &["switch", "main"]).unwrap();
        run_git(working, &["branch", "-D", "feature"]).unwrap();
        let remote_only = pull_draft(working, remote, &repo, Some("feature")).unwrap();
        assert!(remote_only.published);
        assert_eq!(remote_only.source, "feature");
        assert_eq!(remote_only.destination, "main");
        assert!(pull_draft(working, remote, &repo, Some("missing")).is_err());
        assert!(pull_draft(working, remote, &repo, Some("--upload-pack=x")).is_err());
    }
    #[test]
    fn refuses_review_when_the_source_or_destination_has_changed() {
        let github = serde_json::json!({ "state": "open", "head": { "sha": "abc" }, "base": { "ref": "main" } });
        assert!(review_head_matches(
            Provider::GitHub,
            &github,
            "abc",
            Some("main")
        ));
        assert!(!review_head_matches(
            Provider::GitHub,
            &github,
            "other",
            Some("main")
        ));
        assert!(!review_head_matches(
            Provider::GitHub,
            &github,
            "abc",
            Some("develop")
        ));
        let bitbucket = serde_json::json!({ "state": "MERGED", "source": { "commit": { "hash": "abc" } },
            "destination": { "branch": { "name": "main" } } });
        assert!(!review_head_matches(
            Provider::Bitbucket,
            &bitbucket,
            "abc",
            Some("main")
        ));
    }
    #[test]
    fn merged_branch_cleanup_preserves_a_remote_branch_with_a_new_tip() {
        let fixture = tempfile::tempdir().unwrap();
        let working = fixture.path();
        let remote_path = working.join("remote.git");
        let remote = remote_path.to_str().unwrap();
        run_git(
            working,
            &["init", "--bare", "--initial-branch=main", remote],
        )
        .unwrap();
        run_git(working, &["init", "--initial-branch=feature", "."]).unwrap();
        let commit = |message| {
            run_git(
                working,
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
        commit("Reviewed");
        let reviewed = run_git(working, &["rev-parse", "HEAD"]).unwrap();
        commit("New work");
        let latest = run_git(working, &["rev-parse", "HEAD"]).unwrap();
        run_git(working, &["push", remote, "feature"]).unwrap();

        assert!(!delete_merged_branch(
            working,
            remote,
            "feature",
            reviewed.trim()
        ));
        assert!(
            run_git(
                working,
                &["ls-remote", "--refs", remote, "refs/heads/feature"]
            )
            .unwrap()
            .starts_with(latest.trim())
        );
        assert!(delete_merged_branch(
            working,
            remote,
            "feature",
            latest.trim()
        ));
        assert!(run_git(working, &["show-ref", "--verify", "refs/heads/feature"]).is_ok());
    }
}

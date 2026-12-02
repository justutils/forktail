use crate::history::run_git;
use serde::Serialize;
use serde_json::Value;
use std::{
    io::Write,
    path::Path,
    process::{Command, Stdio},
};
use url::Url;

#[derive(Debug, PartialEq, Eq, Clone, Copy, Serialize)]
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

    fn token(&self) -> Option<String> {
        let value = match self.provider {
            Provider::GitHub => std::env::var("GH_TOKEN")
                .ok()
                .or_else(|| std::env::var("GITHUB_TOKEN").ok())
                .or_else(|| {
                    let output = Command::new("gh")
                        .args(["auth", "token", "--hostname", "github.com"])
                        .output()
                        .ok()?;
                    output
                        .status
                        .success()
                        .then(|| String::from_utf8_lossy(&output.stdout).trim().to_owned())
                }),
            Provider::Bitbucket => std::env::var("BITBUCKET_ACCESS_TOKEN").ok(),
            Provider::GitLab => std::env::var("GITLAB_TOKEN").ok(),
        }?;
        (!value.is_empty()
            && value
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._~+/=-".contains(&byte)))
        .then_some(value)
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
        self.request_url(method, &url, redirects, accept)
    }

    fn request_url(
        &self,
        method: &str,
        url: &Url,
        redirects: bool,
        accept: &str,
    ) -> Result<String, String> {
        let mut command = Command::new("curl");
        command.args([
            "--disable",
            "--silent",
            "--show-error",
            "--fail",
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
        if method == "POST" {
            command.args(["--request", "POST", "--data", ""]);
        }
        if redirects {
            command.args(["--location", "--max-redirs", "3"]);
        }
        if self.provider == Provider::GitHub {
            command.args(["--header", "X-GitHub-Api-Version: 2022-11-28"]);
        }
        let auth = self.token();
        if method == "POST" && auth.is_none() {
            return Err("Serve un account con permessi di scrittura sulle pipeline.".into());
        }
        if self.provider == Provider::Bitbucket && auth.is_none() {
            return Err("Configura BITBUCKET_ACCESS_TOKEN prima di avviare il client.".into());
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
        if let Some(token) = auth {
            let mut stdin = child
                .stdin
                .take()
                .ok_or("Configurazione HTTP non disponibile.")?;
            if let Err(error) = writeln!(stdin, "header = \"Authorization: Bearer {token}\"") {
                drop(stdin);
                let _ = child.wait();
                return Err(error.to_string());
            }
        }
        let output = child.wait_with_output().map_err(|e| e.to_string())?;
        if !output.status.success() {
            let reason = String::from_utf8_lossy(&output.stderr);
            return Err(format!(
                "Risposta del provider non disponibile. {}",
                reason.trim()
            ));
        }
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }

    fn json(&self, suffix: &[&str], query: &[(&str, &str)]) -> Result<Value, String> {
        serde_json::from_str(&self.request("GET", suffix, query, false)?)
            .map_err(|_| "Risposta del provider non valida.".into())
    }
}

pub fn remotes(path: &Path) -> Result<Vec<Repository>, String> {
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
    remotes(path)?
        .into_iter()
        .find(|remote| remote.remote == name)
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
                status: string(row, "/state"),
                commit: string(row, "/sha"),
                branch: string(row, "/source_branch"),
                target_branch: string(row, "/target_branch"),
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
                repo.request_url("GET", &url, section == "files", "application/json")?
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
        Provider::GitLab => Err("Apri la merge request su GitLab per il dettaglio.".into()),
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

pub fn control_run(repo: &Repository, run: &str, action: &str) -> Result<(), String> {
    validate_id(repo.provider, run)?;
    let suffix = match (repo.provider, action) {
        (Provider::GitHub, "cancel") => vec!["actions", "runs", run, "cancel"],
        (Provider::GitHub, "retry") => vec!["actions", "runs", run, "rerun"],
        (Provider::Bitbucket, "cancel") => vec!["pipelines", run, "stopPipeline"],
        (Provider::GitLab, "cancel") => vec!["pipelines", run, "cancel"],
        (Provider::GitLab, "retry") => vec!["pipelines", run, "retry"],
        _ => return Err("Operazione non disponibile per questo provider.".into()),
    };
    repo.request("POST", &suffix, &[], false).map(|_| ())
}

#[cfg(test)]
mod tests {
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
}

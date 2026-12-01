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
        let url = self.api(suffix, query);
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
            "Accept: application/json",
        ]);
        if method == "POST" {
            command.args(["--request", "POST", "--data", ""]);
        }
        if logs {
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
}
